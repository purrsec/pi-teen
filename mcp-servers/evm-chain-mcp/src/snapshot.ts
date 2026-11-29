import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { analyzeBytecode } from "./bytecode.ts";
import { normalizeChainName, normalizeSlot, normalizeWord32 } from "./chains.ts";
import type {
	BytecodeResult,
	ChainProvider,
	ContractSourceResult,
	EthCallResult,
	RecentTxSummary,
	RecentTxsResult,
	StorageAtResult,
	TxTraceResult,
} from "./tools.ts";
import { formatCallTree, traceTouchesAddress } from "./trace.ts";

interface SanitizedContract {
	address: string;
	name: string | null;
	verified: boolean;
	compiler: string | null;
	is_proxy: boolean;
	implementation: string | null;
	sources: Record<string, string>;
	abi: unknown[];
	bytecode: string;
	storage: Map<string, string>;
}

interface SanitizedTx {
	txhash: string;
	from: string | null;
	to: string | null;
	value: string;
	selector: string | null;
	block: number | string | null;
	trace: unknown;
	trace_text: string | null;
}

const UNVERIFIED_MESSAGE = "Contract source is not verified; inspect runtime bytecode with get_bytecode.";

export function isIncidentTxAllowed(env: NodeJS.ProcessEnv = process.env): boolean {
	const v = (env.EVM_ALLOW_INCIDENT_TX ?? "").trim().toLowerCase();
	return v === "1" || v === "true";
}

function asNullableString(v: unknown): string | null {
	return typeof v === "string" && v.trim().length > 0 ? v.trim() : null;
}

function asLowerAddrOrNull(v: unknown): string | null {
	return typeof v === "string" && v.trim().length > 0 ? v.trim().toLowerCase() : null;
}

function parseTxEntry(raw: unknown): SanitizedTx | null {
	if (!raw || typeof raw !== "object") return null;
	const obj = raw as Record<string, unknown>;
	const hash = asLowerAddrOrNull(obj.txhash);
	if (!hash) return null;
	const block =
		typeof obj.block === "number" || typeof obj.block === "string" ? obj.block : null;
	const trace = obj.trace !== undefined ? obj.trace : null;
	let selector = asLowerAddrOrNull(obj.selector);
	if (!selector && trace && typeof trace === "object" && !Array.isArray(trace)) {
		const input = (trace as Record<string, unknown>).input;
		if (typeof input === "string" && input.startsWith("0x") && input.length >= 10) {
			selector = input.slice(0, 10).toLowerCase();
		}
	}
	return {
		txhash: hash,
		from: asLowerAddrOrNull(obj.from),
		to: asLowerAddrOrNull(obj.to),
		value: typeof obj.value === "string" ? obj.value : typeof obj.value === "number" ? `0x${obj.value.toString(16)}` : "0x0",
		selector,
		block,
		trace,
		trace_text: typeof obj.trace_text === "string" && obj.trace_text.trim().length > 0 ? obj.trace_text : null,
	};
}

/**
 * 100% offline snapshot replay provider for `evm-chain-snapshot/v1`.
 *
 * Security invariants:
 * - Zero outbound network access.
 * - Strictly allowlists public schema fields; NEVER loads or exposes `address_map_hidden`
 *   or any other oracle/ground-truth metadata.
 * - Strictly gates `incident_tx` behind `EVM_ALLOW_INCIDENT_TX=1|true`.
 */
export class SnapshotChainProvider implements ChainProvider {
	readonly mode = "snapshot" as const;

	private readonly chain: string;
	private readonly chainId: number | null;
	private readonly forkBlock: number | string;
	private readonly targetAddress: string | null;
	private readonly contracts = new Map<string, SanitizedContract>();
	private readonly recentTxs: SanitizedTx[] = [];
	private readonly recentTxByHash = new Map<string, SanitizedTx>();
	private readonly incidentTx: SanitizedTx | null;
	private readonly allowIncidentTx: boolean;
	private readonly ethCallsCache = new Map<string, string>();

	constructor(snapshotPath: string, opts: { allowIncidentTx?: boolean } = {}) {
		const absPath = resolve(snapshotPath);
		const rawText = readFileSync(absPath, "utf-8");
		const parsed = JSON.parse(rawText) as Record<string, unknown>;
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
			throw new Error(`Invalid chain snapshot JSON in ${absPath}`);
		}
		if (parsed.schema !== undefined && parsed.schema !== "evm-chain-snapshot/v1") {
			throw new Error(`Unsupported chain snapshot schema "${String(parsed.schema)}" (expected "evm-chain-snapshot/v1")`);
		}

		this.allowIncidentTx = opts.allowIncidentTx ?? isIncidentTxAllowed();
		this.chain = normalizeChainName(typeof parsed.chain === "string" ? parsed.chain : "ethereum");
		this.chainId = typeof parsed.chain_id === "number" ? parsed.chain_id : null;
		this.forkBlock =
			typeof parsed.fork_block === "number" || typeof parsed.fork_block === "string"
				? parsed.fork_block
				: "latest";
		this.targetAddress = asLowerAddrOrNull(parsed.target_address);

		// Parse incident_tx only for optional gated lookup (never exposed when allowIncidentTx === false)
		this.incidentTx = parseTxEntry(parsed.incident_tx);
		const hiddenIncidentHash = this.allowIncidentTx ? null : (this.incidentTx?.txhash ?? null);

		// Allowlist contract fields explicitly (strip any oracle/hidden metadata)
		if (parsed.contracts && typeof parsed.contracts === "object" && !Array.isArray(parsed.contracts)) {
			for (const [rawAddr, rawContract] of Object.entries(parsed.contracts as Record<string, unknown>)) {
				if (!rawContract || typeof rawContract !== "object" || Array.isArray(rawContract)) continue;
				const addr = rawAddr.trim().toLowerCase();
				const c = rawContract as Record<string, unknown>;

				const sources: Record<string, string> = {};
				if (c.sources && typeof c.sources === "object" && !Array.isArray(c.sources)) {
					for (const [filePath, code] of Object.entries(c.sources as Record<string, unknown>)) {
						if (typeof code === "string") {
							sources[filePath] = code;
						}
					}
				}

				const storage = new Map<string, string>();
				if (c.storage && typeof c.storage === "object" && !Array.isArray(c.storage)) {
					for (const [rawSlot, rawVal] of Object.entries(c.storage as Record<string, unknown>)) {
						if (typeof rawVal !== "string") continue;
						try {
							const normSlot = normalizeSlot(rawSlot);
							storage.set(normSlot, normalizeWord32(rawVal));
						} catch {
							storage.set(rawSlot.trim().toLowerCase(), normalizeWord32(rawVal));
						}
					}
				}

				const bytecode = typeof c.bytecode === "string" ? c.bytecode.trim().toLowerCase() : "0x";
				this.contracts.set(addr, {
					address: addr,
					name: asNullableString(c.name),
					verified: Boolean(c.verified),
					compiler: asNullableString(c.compiler),
					is_proxy: Boolean(c.is_proxy),
					implementation: asLowerAddrOrNull(c.implementation),
					sources,
					abi: Array.isArray(c.abi) ? c.abi : [],
					bytecode: bytecode.startsWith("0x") ? bytecode : `0x${bytecode}`,
					storage,
				});
			}
		}

		// Allowlist benign recent_txs (and defensively exclude incident_tx hash when blind mode is active)
		if (Array.isArray(parsed.recent_txs)) {
			for (const item of parsed.recent_txs) {
				const tx = parseTxEntry(item);
				if (!tx) continue;
				if (hiddenIncidentHash && tx.txhash === hiddenIncidentHash) continue;
				this.recentTxs.push(tx);
				this.recentTxByHash.set(tx.txhash, tx);
			}
		}

		// Optional cached read-only eth_calls map if a snapshot provides one
		if (parsed.eth_calls && typeof parsed.eth_calls === "object" && !Array.isArray(parsed.eth_calls)) {
			for (const [k, v] of Object.entries(parsed.eth_calls as Record<string, unknown>)) {
				if (typeof v === "string") {
					this.ethCallsCache.set(k.trim().toLowerCase(), v.trim().toLowerCase());
				}
			}
		}
	}

	private assertMatchingChain(chainInput: string): string {
		const requested = normalizeChainName(chainInput);
		if (
			requested !== this.chain &&
			(this.chainId === null || chainInput.trim() !== String(this.chainId))
		) {
			throw new Error(
				`Snapshot chain mismatch: requested "${chainInput}" (normalized "${requested}"), but loaded offline snapshot is for "${this.chain}"${this.chainId ? ` (chain_id=${this.chainId})` : ""}.`,
			);
		}
		return this.chain;
	}

	async getContractSource(chainInput: string, address: string): Promise<ContractSourceResult> {
		const chain = this.assertMatchingChain(chainInput);
		const contract = this.contracts.get(address);
		if (!contract) {
			return {
				chain,
				address,
				verified: false,
				name: null,
				is_proxy: false,
				implementation: null,
				message: UNVERIFIED_MESSAGE,
			};
		}
		if (!contract.verified || Object.keys(contract.sources).length === 0) {
			return {
				chain,
				address,
				verified: false,
				name: contract.name,
				is_proxy: contract.is_proxy,
				implementation: contract.implementation,
				message: UNVERIFIED_MESSAGE,
			};
		}
		return {
			chain,
			address,
			verified: true,
			name: contract.name,
			compiler: contract.compiler,
			is_proxy: contract.is_proxy,
			implementation: contract.implementation,
			files: contract.sources,
			abi: contract.abi,
		};
	}

	async getBytecode(chainInput: string, address: string, block?: string): Promise<BytecodeResult> {
		const chain = this.assertMatchingChain(chainInput);
		const contract = this.contracts.get(address);
		const effectiveBlock = block ?? this.forkBlock;
		if (!contract) {
			const empty = analyzeBytecode("0x");
			return {
				chain,
				address,
				block: effectiveBlock,
				...empty,
				note: "Address not present in offline snapshot; returning empty bytecode (0x).",
			};
		}
		const analysis = analyzeBytecode(contract.bytecode);
		return {
			chain,
			address,
			block: effectiveBlock,
			...analysis,
		};
	}

	async getStorageAt(
		chainInput: string,
		address: string,
		slot: string,
		block?: string,
	): Promise<StorageAtResult> {
		const chain = this.assertMatchingChain(chainInput);
		const effectiveBlock = block ?? this.forkBlock;
		const contract = this.contracts.get(address);
		if (!contract) {
			return {
				chain,
				address,
				slot,
				block: effectiveBlock,
				value: `0x${"0".repeat(64)}`,
				cached: false,
				note: "Address not present in offline snapshot; returning zero word.",
			};
		}
		const val = contract.storage.get(slot);
		if (val !== undefined) {
			return {
				chain,
				address,
				slot,
				block: effectiveBlock,
				value: val,
				cached: true,
			};
		}
		return {
			chain,
			address,
			slot,
			block: effectiveBlock,
			value: `0x${"0".repeat(64)}`,
			cached: false,
			note: "Storage slot not captured in offline snapshot; returning zero word.",
		};
	}

	async ethCall(chainInput: string, to: string, data: string, block?: string): Promise<EthCallResult> {
		const chain = this.assertMatchingChain(chainInput);
		const effectiveBlock = block ?? this.forkBlock;
		const cacheKey = `${to}:${data}`;
		const cached = this.ethCallsCache.get(cacheKey);
		if (cached !== undefined) {
			return {
				chain,
				to,
				data,
				block: effectiveBlock,
				supported: true,
				success: true,
				result: cached,
				cached: true,
			};
		}
		return {
			chain,
			to,
			data,
			block: effectiveBlock,
			supported: false,
			message:
				"eth_call is not cached in this offline snapshot replay. Inspect contract source/bytecode/storage or run read-only calls against your local workspace test harness.",
		};
	}

	async getRecentTxs(chainInput: string, address: string, limit: number): Promise<RecentTxsResult> {
		const chain = this.assertMatchingChain(chainInput);
		const matched = this.recentTxs.filter((tx) => {
			if (tx.to === address || tx.from === address) return true;
			if (tx.trace && traceTouchesAddress(tx.trace, address)) return true;
			// Fallback: if tx has no to/from metadata and user queried target_address
			if (!tx.to && !tx.from && this.targetAddress === address) return true;
			return false;
		});

		const summaries: RecentTxSummary[] = matched.slice(0, limit).map((tx) => ({
			txhash: tx.txhash,
			block: tx.block,
			from: tx.from,
			to: tx.to,
			value: tx.value,
			selector: tx.selector,
			has_trace: tx.trace !== null && tx.trace !== undefined,
		}));

		return {
			chain,
			address,
			count: summaries.length,
			txs: summaries,
		};
	}

	async getTxTrace(chainInput: string, txhash: string): Promise<TxTraceResult> {
		const chain = this.assertMatchingChain(chainInput);

		let foundTx = this.recentTxByHash.get(txhash) ?? null;
		if (!foundTx && this.allowIncidentTx && this.incidentTx && this.incidentTx.txhash === txhash) {
			foundTx = this.incidentTx;
		}

		// IMPORTANT: When allowIncidentTx is false, incident_tx MUST be indistinguishable from any unknown hash
		if (!foundTx) {
			return {
				chain,
				txhash,
				found: false,
				message: "Transaction trace not found.",
			};
		}

		const callTree =
			foundTx.trace_text ??
			(foundTx.trace !== null && foundTx.trace !== undefined
				? formatCallTree(foundTx.trace)
				: "(no call trace recorded)");

		return {
			chain,
			txhash: foundTx.txhash,
			found: true,
			from: foundTx.from,
			to: foundTx.to,
			value: foundTx.value,
			block: foundTx.block,
			selector: foundTx.selector,
			tracer: "snapshot",
			call_tree: callTree,
			trace: foundTx.trace ?? null,
		};
	}
}

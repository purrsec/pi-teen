import { analyzeBytecode } from "./bytecode.ts";
import {
	getRpcUrlForChain,
	normalizeBlockTag,
	normalizeWord32,
	resolveChain,
} from "./chains.ts";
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
import { formatCallTree, parityTracesToCallTree } from "./trace.ts";

const UNVERIFIED_MESSAGE = "Contract source is not verified; inspect runtime bytecode with get_bytecode.";
const DEFAULT_ETHERSCAN_V2_URL = "https://api.etherscan.io/v2/api";
const HTTP_TIMEOUT_MS = 30_000;

interface JsonRpcResponse {
	jsonrpc?: string;
	id?: number | string | null;
	result?: unknown;
	error?: {
		code?: number;
		message?: string;
		data?: unknown;
	};
}

interface EtherscanSourceEntry {
	SourceCode?: string;
	ABI?: string;
	ContractName?: string;
	CompilerVersion?: string;
	Proxy?: string;
	Implementation?: string;
}

interface EtherscanTxItem {
	hash?: string;
	blockNumber?: string;
	from?: string;
	to?: string;
	value?: string;
	input?: string;
	isError?: string;
	methodId?: string;
	functionName?: string;
	timeStamp?: string;
}

function parseEtherscanSources(rawSource: string, contractName: string): Record<string, string> {
	const trimmed = rawSource.trim();
	if (!trimmed) return {};

	// Format 1: Solidity Standard JSON Input wrapped in double braces `{{ ... }}`
	if (trimmed.startsWith("{{") && trimmed.endsWith("}}")) {
		try {
			const parsed = JSON.parse(trimmed.slice(1, -1)) as {
				sources?: Record<string, { content?: string }>;
			};
			if (parsed.sources && typeof parsed.sources === "object") {
				const files: Record<string, string> = {};
				for (const [filePath, entry] of Object.entries(parsed.sources)) {
					if (entry && typeof entry.content === "string") {
						files[filePath] = entry.content;
					}
				}
				if (Object.keys(files).length > 0) return files;
			}
		} catch {
			// Fall through to single-file fallback
		}
	}

	// Format 2: Single-braced multi-file JSON `{ "Foo.sol": { "content": "..." } }`
	if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
		try {
			const parsed = JSON.parse(trimmed) as Record<string, unknown>;
			const files: Record<string, string> = {};
			for (const [filePath, val] of Object.entries(parsed)) {
				if (typeof val === "string") {
					files[filePath] = val;
				} else if (val && typeof val === "object" && typeof (val as { content?: unknown }).content === "string") {
					files[filePath] = (val as { content: string }).content;
				}
			}
			if (Object.keys(files).length > 0) return files;
		} catch {
			// Fall through to single-file fallback
		}
	}

	// Format 3: Plain single Solidity/Vyper source file
	const filename = `${contractName || "Contract"}.sol`;
	return { [filename]: rawSource };
}

function safeParseAbi(rawAbi?: string): unknown[] {
	if (!rawAbi || typeof rawAbi !== "string") return [];
	const trimmed = rawAbi.trim();
	if (!trimmed.startsWith("[")) return [];
	try {
		const parsed = JSON.parse(trimmed);
		return Array.isArray(parsed) ? parsed : [];
	} catch {
		return [];
	}
}

function decimalWeiToHex(wei?: string): string {
	if (!wei || !/^\d+$/.test(wei.trim())) return "0x0";
	return `0x${BigInt(wei.trim()).toString(16)}`;
}

/**
 * Live EVM chain provider backed by Etherscan API v2 and QuickNode/archive JSON-RPC endpoints.
 */
export class LiveChainProvider implements ChainProvider {
	readonly mode = "live" as const;

	private readonly env: NodeJS.ProcessEnv;
	private readonly etherscanBaseUrl: string;
	private rpcSeq = 1;

	constructor(env: NodeJS.ProcessEnv = process.env) {
		this.env = env;
		this.etherscanBaseUrl = (env.ETHERSCAN_V2_URL ?? DEFAULT_ETHERSCAN_V2_URL).trim();
	}

	private requireRpcUrl(chainInput: string): { canonical: string; rpcUrl: string } {
		const { chain, rpcUrl, checkedVars } = getRpcUrlForChain(chainInput, this.env);
		if (!rpcUrl) {
			throw new Error(
				`No RPC URL configured for chain "${chainInput}". Set one of [${checkedVars.join(", ")}] (or EVM_RPC_URL), or set EVM_SNAPSHOT_PATH for offline snapshot replay.`,
			);
		}
		return {
			canonical: chain ? chain.canonical : chainInput.trim().toLowerCase(),
			rpcUrl,
		};
	}

	private async rpcCall<T = unknown>(rpcUrl: string, method: string, params: unknown[]): Promise<T> {
		const id = this.rpcSeq++;
		const resp = await fetch(rpcUrl, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
			signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
		});
		if (!resp.ok) {
			const text = await resp.text().catch(() => "");
			throw new Error(`RPC HTTP ${resp.status} calling ${method}: ${text.slice(0, 300)}`);
		}
		const payload = (await resp.json()) as JsonRpcResponse;
		if (payload.error) {
			const err = new Error(`RPC error (${payload.error.code ?? "unknown"}) in ${method}: ${payload.error.message ?? "Unknown error"}`);
			(err as Error & { rpcError?: JsonRpcResponse["error"] }).rpcError = payload.error;
			throw err;
		}
		return payload.result as T;
	}

	private async etherscanQuery(chainInput: string, params: Record<string, string>): Promise<{
		canonical: string;
		status: string;
		message: string;
		result: unknown;
	}> {
		const chain = resolveChain(chainInput);
		if (!chain) {
			throw new Error(
				`Unknown chain "${chainInput}" for Etherscan API v2. Use a known chain name (ethereum, bsc, arbitrum, base, polygon, optimism, avalanche, linea, sonic, ...) or numeric chain ID.`,
			);
		}
		const apiKey = this.env.ETHERSCAN_API_KEY?.trim();
		if (!apiKey) {
			throw new Error(
				"ETHERSCAN_API_KEY is not set. Set ETHERSCAN_API_KEY for live mode, or set EVM_SNAPSHOT_PATH for offline snapshot replay.",
			);
		}

		const qs = new URLSearchParams({
			chainid: String(chain.chainId),
			...params,
			apikey: apiKey,
		});
		const url = `${this.etherscanBaseUrl}?${qs.toString()}`;
		const resp = await fetch(url, {
			method: "GET",
			headers: { accept: "application/json" },
			signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
		});
		if (!resp.ok) {
			const text = await resp.text().catch(() => "");
			throw new Error(`Etherscan API v2 HTTP ${resp.status}: ${text.slice(0, 300)}`);
		}
		const data = (await resp.json()) as { status?: string; message?: string; result?: unknown };
		return {
			canonical: chain.canonical,
			status: String(data.status ?? ""),
			message: String(data.message ?? ""),
			result: data.result,
		};
	}

	async getContractSource(chainInput: string, address: string): Promise<ContractSourceResult> {
		const res = await this.etherscanQuery(chainInput, {
			module: "contract",
			action: "getsourcecode",
			address,
		});

		if (!Array.isArray(res.result) || res.result.length === 0) {
			throw new Error(`Etherscan getsourcecode failed: ${res.message} (${String(res.result ?? "")})`);
		}

		const entry = res.result[0] as EtherscanSourceEntry;
		const rawSource = entry.SourceCode ?? "";
		const isProxy = entry.Proxy === "1";
		const implementation =
			entry.Implementation && entry.Implementation.trim().length > 0
				? entry.Implementation.trim().toLowerCase()
				: null;
		const name = entry.ContractName && entry.ContractName.trim().length > 0 ? entry.ContractName.trim() : null;

		if (!rawSource.trim() || entry.ABI === "Contract source code not verified") {
			return {
				chain: res.canonical,
				address,
				verified: false,
				name,
				is_proxy: isProxy,
				implementation,
				message: UNVERIFIED_MESSAGE,
			};
		}

		const files = parseEtherscanSources(rawSource, name ?? "Contract");
		const abi = safeParseAbi(entry.ABI);
		return {
			chain: res.canonical,
			address,
			verified: true,
			name,
			compiler: entry.CompilerVersion?.trim() || null,
			is_proxy: isProxy,
			implementation,
			files,
			abi,
		};
	}

	async getBytecode(chainInput: string, address: string, block?: string): Promise<BytecodeResult> {
		const { canonical, rpcUrl } = this.requireRpcUrl(chainInput);
		const blockTag = normalizeBlockTag(block);
		const code = await this.rpcCall<string>(rpcUrl, "eth_getCode", [address, blockTag]);
		const analysis = analyzeBytecode(typeof code === "string" ? code : "0x");
		return {
			chain: canonical,
			address,
			block: blockTag,
			...analysis,
		};
	}

	async getStorageAt(
		chainInput: string,
		address: string,
		slot: string,
		block?: string,
	): Promise<StorageAtResult> {
		const { canonical, rpcUrl } = this.requireRpcUrl(chainInput);
		const blockTag = normalizeBlockTag(block);
		const rawVal = await this.rpcCall<string>(rpcUrl, "eth_getStorageAt", [address, slot, blockTag]);
		return {
			chain: canonical,
			address,
			slot,
			block: blockTag,
			value: normalizeWord32(typeof rawVal === "string" ? rawVal : "0x0"),
		};
	}

	async ethCall(chainInput: string, to: string, data: string, block?: string): Promise<EthCallResult> {
		const { canonical, rpcUrl } = this.requireRpcUrl(chainInput);
		const blockTag = normalizeBlockTag(block);
		try {
			const result = await this.rpcCall<string>(rpcUrl, "eth_call", [{ to, data }, blockTag]);
			return {
				chain: canonical,
				to,
				data,
				block: blockTag,
				supported: true,
				success: true,
				result: typeof result === "string" ? result : "0x",
			};
		} catch (err) {
			const rpcError = (err as Error & { rpcError?: JsonRpcResponse["error"] }).rpcError;
			if (rpcError) {
				return {
					chain: canonical,
					to,
					data,
					block: blockTag,
					supported: true,
					success: false,
					error: rpcError.message ?? "eth_call reverted",
					...(typeof rpcError.data === "string" ? { revert_data: rpcError.data } : {}),
				};
			}
			throw err;
		}
	}

	async getRecentTxs(chainInput: string, address: string, limit: number): Promise<RecentTxsResult> {
		const res = await this.etherscanQuery(chainInput, {
			module: "account",
			action: "txlist",
			address,
			startblock: "0",
			endblock: "99999999",
			page: "1",
			offset: String(limit),
			sort: "desc",
		});

		if (res.status === "0" && res.message.toLowerCase().includes("no transactions found")) {
			return { chain: res.canonical, address, count: 0, txs: [] };
		}
		if (!Array.isArray(res.result)) {
			throw new Error(`Etherscan txlist failed: ${res.message} (${String(res.result ?? "")})`);
		}

		const txs: RecentTxSummary[] = (res.result as EtherscanTxItem[]).slice(0, limit).map((tx) => {
			const input = typeof tx.input === "string" ? tx.input.toLowerCase() : "";
			const selector =
				tx.methodId && tx.methodId.startsWith("0x")
					? tx.methodId.toLowerCase()
					: input.startsWith("0x") && input.length >= 10
						? input.slice(0, 10)
						: null;
			return {
				txhash: (tx.hash ?? "").toLowerCase(),
				block: tx.blockNumber ? Number.parseInt(tx.blockNumber, 10) : null,
				from: tx.from ? tx.from.toLowerCase() : null,
				to: tx.to ? tx.to.toLowerCase() : null,
				value: decimalWeiToHex(tx.value),
				selector,
				is_error: tx.isError === "1",
				...(tx.functionName ? { function_name: tx.functionName } : {}),
				...(tx.timeStamp ? { timestamp: Number.parseInt(tx.timeStamp, 10) } : {}),
			};
		});

		return {
			chain: res.canonical,
			address,
			count: txs.length,
			txs,
		};
	}

	async getTxTrace(chainInput: string, txhash: string): Promise<TxTraceResult> {
		const { canonical, rpcUrl } = this.requireRpcUrl(chainInput);
		const txObj = await this.rpcCall<Record<string, unknown> | null>(
			rpcUrl,
			"eth_getTransactionByHash",
			[txhash],
		);
		if (!txObj) {
			return {
				chain: canonical,
				txhash,
				found: false,
				message: "Transaction trace not found.",
			};
		}

		const input = typeof txObj.input === "string" ? txObj.input.toLowerCase() : "";
		const selector = input.startsWith("0x") && input.length >= 10 ? input.slice(0, 10) : null;
		const block =
			typeof txObj.blockNumber === "string" && txObj.blockNumber.startsWith("0x")
				? Number.parseInt(txObj.blockNumber, 16)
				: null;

		let trace: unknown = null;
		let tracerUsed = "callTracer";

		try {
			trace = await this.rpcCall(rpcUrl, "debug_traceTransaction", [
				txhash,
				{ tracer: "callTracer", tracerConfig: { withLog: false } },
			]);
		} catch (callTracerErr) {
			// Fallback to Parity/Erigon `trace_transaction`
			try {
				const flatTraces = await this.rpcCall(rpcUrl, "trace_transaction", [txhash]);
				trace = parityTracesToCallTree(flatTraces) ?? flatTraces;
				tracerUsed = "trace_transaction";
			} catch (parityErr) {
				const msg1 = callTracerErr instanceof Error ? callTracerErr.message : String(callTracerErr);
				const msg2 = parityErr instanceof Error ? parityErr.message : String(parityErr);
				throw new Error(
					`Failed to trace transaction ${txhash} via both debug_traceTransaction (${msg1}) and trace_transaction (${msg2}). Ensure your RPC endpoint supports archive tracing.`,
				);
			}
		}

		return {
			chain: canonical,
			txhash,
			found: true,
			from: typeof txObj.from === "string" ? txObj.from.toLowerCase() : null,
			to: typeof txObj.to === "string" ? txObj.to.toLowerCase() : null,
			value: typeof txObj.value === "string" ? txObj.value : "0x0",
			block,
			selector,
			tracer: tracerUsed,
			call_tree: formatCallTree(trace),
			trace,
		};
	}
}

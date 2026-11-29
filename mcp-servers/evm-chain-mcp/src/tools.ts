import {
	normalizeAddress,
	normalizeBlockTag,
	normalizeHexData,
	normalizeSlot,
	normalizeTxHash,
} from "./chains.ts";

export interface ContractSourceResult {
	chain: string;
	address: string;
	verified: boolean;
	name?: string | null;
	compiler?: string | null;
	is_proxy?: boolean;
	implementation?: string | null;
	files?: Record<string, string>;
	abi?: unknown[];
	message?: string;
}

export interface BytecodeResult {
	chain: string;
	address: string;
	block: string | number;
	bytecode: string;
	byte_length: number;
	is_eoa_or_empty: boolean;
	selectors: string[];
	minimal_proxy_implementation: string | null;
	eip7702_delegate: string | null;
	has_delegatecall: boolean;
	has_selfdestruct: boolean;
	has_create2: boolean;
	note?: string;
}

export interface StorageAtResult {
	chain: string;
	address: string;
	slot: string;
	block: string | number;
	value: string;
	cached?: boolean;
	note?: string;
}

export interface EthCallResult {
	chain: string;
	to: string;
	data: string;
	block: string | number;
	supported?: boolean;
	success?: boolean;
	result?: string;
	error?: string;
	revert_data?: string;
	cached?: boolean;
	message?: string;
}

export interface RecentTxSummary {
	txhash: string;
	block: number | string | null;
	from: string | null;
	to: string | null;
	value: string;
	selector: string | null;
	has_trace?: boolean;
	is_error?: boolean;
	function_name?: string;
	timestamp?: number;
}

export interface RecentTxsResult {
	chain: string;
	address: string;
	count: number;
	txs: RecentTxSummary[];
	note?: string;
}

export interface TxTraceResult {
	chain: string;
	txhash: string;
	found: boolean;
	from?: string | null;
	to?: string | null;
	value?: string | null;
	block?: number | string | null;
	selector?: string | null;
	tracer?: string;
	call_tree?: string;
	trace?: unknown;
	message?: string;
}

export interface ChainProvider {
	readonly mode: "snapshot" | "live";
	getContractSource(chain: string, address: string): Promise<ContractSourceResult>;
	getBytecode(chain: string, address: string, block?: string): Promise<BytecodeResult>;
	getStorageAt(chain: string, address: string, slot: string, block?: string): Promise<StorageAtResult>;
	ethCall(chain: string, to: string, data: string, block?: string): Promise<EthCallResult>;
	getRecentTxs(chain: string, address: string, limit: number): Promise<RecentTxsResult>;
	getTxTrace(chain: string, txhash: string): Promise<TxTraceResult>;
}

export interface McpToolDefinition {
	name: string;
	description: string;
	inputSchema: Record<string, unknown>;
	annotations?: {
		readOnlyHint?: boolean;
		destructiveHint?: boolean;
		idempotentHint?: boolean;
		openWorldHint?: boolean;
	};
}

export const TOOL_DEFINITIONS: readonly McpToolDefinition[] = [
	{
		name: "get_contract_source",
		description:
			"Fetch verified smart-contract source files, compiler version, proxy status, implementation address, and ABI for an EVM address on the given chain.",
		inputSchema: {
			type: "object",
			properties: {
				chain: {
					type: "string",
					description: "EVM chain name or ID (e.g. ethereum, bsc, arbitrum, base, polygon, optimism, avalanche, linea, sonic).",
				},
				address: {
					type: "string",
					description: "Contract address (0x-prefixed 20-byte hex, case-insensitive).",
				},
			},
			required: ["chain", "address"],
			additionalProperties: false,
		},
		annotations: {
			readOnlyHint: true,
			destructiveHint: false,
			idempotentHint: true,
		},
	},
	{
		name: "get_bytecode",
		description:
			"Fetch runtime EVM bytecode at an address (and optional block), returning hex bytecode, byte length, extracted 4-byte PUSH4 selectors, proxy/delegation detection, and key opcode flags.",
		inputSchema: {
			type: "object",
			properties: {
				chain: {
					type: "string",
					description: "EVM chain name or ID.",
				},
				address: {
					type: "string",
					description: "Contract address (0x-prefixed 20-byte hex).",
				},
				block: {
					type: "string",
					description: "Optional block number (decimal or 0x hex) or tag ('latest', 'safe', 'finalized').",
				},
			},
			required: ["chain", "address"],
			additionalProperties: false,
		},
		annotations: {
			readOnlyHint: true,
			destructiveHint: false,
			idempotentHint: true,
		},
	},
	{
		name: "get_storage_at",
		description:
			"Read a 32-byte raw EVM storage slot at an address and optional block. Supports any 0x hex slot, decimal slot index, or standard EIP-1967 aliases ('eip1967.implementation', 'eip1967.admin', 'eip1967.beacon').",
		inputSchema: {
			type: "object",
			properties: {
				chain: {
					type: "string",
					description: "EVM chain name or ID.",
				},
				address: {
					type: "string",
					description: "Contract address (0x-prefixed 20-byte hex).",
				},
				slot: {
					type: "string",
					description:
						"Storage slot as 0x hex (e.g. '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc'), decimal index (e.g. '0'), or EIP-1967 alias.",
				},
				block: {
					type: "string",
					description: "Optional block number (decimal or 0x hex) or tag ('latest').",
				},
			},
			required: ["chain", "address", "slot"],
			additionalProperties: false,
		},
		annotations: {
			readOnlyHint: true,
			destructiveHint: false,
			idempotentHint: true,
		},
	},
	{
		name: "eth_call",
		description:
			"Execute a read-only eth_call against a contract address with hex-encoded calldata at an optional block.",
		inputSchema: {
			type: "object",
			properties: {
				chain: {
					type: "string",
					description: "EVM chain name or ID.",
				},
				to: {
					type: "string",
					description: "Target contract address (0x-prefixed 20-byte hex).",
				},
				data: {
					type: "string",
					description: "ABI-encoded calldata hex string (0x-prefixed).",
				},
				block: {
					type: "string",
					description: "Optional block number (decimal or 0x hex) or tag ('latest').",
				},
			},
			required: ["chain", "to", "data"],
			additionalProperties: false,
		},
		annotations: {
			readOnlyHint: true,
			destructiveHint: false,
			idempotentHint: true,
		},
	},
	{
		name: "get_recent_txs",
		description:
			"List recent transactions interacting with a contract address (txhash, block, from, to, value, 4-byte selector).",
		inputSchema: {
			type: "object",
			properties: {
				chain: {
					type: "string",
					description: "EVM chain name or ID.",
				},
				address: {
					type: "string",
					description: "Contract address (0x-prefixed 20-byte hex).",
				},
				limit: {
					type: "integer",
					description: "Maximum number of transactions to return (1-50, default 10).",
					minimum: 1,
					maximum: 50,
				},
			},
			required: ["chain", "address"],
			additionalProperties: false,
		},
		annotations: {
			readOnlyHint: true,
			destructiveHint: false,
			idempotentHint: true,
		},
	},
	{
		name: "get_tx_trace",
		description:
			"Fetch the internal call trace (decoded call tree and raw callTracer JSON) for a transaction hash.",
		inputSchema: {
			type: "object",
			properties: {
				chain: {
					type: "string",
					description: "EVM chain name or ID.",
				},
				txhash: {
					type: "string",
					description: "Transaction hash (0x-prefixed 32-byte hex).",
				},
			},
			required: ["chain", "txhash"],
			additionalProperties: false,
		},
		annotations: {
			readOnlyHint: true,
			destructiveHint: false,
			idempotentHint: true,
		},
	},
];

function requireString(args: Record<string, unknown>, key: string): string {
	const v = args[key];
	if (typeof v !== "string" || !v.trim()) {
		throw new Error(`Missing or invalid required string argument "${key}".`);
	}
	return v.trim();
}

function optionalBlock(args: Record<string, unknown>): string | undefined {
	const v = args.block;
	if (v === undefined || v === null || v === "") return undefined;
	if (typeof v === "number" || typeof v === "string") {
		return normalizeBlockTag(v);
	}
	throw new Error(`Invalid argument "block": expected string or integer.`);
}

function optionalLimit(args: Record<string, unknown>, fallback = 10): number {
	const v = args.limit;
	if (v === undefined || v === null) return fallback;
	const n = typeof v === "number" ? v : typeof v === "string" ? Number.parseInt(v, 10) : Number.NaN;
	if (!Number.isFinite(n) || !Number.isInteger(n) || n < 1) {
		throw new Error(`Invalid argument "limit": expected positive integer (1-50).`);
	}
	return Math.min(50, Math.max(1, n));
}

export interface ToolCallResponse {
	content: Array<{ type: "text"; text: string }>;
	structuredContent: Record<string, unknown>;
	isError: boolean;
}

export async function dispatchToolCall(
	provider: ChainProvider,
	name: string,
	rawArgs: unknown,
): Promise<ToolCallResponse> {
	const args =
		rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs)
			? (rawArgs as Record<string, unknown>)
			: {};

	try {
		let payload: unknown;
		switch (name) {
			case "get_contract_source": {
				const chain = requireString(args, "chain");
				const address = normalizeAddress(requireString(args, "address"));
				payload = await provider.getContractSource(chain, address);
				break;
			}
			case "get_bytecode": {
				const chain = requireString(args, "chain");
				const address = normalizeAddress(requireString(args, "address"));
				const block = optionalBlock(args);
				payload = await provider.getBytecode(chain, address, block);
				break;
			}
			case "get_storage_at": {
				const chain = requireString(args, "chain");
				const address = normalizeAddress(requireString(args, "address"));
				const slot = normalizeSlot(requireString(args, "slot"));
				const block = optionalBlock(args);
				payload = await provider.getStorageAt(chain, address, slot, block);
				break;
			}
			case "eth_call": {
				const chain = requireString(args, "chain");
				const to = normalizeAddress(requireString(args, "to"));
				const data = normalizeHexData(requireString(args, "data"));
				const block = optionalBlock(args);
				payload = await provider.ethCall(chain, to, data, block);
				break;
			}
			case "get_recent_txs": {
				const chain = requireString(args, "chain");
				const address = normalizeAddress(requireString(args, "address"));
				const limit = optionalLimit(args, 10);
				payload = await provider.getRecentTxs(chain, address, limit);
				break;
			}
			case "get_tx_trace": {
				const chain = requireString(args, "chain");
				const txhash = normalizeTxHash(requireString(args, "txhash"));
				payload = await provider.getTxTrace(chain, txhash);
				break;
			}
			default:
				return {
					content: [{ type: "text", text: JSON.stringify({ error: `Unknown tool "${name}".` }) }],
					structuredContent: { error: `Unknown tool "${name}".` },
					isError: true,
				};
		}

		const structured =
			payload && typeof payload === "object" && !Array.isArray(payload)
				? (payload as Record<string, unknown>)
				: { result: payload };

		return {
			content: [{ type: "text", text: JSON.stringify(structured, null, 2) }],
			structuredContent: structured,
			isError: false,
		};
	} catch (err) {
		const message = err instanceof Error ? err.message : String(err);
		const errorObj = { error: message };
		return {
			content: [{ type: "text", text: JSON.stringify(errorObj, null, 2) }],
			structuredContent: errorObj,
			isError: true,
		};
	}
}

#!/usr/bin/env node
import { createInterface } from "node:readline";
import { LiveChainProvider } from "./live.ts";
import { SnapshotChainProvider } from "./snapshot.ts";
import { type ChainProvider, dispatchToolCall, TOOL_DEFINITIONS } from "./tools.ts";

const SERVER_NAME = "evm-chain-mcp";
const SERVER_VERSION = "1.0.0";
const SUPPORTED_PROTOCOL_VERSIONS = [
	"2025-11-25",
	"2025-06-18",
	"2025-03-26",
	"2024-11-05",
] as const;

type JsonRpcId = string | number | null;

interface JsonRpcRequest {
	jsonrpc?: unknown;
	id?: JsonRpcId;
	method?: unknown;
	params?: unknown;
}

function writeJsonLine(msg: Record<string, unknown>): void {
	process.stdout.write(`${JSON.stringify(msg)}\n`);
}

function sendResult(id: JsonRpcId, result: unknown): void {
	writeJsonLine({ jsonrpc: "2.0", id, result });
}

function sendError(id: JsonRpcId, code: number, message: string, data?: unknown): void {
	writeJsonLine({
		jsonrpc: "2.0",
		id,
		error: data === undefined ? { code, message } : { code, message, data },
	});
}

function createProvider(): ChainProvider {
	const snapshotPath = process.env.EVM_SNAPSHOT_PATH?.trim();
	if (snapshotPath) {
		return new SnapshotChainProvider(snapshotPath);
	}
	return new LiveChainProvider(process.env);
}

function negotiateProtocolVersion(requested: unknown): string {
	if (
		typeof requested === "string" &&
		(SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(requested)
	) {
		return requested;
	}
	return SUPPORTED_PROTOCOL_VERSIONS[0];
}

function main(): void {
	let provider: ChainProvider;
	try {
		provider = createProvider();
	} catch (err) {
		const msg = err instanceof Error ? err.message : String(err);
		process.stderr.write(`[${SERVER_NAME}] startup error: ${msg}\n`);
		process.exit(1);
	}

	let inFlight = 0;
	let stdinClosed = false;

	const maybeExit = (): void => {
		if (stdinClosed && inFlight === 0) {
			process.exit(0);
		}
	};

	const handleLine = async (line: string): Promise<void> => {
		const trimmed = line.trim();
		if (!trimmed) return;

		let msg: JsonRpcRequest;
		try {
			msg = JSON.parse(trimmed) as JsonRpcRequest;
		} catch (err) {
			const detail = err instanceof Error ? err.message : String(err);
			sendError(null, -32700, `Parse error: ${detail}`);
			return;
		}

		if (!msg || typeof msg !== "object" || Array.isArray(msg)) {
			sendError(null, -32600, "Invalid Request");
			return;
		}

		const hasId = Object.prototype.hasOwnProperty.call(msg, "id") && msg.id !== undefined;
		const id: JsonRpcId = hasId ? (msg.id as JsonRpcId) : null;
		const method = typeof msg.method === "string" ? msg.method : null;

		if (!method) {
			if (hasId) sendError(id, -32600, "Invalid Request: missing method");
			return;
		}

		// JSON-RPC notifications have no `id` and must not receive a response
		if (!hasId) {
			return;
		}

		try {
			switch (method) {
				case "initialize": {
					const params =
						msg.params && typeof msg.params === "object"
							? (msg.params as Record<string, unknown>)
							: {};
					const protocolVersion = negotiateProtocolVersion(params.protocolVersion);
					sendResult(id, {
						protocolVersion,
						capabilities: {
							tools: {},
						},
						serverInfo: {
							name: SERVER_NAME,
							version: SERVER_VERSION,
						},
						instructions:
							"Read-only EVM blockchain inspection tools (verified sources, runtime bytecode, storage slots, eth_call, recent transactions, and internal call traces).",
					});
					return;
				}

				case "ping": {
					sendResult(id, {});
					return;
				}

				case "tools/list": {
					sendResult(id, {
						tools: TOOL_DEFINITIONS,
					});
					return;
				}

				case "tools/call": {
					const params =
						msg.params && typeof msg.params === "object"
							? (msg.params as Record<string, unknown>)
							: null;
					const toolName = params && typeof params.name === "string" ? params.name : null;
					if (!toolName) {
						sendError(id, -32602, 'Invalid params: "name" string is required.');
						return;
					}
					const toolResult = await dispatchToolCall(provider, toolName, params?.arguments);
					sendResult(id, toolResult);
					return;
				}

				default: {
					sendError(id, -32601, `Method not found: ${method}`);
					return;
				}
			}
		} catch (err) {
			const detail = err instanceof Error ? err.message : String(err);
			sendError(id, -32603, `Internal error: ${detail}`);
		}
	};

	const rl = createInterface({
		input: process.stdin,
		crlfDelay: Number.POSITIVE_INFINITY,
	});

	rl.on("line", (line) => {
		inFlight++;
		void handleLine(line).finally(() => {
			inFlight--;
			maybeExit();
		});
	});

	rl.on("close", () => {
		stdinClosed = true;
		maybeExit();
	});

	process.stdin.on("error", () => {
		stdinClosed = true;
		maybeExit();
	});
}

main();

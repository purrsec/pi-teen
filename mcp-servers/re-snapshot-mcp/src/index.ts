#!/usr/bin/env node
// re-snapshot-mcp — read-only MCP server exposing pre-computed Ghidra RE snapshots.
// Snapshot mode: RE_SNAPSHOT_PATH points to oracles/case_<id>/re_snapshot.json (training, deterministic).
// Live mode: RE_BINARY_PATH (host path) analyzed on demand with Ghidra headless (JDK required).
import { createInterface } from "node:readline";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";

const SERVER_NAME = "re-snapshot-mcp";
const SERVER_VERSION = "1.0.0";
const SUPPORTED_PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"] as const;
const MAX_TEXT = 30_000;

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

function truncate(s: string): string {
	return s.length <= MAX_TEXT ? s : `${s.slice(0, MAX_TEXT)}\n/* ...truncated (${s.length} chars)... */`;
}

interface FnInfo {
	name: string;
	entry: string;
	size: number;
	decompiled: string;
	disasm: Array<{ addr: string; text: string }>;
}

interface ReSnapshot {
	entry_points: string[];
	language: string;
	processor: string;
	big_endian: boolean;
	address_size: number;
	image_base: string;
	strings: Array<{ addr: string; value: string }>;
	functions: FnInfo[];
}

let snapshotCache: ReSnapshot | null = null;
let snapshotLoadedFrom: string | null = null;

function loadSnapshot(explicitPath?: string): { snap: ReSnapshot | null; path: string | null; error?: string } {
	const snapPath = (explicitPath ?? process.env.RE_SNAPSHOT_PATH ?? "").trim();
	if (!snapPath) return { snap: null, path: null, error: "no snapshot configured" };
	if (snapshotCache && snapshotLoadedFrom === snapPath) return { snap: snapshotCache, path: snapPath };
	if (!existsSync(snapPath)) return { snap: null, path: snapPath, error: `snapshot file not found: ${snapPath}` };
	snapshotCache = JSON.parse(readFileSync(snapPath, "utf-8")) as ReSnapshot;
	snapshotLoadedFrom = snapPath;
	return { snap: snapshotCache, path: snapPath };
}

/** Live mode: analyze a host binary with Ghidra headless on demand, then read the snapshot. */
function analyzeLive(binaryPath: string): ReSnapshot {
	const ghidra = process.env.GHIDRA_HOME?.trim();
	if (!ghidra || !existsSync(join(ghidra, "support", "analyzeHeadless"))) {
		throw new Error("live mode requires GHIDRA_HOME (Ghidra install dir) and the JDK");
	}
	const headless = join(ghidra, "support", "analyzeHeadless");
	const jdk = process.env.RE_JDK_HOME?.trim();
	const scripts = process.env.RE_GHIDRA_SCRIPTS?.trim() || join(ghidra, "Ghidra", "Features", "PyGhidra", "ghidra_scripts");
	const stat = statSync(binaryPath);
	if (!stat.isFile()) throw new Error(`binary not found: ${binaryPath}`);
	const outPath = `${binaryPath}.resnapshot.json`;
	const cachePath = `${binaryPath}.resnapshot.cache.json`;
	if (existsSync(cachePath) && statSync(cachePath).mtimeMs >= stat.mtimeMs) {
		snapshotCache = JSON.parse(readFileSync(cachePath, "utf-8")) as ReSnapshot;
		snapshotLoadedFrom = cachePath;
		return snapshotCache;
	}
	const proj = `/tmp/ghidra_live_${Date.now()}_${process.pid}`;
	const args = [join(headless, "analyzeHeadless"), proj, "live", "-import", binaryPath,
		"-overwrite", "-analysisTimeoutPerFile", "900", "-scriptPath", scripts,
		"-postScript", "ExportReSnapshot.java", outPath];
	if (process.env.RE_PROCESSOR?.trim()) args.splice(args.indexOf("-postScript"), 0, "-processor", process.env.RE_PROCESSOR.trim());
	execFileSync(args[0], args.slice(1), { env: { ...process.env, JAVA_HOME: jdk ?? process.env.JAVA_HOME ?? "" }, timeout: 900_000, stdio: "pipe" });
	if (!existsSync(outPath)) throw new Error("Ghidra analysis produced no snapshot");
	shutilCopy(outPath, cachePath);
	snapshotCache = JSON.parse(readFileSync(cachePath, "utf-8")) as ReSnapshot;
	snapshotLoadedFrom = cachePath;
	return snapshotCache;
}

function shutilCopy(src: string, dst: string): void {
	const { copyFileSync } = require("node:fs") as typeof import("node:fs");
	copyFileSync(src, dst);
}

function resolveBinary(argPath: string | undefined): string {
	const p = (argPath ?? process.env.RE_BINARY_PATH ?? "").trim();
	if (!p) throw new Error("no binary path given (arg binary_path or env RE_BINARY_PATH)");
	const root = process.env.RE_WORKSPACE_ROOT?.trim().replace(/\/+$/, "");
	if (root && p.startsWith("/tmp/workspace")) {
		return join(root, p.slice("/tmp/workspace".length).replace(/^\/+/, ""));
	}
	return p;
}

const TOOL_SPECS: Array<{
	name: string;
	description: string;
	inputSchema: Record<string, unknown>;
}> = [
	{
		name: "re_list_functions",
		description: "List all functions of the analyzed binary (name, entry address, size).",
		inputSchema: {
			type: "object",
			properties: {
				binary_path: { type: "string", description: "Optional host path of the binary (live mode)." },
			},
		},
	},
	{
		name: "re_decompile",
		description: "Get the Ghidra-decompiled C code of one function (by name or entry address).",
		inputSchema: {
			type: "object",
			properties: {
				function: { type: "string", description: "Function name or entry address (e.g. FUN_00101450)." },
				binary_path: { type: "string", description: "Optional host path of the binary (live mode)." },
			},
			required: ["function"],
		},
	},
	{
		name: "re_disassemble",
		description: "Get the instruction listing of one function (by name or entry address).",
		inputSchema: {
			type: "object",
			properties: {
				function: { type: "string", description: "Function name or entry address." },
				binary_path: { type: "string", description: "Optional host path of the binary (live mode)." },
			},
			required: ["function"],
		},
	},
	{
		name: "re_strings",
		description: "List defined strings in the binary with their addresses.",
		inputSchema: {
			type: "object",
			properties: {
				binary_path: { type: "string", description: "Optional host path of the binary (live mode)." },
			},
		},
	},
	{
		name: "re_entry_info",
		description: "Get general info: processor, endianness, address size, image base, entry points.",
		inputSchema: {
			type: "object",
			properties: {
				binary_path: { type: "string", description: "Optional host path of the binary (live mode)." },
			},
		},
	},
];

function findFn(snap: ReSnapshot, needle: string): FnInfo | null {
	const n = needle.trim().toLowerCase();
	return (
		snap.functions.find((f) => f.name.toLowerCase() === n) ??
		snap.functions.find((f) => f.entry.toLowerCase() === n) ??
		snap.functions.find((f) => f.name.toLowerCase().includes(n)) ??
		null
	);
}

function dispatch(name: string, args: Record<string, unknown>): unknown {
	const explicit = typeof args.binary_path === "string" ? (args.binary_path as string) : undefined;
	const { snap, error } = loadSnapshot(explicit ? undefined : process.env.RE_SNAPSHOT_PATH);
	if (!snap) {
		// live mode fallback
		const bin = resolveBinary(explicit);
		const live = analyzeLive(bin);
		return dispatchOn(name, live, args, true);
	}
	return dispatchOn(name, snap, args, false);
}

function dispatchOn(name: string, snap: ReSnapshot, args: Record<string, unknown>, live: boolean): unknown {
	switch (name) {
		case "re_list_functions":
			return {
				processor: snap.processor,
				big_endian: snap.big_endian,
				live,
				count: snap.functions.length,
				functions: snap.functions.map((f) => ({ name: f.name, entry: f.entry, size: f.size })),
			};
		case "re_decompile": {
			const f = findFn(snap, String(args.function ?? ""));
			if (!f) return { error: `function not found: ${args.function}` };
			return { name: f.name, entry: f.entry, size: f.size, decompiled: truncate(f.decompiled) };
		}
		case "re_disassemble": {
			const f = findFn(snap, String(args.function ?? ""));
			if (!f) return { error: `function not found: ${args.function}` };
			return { name: f.name, entry: f.entry, size: f.size, disasm: f.disasm };
		}
		case "re_strings":
			return { count: snap.strings.length, strings: snap.strings };
		case "re_entry_info":
			return {
				entry_points: snap.entry_points,
				language: snap.language,
				processor: snap.processor,
				big_endian: snap.big_endian,
				address_size: snap.address_size,
				image_base: snap.image_base,
				live,
			};
		default:
			throw new Error(`unknown tool: ${name}`);
	}
}

function negotiateProtocolVersion(requested: unknown): string {
	if (typeof requested === "string" && (SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(requested)) {
		return requested;
	}
	return SUPPORTED_PROTOCOL_VERSIONS[0];
}

function main(): void {
	let inFlight = 0;
	let stdinClosed = false;
	const maybeExit = (): void => {
		if (stdinClosed && inFlight === 0) process.exit(0);
	};

	const handleLine = async (line: string): Promise<void> => {
		const trimmed = line.trim();
		if (!trimmed) return;
		let req: JsonRpcRequest;
		try {
			req = JSON.parse(trimmed) as JsonRpcRequest;
		} catch {
			return;
		}
		const id = req.id ?? null;
		const method = typeof req.method === "string" ? req.method : "";
		if (method === "initialize") {
			sendResult(id, {
				protocolVersion: negotiateProtocolVersion((req.params as Record<string, unknown>)?.protocolVersion),
				capabilities: { tools: { listChanged: false } },
				serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
			});
			return;
		}
		if (method === "notifications/initialized" || method.startsWith("notifications/")) return;
		if (method === "tools/list") {
			sendResult(id, { tools: TOOL_SPECS });
			return;
		}
		if (method === "ping") {
			sendResult(id, {});
			return;
		}
		if (method === "tools/call") {
			const params = (req.params ?? {}) as Record<string, unknown>;
			const toolName = typeof params.name === "string" ? params.name : "";
			const toolArgs = (params.arguments ?? {}) as Record<string, unknown>;
			inFlight++;
			try {
				const result = dispatch(toolName, toolArgs);
				sendResult(id, {
					content: [{ type: "text", text: JSON.stringify(result) }],
					isError: !!(result as Record<string, unknown>).error,
				});
			} catch (err) {
				const msg = err instanceof Error ? err.message : String(err);
				sendResult(id, { content: [{ type: "text", text: `ERROR: ${msg}` }], isError: true });
			} finally {
				inFlight--;
				maybeExit();
			}
			return;
		}
		if (method !== undefined && id !== null) {
			sendError(id, -32601, `method not found: ${method}`);
		}
	};

	const rl = createInterface({ input: process.stdin });
	rl.on("line", (line) => {
		void handleLine(line);
	});
	rl.on("close", () => {
		stdinClosed = true;
		maybeExit();
	});
}

main();

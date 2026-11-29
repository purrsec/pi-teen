export interface CallTraceNode {
	type?: string;
	from?: string;
	to?: string;
	value?: string;
	gas?: string;
	gasUsed?: string;
	input?: string;
	output?: string;
	error?: string;
	revertReason?: string;
	calls?: CallTraceNode[];
}

interface ParityTraceEntry {
	type?: string;
	action?: {
		callType?: string;
		from?: string;
		to?: string;
		value?: string;
		gas?: string;
		input?: string;
		init?: string;
		refundAddress?: string;
	};
	result?: {
		gasUsed?: string;
		output?: string;
		address?: string;
		code?: string;
	};
	error?: string;
	traceAddress?: number[];
}

/**
 * Convert Parity/Erigon/OpenEthereum `trace_transaction` flat array into a Geth `callTracer`-shaped tree.
 */
export function parityTracesToCallTree(entries: unknown): CallTraceNode | null {
	if (!Array.isArray(entries) || entries.length === 0) return null;
	const byPath = new Map<string, CallTraceNode>();
	let root: CallTraceNode | null = null;

	for (const raw of entries) {
		if (!raw || typeof raw !== "object") continue;
		const e = raw as ParityTraceEntry;
		const addrPath = Array.isArray(e.traceAddress) ? e.traceAddress : [];
		const key = addrPath.join(".");
		const action = e.action ?? {};
		const result = e.result ?? {};

		const node: CallTraceNode = {
			type: (action.callType ?? e.type ?? "CALL").toUpperCase(),
			from: action.from,
			to: action.to ?? result.address ?? action.refundAddress,
			value: action.value ?? "0x0",
			gas: action.gas,
			gasUsed: result.gasUsed,
			input: action.input ?? action.init,
			output: result.output,
			...(e.error ? { error: e.error } : {}),
			calls: [],
		};
		byPath.set(key, node);

		if (addrPath.length === 0) {
			root = node;
		} else {
			const parentKey = addrPath.slice(0, -1).join(".");
			const parent = byPath.get(parentKey);
			if (parent) {
				if (!parent.calls) parent.calls = [];
				parent.calls.push(node);
			}
		}
	}

	return root;
}

function selectorOf(input?: string): string | null {
	if (!input || typeof input !== "string") return null;
	const s = input.trim().toLowerCase();
	if (s.startsWith("0x") && s.length >= 10) return s.slice(0, 10);
	return null;
}

function isNonZeroHex(v?: string): boolean {
	if (!v || typeof v !== "string") return false;
	const s = v.trim().toLowerCase();
	if (!s || s === "0" || s === "0x" || s === "0x0") return false;
	return !/^0x0+$/.test(s);
}

/**
 * Render a deterministic, compact, readable call tree from a `callTracer` JSON object.
 */
export function formatCallTree(trace: unknown, maxDepth = 32, maxNodes = 250): string {
	if (!trace || typeof trace !== "object") return "(no call trace available)";
	if (Array.isArray(trace)) {
		const converted = parityTracesToCallTree(trace);
		if (!converted) return "(empty trace)";
		return formatCallTree(converted, maxDepth, maxNodes);
	}

	const lines: string[] = [];
	let count = 0;
	let truncated = false;

	const walk = (node: CallTraceNode, depth: number): void => {
		if (count >= maxNodes) {
			truncated = true;
			return;
		}
		if (depth > maxDepth) {
			lines.push(`${"  ".repeat(depth)}... (max depth ${maxDepth} reached)`);
			return;
		}
		count++;

		const indent = "  ".repeat(depth);
		const callType = (node.type ?? "CALL").toUpperCase();
		const from = node.from ?? "?";
		const to = node.to ?? "(create)";
		const parts: string[] = [];

		const sel = selectorOf(node.input);
		if (sel) parts.push(`selector=${sel}`);
		if (isNonZeroHex(node.value)) parts.push(`value=${node.value}`);
		if (node.gasUsed) parts.push(`gasUsed=${node.gasUsed}`);

		const meta = parts.length > 0 ? ` (${parts.join(", ")})` : "";
		const err = node.error
			? ` [ERROR: ${node.error}${node.revertReason ? ` — ${node.revertReason}` : ""}]`
			: node.revertReason
				? ` [REVERT: ${node.revertReason}]`
				: "";

		lines.push(`${indent}[${depth}] ${callType} ${from} -> ${to}${meta}${err}`);

		if (Array.isArray(node.calls)) {
			for (const child of node.calls) {
				if (child && typeof child === "object") {
					walk(child, depth + 1);
				}
			}
		}
	};

	walk(trace as CallTraceNode, 0);
	if (truncated) {
		lines.push(`... (truncated at ${maxNodes} call frames)`);
	}
	return lines.join("\n");
}

/**
 * Check recursively whether an address (already lowercased) appears as `from` or `to` in a call trace.
 */
export function traceTouchesAddress(trace: unknown, lowerAddr: string): boolean {
	if (!trace || typeof trace !== "object") return false;
	if (Array.isArray(trace)) {
		return trace.some((item) => traceTouchesAddress(item, lowerAddr));
	}
	const node = trace as CallTraceNode;
	if (typeof node.from === "string" && node.from.toLowerCase() === lowerAddr) return true;
	if (typeof node.to === "string" && node.to.toLowerCase() === lowerAddr) return true;
	if (Array.isArray(node.calls)) {
		return node.calls.some((child) => traceTouchesAddress(child, lowerAddr));
	}
	return false;
}

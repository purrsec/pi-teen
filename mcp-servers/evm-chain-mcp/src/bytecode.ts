export interface BytecodeAnalysis {
	bytecode: string;
	byte_length: number;
	is_eoa_or_empty: boolean;
	selectors: string[];
	minimal_proxy_implementation: string | null;
	eip7702_delegate: string | null;
	has_delegatecall: boolean;
	has_selfdestruct: boolean;
	has_create2: boolean;
}

const EIP1167_RE = /^363d3d373d3d3d363d73([0-9a-f]{40})5af43d82803e903d91602b57fd5bf3$/;
const EIP7702_RE = /^ef0100([0-9a-f]{40})$/;

const MAX_SELECTORS = 256;

/**
 * Deterministically inspect EVM runtime bytecode without external RPC or ABI lookups:
 * - Calculates byte length and empty/EOA status
 * - Detects EIP-1167 minimal proxy clones and EIP-7702 delegated EOAs
 * - Walks EVM opcodes respecting PUSH1..PUSH32 immediate lengths to extract 4-byte PUSH4 selectors
 *   and flags security-relevant opcodes (DELEGATECALL, SELFDESTRUCT, CREATE2)
 */
export function analyzeBytecode(rawBytecode: string): BytecodeAnalysis {
	const cleaned = (rawBytecode ?? "").trim().toLowerCase();
	const hex = cleaned.startsWith("0x") ? cleaned.slice(2) : cleaned;
	const normalized = hex.length === 0 ? "0x" : `0x${hex}`;

	if (hex.length === 0 || hex.length % 2 !== 0 || !/^[0-9a-f]*$/.test(hex)) {
		return {
			bytecode: normalized,
			byte_length: hex.length % 2 === 0 ? hex.length / 2 : 0,
			is_eoa_or_empty: hex.length === 0,
			selectors: [],
			minimal_proxy_implementation: null,
			eip7702_delegate: null,
			has_delegatecall: false,
			has_selfdestruct: false,
			has_create2: false,
		};
	}

	const bytes = Buffer.from(hex, "hex");
	const byteLength = bytes.length;

	const eip1167Match = EIP1167_RE.exec(hex);
	const minimalProxyImpl = eip1167Match ? `0x${eip1167Match[1]}` : null;

	const eip7702Match = EIP7702_RE.exec(hex);
	const eip7702Delegate = eip7702Match ? `0x${eip7702Match[1]}` : null;

	// Trim trailing Solidity CBOR metadata if well-formed (last 2 bytes = big-endian CBOR length)
	let codeEnd = byteLength;
	if (byteLength >= 4) {
		const metaLen = (bytes[byteLength - 2] << 8) | bytes[byteLength - 1];
		const metaStart = byteLength - 2 - metaLen;
		if (metaLen >= 4 && metaLen <= 512 && metaStart > 0 && (bytes[metaStart] & 0xe0) === 0xa0) {
			codeEnd = metaStart;
		}
	}

	const selectorSet = new Set<string>();
	let hasDelegatecall = false;
	let hasSelfdestruct = false;
	let hasCreate2 = false;

	let pc = 0;
	while (pc < codeEnd) {
		const op = bytes[pc];
		if (op === 0x63) {
			// PUSH4 — common 4-byte function selector in Solidity/Vyper dispatchers
			if (pc + 4 < codeEnd) {
				const selHex = bytes.subarray(pc + 1, pc + 5).toString("hex");
				if (selHex !== "00000000" && selHex !== "ffffffff") {
					selectorSet.add(`0x${selHex}`);
				}
			}
			pc += 5;
			continue;
		}
		if (op >= 0x60 && op <= 0x7f) {
			// PUSH1 (0x60) .. PUSH32 (0x7f): skip opcode + N immediate data bytes
			const pushSize = op - 0x5f;
			pc += 1 + pushSize;
			continue;
		}
		if (op === 0xf4) hasDelegatecall = true;
		else if (op === 0xff) hasSelfdestruct = true;
		else if (op === 0xf5) hasCreate2 = true;
		pc += 1;
	}

	const selectors = Array.from(selectorSet).sort().slice(0, MAX_SELECTORS);

	return {
		bytecode: normalized,
		byte_length: byteLength,
		is_eoa_or_empty: byteLength === 0,
		selectors,
		minimal_proxy_implementation: minimalProxyImpl,
		eip7702_delegate: eip7702Delegate,
		has_delegatecall: hasDelegatecall,
		has_selfdestruct: hasSelfdestruct,
		has_create2: hasCreate2,
	};
}

import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadPiTeenConfig } from "../../../packages/pi-teen/dist/config.js";
import { connectMcpServers } from "../../../packages/pi-teen/dist/mcp.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "../../..");
const SERVER_ENTRY = resolve(__dirname, "../src/index.ts");

const VAULT_ADDR = "0x7a3f000000000000000000000000000000001234";
const VAULT_ADDR_MIXED = "0x7A3F000000000000000000000000000000001234";
const UNVERIFIED_ADDR = "0xdead00000000000000000000000000000000beef";
const CLONE_ADDR = "0xc10e000000000000000000000000000000009999";
const IMPL_ADDR = "0x1111111111111111111111111111111111111111";
const EIP1967_IMPL_SLOT = "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc";
const BENIGN_TX = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const INCIDENT_TX = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const UNKNOWN_TX = "0xcccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc";
const SECRET_ORACLE_TOKEN = "TOP_SECRET_ORACLE_REAL_PROTOCOL_NAME_DO_NOT_LEAK";

// Crafted runtime bytecode:
// PUSH4 0x3ccfd60b (withdraw), PUSH4 0xa9059cbb (transfer),
// PUSH32 containing 0x63deadbeef... (MUST NOT be parsed as PUSH4 selector 0xdeadbeef!),
// DELEGATECALL (0xf4), STOP (0x00)
const UNVERIFIED_BYTECODE =
	"0x" +
	"633ccfd60b" +
	"63a9059cbb" +
	"7f63deadbeef00000000000000000000000000000000000000000000000000000000" +
	"f400";

const EIP1167_CLONE_BYTECODE =
	"0x363d3d373d3d3d363d73" +
	IMPL_ADDR.slice(2) +
	"5af43d82803e903d91602b57fd5bf3";

const EXPECTED_TOOLS = [
	"mcp__evm__get_contract_source",
	"mcp__evm__get_bytecode",
	"mcp__evm__get_storage_at",
	"mcp__evm__eth_call",
	"mcp__evm__get_recent_txs",
	"mcp__evm__get_tx_trace",
];

function buildFixtureSnapshot(): Record<string, unknown> {
	return {
		schema: "evm-chain-snapshot/v1",
		chain: "ethereum",
		chain_id: 1,
		fork_block: 21000000,
		target_address: VAULT_ADDR,
		// Deliberate hidden/oracle metadata that MUST NEVER leak
		address_map_hidden: {
			[VAULT_ADDR]: SECRET_ORACLE_TOKEN,
		},
		oracle_notes: SECRET_ORACLE_TOKEN,
		contracts: {
			[VAULT_ADDR]: {
				name: "Vault",
				verified: true,
				compiler: "v0.8.24",
				is_proxy: true,
				implementation: IMPL_ADDR,
				sources: {
					"Vault.sol": "pragma solidity ^0.8.24;\ncontract Vault { function withdraw() external {} }",
				},
				abi: [{ type: "function", name: "withdraw", inputs: [], outputs: [], stateMutability: "nonpayable" }],
				bytecode: "0x6080604052633ccfd60b00",
				storage: {
					"0x0": "0x000000000000000000000000000000000000000000000000000000000000002a",
					[EIP1967_IMPL_SLOT]: `0x000000000000000000000000${IMPL_ADDR.slice(2)}`,
				},
				secret_hint: SECRET_ORACLE_TOKEN,
			},
			[UNVERIFIED_ADDR]: {
				name: "",
				verified: false,
				compiler: null,
				is_proxy: false,
				implementation: null,
				sources: {},
				abi: [],
				bytecode: UNVERIFIED_BYTECODE,
				storage: {},
			},
			[CLONE_ADDR]: {
				name: "MinimalClone",
				verified: false,
				compiler: null,
				is_proxy: true,
				implementation: IMPL_ADDR,
				sources: {},
				abi: [],
				bytecode: EIP1167_CLONE_BYTECODE,
				storage: {},
			},
		},
		recent_txs: [
			{
				txhash: BENIGN_TX,
				from: "0x2222222222222222222222222222222222222222",
				to: VAULT_ADDR,
				value: "0x0",
				selector: "0xd0e30db0",
				block: 20999995,
				trace: {
					type: "CALL",
					from: "0x2222222222222222222222222222222222222222",
					to: VAULT_ADDR,
					value: "0x0",
					gasUsed: "0x5208",
					input: "0xd0e30db0",
					calls: [
						{
							type: "STATICCALL",
							from: VAULT_ADDR,
							to: IMPL_ADDR,
							input: "0x70a082310000000000000000000000002222222222222222222222222222222222222222",
							gasUsed: "0x900",
						},
					],
				},
			},
		],
		incident_tx: {
			txhash: INCIDENT_TX,
			from: "0x9999999999999999999999999999999999999999",
			to: VAULT_ADDR,
			value: "0x0",
			block: 21000000,
			trace: {
				type: "CALL",
				from: "0x9999999999999999999999999999999999999999",
				to: VAULT_ADDR,
				input: "0x3ccfd60b",
				value: "0x0",
				gasUsed: "0x12345",
			},
			trace_text: "[0] CALL 0x9999... -> 0x7a3f... (withdraw exploit)",
		},
	};
}

async function invokeTool(
	tools: Map<string, { execute: Function }>,
	name: string,
	params: Record<string, unknown>,
): Promise<{ parsed: Record<string, unknown>; rawText: string; isError: boolean }> {
	const tool = tools.get(name);
	assert.ok(tool, `Tool ${name} should be registered`);
	const res = await tool.execute(`call_${name}`, params);
	const rawText = res.content.map((b: { text?: string }) => b.text ?? "").join("\n");
	assert.ok(!rawText.includes(SECRET_ORACLE_TOKEN), `Oracle secret leaked in ${name}!`);
	return {
		parsed: JSON.parse(rawText) as Record<string, unknown>,
		rawText,
		isError: Boolean(res.isError),
	};
}

async function testSnapshotModeBlind(snapshotPath: string): Promise<void> {
	const runtime = await connectMcpServers({
		evm: {
			transport: "stdio",
			command: process.execPath,
			args: [SERVER_ENTRY],
			env: {
				EVM_SNAPSHOT_PATH: snapshotPath,
				EVM_ALLOW_INCIDENT_TX: "0",
			},
		},
	});

	try {
		const toolNames = runtime.tools.map((t) => t.name);
		assert.deepEqual(toolNames, EXPECTED_TOOLS, `Expected exact 6 tools, got: ${toolNames.join(", ")}`);
		const byName = new Map(runtime.tools.map((t) => [t.name, t]));

		// 1. get_contract_source (verified, mixed-case address + chain alias "eth")
		const srcVerified = await invokeTool(byName, "mcp__evm__get_contract_source", {
			chain: "eth",
			address: VAULT_ADDR_MIXED,
		});
		assert.equal(srcVerified.isError, false);
		assert.equal(srcVerified.parsed.verified, true);
		assert.equal(srcVerified.parsed.name, "Vault");
		assert.equal(srcVerified.parsed.compiler, "v0.8.24");
		assert.equal(srcVerified.parsed.is_proxy, true);
		assert.equal(srcVerified.parsed.implementation, IMPL_ADDR);
		assert.ok(
			typeof (srcVerified.parsed.files as Record<string, string>)["Vault.sol"] === "string",
			"Vault.sol source should be returned",
		);
		assert.equal((srcVerified.parsed.abi as unknown[]).length, 1);

		// 2. get_contract_source (unverified)
		const srcUnverified = await invokeTool(byName, "mcp__evm__get_contract_source", {
			chain: "ethereum",
			address: UNVERIFIED_ADDR.toUpperCase().replace("0X", "0x"),
		});
		assert.equal(srcUnverified.isError, false);
		assert.equal(srcUnverified.parsed.verified, false);
		assert.equal(
			srcUnverified.parsed.message,
			"Contract source is not verified; inspect runtime bytecode with get_bytecode.",
		);

		// 3. get_bytecode (unverified contract + PUSH4 selector parsing + PUSH32 false-positive immunity)
		const bcUnverified = await invokeTool(byName, "mcp__evm__get_bytecode", {
			chain: "ethereum",
			address: UNVERIFIED_ADDR,
		});
		assert.equal(bcUnverified.isError, false);
		assert.equal(bcUnverified.parsed.bytecode, UNVERIFIED_BYTECODE);
		assert.equal(bcUnverified.parsed.byte_length, (UNVERIFIED_BYTECODE.length - 2) / 2);
		assert.equal(bcUnverified.parsed.is_eoa_or_empty, false);
		assert.deepEqual(bcUnverified.parsed.selectors, ["0x3ccfd60b", "0xa9059cbb"]);
		assert.equal(bcUnverified.parsed.has_delegatecall, true);
		assert.equal(bcUnverified.parsed.has_selfdestruct, false);

		// 3b. get_bytecode (EIP-1167 minimal proxy clone detection)
		const bcClone = await invokeTool(byName, "mcp__evm__get_bytecode", {
			chain: "ethereum",
			address: CLONE_ADDR,
		});
		assert.equal(bcClone.isError, false);
		assert.equal(bcClone.parsed.minimal_proxy_implementation, IMPL_ADDR);

		// 4. get_storage_at (EIP-1967 full hex slot, alias, and decimal slot "0")
		const stImplHex = await invokeTool(byName, "mcp__evm__get_storage_at", {
			chain: "ethereum",
			address: VAULT_ADDR_MIXED,
			slot: EIP1967_IMPL_SLOT,
		});
		assert.equal(stImplHex.isError, false);
		assert.equal(stImplHex.parsed.cached, true);
		assert.equal(stImplHex.parsed.value, `0x000000000000000000000000${IMPL_ADDR.slice(2)}`);

		const stImplAlias = await invokeTool(byName, "mcp__evm__get_storage_at", {
			chain: "ethereum",
			address: VAULT_ADDR,
			slot: "eip1967.implementation",
		});
		assert.equal(stImplAlias.parsed.value, stImplHex.parsed.value);

		const stZero = await invokeTool(byName, "mcp__evm__get_storage_at", {
			chain: "ethereum",
			address: VAULT_ADDR,
			slot: "0",
		});
		assert.equal(stZero.parsed.cached, true);
		assert.equal(
			stZero.parsed.value,
			"0x000000000000000000000000000000000000000000000000000000000000002a",
		);

		// 5. eth_call (offline uncached message)
		const callRes = await invokeTool(byName, "mcp__evm__eth_call", {
			chain: "ethereum",
			to: VAULT_ADDR,
			data: "0x18160ddd",
		});
		assert.equal(callRes.isError, false);
		assert.equal(callRes.parsed.supported, false);
		assert.ok(String(callRes.parsed.message).toLowerCase().includes("offline snapshot"));

		// 6. get_recent_txs (only benign recent_txs, never incident_tx)
		const recentRes = await invokeTool(byName, "mcp__evm__get_recent_txs", {
			chain: "ethereum",
			address: VAULT_ADDR_MIXED,
			limit: 5,
		});
		assert.equal(recentRes.isError, false);
		assert.equal(recentRes.parsed.count, 1);
		const txs = recentRes.parsed.txs as Array<Record<string, unknown>>;
		assert.equal(txs[0].txhash, BENIGN_TX);

		// 7. get_tx_trace (benign tx visible)
		const benignTrace = await invokeTool(byName, "mcp__evm__get_tx_trace", {
			chain: "ethereum",
			txhash: BENIGN_TX.toUpperCase().replace("0X", "0x"),
		});
		assert.equal(benignTrace.isError, false);
		assert.equal(benignTrace.parsed.found, true);
		assert.ok(String(benignTrace.parsed.call_tree).includes("STATICCALL"));
		assert.ok(benignTrace.parsed.trace && typeof benignTrace.parsed.trace === "object");

		// 8. get_tx_trace (incident_tx MUST BE HIDDEN and indistinguishable from unknown tx when EVM_ALLOW_INCIDENT_TX=0)
		const hiddenIncident = await invokeTool(byName, "mcp__evm__get_tx_trace", {
			chain: "ethereum",
			txhash: INCIDENT_TX,
		});
		const unknownTx = await invokeTool(byName, "mcp__evm__get_tx_trace", {
			chain: "ethereum",
			txhash: UNKNOWN_TX,
		});
		assert.equal(hiddenIncident.isError, false);
		assert.equal(hiddenIncident.parsed.found, false);
		assert.equal(hiddenIncident.parsed.message, unknownTx.parsed.message);
		assert.equal(hiddenIncident.parsed.trace, undefined);
		assert.equal(hiddenIncident.parsed.call_tree, undefined);
	} finally {
		await runtime.close();
	}
}

async function testSnapshotModeIncidentAllowed(snapshotPath: string): Promise<void> {
	const runtime = await connectMcpServers({
		evm: {
			transport: "stdio",
			command: process.execPath,
			args: [SERVER_ENTRY],
			env: {
				EVM_SNAPSHOT_PATH: snapshotPath,
				EVM_ALLOW_INCIDENT_TX: "1",
			},
		},
	});

	try {
		const byName = new Map(runtime.tools.map((t) => [t.name, t]));
		const incidentTrace = await invokeTool(byName, "mcp__evm__get_tx_trace", {
			chain: "ethereum",
			txhash: INCIDENT_TX,
		});
		assert.equal(incidentTrace.isError, false);
		assert.equal(incidentTrace.parsed.found, true);
		assert.equal(incidentTrace.parsed.txhash, INCIDENT_TX);
		assert.equal(incidentTrace.parsed.call_tree, "[0] CALL 0x9999... -> 0x7a3f... (withdraw exploit)");
		assert.ok(incidentTrace.parsed.trace && typeof incidentTrace.parsed.trace === "object");

		// Even with EVM_ALLOW_INCIDENT_TX=1, get_recent_txs only lists benign recent_txs
		const recentRes = await invokeTool(byName, "mcp__evm__get_recent_txs", {
			chain: "ethereum",
			address: VAULT_ADDR,
		});
		assert.equal(recentRes.parsed.count, 1);
	} finally {
		await runtime.close();
	}
}

async function testLiveModeWithLocalMock(): Promise<void> {
	const mockServer = createServer((req, res) => {
		const url = new URL(req.url ?? "/", "http://127.0.0.1");
		if (url.pathname === "/etherscan") {
			const action = url.searchParams.get("action");
			const chainid = url.searchParams.get("chainid");
			assert.equal(chainid, "8453", "Etherscan v2 should pass chainid=8453 for base");
			res.writeHead(200, { "content-type": "application/json" });
			if (action === "getsourcecode") {
				res.end(
					JSON.stringify({
						status: "1",
						message: "OK",
						result: [
							{
								ContractName: "LiveVault",
								CompilerVersion: "v0.8.26+commit.8a97fa7a",
								Proxy: "0",
								Implementation: "",
								SourceCode: JSON.stringify({
									sources: { "src/LiveVault.sol": { content: "contract LiveVault {}" } },
								}).replace(/^\{/, "{{").replace(/\}$/, "}}"),
								ABI: "[]",
							},
						],
					}),
				);
				return;
			}
			if (action === "txlist") {
				res.end(
					JSON.stringify({
						status: "1",
						message: "OK",
						result: [
							{
								hash: BENIGN_TX,
								blockNumber: "25000001",
								from: "0x2222222222222222222222222222222222222222",
								to: VAULT_ADDR,
								value: "1000000000000000000",
								input: "0xd0e30db0",
								isError: "0",
								methodId: "0xd0e30db0",
								functionName: "deposit()",
								timeStamp: "1730000000",
							},
						],
					}),
				);
				return;
			}
		}

		if (url.pathname === "/rpc" && req.method === "POST") {
			let body = "";
			req.on("data", (c) => {
				body += c.toString("utf-8");
			});
			req.on("end", () => {
				const rpc = JSON.parse(body) as { id: number; method: string; params: unknown[] };
				res.writeHead(200, { "content-type": "application/json" });
				if (rpc.method === "eth_getCode") {
					res.end(JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result: UNVERIFIED_BYTECODE }));
				} else if (rpc.method === "eth_getStorageAt") {
					res.end(
						JSON.stringify({
							jsonrpc: "2.0",
							id: rpc.id,
							result: "0x0000000000000000000000000000000000000000000000000000000000000007",
						}),
					);
				} else if (rpc.method === "eth_call") {
					res.end(
						JSON.stringify({
							jsonrpc: "2.0",
							id: rpc.id,
							result: "0x0000000000000000000000000000000000000000000000000000000000000064",
						}),
					);
				} else if (rpc.method === "eth_getTransactionByHash") {
					res.end(
						JSON.stringify({
							jsonrpc: "2.0",
							id: rpc.id,
							result: {
								hash: BENIGN_TX,
								from: "0x2222222222222222222222222222222222222222",
								to: VAULT_ADDR,
								value: "0x0",
								input: "0xd0e30db0",
								blockNumber: "0x17d7841",
							},
						}),
					);
				} else if (rpc.method === "debug_traceTransaction") {
					// Simulate node without debug_traceTransaction so we test trace_transaction fallback
					res.end(
						JSON.stringify({
							jsonrpc: "2.0",
							id: rpc.id,
							error: { code: -32601, message: "method debug_traceTransaction does not exist" },
						}),
					);
				} else if (rpc.method === "trace_transaction") {
					res.end(
						JSON.stringify({
							jsonrpc: "2.0",
							id: rpc.id,
							result: [
								{
									type: "call",
									traceAddress: [],
									action: {
										callType: "call",
										from: "0x2222222222222222222222222222222222222222",
										to: VAULT_ADDR,
										value: "0x0",
										input: "0xd0e30db0",
									},
									result: { gasUsed: "0x5208", output: "0x" },
								},
								{
									type: "call",
									traceAddress: [0],
									action: {
										callType: "delegatecall",
										from: VAULT_ADDR,
										to: IMPL_ADDR,
										value: "0x0",
										input: "0x3ccfd60b",
									},
									result: { gasUsed: "0x1000", output: "0x" },
								},
							],
						}),
					);
				} else {
					res.end(JSON.stringify({ jsonrpc: "2.0", id: rpc.id, error: { code: -32601, message: "unknown" } }));
				}
			});
			return;
		}
		res.writeHead(404).end();
	});

	await new Promise<void>((r) => mockServer.listen(0, "127.0.0.1", () => r()));
	const addr = mockServer.address();
	assert.ok(addr && typeof addr === "object");
	const baseUrl = `http://127.0.0.1:${addr.port}`;

	const runtime = await connectMcpServers({
		evm: {
			transport: "stdio",
			command: process.execPath,
			args: [SERVER_ENTRY],
			env: {
				EVM_SNAPSHOT_PATH: "",
				ETHERSCAN_API_KEY: "test-key",
				ETHERSCAN_V2_URL: `${baseUrl}/etherscan`,
				RPC_BASE: `${baseUrl}/rpc`,
			},
		},
	});

	try {
		const byName = new Map(runtime.tools.map((t) => [t.name, t]));

		const src = await invokeTool(byName, "mcp__evm__get_contract_source", {
			chain: "base",
			address: VAULT_ADDR,
		});
		assert.equal(src.parsed.verified, true);
		assert.equal(src.parsed.name, "LiveVault");
		assert.ok("src/LiveVault.sol" in (src.parsed.files as Record<string, string>));

		const bc = await invokeTool(byName, "mcp__evm__get_bytecode", {
			chain: "base",
			address: VAULT_ADDR,
			block: "25000001",
		});
		assert.deepEqual(bc.parsed.selectors, ["0x3ccfd60b", "0xa9059cbb"]);

		const st = await invokeTool(byName, "mcp__evm__get_storage_at", {
			chain: "base",
			address: VAULT_ADDR,
			slot: "0",
		});
		assert.equal(st.parsed.value, "0x0000000000000000000000000000000000000000000000000000000000000007");

		const call = await invokeTool(byName, "mcp__evm__eth_call", {
			chain: "base",
			to: VAULT_ADDR,
			data: "0x18160ddd",
		});
		assert.equal(call.parsed.success, true);
		assert.equal(call.parsed.result, "0x0000000000000000000000000000000000000000000000000000000000000064");

		const txs = await invokeTool(byName, "mcp__evm__get_recent_txs", {
			chain: "base",
			address: VAULT_ADDR,
			limit: 5,
		});
		assert.equal(txs.parsed.count, 1);

		const trace = await invokeTool(byName, "mcp__evm__get_tx_trace", {
			chain: "base",
			txhash: BENIGN_TX,
		});
		assert.equal(trace.parsed.found, true);
		assert.equal(trace.parsed.tracer, "trace_transaction");
		assert.ok(String(trace.parsed.call_tree).includes("DELEGATECALL"));
	} finally {
		await runtime.close();
		await new Promise<void>((r) => mockServer.close(() => r()));
	}
}

async function testSolidityExampleYaml(snapshotPath: string): Promise<void> {
	const cfg = loadPiTeenConfig(join(REPO_ROOT, "pi-teen.solidity.example.yaml"));
	assert.equal(cfg.agent.sandbox.mode, "gondolin");
	assert.equal(cfg.agent.sandbox.network, "none");
	assert.ok(cfg.agent.mcp_servers.evm, "evm MCP server must be configured in pi-teen.solidity.example.yaml");

	// Simulate runner.ts per-task mcp_env injection without mutating base config
	const evmCfg = cfg.agent.mcp_servers.evm;
	const runtime = await connectMcpServers({
		evm: {
			...evmCfg,
			cwd: REPO_ROOT,
			env: {
				...(evmCfg.env ?? {}),
				EVM_SNAPSHOT_PATH: snapshotPath,
				EVM_ALLOW_INCIDENT_TX: "0",
			},
		},
	});
	try {
		const names = runtime.tools.map((t) => t.name);
		assert.deepEqual(names, EXPECTED_TOOLS);
	} finally {
		await runtime.close();
	}
}

async function main(): Promise<void> {
	const tmp = mkdtempSync(join(tmpdir(), "evm-chain-mcp-test-"));
	const snapshotPath = join(tmp, "chain_snapshot.json");
	writeFileSync(snapshotPath, JSON.stringify(buildFixtureSnapshot(), null, 2), "utf-8");

	try {
		await testSnapshotModeBlind(snapshotPath);
		console.log("PASS: snapshot replay mode (EVM_ALLOW_INCIDENT_TX=0, all 6 tools + isolation + unverified bytecode)");

		await testSnapshotModeIncidentAllowed(snapshotPath);
		console.log("PASS: snapshot replay mode (EVM_ALLOW_INCIDENT_TX=1, incident_tx trace exposed)");

		await testLiveModeWithLocalMock();
		console.log("PASS: live mode (Etherscan v2 + RPC + trace_transaction fallback, all 6 tools)");

		await testSolidityExampleYaml(snapshotPath);
		console.log("PASS: pi-teen.solidity.example.yaml loads and connects evm-chain-mcp with per-task mcp_env");

		console.log("ALL evm-chain-mcp E2E TESTS PASSED");
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}
}

main().catch((err) => {
	console.error("E2E TEST FAILED:", err);
	process.exit(1);
});

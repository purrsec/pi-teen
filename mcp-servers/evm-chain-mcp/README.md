# evm-chain-mcp

Dual-mode MCP server (JSON-RPC 2.0 over stdio, newline-delimited JSON) providing identical read-only EVM chain inspection tools in both **offline snapshot replay** (training / deterministic benchmarks) and **live production** (Etherscan API v2 + QuickNode / archive RPC).

## Modes

### 1. Offline Snapshot Replay Mode
Set `EVM_SNAPSHOT_PATH=/path/to/chain_snapshot.json` (schema `evm-chain-snapshot/v1`).
- 100% offline, zero outbound HTTP requests.
- `EVM_ALLOW_INCIDENT_TX=0` (default / unset): blind audit mode — `get_tx_trace` only exposes traces in `recent_txs` and hides `incident_tx`.
- `EVM_ALLOW_INCIDENT_TX=1` (or `true`): incident analysis mode — `get_tx_trace` can also inspect `incident_tx`.
- Oracle/hidden fields (e.g. `address_map_hidden`) are never loaded or exposed.

### 2. Live Mode
Leave `EVM_SNAPSHOT_PATH` unset.
- `ETHERSCAN_API_KEY`: Etherscan API v2 key (`https://api.etherscan.io/v2/api?chainid=...`)
- `RPC_<CHAIN>`: Archive RPC URLs (`RPC_ETHEREUM`, `RPC_BSC`, `RPC_ARBITRUM`, `RPC_BASE`, `RPC_POLYGON`, `RPC_OPTIMISM`, `RPC_AVALANCHE`, `RPC_LINEA`, `RPC_SONIC`, ...)

## Tools

| Tool | Arguments | Description |
|------|-----------|-------------|
| `get_contract_source` | `chain, address` | Verified source files, compiler, proxy/implementation, ABI |
| `get_bytecode` | `chain, address, block?` | Runtime bytecode, byte length, PUSH4 4-byte selectors, EIP-1167/7702 & opcode flags |
| `get_storage_at` | `chain, address, slot, block?` | Raw 32-byte storage slot (supports 0x hex, decimal index, EIP-1967 aliases) |
| `eth_call` | `chain, to, data, block?` | Read-only contract call (live RPC or cached snapshot) |
| `get_recent_txs` | `chain, address, limit?` | Recent benign transactions touching `address` |
| `get_tx_trace` | `chain, txhash` | Decoded call tree + raw `callTracer` JSON (fallback `trace_transaction` in live mode) |

## Usage

```bash
# Run directly on Node >= 22.19 (no build required)
EVM_SNAPSHOT_PATH=/path/to/chain_snapshot.json node mcp-servers/evm-chain-mcp/src/index.ts

# Typecheck / test
npm --prefix mcp-servers/evm-chain-mcp run typecheck
npm --prefix mcp-servers/evm-chain-mcp run test
```

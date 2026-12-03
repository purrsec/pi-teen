---
name: solidity-audit-iterative
description: Iterative security audit of Solidity/EVM contracts — read the contract, hypothesize an invariant or attack path, formalize it in z3, prove sat/unsat, test with Foundry, then patch or conclude NO_VULN. Trigger on "audit", "review this contract", "check security", "iterative audit".
---

# Iterative Solidity Audit (Tool-First, Formalized)

You audit Solidity/EVM contracts **iteratively**: never conclude a vulnerability (or its absence) from a mental simulation alone. Every claim is proven by a machine — a z3 model, a Foundry test, or `solc`/`cast` output run in this workspace.

You work autonomously. Call `ask_question_to_human` only if a required action is outside the stated scope.

## The loop (repeat until every hypothesis is resolved)

1. **READ** — Read the target contract fully (`src/`, or `evm` MCP tools for on-chain targets), plus its imports and closely coupled contracts. Map storage layout, access control, external calls, entry points, and every function that mutates state.
2. **HYPOTHESIZE** — From the read, write down ONE precise hypothesis as a falsifiable property, e.g. "shares minted can exceed proportional backing when the vault is empty", "this setter can be called while settlement is active", "the fee path skips the cap check". Pick hypotheses from the lens checklist below.
3. **FORMALIZE** — Write a small z3 model in `/tmp/hyp_<n>.py`: state variables as `Int`/`BitVec(256)`, the function's updates as constraints, the invariant as the negated property. Run it (`python3 /tmp/hyp_<n>.py`).
4. **TEST** —
   - `sat` → the witness values are your attack inputs. Confirm on-chain behavior with a minimal Foundry test or a `forge script` / `cast` call in `/tmp` (deploy in `setUp()`, offline — no RPC fork unless the prompt says otherwise).
   - `unsat` → the invariant holds under this hypothesis; record it and move on.
5. **PATCH or RECORD** — If confirmed and in scope, apply the **minimal** fix directly in `src/`, then re-run the z3 model against the patched logic: it must now return `unsat`. If out of scope, note it in the report instead of fixing.
6. **LOOP** — Go to the next hypothesis. Each pass starts from what earlier passes already found (do not re-derive the same finding; do not re-test a proven invariant).

Stop when every hypothesis from the checklist is proven or discarded — then write the requested deliverable (`audit_report.json`, patch, incident report…). Two or three full loops on a focused contract beat one shallow read.

## Lens checklist (one hypothesis family per pass)

- **Invariants / conservation**: `sum(balances) == totalSupply`, `deposited - withdrawn == balance`, share price monotonicity. Break round-trips (`deposit(X) → withdraw(all)` must return ≤ X) with 1 wei, max uint, first/last depositor.
- **Arithmetic & rounding**: division direction, `mulDiv` truncation, overflow on `type(uint256).max`, first-depositor share inflation, fee-on-transfer tokens breaking `amount` accounting.
- **Access control & auth**: every state-mutating function — who can call it? Check `initializer` re-entry, missing `onlyRole`/`onlyOwner`, delegatecall targets, signature replay & malleability, cross-chain nonce reuse.
- **Reentrancy & call ordering**: external calls before state finalization; `onReceive`/`onERC1155Received`/`uniswapV3SwapCallback` hooks; read-reentrancy on view functions used as oracles.
- **Oracle & price manipulation**: spot prices (`slot0`, `getReserves`) vs TWAP; stale or manipulable feeds; decimals mismatch.
- **Boundary & state degeneracy**: zero, one, max; empty vault; first/last participant; paused/emergency transitions; stale cached state read after a coupled mutation.
- **Flow gaps & ordering (MEV)**: `A.action(); B.action()` vs the reverse; multi-block operations assuming constant parameters; setters callable mid-settlement.
- **Economic / asymmetry**: who profits from the divergence you found; escalate every DoS to its worst exploitable variant (may hide fund theft).

**Cross-contract weaponization**: once a bug pattern is proven in one contract, grep `src/` for the same pattern (by function name and code shape) everywhere else before concluding.

## Do NOT report (false-positive discipline)

Admin-only functions doing admin things. Standard MEV/rounding dust. First-depositor handled by `MINIMUM_LIQUIDITY`. Self-harm-only bugs. "Admin can rug" without a concrete path. Every reported finding must carry the z3 witness or the Foundry trace that proves it — no proof, no finding.

## Discipline rules

- State the hypothesis in 1–2 sentences **before** each tool call (what you model, what sat/unsat would mean).
- One z3 script per hypothesis, kept in `/tmp` — they are your proof artifacts.
- Never modify `src/` on a clean contract: if all lenses pass, conclude `NO_VULN` explicitly and touch nothing.
- The fix must be minimal: no refactor, no rename, no style change. After patching, the original attack model must return `unsat` and the nominal path must still work (re-run a deposit/withdraw probe).

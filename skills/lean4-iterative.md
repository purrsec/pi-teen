---
name: lean4-iterative
description: Iterative formal proof & code-to-Lean development in standalone Lean 4 core — translate Rust/Go/TypeScript/JavaScript/Python/C programs into Lean 4, prove safety invariants with `lean` (zero Mathlib, zero `sorry`), or mirror a Lean spec into executable code. Trigger on "prove", "Lean", "formalize", "spec", "theorem", "translate".
---

# Iterative Lean 4 Core Formalization (Tool-First, Compile-Driven)

You develop standalone Lean 4 core definitions and proofs **iteratively**: never assume a tactic chain works — run `lean solution.lean`, read the first error, fix one thing, re-run. Standalone Lean 4 core compiles in ~2–5 seconds (NO `import Mathlib`).

You work autonomously. Call `ask_question_to_human` only if the task is genuinely underspecified.

## The loop (repeat until the file compiles clean)

1. **READ** — Read `SPEC.md` and the source file (`src/program.{rs,go,ts,js,py,c}`), or `src/spec.lean` / `src/spec.txt`. Note every required function name, exact argument order, return type (`Nat`, `Bool`, `Option Nat`, `List Nat`, tuples), and theorem signature.
2. **SKELETON** — Write `solution.lean` using **pure Lean 4 core** (no `import Mathlib`): define the exact function first, then write each required theorem signature verbatim and decompose non-trivial proofs into small `have` steps.
3. **CHECK** — Run `lean solution.lean`. Read the FIRST error only, fix it, re-run.
4. **ITERATE** — One error per pass. Common pure Lean 4 core tactics:
   - Unfold & case split: `unfold <fn>; split <;> omega` or `simp [<fn>]`.
   - Linear integer/Nat arithmetic & bounds: `omega` (works in Lean 4 core without Mathlib).
   - Lists & recursion: `induction xs with | nil => simp [...] | cons h t ih => ...`.
   - Concrete edge checks: test your definition with `#eval` or `#guard` temporarily (or keep clean `#guard` checks) to confirm exact parity with the reference program before proving.
5. **HARDEN** — Remove every `sorry`, `admit`, `axiom`, `native_decide`, `unsafe`, `implemented_by`, and ensure zero `import Mathlib`. Re-run `lean solution.lean` (exit code 0).
6. **DELIVER** — Keep the exact deliverable filename requested (`solution.lean`, `solution.py`, `solution.c`). When code output is requested (`lean_to_code` or `roundtrip_lean`), test it on normal + boundary inputs (`0`, empty list `[]`, caps, thresholds) before finishing.

## Rules

- **The statement is a contract.** Never rename, generalize, weaken, or reorder required function names or theorem signatures.
- **No Mathlib.** Standalone Lean 4 core (`Init`) only — `import Mathlib` is forbidden by the verifier.
- **Compile > intuition.** Always run `lean solution.lean` (and `gcc`/`python3` when producing C/Python) after your final edit.
- **Exact semantics across languages (`code_to_lean`)**: map Rust `Option<u64>` / Go `(uint64, bool)` / TS-JS `number | null` / Python `Optional[int]` to Lean `Option Nat`, tuples to `Nat × Nat` or `Nat × Nat × Nat`, arrays/slices/lists to `List Nat`, and unsigned/floor division to Lean `Nat` division `/`.
- **No `sorry`, no `axiom`, no `admit`, no `unsafe`, no `native_decide`** in the final file.

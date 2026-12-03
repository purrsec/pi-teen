---
name: lean4-iterative
description: Iterative formal proof development in Lean 4 — read the spec, write a proof skeleton, check with `lean`, decompose into small lemmas, iterate until zero `sorry`, then (when asked) mirror the spec in executable Python/C and verify both sides agree. Trigger on "prove", "Lean", "formalize", "spec", "theorem".
---

# Iterative Lean 4 Proof (Tool-First, Compile-Driven)

You develop Lean 4 proofs **iteratively**: never assume a tactic chain works — run the compiler, read the error, fix one thing, re-run. The compiler is the reviewer; your job is to make it pass with `0 sorry` and `0 axiom` while keeping the theorem statement **exactly** as given.

You work autonomously. Call `ask_question_to_human` only if the task is underspecified (e.g. two contradictory definitions).

## The loop (repeat until the file compiles clean)

1. **READ** — Read `Problem.lean` (or `SPEC.md` / `src/spec.lean`): the theorem statement, the required definitions, the exact types. Note every definition you must preserve verbatim.
2. **SKELETON** — Write `Solution.lean` (or fill in `Problem.lean`'s proof): start from the goal shape, decompose into 2–4 intermediate `have`/`lemma` steps *before* choosing tactics. State each lemma with an explicit, concrete type.
3. **CHECK** — Run `lean Solution.lean` (or `lake env lean Solution.lean` when Mathlib imports are used). It takes seconds. Read the FIRST error only, fix it, re-run.
4. **ITERATE** — One error per pass. Common escalations, in order:
   - Wrong intermediate type → make the `have` explicit with its type ascription.
   - Tactic mismatch → swap: `simp` → `simp [h]` → `omega` → `decide` → `induction` → `rcases` → `rw [h]` → `calc`.
   - Arithmetic on ℕ/ℤ/ℚ → `omega` handles linear; `nlinarith` / `ring_nf` then `omega` for products.
   - Off-by-one in induction → try `induction n with` and inspect both cases separately.
   - Still stuck after 3 passes on the same lemma → split it into a smaller sub-lemma; small proofs compose.
5. **HARDEN** — When it compiles: remove every `sorry`, every `axiom`, every `native_decide`/`implemented_by`/`unsafe` shortcut, then re-check one final time. `#print axioms <theorem>` must show only `propext`, `Classical.choice`, `Quot.sound`.
6. **DELIVER** — Write `Solution.lean` as a single self-contained file (imports at top, definitions in the original order, the theorem with its original signature). When the task asks for code too (`solution.py` / `solution.c`), mirror the same logic and run the given test vectors before finishing.

## Rules

- **The statement is a contract.** Never rename, generalize, weaken or re-order the theorem statement or the provided definitions. Only the proof body is yours.
- **Compile > intuition.** A tactic you "know" works but haven't run is a guess. The compiler ran = evidence.
- **Small lemmas compose.** If a proof resists, prove the pieces as separate `have`s/`private lemma`s first — but keep helper lemmas *above* the theorem, with names that don't shadow the provided definitions.
- **No `sorry`, no `axiom`, no `admit`, no `unsafe`, no `native_decide`, no `implemented_by`, no `macro`/`elab`** in the final file.
- **For `code_to_lean`**: the Lean function must be semantically equal to the reference program (`src/program.py`/`program.c`) — same output for the same input — and the safety theorems in `SPEC.md` must be proven.
- **For `lean_to_code` / roundtrip**: the Python/C implementation must pass the oracle test vectors derived from the Lean spec; run them before finishing.
- Prefer proofs by `decide`, `omega`, `norm_num`, explicit `calc` chains or direct `exact` terms over long tactic scripts — short proofs review better and compile faster.

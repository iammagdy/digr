# DT-20261209-x-replies

- **Task:** Support reading the model-first mapper's `x_`-prefixed reply flag for "without replies" filtering.
- **Cause:** Model-mapped flags carry the `x_` prefix, so the reply-flag match missed them and "without replies" stayed partial.
- **Fix:** Opt-in only on the model-first mapper (`src/lib/agentMission/filters.ts`, `src/lib/agentMission/enforcement.ts`), restricted to boolean-shaped flag keys.
- **Compatibility:** Legacy pricing and non-model-first paths remain byte-identical.
- **Tests:** `tests/dt-20261209-x-reply-flag.test.ts`.
- **Gates:** Head of Code Review Gate 1 r1 RED -> r2 GREEN.

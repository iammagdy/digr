# O-COMPOSER-CUT — Composer Paste & Length Feedback

- **Task:** `O-COMPOSER-CUT` (NON-money UI change)
- **Branch:** `team/O-COMPOSER-CUT` from `origin/main` (`dd10c09855b171ae7f5249bf7e0d9417d1a67643`)
- **Plan:** `/srv/diger-team/architect2/work/O-COMPOSER-CUT/STEPS.md` (`sha256: 5a0cc75f0895f4bcb650e3e7b0896eb6a3867598389e406b5e68661810a75d59`)

## Changes
1. **`src/lib/chat/messageLimit.ts`** (new): Exports `DEFAULT_CHAT_MESSAGE_CHARS = 4000` as the single shared numeric default.
2. **`src/functions/shared/rateLimits.ts`**: Uses `DEFAULT_CHAT_MESSAGE_CHARS` in `configuredCap("CHAT_MAX_MESSAGE_CHARS", DEFAULT_CHAT_MESSAGE_CHARS)` while keeping the server-only override and 413 refusal intact.
3. **`src/lib/agentMission/customerActions.ts`**: Replaces `const MAX_TEXT = 4000;` at line 42 in place with `import { DEFAULT_CHAT_MESSAGE_CHARS as MAX_TEXT } from "../chat/messageLimit";` (`numstat: 1 1`).
4. **`src/app/dashboard/chat/components/Composer.tsx`**:
   - Removes `maxLength={2000}` so long pastes stay intact and editable.
   - Computes `remaining = limit - value.length`, `overLimit = remaining < 0`, `nearLimit = remaining >= 0 && remaining <= 200`.
   - Shows muted counter (`#chat-length-count`, `متبقٍّ {N} حرفًا`) from 3,800 through 4,000 inclusive.
   - Shows live warning (`#chat-length-warning`, `role="status"`, `aria-atomic="true"`, `text-warning`) at 4,001+ and blocks both button and form submit without clearing the draft or disabling the paperclip attachment control.
5. **`tests/o-composer-cut.dom.test.tsx`** (new) & **`tests/agent-chat-route.test.ts`**: Added jsdom component matrix (both `hero=true` and `hero=false`) and server 413/400 refusal regression test.

## Verification
- **Fail-first on base:** `tests/o-composer-cut.dom.test.tsx` (`24 failed`), `tests/agent-chat-route.test.ts` + `tests/chat-plans-phase3.test.ts` (`11 passed`).
- **Focused + 12 regression suites:** `3/3` (`35/35` tests) and `12/12` (`179/179` tests) passed under `heavy.lock`.
- **Mutant checks:** `11/11` mutants (`M1`–`M11`) killed (`EXIT=1`).
- **D-0274 push gate:** `npx tsc --noEmit` (`0` errors), `npm run agent:typecheck` (`0` errors), `vitest related` on the 6 code/test paths passed (`0` failures).

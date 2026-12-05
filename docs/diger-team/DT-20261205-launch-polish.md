# DT-20261205-launch-polish (non-money; D-0444 respected)

One PR for the small open items after `#777` (thinking line). Nothing here touches a price, a point, the ledger, a reserve or a settle.

## Changes
- **Honest «still reading» line (item 1).** `agent/src/discoveryProgress.ts`: while a source call (read, search or source-details lookup) has been in flight for 3 s (`STILL_READING_AFTER_MS`) and the quiet clock falls due, the watch writes the next of seven «reading» sentences (marks `thinking`, `reading`, `live_line`), one every 12 s up to the 7th (84 s), instead of staying silent; the longest silence is 15 s, also when reads overlap (the wait is capped 3 s from the moment the line fell due). A read that ends before it has run 3 s releases the due line as a normal thinking sentence. After the 7th line the design rule applies (nothing more until a real line); nothing is written after the plan card or after dispose.
- **Cap 3 → 7 sentences (item 5, D3).** The thinking ladder now has seven different sentences (12 s apart, up to 84 s); the cap is the number of sentences. All 14 sentences are the Designer's final text.
- **Slow / stalled notice on time (item 5, D5).** `src/lib/agentMission/customerView.ts`: the 90 s / 180 s notice measures from the last event that is not a line the quiet watch wrote (`THINKING_COUNT_KEY`).
- **Unmarked progress no longer swaps the headline (item 4).** `customerView.ts`: the headline is the newest marked line or the price-step line; the model's own note and page lines are skipped.
- **Queue sentence once (item 2), no «still working» under the pause notice (item 3).** `src/components/mission/AgentMissionCard.tsx`.
- **`RAW_STORE` moved to `agent/src/rawStore.ts` (item 6)**; `runState.ts` no longer imports the progress module.
- **Wording (item 8).** `src/app/dashboard/requests/page.tsx`: «لم تتوفر سجلات كافية» → «لم تتوفر نتائج كافية».
- **Admin note removed (item 10).** `src/components/admin/UserSheet.tsx`: the sentence about sensitive services under «حساب أعمال موثّق» (the flag gates nothing since `mayUseSensitive` returns true).
- Dropped: item 7 (C3 prefill is on main since `#776`). Item 9: not a code bug (see below).

## Item 9 (not changed)
`tests/agent-relevance-and-pricing.test.ts` «the SDK's own total is a list-price ESTIMATE» reads `agent/node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts`. It fails only where `npm ci --prefix agent` was not run (ENOENT); CI runs it. No code or price file is involved.

## Tests
New: `tests/launch-polish-view.test.ts`, `tests/launch-polish-card.test.tsx`, `tests/launch-polish-wording.test.ts`, `tests/raw-store-module.test.ts`. Changed: `tests/mission-progress-3-thinking.test.ts`, `tests/mission-progress-2-visible.test.ts`.

## Not proven
The real model and the live card (QA's 0-point live runs), the card at 390 px, the new Arabic sentences until the Designer confirms them.

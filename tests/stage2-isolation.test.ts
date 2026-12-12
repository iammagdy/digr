import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * STAGE 2 (docs/STAGE-2.md): nothing in this branch changes what a customer sees while the flags are off. Proof by the import graph: only the WIRING files below import a Stage 2
 * module, and each of them reads a `DIGER_STAGE2_*` flag (off when unset) before it does anything new. A new importer must be added here on purpose, with its own flag test.
 */
const WIRING: ReadonlyArray<string> = [
  "agent/src/compiled.ts", // S2/S5: applies the card edits it is GIVEN and asks the Stage 2 cards only when told (`questionCards`)
  "agent/src/runMission.ts", // S2/S5/S6: the edits only when DIGER_STAGE2_ASK_CARD is on; the question cards only when DIGER_STAGE2_QUESTION_CARDS is on; live snapshots only when DIGER_STAGE2_LIVE_SHEET is on
  "src/app/api/missions/[id]/route.ts", // S3/S4: «ask_edit» answers 404 and the GET sends no «askCard» unless DIGER_STAGE2_ASK_CARD is on for the viewer
  "src/app/api/missions/[id]/live/route.ts", // S7: 404 unless DIGER_STAGE2_LIVE_SHEET is on for the viewer
  "src/components/mission/AskCard.tsx", // S4: draws only the card the server sent
  "src/hooks/useLiveSheet.ts", // S8: asks the live route only when the page enables it; the route is 404 while the flag is off
  "src/components/mission/LiveSheetGrid.tsx", // S9: draws only what the live route sent
  "src/components/mission/LiveSheetCards.tsx", // S10: draws only what the live route sent
  "src/components/mission/LiveSheetParts.tsx", // the live sheet's dot, counter, bar and status line: draws only what the route sent (the whitelisted work-log lines)
  "src/hooks/useLiveRows.ts", // the live sheet's rows on screen: keeps the rows the route sent and picks the window to ask; reached only through the panel above
  "src/components/mission/LiveSheetPanel.tsx", // S10: polls only when the mission answer says DIGER_STAGE2_LIVE_SHEET is on (requests page)
  "src/components/mission/LiveSheetHost.tsx", // S10: split-view wiring; mounts the live panel/grid only when the page has a sheet from the flagged live route
  "src/components/mission/AgentMissionCard.tsx", // S4: shows the card only when the answer carries it and the page asked for Stage 2 (the requests page)
  "src/app/dashboard/chat/page.tsx", // LAUNCH ROUND: imports only the pure placement rule (the last card of a mission carries the live sheet); the sheet itself appears only when the mission answer says DIGER_STAGE2_LIVE_SHEET is on
];
const ROOT = path.resolve(__dirname, "..");
function files(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name.startsWith(".")) continue;
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) out.push(...files(p));
    else if (/\.(ts|tsx|mjs|js)$/.test(name)) out.push(p);
  }
  return out;
}

describe("Stage 2 modules are reached by tests only", () => {
  it("no file of src/ or agent/src/ outside the stage2 folders imports a stage2 module, except the listed wiring files", () => {
    const prod = [...files(path.join(ROOT, "src")), ...files(path.join(ROOT, "agent", "src"))].filter((f) => !f.includes(`${path.sep}stage2${path.sep}`));
    const importers = prod.filter((f) => /from\s+["'][^"']*\/stage2\/[^"']+["']|import\(\s*["'][^"']*\/stage2\//.test(readFileSync(f, "utf8")));
    expect(importers.map((f) => path.relative(ROOT, f).split(path.sep).join("/")).sort()).toEqual([...WIRING].sort());
  });
});

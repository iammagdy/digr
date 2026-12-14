import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { AllowIndex, loadAllowList, loadTregCatalogIds, scanSourceCode } from "./designGuardsScanner";

/**
 * DT-20261213-trial-points test 11 (PR-C/SPLIT.md row C5): the design guards over EVERY source file the trial task added (PR-A … PR-E, C4b) and the card C5 changed,
 * with an EMPTY allow list: no Arabic regex, no catalog endpoint or provider id, no Arabic word list in any of them. The repo-wide design-guards suite allows a
 * reviewed list of old exceptions; none of these files may use one. The card is an old file: it is scanned with the repo's reviewed list, and the C5 block alone
 * (the sample offer, the continue block and their copy) with an empty one.
 */
const TRIAL_FILES = [
  "agent/src/sampleContinuation.ts",
  "src/lib/agentMission/sampleContinuation.ts",
  "src/lib/trialText.ts",
  "src/lib/trialGrantClient.ts",
  "src/lib/server/signupBonus.ts",
  "src/lib/server/spendGate/trialGate.ts",
  "src/lib/server/spendGate/paidCaller.ts",
  "src/lib/server/chatReminder.ts",
  "src/lib/authCaptchaFlows.ts",
  "src/lib/captcha.ts",
  "src/components/CaptchaWidget.tsx",
  "src/app/api/trial/grant/route.ts",
  "src/app/api/cron/signup-bonus/route.ts",
  "src/app/api/cron/chat-reminder/route.ts",
] as const;

describe("test 11: design guards over every new trial file, no allow list [trial_design_guards]", () => {
  const root = path.resolve(__dirname, "..");
  const catalog = loadTregCatalogIds(path.resolve(root, "data/treg"));
  it.each(TRIAL_FILES)("%s has no design-guard finding [trial_design_guards]", (file) => {
    const code = readFileSync(path.resolve(root, file), "utf8");
    expect(scanSourceCode(file, code, catalog, new AllowIndex()).map((v) => v.formatted)).toEqual([]);
  });
  it("the card: no finding with the reviewed list, and none at all in the C5 sample code [trial_design_guards]", () => {
    const file = "src/components/mission/AgentMissionCard.tsx";
    const code = readFileSync(path.resolve(root, file), "utf8");
    expect(scanSourceCode(file, code, catalog, loadAllowList(path.resolve(root, "tests/fixtures/design-guards-allow.json"))).map((v) => v.formatted)).toEqual([]);
    const c5 = code.split("\n").filter((l) => /SAMPLE_|sampleContinuation|CardSampleContinuation|agent-sample-/.test(l)).join("\n");
    expect(c5.split("\n").length).toBeGreaterThanOrEqual(15);
    expect(scanSourceCode(file, c5, catalog, new AllowIndex()).map((v) => v.formatted)).toEqual([]);
  });
  it("the scanner still fires on a planted finding in a trial file (the guard is live) [trial_design_guards]", () => {
    const file = "src/lib/agentMission/sampleContinuation.ts";
    const planted = `${readFileSync(path.resolve(root, file), "utf8")}\nconst planted = /العيّنة/;\n`;
    expect(scanSourceCode(file, planted, catalog, new AllowIndex()).map((v) => v.rule)).toContain("arabic_regex");
  });
});

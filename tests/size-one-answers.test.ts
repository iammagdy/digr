import { describe, expect, it } from "vitest";
import { createMemoryStore, newMission } from "../agent/src/memoryStore";
import { recordCountQuestion, settleCountAnswer } from "../agent/src/llmPlanner/run";
import { COUNT_TERMINAL_BOTH_AR, COUNT_TERMINAL_COMPANY_AR, countQuestion } from "../src/lib/agentMission/countEvidence";

/**
 * DT-20261205-size-one-pr (D-0468 3): the customer's reply to our count question, read once before any send. Re-asks count toward the cap; past it, the honest end (0 points).
 * Synthetic requests; memory store only.
 */
const REQUEST = "عايز خمسة وعشرين شركة برمجيات";
const MANAGER = { singular: "مدير", plural: "مديرين", forms: ["مدير", "مديرين"] };
async function asked(kind: "company" | "combined" = "company", request = REQUEST) {
  const store = createMemoryStore();
  const mission = newMission({ id: "msn_size_one_ans", user_id: "u", request_text: request, status: "needs_input" });
  store.missions.set(mission.id, mission);
  const ask = kind === "company"
    ? countQuestion({ company: { kind: "ask", candidates: [25], state: "candidates" }, per: null, noun: null, person: null, requestText: request })
    : countQuestion({ company: { kind: "ask", candidates: [], state: "unreadable" }, per: { kind: "ask", proposal: null, isDefault: false }, noun: null, person: MANAGER, requestText: request });
  expect((await recordCountQuestion(store, mission.id, ask)).kind).toBe("ask");
  return { store, mission };
}
const reply = (m: { id: string; request_text: string }, answer: string, request = m.request_text) => ({ id: m.id, request_text: request, answer_text: answer });

describe("settleCountAnswer", () => {
  it("A1c: the tap confirms; the proof is read back on the next run", async () => {
    const { store, mission } = await asked();
    expect(await settleCountAnswer(store, reply(mission, "٢٥ شركة"))).toEqual({ kind: "go", proof: { companies: 25 } });
    expect(await settleCountAnswer(store, reply(mission, "٢٥ شركة"))).toEqual({ kind: "go", proof: { companies: 25 } });
  });
  it("a changed request never inherits the confirmation", async () => {
    const { store, mission } = await asked();
    await settleCountAnswer(store, reply(mission, "٢٥ شركة"));
    expect(await settleCountAnswer(store, reply(mission, "", "عايز ٣٠ شركة"))).toEqual({ kind: "go", proof: null });
  });
  it("B16: «١٠٠ موظف» → the same question again (one re-ask), then the cap → the honest end", async () => {
    const { store, mission } = await asked();
    const again = await settleCountAnswer(store, reply(mission, "١٠٠ موظف"));
    expect(again).toMatchObject({ kind: "ask", ask: { options_ar: ["٢٥ شركة"] } });
    expect(await settleCountAnswer(store, reply(mission, "مش عارف"))).toEqual({ kind: "terminal", text: COUNT_TERMINAL_COMPANY_AR });
  });
  it("A14: over the limit → the over-limit question; a 3rd count question → terminal", async () => {
    const { store, mission } = await asked();
    expect(await settleCountAnswer(store, reply(mission, "٥٠٠١"))).toMatchObject({ kind: "ask", ask: { over_limit: true, open: true } });
    expect(await settleCountAnswer(store, reply(mission, "٩٠٠٧١٩٩٢٥٤٧٤٠٩٩٣"))).toEqual({ kind: "terminal", text: COUNT_TERMINAL_COMPANY_AR });
  });
  it("A17 / A17b: the combined question takes the typed pair; a lone number re-asks; the cap ends with the «both» line", async () => {
    const ok = await asked("combined");
    expect(await settleCountAnswer(ok.store, reply(ok.mission, "١٠ شركات، ٣ مديرين من كل شركة"))).toEqual({ kind: "go", proof: { companies: 10, per_company: 3 } });
    const lone = await asked("combined");
    expect((await settleCountAnswer(lone.store, reply(lone.mission, "١٠"))).kind).toBe("ask");
    expect(await settleCountAnswer(lone.store, reply(lone.mission, "١٠ شركات بحد أقصى ٢٠٠ موظف"))).toEqual({ kind: "terminal", text: COUNT_TERMINAL_BOTH_AR });
  });
  it("Gate 2 r2 P0-1: a decimal mark before or inside the number confirms nothing (re-ask); the integer, with sentence punctuation after it, confirms", async () => {
    for (const bad of ["٫٢٠", "٠٫٢٠", ".٢٠", "٢٠٫٥"]) {
      const { store, mission } = await asked();
      expect(await settleCountAnswer(store, reply(mission, bad))).toMatchObject({ kind: "ask", ask: { kind: "company", options_ar: ["٢٥ شركة"] } });
    }
    for (const good of ["٢٠", "٢٠ شركة.", "٢٠ شركة؟", " ٢٠ ،"]) {
      const { store, mission } = await asked();
      expect(await settleCountAnswer(store, reply(mission, good))).toEqual({ kind: "go", proof: { companies: 20 } });
    }
  });
  it("Gate 2 r2 P0-2: a company question asked with the planner's «companies only» scope proves that scope; one with no scope (or a pre-scope stored confirmation) proves none", async () => {
    const { store, mission } = await asked();
    const scoped = { ...countQuestion({ company: { kind: "ask", candidates: [25], state: "candidates" }, per: null, noun: null, person: null, requestText: REQUEST }), scope: "companies" as const };
    const s2 = createMemoryStore();
    s2.missions.set(mission.id, mission);
    await recordCountQuestion(s2, mission.id, scoped);
    expect(await settleCountAnswer(s2, reply(mission, "٢٥ شركة"))).toEqual({ kind: "go", proof: { companies: 25, scope: "companies" } });
    expect(await settleCountAnswer(store, reply(mission, "٢٥ شركة"))).toEqual({ kind: "go", proof: { companies: 25 } });
  });
  it("no count question pending → go with no proof", async () => {
    const store = createMemoryStore();
    expect(await settleCountAnswer(store, { id: "msn_none", request_text: REQUEST, answer_text: "تمام" })).toEqual({ kind: "go", proof: null });
  });
});

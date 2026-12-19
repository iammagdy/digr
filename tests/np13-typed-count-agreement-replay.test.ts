import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createMemoryStore, newMission } from "../agent/src/memoryStore";
import { readPlannerState, recordCountQuestion, settleCountAnswer, writePlannerState } from "../agent/src/llmPlanner/run";
import { CAPABILITY_SCOPE_YES } from "../agent/src/runMission";
import { COUNT_TERMINAL_BOTH_AR, confirmFromAgreement, confirmFromAnswer, countQuestion, isWholeReplyPlainYes, overLimitQuestion, questionWasShown, type CountAsk } from "../src/lib/agentMission/countEvidence";

/**
 * NP-13 (DT-20261219-np13-typed-count-ok, D-0661) REPLAY of the live R1 (2026-12-19, test account, chat c=7bbf211b…): request «صناع القرار مع الإيميل المهني في ٥ شركات برمجيات في مصر», our question
 * «يناسبك ٥ شركات، ٢ شخص من كل شركة؟» with ONE chip, the customer TYPED «موافق» instead of tapping, and the request ended with the count line (count_unconfirmed, 0 points).
 * Fakes only: the request/question/answer texts of that chat (no PII), a memory store, no model, no provider, no network. The reader is the worker's own `CAPABILITY_SCOPE_YES` (the one plain-yes reader).
 */
const YES = CAPABILITY_SCOPE_YES;
const src = (p: string) => fs.readFileSync(path.resolve(__dirname, "..", p), "utf8");
const R1 = {
  request: "صناع القرار مع الإيميل المهني في ٥ شركات برمجيات في مصر",
  question: "يناسبك ٥ شركات، ٢ شخص من كل شركة؟ لو الأعداد مختلفة، اكتبها بالأرقام.",
  option: "٥ شركات، ٢ شخص من كل شركة",
  typed: "موافق",
};
const live = (): CountAsk => countQuestion({ company: { kind: "ask", candidates: [5], state: "candidates" }, per: { kind: "ask", proposal: 2, isDefault: true }, noun: null, person: null, requestText: R1.request });
const company = (): CountAsk => countQuestion({ company: { kind: "ask", candidates: [20], state: "candidates" }, per: null, noun: null, person: null, requestText: R1.request });
const several = (): CountAsk => countQuestion({ company: { kind: "ask", candidates: [5, 10, 20], state: "candidates" }, per: null, noun: null, person: null, requestText: R1.request });
const openPair = (): CountAsk => countQuestion({ company: { kind: "ask", candidates: [], state: "unreadable" }, per: { kind: "ask", proposal: 2, isDefault: true }, noun: null, person: null, requestText: R1.request });

/** The question is stored AND sent: the mission row carries the chips the customer saw in `plan_public.question_options` (stopForCount writes them with the question; the answer action clears only `question_ar`). */
async function asked(ask: CountAsk, request = R1.request) {
  const store = createMemoryStore();
  const mission = { ...newMission({ id: "msn_np13_replay", user_id: "u", request_text: request, status: "needs_input" }), plan_public: { question_options: ask.options_ar } };
  store.missions.set(mission.id, mission);
  expect((await recordCountQuestion(store, mission.id, ask)).kind).toBe("ask");
  return { store, mission };
}
/** What the worker hands settleCountAnswer after the customer answers: the mission row as it is then (question_ar already null, plan_public kept). */
const reply = (m: { id: string; request_text: string; plan_public?: unknown }, answer: string, request = m.request_text) => ({ id: m.id, request_text: request, answer_text: answer, plan_public: m.plan_public });
const confirmedOf = async (store: ReturnType<typeof createMemoryStore>, id: string) => (await readPlannerState(store, id)).asked.map((a) => a.count?.confirmed ?? null);

describe("NP-13 R0: the fake rebuilds the live R1 question byte for byte", () => {
  it("question text, one chip, the chip means 5 × 2", () => {
    expect(live().question_ar).toBe(R1.question);
    expect(live().options_ar).toEqual([R1.option]);
    expect(live().values).toEqual([{ companies: 5, per_company: 2 }]);
  });
  it("the prototype (no reader): the live typed «موافق» is asked again, then the count line (the bug, replayed)", async () => {
    const { store, mission } = await asked(live());
    expect((await settleCountAnswer(store, reply(mission, R1.typed))).kind).toBe("ask");
    expect(await settleCountAnswer(store, reply(mission, R1.typed))).toEqual({ kind: "terminal", text: COUNT_TERMINAL_BOTH_AR });
  });
});

describe("NP-13 must-pass: a plain typed yes to our one-option question is the tap of that option", () => {
  it("M1 (the live R1 replay): «موافق» → go with 5 × 2, stored as the confirmation, no second question", async () => {
    const { store, mission } = await asked(live());
    expect(await settleCountAnswer(store, reply(mission, R1.typed), YES)).toEqual({ kind: "go", proof: { companies: 5, per_company: 2 } });
    const state = await readPlannerState(store, mission.id);
    expect(state.asked).toHaveLength(1);
    expect(state.asked[0].answer).toBe(R1.typed);
    expect(state.asked[0].count?.confirmed).toEqual({ companies: 5, per_company: 2 });
  });
  it.each(["موافق", "موافق.", "موافق!", "  موافق  ", "موافق،", "تمام", "ايوه", "أيوه", "ايوة", "نعم", "ماشي", "اوك", "أوك", "ok", "OK", "Yes", "نعم، موافق", "تمام تمام", "ايوه. موافق!"])("M2 %s → 5 × 2", async (typed) => {
    const { store, mission } = await asked(live());
    expect(await settleCountAnswer(store, reply(mission, typed), YES)).toEqual({ kind: "go", proof: { companies: 5, per_company: 2 } });
  });
  it("M3: the chip tap is unchanged (same proof, with and without the reader)", async () => {
    for (const y of [undefined, YES]) {
      const { store, mission } = await asked(live());
      expect(await settleCountAnswer(store, reply(mission, R1.option), y)).toEqual({ kind: "go", proof: { companies: 5, per_company: 2 } });
    }
  });
  it("M4: the typed numbers of the printed shape (NP-12) are unchanged (same proof, with and without the reader); other numbers confirm those numbers, never ours", async () => {
    for (const y of [undefined, YES]) {
      const a = await asked(live());
      expect(await settleCountAnswer(a.store, reply(a.mission, R1.option), y)).toEqual({ kind: "go", proof: { companies: 5, per_company: 2 } });
      const b = await asked(live());
      expect(await settleCountAnswer(b.store, reply(b.mission, "٧ شركات، ٣ شخص من كل شركة"), y)).toEqual({ kind: "go", proof: { companies: 7, per_company: 3 } });
      const c = await asked(company());
      expect(await settleCountAnswer(c.store, reply(c.mission, "٣ شركات"), y)).toEqual({ kind: "go", proof: { companies: 3 } });
    }
  });
  it("M5: a one-option company question: the yes confirms the printed company count (the tap's proof, scope included)", async () => {
    const { store, mission } = await asked({ ...company(), scope: "companies" });
    expect(await settleCountAnswer(store, reply(mission, "تمام"), YES)).toEqual({ kind: "go", proof: { companies: 20, scope: "companies" } });
  });
  it("M6: after one unread reply the question is asked again; a yes to that second question confirms (the cap counts questions, the yes is read first)", async () => {
    const { store, mission } = await asked(live());
    expect((await settleCountAnswer(store, reply(mission, "مش عارف"), YES)).kind).toBe("ask");
    expect(await settleCountAnswer(store, reply(mission, "موافق"), YES)).toEqual({ kind: "go", proof: { companies: 5, per_company: 2 } });
  });
  it("M7: the numbers are the stored option's, not the reply's: a reply that is only a yes never changes them", () => {
    expect(confirmFromAgreement({ options_ar: ["x"], values: [{ companies: 9, per_company: 4 }] }, "نعم", YES)).toEqual({ kind: "confirmed", companies: 9, per_company: 4 });
  });
});

describe("NP-13 counter-cases: not an agreement → the existing path (asked again, nothing confirmed)", () => {
  const notConfirmed = async (ask: CountAsk, typed: string, yes: RegExp | null = YES) => {
    const { store, mission } = await asked(ask);
    const r = await settleCountAnswer(store, reply(mission, typed), yes ?? undefined);
    expect(r.kind, typed).toBe("ask");
    expect(await confirmedOf(store, mission.id), typed).toEqual([null, null].slice(0, (await readPlannerState(store, mission.id)).asked.length));
  };
  it.each(["موافق بس ٣ شركات", "موافق بس ٣", "موافق لكن خليهم ٣", "تمام بس عايز ٣ اشخاص", "موافق ٥", "٥ موافق", "موافق 5", "موافق على ٥ شركات و٣ من كل شركة", "موافق بس ثلاثة", "موافق جدا", "ok بس"])("C1 partial yes: %s", (typed) => notConfirmed(live(), typed));
  it.each(["لا", "مش موافق", "لا موافق", "موافق لا", "مش عارف", "ايه ده", "كام سعرها", "موافق؟", "نعمم", "موافقة", "تمامم", "طيب", "..."])("C2 other / negation / question / not a yes word: «%s»", (typed) => notConfirmed(live(), typed));
  it.each(["اجمع المتاح", "ok اجمع المتاح", "اجمع المتاح موافق", "نعم، اجمع المتاح فقط"])("C3 the capability-scope phrase of another question is not an agreement to ours: %s", (typed) => notConfirmed(live(), typed));
  it("C4 a number typed to the combined question: the NP-12 path (none → asked again), with and without the reader", async () => {
    for (const y of [null, YES]) await notConfirmed(live(), "٣ شركات", y);
  });
  it("C5 several options («تقصد كام شركة؟»): a yes does not say which one → asked again", async () => {
    expect(several().options_ar).toHaveLength(3);
    await notConfirmed(several(), "موافق");
  });
  it("C6 no option (the open question, the over-limit retry): nothing to agree to → asked again", async () => {
    expect(openPair().options_ar).toEqual([]);
    await notConfirmed(openPair(), "موافق");
    await notConfirmed(overLimitQuestion(live()), "موافق");
  });
  it("C7 no open count question: no state at all → go with no proof; a yes confirms nothing", async () => {
    const store = createMemoryStore();
    const mission = newMission({ id: "msn_np13_none", user_id: "u", request_text: R1.request, status: "planning" });
    store.missions.set(mission.id, mission);
    expect(await settleCountAnswer(store, reply(mission, "موافق"), YES)).toEqual({ kind: "go", proof: null });
  });
  it("C8 the last bot turn is NOT the count question (a planner question came after it): the yes confirms nothing", async () => {
    const { store, mission } = await asked(live());
    const state = await readPlannerState(store, mission.id);
    state.asked.push({ question_ar: "سؤال تاني من الوكيل؟", answer: null });
    await writePlannerState(store, mission.id, state);
    expect(await settleCountAnswer(store, reply(mission, "موافق"), YES)).toEqual({ kind: "go", proof: null });
    expect(await confirmedOf(store, mission.id)).toEqual([null, null]);
  });
  it("C9 a second yes does nothing: the question is already answered, the stored answer and numbers stay", async () => {
    const { store, mission } = await asked(live());
    expect(await settleCountAnswer(store, reply(mission, "موافق"), YES)).toEqual({ kind: "go", proof: { companies: 5, per_company: 2 } });
    expect(await settleCountAnswer(store, reply(mission, "تمام"), YES)).toEqual({ kind: "go", proof: { companies: 5, per_company: 2 } });
    const state = await readPlannerState(store, mission.id);
    expect(state.asked).toHaveLength(1);
    expect(state.asked[0].answer).toBe("موافق");
  });
  it("C10 a stale question: the request changed since it was asked → the yes confirms nothing", async () => {
    const { store, mission } = await asked(live());
    const r = await settleCountAnswer(store, reply(mission, "موافق", "صناع القرار في ٨ شركات برمجيات في السعودية"), YES);
    expect(r.kind).not.toBe("go");
  });
  it("C11 the cap is unchanged: two unread replies end with the count line (a yes is not one of them)", async () => {
    const { store, mission } = await asked(live());
    expect((await settleCountAnswer(store, reply(mission, "موافق بس ٣"), YES)).kind).toBe("ask");
    expect(await settleCountAnswer(store, reply(mission, "مش عارف"), YES)).toEqual({ kind: "terminal", text: COUNT_TERMINAL_BOTH_AR });
  });
  it("C12 no reader passed → the prototype behaviour (the default is OFF)", async () => {
    await notConfirmed(live(), "موافق", null);
  });
  it("C13 a stored option outside the range is the tap's answer: the over-limit retry, never a confirmation", async () => {
    const { store, mission } = await asked({ ...live(), values: [{ companies: 999999, per_company: 2 }] });
    const r = await settleCountAnswer(store, reply(mission, "موافق"), YES);
    expect(r.kind).toBe("ask");
    if (r.kind === "ask") expect(r.ask.question_ar).toBe(overLimitQuestion(live()).question_ar);
  });
});

describe("NP-13 HoCR G1 P2-1: the question must really have been SHOWN (a stale yes after a failed send is not an agreement)", () => {
  const holdLimit = (): CountAsk => ({ ...company(), values: [{ companies: 3, per_company: null }], options_ar: ["جهّز ٣"], question_ar: "نقدر نجهّز حتى ٣ بحجز مؤقت، تحب نجهّز العدد ده؟", scope: "companies" });
  it("STALE (HoCR probe): Q1 answered «موافق»; Q2 stored but its send failed (the row still shows Q1's chip); the requeue re-reads the old «موافق» → NOT confirmed, same result as without the reader", async () => {
    const runIt = async (yes: RegExp | undefined) => {
      const { store, mission } = await asked(live());
      // Q1: with the reader the yes confirms it; without, it is asked again (the base): either way Q1 is answered by now, Q2 is next
      if (yes) expect(await settleCountAnswer(store, reply(mission, "موافق"), yes)).toEqual({ kind: "go", proof: { companies: 5, per_company: 2 } });
      else await settleCountAnswer(store, reply(mission, R1.option));
      await recordCountQuestion(store, mission.id, holdLimit()); // stored; updateMission(needs_input) failed → the row still holds Q1's chips
      const r = await settleCountAnswer(store, reply(mission, "موافق"), yes);
      return { r, confirmed: await confirmedOf(store, mission.id) };
    };
    const withReader = await runIt(YES);
    expect(withReader.r.kind).not.toBe("go");
    expect(withReader.confirmed[1] ?? null).toBeNull();
    expect(withReader.r).toEqual((await runIt(undefined)).r);
  });
  it("M8: the same two questions when Q2 WAS sent (the row shows Q2's chip): a yes to Q2 confirms Q2's numbers", async () => {
    const { store, mission } = await asked(live());
    expect((await settleCountAnswer(store, reply(mission, "موافق"), YES)).kind).toBe("go");
    const q2 = holdLimit();
    await recordCountQuestion(store, mission.id, q2);
    const sent = { ...mission, plan_public: { question_options: q2.options_ar } };
    expect(await settleCountAnswer(store, reply(sent, "موافق"), YES)).toEqual({ kind: "go", proof: { companies: 3, scope: "companies" } });
  });
  it.each([
    ["no plan_public at all", undefined],
    ["plan_public null", null],
    ["no question_options", {}],
    ["question_options not a list", { question_options: R1.option }],
    ["empty chips", { question_options: [] }],
    ["another question's chip", { question_options: ["جهّز ٣"] }],
    ["the chip plus another", { question_options: [R1.option, "جهّز ٣"] }],
  ])("C14 the shown chips are not this question's (%s) → asked again, nothing confirmed", async (_n, pp) => {
    const { store, mission } = await asked(live());
    const r = await settleCountAnswer(store, { ...reply(mission, "موافق"), plan_public: pp }, YES);
    expect(r.kind).toBe("ask");
    expect(await confirmedOf(store, mission.id)).toEqual([null, null]);
  });
  it("C15 the chip tap does not need the guard (unchanged): a tap is read from its own text, shown or not", async () => {
    const { store, mission } = await asked(live());
    expect(await settleCountAnswer(store, { ...reply(mission, R1.option), plan_public: null }, YES)).toEqual({ kind: "go", proof: { companies: 5, per_company: 2 } });
  });
  it("R-shown: questionWasShown is true only for the exact same chips in the same order", () => {
    expect(questionWasShown(live(), [R1.option])).toBe(true);
    expect(questionWasShown(live(), ["x"])).toBe(false);
    expect(questionWasShown(live(), [])).toBe(false);
    expect(questionWasShown(live(), [R1.option, R1.option])).toBe(false);
    expect(questionWasShown(live(), null)).toBe(false);
    expect(questionWasShown(live(), undefined)).toBe(false);
    expect(questionWasShown(live(), R1.option)).toBe(false);
    expect(questionWasShown(null, [R1.option])).toBe(false);
    expect(questionWasShown({ options_ar: ["a", "b"] }, ["b", "a"])).toBe(false);
    expect(questionWasShown({ options_ar: ["a", "b"] }, ["a", "b"])).toBe(true);
  });
  it("W3: the worker reads the shown chips from the mission row, not from question_ar (the answer action clears question_ar)", () => {
    expect(src("agent/src/llmPlanner/run.ts")).toMatch(/questionWasShown\(last\.count, \(mission\.plan_public as/);
    expect(src("src/lib/agentMission/customerActions.ts")).toMatch(/answer_text: text, status: "queued", question_ar: null/);
  });
});

describe("NP-13 the reader: one plain-yes word at a time, the whole reply and nothing else", () => {
  it("R-flags: a global or sticky reader gives the same answer every call (no lastIndex state)", () => {
    const g = new RegExp(YES.source, "gi");
    const y = new RegExp(YES.source, "iy");
    // two words in one reply: the second match starts in a shorter string, so a kept lastIndex would miss it
    for (const r of [g, y]) { for (let i = 0; i < 3; i += 1) { expect(isWholeReplyPlainYes("نعم تمام", r)).toBe(true); expect(isWholeReplyPlainYes("موافق", r)).toBe(true); } }
  });
  it("R-words: three yes words are the most; four are not", () => {
    expect(isWholeReplyPlainYes("نعم نعم نعم", YES)).toBe(true);
    expect(isWholeReplyPlainYes("نعم نعم نعم نعم", YES)).toBe(false);
  });
  it("R-index (HoCR G1 P2-2): a match that does not start at the start of the rest is never a yes (a reader that is not anchored, or has the m flag)", () => {
    expect(isWholeReplyPlainYes("5 ok", /ok/)).toBe(false);
    expect(isWholeReplyPlainYes("ok ok", /ok/)).toBe(true); // the same reader, every match at the start: still a yes
    expect(isWholeReplyPlainYes("5\nok", /^ok/m)).toBe(false);
    expect(isWholeReplyPlainYes("لا\nok", /^ok/m)).toBe(false);
    expect(isWholeReplyPlainYes("ok", YES)).toBe(true);
  });
  it("R-empty: blanks and marks alone are not a yes", () => {
    for (const t of ["", " ", "...", "،،", "!"]) expect(isWholeReplyPlainYes(t, YES)).toBe(false);
  });
  it("R-shape: no entry / a non-text reply / an entry that does not hold exactly ONE option with ONE value (also a damaged one) is none", () => {
    const v = { companies: 5, per_company: 2 };
    expect(confirmFromAgreement(null, "موافق", YES)).toEqual({ kind: "none" });
    expect(confirmFromAgreement(live(), null, YES)).toEqual({ kind: "none" });
    expect(confirmFromAgreement({ options_ar: [], values: [v] }, "موافق", YES)).toEqual({ kind: "none" });
    expect(confirmFromAgreement({ options_ar: ["a", "b"], values: [v] }, "موافق", YES)).toEqual({ kind: "none" });
    expect(confirmFromAgreement({ options_ar: ["a"], values: [] }, "موافق", YES)).toEqual({ kind: "none" });
    expect(confirmFromAgreement({ options_ar: ["a"], values: [v, v] }, "موافق", YES)).toEqual({ kind: "none" });
    expect(confirmFromAgreement({ options_ar: ["a"], values: [v] }, "موافق", YES)).toEqual({ kind: "confirmed", companies: 5, per_company: 2 });
  });
  it("R-tap-first: confirmFromAnswer still reads the chip text exactly (the agreement is a second reader, not a replacement)", () => {
    expect(confirmFromAnswer(live(), R1.option)).toEqual({ kind: "confirmed", companies: 5, per_company: 2 });
    expect(confirmFromAnswer(live(), R1.typed)).toEqual({ kind: "none" });
  });
});

describe("NP-13 wiring and boundaries", () => {
  it("W1: the worker's count turn passes the one plain-yes reader", () => {
    expect(src("agent/src/runMission.ts")).toMatch(/settleCountAnswer\(store, mission, CAPABILITY_SCOPE_YES\)/);
  });
  it("W2: the count module holds no Arabic letter in code added for the agreement (it is given the reader)", () => {
    const code = src("src/lib/agentMission/countEvidence.ts");
    const block = code.slice(code.indexOf("// ---- NP-13"), code.indexOf("// ---- NP-12:"));
    const noComments = block.split("\n").filter((l) => !l.trim().startsWith("*") && !l.trim().startsWith("/**") && !l.trim().startsWith("//")).join("\n");
    expect(/[\u0600-\u06FF]/.test(noComments)).toBe(false);
  });
});

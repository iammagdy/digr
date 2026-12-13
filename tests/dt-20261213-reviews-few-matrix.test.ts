import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createMemoryStore } from "../agent/src/memoryStore";
import { ingestRows, type IngestDeps } from "../agent/src/items/ingest";
import { ItemStore } from "../agent/src/items/itemStore";
import { hasWrittenBody } from "../agent/src/items/writtenBody";
import { buildMethodology } from "../agent/src/methodology";
import { billedUnits } from "../src/lib/agentMission/billableRows";
import { priceMissionByCode } from "../src/lib/agentMission/price";
import { stagePriceInputs, type PricedPlan } from "../src/lib/agentMission/plan";
import { REVIEWS_ID, SEARCH_ID, FIRST_WRITTEN, W_LATEST, W_SERVICE, W_WRITTEN, bodyOk, lookupFieldMaps, lookupReviewsPlan, lookupToolChoices, mappedReview, rowsOf, runScript, spansAboutService, spansPlain, spansWrittenOnly, type Recorded, type Script } from "./fixtures/dt-20261213-reviews-few/harness";

/**
 * DT-20261213-reviews-few PR-2, the replay matrix of PLAN-v2 3.4-B/C (R1…R11, I7) on the anonymized fixture. The model is scripted by tool name; every price and bill is recomputed (priceMissionByCode, billedUnits), never a constant.
 */
const ALL = rowsOf("reviews_page.json");
const WRITTEN = ALL.filter((r) => String(r.text).trim() !== "");
const STAR_ONLY = ALL.filter((r) => String(r.text).trim() === "");
const LOOKUP_TOPIC = "مطعم ماما نورة الرياض";
const stageOf = (r: Recorded, key = "reviews"): any => (r.result.kind === "plan" ? r.result.plan.stages.find((s) => s.key === key) : undefined);
const judgeCalls = (r: Recorded) => r.calls.filter((c) => c.tool === "judge_sample");
const assumptionsOf = (r: Recorded): string[] => (r.result.kind === "plan" ? ((r.result.understanding.assumptions_ar ?? []) as string[]) : []);
const notesOf = (r: Recorded): string[] => (r.result.kind === "plan" ? (((r.result.plan as any).notes_ar ?? (r.result.plan as any).gaps?.notes_ar ?? []) as string[]) : []);
const allText = (r: Recorded): string => JSON.stringify(r.result.kind === "plan" ? r.result.plan : r.result);

async function deliver(plan: PricedPlan, rows: Array<Record<string, unknown>>) {
  const stage: any = plan.stages.find((s) => s.key === "reviews")!;
  const items = await ItemStore.open(createMemoryStore(), "msn_rvf");
  const deps: IngestDeps = { items, plan, addEvent: async () => undefined };
  await ingestRows(deps, stage, rows.map(mappedReview), { raw: true, now: Date.parse("2026-12-13T12:00:00Z"), targetRows: stage.planned_rows });
  const accepted = items.acceptedRows("reviews") as Array<Record<string, unknown>>;
  const billed = billedUnits({ delivered: accepted.length, unbilledTotal: 0, unbilledInGroup: 0, stageCounts: null } as never).deliveredUnits;
  const excluded = items.excludedItems("reviews");
  return { accepted, billed, excluded };
}

/** the six judge indices of each batch (a batch shorter than six keeps what it has) */
const SIX = () => ({ matching_indices: [0, 1, 2, 3, 4, 5] });
type Over = { words?: string[]; conds?: unknown; total?: number; judge?: Script["answers"][string]; rows?: Array<Record<string, unknown>>; more?: boolean; cursor?: string | null; pick?: number; body?: unknown; extra?: Partial<Script>; fieldMaps?: unknown[]; toolChoices?: unknown[]; accepts?: boolean; plan?: Parameters<typeof lookupReviewsPlan>[0] };
const script = (o: Over = {}): Script => ({
  words: o.words ?? [W_LATEST],
  answers: {
    request_plan: [lookupReviewsPlan({ total: o.total ?? 20, accepts: o.accepts, ...(o.plan ?? {}) })],
    item_conditions: o.conds === undefined ? [spansPlain()] : [o.conds],
    body_check: [o.body === undefined ? bodyOk(FIRST_WRITTEN()) : o.body],
    tool_choice: o.toolChoices ?? lookupToolChoices(),
    field_map: o.fieldMaps ?? lookupFieldMaps(),
    pick_item: [{ index: o.pick ?? 1 }],
    judge_sample: o.judge ?? (() => SIX()),
  },
  pages: { [SEARCH_ID]: { rows: rowsOf("lookup_search.json") }, [REVIEWS_ID]: { rows: o.rows ?? ALL, hasMore: o.more ?? false, nextCursor: o.cursor ?? null } },
  ...(o.extra ?? {}),
});
const FIVE = ALL.slice(0, 5);
const WORDS_BOTH = "هاتلي ٢٠ تقييمات مكتوبة عن الخدمة لمطعم ماما نورة";
const spansBoth = (): unknown => ({
  spans: [{ quote: "هاتلي", role: "filler" }, { quote: "٢٠", role: "count" }, { quote: "تقييمات", role: "item_kind" }, { quote: "مكتوبة", role: "text_only" }, { quote: "عن الخدمة", role: "about" }, { quote: "لمطعم ماما نورة", role: "thing" }],
  about: [{ value: "الخدمة", quote: "عن الخدمة" }], text_only: { asked: true, quote: "مكتوبة" },
});

describe("R1 / R1-null: no condition beyond the customer's plain words", () => {
  it("R1: the plain conditions are proven, so no judge call, no relevance, no text_required, 20 planned, the ratings note, 20 delivered and billed", async () => {
    const r = await runScript(script());
    expect(r.result.kind).toBe("plan");
    if (r.result.kind !== "plan") return;
    const st = stageOf(r);
    expect(judgeCalls(r)).toHaveLength(0);
    expect(st.planned_rows).toBe(20);
    expect(st.yield_share).toBe(1);
    expect(st.relevance).toBeUndefined();
    expect(st.text_required).toBeUndefined();
    expect(st.parent_key ?? null).toBeNull();
    expect(allText(r)).toContain("بعض التقييمات بالنجوم بلا نص");
    expect(r.result.plan.price).toEqual(priceMissionByCode(stagePriceInputs(r.result.plan.stages as never)));
    const got = await deliver(r.result.plan, ALL);
    expect(got.accepted).toHaveLength(20);
    expect(got.accepted.some((x) => !hasWrittenBody(x))).toBe(true);
    expect(got.billed).toBe(20);
  });
  it("R1-null: item_conditions null → today's path: the child's own legacy judge with today's prompt, find_place is never judged, one search probe after the clear pick", async () => {
    const r = await runScript(script({ conds: null, judge: () => ({ matching_indices: [0, 1, 2] }) }));
    expect(judgeCalls(r).length).toBeGreaterThan(0);
    for (const c of judgeCalls(r)) {
      expect(c.user).toContain("Topic: «تقييمات ماما نورة»".replace("تقييمات ماما نورة", "تقييمات مطعم ماما نورة"));
      expect(c.user).not.toContain("Items of:");
      expect(c.user).not.toContain(`Topic: «${LOOKUP_TOPIC}»`);
    }
    expect(r.probes.filter((p) => p.id === SEARCH_ID)).toHaveLength(1);
    expect(r.logs.join("\n")).toMatch(/item_conditions legacy why=no_answer/);
  });
});

describe("R2 family: a subject asked of the written items", () => {
  const aboutScript = (judge: Over["judge"], total = 20): Script => script({ words: [W_SERVICE], conds: spansAboutService(), total, judge });
  it("R2: 4 judge batches over the 33 written rows (10, 10, 10, 3), body text only, the typed criterion, a model-judged relevance with 21 accepted ids, 33 examined / 21 matching, no question", async () => {
    const r = await runScript(aboutScript(() => SIX()));
    expect(r.result.kind).toBe("plan");
    if (r.result.kind !== "plan") return;
    const calls = judgeCalls(r);
    expect(calls).toHaveLength(4);
    for (const c of calls) {
      expect(c.user).toContain("Items of: «مطعم ماما نورة الرياض»");
      expect(c.user).toContain("Topic: «الخدمة»");
      expect(c.user).not.toContain("Brief:");
      expect(c.user).not.toContain("رد صاحب المكان");
    }
    const st = stageOf(r);
    expect(st.relevance).toEqual({
      subject_ar: "محتوى يتحدث فعلًا عن: الخدمة", terms: ["الخدمة"], text_columns: ["text"], min_own_words: 0, review: true, judge: "model",
      criterion: { entity: "", country: "", topic: "الخدمة", items_of: LOOKUP_TOPIC },
      accepted_ids: expect.any(Array),
    });
    expect(st.relevance.accepted_ids).toHaveLength(21);
    expect(st.parent_key ?? null).toBeNull();
    expect(st.sample_examined).toBe(33);
    expect(st.sample_matching).toBe(21);
  });
  it("R2-short: only 4 of 33 match → the finding holds the OBSERVED 4 (question «نحو ٤»), the snapshot holds 4 accepted ids, «take what exists» → a 4-row card with no new judge call", async () => {
    const t1 = await runScript(aboutScript(() => ({ matching_indices: [0] })));
    expect(t1.result.kind).toBe("question");
    if (t1.result.kind !== "question") return;
    expect(t1.result.question_ar).toContain("نحو ٤");
    const snap = (t1.result.scoutSnapshot ?? []).find((s) => s.stepKey === "reviews")!;
    expect(snap.found).toBe(4);
    expect(snap.acceptedIds).toHaveLength(4);
    expect(snap.itemsAbout).toBe("الخدمة");
    const t2 = await runScript({ ...aboutScript(() => ({ matching_indices: [0] })), words: [W_SERVICE, "سلّمني الموجود"], priorScout: JSON.parse(JSON.stringify(t1.result.scoutSnapshot)), exchanges: [{ question: t1.result.question_ar, answer: "سلّمني الموجود" }],
      answers: { ...aboutScript(() => ({ matching_indices: [0] })).answers, request_plan: [lookupReviewsPlan({ total: 20, accepts: true })], item_conditions: [null] } });
    expect(t2.result.kind).toBe("plan");
    if (t2.result.kind !== "plan") return;
    expect(stageOf(t2).planned_rows).toBe(4);
    expect(judgeCalls(t2)).toHaveLength(0);
    expect(stageOf(t2).relevance.accepted_ids).toHaveLength(4);
  });
  it("R2-fail: the judge fails on batch 2 → no finding, no sample_* fields, the honest «could not review» line, a plan at 20", async () => {
    const r = await runScript(aboutScript((_c, n) => (n === 0 ? SIX() : null)));
    expect(r.result.kind).toBe("plan");
    if (r.result.kind !== "plan") return;
    const st = stageOf(r);
    expect(st.sample_examined).toBeUndefined();
    expect(st.sample_matching).toBeUndefined();
    expect(st.planned_rows).toBe(20);
    expect(assumptionsOf(r).join("\n")).toContain("ما قدرناش نراجع عينة النتائج");
  });
});

describe("R3 family: written-only", () => {
  it("R3: no judge call, 100 examined / 33 written, text_required, no relevance, the written-only note, no off-subject line, 67 no_text + 20 accepted + 13 target_reached, billed 20", async () => {
    const r = await runScript(script({ words: [W_WRITTEN], conds: spansWrittenOnly(), total: 20 }));
    expect(r.result.kind).toBe("plan");
    if (r.result.kind !== "plan") return;
    const st = stageOf(r);
    expect(judgeCalls(r)).toHaveLength(0);
    expect(st.sample_examined).toBe(100);
    expect(st.sample_matching).toBe(33);
    expect(st.text_required).toBe(true);
    expect(st.relevance).toBeUndefined();
    expect(allText(r)).toContain("نسلّم المكتوب فقط");
    expect(assumptionsOf(r).join("\n")).not.toContain("خارج الموضوع");
    const got = await deliver(r.result.plan, ALL);
    expect(got.accepted).toHaveLength(20);
    const by = (k: string) => got.excluded.filter((i) => i.reason === k).length;
    expect(by("no_text")).toBe(67);
    expect(by("target_reached")).toBe(13);
    expect(got.billed).toBe(20);
  });
  it("R3-both: a subject AND written-only → text_required and the typed relevance together; no delivered row lacks a body", async () => {
    const r = await runScript(script({ words: [WORDS_BOTH], conds: spansBoth(), total: 20 }));
    expect(r.result.kind).toBe("plan");
    if (r.result.kind !== "plan") return;
    const st = stageOf(r);
    expect(st.text_required).toBe(true);
    expect(st.relevance?.criterion?.topic).toBe("الخدمة");
    const got = await deliver(r.result.plan, ALL);
    expect(got.accepted.every(hasWrittenBody)).toBe(true);
    expect(got.billed).toBe(got.accepted.length);
  });
  it("R10: 100 asked, 33 written exist: the question says what was found; the snapshot keeps the written-only filter; «take what exists» → a 33-row card, still written-only, no off-subject line", async () => {
    const mk = (over: Over = {}) => script({ words: [W_WRITTEN], conds: spansWrittenOnly(), total: 100, ...over });
    const t1 = await runScript(mk());
    expect(t1.result.kind).toBe("question");
    if (t1.result.kind !== "question") return;
    const snap = (t1.result.scoutSnapshot ?? []).find((s) => s.stepKey === "reviews")!;
    expect(snap.found).toBe(33);
    expect(snap.textOnly).toBe(true);
    const t2 = await runScript(mk({ words: [W_WRITTEN, "سلّمني الموجود"], accepts: true, conds: null, extra: { priorScout: JSON.parse(JSON.stringify(t1.result.scoutSnapshot)), exchanges: [{ question: t1.result.question_ar, answer: "سلّمني الموجود" }] } }));
    expect(t2.result.kind).toBe("plan");
    if (t2.result.kind !== "plan") return;
    expect(stageOf(t2).planned_rows).toBe(33);
    expect(stageOf(t2).text_required).toBe(true);
    expect(assumptionsOf(t2).join("\n")).not.toContain("خارج الموضوع");
  });
});

describe("R4 (the pick comes first)", () => {
  it("R4: no clear pick (-1) → the customer is asked for the link, exactly one pick call, nothing planned on a guess", async () => {
    const r = await runScript(script({ pick: -1 }));
    expect(r.result.kind).toBe("question");
    if (r.result.kind !== "question") return;
    expect(r.result.question_ar).toContain("بحثنا في");
    expect(r.result.question_ar).toContain("ممكن ترسل رابطه");
    expect(r.calls.filter((c) => c.tool === "pick_item")).toHaveLength(1);
    expect(judgeCalls(r)).toHaveLength(0);
  });
  it("R4-clear: a clear pick with a second lookup option in the catalog → no alternate probe, no web fallback, no cursor page and no judge for find_place", async () => {
    const two = lookupToolChoices() as Array<{ options: Array<Record<string, unknown>> }>;
    two[0]!.options.push({ endpoint_id: "treg.google.serp.maps", params_json: JSON.stringify({ query: "مطعم ماما نورة", location: "الرياض" }) });
    const r = await runScript(script({ toolChoices: two, pick: 0 }));
    expect(r.probes.filter((p) => p.id !== REVIEWS_ID && !p.id.startsWith("treg.google.maps") && !p.id.startsWith("crawl4ai") && !p.id.startsWith("litescrape")).map((p) => p.id)).toEqual([SEARCH_ID]);
    expect(r.probes.some((p) => p.id === "treg.google.serp.maps")).toBe(false);
    expect(judgeCalls(r).some((c) => c.user.includes(`Topic: «${LOOKUP_TOPIC}»`))).toBe(false);
  });
});

describe("R5 family: what exists is what was read", () => {
  it("R5: 5 rows, no next page, 20 asked → the question counts the observed 5", async () => {
    const r = await runScript(script({ rows: FIVE }));
    expect(r.result.kind).toBe("question");
    if (r.result.kind !== "question") return;
    expect(r.result.question_ar).toContain("نحو ٥");
    expect((r.result.scoutSnapshot ?? []).find((s) => s.stepKey === "reviews")?.found).toBe(5);
  });
  it("R5-open: 5 rows and a next page → no finding, no question, a plan at 20", async () => {
    const r = await runScript(script({ rows: FIVE, more: true, cursor: "c2" }));
    expect(r.result.kind).toBe("plan");
    if (r.result.kind !== "plan") return;
    expect(stageOf(r).planned_rows).toBe(20);
  });
  it("R5-open-zero (B2 conservative): written-only, 10 star-only rows and a next page → the sample proves no written body, so no charged stage for that part and no question; the typed fields stay absent", async () => {
    const r = await runScript(script({ words: [W_WRITTEN], conds: spansWrittenOnly(), rows: STAR_ONLY.slice(0, 10), more: true, cursor: "c2" }));
    expect(r.logs.join("\n")).toMatch(/body_not_proven/);
    expect(r.result.kind).not.toBe("question");
    if (r.result.kind === "plan") expect(stageOf(r)).toBeUndefined();
  });
  it("R5-terminal-zero: written-only, 10 star-only rows, no next page → never a charged plan for that part", async () => {
    const r = await runScript(script({ words: [W_WRITTEN], conds: spansWrittenOnly(), rows: STAR_ONLY.slice(0, 10) }));
    if (r.result.kind === "plan") expect(stageOf(r)).toBeUndefined();
    else expect(["question", "cannot"]).toContain(r.result.kind);
  });
  it("R5-fail-first: the first reviews probe errors → the endpoint is refused for the run (the planner never retries a second input set after an error): the step is not served, no stage, nothing billed", async () => {
    const choices = lookupToolChoices() as Array<{ options: Array<Record<string, unknown>> }>;
    choices[1]!.options[0]!.more_params_json = [JSON.stringify({ limit: 50 })];
    const r = await runScript(script({ toolChoices: choices, extra: { pages: { [SEARCH_ID]: { rows: rowsOf("lookup_search.json") }, [REVIEWS_ID]: "error" as never }, laterPages: { [REVIEWS_ID]: [{ rows: FIVE }] } } }));
    expect(r.probes.filter((p) => p.id === REVIEWS_ID).length).toBe(1);
    if (r.result.kind === "plan") expect(stageOf(r)).toBeUndefined();
    else expect(r.result.kind).not.toBe("question");
  });
});

describe("the judge loop stops once the asked count is reached", () => {
  it("5 asked, a judge that accepts every row → exactly one judge batch is paid for", async () => {
    const r = await runScript(script({ words: [W_SERVICE], conds: spansAboutService(), total: 5, judge: () => SIX() }));
    expect(r.result.kind).toBe("plan");
    expect(judgeCalls(r).length).toBe(1);
  });
});

describe("R7: the lookup's topic is never judged (pass-1 regression)", () => {
  it("R7: a topic on the lookup and a judge that would answer [] → find_place is never judged and the reviews tool is probed from the one picked row", async () => {
    const r = await runScript(script({ conds: null, judge: () => ({ matching_indices: [] }) }));
    expect(judgeCalls(r).some((c) => c.user.includes(`Topic: «${LOOKUP_TOPIC}»`))).toBe(false);
    expect(r.probes.some((p) => p.id === REVIEWS_ID)).toBe(true);
    const chooseForReviews = r.calls.filter((c) => c.tool === "tool_choice")[1]!;
    expect(chooseForReviews).toBeDefined();
  });
});

describe("R8 / B1: the body is not proven", () => {
  const omitText = [lookupFieldMaps()[0], { fields: { id: ["reviewId"], rating: ["rating"] }, extra: [] }];
  const placeNameText = [lookupFieldMaps()[0], { fields: { id: ["reviewId"], text: ["author"], rating: ["rating"] }, extra: [] }];
  it("R8 (about only): the map omits text → the typed path is left, the stage equals the null-path stage", async () => {
    const mk = (conds: unknown) => script({ words: [W_SERVICE], conds, fieldMaps: omitText, judge: () => ({ matching_indices: [0, 1, 2] }) });
    const typed = await runScript(mk(spansAboutService()));
    const nul = await runScript(mk(null));
    expect(typed.logs.join("\n")).toMatch(/legacy why=body_not_proven/);
    expect(typed.result.kind).toBe(nul.result.kind);
    if (typed.result.kind === "plan" && nul.result.kind === "plan") expect(typed.result.plan.stages).toEqual(nul.result.plan.stages);
  });
  it("R8 (written-only): text mapped to another path → B1: the step is unserved, never a legacy stage, nothing billed", async () => {
    for (const maps of [omitText, placeNameText]) {
      const r = await runScript(script({ words: [W_WRITTEN], conds: spansWrittenOnly(), fieldMaps: maps }));
      expect(r.logs.join("\n")).toMatch(/body_not_proven/);
      if (r.result.kind === "plan") expect(stageOf(r)).toBeUndefined();
      else expect(r.result.kind).not.toBe("plan");
    }
  });
});

describe("B1/F2: the carried filter is bound to the exact SOURCE it was found on (not to wording)", () => {
  const turn1 = async () => {
    const t1 = await runScript(script({ words: [W_WRITTEN], conds: spansWrittenOnly(), total: 100 }));
    expect(t1.result.kind).toBe("question");
    if (t1.result.kind !== "question") throw new Error("turn 1 must ask");
    return JSON.parse(JSON.stringify(t1.result.scoutSnapshot)) as Array<Record<string, unknown>>;
  };
  const take = (prior: unknown[], words = [W_WRITTEN, "سلّمني الموجود"]) => runScript(script({ words, conds: null, total: 100, accepts: true, extra: { priorScout: prior } }));
  const withSnap = async (patch: Record<string, unknown>) => { const sn = await turn1(); return sn.map((x) => (x.stepKey === "reviews" ? { ...x, ...patch } : x)); };
  it("the sealed snapshot carries the binding (boundParent, boundEndpoint) and the accepted ids", async () => {
    const sn = (await turn1()).find((x) => x.stepKey === "reviews")!;
    expect(typeof sn.boundParent).toBe("string");
    expect(String(sn.boundParent).length).toBeGreaterThan(0);
    expect(typeof sn.boundEndpoint).toBe("string");
    expect((sn.acceptedIds as unknown[]).length).toBe(33);
  });
  it("same source, PARAPHRASED wording: restored by the binding, the written-only filter is kept (F2b/F2c: null conditions never drops it)", async () => {
    const r = await take(await withSnap({ itemsOf: "كلام مختلف تماما عن نفس المكان" }));
    expect(r.logs.join("\n")).toMatch(/item_conditions reviews restored/);
    expect(r.result.kind).toBe("plan");
    if (r.result.kind === "plan") { expect(stageOf(r).text_required).toBe(true); expect(stageOf(r).planned_rows).toBe(33); }
  });
  it("another listing (different bound parent, even with the very same wording): NOT restored, no paid card, never a card without the filter (F2a)", async () => {
    const r = await take(await withSnap({ boundParent: "place_beta" }));
    expect(r.logs.join("\n")).not.toMatch(/item_conditions reviews restored/);
    expect(r.logs.join("\n")).toMatch(/offer_not_bound/);
    if (r.result.kind === "plan") expect(stageOf(r)).toBeUndefined();
  });
  it("a snapshot with no binding at all is never restored and never falls to the legacy path", async () => {
    const r = await take(await withSnap({ boundParent: undefined }));
    expect(r.logs.join("\n")).not.toMatch(/item_conditions reviews restored/);
    if (r.result.kind === "plan") expect(stageOf(r)).toBeUndefined();
  });
  it("a different recipe (bound endpoint changed) is not restored: the step is unserved", async () => {
    const r = await take(await withSnap({ boundEndpoint: "some.other.endpoint" }));
    expect(r.logs.join("\n")).toMatch(/offer_recipe_changed/);
    if (r.result.kind === "plan") expect(stageOf(r)).toBeUndefined();
  });
  it("the same offer on ANOTHER platform or under ANOTHER step key is NOT restored", async () => {
    for (const patch of [{ platform: "other_platform" }, { stepKey: "other_step" }]) {
      const r = await take(await withSnap(patch));
      expect(r.logs.join("\n")).not.toMatch(/item_conditions reviews restored/);
      if (r.result.kind === "plan") expect(stageOf(r)?.text_required).toBeUndefined();
    }
  });
  it("the matching snapshot among several is restored", async () => {
    const sn = await turn1();
    const other = sn.map((x) => ({ ...x, boundParent: "place_beta" }));
    const r = await take([...other, ...sn]);
    expect(r.logs.join("\n")).toMatch(/item_conditions reviews restored/);
    if (r.result.kind === "plan") expect(stageOf(r).text_required).toBe(true);
  });
});

describe("3.4-B: an adversarial model answer is never trusted (P0-1 to delivery and billing)", () => {
  const W = "هاتلي التقييمات المكتوبة عن الخدمة فقط في مطعم ماما نورة";
  const sp = (quote: string, role: string) => ({ quote, role });
  const full = [sp("هاتلي", "filler"), sp("التقييمات", "item_kind"), sp("المكتوبة", "text_only"), sp("عن الخدمة", "about"), sp("فقط", "filler"), sp("في", "filler"), sp("مطعم ماما نورة", "thing")];
  const answers: Record<string, unknown> = {
    C1: { spans: [], about: [], text_only: { asked: false, quote: "" } },
    C2: { spans: full, about: [{ value: "السعر", quote: "عن الخدمة" }], text_only: { asked: true, quote: "المكتوبة" } },
    C3: { spans: full.filter((s) => s.quote !== "المكتوبة"), about: [{ value: "الخدمة", quote: "عن الخدمة" }], text_only: { asked: false, quote: "" } },
  };
  for (const [name, ans] of Object.entries(answers)) {
    it(`${name}: the stage, the delivered rows and the billed units equal the null path's`, async () => {
      const mk = (conds: unknown) => script({ words: [W], conds, total: 3, judge: () => ({ matching_indices: Array.from({ length: 20 }, (_, i) => i) }) });
      const bad = await runScript(mk(ans));
      const nul = await runScript(mk(null));
      expect(bad.result.kind).toBe("plan");
      expect(nul.result.kind).toBe("plan");
      if (bad.result.kind !== "plan" || nul.result.kind !== "plan") return;
      expect(bad.result.plan.stages).toEqual(nul.result.plan.stages);
      expect(stageOf(bad).text_required).toBeUndefined();
      expect(JSON.stringify(stageOf(bad))).not.toContain("items_of");
      const a = await deliver(bad.result.plan, ALL), b = await deliver(nul.result.plan, ALL);
      expect(a.accepted).toEqual(b.accepted);
      expect(a.billed).toBe(b.billed);
    });
  }
});

describe("R11: the committed fixture holds no real data", () => {
  it("no e-mail, no 8-digit run and no http URL other than example.invalid in any string value", () => {
    const dir = new URL("./fixtures/dt-20261213-reviews-few/", import.meta.url);
    const strings: string[] = [];
    const walk = (v: unknown): void => { if (typeof v === "string") strings.push(v); else if (Array.isArray(v)) v.forEach(walk); else if (v && typeof v === "object") Object.values(v).forEach(walk); };
    for (const f of readdirSync(dir).filter((x) => ["lookup_search.json", "place.json", "reviews_page.json"].includes(x))) walk(JSON.parse(readFileSync(new URL(f, dir), "utf8")));
    expect(strings.length).toBeGreaterThan(100);
    expect(strings.filter((s) => /[\w.+-]+@[\w-]+\.[\w.]+/.test(s))).toEqual([]);
    expect(strings.filter((s) => /\d{8,}/.test(s))).toEqual([]);
    expect(strings.filter((s) => /https?:\/\/(?!example\.invalid)/i.test(s))).toEqual([]);
  });
});

describe("I7: the surplus guard needs no code change", () => {
  it("planned 2, accepted 2, pending 31 on a written-only stage → «بقي ٣١ دون مراجعة لأن العدد المطلوب اكتمل», and never under «لا يطابق»", async () => {
    const r = await runScript(script({ words: [W_WRITTEN], conds: spansWrittenOnly(), total: 2 }));
    expect(r.result.kind).toBe("plan");
    if (r.result.kind !== "plan") return;
    const plan = r.result.plan;
    const stage: any = plan.stages.find((s) => s.key === "reviews")!;
    const rec = { found: 33, duplicates: 0, accepted: 2, excluded: 0, pending: 31, unchecked: 0, acceptedByRule: 0, acceptedByModel: 2, excludedByReason: {}, stop: "target_reached" as const };
    const m = buildMethodology({ plan, layouts: [], rowsByStage: { reviews: [{ id: "a" }, { id: "b" }] }, facts: { requestText: W_WRITTEN, deliveredAt: new Date("2026-12-13T12:00:00Z"), reviewStop: null, stages: { reviews: rec } } as never });
    const row = m.table.rows.find((x) => x[0] === stage.title_ar)!;
    expect(row[4]).toContain("بقي ٣١ دون مراجعة لأن العدد المطلوب اكتمل");
    expect(row[4]).not.toContain("لا يطابق");
    expect(m.reasons.join("\n")).not.toContain("لا يطابق");
  });
});

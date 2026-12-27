import { describe, expect, it } from "vitest";
import { createMemoryStore } from "../agent/src/memoryStore";
import { ingestRows, type IngestDeps } from "../agent/src/items/ingest";
import { ItemStore } from "../agent/src/items/itemStore";
import { billedUnits, peopleWithoutRequestedContact } from "../src/lib/agentMission/billableRows";
import { priceMissionByCode } from "../src/lib/agentMission/price";
import { stagePriceInputs, type PricedPlan } from "../src/lib/agentMission/plan";
import { emptyReviewState, createReviewer, LANGUAGE_BODY_SYSTEM } from "../agent/src/review";
import { filterVerdict, bodyQuestions, type StageFilter } from "../src/lib/agentMission/filters";
import { APPROX_DATES_NOTE_AR } from "../src/lib/agentMission/relativeDates";
import { canonicalUrlKey } from "../src/lib/agentMission/contract";
import { checkCustomerText } from "../src/lib/agentMission/text";

/**
 * O-TRUST-A3 fail-first (synthetic rows only). Period cases go through filterVerdict.
 * The clock is the audit clock. No network.
 */
const NOW = Date.parse("2026-06-15T12:00:00Z");
const ctx = { textKey: "text", now: NOW, cairoDays: true };
const AR40 = "ا".repeat(40);
const EN_BODY = "This body is English despite the tag and is long enough";
const FR_BODY = "Bonjour tout le monde ceci est un texte francais entier";
const REPLY_AR = "هذا رد على المنشور السابق وفيه تفصيل طويل";
const BARE = "https://example.com/p";

const planOf = (stages: any[]): PricedPlan => ({ summary_ar: "خطة.", stages, compiled: { by: "compiler" }, price: priceMissionByCode(stagePriceInputs(stages)) }) as PricedPlan;
const cols = (...keys: string[]) => keys.map((key) => ({ key, title_ar: key === "text" ? "النص" : key === "lang" ? "اللغة" : key }));
const stage = (extra: Record<string, unknown>, parent: string | null = null, planned = 10): any => ({
  key: "s", parent_key: parent, title_ar: "تغريدات", endpoint_id: "synthetic.local", planned_rows: planned, expected_rows: planned,
  measured_cost_per_row_usd: 0.01, deliver: true, yield_share: 1, review_share: 0, columns: cols("id", "text"), sample_rows: [], filters: [], ...extra,
});

type JudgeBody = NonNullable<IngestDeps["reviewer"]>["judgeBody"];

function reviewerOf(judgeBody: JudgeBody | undefined, topicCalls: { n: number }, stop: "budget" | "failed" | null = null): IngestDeps["reviewer"] {
  const reviewer: IngestDeps["reviewer"] = {
    budgetUsd: 1,
    review: async () => { topicCalls.n += 1; throw new Error("topic judge must not run"); },
    state: async () => ({ ...emptyReviewState(), stop }),
  };
  if (judgeBody) reviewer.judgeBody = judgeBody;
  return reviewer;
}

const answerMap = (value: boolean): JudgeBody => async (input) => new Map(input.rows.map((r) => [r.id, value]));

async function run(stages: any[], targetKey: string, batches: Array<{ stage: any; rows: unknown[] }>, reviewer?: IngestDeps["reviewer"]) {
  const items = await ItemStore.open(createMemoryStore(), "msn_trust_a3");
  const plan = planOf(stages);
  const deps: IngestDeps = { items, plan, addEvent: async () => undefined, ...(reviewer ? { reviewer } : {}) };
  for (const batch of batches) await ingestRows(deps, batch.stage, batch.rows, { now: NOW });
  const accepted = items.acceptedRows(targetKey) as Array<Record<string, unknown>>;
  const excluded = new Map(items.excludedItems(targetKey).map((i) => [i.id, i.reason]));
  const pending = items.pendingItems(targetKey);
  const unbilled = peopleWithoutRequestedContact(plan, { [targetKey]: accepted }).total;
  const billed = billedUnits({ delivered: accepted.length, unbilledTotal: unbilled, unbilledInGroup: 0, stageCounts: null }).deliveredUnits;
  return { ids: accepted.map((r) => String(r.id)), excluded, pending, billed };
}

const period = (days: number, field = "published_at"): StageFilter[] => [{ kind: "period", field, days }];

describe("A3 row gates", () => {
  it("F8-reject 4 weeks ago is outside 30 days", () => {
    expect(filterVerdict(period(30), { published_at: "4 weeks ago" }, ctx)).toBe("filter_period");
  });
  it("F8-keep-week 3 weeks ago is inside 30 days", () => {
    expect(filterVerdict(period(30), { published_at: "3 weeks ago" }, ctx)).toBeNull();
  });
  it("F8-keep-29 29 days ago is inside 30 days", () => {
    expect(filterVerdict(period(30), { published_at: "29 days ago" }, ctx)).toBeNull();
  });
  it("F8-edge 30 days ago is outside 30 days", () => {
    expect(filterVerdict(period(30), { published_at: "30 days ago" }, ctx)).toBe("filter_period");
  });
  it("F8-half exactly half of 4 weeks is outside 31.5 days", () => {
    expect(filterVerdict(period(31.5), { published_at: "4 weeks ago" }, ctx)).toBe("filter_period");
  });
  it("F8-replay قبل شهرين is inside 90 days", () => {
    expect(filterVerdict(period(90, "published"), { published: "قبل شهرين" }, ctx)).toBeNull();
  });
  it("F8-old 2 months ago is outside 30 days", () => {
    expect(filterVerdict(period(30), { published_at: "2 months ago" }, ctx)).toBe("filter_period");
  });
  it("F8-note the customer sentence says more than half and not maybe inside", () => {
    const check = checkCustomerText(APPROX_DATES_NOTE_AR);
    expect(check.issues).toEqual([]);
    expect(APPROX_DATES_NOTE_AR).toContain("أكثر من نصف");
    expect(APPROX_DATES_NOTE_AR).not.toContain("يحتمل أن يقع");
  });

  it("F6-structural a mismatched tag rejects with no question", () => {
    const filters: StageFilter[] = [{ kind: "language", lang: "ar", field: "lang" }];
    const row = { lang: "en", text: AR40 };
    expect(filterVerdict(filters, row, ctx)).toBe("filter_language");
    expect(bodyQuestions(filters, row, ctx)).toEqual([]);
  });
  it("F6-ask Arabic tag and a long English body is asked", () => {
    const filters: StageFilter[] = [{ kind: "language", lang: "ar", field: "lang" }];
    const row = { lang: "ar", text: EN_BODY };
    expect(filterVerdict(filters, row, ctx)).toBeNull();
    expect(bodyQuestions(filters, row, ctx)).toEqual([{ kind: "language", lang: "ar" }]);
  });
  it("F6-short a short body is not asked", () => {
    const filters: StageFilter[] = [{ kind: "language", lang: "ar", field: "lang" }];
    const row = { lang: "ar", text: "Hello" };
    expect(filterVerdict(filters, row, ctx)).toBeNull();
    expect(bodyQuestions(filters, row, ctx)).toEqual([]);
  });
  it("F6-no-letters a matching tag and no letters under level full stays accepted", () => {
    const filters: StageFilter[] = [{ kind: "language", lang: "en", field: "lang", level: "full" }];
    const row = { lang: "en", text: "" };
    expect(filterVerdict(filters, row, ctx)).toBeNull();
    expect(bodyQuestions(filters, row, ctx)).toEqual([]);
  });
  it("F6-script a clearly Arabic body under English is rejected with no question", () => {
    const filters: StageFilter[] = [{ kind: "language", lang: "en", field: "lang" }];
    const row = { lang: "en", text: AR40 };
    expect(filterVerdict(filters, row, ctx)).toBe("filter_language");
    expect(bodyQuestions(filters, row, ctx)).toEqual([]);
  });
  it("F11-ask an untagged French body under English is asked", () => {
    const filters: StageFilter[] = [{ kind: "language", lang: "en" }];
    const row = { text: FR_BODY };
    expect(filterVerdict(filters, row, ctx)).toBeNull();
    expect(bodyQuestions(filters, row, ctx)).toEqual([{ kind: "language", lang: "en" }]);
  });
  it("F11-tag a French body tagged en is still asked", () => {
    const filters: StageFilter[] = [{ kind: "language", lang: "en", field: "lang" }];
    const row = { lang: "en", text: FR_BODY };
    expect(filterVerdict(filters, row, ctx)).toBeNull();
    expect(bodyQuestions(filters, row, ctx)).toEqual([{ kind: "language", lang: "en" }]);
  });
  it("F11-arabic an Arabic body under English is rejected with no question", () => {
    const filters: StageFilter[] = [{ kind: "language", lang: "en" }];
    const row = { text: AR40 };
    expect(filterVerdict(filters, row, ctx)).toBe("filter_language");
    expect(bodyQuestions(filters, row, ctx)).toEqual([]);
  });
  it("F9-ask a long reply with no flag and no @ is asked", () => {
    const filters: StageFilter[] = [{ kind: "exclude_replies" }];
    const row = { text: REPLY_AR };
    expect(filterVerdict(filters, row, ctx)).toBeNull();
    expect(bodyQuestions(filters, row, ctx)).toEqual([{ kind: "reply" }]);
  });
  it("F9-at a leading @ is a reply with no question", () => {
    const filters: StageFilter[] = [{ kind: "exclude_replies" }];
    const row = { text: "@account هذا رد" };
    expect(filterVerdict(filters, row, ctx)).toBe("filter_reply");
    expect(bodyQuestions(filters, row, ctx)).toEqual([]);
  });
  it("F9-flag-false an explicit false flag is not asked", () => {
    const filters: StageFilter[] = [{ kind: "exclude_replies", field: "is_reply" }];
    const row = { is_reply: false, text: REPLY_AR };
    expect(filterVerdict(filters, row, ctx)).toBeNull();
    expect(bodyQuestions(filters, row, ctx)).toEqual([]);
  });
  it("F12-two different remaining query keys are two items", () => {
    expect(canonicalUrlKey(`${BARE}?s=1`)).not.toBe(canonicalUrlKey(`${BARE}?s=2`));
  });
  it("F12-track tracking keys collapse to the bare url", () => {
    const bare = canonicalUrlKey(BARE);
    for (const q of ["utm_source=a", "utm_campaign=b", "mc_cid=1", "ref=1", "ref_src=x", "ref_=y", "referrer=z", "refid=1", "sourceid=chrome", "referer=x"]) {
      expect(canonicalUrlKey(`${BARE}?${q}`)).toBe(bare);
    }
  });
  it("F12-order the same keys in another order are one item", () => {
    expect(canonicalUrlKey(`${BARE}?b=1&a=2`)).toBe(canonicalUrlKey(`${BARE}?a=2&b=1`));
  });
  it("F12-keep refresh and source_id stay part of the item", () => {
    expect(canonicalUrlKey(`${BARE}?refresh=1`)).not.toBe(canonicalUrlKey(`${BARE}?refresh=2`));
    expect(canonicalUrlKey(`${BARE}?source_id=1`)).not.toBe(canonicalUrlKey(`${BARE}?source_id=2`));
  });

  it("F6 no an explicit language no is not charged and the topic judge does not run", async () => {
    const topic = { n: 0 };
    const filters: StageFilter[] = [{ kind: "language", lang: "ar", field: "lang" }];
    const s = stage({ columns: cols("id", "text", "lang"), filters });
    const got = await run([s], "s", [{ stage: s, rows: [{ id: "r1", lang: "ar", text: EN_BODY }] }], reviewerOf(answerMap(false), topic));
    expect(got.excluded.get("r1")).toBe("filter_language");
    expect(got.billed).toBe(0);
    expect(topic.n).toBe(0);
  });
  it("F6 Franco yes a language yes is charged", async () => {
    const filters: StageFilter[] = [{ kind: "language", lang: "ar", field: "lang" }];
    const s = stage({ columns: cols("id", "text", "lang"), filters });
    const got = await run([s], "s", [{ stage: s, rows: [{ id: "r1", lang: "ar", text: EN_BODY }] }], reviewerOf(answerMap(true), { n: 0 }));
    expect(got.ids).toContain("r1");
    expect(got.billed).toBe(1);
  });
  it("F6 no method a row is kept when the reviewer has no body judge", async () => {
    const filters: StageFilter[] = [{ kind: "language", lang: "ar", field: "lang" }];
    const s = stage({ columns: cols("id", "text", "lang"), filters });
    const got = await run([s], "s", [{ stage: s, rows: [{ id: "r1", lang: "ar", text: EN_BODY }] }], reviewerOf(undefined, { n: 0 }));
    expect(got.ids).toContain("r1");
  });
  it("F11 no a French no is not charged", async () => {
    const filters: StageFilter[] = [{ kind: "language", lang: "en" }];
    const s = stage({ filters });
    const got = await run([s], "s", [{ stage: s, rows: [{ id: "r1", text: FR_BODY }] }], reviewerOf(answerMap(false), { n: 0 }));
    expect(got.excluded.get("r1")).toBe("filter_language");
    expect(got.billed).toBe(0);
  });
  it("F11 yes a French yes is charged", async () => {
    const filters: StageFilter[] = [{ kind: "language", lang: "en" }];
    const s = stage({ filters });
    const got = await run([s], "s", [{ stage: s, rows: [{ id: "r1", text: FR_BODY }] }], reviewerOf(answerMap(true), { n: 0 }));
    expect(got.ids).toContain("r1");
    expect(got.billed).toBe(1);
  });
  it("F9 yes-reply a reply yes is not charged", async () => {
    const filters: StageFilter[] = [{ kind: "exclude_replies" }];
    const s = stage({ filters });
    const got = await run([s], "s", [{ stage: s, rows: [{ id: "r1", text: REPLY_AR }] }], reviewerOf(answerMap(true), { n: 0 }));
    expect(got.excluded.get("r1")).toBe("filter_reply");
    expect(got.billed).toBe(0);
  });
  it("F9 own post a reply no is charged", async () => {
    const filters: StageFilter[] = [{ kind: "exclude_replies" }];
    const s = stage({ filters });
    const got = await run([s], "s", [{ stage: s, rows: [{ id: "r1", text: REPLY_AR }] }], reviewerOf(answerMap(false), { n: 0 }));
    expect(got.ids).toContain("r1");
    expect(got.billed).toBe(1);
  });
  it("F9 flag false the body judge is not called", async () => {
    const filters: StageFilter[] = [{ kind: "exclude_replies", field: "is_reply" }];
    const s = stage({ columns: cols("id", "text", "is_reply"), filters });
    const got = await run([s], "s", [{ stage: s, rows: [{ id: "r1", is_reply: false, text: REPLY_AR }] }], reviewerOf(async () => { throw new Error("judgeBody must not run"); }, { n: 0 }));
    expect(got.ids).toContain("r1");
    expect(got.billed).toBe(1);
  });
  it("Child a child is not asked", async () => {
    const parent = stage({ key: "posts", filters: [] });
    const child = stage({
      key: "comments",
      columns: cols("id", "text", "lang"),
      filters: [
        { kind: "language", lang: "ar", field: "lang" },
        { kind: "exclude_replies", level: "partial" },
      ],
    }, "posts");
    const got = await run([parent, child], "comments", [
      { stage: parent, rows: [{ id: "p1", text: AR40 }] },
      { stage: child, rows: [{ id: "c1", parent_id: "p1", lang: "ar", text: EN_BODY }] },
    ], reviewerOf(async () => { throw new Error("judgeBody must not run"); }, { n: 0 }));
    expect(got.ids).toContain("c1");
    expect(got.billed).toBe(1);
  });
  it("Unanswered an empty map is pending review_failed", async () => {
    const filters: StageFilter[] = [{ kind: "language", lang: "ar", field: "lang" }];
    const s = stage({ columns: cols("id", "text", "lang"), filters });
    const got = await run([s], "s", [{ stage: s, rows: [{ id: "r1", lang: "ar", text: EN_BODY }] }], reviewerOf(async () => new Map(), { n: 0 }, null));
    expect(got.ids).not.toContain("r1");
    expect(got.billed).toBe(0);
    expect(got.pending.map((p) => [p.id, p.state, p.reason])).toEqual([["r1", "pending", "review_failed"]]);
    expect(got.excluded.get("r1")).not.toBe("filter_language");
    expect(got.excluded.get("r1")).not.toBe("filter_reply");
  });
  it("Judge system every attempt uses the body prompt and writes no yes", async () => {
    const systems: string[] = [];
    const store = createMemoryStore();
    const reviewer = createReviewer({
      call: async (input) => {
        systems.push(input.system);
        return { text: "oops", usage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } };
      },
      store,
      missionId: "msn_trust_a3_judge",
      requestText: "منشورات عن الموضوع",
      budgetUsd: 1,
    });
    const map = await reviewer.judgeBody!({ kind: "language", lang: "ar", rows: [{ id: "r1", text: EN_BODY }] });
    expect(systems.length).toBeGreaterThanOrEqual(2);
    for (const system of systems) {
      expect(system.startsWith(LANGUAGE_BODY_SYSTEM)).toBe(true);
      expect(system).not.toContain("never reject a row because of the language");
    }
    expect([...map.values()].includes(true)).toBe(false);
  });
});

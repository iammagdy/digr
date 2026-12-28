import { describe, expect, it } from "vitest";
import { createMemoryStore } from "../agent/src/memoryStore";
import { ingestRows, type IngestDeps } from "../agent/src/items/ingest";
import { ItemStore } from "../agent/src/items/itemStore";
import { REASON_TEXT_AR, stageTruthBodyAr } from "../agent/src/finalize";
import { EXISTING_REMOVAL_REASONS } from "../src/lib/agentMission/rawDelivery";
import { billedUnits, peopleWithoutRequestedContact } from "../src/lib/agentMission/billableRows";
import { priceMissionByCode } from "../src/lib/agentMission/price";
import { stagePriceInputs, type PricedPlan } from "../src/lib/agentMission/plan";
import { emptyReviewState } from "../agent/src/review";
import { checkCustomerText } from "../src/lib/agentMission/text";

/**
 * O-TRUST-A2a row rules. Synthetic rows only. The clock is the audit clock.
 * Fail-first: a blank required cell is still delivered on the parent.
 */
const NOW = Date.parse("2026-06-15T12:00:00Z");
const LONG = "هذا نص طويل يكفي ليكون عنصرا مكتوبا في الملف التجريبي";

const planOf = (stages: any[]): PricedPlan => ({ summary_ar: "خطة.", stages, compiled: { by: "compiler" }, price: priceMissionByCode(stagePriceInputs(stages)) }) as PricedPlan;

function stage(extra: Record<string, unknown>, parent: string | null = null, planned = 10): any {
  return {
    key: "s", parent_key: parent, title_ar: "منتجات", endpoint_id: "synthetic.local", planned_rows: planned, expected_rows: planned,
    measured_cost_per_row_usd: 0.01, deliver: true, yield_share: 1, review_share: 0, columns: [{ key: "text", title_ar: "النص" }, { key: "price", title_ar: "السعر" }],
    sample_rows: [], filters: [], ...extra,
  };
}

async function run(stages: any[], target: string, batches: Array<{ stage: any; rows: unknown[]; raw?: boolean }>, reviewer?: IngestDeps["reviewer"]) {
  const items = await ItemStore.open(createMemoryStore(), "msn_trust_a2a");
  const plan = planOf(stages);
  const deps: IngestDeps = { items, plan, addEvent: async () => undefined, ...(reviewer ? { reviewer } : {}) };
  const tallies: any[] = [];
  for (const batch of batches) tallies.push(await ingestRows(deps, batch.stage, batch.rows, { now: NOW, ...(batch.raw ? { raw: true } : {}) }));
  const accepted = items.acceptedRows(target) as Array<Record<string, unknown>>;
  const excluded = new Map(items.excludedItems(target).map((i) => [i.id, i.reason]));
  const unbilled = peopleWithoutRequestedContact(plan, { [target]: accepted }).total;
  const billed = billedUnits({ delivered: accepted.length, unbilledTotal: unbilled, unbilledInGroup: 0, stageCounts: null }).deliveredUnits;
  return { ids: accepted.map((r) => String(r.id)), excluded, billed, tallies };
}

const yesReviewer = (): IngestDeps["reviewer"] => ({
  budgetUsd: 1,
  review: async () => new Map([["b", true]]),
  state: async () => emptyReviewState(),
});

describe("A2a row rules", () => {
  it("F5-1 a blank required price is missing_core and is not charged", async () => {
    const s = stage({ columns: [{ key: "text", title_ar: "النص", required: true }, { key: "price", title_ar: "السعر", required: true }] });
    const got = await run([s], "s", [{ stage: s, rows: [{ id: "a", text: LONG, price: "" }] }]);
    expect(got.excluded.get("a")).toBe("missing_core");
    expect(got.ids).toEqual([]);
    expect(got.billed).toBe(0);
  });

  it("F5-2 a blank optional cell keeps the row", async () => {
    const s = stage({ columns: [{ key: "text", title_ar: "النص", required: true }, { key: "price", title_ar: "السعر", required: true }, { key: "extra", title_ar: "تفاصيل" }] });
    const got = await run([s], "s", [{ stage: s, rows: [{ id: "a", text: LONG, price: 10, extra: "" }] }]);
    expect(got.ids).toEqual(["a"]);
    expect(got.billed).toBe(1);
  });

  it("F5-3 a price of zero is present", async () => {
    const s = stage({ columns: [{ key: "text", title_ar: "النص", required: true }, { key: "price", title_ar: "السعر", required: true }] });
    const got = await run([s], "s", [{ stage: s, rows: [{ id: "a", text: LONG, price: 0 }] }]);
    expect(got.ids).toEqual(["a"]);
  });

  it("F5-4 whitespace in a required cell is blank", async () => {
    const s = stage({ columns: [{ key: "text", title_ar: "النص", required: true }, { key: "price", title_ar: "السعر", required: true }] });
    const got = await run([s], "s", [{ stage: s, rows: [{ id: "a", text: LONG, price: "  " }] }]);
    expect(got.excluded.get("a")).toBe("missing_core");
    expect(got.billed).toBe(0);
  });

  it("F5-5 a blank card row gives its slot to the next filled row", async () => {
    const s = stage({
      planned_rows: 1, expected_rows: 1,
      columns: [{ key: "text", title_ar: "النص", required: true }, { key: "price", title_ar: "السعر", required: true }],
      sample_rows: [{ id: "a", text: LONG, price: "" }],
      relevance: { judge: "model", subject_ar: "منتجات", terms: [], text_columns: ["text"], review: true, accepted_ids: ["a"] },
    }, null, 1);
    const got = await run([s], "s", [{ stage: s, rows: [{ id: "a", text: LONG, price: "" }, { id: "b", text: `${LONG} آخر`, price: 12 }] }], yesReviewer());
    expect(got.excluded.get("a")).toBe("missing_core");
    expect(got.ids).toEqual(["b"]);
    expect(got.billed).toBe(1);
  });

  it("F5-6 a stage with no required column still delivers the row", async () => {
    const s = stage({});
    const got = await run([s], "s", [{ stage: s, rows: [{ id: "a", text: LONG, price: "" }] }]);
    expect(got.ids).toEqual(["a"]);
    expect(got.excluded.has("a")).toBe(false);
  });

  it("F5-7 a required flag on a contact column is ignored", async () => {
    const s = stage({ columns: [{ key: "text", title_ar: "النص", required: true }, { key: "email", title_ar: "البريد", kind: "work_email", required: true }] });
    const got = await run([s], "s", [{ stage: s, rows: [{ id: "a", text: LONG, email: "" }] }]);
    expect(got.ids).toEqual(["a"]);
  });

  it("F5-8 raw mode still excludes a blank required cell", async () => {
    const s = stage({ columns: [{ key: "text", title_ar: "النص", required: true }, { key: "price", title_ar: "السعر", required: true }] });
    const got = await run([s], "s", [{ stage: s, rows: [{ id: "a", text: LONG, price: "" }], raw: true }]);
    expect(got.excluded.get("a")).toBe("missing_core");
    expect(got.billed).toBe(0);
  });

  it("F5-9 an unreadable required date is blanked and then excluded", async () => {
    const s = stage({
      relative_dates: true,
      columns: [{ key: "text", title_ar: "النص", required: true }, { key: "published_at", title_ar: "التاريخ", required: true }],
    });
    const got = await run([s], "s", [{ stage: s, rows: [{ id: "a", text: LONG, published_at: "نشر مؤخرا بلا رقم" }] }]);
    expect(got.excluded.get("a")).toBe("missing_core");
    expect(got.billed).toBe(0);
  });

  it("F5-10 a shortfall of missing_core tells the customer the field is empty", () => {
    const body = stageTruthBodyAr({ found: 10, duplicates: 0, delivered: 4, excludedByReason: { missing_core: 6 }, pending: 0, reviewStop: null, stop: null });
    expect(body).toContain("الحقل الذي طلبته فارغ");
    expect(body ?? "").not.toContain("المصدر لم يعد يعطي نتائج أخرى");
  });

  it("F5-11 the reason lists both gain missing_core and the pin is 26", () => {
    expect(Object.keys(REASON_TEXT_AR)).toContain("missing_core");
    expect([...EXISTING_REMOVAL_REASONS]).toContain("missing_core");
    expect(Object.keys(REASON_TEXT_AR)).toHaveLength(26);
    expect(REASON_TEXT_AR.missing_core).toBe("الحقل الذي طلبته فارغ");
    expect(REASON_TEXT_AR.unknown_parent).toBe("ينتمي لعنصر غيره");
    expect(checkCustomerText(REASON_TEXT_AR.missing_core).issues).toEqual([]);
    expect(checkCustomerText(REASON_TEXT_AR.unknown_parent).issues).toEqual([]);
  });

  it("F5-12 a blanked required date is excluded before the body judge is asked", async () => {
    let asked = 0;
    const reviewer: IngestDeps["reviewer"] = {
      budgetUsd: 1,
      review: async () => { throw new Error("topic judge must not run"); },
      judgeBody: async () => { asked += 1; throw new Error("body judge must not run"); },
      state: async () => emptyReviewState(),
    };
    const s = stage({
      relative_dates: true,
      filters: [{ kind: "language", field: "lang", lang: "ar", enabled: true }],
      columns: [
        { key: "text", title_ar: "النص", required: true },
        { key: "lang", title_ar: "اللغة" },
        { key: "published_at", title_ar: "التاريخ", required: true },
      ],
    });
    const got = await run([s], "s", [{ stage: s, rows: [{ id: "a", text: "This body is English despite the tag and is long enough", lang: "ar", published_at: "نشر مؤخرا بلا رقم" }] }], reviewer);
    expect(got.excluded.get("a")).toBe("missing_core");
    expect(got.billed).toBe(0);
    expect(asked).toBe(0);
  });

  it("a child whose city differs is unknown_parent and counted once", async () => {
    const venue = stage({ key: "venue", title_ar: "مطاعم المدينة", deliver: false, columns: [{ key: "text", title_ar: "المطعم" }, { key: "city", title_ar: "المدينة" }] }, null, 1);
    const child = stage({
      key: "items", title_ar: "تقييمات المطاعم",
      columns: [
        { key: "text", title_ar: "النص", required: true },
        { key: "venue", title_ar: "اسم المكان", required: true, parent_field: "text" },
        { key: "city", title_ar: "المدينة", required: true, parent_field: "city" },
      ],
    }, "venue", 5);
    const got = await run([venue, child], "items", [
      { stage: venue, rows: [{ id: "v1", text: "مطعم البحر", city: "الإسكندرية" }] },
      { stage: child, rows: [
        { id: "r17", parent_id: "v1", text: LONG, venue: "مطعم  البحر", city: "الإسكندريه" },
        { id: "r61", parent_id: "v1", text: LONG, venue: "مطعم البحر", city: "القاهرة" },
      ] },
    ]);
    expect(got.ids).toEqual(["r17"]);
    expect(got.excluded.get("r61")).toBe("unknown_parent");
    expect(got.tallies[1].rejected_unknown_parent).toBe(1);
  });

  it("a child column without parent_field does not bind", async () => {
    const venue = stage({ key: "venue", title_ar: "مطاعم المدينة", deliver: false, columns: [{ key: "text", title_ar: "المطعم" }, { key: "city", title_ar: "المدينة" }] }, null, 1);
    const child = stage({
      key: "items", title_ar: "تقييمات المطاعم",
      columns: [{ key: "text", title_ar: "النص", required: true }, { key: "city", title_ar: "المدينة", required: true }],
    }, "venue", 5);
    const got = await run([venue, child], "items", [
      { stage: venue, rows: [{ id: "v1", text: "مطعم البحر", city: "الإسكندرية" }] },
      { stage: child, rows: [{ id: "r61", parent_id: "v1", text: LONG, city: "القاهرة" }] },
    ]);
    expect(got.ids).toEqual(["r61"]);
  });

  it("a text stage merges the same author and keeps two authors and a missing author", async () => {
    const text = "تحضير عيش بلدي في البيت بطريقة واحدة طويلة";
    const s = stage({ title_ar: "نقاشات الخبز", item_kind: "text", columns: [{ key: "text", title_ar: "النص", required: true }] });
    const same = await run([s], "s", [{ stage: s, rows: [{ id: "a", text, author_id: "u1" }, { id: "r88", text, author_id: "u1" }], raw: true }]);
    expect(same.ids).toEqual(["a"]);
    const two = await run([s], "s", [{ stage: s, rows: [{ id: "a", text, author_id: "u1" }, { id: "b", text, author_id: "u2" }], raw: true }]);
    expect(two.ids.slice().sort()).toEqual(["a", "b"]);
    const none = await run([s], "s", [{ stage: s, rows: [{ id: "a", text }, { id: "r88", text }], raw: true }]);
    expect(none.ids.slice().sort()).toEqual(["a", "r88"]);
  });

  it("a non-text title does not dedupe, and a tweet title still does", async () => {
    const text = "تحضير عيش بلدي في البيت بطريقة واحدة طويلة";
    const products = stage({ title_ar: "منتجات السماعات", columns: [{ key: "text", title_ar: "النص", required: true }] });
    const kept = await run([products], "s", [{ stage: products, rows: [{ id: "a", text, author_id: "u1" }, { id: "b", text, author_id: "u1" }], raw: true }]);
    expect(kept.ids.slice().sort()).toEqual(["a", "b"]);
    const tweets = stage({ title_ar: "تغريدات", columns: [{ key: "text", title_ar: "النص", required: true }] });
    const merged = await run([tweets], "s", [{ stage: tweets, rows: [{ id: "a", text, author_id: "u1" }, { id: "b", text, author_id: "u1" }], raw: true }]);
    expect(merged.ids).toEqual(["a"]);
  });
});

import { describe, expect, it } from "vitest";
import { createMemoryStore } from "../agent/src/memoryStore";
import { ingestRows, type IngestDeps } from "../agent/src/items/ingest";
import { ItemStore } from "../agent/src/items/itemStore";
import { hasWrittenBody } from "../agent/src/items/writtenBody";
import { reasonTextAr } from "../agent/src/finalize";
import { billedUnits } from "../src/lib/agentMission/billableRows";
import { priceMissionByCode } from "../src/lib/agentMission/price";
import { stagePriceInputs, type PricedPlan } from "../src/lib/agentMission/plan";

/** DT-20261213-reviews-few PR-1: WRITTEN ITEMS ONLY is its own stage mode (text_required), applied in ingest before any topic check. Anonymized synthetic rows only. */
const planOf = (stages: any[]): PricedPlan => ({ summary_ar: "خطة.", stages, compiled: { by: "compiler" }, price: priceMissionByCode(stagePriceInputs(stages)) }) as PricedPlan;
const COLS = ["id", "text", "title", "rating", "owner_reply"].map((key) => ({ key, title_ar: key }));
const stageOf = (extra: Record<string, unknown> = {}, parent_key: string | null = null, planned = 10): any => ({
  key: "reviews", parent_key, title_ar: "تقييمات", endpoint_id: "synthetic.reviews", planned_rows: planned, expected_rows: planned, measured_cost_per_row_usd: 0.01, deliver: true, yield_share: 1, review_share: 0, columns: COLS, sample_rows: [], filters: [], ...extra,
});
const ROWS = [
  { id: "r1", text: "", title: "مكان س", rating: 5, owner_reply: "شكرا لك" },
  { id: "r2", text: "مكان رائع ونظيف", title: "مكان س", rating: 5, owner_reply: "" },
  { id: "r3", text: "  ​ ", title: "مكان س", rating: 4, owner_reply: "" },
  { id: "r4", text: 5, title: "مكان س", rating: 3, owner_reply: "" },
  { id: "r5", text: "الخدمة كانت سريعة", title: "مكان س", rating: 5, owner_reply: "" },
  { id: "r6", text: "الأكل لذيذ", title: "مكان س", rating: 5, owner_reply: "" },
];
const NOW = Date.parse("2026-12-13T12:00:00Z");
type Asked = { subject: string; rows: Array<{ id: string; text: string }> };
const fakeReviewer = (yes: string[], asked: Asked[]): IngestDeps["reviewer"] => ({
  budgetUsd: 1,
  review: async (input: Asked) => { asked.push(input); return new Map(input.rows.map((r) => [r.id, yes.includes(r.id)])); },
  state: async () => ({ stop: null }) as never,
});
const run = async (stage: any, rows: unknown[], reviewer?: IngestDeps["reviewer"], parent = false) => {
  const items = await ItemStore.open(createMemoryStore(), "msn_rv");
  const stages = parent ? [stageOf({ key: "p", planned_rows: 1 }, null, 1), stage] : [stage];
  const plan = planOf(stages);
  const deps: IngestDeps = { items, plan, addEvent: async () => undefined, ...(reviewer ? { reviewer } : {}) };
  if (parent) await ingestRows(deps, stages[0], [{ id: "p", text: "مكان", title: "مكان" }], { raw: true, now: NOW, targetRows: 1 });
  await ingestRows(deps, stage, rows, { raw: true, now: NOW, targetRows: stage.planned_rows });
  const accepted = items.acceptedRows("reviews") as Array<Record<string, unknown>>;
  const excluded = items.excludedItems("reviews");
  const billed = billedUnits({ delivered: accepted.length, unbilledTotal: 0, unbilledInGroup: 0, stageCounts: null } as never).deliveredUnits;
  return { accepted: accepted.map((r) => String(r.id)), acceptedRows: accepted, excluded: new Map(excluded.map((i) => [i.id, i.reason])), billed };
};
const SPEC = (extra: Record<string, unknown> = {}) => ({ subject_ar: "محتوى عن الخدمة", terms: ["الخدمة"], text_columns: ["text"], min_own_words: 0, review: true, judge: "model", ...extra });

describe("PR-1 ingest: text_required (written items only)", () => {
  it("hasWrittenBody: only a visible string in `text`", () => {
    expect(hasWrittenBody({ text: "x" })).toBe(true);
    expect([{ text: "" }, { text: " ​‏ " }, { text: 5 }, { text: null }, { text: { a: "b" } }, { title: "مكان" }].map(hasWrittenBody)).toEqual([false, false, false, false, false, false]);
  });
  it("I1 written-only, no relevance: 3 accepted, 3 no_text, workbook 3, billed 3; COUNTER without the mode: 6 accepted, billed 6", async () => {
    const a = await run(stageOf({ text_required: true }), ROWS);
    expect(a.accepted).toEqual(["r2", "r5", "r6"]);
    expect([...a.excluded]).toEqual(expect.arrayContaining([["r1", "no_text"], ["r3", "no_text"], ["r4", "no_text"]]));
    expect(a.billed).toBe(3);
    const b = await run(stageOf(), ROWS);
    expect(b.accepted).toHaveLength(6);
    expect(b.billed).toBe(6);
  });
  it("I2 before the planning-accepted skip: r1 is no_text and never reaches the reviewer; COUNTER without text_required: r1 is planning-accepted but not on the card, so the reviewer's explicit no excludes it", async () => {
    const asked: Asked[] = [];
    const a = await run(stageOf({ text_required: true, sample_rows: [ROWS[4]], relevance: SPEC({ text_columns: ["text", "title"], accepted_ids: ["r1", "r5"] }) }), ROWS, fakeReviewer([], asked));
    expect(a.excluded.get("r1")).toBe("no_text");
    expect(a.accepted).toContain("r5");
    expect(asked.flatMap((x) => x.rows.map((r) => r.id))).not.toContain("r1");
    const b = await run(stageOf({ relevance: SPEC({ text_columns: ["text", "title"], accepted_ids: ["r1", "r5"] }) }), ROWS, fakeReviewer([], []));
    expect(b.excluded.get("r1")).toBe("review_no");
    expect(b.accepted).not.toContain("r1");
  });
  it("I3 child stage: same result as I1", async () => {
    const a = await run(stageOf({ text_required: true }, "p"), ROWS.map((r) => ({ ...r, parent_id: "p" })), undefined, true);
    expect(a.accepted).toEqual(["r2", "r5", "r6"]);
    expect(a.billed).toBe(3);
  });
  it("I4 both conditions: only r5 accepted (reviewer yes), r2 and r6 review_no, star-only no_text; the reviewer subject has Items of and Topic and never a place title", async () => {
    const asked: Asked[] = [];
    const stage = stageOf({ text_required: true, relevance: SPEC({ criterion: { entity: "", country: "", topic: "الخدمة", items_of: "مطعم س" } }) });
    const a = await run(stage, ROWS, fakeReviewer(["r5"], asked));
    expect(a.accepted).toEqual(["r5"]);
    expect(a.excluded.get("r2")).toBe("review_no");
    expect(a.excluded.get("r6")).toBe("review_no");
    for (const id of ["r1", "r3", "r4"]) expect(a.excluded.get(id)).toBe("no_text");
    expect(a.billed).toBe(1);
    const subject = asked.map((x) => x.subject).join("|");
    expect(subject).toContain("Items of: «مطعم س»");
    expect(subject).toContain("Topic: «الخدمة»");
    expect(asked.flatMap((x) => x.rows.map((r) => r.text)).join("|")).not.toContain("مكان س");
  });
  it("I5 counter: a criterion without items_of builds today's exact subject", async () => {
    const asked: Asked[] = [];
    await run(stageOf({ relevance: SPEC({ criterion: { entity: "", country: "", topic: "الخدمة" } }) }), ROWS, fakeReviewer([], asked));
    expect(asked[0]!.subject).toBe("محتوى عن الخدمة (Topic: «الخدمة»)");
  });
  it("I6 a written-only file holds no row without a body; every no_text label is «لا نص فيه»", async () => {
    const a = await run(stageOf({ text_required: true }), ROWS);
    for (const r of a.acceptedRows) expect(hasWrittenBody(r)).toBe(true);
    expect(reasonTextAr("no_text")).toBe("لا نص فيه");
  });
  it("I8 cap: planned 2, 5 written + 5 star-only: 2 accepted, 3 target_reached, 5 no_text, billed 2", async () => {
    const rows = [...Array.from({ length: 5 }, (_, i) => ({ id: `w${i}`, text: `نص ${i}`, title: "x", rating: 5, owner_reply: "" })), ...Array.from({ length: 5 }, (_, i) => ({ id: `s${i}`, text: "", title: "x", rating: 5, owner_reply: "" }))];
    const a = await run(stageOf({ text_required: true }, null, 2), rows);
    expect(a.accepted).toHaveLength(2);
    const reasons = [...a.excluded.values()];
    expect(reasons.filter((x) => x === "target_reached")).toHaveLength(3);
    expect(reasons.filter((x) => x === "no_text")).toHaveLength(5);
    expect(a.billed).toBe(2);
  });
});

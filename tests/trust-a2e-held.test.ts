import { describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import { createMemoryStore } from "../agent/src/memoryStore";
import { drainPending, ingestRows, type IngestDeps } from "../agent/src/items/ingest";
import { ItemStore, type Op } from "../agent/src/items/itemStore";
import { buildMissionFiles } from "../agent/src/workbook";
import { billedUnits } from "../src/lib/agentMission/billableRows";
import { priceMissionByCode } from "../src/lib/agentMission/price";
import { stagePriceInputs, type PricedPlan } from "../src/lib/agentMission/plan";
import { createReviewer, emptyReviewState } from "../agent/src/review";
import type { StageFilter } from "../src/lib/agentMission/filters";

/** A2e: a held row is billed only after its own yes. Synthetic rows, fake judges, no network. */
const NOW = Date.parse("2026-06-15T12:00:00Z");
const AR40 = "ا".repeat(40);
const EN_BODY = "This body is English despite the tag and is long enough";
const planOf = (stages: any[]): PricedPlan => ({ summary_ar: "خطة.", stages, compiled: { by: "compiler" }, price: priceMissionByCode(stagePriceInputs(stages)) }) as PricedPlan;
const cols = (...keys: string[]) => keys.map((key) => ({ key, title_ar: key }));
const LANG_AR: StageFilter[] = [{ kind: "language", lang: "ar", field: "lang" }];
const stage = (extra: Record<string, unknown>, planned = 10, columns = cols("id", "text", "lang")): any => ({
  key: "s", parent_key: null, title_ar: "تغريدات", endpoint_id: "synthetic.local", planned_rows: planned, expected_rows: planned,
  measured_cost_per_row_usd: 0.01, deliver: true, yield_share: 1, review_share: 0, columns, sample_rows: [], filters: LANG_AR, ...extra,
});
const SPEC = { subject_ar: "إنجليزي", terms: ["English"], context_terms: [], exclude_terms: [], text_columns: ["text"], full_name_is_enough: true };
const fakeReviewer = (judge: (rows: Array<{ id: string }>) => Map<string, boolean>, stop: "budget" | "failed" | null, log: { body: number; topic: number }): NonNullable<IngestDeps["reviewer"]> => ({
  budgetUsd: 1,
  review: async () => { log.topic += 1; throw new Error("topic judge must not run"); },
  judgeBody: async (input) => { log.body += 1; return judge(input.rows); },
  state: async () => ({ ...emptyReviewState(), stop }),
});
/** A switchable fake: `mode.answer` is the body verdict for every asked row (undefined = no answer), `mode.stop` the reviewer state. */
function switchable(mode: { answer: boolean | undefined; stop: "budget" | "failed" | null }, log: { body: number; topic: number; asked: string[] }): NonNullable<IngestDeps["reviewer"]> {
  return {
    budgetUsd: 1,
    review: async () => { log.topic += 1; throw new Error("topic judge must not run"); },
    judgeBody: async (input) => { log.body += 1; log.asked.push(...input.rows.map((r) => r.id)); return mode.answer === undefined ? new Map() : new Map(input.rows.map((r) => [r.id, mode.answer as boolean])); },
    state: async () => ({ ...emptyReviewState(), stop: mode.stop }),
  };
}
async function world(s: any, reviewer: NonNullable<IngestDeps["reviewer"]>) {
  const items = await ItemStore.open(createMemoryStore(), "msn_a2e");
  const ops: Op[] = [];
  const orig = items.commit.bind(items);
  (items as any).commit = async (input: Op[]) => { ops.push(...input); return orig(input); };
  const deps: IngestDeps = { items, plan: planOf([s]), addEvent: async () => undefined, reviewer };
  const snap = () => ({
    accepted: (items.acceptedRows("s") as Array<Record<string, unknown>>).map((r) => String(r.id)),
    pending: items.pendingItems("s").map((p) => [p.id, p.reason]),
    excluded: items.excludedItems("s").map((p) => [p.id, p.reason]),
    billed: billedUnits({ delivered: items.acceptedRows("s").length, unbilledTotal: 0, unbilledInGroup: 0, stageCounts: null }).deliveredUnits,
  });
  const opsOf = (id: string, from = 0) => ops.slice(from).filter((o: any) => o.id === id).map((o: any) => `${o.t}:${o.state}${o.reason ? `:${o.reason}` : ""}`);
  return { items, deps, snap, ops, opsOf };
}
async function headersOf(built: { csv: string; xlsx: Buffer }) {
  const csvHeader = built.csv.replace(/^\uFEFF/, "").split("\r\n")[0];
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(built.xlsx as any);
  const cells: string[] = [];
  wb.eachSheet((ws) => ws.eachRow((row) => row.eachCell((c) => cells.push(String(c.value ?? "")))));
  return { csvHeader, csv: built.csv, cells };
}

const VENUE = {
  key: "venue", parent_key: null, title_ar: "مطاعم", endpoint_id: "synthetic.local", planned_rows: 1, expected_rows: 1, measured_cost_per_row_usd: 0.01, deliver: false, yield_share: 1, review_share: 0,
  columns: [{ key: "text", title_ar: "النص" }], sample_rows: [], filters: [],
};
const CHILD = {
  key: "items", parent_key: "venue", title_ar: "تقييمات", endpoint_id: "synthetic.local",
  planned_rows: 5, expected_rows: 5, measured_cost_per_row_usd: 0.01, deliver: true, yield_share: 1, review_share: 0,
  columns: [{ key: "text", title_ar: "النص" }, { key: "kind", title_ar: "النوع" }],
  sample_rows: [], filters: [],
  relevance: { judge: "model", subject_ar: "تقييمات", terms: [], text_columns: ["text", "kind"], review: true },
};

describe("A2e held row is billed only after its own yes", () => {
  it("C1 no relevance spec, budget stop: the unanswered row stays pending not_reviewed and is never billed (drainPending is a no-op)", async () => {
    const log = { body: 0, topic: 0 };
    const s = stage({});
    const w = await world(s, fakeReviewer(() => new Map(), "budget", log));
    await ingestRows(w.deps, s, [{ id: "r1", lang: "ar", text: EN_BODY }], { now: NOW });
    const afterIngest = w.snap();
    await drainPending(w.deps, s);
    expect(afterIngest.pending).toEqual([["r1", "not_reviewed"]]);
    expect(w.snap().pending).toEqual([["r1", "not_reviewed"]]);
    expect(w.snap().billed).toBe(0);
  });

  it("C2 relevance spec that matches by rule, budget stop: after drain still pending, billed 0, topic 0", async () => {
    const log = { body: 0, topic: 0 };
    const s = stage({ relevance: SPEC });
    const w = await world(s, fakeReviewer(() => new Map(), "budget", log));
    await ingestRows(w.deps, s, [{ id: "r1", lang: "ar", text: EN_BODY }], { now: NOW });
    expect(w.snap().pending).toEqual([["r1", "not_reviewed"]]);
    await drainPending(w.deps, s);
    expect(w.snap().pending).toEqual([["r1", "not_reviewed"]]);
    expect(w.snap().accepted).toEqual([]);
    expect(w.snap().billed).toBe(0);
    expect(log.topic).toBe(0);
  });

  it("C3 relevance spec that matches by rule, empty map, stop null: after drain still pending review_failed, billed 0, topic 0", async () => {
    const log = { body: 0, topic: 0 };
    const s = stage({ relevance: SPEC });
    const w = await world(s, fakeReviewer(() => new Map(), null, log));
    await ingestRows(w.deps, s, [{ id: "r1", lang: "ar", text: EN_BODY }], { now: NOW });
    expect(w.snap().pending).toEqual([["r1", "review_failed"]]);
    await drainPending(w.deps, s);
    expect(w.snap().pending).toEqual([["r1", "review_failed"]]);
    expect(w.snap().accepted).toEqual([]);
    expect(w.snap().billed).toBe(0);
    expect(log.topic).toBe(0);
  });

  it("C4 planned 2, two plain Arabic rows plus three held English rows, body yes: asked is empty, billed 2, h1 h2 h3 target_reached", async () => {
    const log = { body: 0, topic: 0 };
    const asked: string[] = [];
    const s = stage({}, 2);
    const w = await world(s, fakeReviewer((rows) => { asked.push(...rows.map((r) => r.id)); return new Map(rows.map((r) => [r.id, true])); }, null, log));
    await ingestRows(w.deps, s, [
      { id: "p1", lang: "ar", text: `${AR40} ب` }, { id: "p2", lang: "ar", text: `${AR40} ت` },
      { id: "h1", lang: "ar", text: `${EN_BODY} one` }, { id: "h2", lang: "ar", text: `${EN_BODY} two` }, { id: "h3", lang: "ar", text: `${EN_BODY} three` },
    ], { now: NOW });
    expect(asked).toEqual([]);
    expect(w.snap().accepted).toHaveLength(2);
    expect(w.snap().billed).toBe(2);
    expect(w.snap().excluded).toEqual([["h1", "target_reached"], ["h2", "target_reached"], ["h3", "target_reached"]]);
  });

  it("C5 real createReviewer with no budget: judgeBody makes no call, stop budget, the row is pending not_reviewed, billed 0", async () => {
    let calls = 0;
    const store = createMemoryStore();
    const reviewer = createReviewer({ call: async () => { calls += 1; throw new Error("no call expected"); }, store, missionId: "msn_a2e_budget", requestText: "منشورات", budgetUsd: 0 });
    const s = stage({});
    const w = await world(s, reviewer);
    await ingestRows(w.deps, s, [{ id: "r1", lang: "ar", text: EN_BODY }], { now: NOW });
    expect(calls).toBe(0);
    expect((await reviewer.state()).stop).toBe("budget");
    expect(w.snap().pending).toEqual([["r1", "not_reviewed"]]);
    expect(w.snap().billed).toBe(0);
  });

  it("H-PAST planned 1: second page does not ask r1; r1 and h2 stay pending not_reviewed; billed 0; topic 0", async () => {
    const log = { body: 0, topic: 0 };
    const asked: string[] = [];
    const s = stage({ relevance: SPEC }, 1);
    const w = await world(s, fakeReviewer((rows) => { asked.push(...rows.map((r) => r.id)); return new Map(); }, "budget", log));
    await ingestRows(w.deps, s, [{ id: "r1", lang: "ar", text: EN_BODY }], { now: NOW });
    asked.length = 0;
    await ingestRows(w.deps, s, [{ id: "h2", lang: "ar", text: `${EN_BODY} two` }], { now: NOW });
    expect(asked).not.toContain("r1");
    expect(w.snap().pending).toEqual(expect.arrayContaining([["r1", "not_reviewed"], ["h2", "not_reviewed"]]));
    expect(w.snap().pending).toHaveLength(2);
    expect(w.snap().billed).toBe(0);
    expect(log.topic).toBe(0);
  });

  it("TAG: the language tag is a mapped field, not a stage column; budget stop, then drainPending: still pending, billed 0", async () => {
    const log = { body: 0, topic: 0 };
    const s = stage({ relevance: SPEC }, 10, cols("id", "text"));
    const w = await world(s, fakeReviewer(() => new Map(), "budget", log));
    await ingestRows(w.deps, s, [{ id: "r1", lang: "ar", text: EN_BODY }], { now: NOW });
    expect(w.snap().pending).toEqual([["r1", "not_reviewed"]]);
    await drainPending(w.deps, s);
    expect(w.snap().pending).toEqual([["r1", "not_reviewed"]]);
    expect(w.snap().accepted).toEqual([]);
    expect(w.snap().billed).toBe(0);
    expect(log.topic).toBe(0);
  });

  it("LOSS: planned 2; after two budget-stopped pages, a1 and a2 stay pending, not target_reached", async () => {
    const log = { body: 0, topic: 0 };
    const s = stage({ relevance: SPEC }, 2);
    const w = await world(s, fakeReviewer(() => new Map(), "budget", log));
    await ingestRows(w.deps, s, [{ id: "a1", lang: "ar", text: `${EN_BODY} a1` }, { id: "a2", lang: "ar", text: `${EN_BODY} a2` }], { now: NOW });
    await ingestRows(w.deps, s, [{ id: "b1", lang: "ar", text: `${EN_BODY} b1` }, { id: "b2", lang: "ar", text: `${EN_BODY} b2` }], { now: NOW });
    const mid = w.snap();
    expect(mid.pending).toEqual(expect.arrayContaining([["a1", "not_reviewed"], ["a2", "not_reviewed"]]));
    expect(mid.excluded.filter((row) => row[0] === "a1" || row[0] === "a2")).toEqual([]);
    expect(mid.accepted).toEqual([]);
  });

  it("CHILD-RAW: parent row first, no reviewer: c1 accepted by rule", async () => {
    const items = await ItemStore.open(createMemoryStore(), "msn_a2e_child_raw");
    const deps: IngestDeps = { items, plan: planOf([VENUE, CHILD]), addEvent: async () => undefined };
    await ingestRows(deps, VENUE as any, [{ id: "v1", text: "مطعم البحر" }]);
    await ingestRows(deps, CHILD as any, [{ id: "c1", parent_id: "v1", text: "نص" }]);
    expect(items.acceptedIds("items")).toEqual(["c1"]);
  });

  it("CHILD-RAW-R: parent row first, reviewer whose review() throws: c1 accepted by rule, review() and judgeBody() not called", async () => {
    const log = { review: 0, body: 0 };
    const items = await ItemStore.open(createMemoryStore(), "msn_a2e_child_raw_r");
    const reviewer: NonNullable<IngestDeps["reviewer"]> = {
      budgetUsd: 1,
      review: async () => { log.review += 1; throw new Error("review must not run on a raw child"); },
      judgeBody: async () => { log.body += 1; throw new Error("judgeBody must not run on a raw child"); },
      state: async () => ({ ...emptyReviewState(), stop: null }),
    };
    const deps: IngestDeps = { items, plan: planOf([VENUE, CHILD]), addEvent: async () => undefined, reviewer };
    await ingestRows(deps, VENUE as any, [{ id: "v1", text: "مطعم البحر" }]);
    await ingestRows(deps, CHILD as any, [{ id: "c1", parent_id: "v1", text: "وصف قصير", kind: "قائمة طعام" }]);
    expect(items.acceptedIds("items")).toEqual(["c1"]);
    expect(log).toEqual({ review: 0, body: 0 });
  });

  it("P3 carried row, budget stop then a body NO: resolved excluded filter_language exactly once, no item op, no excludedStructural duplicate, billed 0; a later drain writes nothing", async () => {
    const log = { body: 0, topic: 0, asked: [] as string[] };
    const mode = { answer: undefined as boolean | undefined, stop: "budget" as "budget" | "failed" | null };
    const s = stage({ relevance: SPEC });
    const w = await world(s, switchable(mode, log));
    await ingestRows(w.deps, s, [{ id: "r1", lang: "ar", text: EN_BODY }], { now: NOW });
    expect(w.snap().pending).toEqual([["r1", "not_reviewed"]]);
    expect(w.opsOf("r1")).toEqual(["item:pending:not_reviewed"]);
    const mark = w.ops.length;
    mode.answer = false; mode.stop = null;
    await drainPending(w.deps, s);
    expect(w.opsOf("r1", mark)).toEqual(["resolve:excluded:filter_language"]);
    expect(w.snap().excluded).toEqual([["r1", "filter_language"]]);
    expect(w.snap().pending).toEqual([]);
    expect(w.snap().billed).toBe(0);
    const mark2 = w.ops.length;
    await drainPending(w.deps, s);
    await ingestRows(w.deps, s, [], { now: NOW });
    expect(w.opsOf("r1", mark2)).toEqual([]);
    expect(log.topic).toBe(0);
  });

  it("P3b carried NO via ingestRows result: rejected_by_filter counts r1 once", async () => {
    const log = { body: 0, topic: 0, asked: [] as string[] };
    const mode = { answer: undefined as boolean | undefined, stop: "budget" as "budget" | "failed" | null };
    const s = stage({ relevance: SPEC });
    const w = await world(s, switchable(mode, log));
    await ingestRows(w.deps, s, [{ id: "r1", lang: "ar", text: EN_BODY }], { now: NOW });
    mode.answer = false; mode.stop = null;
    const res: any = await ingestRows(w.deps, s, [], { now: NOW });
    expect(res.rejected_by_filter).toBe(1);
    expect(w.snap().excluded).toEqual([["r1", "filter_language"]]);
  });

  it("P4 carried row on budget then failed verdicts: no new pending op for r1 in any later round; still pending, billed 0", async () => {
    const log = { body: 0, topic: 0, asked: [] as string[] };
    const mode = { answer: undefined as boolean | undefined, stop: "budget" as "budget" | "failed" | null };
    const s = stage({ relevance: SPEC });
    const w = await world(s, switchable(mode, log));
    await ingestRows(w.deps, s, [{ id: "r1", lang: "ar", text: EN_BODY }], { now: NOW });
    const mark = w.ops.length;
    await ingestRows(w.deps, s, [], { now: NOW });
    await drainPending(w.deps, s);
    await ingestRows(w.deps, s, [{ id: "h2", lang: "ar", text: `${EN_BODY} two` }], { now: NOW });
    mode.stop = "failed";
    await ingestRows(w.deps, s, [], { now: NOW });
    mode.stop = null;
    await ingestRows(w.deps, s, [], { now: NOW });
    expect(log.asked.filter((id) => id === "r1").length).toBeGreaterThan(0);
    expect(w.opsOf("r1", mark)).toEqual([]);
    expect(w.opsOf("h2", mark)).toEqual(["item:pending:not_reviewed"]);
    expect(w.snap().pending).toEqual(expect.arrayContaining([["r1", "not_reviewed"], ["h2", "not_reviewed"]]));
    expect(w.snap().billed).toBe(0);
  });

  it("P5 carried row, body YES, rule match: accepted once by one resolve op, billed 1; the same id arriving again is a duplicate, never a second item", async () => {
    const log = { body: 0, topic: 0, asked: [] as string[] };
    const mode = { answer: undefined as boolean | undefined, stop: "budget" as "budget" | "failed" | null };
    const s = stage({ relevance: SPEC });
    const w = await world(s, switchable(mode, log));
    await ingestRows(w.deps, s, [{ id: "r1", lang: "ar", text: EN_BODY }], { now: NOW });
    const mark = w.ops.length;
    mode.answer = true; mode.stop = null;
    // the carried r1 and a fresh copy of r1 on the same page
    const res: any = await ingestRows(w.deps, s, [{ id: "r1", lang: "ar", text: EN_BODY }], { now: NOW });
    expect(w.opsOf("r1", mark)).toEqual(["resolve:accepted"]);
    expect(w.snap().accepted).toEqual(["r1"]);
    expect(w.snap().pending).toEqual([]);
    expect(w.snap().billed).toBe(1);
    expect(res.newlyAccepted).toBe(1);
    const mark2 = w.ops.length;
    await ingestRows(w.deps, s, [{ id: "r1", lang: "ar", text: EN_BODY }], { now: NOW });
    await drainPending(w.deps, s);
    expect(w.opsOf("r1", mark2)).toEqual([]);
    expect(w.snap().accepted).toEqual(["r1"]);
    expect(w.snap().billed).toBe(1);
    expect(log.topic).toBe(0);
  });
});

describe("G2-963 probe: kept fields never reach the customer file", () => {
  const FILTERS: StageFilter[] = [{ kind: "language", lang: "ar", field: "lang" }, { kind: "exclude_replies", field: "is_reply" } as StageFilter];
  for (const carriedPath of [false, true]) {
    it(`P7 ${carriedPath ? "carried" : "fresh"} body yes: the stored row keeps lang and is_reply; the CSV has 2 columns and neither CSV nor xlsx names them`, async () => {
      const log = { body: 0, topic: 0, asked: [] as string[] };
      const mode = { answer: (carriedPath ? undefined : true) as boolean | undefined, stop: (carriedPath ? "budget" : null) as "budget" | "failed" | null };
      const s = stage({ relevance: SPEC, filters: FILTERS }, 10, cols("id", "text"));
      const w = await world(s, switchable(mode, log));
      await ingestRows(w.deps, s, [{ id: "r1", lang: "ar", is_reply: "no", text: EN_BODY }], { now: NOW });
      if (carriedPath) {
        expect(w.snap().pending).toEqual([["r1", "not_reviewed"]]);
        mode.answer = true; mode.stop = null;
        await drainPending(w.deps, s);
      }
      expect(w.snap().accepted).toEqual(["r1"]);
      const rows = w.items.acceptedRows("s") as Array<Record<string, unknown>>;
      expect(rows[0].lang).toBe("ar");
      const built = await buildMissionFiles(planOf([s]), { s: rows }, undefined, undefined, { completeContract: false, now: NOW });
      const h = await headersOf(built);
      expect(h.csvHeader.split(",").map((x) => x.replace(/"/g, "").trim())).not.toEqual(expect.arrayContaining(["lang"]));
      expect(h.csvHeader).not.toMatch(/is_reply|\blang\b/);
      expect(rows[0].is_reply).toBe("no");
      expect(h.csvHeader.split(",").length).toBe(2);
      expect(h.cells).not.toEqual(expect.arrayContaining(["lang", "is_reply"]));
      expect(h.csv).toContain("This body is English");
    });
  }
});

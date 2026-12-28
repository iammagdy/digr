import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createMemoryStore } from "../agent/src/memoryStore";
import { ingestRows, type IngestDeps, type IngestOptions } from "../agent/src/items/ingest";
import { ItemStore } from "../agent/src/items/itemStore";
import { billedUnits, peopleWithoutRequestedContact } from "../src/lib/agentMission/billableRows";
import { filterVerdict, yieldReadOf, type StageFilter } from "../src/lib/agentMission/filters";
import { placeVerdict } from "../src/lib/agentMission/places";
import { priceMissionByCode } from "../src/lib/agentMission/price";
import { stagePriceInputs, type PricedPlan } from "../src/lib/agentMission/plan";
import { emptyReviewState } from "../agent/src/review";

/**
 * O-TRUST-A2b (re-anchored on main 7f05a788, D-0918 / D-0919). Synthetic rows only, no network, no real call.
 * Part 1: F7 is an INGEST-ONLY rule and planning, price and hold do not move (the P0 of HoCR G1-A2-r1).
 * Part 2: the P1-1 test of HoCR G2-961 (the first missing_core check).
 * Part 3: the card reservation notes of HoCR G1-r2 that the CTO cuts (D-0919) keep: P2-2 (a card whose source share is full reserves nothing) and P2-3 (a textless stage never reaches the card check).
 */
const NOW = Date.parse("2026-12-28T00:00:00Z");
const LONG = "هذا نص طويل يكفي ليكون عنصرا مكتوبا في الملف التجريبي";

const planOf = (stages: any[]): PricedPlan => ({ summary_ar: "خطة.", stages, compiled: { by: "compiler" }, price: priceMissionByCode(stagePriceInputs(stages)) }) as PricedPlan;

function stage(extra: Record<string, unknown> = {}): any {
  return {
    key: "s", parent_key: null, title_ar: "شركات", endpoint_id: "synthetic.local", planned_rows: 10, expected_rows: 10,
    measured_cost_per_row_usd: 0.01, deliver: true, yield_share: 1, review_share: 0, columns: [{ key: "name", title_ar: "الاسم" }, { key: "country", title_ar: "الدولة" }],
    sample_rows: [], filters: [], ...extra,
  };
}

type Reviewer = NonNullable<IngestDeps["reviewer"]>;
function yesAll(asked: string[] = []): Reviewer {
  return { budgetUsd: 1, review: async ({ rows }: any) => new Map(rows.map((r: any) => { asked.push(String(r.id)); return [String(r.id), true] as [string, boolean]; })), state: async () => emptyReviewState() } as Reviewer;
}

async function run(stages: any[], target: string, batches: Array<{ stage: any; rows: unknown[]; options?: IngestOptions }>, reviewer?: Reviewer) {
  const items = await ItemStore.open(createMemoryStore(), "msn_trust_a2b");
  const plan = planOf(stages);
  const deps: IngestDeps = { items, plan, addEvent: async () => undefined, ...(reviewer ? { reviewer } : {}) };
  for (const batch of batches) await ingestRows(deps, batch.stage, batch.rows, { now: NOW, ...(batch.options ?? {}) });
  const accepted = items.acceptedRows(target) as Array<Record<string, unknown>>;
  const excluded = new Map(items.excludedItems(target).map((i) => [i.id, i.reason]));
  const unbilled = peopleWithoutRequestedContact(plan, { [target]: accepted }).total;
  const billed = billedUnits({ delivered: accepted.length, unbilledTotal: unbilled, unbilledInGroup: 0, stageCounts: null }).deliveredUnits;
  return { ids: accepted.map((r) => String(r.id)), excluded, billed };
}

const placeFilter = (extra: Partial<StageFilter> = {}): StageFilter => ({ kind: "place", field: "country", fields: ["country"], values: ["مصر"], places: ["EG"], by_source: true, ...extra }) as StageFilter;

// ---------------------------------------------------------------------------------------------------- 1. F7 by_source, ingest only
describe("A2b F7: a blank country field no longer passes a by_source row at ingest, and nothing else moves", () => {
  // HoCR's probe (G1-A2-r1), copied, not imported: 10 yield rows, 5 with a country and 5 with a blank one
  const probeFilter = placeFilter({ enabled: true });
  const probeRows = [
    ...Array.from({ length: 5 }, (_, i) => ({ id: `e${i}`, name: `Acme ${i}`, country: "Egypt" })),
    ...Array.from({ length: 5 }, (_, i) => ({ id: `b${i}`, name: `Acme Holdings ${i}`, country: "" })),
  ];

  it("PRICE PIN: the planning call shape (no strictBySource) keeps yield 1, unit price 55.715 and hold 5572", () => {
    const verdicts = probeRows.map((r) => filterVerdict([probeFilter], r, { textKey: null, now: NOW, cairoDays: true }));
    const passing = verdicts.filter((v) => v === null).length;
    const yieldShare = Math.min(1, Math.max(0.02, passing / probeRows.length));
    const price = priceMissionByCode([{ rows: 100, costPerRowUsd: 0.01, deliver: true, yield: yieldShare }] as never) as { unitPricePoints?: number; maxChargePoints?: number };
    expect(passing).toBe(10);
    expect(yieldShare).toBe(1);
    expect(price.unitPricePoints).toBe(55.715);
    expect(price.maxChargePoints).toBe(5572);
  });

  it("PLANNING GATE and PLAN EDIT pins: the spec.ts and planEdit.ts call shapes still pass every row", () => {
    // agent/src/engine/spec.ts: filterVerdict([f], r, { textKey: null, now: 0 }) on the mapped rows
    expect(probeRows.filter((r) => filterVerdict([probeFilter], r, { textKey: null, now: 0 }) === null)).toHaveLength(10);
    // src/lib/agentMission/planEdit.ts: filterVerdict(enabled.flatMap(yieldReadOf), r, { textKey, now })
    expect(probeRows.filter((r) => filterVerdict([probeFilter].flatMap(yieldReadOf), r, { textKey: null, now: NOW }) === null)).toHaveLength(10);
  });

  it("DIRECT: strictBySource turns a blank country field into no_evidence, and only a country field", () => {
    const blank = { name: "Acme", country: "" };
    expect(placeVerdict(["EG"], blank, ["country"], { bySource: true })).toBe("pass");
    expect(placeVerdict(["EG"], blank, ["country"], { bySource: true, strictBySource: true })).toBe("no_evidence");
    expect(placeVerdict(["EG"], blank, ["country"], { bySource: false, strictBySource: true })).toBe("no_evidence");
    // a plan whose fields are only city, website, phone or address keeps today's pass
    expect(placeVerdict(["EG"], { city: "", website: "https://acme.com" }, ["city", "website"], { bySource: true, strictBySource: true })).toBe("pass");
    // no field named and no place key on the row (the «33 of 842» source)
    expect(placeVerdict(["EG"], { name: "Acme" }, [], { bySource: true, strictBySource: true })).toBe("pass");
    // E4 verbatim: a country field is NAMED, the cell holds text the place read cannot use: no evidence under strict, pass under by_source alone
    expect(placeVerdict(["EG"], { country: "Narnia" }, ["country"], { bySource: true })).toBe("pass");
    expect(placeVerdict(["EG"], { country: "Narnia" }, ["country"], { bySource: true, strictBySource: true })).toBe("no_evidence");
    // evidence still wins
    expect(placeVerdict(["EG"], { country: "Egypt" }, ["country"], { bySource: true, strictBySource: true })).toBe("pass");
    expect(placeVerdict(["EG"], { country: "France" }, ["country"], { bySource: true, strictBySource: true })).toBe("other_place");
  });

  it("INGEST probe (red on the parent): Acme Holdings with a blank country and by_source is filter_place and charged 0, in both modes", async () => {
    for (const raw of [false, true]) {
      const s = stage({ filters: [placeFilter()] });
      const got = await run([s], "s", [{ stage: s, rows: [{ id: "a", name: "Acme Holdings", country: "" }], options: raw ? { raw: true } : {} }]);
      expect(got.excluded.get("a"), `raw=${raw}`).toBe("filter_place");
      expect(got.ids, `raw=${raw}`).toEqual([]);
      expect(got.billed, `raw=${raw}`).toBe(0);
    }
  });

  it("INGEST counters: a named country, a blank city-only plan, no place field at all, another country, and by_source false", async () => {
    const cases: Array<[string, StageFilter, Record<string, unknown>, boolean, string | null]> = [
      ["country Egypt, by_source", placeFilter(), { id: "a", name: "Acme", country: "Egypt" }, true, null],
      ["Tomba shape: city blank, website .com, plan fields city+website", placeFilter({ field: "city", fields: ["city", "website"] }), { id: "a", name: "Acme", city: "", website: "https://acme.com" }, true, null],
      ["no place field named and the row has none", placeFilter({ field: undefined, fields: undefined }), { id: "a", name: "Acme" }, true, null],
      ["country France under an Egypt ask", placeFilter(), { id: "a", name: "Acme", country: "France" }, false, "filter_place"],
      ["by_source false, blank country", placeFilter({ by_source: false }), { id: "a", name: "Acme", country: "" }, false, "filter_place"],
    ];
    for (const [label, filter, row, kept, reason] of cases) {
      const s = stage({ filters: [filter], columns: [{ key: "name", title_ar: "الاسم" }, { key: "country", title_ar: "الدولة" }, { key: "city", title_ar: "المدينة" }, { key: "website", title_ar: "الموقع" }] });
      const got = await run([s], "s", [{ stage: s, rows: [row] }]);
      expect(got.ids.length === 1, label).toBe(kept);
      if (!kept) expect(got.excluded.get("a"), label).toBe(reason);
    }
  });

  it("SCOPE PIN: strictBySource is named only in places.ts, filters.ts and ingest.ts", () => {
    const hits: string[] = [];
    for (const root of ["src", "agent/src"]) {
      for (const f of readdirSync(root, { recursive: true }) as string[]) {
        if (!/\.tsx?$/.test(f)) continue;
        if (readFileSync(join(root, f), "utf8").includes("strictBySource")) hits.push(`${root}/${f}`);
      }
    }
    expect(hits.sort()).toEqual(["agent/src/items/ingest.ts", "src/lib/agentMission/filters.ts", "src/lib/agentMission/places.ts"]);
  });
});

// ---------------------------------------------------------------------------------------------------- 2. HoCR G2-961 P1-1
describe("A2b P1-1 (G2-961): the first missing_core check is pinned", () => {
  it("a blank RAW place cell with a promised place is missing_core and charged 0, though the promised place would fill the cell", async () => {
    const s = stage({
      columns: [{ key: "name", title_ar: "الاسم", required: true }, { key: "city", title_ar: "المدينة", required: true }, { key: "website", title_ar: "الموقع" }],
      filters: [placeFilter({ field: "city", fields: ["city", "website"] })],
    });
    const got = await run([s], "s", [{ stage: s, rows: [{ id: "a", name: "Alpha", city: "", website: "https://alpha.com" }, { id: "b", name: "Beta", city: "Cairo", website: "https://beta.com" }] }]);
    expect(got.excluded.get("a")).toBe("missing_core");
    expect(got.ids).toEqual(["b"]);
    expect(got.billed).toBe(1);
  });
});

// ---------------------------------------------------------------------------------------------------- 3. card reservation notes (HoCR G1-r2), the rows the CTO cuts keep
const T1 = "منتج أول بنص كامل وواضح يكفي لأن يكون هو العنصر الذي رآه العميل";
const T2 = "منتج ثان بنص كامل وواضح يكفي لأن يكون هو العنصر الذي رآه العميل";
const cardStage = (extra: Record<string, unknown> = {}, accepted = ["c1", "c2"]): any => stage({
  planned_rows: 3, expected_rows: 3,
  columns: [{ key: "text", title_ar: "النص" }, { key: "price", title_ar: "السعر" }],
  sample_rows: [{ id: "c1", text: T1, price: 1 }, { id: "c2", text: T2, price: 2 }],
  relevance: { judge: "model", subject_ar: "منتجات", terms: [], text_columns: ["text"], review: true, accepted_ids: accepted },
  ...extra,
});
const plain = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `n${i + 1}`, text: `${LONG} ${i + 1}`, price: 10 + i }));

describe("A2b P2-2: a card whose source share is full reserves nothing", () => {
  const quotaStage = (): any => stage({
    planned_rows: 4, expected_rows: 4,
    columns: [{ key: "text", title_ar: "النص" }, { key: "author", title_ar: "الكاتب" }],
    sample_rows: [{ id: "cA", text: T1, author: "alpha" }],
    relevance: { judge: "model", subject_ar: "منشورات", terms: [], text_columns: ["text"], review: true, accepted_ids: ["cA"] },
  });
  const quota = { fields: ["author"], values: ["alpha", "beta"], perValue: 2 };
  const row = (id: string, author: string, n: string) => ({ id, text: `${LONG} ${n}`, author });

  it("alpha is full (2 of 2), its card arrives after two beta rows: both beta rows are accepted and the card is target_reached", async () => {
    const s = quotaStage();
    const got = await run([s], "s", [
      { stage: s, rows: [row("a0", "alpha", "صفر"), row("a1", "alpha", "واحد")], options: { sourceQuota: quota } },
      { stage: s, rows: [row("b1", "beta", "اثنان"), row("b2", "beta", "ثلاثة"), { id: "cA", text: T1, author: "alpha" }], options: { sourceQuota: quota } },
    ], yesAll());
    expect(got.ids.sort()).toEqual(["a0", "a1", "b1", "b2"]);
    expect(got.excluded.get("cA")).toBe("target_reached");
    expect(got.billed).toBe(4);
  });

  it("counter: alpha still has room, its card keeps the reservation and the last beta row is target_reached", async () => {
    const s = quotaStage();
    const got = await run([s], "s", [
      { stage: s, rows: [row("a0", "alpha", "صفر"), row("b0", "beta", "واحد")], options: { sourceQuota: quota } },
      { stage: s, rows: [row("b1", "beta", "اثنان"), row("b2", "beta", "ثلاثة"), { id: "cA", text: T1, author: "alpha" }], options: { sourceQuota: quota } },
    ], yesAll());
    expect(got.ids.sort()).toEqual(["a0", "b0", "b1", "cA"]);
    expect(got.excluded.get("b2")).toBe("target_reached");
  });
});

describe("A2b P2-3: a stage whose rows carry no written text never reaches the card check, and its card sample never holds a slot", () => {
  const textless = (): any => stage({
    planned_rows: 2, expected_rows: 2,
    columns: [{ key: "name", title_ar: "الاسم" }, { key: "price", title_ar: "السعر" }],
    sample_rows: [{ id: "c1", name: "منتج", price: 5 }],
    relevance: { judge: "model", subject_ar: "منتجات", terms: [], text_columns: ["text"], review: true, accepted_ids: ["c1"] },
  });

  it("PIN (green on the parent too): every row of such a stage is no_text before any card or review logic, the card included, and nothing is asked", async () => {
    const asked: string[] = [];
    const s = textless();
    const got = await run([s], "s", [{ stage: s, rows: [{ id: "c1", name: "منتج", price: 5 }, { id: "c2", name: "منتج ثان", price: 6 }] }], yesAll(asked));
    expect(got.excluded.get("c1")).toBe("no_text");
    expect(got.excluded.get("c2")).toBe("no_text");
    expect(got.ids).toEqual([]);
    expect(asked).toEqual([]);
  });

  it("a card sample with no written text reserves no slot for a later batch", async () => {
    const s = cardStage({ planned_rows: 2, expected_rows: 2, sample_rows: [{ id: "c1", text: "", price: 1 }] }, ["c1"]);
    const got = await run([s], "s", [{ stage: s, rows: plain(3) }], yesAll());
    expect(got.ids).toEqual(["n1", "n2"]);
  });
});

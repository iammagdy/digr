import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { createMemoryStore } from "../agent/src/memoryStore";
import { ingestRows } from "../agent/src/items/ingest";
import { ItemStore } from "../agent/src/items/itemStore";
import { buildMissionFiles } from "../agent/src/workbook";
import { boundLevel, recipeLevel, runnableRecipesOf, type RecipeKeys } from "../src/lib/agentMission/enforcement";
import { compileStageConstraints } from "../src/lib/agentMission/stageConstraints";
import { assumptionLinesShown, filterVerdict, type StageFilter } from "../src/lib/agentMission/filters";
import { gapLinesAr } from "../src/lib/agentMission/gapLines";
import { applyPlanEdits } from "../src/lib/agentMission/planEdit";
import { editPlanForCustomer } from "../src/lib/agentMission/customerActions";
import { cardParityIssues, sealCardParity } from "../src/lib/agentMission/cardParity";
import { priceMissionByCode, settlementCharge } from "../src/lib/agentMission/price";
import { stagePriceInputs, type PricedPlan } from "../src/lib/agentMission/plan";

/**
 * D-0502 (Tier A), HoCR G1 r2 items 1 and 4, on Developer's branch A (5c0d2ce9).
 * Fix 1: a FULL condition needs every runnable recipe to map the exact field the stage's one filter reads; a row the full filter cannot classify is excluded, never delivered or billed.
 * Fix 4: a ready-card edit re-derives level / require_tag / constraints / gap lines from the edited filter and the stored recipe evidence.
 * Money: the incident's exported price (7.418125 points per unit, 86-point hold) through the real settlement calculator. Rows and text are synthetic.
 */
const UNIT = 7.418125;
const HOLD = 86;
const NOW = Date.parse("2026-12-06T12:00:00Z");
const charge = (units: number) => settlementCharge({ deliveredUnits: units, unitPricePoints: UNIT, reservedPoints: HOLD });

const COLS = [
  { key: "text", title_ar: "النص" },
  { key: "created_at", title_ar: "تاريخ النشر" },
];
const shape = (isChild = false) => ({ columns: COLS, textColumns: ["text"], isChild, unitAr: "منشورات" });
const ASK_REPLIES = { period: null, language: null, country: null, exclude: ["replies"] as const };

const stageOf = (filters: StageFilter[], extra: Record<string, unknown> = {}): any => ({
  key: "posts", parent_key: null, title_ar: "منشورات", endpoint_id: "synthetic.posts", planned_rows: 10, expected_rows: 10,
  measured_cost_per_row_usd: 0.01, deliver: true, yield_share: 1, review_share: 0, columns: COLS, sample_rows: [], filters, ...extra,
});
const planOf = (stages: any[], compiled: Record<string, unknown> = { by: "compiler" }): PricedPlan =>
  ({ summary_ar: "خطة.", notes_ar: [], stages, compiled, price: priceMissionByCode(stagePriceInputs(stages)) }) as unknown as PricedPlan;

async function deliver(plan: PricedPlan, rows: Record<string, unknown>[]) {
  const items = await ItemStore.open(createMemoryStore(), "msn_fix14");
  const stage = plan.stages[0] as any;
  await ingestRows({ items, plan, addEvent: async () => undefined } as any, stage, rows, { raw: true, now: NOW, targetRows: 10 } as any);
  const accepted = items.acceptedRows(stage.key);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load((await buildMissionFiles(plan, { [stage.key]: accepted })).xlsx as any);
  // the data sheet is the stage's own (its title); every other sheet is the method / notes
  const sheet = wb.worksheets.find((w) => w.name === stage.title_ar);
  if (!sheet) throw new Error(`no data sheet among ${wb.worksheets.map((w) => w.name).join(",")}`);
  let fileRows = 0;
  sheet.eachRow((row, n) => { if (n > 1 && row.values && (row.values as unknown[]).some((v) => v !== null && v !== undefined && v !== "")) fileRows += 1; });
  return { accepted, fileRows, money: charge(accepted.length) };
}

describe("D-0502 fix 1: full needs the exact field on every runnable recipe; unclassified rows fail closed", () => {
  const PRIMARY: RecipeKeys = { mappedKeys: ["id", "text", "created_at", "is_comment_reply"] };
  const FALLBACK_OTHER_FIELD: RecipeKeys = { mappedKeys: ["id", "text", "created_at", "reply_to_id"] };
  const FALLBACK_SAME_FIELD: RecipeKeys = { mappedKeys: ["id", "text", "created_at", "is_comment_reply"] };

  it("F1a must-pass: a fallback that maps its reply under ANOTHER key → partial gap, no «دون الردود.» line", () => {
    const cc = compileStageConstraints(ASK_REPLIES, [PRIMARY, FALLBACK_OTHER_FIELD], shape(), PRIMARY.mappedKeys!);
    expect(cc.constraints).toEqual([{ kind: "exclude_replies", value: true, level: "partial", recipes: 2 }]);
    expect(cc.filters).toHaveLength(1);
    expect(cc.filters[0]).toMatchObject({ kind: "exclude_replies", field: "is_comment_reply", level: "partial" });
    expect(cc.gaps).toEqual([{ cls: "replies", reason: "not_enforced", level: "partial" }]);
    expect(assumptionLinesShown([], cc.filters)).not.toContain("دون الردود.");
    expect(gapLinesAr(cc.gaps).length).toBeGreaterThan(0);
  });

  it("F1b counter: the fallback maps the SAME key → full, the line shows, and a fallback thread reply with no handle is excluded and not billed", async () => {
    const cc = compileStageConstraints(ASK_REPLIES, [PRIMARY, FALLBACK_SAME_FIELD], shape(), PRIMARY.mappedKeys!);
    expect(cc.constraints[0].level).toBe("full");
    expect(cc.gaps).toEqual([]);
    expect(assumptionLinesShown([], cc.filters)).toContain("دون الردود.");
    const d = await deliver(planOf([stageOf(cc.filters)]), [
      { id: "1", text: "منشور أصلي عن العقارات", created_at: "2026-12-05T10:00:00Z", is_comment_reply: false },
      { id: "2", text: "رد داخل سلسلة بلا اسم في أوله", created_at: "2026-12-05T10:00:00Z", is_comment_reply: true },
    ]);
    expect(d.accepted.map((r) => r.id)).toEqual(["1"]);
    expect(d.fileRows).toBe(1);
    expect(d.money).toEqual(charge(1));
  });

  it("F1c column-only false signal: a card column titled «هل هو رد» that the fallback does not map is no evidence for it", () => {
    const cols = [...COLS, { key: "is_reply", title_ar: "هل هو رد" }];
    const sh = { columns: cols, textColumns: ["text"], isChild: false, unitAr: "منشورات" };
    const primary: RecipeKeys = { mappedKeys: ["id", "text", "created_at", "is_reply"] };
    const textOnly: RecipeKeys = { mappedKeys: ["id", "text", "created_at"] };
    const cc = compileStageConstraints(ASK_REPLIES, [primary, textOnly], sh, primary.mappedKeys!);
    expect(cc.constraints[0].level).toBe("partial");
    expect(assumptionLinesShown([], cc.filters)).not.toContain("دون الردود.");
    // the recipe's own level: the card column is not a key this recipe maps (by name or by title)
    expect(recipeLevel("exclude_replies", null, textOnly, sh)).toBe("partial");
    const titled = { ...sh, columns: [...COLS, { key: "flag_x", title_ar: "هل هو رد" }] };
    expect(recipeLevel("exclude_replies", null, textOnly, titled)).toBe("partial");
    expect(recipeLevel("exclude_replies", null, { mappedKeys: ["id", "text", "flag_x"] }, titled)).toBe("full");
  });

  it("F1d an unmeasured alternate on the PAID side (no mapped keys) → no evidence, gap, no filter", () => {
    const stage = stageOf([], {
      engine: { endpoint_id: "a", params: { q: "x" }, map_code: "m1", mapped_keys: PRIMARY.mappedKeys, alternatives: [] },
      paid_sources: { on: false, free_only: { alternatives: [] }, with_paid: { alternatives: [{ endpoint_id: "paid", params: { q: "x" }, map_code: "m2", cursor_param: null, map_file_id: "page" }] } },
    });
    const recipes = runnableRecipesOf(stage);
    expect(recipes).toEqual([{ mappedKeys: PRIMARY.mappedKeys }, { mappedKeys: null }]);
    const cc = compileStageConstraints(ASK_REPLIES, recipes, shape(), PRIMARY.mappedKeys!);
    expect(cc.constraints[0].level).toBe("none");
    expect(cc.filters).toEqual([]);
    expect(cc.gaps).toEqual([{ cls: "replies", reason: "no_field", level: "none" }]);
  });

  it("F1e a later page missing the flag: the unclassified row is excluded; explicit false and 0 are evidence (file rows and settlement)", async () => {
    const full: StageFilter = { kind: "exclude_replies", field: "is_comment_reply", level: "full" };
    const d = await deliver(planOf([stageOf([full])]), [
      { id: "1", text: "منشور أول", created_at: "2026-12-05T10:00:00Z", is_comment_reply: false },
      { id: "2", text: "منشور ثان", created_at: "2026-12-05T10:00:00Z", is_comment_reply: 0 },
      { id: "3", text: "صفحة لاحقة بلا علم الرد", created_at: "2026-12-05T10:00:00Z" },
      { id: "4", text: "علم فارغ", created_at: "2026-12-05T10:00:00Z", is_comment_reply: "" },
    ]);
    expect(d.accepted.map((r) => r.id)).toEqual(["1", "2"]);
    expect(d.fileRows).toBe(2);
    expect(d.money).toEqual(charge(2));
    expect(filterVerdict([full], { text: "x" }, { textKey: "text", now: NOW })).toBe("filter_reply");
  });

  it("F1e control: a filter with no level (older plans, the compiler) keeps today's reading of a missing flag", () => {
    expect(filterVerdict([{ kind: "exclude_replies", field: "is_comment_reply" }], { text: "x" }, { textKey: "text", now: NOW })).toBeNull();
  });

  it("F1f a full language filter with no tag and no letters is not delivered as compliant", () => {
    expect(filterVerdict([{ kind: "language", lang: "ar", field: "lang", level: "full" }], { text: "🔥🔥 https://x.y" }, { textKey: "text", now: NOW })).toBe("filter_language");
    expect(filterVerdict([{ kind: "language", lang: "ar", field: "lang" }], { text: "🔥🔥 https://x.y" }, { textKey: "text", now: NOW })).toBeNull();
  });

  it("F1g boundLevel: place is full when every recipe maps one of the filter's evidence fields", () => {
    const sh = { columns: COLS, textColumns: ["text"], isChild: false };
    const f: StageFilter = { kind: "place", values: ["مصر"], fields: ["country", "city"] };
    expect(boundLevel("place", null, [{ mappedKeys: ["text", "country"] }, { mappedKeys: ["text", "city"] }], sh, f)).toBe("full");
    expect(boundLevel("place", null, [{ mappedKeys: ["text", "country"] }, { mappedKeys: ["text", "address"] }], sh, f)).toBe("none");
  });
});

describe("D-0502 fix 4: a ready-card edit re-derives enforcement before it is saved", () => {
  const modelFirst = (langFilterKeys: ReadonlyArray<string> | null, altKeys?: ReadonlyArray<string> | null) => {
    const stage = stageOf([{ kind: "language", lang: "ar", field: "lang", level: "full" }], {
      unit_noun_ar: "منشورات",
      engine: { endpoint_id: "a", params: { q: "x" }, map_code: "m1", ...(langFilterKeys ? { mapped_keys: langFilterKeys } : {}), alternatives: altKeys === undefined ? [] : [{ endpoint_id: "b", params: { q: "y" }, map_code: "m2", cursor_param: null, map_file_id: "page", ...(altKeys ? { mapped_keys: altKeys } : {}) }] },
    });
    const plan = planOf([stage], {
      by: "compiler", platform: "x", platform_ar: "إكس", promises: {},
      conditions: { named: false, topic: false, period: false, language: true, country: false, replies: false, reposts: false },
      constraints: { posts: [{ kind: "language", value: "ar", level: "full", recipes: 1 }] },
      llm: { understanding_ar: "—", request_parts_ar: [], steps: [{ key: "posts", platform: "x", capability: "search", source: null, topic: "", period: null, terms: [], language: "ar", country: null, exclude: [] }] },
    });
    return sealCardParity(plan).plan;
  };
  const toEnglish = { stages: [{ key: "posts", filters: [{ kind: "language", lang: "en" }] }] };
  const rowsAr = [
    { id: "en1", text: "A post in English about housing", lang: "en", created_at: "2026-12-05T10:00:00Z" },
    { id: "fr0", text: "Un article en francais sur le logement", created_at: "2026-12-05T10:00:00Z" },
    { id: "fr1", text: "Bonjour tout le monde ici", lang: "fr", created_at: "2026-12-05T10:00:00Z" },
  ];

  it("F4a must-pass: Arabic → English keeps full only with the tag rule; tagged English delivered, untagged French excluded and not billed", async () => {
    const before = modelFirst(["id", "text", "lang", "created_at"]);
    expect(cardParityIssues(before)).toEqual([]);
    const r = applyPlanEdits(before, toEnglish, { now: NOW });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const f = r.plan.stages[0].filters![0];
    expect(f).toMatchObject({ kind: "language", lang: "en", level: "full", require_tag: true });
    expect(r.plan.compiled!.constraints!.posts).toEqual([{ kind: "language", value: "en", level: "full", recipes: 1 }]);
    const sealed = sealCardParity(r.plan);
    expect(sealed.issues).toEqual([]);
    expect(sealed.plan.price).toEqual(r.plan.price);
    const d = await deliver(sealed.plan, rowsAr);
    expect(d.accepted.map((x) => x.id)).toEqual(["en1"]);
    expect(d.fileRows).toBe(1);
    expect(d.money).toEqual(charge(1));
  });

  it("F4b toggle-off control: the constraint is waived, no gap or line, nothing excluded for language, price untouched", async () => {
    const before = modelFirst(["id", "text", "lang", "created_at"]);
    const r = applyPlanEdits(before, { stages: [{ key: "posts", filters: [{ kind: "language", enabled: false }] }] }, { now: NOW });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.plan.compiled!.constraints!.posts[0]).toMatchObject({ kind: "language", waived: true });
    const sealed = sealCardParity(r.plan);
    expect(sealed.issues).toEqual([]);
    expect(sealed.plan.compiled!.conditions!.language).toBe(false);
    expect(sealed.plan.price.reservePoints).toBe(before.price.reservePoints);
    const d = await deliver(sealed.plan, rowsAr);
    expect(d.accepted).toHaveLength(3);
    expect(d.money).toEqual(charge(3));
  });

  it("F4c a fallback recipe with text only → English edit is partial: filter kept, no tag rule, no «باللغة الإنجليزية فقط.» line, partial gap", () => {
    const before = modelFirst(["id", "text", "lang", "created_at"], ["id", "text", "created_at"]);
    expect(before.compiled!.constraints!.posts[0].level).toBe("full");
    const r = applyPlanEdits(before, toEnglish, { now: NOW });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const f = r.plan.stages[0].filters![0];
    expect(f.level).toBe("partial");
    expect(f.require_tag).toBeUndefined();
    const sealed = sealCardParity(r.plan);
    expect(sealed.issues).toEqual([]);
    expect(assumptionLinesShown([], sealed.plan.stages[0].filters!)).not.toContain("باللغة الإنجليزية فقط.");
    expect(sealed.plan.notes_ar!.some((l) => gapLinesAr([{ cls: "language", reason: "not_enforced", level: "partial" }]).includes(l))).toBe(true);
  });

  it("F4d an edit no recipe can show (unrecorded recipe evidence) is refused before saving", () => {
    const before = modelFirst(null);
    const r = applyPlanEdits(before, toEnglish, { now: NOW });
    expect(r.ok).toBe(false);
  });

  it("F4f the customer's edit path saves the re-derived, resealed card (neutral headline, tag rule, no parity issue)", async () => {
    const before = { ...modelFirst(["id", "text", "lang", "created_at"]), summary_ar: "منشورات باللغة العربية فقط عن العقارات." };
    const saved: any[] = [];
    const row = { id: "msn_fix14", user_id: "u1", status: "plan_ready", plan: before, request_text: "طلب", updated_at: "2026-12-06T10:00:00.000Z" };
    const builder = (): any => {
      let updating: any = null;
      const b: any = {
        select: () => (updating ? (saved.push(updating), Promise.resolve({ data: [{ id: row.id }], error: null })) : b),
        eq: () => b, is: () => b,
        maybeSingle: async () => ({ data: row }),
        update: (p: any) => { updating = p; return b; },
        insert: async () => ({ error: null }),
      };
      return b;
    };
    const client = { from: builder, storage: { from: () => ({ download: async () => ({ data: null }) }) } };
    const r = await editPlanForCustomer(client, { id: row.id, userId: "u1", edits: toEnglish });
    expect(r.ok).toBe(true);
    expect(saved).toHaveLength(1);
    const plan = saved[0].plan as PricedPlan;
    expect(plan.stages[0].filters![0]).toMatchObject({ lang: "en", level: "full", require_tag: true });
    expect(cardParityIssues(plan)).toEqual([]);
    expect(plan.summary_ar).toBe(sealCardParity(plan).plan.summary_ar);
    expect(saved[0].reserved_points).toBe(before.price.reservePoints);
  });

  it("F4e a plan without compiled.llm edits exactly as before (no re-derivation)", () => {
    const stage = stageOf([{ kind: "language", lang: "ar", field: "lang" }]);
    const r = applyPlanEdits(planOf([stage]), toEnglish, { now: NOW });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.plan.stages[0].filters![0]).toEqual({ kind: "language", lang: "en", field: "lang" });
  });
});

import { createHash } from "node:crypto";
import { appendFileSync } from "node:fs";
import ExcelJS from "exceljs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runEngine } from "../agent/src/engine/run";
import { RAW_PATH, type Gateway } from "../agent/src/gateway";
import { ingestRows, type IngestDeps } from "../agent/src/items/ingest";
import { ItemStore } from "../agent/src/items/itemStore";
import { isPlaceIdentityStage, placeGuardOf } from "../agent/src/items/placeIdentity";
import { createMemoryStore, newMission } from "../agent/src/memoryStore";
import { runExecution, type RunnerDeps } from "../agent/src/runMission";
import { createSourceGateway, stageScopeOf } from "../agent/src/engine/sourceGateway";
import { buildLiveSnapshot } from "../agent/src/stage2/liveSnapshot";
import { priceMissionByCode } from "../src/lib/agentMission/price";
import { stagePriceInputs, type PricedPlan } from "../src/lib/agentMission/plan";
import { createJobCallBudget } from "../src/lib/server/callBudget";
import { fakeMoneyClient, quoteJobId } from "./helpers/agentMoney";

/**
 * DT-20261213-dup-place PR-A (D-0587/D-0589, PLAN-v2 §2 + BUILD-CONDITIONS C1/C2). ONE BUSINESS LISTED TWICE on a list of places (same full international phone, one name inside the other) is accepted once;
 * the guard is THIS stage's own compiled LLM step (C1); a page of fresh listings of a business already accepted is progress, never a barren page (C2). Anonymized synthetic rows only.
 */
const MAPS = "serpapi.x.google-maps";
const NOW = Date.parse("2026-12-13T12:00:00Z");
const COLS = [
  { key: "text", title_ar: "الاسم" }, { key: "phone", title_ar: "رقم الهاتف" }, { key: "rating", title_ar: "التقييم" }, { key: "reviews", title_ar: "عدد التقييمات" },
  { key: "address", title_ar: "العنوان" }, { key: "country", title_ar: "الدولة" }, { key: "link", title_ar: "الرابط" },
];
const SAMPLE = [{ text: "مقهى النيل", phone: "+966 11 234 5678", rating: 4.5, reviews: 120, address: "شارع ١، الرياض", country: "SA", link: "https://maps.example/s1" }];
const placeStage = (key: string, planned: number, extra: Record<string, unknown> = {}): any => ({
  key, title_ar: "الأماكن", endpoint_id: MAPS, parent_key: null, deliver: true, planned_rows: planned, expected_rows: planned, yield_share: 1, review_share: 0,
  columns: COLS, sample_rows: SAMPLE, filters: [], measured_by: [], measured_from_calls: [], measured_cost_per_row_usd: 0.001,
  engine: { endpoint_id: MAPS, params: { q: key }, cursor_param: "cursor", map_code: "return inputs.page", map_file_id: "page", parent_binding: null },
  ...extra,
});
type Step = { key: string; topic: string | null; terms: string[]; source?: { kind: string; value: string } | null };
const llmStep = (s: Step) => ({ key: s.key, platform: "google", capability: "google.serp.maps", source: s.source ?? null, topic: s.topic, period: null, terms: s.terms });
const planOf = (stages: any[], steps: Step[] | null, understanding = "أماكن"): PricedPlan =>
  ({ summary_ar: "خطة أماكن.", stages, compiled: { by: "compiler", ...(steps ? { llm: { understanding_ar: understanding, steps: steps.map(llmStep) } } : {}) }, price: priceMissionByCode(stagePriceInputs(stages)) }) as unknown as PricedPlan;
const P = (id: string, text: string, phone: string, extra: Record<string, unknown> = {}) => ({ id, text, phone, rating: 4.4, reviews: 50, address: `شارع ${id}، الرياض`, country: "SA", link: `https://maps.example/${id}`, ...extra });

const PHONE_N = "+966 9200 12026"; // one call-centre number shared by two listings
const PHONE_X = "+966 11 400 1234";
const GENERIC = { topic: "مطاعم في الرياض", terms: ["مطاعم الرياض", "best restaurants Riyadh"] };

type Asked = { rows: Array<{ id: string }> };
const fakeReviewer = (yes: string[]): IngestDeps["reviewer"] => ({
  budgetUsd: 1,
  review: async (input: Asked) => new Map(input.rows.map((r) => [r.id, yes.includes(r.id)])),
  state: async () => ({ stop: null }) as never,
});
const SPEC = { subject_ar: "مطاعم", terms: ["لا-يطابق"], text_columns: ["text"], min_own_words: 0, review: true, judge: "model" };

/** Each page through `ingestRows`, the store REOPENED before every page (a restart between pages gives the same answer). */
async function accept(plan: PricedPlan, stageKey: string, pages: unknown[][], o: { reviewer?: IngestDeps["reviewer"]; raw?: boolean } = {}) {
  const store = createMemoryStore();
  const stage = plan.stages.find((s) => s.key === stageKey)!;
  for (const page of pages) {
    const items = await ItemStore.open(store, "msn_dp");
    await ingestRows({ items, plan, addEvent: async () => undefined, ...(o.reviewer ? { reviewer: o.reviewer } : {}) }, stage, page, { now: NOW, targetRows: stage.planned_rows, ...(o.raw ? { raw: true } : {}) });
  }
  const items = await ItemStore.open(store, "msn_dp");
  return { items, accepted: items.acceptedRows(stageKey).map((r) => String(r.id)), log: items.stage(stageKey) };
}

describe("PR-A acceptance: one business on a list of places is accepted once (PLAN-v2 T1-T8d)", () => {
  it("T1: the first listing is REJECTED (place filter), the second listing of the same business is accepted (only accepted rows take part)", async () => {
    const stage = placeStage("places", 5, { filters: [{ kind: "place", values: ["السعودية"], places: ["SA"], fields: ["country"], level: "full" }] });
    const plan = planOf([stage], [{ key: "places", ...GENERIC }]);
    const r = await accept(plan, "places", [[P("x1", "ماما نورة", PHONE_N, { country: "FR" }), P("x2", "مطعم ماما نورة", PHONE_N)]], { raw: true });
    expect(r.accepted).toEqual(["x2"]);
  });
  it("T2: the first listing is review_no, the second is accepted", async () => {
    const plan = planOf([placeStage("places", 5, { relevance: SPEC })], [{ key: "places", ...GENERIC }]);
    const r = await accept(plan, "places", [[P("x1", "ماما نورة", PHONE_N), P("x2", "مطعم ماما نورة", PHONE_N)]], { reviewer: fakeReviewer(["x2"]) });
    expect(r.accepted).toEqual(["x2"]);
    expect(r.items.item("places", "x1")?.reason).toBe("review_no");
  });
  it("T3: rejected on page 1, its twin on page 2 (store reopened) is accepted", async () => {
    const stage = placeStage("places", 5, { filters: [{ kind: "place", values: ["السعودية"], places: ["SA"], fields: ["country"], level: "full" }] });
    const plan = planOf([stage], [{ key: "places", ...GENERIC }]);
    const r = await accept(plan, "places", [[P("x1", "ماما نورة", PHONE_N, { country: "FR" })], [P("x2", "مطعم ماما نورة", PHONE_N)]], { raw: true });
    expect(r.accepted).toEqual(["x2"]);
  });
  it.each([false, true])("T4: both eligible: 1 accepted, the twin is a duplicate and NOT stored (raw=%s)", async (raw) => {
    const plan = planOf([placeStage("places", 5)], [{ key: "places", ...GENERIC }]);
    const r = await accept(plan, "places", [[P("x1", "ماما نورة", PHONE_N), P("x2", "مطعم ماما نورة", PHONE_N), P("y1", "مخبز الندى", PHONE_X)]], { raw });
    expect(r.accepted).toEqual(["x1", "y1"]);
    expect(r.items.item("places", "x2")).toBeUndefined();
    expect(r.log.duplicates).toBe(1);
    expect(r.items.isAlias("places", "x2")).toBe(true);
  });
  it("T4b: a written-only reviews CHILD of a place is never deduped by place (placeIndex null)", async () => {
    const parent = placeStage("places", 1);
    const child = { ...placeStage("reviews", 5), parent_key: "places", text_required: true, endpoint_id: "litescrape.google.maps.reviews", engine: undefined };
    const plan = planOf([parent, child], [{ key: "places", ...GENERIC }, { key: "reviews", ...GENERIC }]);
    expect(isPlaceIdentityStage(child)).toBe(false);
    const store = createMemoryStore();
    const items = await ItemStore.open(store, "msn_dp");
    const deps = { items, plan, addEvent: async () => undefined };
    await ingestRows(deps, parent, [P("p1", "مطعم س", PHONE_X)], { now: NOW, raw: true, targetRows: 1 });
    await ingestRows(deps, child, [P("r1", "ماما نورة", PHONE_N, { parent_id: "p1" }), P("r2", "مطعم ماما نورة", PHONE_N, { parent_id: "p1" })], { now: NOW, raw: true, targetRows: 5 });
    expect(items.acceptedRows("reviews").map((r) => r.id)).toEqual(["r1", "r2"]);
  });
  it("T5: the live pair «ماما نورة» / «مطعم ماما نورة», one call-centre number, two addresses, a generic request → 1", async () => {
    const plan = planOf([placeStage("places", 10)], [{ key: "places", ...GENERIC }]);
    const r = await accept(plan, "places", [[P("a", "ماما نورة", "+966920012026", { address: "حي العليا" }), P("b", "مطعم ماما نورة", "00966 920 012 026", { address: "حي الملقا" })]]);
    expect(r.accepted).toEqual(["a"]);
  });
  it("T6: two numbers with the same last 9 digits in two countries are two places", async () => {
    const plan = planOf([placeStage("places", 10)], [{ key: "places", ...GENERIC }]);
    const r = await accept(plan, "places", [[P("a", "مطعم البحر", "+1 212 555 0123"), P("b", "مطعم البحر", "+44 212 555 0123")]]);
    expect(r.accepted).toEqual(["a", "b"]);
  });
  it("T7: one reception number and the SAME address, two names neither inside the other → 2", async () => {
    const plan = planOf([placeStage("places", 10)], [{ key: "places", ...GENERIC }]);
    const r = await accept(plan, "places", [[P("a", "مخبز الندى", "+966 11 222 3333", { address: "برج ١" }), P("b", "صيدلية الريان", "+966 11 222 3333", { address: "برج ١" })]]);
    expect(r.accepted).toEqual(["a", "b"]);
  });
  it("T8 = C1(c) acceptance: «فروع ماما نورة» (the step's topic), its search phrase a synonym → both branches kept", async () => {
    const plan = planOf([placeStage("places", 10)], [{ key: "places", topic: "فروع ماما نورة", terms: ["Mama Noura Riyadh"] }]);
    const r = await accept(plan, "places", [[P("a", "ماما نورة", PHONE_N), P("b", "مطعم ماما نورة", PHONE_N)]]);
    expect(r.accepted).toEqual(["a", "b"]);
  });
  it("T8b: the name only in the step's OWN second search phrase → 2", async () => {
    const plan = planOf([placeStage("places", 10)], [{ key: "places", topic: "مطاعم", terms: ["Mama Noura Riyadh", "ماما نورة الرياض"] }]);
    const r = await accept(plan, "places", [[P("a", "ماما نورة", PHONE_N), P("b", "مطعم ماما نورة", PHONE_N)]]);
    expect(r.accepted).toEqual(["a", "b"]);
  });
  it("T8c/T8d: same name with two different full numbers → 2; a LOCAL number against the full one → 2 (no identity: kept)", async () => {
    const plan = planOf([placeStage("places", 10)], [{ key: "places", ...GENERIC }]);
    expect((await accept(plan, "places", [[P("a", "ماما نورة", PHONE_N), P("b", "ماما نورة", PHONE_X)]])).accepted).toEqual(["a", "b"]);
    expect((await accept(plan, "places", [[P("a", "ماما نورة", "0920012026"), P("b", "مطعم ماما نورة", PHONE_N)]])).accepted).toEqual(["a", "b"]);
  });
  it("NO EVIDENCE: a plan with no compiled step for the stage merges nothing (doubt = keep)", async () => {
    const plan = planOf([placeStage("places", 10)], null);
    expect(placeGuardOf(plan, "places")).toBeNull();
    expect((await accept(plan, "places", [[P("a", "ماما نورة", PHONE_N), P("b", "مطعم ماما نورة", PHONE_N)]])).accepted).toEqual(["a", "b"]);
  });
});

/** C1: the two roots of «مقاهي وسط البلد، وفروع مقهى الساحة» (one generic, one naming a business). */
const C1A = () => planOf(
  [placeStage("cafes", 2), placeStage("branches", 2)],
  [{ key: "cafes", topic: "مقاهي وسط البلد", terms: ["مقاهي وسط البلد", "cafes downtown"] }, { key: "branches", topic: "فروع مقهى الساحة", terms: ["Cafe Al Saha branches"], source: { kind: "name", value: "مقهى الساحة" } }],
  "مقاهي وسط البلد، وفروع مقهى الساحة",
);
const C1A_PAGES: Record<string, unknown[]> = {
  cafes: [P("c1", "مقهى الساحة", PHONE_N), P("c2", "مقهى الساحة وسط البلد", PHONE_N), P("c3", "كافيه النخلة", PHONE_X)],
  branches: [P("b1", "مقهى الساحة", PHONE_N), P("b2", "مقهى الساحة العليا", PHONE_N)],
};
/** C1(b): the step names the business; both listings ALSO carry a category word, so the smaller name is not inside the topic. */
const C1B = () => planOf([placeStage("places", 2)], [{ key: "places", topic: "فروع مقهى الساحة", terms: ["Cafe Al Saha branches"], source: { kind: "name", value: "مقهى الساحة" } }]);
const C1B_PAGE = [P("a", "مطعم مقهى الساحة", PHONE_N), P("b", "مطعم مقهى الساحة العليا", PHONE_N)];
const C1C = () => planOf([placeStage("places", 2)], [{ key: "places", topic: "فروع ماما نورة", terms: ["Mama Noura Riyadh"] }]);
const C1C_PAGE = [P("a", "ماما نورة", PHONE_N), P("b", "مطعم ماما نورة", PHONE_N)];
/** Gate 2 r1 P0 (HoCR repro): the chain named ONLY in the step's topic (source null, as planner.ts accepts and stores it), both names with a category word. */
const TOPIC_ONLY = () => planOf([placeStage("places", 2)], [{ key: "places", topic: "فروع مقهى الساحة", terms: [], source: null }]);
/** The business named ONLY by the step's source (topic and phrases generic): the source alone keeps the branches. */
const SOURCE_ONLY = () => planOf([placeStage("places", 2)], [{ key: "places", topic: "الفروع في الرياض", terms: ["branches Riyadh"], source: { kind: "name", value: "مقهى الساحة" } }]);

describe("C1 acceptance: the guard is THIS stage's own step", () => {
  it("C1(a): the generic root merges its pair (c1, c3), the named root keeps both branches (b1, b2)", async () => {
    const plan = C1A();
    expect((await accept(plan, "cafes", [C1A_PAGES.cafes])).accepted).toEqual(["c1", "c3"]);
    expect((await accept(plan, "branches", [C1A_PAGES.branches])).accepted).toEqual(["b1", "b2"]);
  });
  it("C1(b): «مطعم مقهى الساحة» / «مطعم مقهى الساحة العليا» under «فروع مقهى الساحة», same full phone → 2", async () => {
    expect((await accept(C1B(), "places", [C1B_PAGE])).accepted).toEqual(["a", "b"]);
  });
  it("P0 topic-only: «فروع مقهى الساحة» in the topic, source null, no phrases → both branches kept (2)", async () => {
    expect((await accept(TOPIC_ONLY(), "places", [C1B_PAGE])).accepted).toEqual(["a", "b"]);
  });
  it("source-only: generic topic and phrases, the step's source names «مقهى الساحة» → 2", async () => {
    expect((await accept(SOURCE_ONLY(), "places", [C1B_PAGE])).accepted).toEqual(["a", "b"]);
  });
  it("P0 empty evidence: a keyed step with null topic, null source and no phrases (or only unreadable values) merges nothing (2)", async () => {
    for (const step of [{ key: "places", topic: null, terms: [], source: null }, { key: "places", topic: "  ", terms: [" ", 7 as never], source: { kind: "url", value: "https://maps.example/x" } }]) {
      const plan = planOf([placeStage("places", 2)], [step]);
      expect(placeGuardOf(plan, "places")).toBeNull();
      expect((await accept(plan, "places", [C1C_PAGE])).accepted).toEqual(["a", "b"]);
    }
  });
  it("the live «10 restaurants» pair still merges: «ماما نورة» / «مطعم ماما نورة» under a generic restaurants step → 1", async () => {
    const plan = planOf([placeStage("places", 10)], [{ key: "places", topic: "مطاعم", terms: ["مطاعم", "مطعم في الرياض"], source: null }]);
    expect((await accept(plan, "places", [C1C_PAGE])).accepted).toEqual(["a"]);
  });
});

// ---------- delivery: the engine reads the pages, the mission is delivered and settled (workbook, done sheet, units, charge) ----------
const USER = "dp-user";
const START = Date.parse("2026-12-13T06:00:00Z");
const HASH = "d".repeat(64);
const ident = async (_code: string, inputs: Record<string, unknown>) => ({ ok: true as const, resultJson: JSON.stringify(Object.values(inputs)[0] ?? []), logs: [] });
type Page = { rows: unknown[]; next: string | null };

/** A memory gateway: each stage (by its query) serves its pages by cursor. */
function memoryGateway(store: ReturnType<typeof createMemoryStore>, missionId: string, pages: Record<string, Page[]>) {
  const calls: Array<{ q: string; cursor: string | null }> = [];
  let seq = 0;
  const gateway = {
    async tregCall(input: { params?: Record<string, unknown> }) {
      const q = String(input.params?.q ?? "");
      const cursor = input.params?.cursor === undefined || input.params?.cursor === null ? null : String(input.params.cursor);
      calls.push({ q, cursor });
      const page = pages[q]?.[cursor === null ? 0 : Number(cursor)] ?? { rows: [], next: null };
      const call_id = `call_${String(++seq).padStart(4, "0")}`;
      await store.putFile(missionId, RAW_PATH(call_id), JSON.stringify(page.rows), "application/json");
      return { ok: true as const, call_id, http_status: 200, rows_in_page: page.rows.length, has_more: page.next !== null, next_cursor: page.next, shape: null, first_rows: [], warnings: [], saved: "" };
    },
  } as unknown as Gateway;
  return { gateway, calls };
}

async function deliver(plan: PricedPlan, pages: Record<string, Page[]>, tag: string) {
  const MISSION = `msn_dp_${tag}`;
  const QUOTE = `quote_dp_${tag}`;
  const JOB = quoteJobId(QUOTE);
  const store = createMemoryStore();
  const money = fakeMoneyClient({ balance: 100_000 });
  await money.client.rpc("create_quote_atomic", {
    p_quote_id: QUOTE, p_user_id: USER, p_quote_hash: HASH, p_total_points: plan.price.reservePoints,
    p_items: [{ endpointId: "agent-mission", missionId: MISSION, unitPricePoints: plan.price.unitPricePoints, targetVolumeMin: 1, targetVolumeMax: plan.price.deliveredRows }],
    p_output_formats: ["xlsx", "csv"], p_expires_at: new Date(START + 3_600_000).toISOString(),
  });
  await money.client.rpc("accept_quote_atomic", { p_quote_id: QUOTE, p_user_id: USER, p_expected_quote_hash: HASH });
  await money.client.rpc("claim_job_chunk", { p_job_id: JOB, p_expected_step: 0, p_lease_seconds: 21_600 });
  store.missions.set(MISSION, newMission({
    id: MISSION, user_id: USER, request_text: "أماكن", plan, status: "executing", worker_id: "first", job_id: JOB, quote_id: QUOTE,
    lease_until: new Date(START + 120_000).toISOString(), reserved_points: plan.price.reservePoints, unit_price_points: plan.price.unitPricePoints,
  }));
  money.bindDeliveryMissions({ get: (id) => store.missions.get(id), park: (id, due) => Object.assign(store.missions.get(id)!, { status: "approved", worker_id: null, lease_until: due }) });
  const { gateway } = memoryGateway(store, MISSION, pages);
  const items = await ItemStore.open(store, MISSION);
  const sources = createSourceGateway({ gateway, scope: stageScopeOf(plan), budget: createJobCallBudget({ ceilingUsd: 5, spentUsd: 0 }) });
  const engine = await runEngine({ items, store, plan, missionId: MISSION, gateway, sandbox: ident, addEvent: async () => undefined, deadlineMs: Date.now() + 60_000, sleep: async () => undefined, sources, maxPagesPerStage: 10 });
  const deps = {
    store, client: money.client, ownerId: "first", catalog: { endpoints: [], byId: new Map() },
    resolveAccess: async () => ({ sensitive: true, blockedCategories: [] }), recorder: { reserve: async () => ({ allowed: true, costId: "c1" }) },
    commit: vi.fn(), call: vi.fn(), sandbox: ident, driver: { run: vi.fn() }, models: { planning: "fixture", execution: "fixture" },
  } as unknown as RunnerDeps;
  await runExecution(deps, { ...store.missions.get(MISSION)! });
  const mission = store.missions.get(MISSION)!;
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load((await store.getFileBytes(MISSION, "result/result.xlsx")) as never);
  /** the workbook's PHYSICAL rows: the first cell (the name) of every data row, per sheet */
  const workbook = wb.worksheets.map((s) => { const names: string[] = []; s.eachRow((row, n) => { if (n > 1) names.push(String(row.getCell(1).value ?? "")); }); return names; });
  const done = buildLiveSnapshot({ missionId: MISSION, plan, snap: (await ItemStore.open(store, MISSION)).snapshotOfMemory(), status: "done", nowMs: 0 });
  const sheet = Object.fromEntries(done.sheets.map((s) => [s.stageKey, s.rows.map((r) => r.id)]));
  const charges = money.ledger.filter((e) => e.job_id === JOB && e.type === "charge");
  return { engine, mission, workbook, sheet, delivered: done.delivered, charges };
}

describe("C1 delivery: workbook + done sheet + units + charge", () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(START); });
  afterEach(() => vi.useRealTimers());
  /** the settled charge of n units: whole points, rounded up (the settlement's own rule; asserted apart from the rows) */
  const charge = (plan: PricedPlan, n: number) => Math.ceil(n * plan.price.unitPricePoints);

  it("C1(a) delivered: generic root 2 places (c1, c3), named root 2 branches (b1, b2): 4 rows, 4 units", async () => {
    const plan = C1A();
    const r = await deliver(plan, { cafes: [{ rows: C1A_PAGES.cafes, next: null }], branches: [{ rows: C1A_PAGES.branches, next: null }] }, "c1a");
    expect(r.mission.status).toBe("completed");
    expect(r.sheet).toEqual({ cafes: ["c1", "c3"], branches: ["b1", "b2"] });
    expect(r.workbook).toEqual([["مقهى الساحة", "كافيه النخلة"], ["مقهى الساحة", "مقهى الساحة العليا"]]);
    expect(r.delivered).toBe(4);
    expect(r.mission.delivered_units).toBe(4);
    expect(r.mission.charged_points).toBe(charge(plan, 4));
    expect(r.charges).toHaveLength(1);
  });
  it("C1(b) delivered: both «مطعم مقهى الساحة» branches: 2 rows, 2 units", async () => {
    const plan = C1B();
    const r = await deliver(plan, { places: [{ rows: C1B_PAGE, next: null }] }, "c1b");
    expect(r.sheet).toEqual({ places: ["a", "b"] });
    expect(r.workbook).toEqual([["مطعم مقهى الساحة", "مطعم مقهى الساحة العليا"]]);
    expect([r.delivered, r.mission.delivered_units, r.mission.charged_points]).toEqual([2, 2, charge(plan, 2)]);
  });
  it("P0 topic-only delivered: «مطعم مقهى الساحة» / «مطعم مقهى الساحة العليا», source null: 2 rows in the workbook and the done sheet, 2 units, one charge for 2", async () => {
    const plan = TOPIC_ONLY();
    const r = await deliver(plan, { places: [{ rows: C1B_PAGE, next: null }] }, "topic");
    expect(r.mission.status).toBe("completed");
    expect(r.sheet).toEqual({ places: ["a", "b"] });
    expect(r.workbook).toEqual([["مطعم مقهى الساحة", "مطعم مقهى الساحة العليا"]]);
    expect([r.delivered, r.mission.delivered_units, r.mission.charged_points]).toEqual([2, 2, charge(plan, 2)]);
    expect(r.charges).toHaveLength(1);
  });
  it("C1(c) delivered: the bare pair under «فروع ماما نورة»: 2 rows, 2 units", async () => {
    const plan = C1C();
    const r = await deliver(plan, { places: [{ rows: C1C_PAGE, next: null }] }, "c1c");
    expect(r.sheet).toEqual({ places: ["a", "b"] });
    expect(r.workbook).toEqual([["ماما نورة", "مطعم ماما نورة"]]);
    expect([r.delivered, r.mission.delivered_units, r.mission.charged_points]).toEqual([2, 2, charge(plan, 2)]);
  });
  it("T9 (top-up) delivered: planned 3, page 1 [A, A', B], page 2 [C] → A, B, C; the twin never reaches the file or the charge", async () => {
    const plan = planOf([placeStage("places", 3)], [{ key: "places", ...GENERIC }]);
    const r = await deliver(plan, { places: [{ rows: [P("a", "ماما نورة", PHONE_N), P("a2", "مطعم ماما نورة", PHONE_N), P("b", "مخبز الندى", PHONE_X)], next: "1" }, { rows: [P("c", "صيدلية الريان", "+966 11 999 0000")], next: "2" }] }, "t9");
    expect(r.engine.stops).toEqual({ places: "target_reached" });
    expect(r.sheet).toEqual({ places: ["a", "b", "c"] });
    expect(r.workbook).toEqual([["ماما نورة", "مخبز الندى", "صيدلية الريان"]]);
    expect([r.delivered, r.mission.delivered_units, r.mission.charged_points]).toEqual([3, 3, charge(plan, 3)]);
  });
  it("T10 (short) delivered: planned 3, page 1 [A, A', B], then the source ends → 2 rows, 2 units, source_exhausted", async () => {
    const plan = planOf([placeStage("places", 3)], [{ key: "places", ...GENERIC }]);
    const r = await deliver(plan, { places: [{ rows: [P("a", "ماما نورة", PHONE_N), P("a2", "مطعم ماما نورة", PHONE_N), P("b", "مخبز الندى", PHONE_X)], next: "1" }, { rows: [], next: null }] }, "t10");
    expect(r.engine.stops).toEqual({ places: "source_exhausted" });
    expect(r.sheet).toEqual({ places: ["a", "b"] });
    expect([r.delivered, r.mission.delivered_units, r.mission.charged_points]).toEqual([2, 2, charge(plan, 2)]);
  });
});

// ---------- C2: alias-only pages are progress (real ItemStore replay + real engine, memory gateway) ----------
describe("C2: a page of fresh listings of a business already accepted never ends the read as «no new items»", () => {
  const MISSION = "msn_dp_c2";
  const plan = () => planOf([placeStage("places", 2)], [{ key: "places", ...GENERIC }]);
  const A = P("a", "ماما نورة", PHONE_N);
  const alias = (id: string) => P(id, `مطعم ماما نورة ${id === "a2" ? "العليا" : "الملقا"}`, PHONE_N);
  const B = P("b", "مخبز الندى", PHONE_X);
  const engineRun = async (store: ReturnType<typeof createMemoryStore>, gateway: Gateway, maxPagesPerStage: number) => {
    const items = await ItemStore.open(store, MISSION);
    const p = plan();
    return runEngine({ items, store, plan: p, missionId: MISSION, gateway, sandbox: ident, addEvent: async () => undefined, deadlineMs: Date.now() + 60_000, sleep: async () => undefined, maxPagesPerStage });
  };
  const PAGES_A: Page[] = [{ rows: [A], next: "1" }, { rows: [alias("a2")], next: "2" }, { rows: [alias("a3")], next: "3" }, { rows: [B], next: "4" }];

  it("C2(a): page 1 one place, pages 2-3 alias-only with FRESH ids and an open cursor, page 4 a distinct place → page 4 is read and accepted", async () => {
    const store = createMemoryStore();
    const { gateway, calls } = memoryGateway(store, MISSION, { places: PAGES_A });
    const r = await engineRun(store, gateway, 10);
    expect(r.stops).toEqual({ places: "target_reached" });
    expect(calls.map((c) => c.cursor)).toEqual([null, "1", "2", "3"]);
    const items = await ItemStore.open(store, MISSION);
    expect(items.acceptedRows("places").map((x) => x.id)).toEqual(["a", "b"]);
    expect(items.item("places", "a2")).toBeUndefined();
    expect(items.counts("places").accepted).toBe(2);
  });
  it("C2(a) with the store REOPENED between pages: pages 1-3 ingested one per reopened store, then a new run continues at page 4 and accepts it", async () => {
    const store = createMemoryStore();
    const p = plan();
    for (let n = 0; n < 3; n++) {
      const items = await ItemStore.open(store, MISSION);
      await ingestRows({ items, plan: p, addEvent: async () => undefined }, p.stages[0], PAGES_A[n].rows, { now: NOW, raw: true, page: { stream: "root", call_id: `c${n}`, cursor_in: n ? String(n) : null, cursor_next: String(n + 1), has_more: true, ended: false, rows_in_page: 1 } });
    }
    const reopened = await ItemStore.open(store, MISSION);
    expect(reopened.streamState("places", "root")).toMatchObject({ cursor: "3", ended: false, barren: 0 });
    expect(reopened.isAlias("places", "a2") && reopened.isAlias("places", "a3")).toBe(true);
    const { gateway, calls } = memoryGateway(store, MISSION, { places: PAGES_A });
    const r = await engineRun(store, gateway, 10);
    expect(r.stops).toEqual({ places: "target_reached" });
    expect(calls.map((c) => c.cursor)).toEqual(["3"]);
    expect((await ItemStore.open(store, MISSION)).acceptedRows("places").map((x) => x.id)).toEqual(["a", "b"]);
  });
  it("C2(b) counter-case: pages 2-3 REPEAT ids already seen → no_new_items after two barren pages, as today (page 4 never read)", async () => {
    const store = createMemoryStore();
    const { gateway, calls } = memoryGateway(store, MISSION, { places: [{ rows: [A, alias("a2")], next: "1" }, { rows: [alias("a2")], next: "2" }, { rows: [A], next: "3" }, { rows: [B], next: "4" }] });
    const r = await engineRun(store, gateway, 10);
    expect(r.stops).toEqual({ places: "no_new_items" });
    expect(calls.map((c) => c.cursor)).toEqual([null, "1", "2"]);
    expect((await ItemStore.open(store, MISSION)).acceptedRows("places").map((x) => x.id)).toEqual(["a"]);
  });
  it("C2(c) counter-case: the cursor closes after page 2 (alias-only) → source_exhausted, as today", async () => {
    const store = createMemoryStore();
    const { gateway, calls } = memoryGateway(store, MISSION, { places: [{ rows: [A], next: "1" }, { rows: [alias("a2")], next: null }, { rows: [B], next: null }] });
    const r = await engineRun(store, gateway, 10);
    expect(r.stops).toEqual({ places: "source_exhausted" });
    expect(calls.map((c) => c.cursor)).toEqual([null, "1"]);
  });
});

// ---------- T11 / T12: the selector (only a list of places changes) ----------
const goldenOf = async (plan: PricedPlan, key: string, rows: unknown[], raw: boolean, parentRows?: unknown[]) => {
  const items = await ItemStore.open(createMemoryStore(), "msn_golden");
  const deps = { items, plan, addEvent: async () => undefined };
  if (parentRows) await ingestRows(deps, plan.stages[0], parentRows, { now: NOW, raw, targetRows: 10 });
  const stage = plan.stages.find((s) => s.key === key)!;
  await ingestRows(deps, stage, rows, { now: NOW, raw, targetRows: 10 });
  const log = items.stage(key);
  return JSON.stringify({ counts: items.counts(key), accepted: items.acceptedRows(key), excluded: items.excludedItems(key).map((i) => [i.id, i.reason]), dup: log.duplicates });
};
describe("T11/T12: every stage that is not a list of places is untouched", () => {
  const steps = (k: string) => [{ key: k, topic: "مؤتمر", terms: ["مؤتمر"] }];
  const EVENT = { ...placeStage("events", 10), endpoint_id: "serpapi.x.google-events", engine: undefined, sample_rows: [{ text: "مؤتمر التقنية", phone: "+966 11 234 5678" }], columns: [{ key: "text", title_ar: "النص" }, { key: "phone", title_ar: "الهاتف" }] };
  const POSTS = { ...placeStage("posts", 10), endpoint_id: "tikhub.x.tiktok-app-v3-fetch-location-search", engine: undefined, sample_rows: [{ text: "منشور قصير", phone: "" }], columns: [{ key: "text", title_ar: "النص" }, { key: "phone", title_ar: "الهاتف" }] };
  const COMPANY = { ...placeStage("companies", 10), endpoint_id: "fixture.companies.search", engine: undefined };
  const pair = [{ id: "e1", text: "مؤتمر التقنية", phone: "+966 11 234 5678" }, { id: "e2", text: "مؤتمر التقنية ٢٠٢٧", phone: "+966 11 234 5678" }];
  const cases: Array<[string, any, unknown[], unknown[] | undefined, any]> = [
    ["events (non-maps, text+phone)", EVENT, pair, undefined, null],
    ["posts", POSTS, pair, undefined, null],
    ["companies (shared phone)", COMPANY, pair, undefined, null],
    ["reviews child of a place", { ...placeStage("reviews", 10), parent_key: "places", endpoint_id: "litescrape.google.maps.reviews", engine: undefined }, pair.map((r) => ({ ...r, parent_id: "p1" })), [P("p1", "مطعم س", PHONE_X)], placeStage("places", 1)],
  ];
  // sha256 of the result, recorded on the merge-base a0b724c8 (ingest.ts and itemStore.ts of the base) with this same helper (DP_RECORD_GOLDEN=<file>), then pinned
  const GOLDEN: Record<string, string> = {
    "events (non-maps, text+phone)|false": "5525d28a2196163be4621c7f8f89d058c2bf747700384fdc2a6abef1bce8af41",
    "events (non-maps, text+phone)|true": "9b35509163a76572a36a03393d7e42fa46399a888874370c6fc9e8bc62271aba",
    "posts|false": "5525d28a2196163be4621c7f8f89d058c2bf747700384fdc2a6abef1bce8af41",
    "posts|true": "9b35509163a76572a36a03393d7e42fa46399a888874370c6fc9e8bc62271aba",
    "companies (shared phone)|false": "fe23befd82a7913993db725f32b8a3fcedf16e1d7230807e138e9ae0aac394ee",
    "companies (shared phone)|true": "aa88724a2ec93d10526b246819509b6f83eed4cc8a4030d8c057b154423c4771",
    "reviews child of a place|false": "b1010ef672e3637916813bb4ee678354c1af5f03de086c6ebd5afec3764b8355",
    "reviews child of a place|true": "b1010ef672e3637916813bb4ee678354c1af5f03de086c6ebd5afec3764b8355",
  };
  it.each(cases)("T11 %s: isPlaceIdentityStage false and the ingest result is the base result, byte for byte", async (name, stage, rows, parentRows, parent) => {
    expect(isPlaceIdentityStage(stage)).toBe(false);
    const plan = planOf(parent ? [parent, stage] : [stage], steps(stage.key).concat(parent ? steps("places") : []));
    for (const raw of [false, true]) {
      const g = await goldenOf(plan, stage.key, rows, raw, parentRows);
      if (process.env.DP_RECORD_GOLDEN) appendFileSync(process.env.DP_RECORD_GOLDEN, JSON.stringify([`${name}|${raw}`, g]) + "\n");
      else expect(createHash("sha256").update(g).digest("hex")).toBe(GOLDEN[`${name}|${raw}`]);
    }
  });
  it("T12: the live maps shape is a list of places; sample names averaging over 40 characters are not (the classifier's own rule)", () => {
    expect(isPlaceIdentityStage(placeStage("places", 10))).toBe(true);
    expect(isPlaceIdentityStage(placeStage("places", 10, { sample_rows: [{ ...SAMPLE[0], text: "وصف طويل جدا لمكان ما يتجاوز أربعين حرفا بكثير في المتوسط هنا" }] }))).toBe(false);
    expect(isPlaceIdentityStage(placeStage("places", 10, { sample_rows: [{ ...SAMPLE[0], phone: "" }] }))).toBe(false);
  });
});

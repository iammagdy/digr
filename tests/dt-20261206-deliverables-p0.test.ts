import ExcelJS from "exceljs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("../agent/src/workbook", async (orig) => (await import("./helpers/keepSummary")).keepSummaryModule(await orig<typeof import("../agent/src/workbook")>()));
import { createFakeDriver, type FakeStep } from "../agent/src/fakeDriver";
import { createMemoryStore, newMission } from "../agent/src/memoryStore";
import { ItemStore } from "../agent/src/items/itemStore";
import { advanceMissionDelivery } from "../agent/src/missionSettlement";
import { runExecution, type RunnerDeps } from "../agent/src/runMission";
import { buildMissionFilesWithSummary as buildMissionFiles } from "./helpers/withSummary";
import { MARKS_KEY, markVerdict, marksExclusion, savedMarkExclusion } from "../src/lib/agentMission/rawMarks";
import { filterVerdict, langCodeOf } from "../src/lib/agentMission/filters";
import { markFenceOf } from "../agent/src/items/fence";
import type { PricedPlan, PricedStage } from "../src/lib/agentMission/plan";
import { loadTregCatalog } from "../src/lib/treg/catalog";
import { NOT_ADMIN, fakeRecorder } from "./helpers/agentHarness";
import { fakeMoneyClient, quoteJobId } from "./helpers/agentMoney";


/**
 * DT-20261206-deliverables, D-0497 (HoCR Gate 1 r2 FINAL, P0 1 and P0 2; Tier A, Lead Architect). Synthetic fixtures, fake money, no network. 1,000 held, 300 a unit.
 *  P0 1: an explicit other language («fr») is never «unknown»: an English-only request delivers and bills only English (old rows backfilled from their own saved language; a lossy old mark is never billed).
 *  P0 2: a replay keeps a compliant spare the older worker already swapped in for a row the fence now excludes (and still refuses an invalid spare).
 */
const USER = "fixture-user";
const MISSION = "msn_fixture";
const JOB = quoteJobId("fixture-quote");
const START = Date.parse("2026-11-21T08:00:00Z");
const HASH = "a".repeat(64);
const HOLD = 1_000;
const UNIT = 300;
beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(START); });
afterEach(() => vi.useRealTimers());

const COLUMNS = [{ key: "name", title_ar: "الاسم" }, { key: "is_reply", title_ar: "رد" }, { key: "is_repost", title_ar: "إعادة" }, { key: "lang", title_ar: "رمز اللغة" }, { key: "created", title_ar: "التاريخ" }];
const stageOf = (filters: unknown[], rows = 5): PricedStage => ({ key: "items", title_ar: "النتائج", planned_rows: rows, expected_rows: rows, parent_key: null, columns: COLUMNS, deliver: true, endpoint_id: "fixture.items", sample_rows: [], measured_by: [], measured_from_calls: [], measured_cost_per_row_usd: 0, filters } as unknown as PricedStage);
const priced = (filters: unknown[], rows = 5): PricedPlan => ({ summary_ar: "نتائج تجريبية", stages: [stageOf(filters, rows)], price: { deliveredRows: rows, unitPricePoints: UNIT, reservePoints: HOLD, maxChargePoints: HOLD, totalCostUsd: 0, costPerFinalRowUsd: 0, overCap: false } as PricedPlan["price"] });
const NOTES = { date: new Date(START).toISOString(), llm: 0, executionTregUsd: 0, costUsd: 0, summary: null, outputError: null };

async function world(plan: PricedPlan) {
  const money = fakeMoneyClient({ balance: 2_000 });
  const store = createMemoryStore();
  await money.client.rpc("create_quote_atomic", {
    p_quote_id: "fixture-quote", p_user_id: USER, p_quote_hash: HASH, p_total_points: HOLD,
    p_items: [{ endpointId: "agent-mission", missionId: MISSION, unitPricePoints: UNIT, targetVolumeMin: 1, targetVolumeMax: 5 }],
    p_output_formats: ["xlsx", "csv"], p_expires_at: new Date(START + 3_600_000).toISOString(),
  });
  expect((await money.client.rpc("accept_quote_atomic", { p_quote_id: "fixture-quote", p_user_id: USER, p_expected_quote_hash: HASH })).data?.success).toBe(true);
  await money.client.rpc("claim_job_chunk", { p_job_id: JOB, p_expected_step: 0, p_lease_seconds: 21600 });
  store.missions.set(MISSION, newMission({ id: MISSION, user_id: USER, plan, status: "executing", worker_id: "first", job_id: JOB, quote_id: "fixture-quote", lease_until: new Date(START + 120_000).toISOString(), reserved_points: HOLD, unit_price_points: UNIT }));
  money.bindDeliveryMissions({ get: (id) => store.missions.get(id), park: (id, due) => Object.assign(store.missions.get(id)!, { status: "approved", worker_id: null, lease_until: due }) });
  const provider = vi.fn(async () => { throw new Error("no provider call is expected"); });
  const rec = fakeRecorder();
  const catalog = loadTregCatalog();
  const deps = (script: FakeStep[], ownerId = "first") => ({ store, client: money.client, ownerId, catalog, recorder: rec.recorder, commit: rec.commit, call: provider, driver: createFakeDriver(script), models: { planning: "fixture", execution: "fixture" }, resolveAccess: async () => NOT_ADMIN }) as unknown as RunnerDeps;
  const takeDue = async (worker: string, offset: number) => {
    expect(Date.parse(record().lease_until!)).toBe(START + offset * 1000);
    vi.setSystemTime(START + offset * 1000 + 1);
    const mission = await store.claimMission(worker, 120);
    if (!mission) throw new Error("due mission was not claimed");
    return mission;
  };
  const record = () => ({ ...store.missions.get(MISSION)! });
  return { money, store, record, deps, provider, takeDue };
}
const sheetRows = async (bytes: Buffer): Promise<number> => { const wb = new ExcelJS.Workbook(); await wb.xlsx.load(bytes as never); return wb.worksheets.slice(1).reduce((n, s) => n + s.rowCount - 1, 0); };


const EN_MARKS_OLD = { reply: false, repost: false, lang: "other", inPeriod: true, named: null };   // what an OLDER worker wrote for «en» and «fr» alike (no langCode)
const latin = (id: string, lang: string | undefined, name = `Latin item ${id}`) => ({ name, is_reply: false, is_repost: false, ...(lang !== undefined ? { lang } : {}), created: "2026-11-15T10:00:00Z" });
const EN = [{ kind: "language", field: "lang", lang: "en" }];
async function oldWorkerSaved(w: Awaited<ReturnType<typeof world>>, rows: Array<{ id: string; row: Record<string, unknown>; marks: Record<string, unknown> }>) {
  const old = await ItemStore.open(w.store, MISSION);
  await old.commit(rows.map((r) => ({ t: "item" as const, stage: "items", id: r.id, state: "accepted" as const, by: "rule" as const, row: { id: r.id, ...r.row, [MARKS_KEY]: r.marks } })));
}
const save = (...rows: Array<Record<string, unknown>>): FakeStep[] => [
  ...(rows.length ? [{ tool: "save_rows", args: { stage_key: "items", rows } } as FakeStep] : []),
  { tool: "finish", args: { outcome: "delivered", summary_ar: "سُلّم ما وُجد." } },
];
const settled = async (w: Awaited<ReturnType<typeof world>>) => {
  const m = w.record();
  const bytes = await w.store.getFileBytes(MISSION, "result/result.xlsx");
  return { units: m.delivered_units, charged: m.charged_points, released: HOLD - Number(m.charged_points ?? 0), rows: bytes ? await sheetRows(bytes) : 0, balance: w.money.balance() };
};

describe("P0 1: the language a source states decides (langCodeOf)", () => {
  it.each([["fr", "other"], ["fr-FR", "other"], ["spa", "other"], ["pt_BR", "other"], ["en", "en"], ["en-GB", "en"], ["eng", "en"], ["ar", "ar"], ["ara", "ar"], ["und", null], ["zxx", null], ["qme", null], ["", null], ["Français", null]] as const)("%j -> %j", (v, want) => {
    expect(langCodeOf(v)).toBe(want);
  });
  it("the fresh filter: an English-only condition rejects an explicit «fr» even in Latin letters; keeps «en»; a row with no usable code is judged by its script", () => {
    const f = [{ kind: "language" as const, field: "lang", lang: "en" as const }];
    expect(filterVerdict(f, { text: "Bonjour tout le monde", lang: "fr" }, { textKey: "text", now: START })).toBe("filter_language");
    expect(filterVerdict(f, { text: "Hello everyone here", lang: "en" }, { textKey: "text", now: START })).toBeNull();
    expect(filterVerdict(f, { text: "Hello everyone here", lang: "und" }, { textKey: "text", now: START })).toBeNull();
    expect(filterVerdict([{ kind: "language" as const, field: "lang", lang: "ar" as const }], { text: "نص عربي", lang: "fr" }, { textKey: "text", now: START })).toBe("filter_language");
  });
  it("a current worker's marks keep the stated code; an older worker's lossy «other» is never English evidence", () => {
    expect(markVerdict(EN as never, { lang: "fr", text: "Bonjour" }, { textKey: "text", now: START })).toMatchObject({ lang: "other", langCode: "other" });
    expect(markVerdict(EN as never, { text: "Hello there" }, { textKey: "text", now: START })).toMatchObject({ lang: "other", langCode: null });
    expect(marksExclusion(EN as never, { lang: "other", langCode: "other" })).toBe("filter_language");
    expect(marksExclusion(EN as never, { lang: "other", langCode: "en" })).toBeNull();
    expect(marksExclusion(EN as never, { lang: "other", langCode: null })).toBeNull();
    expect(marksExclusion(EN as never, { lang: "other" })).toBe("filter_language");
    expect(marksExclusion(EN as never, { lang: null })).toBeNull();
    // backfill from the saved row's own language field
    expect(savedMarkExclusion(EN as never, { lang: "en", [MARKS_KEY]: EN_MARKS_OLD })).toBeNull();
    expect(savedMarkExclusion(EN as never, { lang: "fr", [MARKS_KEY]: EN_MARKS_OLD })).toBe("filter_language");
    // Arabic-only: unchanged rule for an old «other», an old «ar»
    expect(savedMarkExclusion([{ kind: "language", field: "lang", lang: "ar" }] as never, { [MARKS_KEY]: EN_MARKS_OLD })).toBe("filter_language");
    expect(savedMarkExclusion([{ kind: "language", field: "lang", lang: "ar" }] as never, { [MARKS_KEY]: { ...EN_MARKS_OLD, lang: "ar" } })).toBeNull();
  });
});

describe("P0 1: an English-only request never delivers or bills French (real execution, fake settlement)", () => {
  it("MUST-PASS (HoCR replay): old en + old fr (explicit «fr») + new fr -> ONE row, 300 charged, 700 released", async () => {
    const w = await world(priced(EN));
    await oldWorkerSaved(w, [{ id: "old-en", row: latin("old-en", "en"), marks: EN_MARKS_OLD }, { id: "old-fr", row: latin("old-fr", "fr"), marks: EN_MARKS_OLD }]);
    await runExecution(w.deps(save({ id: "new-fr", ...latin("new-fr", "fr") })), w.record());
    expect(await settled(w)).toEqual({ units: 1, charged: 300, released: 700, rows: 1, balance: 1_700 });
  });
  it("new en is delivered and billed (old fr still not): 2 rows, 600", async () => {
    const w = await world(priced(EN));
    await oldWorkerSaved(w, [{ id: "old-en", row: latin("old-en", "en"), marks: EN_MARKS_OLD }, { id: "old-fr", row: latin("old-fr", "fr"), marks: EN_MARKS_OLD }]);
    await runExecution(w.deps(save({ id: "new-en", ...latin("new-en", "en") })), w.record());
    expect(await settled(w)).toMatchObject({ units: 2, charged: 600, rows: 2 });
  });
  it("truly unknown (no usable code, no letters: lang null) is kept, old and new", async () => {
    const w = await world(priced(EN));
    await oldWorkerSaved(w, [{ id: "old-unk", row: latin("old-unk", "und", "123"), marks: { ...EN_MARKS_OLD, lang: null } }]);
    await runExecution(w.deps(save({ id: "new-unk", ...latin("new-unk", "und", "456") })), w.record());
    expect(await settled(w)).toMatchObject({ units: 2, charged: 600, rows: 2 });
  });
  it("a lossy old «other» with no saved language field is NOT billed under English-only (cannot tell French from English)", async () => {
    const w = await world(priced(EN));
    await oldWorkerSaved(w, [{ id: "old-lossy", row: latin("old-lossy", undefined), marks: EN_MARKS_OLD }, { id: "old-en", row: latin("old-en", "en"), marks: EN_MARKS_OLD }]);
    await runExecution(w.deps(save()), w.record());
    expect(await settled(w)).toMatchObject({ units: 1, charged: 300, rows: 1 });
  });
  it("COUNTER no language filter: old en, old fr and new fr are all kept (3 rows, 900, 100 released)", async () => {
    const w = await world(priced([]));
    await oldWorkerSaved(w, [{ id: "old-en", row: latin("old-en", "en"), marks: EN_MARKS_OLD }, { id: "old-fr", row: latin("old-fr", "fr"), marks: EN_MARKS_OLD }]);
    await runExecution(w.deps(save({ id: "new-fr", ...latin("new-fr", "fr") })), w.record());
    expect(await settled(w)).toEqual({ units: 3, charged: 900, released: 100, rows: 3, balance: 1_100 });
  });
});

describe("P0 2: a replay keeps a spare the older worker already swapped in (real execution, fake settlement)", () => {
  const REPLY = [{ kind: "exclude_replies", field: "is_reply" }];
  const ARAB = { name: "عنصر عربي سليم", is_reply: false, is_repost: false, lang: "ar", created: "2026-11-15T10:00:00Z" };
  const GOODM = { reply: false, repost: false, lang: "ar", langCode: "ar", inPeriod: true, named: null };
  const BADM = { ...GOODM, reply: true };
  /** the older worker's log: `out` accepted, `spare` kept out at the target, then the swap it committed (plus optional extra ops) */
  async function oldSwap(w: Awaited<ReturnType<typeof world>>, out: { row: Record<string, unknown>; marks: Record<string, unknown> }, spare: { row: Record<string, unknown>; marks: Record<string, unknown>; reason?: string }, extra: unknown[] = []) {
    const old = await ItemStore.open(w.store, MISSION);
    await old.commit([
      { t: "item", stage: "items", id: "out", state: "accepted", by: "rule", row: { id: "out", ...out.row, [MARKS_KEY]: out.marks } },
      { t: "item", stage: "items", id: "spare", state: "excluded", reason: (spare.reason ?? "target_reached") as never, row: { id: "spare", ...spare.row, [MARKS_KEY]: spare.marks } },
      { t: "swap", stage: "items", out: "out", in: "spare" },
      ...(extra as never[]),
    ]);
  }
  it("MUST-PASS direction 1 (HoCR replay): the outgoing row is now fenced (a reply), the spare is compliant -> the spare is delivered: 1 unit, 300", async () => {
    const w = await world(priced(REPLY));
    await oldSwap(w, { row: { ...ARAB, is_reply: true }, marks: BADM }, { row: ARAB, marks: GOODM });
    await runExecution(w.deps(save()), w.record());
    expect(await settled(w)).toMatchObject({ units: 1, charged: 300, released: 700, rows: 1 });
  });
  it("direction 2: the outgoing row is compliant, the incoming spare is fenced -> the swap is not made, the outgoing row stays: 1 unit, 300", async () => {
    const w = await world(priced(REPLY));
    await oldSwap(w, { row: ARAB, marks: GOODM }, { row: { ...ARAB, is_reply: true }, marks: BADM });
    await runExecution(w.deps(save()), w.record());
    expect(await settled(w)).toMatchObject({ units: 1, charged: 300, rows: 1 });
    const log = await ItemStore.open(w.store, MISSION, { fence: markFenceOf(priced(REPLY)) });
    expect(log.item("items", "out")?.state).toBe("accepted");
    expect(log.item("items", "spare")?.state).toBe("excluded");
  });
  it("clean replay (no condition asked): the swap applies as written -> 1 unit, 300", async () => {
    const w = await world(priced([]));
    await oldSwap(w, { row: { ...ARAB, is_reply: true }, marks: BADM }, { row: ARAB, marks: GOODM });
    await runExecution(w.deps(save()), w.record());
    expect(await settled(w)).toMatchObject({ units: 1, charged: 300, rows: 1 });
  });
  it("an invalid incoming spare is still refused for a fenced outgoing row (not kept out at the target) -> 0 units, 0", async () => {
    const w = await world(priced(REPLY));
    await oldSwap(w, { row: { ...ARAB, is_reply: true }, marks: BADM }, { row: ARAB, marks: GOODM, reason: "not_relevant" });
    await runExecution(w.deps([{ tool: "finish", args: { outcome: "cannot_serve", summary_ar: "لم نجد ما يطابق شروطك، فلم يُسلَّم شيء ولم يُخصم رصيد." } }]), w.record());
    expect(await settled(w)).toMatchObject({ units: 0, charged: 0, released: 1_000 });
  });
  it("a fenced outgoing row lends its place ONCE: a second swap naming it brings no second spare in", async () => {
    const w = await world(priced(REPLY));
    await oldSwap(w, { row: { ...ARAB, is_reply: true }, marks: BADM }, { row: ARAB, marks: GOODM }, [
      { t: "item", stage: "items", id: "spare2", state: "excluded", reason: "target_reached", row: { id: "spare2", ...ARAB, name: "عنصر ثان", [MARKS_KEY]: GOODM } },
      { t: "swap", stage: "items", out: "out", in: "spare2" },
    ]);
    const log = await ItemStore.open(w.store, MISSION, { fence: markFenceOf(priced(REPLY)) });
    expect(log.item("items", "spare")?.state).toBe("accepted");
    expect(log.item("items", "spare2")?.state).toBe("excluded");
    expect(log.item("items", "out")?.state).toBe("excluded");
  });
});

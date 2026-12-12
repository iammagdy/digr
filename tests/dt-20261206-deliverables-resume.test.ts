import ExcelJS from "exceljs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("../agent/src/workbook", async (orig) => (await import("./helpers/keepSummary")).keepSummaryModule(await orig<typeof import("../agent/src/workbook")>()));
import { createFakeDriver, type FakeStep } from "../agent/src/fakeDriver";
import { createMemoryStore, newMission } from "../agent/src/memoryStore";
import { ItemStore } from "../agent/src/items/itemStore";
import { advanceMissionDelivery } from "../agent/src/missionSettlement";
import { runExecution, type RunnerDeps } from "../agent/src/runMission";
import { buildMissionFiles } from "../agent/src/workbook";
import { MARKS_KEY } from "../src/lib/agentMission/rawMarks";
import type { PricedPlan, PricedStage } from "../src/lib/agentMission/plan";
import { loadTregCatalog } from "../src/lib/treg/catalog";
import { NOT_ADMIN, fakeRecorder } from "./helpers/agentHarness";
import { fakeMoneyClient, quoteJobId } from "./helpers/agentMoney";

/**
 * DT-20261206-deliverables AMENDMENT 1 (HoCR Gate 1 r1, P0 A): ROWS AN OLDER WORKER SAVED ARE FENCED ON RESUME (synthetic fixtures only; fake money; no network).
 * The replay: an older worker saved a row its marks say the customer's condition excludes (reply, repost, language, period); a new worker reopens the mission, saves a row that passes and sees the excluded row's id again; the delivery is built, settled and read back.
 * 1,000 points held, 300 a unit: the file holds ONE row, charge 300, refund 700 (the unfenced code gave two rows, 600 and 400).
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

const GOOD_MARKS = { reply: false, repost: false, lang: "ar", inPeriod: true, named: null };
const GOOD = { name: "عنصر عربي سليم", is_reply: false, is_repost: false, lang: "ar", created: "2026-11-15T10:00:00Z" };
const CASES: Array<{ kind: string; filters: unknown[]; badMarks: Record<string, unknown>; badRow: Record<string, unknown> }> = [
  { kind: "filter_reply", filters: [{ kind: "exclude_replies", field: "is_reply" }], badMarks: { ...GOOD_MARKS, reply: true }, badRow: { ...GOOD, is_reply: true } },
  { kind: "filter_repost", filters: [{ kind: "exclude_reposts", field: "is_repost" }], badMarks: { ...GOOD_MARKS, repost: true }, badRow: { ...GOOD, is_repost: true } },
  { kind: "filter_language", filters: [{ kind: "language", field: "lang", lang: "ar" }], badMarks: { ...GOOD_MARKS, lang: "other" }, badRow: { ...GOOD, lang: "en" } },
  { kind: "filter_period", filters: [{ kind: "period", field: "created", from: "2026-11-01", to: "2026-11-30" }], badMarks: { ...GOOD_MARKS, inPeriod: false }, badRow: { ...GOOD, created: "2026-09-01T10:00:00Z" } },
];

/** What an OLDER worker left in the log: the excluded row accepted (it only marked it), saved under the id the new worker meets again. */
async function oldWorkerSaved(w: Awaited<ReturnType<typeof world>>, rows: Array<{ id: string; row: Record<string, unknown>; marks: Record<string, unknown> }>) {
  const old = await ItemStore.open(w.store, MISSION);
  await old.commit(rows.map((r) => ({ t: "item" as const, stage: "items", id: r.id, state: "accepted" as const, by: "rule" as const, row: { id: r.id, ...r.row, [MARKS_KEY]: r.marks } })));
}
const newWorkerScript = (...rows: Array<Record<string, unknown>>): FakeStep[] => [
  { tool: "save_rows", args: { stage_key: "items", rows } },
  { tool: "finish", args: { outcome: "delivered", summary_ar: "سُلّم ما وُجد." } },
];

describe("A3. a resumed mission never delivers or charges a row the customer's condition excludes (HoCR P0 A replay)", () => {
  it.each(CASES)("MUST-PASS $kind: old worker saved it, new worker saves a passing row and meets its id again -> one row, charge 300, refund 700", async ({ kind, filters, badMarks, badRow }) => {
    const w = await world(priced(filters));
    await oldWorkerSaved(w, [{ id: "bad", row: badRow, marks: badMarks }]);
    await runExecution(w.deps(newWorkerScript({ id: "ok", ...GOOD }, { id: "bad", ...badRow })), w.record());
    const m = w.record();
    expect(m).toMatchObject({ status: "completed", delivered_units: 1, charged_points: UNIT });
    expect(w.money.balance()).toBe(2_000 - UNIT);
    expect(w.money.ledger.filter((e) => e.job_id === JOB).map((e) => e.id)).toEqual([`res_${JOB}`, `rel_${JOB}`, `chg_${JOB}`]);
    const stored = await w.store.getFileBytes(MISSION, "result/result.xlsx");
    expect(await sheetRows(stored!)).toBe(1);
    // the log itself still holds what was written; only a reader with the plan's fence reads it as excluded
    const log = await ItemStore.open(w.store, MISSION, { fence: (key, row) => (key === "items" && (row[MARKS_KEY] as Record<string, unknown>)?.reply === true ? "filter_reply" : null) });
    expect(log.item("items", "bad")).toBeDefined();
    expect(kind).toMatch(/^filter_/);
  });

  it.each(CASES)("MUST-PASS $kind: an old log whose every saved row is excluded delivers nothing and charges nothing (the whole hold is released)", async ({ filters, badMarks, badRow }) => {
    const w = await world(priced(filters));
    await oldWorkerSaved(w, [{ id: "bad", row: badRow, marks: badMarks }]);
    await runExecution(w.deps([{ tool: "finish", args: { outcome: "cannot_serve", summary_ar: "لم نجد ما يطابق شروطك، فلم يُسلَّم شيء ولم يُخصم رصيد." } }]), w.record());
    expect(w.record()).toMatchObject({ delivered_units: 0, charged_points: 0 });
    expect(w.money.balance()).toBe(2_000);
  });

  it.each(CASES)("COUNTER 1 $kind: a resumed mission whose customer asked for no such condition keeps every saved row (charge 600, refund 400)", async ({ badMarks, badRow }) => {
    const w = await world(priced([]));
    await oldWorkerSaved(w, [{ id: "bad", row: badRow, marks: badMarks }, { id: "ok", row: GOOD, marks: GOOD_MARKS }]);
    await runExecution(w.deps([{ tool: "finish", args: { outcome: "delivered", summary_ar: "سُلّم ما وُجد." } }]), w.record());
    expect(w.record()).toMatchObject({ status: "completed", delivered_units: 2, charged_points: 2 * UNIT });
    expect(await sheetRows((await w.store.getFileBytes(MISSION, "result/result.xlsx"))!)).toBe(2);
  });

  it.each(CASES)("COUNTER 1b $kind: a saved row whose marks are compliant is kept when the condition IS asked (already-compliant rows stay)", async ({ filters, badMarks, badRow }) => {
    const w = await world(priced(filters));
    await oldWorkerSaved(w, [{ id: "bad", row: badRow, marks: badMarks }, { id: "kept", row: GOOD, marks: GOOD_MARKS }]);
    await runExecution(w.deps([{ tool: "finish", args: { outcome: "delivered", summary_ar: "سُلّم ما وُجد." } }]), w.record());
    expect(w.record()).toMatchObject({ delivered_units: 1, charged_points: UNIT });
  });

  it("COUNTER 2: a SEALED delivery is not re-cut (a file staged and sealed before the fence keeps its rows and its charge on a new worker)", async () => {
    const plan = priced([{ kind: "exclude_replies", field: "is_reply" }]);
    const w = await world(plan);
    await oldWorkerSaved(w, [{ id: "bad", row: CASES[0].badRow, marks: CASES[0].badMarks }, { id: "ok", row: GOOD, marks: GOOD_MARKS }]);
    // the sealed candidate the OLD code staged: both rows
    const sealed = await buildMissionFiles(plan, { items: [{ id: "bad", ...CASES[0].badRow }, { id: "ok", ...GOOD }] });
    const prepared = vi.fn(async () => ({ workbook: sealed, notes: NOTES }));
    const real = w.store.getFileBytes.bind(w.store);
    let fail = true;
    w.store.getFileBytes = async (id, path) => (fail && path.startsWith("settlement/candidate-") ? null : real(id, path));
    expect(await advanceMissionDelivery(w.deps([], "first"), w.record(), prepared)).toBe("parked");
    fail = false;
    const second = await w.takeDue("second", 15);
    await runExecution(w.deps([], "second"), second);
    expect(prepared).toHaveBeenCalledTimes(1);
    expect(w.record()).toMatchObject({ status: "completed", delivered_units: 2, charged_points: 2 * UNIT });
    expect(await w.store.getFileBytes(MISSION, "result/result.xlsx")).toEqual(sealed.xlsx);
  });

  it.each(CASES)("MUST-PASS $kind: the resumed run's saved count and its volume limit do not count the excluded row (the new worker may still save up to the volume)", async ({ filters, badMarks, badRow }) => {
    const w = await world(priced(filters, 3));
    await oldWorkerSaved(w, [{ id: "g1", row: { ...GOOD, name: "عنصر قديم أول" }, marks: GOOD_MARKS }, { id: "g2", row: { ...GOOD, name: "عنصر قديم ثان" }, marks: GOOD_MARKS }, { id: "bad", row: { ...badRow, name: "عنصر مستبعد" }, marks: badMarks }]);
    const driver = createFakeDriver(newWorkerScript({ id: "g3", ...GOOD, name: "عنصر جديد" }));
    await runExecution({ ...w.deps([]), driver } as RunnerDeps, w.record());
    expect(driver.results[0].result).toMatchObject({ ok: true, saved_now: 1 });
    expect(w.record()).toMatchObject({ status: "completed", delivered_units: 3, charged_points: 3 * UNIT });
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load((await w.store.getFileBytes(MISSION, "result/result.xlsx"))! as never);
    const names = wb.worksheets.slice(1).flatMap((sh) => sh.getColumn(1).values as unknown[]).map(String);
    expect(names).toEqual(expect.arrayContaining(["عنصر قديم أول", "عنصر قديم ثان", "عنصر جديد"]));
    expect(names).not.toContain("عنصر مستبعد");
  });
});

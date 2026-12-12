import ExcelJS from "exceljs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("../agent/src/workbook", async (orig) => (await import("./helpers/keepSummary")).keepSummaryModule(await orig<typeof import("../agent/src/workbook")>()));
import { createFakeDriver, type FakeStep } from "../agent/src/fakeDriver";
import { createMemoryStore, newMission } from "../agent/src/memoryStore";
import { ItemStore } from "../agent/src/items/itemStore";
import { advanceMissionDelivery } from "../agent/src/missionSettlement";
import { runExecution, type RunnerDeps } from "../agent/src/runMission";
import { runEngine } from "../agent/src/engine/run";
import { RAW_PATH, type Gateway } from "../agent/src/gateway";
import { buildMissionFilesWithSummary as buildMissionFiles } from "./helpers/withSummary";
import { MARKS_KEY } from "../src/lib/agentMission/rawMarks";
import { markFenceOf } from "../agent/src/items/fence";
import type { PricedPlan, PricedStage } from "../src/lib/agentMission/plan";
import { loadTregCatalog } from "../src/lib/treg/catalog";
import { NOT_ADMIN, fakeRecorder } from "./helpers/agentHarness";
import { fakeMoneyClient, quoteJobId } from "./helpers/agentMoney";



/**
 * DT-20261206-deliverables PR #788, D-0257 (HoCR Gate 2 r1, two money P0s; Tier A, Lead Architect). Synthetic fixtures, fake money, no network. 1,000 held, 300 a unit.
 *  P0 1: a fenced parent takes every descendant with it (children, grandchildren) before counting, the workbook and billing; a kept parent keeps its descendants; a sealed delivery is not re-cut.
 *  P0 2: a chain of committed swaps through fenced intermediates delivers the last valid spare once (any chain length, fenced or compliant first parent); invalid or fenced final spares are still refused.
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



const OKM = { reply: false, repost: false, lang: "ar", langCode: "ar", inPeriod: true, named: null };
const BADM = { ...OKM, reply: true };
const REPLY = [{ kind: "exclude_replies", field: "is_reply" }];
const post = (name: string, reply = false) => ({ name, is_reply: reply, is_repost: false, lang: "ar", created: "2026-11-15T10:00:00Z" });
const CHILD_COLUMNS = [{ key: "name", title_ar: "الاسم" }];
const childStage = (key: string, parent: string): PricedStage => ({ ...stageOf([], 5), key, title_ar: key === "comments" ? "التعليقات" : "الردود", parent_key: parent, columns: CHILD_COLUMNS, endpoint_id: `fixture.${key}`, filters: [] } as unknown as PricedStage);
/** posts → comments (→ replies when `levels` is 3) */
const tree = (filters: unknown[], levels = 2): PricedPlan => {
  const p = priced(filters);
  return { ...p, stages: [{ ...p.stages[0], key: "posts" } as PricedStage, childStage("comments", "posts"), ...(levels === 3 ? [childStage("replies", "comments")] : [])] };
};
type Saved = { stage: string; id: string; row: Record<string, unknown>; marks?: Record<string, unknown>; parent?: string };
async function oldLog(w: Awaited<ReturnType<typeof world>>, rows: Saved[], extra: unknown[] = []) {
  const old = await ItemStore.open(w.store, MISSION);
  await old.commit([
    ...rows.map((r) => ({ t: "item" as const, stage: r.stage, id: r.id, state: "accepted" as const, by: "rule" as const, row: { id: r.id, ...(r.parent ? { parent_id: r.parent } : {}), ...r.row, ...(r.marks ? { [MARKS_KEY]: r.marks } : {}) } })),
    ...(extra as never[]),
  ]);
}
const finish = (outcome = "delivered"): FakeStep[] => [{ tool: "finish", args: { outcome, summary_ar: outcome === "delivered" ? "سُلّم ما وُجد." : "لم نجد ما يطابق شروطك، فلم يُسلَّم شيء ولم يُخصم رصيد." } }];
const settled = async (w: Awaited<ReturnType<typeof world>>) => {
  const m = w.record();
  const bytes = await w.store.getFileBytes(MISSION, "result/result.xlsx");
  return { units: m.delivered_units, charged: m.charged_points, released: HOLD - Number(m.charged_points ?? 0), rows: bytes ? await sheetRows(bytes) : 0 };
};
const visible = async (w: Awaited<ReturnType<typeof world>>, plan: PricedPlan, stage: string) => (await ItemStore.open(w.store, MISSION, { fence: markFenceOf(plan) })).acceptedRows(stage).map((r) => String(r.id));

describe("P0 1: a fenced parent takes its descendants with it (real execution, fake settlement)", () => {
  it("MUST-PASS (HoCR replay): two saved posts, one a reply, each with a saved comment -> 2 rows (the kept post and its comment), 600 charged, 400 released", async () => {
    const plan = tree(REPLY);
    const w = await world(plan);
    await oldLog(w, [
      { stage: "posts", id: "p-ok", row: post("منشور سليم"), marks: OKM },
      { stage: "posts", id: "p-reply", row: post("رد", true), marks: BADM },
      { stage: "comments", id: "c-ok", row: { name: "تعليق على السليم" }, parent: "p-ok" },
      { stage: "comments", id: "c-reply", row: { name: "تعليق على الرد" }, parent: "p-reply" },
    ]);
    await runExecution(w.deps(finish()), w.record());
    expect(await settled(w)).toEqual({ units: 2, charged: 600, released: 400, rows: 2 });
    expect(await visible(w, plan, "comments")).toEqual(["c-ok"]);
  });
  it("COUNTER parent kept -> children kept: one compliant post with two comments -> 3 rows, 900", async () => {
    const plan = tree(REPLY);
    const w = await world(plan);
    await oldLog(w, [
      { stage: "posts", id: "p-ok", row: post("منشور سليم"), marks: OKM },
      { stage: "comments", id: "c1", row: { name: "تعليق أول" }, parent: "p-ok" },
      { stage: "comments", id: "c2", row: { name: "تعليق ثان" }, parent: "p-ok" },
    ]);
    await runExecution(w.deps(finish()), w.record());
    expect(await settled(w)).toMatchObject({ units: 3, charged: 900, rows: 3 });
  });
  it("MUST-PASS multi-level: a fenced post loses its comment AND the comment's reply; the kept post keeps both -> 3 rows, 900", async () => {
    const plan = tree(REPLY, 3);
    const w = await world(plan);
    await oldLog(w, [
      { stage: "posts", id: "p-ok", row: post("منشور سليم"), marks: OKM },
      { stage: "posts", id: "p-reply", row: post("رد", true), marks: BADM },
      { stage: "comments", id: "c-ok", row: { name: "تعليق على السليم" }, parent: "p-ok" },
      { stage: "comments", id: "c-reply", row: { name: "تعليق على الرد" }, parent: "p-reply" },
      { stage: "replies", id: "r-ok", row: { name: "رد على تعليق السليم" }, parent: "c-ok" },
      { stage: "replies", id: "r-reply", row: { name: "رد على تعليق الرد" }, parent: "c-reply" },
    ]);
    await runExecution(w.deps(finish()), w.record());
    expect(await settled(w)).toMatchObject({ units: 3, charged: 900, released: 100, rows: 3 });
    expect(await visible(w, plan, "comments")).toEqual(["c-ok"]);
    expect(await visible(w, plan, "replies")).toEqual(["r-ok"]);
  });
  it("a grandchild saved BEFORE its fenced grandparent in the log is still fenced (order of ops does not matter)", async () => {
    const plan = tree(REPLY, 3);
    const w = await world(plan);
    const old = await ItemStore.open(w.store, MISSION);
    await old.commit([{ t: "item", stage: "replies", id: "r1", state: "accepted", by: "rule", row: { id: "r1", parent_id: "c1", name: "رد" } }]);
    await old.commit([{ t: "item", stage: "comments", id: "c1", state: "accepted", by: "rule", row: { id: "c1", parent_id: "p1", name: "تعليق" } }]);
    await old.commit([{ t: "item", stage: "posts", id: "p1", state: "accepted", by: "rule", row: { id: "p1", ...post("رد", true), [MARKS_KEY]: BADM } }]);
    expect(await visible(w, plan, "replies")).toEqual([]);
    expect(await visible(w, plan, "comments")).toEqual([]);
  });
  it("COUNTER the parent shown as a fallback (its swap brought in a fenced spare) keeps its children", async () => {
    const plan = tree(REPLY);
    const w = await world(plan);
    await oldLog(w, [
      { stage: "posts", id: "p-ok", row: post("منشور سليم"), marks: OKM },
      { stage: "comments", id: "c-ok", row: { name: "تعليق" }, parent: "p-ok" },
    ], [
      { t: "item", stage: "posts", id: "spare-bad", state: "excluded", reason: "target_reached", row: { id: "spare-bad", ...post("رد بديل", true), [MARKS_KEY]: BADM } },
      { t: "swap", stage: "posts", out: "p-ok", in: "spare-bad" },
    ]);
    await runExecution(w.deps(finish()), w.record());
    expect(await settled(w)).toMatchObject({ units: 2, charged: 600, rows: 2 });
  });
  it("COUNTER no condition asked: every saved post and comment is delivered (no fence, no descendant rule)", async () => {
    const plan = tree([]);
    const w = await world(plan);
    await oldLog(w, [
      { stage: "posts", id: "p-reply", row: post("رد", true), marks: BADM },
      { stage: "comments", id: "c-reply", row: { name: "تعليق على الرد" }, parent: "p-reply" },
    ]);
    await runExecution(w.deps(finish()), w.record());
    expect(await settled(w)).toMatchObject({ units: 2, charged: 600, rows: 2 });
  });
  it("COUNTER a SEALED delivery is not re-cut: the file staged with the fenced post's comment keeps its rows and its charge on a new worker", async () => {
    const plan = tree(REPLY);
    const w = await world(plan);
    await oldLog(w, [
      { stage: "posts", id: "p-ok", row: post("منشور سليم"), marks: OKM },
      { stage: "posts", id: "p-reply", row: post("رد", true), marks: BADM },
      { stage: "comments", id: "c-reply", row: { name: "تعليق على الرد" }, parent: "p-reply" },
    ]);
    const sealed = await buildMissionFiles(plan, { posts: [{ id: "p-ok", ...post("منشور سليم") }, { id: "p-reply", ...post("رد", true) }], comments: [{ id: "c-reply", parent_id: "p-reply", name: "تعليق على الرد" }] });
    const prepared = vi.fn(async () => ({ workbook: sealed, notes: NOTES }));
    const real = w.store.getFileBytes.bind(w.store);
    let fail = true;
    w.store.getFileBytes = async (id, path) => (fail && path.startsWith("settlement/candidate-") ? null : real(id, path));
    expect(await advanceMissionDelivery(w.deps([], "first"), w.record(), prepared)).toBe("parked");
    fail = false;
    const second = await w.takeDue("second", 15);
    await runExecution(w.deps([], "second"), second);
    expect(prepared).toHaveBeenCalledTimes(1);
    expect(w.record()).toMatchObject({ status: "completed", delivered_units: 3, charged_points: 900 });
    expect(await w.store.getFileBytes(MISSION, "result/result.xlsx")).toEqual(sealed.xlsx);
  });
});

describe("P0 2: a chain of committed swaps delivers the last valid spare once (real execution, fake settlement)", () => {
  const ARAB = (name: string) => post(name);
  /** the older worker's log: `a` accepted, then each spare kept out at the target and swapped in turn: a -> s1 -> s2 -> ... */
  async function chain(w: Awaited<ReturnType<typeof world>>, first: "ok" | "bad", spares: Array<"ok" | "bad" | "invalid">) {
    const old = await ItemStore.open(w.store, MISSION);
    const marks = (k: string) => (k === "bad" ? BADM : OKM);
    const ops: unknown[] = [{ t: "item", stage: "items", id: "a", state: "accepted", by: "rule", row: { id: "a", ...post("الأصل", first === "bad"), [MARKS_KEY]: marks(first) } }];
    spares.forEach((k, i) => ops.push({ t: "item", stage: "items", id: `s${i + 1}`, state: "excluded", reason: k === "invalid" ? "not_relevant" : "target_reached", row: { id: `s${i + 1}`, ...post(`بديل ${i + 1}`, k === "bad"), [MARKS_KEY]: marks(k) } }));
    spares.forEach((_, i) => ops.push({ t: "swap", stage: "items", out: i === 0 ? "a" : `s${i}`, in: `s${i + 1}` }));
    await old.commit(ops as never);
  }
  const run = async (filters: unknown[], first: "ok" | "bad", spares: Array<"ok" | "bad" | "invalid">, outcome = "delivered") => {
    const w = await world(priced(filters));
    await chain(w, first, spares);
    await runExecution(w.deps(finish(outcome)), w.record());
    return { s: await settled(w), shown: await visible(w, priced(filters), "items") };
  };
  it.each([
    ["1 swap, fenced first", "bad", ["ok"], "s1"],
    ["2 swaps (HoCR replay): fenced first, fenced intermediate", "bad", ["bad", "ok"], "s2"],
    ["3 swaps: fenced first, two fenced intermediates", "bad", ["bad", "bad", "ok"], "s3"],
    ["2 swaps: compliant first, fenced intermediate (the fallback is swapped out)", "ok", ["bad", "ok"], "s2"],
    ["3 swaps: compliant first, two fenced intermediates", "ok", ["bad", "bad", "ok"], "s3"],
    ["3 swaps: compliant intermediate in the middle", "bad", ["ok", "bad", "ok"], "s3"],
  ] as const)("MUST-PASS %s -> the last valid spare delivered once: 1 unit, 300, 700 released", async (_label, first, spares, last) => {
    const { s, shown } = await run(REPLY, first, [...spares]);
    expect(s).toEqual({ units: 1, charged: 300, released: 700, rows: 1 });
    expect(shown).toEqual([last]);
  });
  it.each([
    ["the final spare is fenced (fenced first)", "bad", ["bad", "bad"], [], 0],
    ["the final spare is fenced (compliant first: the first row stays as the fallback)", "ok", ["bad", "bad"], ["a"], 1],
    ["the final spare is invalid (not kept out at the target)", "bad", ["bad", "invalid"], [], 0],
    ["the final spare is invalid after a compliant intermediate (the intermediate stays)", "bad", ["ok", "invalid"], ["s1"], 1],
  ] as const)("REFUSED %s", async (_label, first, spares, shownWant, units) => {
    const { s, shown } = await run(REPLY, first, [...spares], units === 0 ? "cannot_serve" : "delivered");
    expect(shown).toEqual([...shownWant]);
    expect(s).toMatchObject({ units, charged: units * 300 });
  });
  it("COUNTER unfenced replay (no condition): the same 3-swap chain ends on its last spare: 1 unit, 300", async () => {
    const { s, shown } = await run([], "bad", ["bad", "bad", "ok"]);
    expect(s).toMatchObject({ units: 1, charged: 300 });
    expect(shown).toEqual(["s3"]);
  });
  it("a slot is never filled twice: a second swap naming an already swapped-out row brings nothing in", async () => {
    const w = await world(priced(REPLY));
    await chain(w, "bad", ["ok"]);
    const old = await ItemStore.open(w.store, MISSION);
    await old.commit([
      { t: "item", stage: "items", id: "extra", state: "excluded", reason: "target_reached", row: { id: "extra", ...post("زائد"), [MARKS_KEY]: OKM } },
      { t: "swap", stage: "items", out: "a", in: "extra" },
    ] as never);
    expect(await visible(w, priced(REPLY), "items")).toEqual(["s1"]);
  });
});


describe("D-0498 (#788 G2 r2 P0): a LIVE swap from a fallback still shown after a historic fenced replacement is written for the slot holder (real engine child stage)", () => {
  const OK2 = { reply: false, repost: false, lang: "ar", langCode: "ar", inPeriod: true, named: null };
  const BAD2 = { ...OK2, reply: true };
  const postRow = (id: string, reply: boolean) => ({ id, name: reply ? "رد" : `منشور ${id}`, is_reply: reply, is_repost: false, lang: "ar", created: "2026-11-15T10:00:00Z", [MARKS_KEY]: reply ? BAD2 : OK2 });
  /** posts (root, no replies) → comments (one per post, read by the engine; a post the source gives no comment is replaced by a spare) */
  const enginePlan = (): PricedPlan => {
    const p = tree(REPLY);
    const [posts, comments] = p.stages;
    const engine = { endpoint_id: "fx.comments", params: {}, cursor_param: "cursor", map_code: "return inputs.page", map_file_id: "page", parent_binding: { from: "id", param: "post_id" } };
    return { ...p, stages: [posts, { ...comments, planned_rows: 1, expected_rows: 1, per_parent_rows: 1, endpoint_id: "fx.comments", engine } as unknown as PricedStage] };
  };
  /** the older worker: A accepted, B (a reply) and C kept out at the target; A's and B's comment streams ended empty; it swapped A → B, then stopped */
  async function history(w: Awaited<ReturnType<typeof world>>, extra: unknown[] = []) {
    const old = await ItemStore.open(w.store, MISSION);
    const page = (parent: string) => ({ t: "page", stage: "comments", stream: `p:${parent}`, call_id: null, cursor_in: null, cursor_next: null, has_more: false, ended: true, rows_in_page: 0 });
    await old.commit([
      { t: "item", stage: "posts", id: "a", state: "accepted", by: "rule", row: postRow("a", false) },
      { t: "item", stage: "posts", id: "b", state: "excluded", reason: "target_reached", row: postRow("b", true) },
      { t: "item", stage: "posts", id: "c", state: "excluded", reason: "target_reached", row: postRow("c", false) },
      page("a"),
      { t: "swap", stage: "posts", out: "a", in: "b" },
      page("b"),
      ...extra,
    ] as never);
  }
  /** the resumed engine reads ONLY the comments stage; the source gives C one comment and nothing for any other post */
  async function resumeEngine(w: Awaited<ReturnType<typeof world>>, plan: PricedPlan) {
    const items = await ItemStore.open(w.store, MISSION, { fence: markFenceOf(plan) });
    const seen: Array<{ post: string; cAccepted: boolean }> = [];
    let seq = 0;
    const gateway = {
      async tregCall(input: { endpoint_id?: unknown; params?: unknown }) {
        const post = String((input.params as Record<string, unknown>)?.post_id ?? "");
        seen.push({ post, cAccepted: items.acceptedRows("posts").some((r) => String(r.id) === "c") });
        const rows = post === "c" ? [{ id: "comment-c", name: "تعليق على ج" }] : [];
        const callId = `call_${String((seq += 1)).padStart(4, "0")}`;
        await w.store.putFile(MISSION, RAW_PATH(callId), JSON.stringify(rows), "application/json");
        return { ok: true as const, call_id: callId, http_status: 200, rows_in_page: rows.length, has_more: false, next_cursor: null, shape: null, first_rows: [], warnings: [], saved: "" };
      },
    } as unknown as Gateway;
    const outcome = await runEngine({ items, store: w.store, plan, missionId: MISSION, gateway, sandbox: async (_c, inputs) => ({ ok: true, resultJson: JSON.stringify(Object.values(inputs)[0]), logs: [] }), addEvent: async () => undefined, now: () => START, deadlineMs: START + 3_600_000, sleep: async () => undefined, onlyStages: new Set(["comments"]) });
    return { outcome, items, seen };
  }

  it("MUST-PASS (HoCR regression): C is accepted before its comment is read, the swap is written B → C, the reopened log holds C and its comment -> 2 rows, 600 charged, 400 released", async () => {
    const plan = enginePlan();
    const w = await world(tree(REPLY));
    await history(w);
    const { outcome, items, seen } = await resumeEngine(w, plan);
    expect(seen.filter((x) => x.post === "c")).toEqual([{ post: "c", cAccepted: true }]);
    expect(outcome.stops.comments).not.toBe("internal_error");
    expect(items.acceptedRows("posts").map((r) => String(r.id))).toEqual(["c"]);
    expect(items.acceptedRows("comments").map((r) => String(r.id))).toEqual(["comment-c"]);
    // the log as written: the live swap names the slot holder B, never the shown fallback A
    const segments = (await w.store.listFiles(MISSION, "items")).map((f) => f.name);
    const written: Array<{ out: string; in: string }> = [];
    for (const f of segments) { const body = JSON.parse(String(await w.store.getFile(MISSION, f))); for (const op of body.ops ?? []) if (op.t === "swap") written.push({ out: op.out, in: op.in }); }
    expect(written).toEqual([{ out: "a", in: "b" }, { out: "b", in: "c" }]);
    // reopened (fenced and unfenced) readers agree
    expect(await visible(w, tree(REPLY), "posts")).toEqual(["c"]);
    expect(await visible(w, tree(REPLY), "comments")).toEqual(["comment-c"]);
    expect((await ItemStore.open(w.store, MISSION)).acceptedRows("posts").map((r) => String(r.id))).toEqual(["c"]);
    // the ordinary worker delivery from the reopened log, fake settlement
    await runExecution(w.deps(finish()), w.record());
    expect(await settled(w)).toEqual({ units: 2, charged: 600, released: 400, rows: 2 });
  });

  it("COUNTER an OLD duplicate A → C in the replayed log does not refill the slot (history-only check on replay): A stays shown, C stays out", async () => {
    const w = await world(tree(REPLY));
    await history(w, [{ t: "swap", stage: "posts", out: "a", in: "c" }]);
    expect(await visible(w, tree(REPLY), "posts")).toEqual(["a"]);
    const log = await ItemStore.open(w.store, MISSION, { fence: markFenceOf(tree(REPLY)) });
    expect(log.item("posts", "c")?.state).toBe("excluded");
  });

  it("COUNTER a live swap with NO fence is stored exactly as given (no resolution without a fence)", async () => {
    const w = await world(tree([]));
    await history(w);
    const live = await ItemStore.open(w.store, MISSION);
    await live.commit([{ t: "swap", stage: "posts", out: "b", in: "c" }] as never);
    expect(live.acceptedRows("posts").map((r) => String(r.id))).toEqual(["c"]);
  });
});

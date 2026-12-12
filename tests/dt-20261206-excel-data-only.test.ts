import { createHash } from "node:crypto";
import ExcelJS from "exceljs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeDriver, type FakeStep } from "../agent/src/fakeDriver";
import { createMemoryStore, newMission } from "../agent/src/memoryStore";
import { ItemStore } from "../agent/src/items/itemStore";
import { runExecution, type RunnerDeps } from "../agent/src/runMission";
import { buildMissionFiles } from "../agent/src/workbook";
import { countWorkbookItems, countWorkbookSheets } from "../agent/src/finalize";
import { readDeliveredWorkbook } from "../agent/src/workbookBilling";
import { MARKS_KEY } from "../src/lib/agentMission/rawMarks";
import type { PricedPlan, PricedStage } from "../src/lib/agentMission/plan";
import { loadTregCatalog } from "../src/lib/treg/catalog";
import { SUMMARY_SHEET_AR } from "../src/lib/modelPlanner/missionWorkbook";
import { dataSheetsOf, hasSummarySheet } from "../src/lib/agentMission/workbookSheets";
import { methodsUsedAr, METHODS_LABEL } from "../agent/src/methodology";
import { readWorkbookMethodology } from "../src/lib/agentMission/methodology/readWorkbook";
import { loadMissionMethodology, parseStoredMethodology, storedMethodologyOf, storedMethodologyPath } from "../src/lib/agentMission/methodology/stored";
import { buildMethodologyDocument, documentLines } from "../src/lib/agentMission/methodology/document";
import { renderMethodologyPdf } from "../src/lib/agentMission/methodology/pdf";
import { csvExportFromWorkbook, packageCsvExport } from "../src/lib/server/csvFromExcel";
import { customerFilesOf } from "../src/lib/agentMission/customerView";
import { methodologyMissionOf } from "../src/lib/agentMission/methodology/missions";
import { pdfDrawnText } from "./helpers/pdfText";
import { NOT_ADMIN, fakeRecorder } from "./helpers/agentHarness";
import { fakeMoneyClient, quoteJobId } from "./helpers/agentMoney";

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

/**
 * DT-20261206-excel-data-only (D-0499, Megz Q5). SYNTHETIC FIXTURES ONLY, fake money, no network.
 *  The customer's Excel holds DATA ONLY: no summary sheet, no methodology section, no «الطرق المستخدمة» row; the data sheets are cell for cell what they were.
 *  The one-page PDF is written from the methodology the worker STORES at delivery (beside the xlsx), never read from the xlsx; an older delivery (summary sheet in its xlsx, nothing stored) still gets the same PDF.
 *  The card, the counts and the billing are unchanged.
 */
const ROWS: Saved[] = [
  { stage: "posts", id: "p1", row: post("منشور أول"), marks: OKM },
  { stage: "posts", id: "p2", row: post("منشور ثان"), marks: OKM },
  { stage: "comments", id: "c1", row: { name: "تعليق على الأول" }, parent: "p1" },
];
const load = async (bytes: Buffer): Promise<ExcelJS.Workbook> => { const wb = new ExcelJS.Workbook(); await wb.xlsx.load(bytes as never); return wb; };
const allText = (wb: ExcelJS.Workbook): string => wb.worksheets.map((s) => JSON.stringify(s.getSheetValues())).join("\n");
const dump = (s: ExcelJS.Worksheet): unknown[][] => Array.from({ length: s.rowCount }, (_, i) => (s.getRow(i + 1).values as unknown[]).slice(1).map((c) => (c && typeof c === "object" && "text" in (c as object) ? { text: (c as { text: unknown }).text } : c)));
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const deliver = async (plan: PricedPlan = tree(REPLY)) => {
  const w = await world(plan);
  await oldLog(w, ROWS);
  await runExecution(w.deps(finish()), w.record());
  const xlsx = (await w.store.getFileBytes(MISSION, "result/result.xlsx"))!;
  return { w, plan, xlsx };
};

/** a storage client that serves `objects` ({path: bytes}) and records what was downloaded */
const fakeAdmin = (objects: Record<string, Buffer | string>, failOn?: (path: string) => unknown) => {
  const downloads: string[] = [];
  const admin = { storage: { from: () => ({ download: async (path: string) => {
    downloads.push(path);
    const fail = failOn?.(path);
    if (fail) return { data: null, error: fail };
    const v = objects[path];
    return v === undefined ? { data: null, error: { status: 404, message: "Object not found" } } : { data: new Blob([new Uint8Array(typeof v === "string" ? Buffer.from(v) : v)]), error: null };
  } }) } };
  return { admin, downloads };
};
const pdfOf = async (m: NonNullable<Awaited<ReturnType<typeof readWorkbookMethodology>>>) => pdfDrawnText(await renderMethodologyPdf(buildMethodologyDocument({ methodology: m, subtitleAr: "منشورات وتعليقاتها" }), { compress: false }));

describe("1. the delivered Excel holds data only (must-pass)", () => {
  it("a delivered mission: the sheets are the data sheets, no summary sheet, no methodology section, no «الطرق المستخدمة» row; counts and charge are what they were", async () => {
    const { w, xlsx } = await deliver();
    const wb = await load(xlsx);
    expect(hasSummarySheet(wb)).toBe(false);
    expect(wb.getWorksheet(SUMMARY_SHEET_AR)).toBeUndefined();
    const text = allText(wb);
    expect(text).not.toContain(METHODS_LABEL);
    expect(text).not.toContain("المنهجية");
    expect(text).not.toContain("الطرق المستخدمة");
    expect(wb.worksheets.length).toBe(2);
    expect(await countWorkbookItems(xlsx)).toBe(3);
    expect(await countWorkbookSheets(xlsx)).toEqual([2, 1]);
    const m = w.record();
    expect({ units: m.delivered_units, charged: m.charged_points }).toEqual({ units: 3, charged: 900 });
  });
  it("the data sheets are cell for cell the same as the same build with the summary sheet kept (names, rows, columns, formats)", async () => {
    const plan = tree(REPLY);
    const rows = { posts: [{ id: "p1", ...post("منشور أول"), [MARKS_KEY]: OKM }, { id: "p2", ...post("منشور ثان"), [MARKS_KEY]: OKM }], comments: [{ id: "c1", parent_id: "p1", name: "تعليق على الأول" }] };
    const now = START;
    const dataOnly = await load((await buildMissionFiles(plan, rows, undefined, undefined, { now })).xlsx);
    const kept = await load((await buildMissionFiles(plan, rows, undefined, undefined, { now, keepSummarySheet: true })).xlsx);
    expect(hasSummarySheet(kept)).toBe(true);
    expect(hasSummarySheet(dataOnly)).toBe(false);
    expect(dataOnly.worksheets.map((s) => s.name)).toEqual(kept.worksheets.slice(1).map((s) => s.name));
    dataOnly.worksheets.forEach((s, i) => {
      const k = kept.worksheets[i + 1];
      expect(dump(s)).toEqual(dump(k));
      expect(s.columns.map((c) => c.width)).toEqual(k.columns.map((c) => c.width));
      expect(s.views).toEqual(k.views);
      expect(s.autoFilter).toEqual(k.autoFilter);
    });
  });
  it("COUNTER: the data cells keep their hyperlinks and values through the removal (a link cell still links)", async () => {
    const plan = tree(REPLY);
    const rows = { posts: [{ id: "p1", ...post("منشور أول"), url: "https://example.com/p/1", [MARKS_KEY]: OKM }], comments: [] };
    const a = await load((await buildMissionFiles(plan, rows, undefined, undefined, { now: START })).xlsx);
    const b = await load((await buildMissionFiles(plan, rows, undefined, undefined, { now: START, keepSummarySheet: true })).xlsx);
    expect(JSON.stringify(dump(a.worksheets[0]))).toEqual(JSON.stringify(dump(b.worksheets[1])));
  });
});

describe("2. the methodology is stored at delivery, beside the xlsx, and is the one the xlsx used to state", () => {
  it("MUST-PASS: the delivery writes result/methodology-<sha256 of the delivered xlsx>.json, valid, once", async () => {
    const { w, xlsx } = await deliver();
    const path = storedMethodologyPath(sha(xlsx));
    const raw = await w.store.getFile(MISSION, path);
    expect(raw).not.toBeNull();
    const stored = parseStoredMethodology(raw!, sha(xlsx));
    expect(stored).not.toBeNull();
    expect(stored!.items.length).toBeGreaterThan(0);
    expect((await w.store.listFiles(MISSION, "result")).map((f: { name: string }) => f.name).filter((n: string) => /methodology/.test(n))).toEqual([path]);
  });
  it("MUST-PASS equivalence: the stored methodology deep-equals what the older workbook's own summary sheet stated, and the PDF drawn from it is identical", async () => {
    const plan = tree(REPLY);
    const rows = { posts: [{ id: "p1", ...post("منشور أول"), [MARKS_KEY]: OKM }, { id: "p2", ...post("منشور ثان"), [MARKS_KEY]: OKM }], comments: [{ id: "c1", parent_id: "p1", name: "تعليق على الأول" }] };
    const built = await buildMissionFiles(plan, rows, undefined, undefined, { now: START });
    const old = await buildMissionFiles(plan, rows, undefined, undefined, { now: START, keepSummarySheet: true });
    const fromOld = await readWorkbookMethodology(old.xlsx);
    expect(fromOld).not.toBeNull();
    expect(built.methodology).not.toBeNull();
    const stored = parseStoredMethodology(JSON.stringify(storedMethodologyOf(sha(built.xlsx), built.methodology!)), sha(built.xlsx))!;
    expect({ items: stored.items, table: stored.table }).toEqual({ items: fromOld!.items, table: fromOld!.table });
    expect(await pdfOf(stored)).toEqual(await pdfOf(fromOld!));
    expect(documentLines(buildMethodologyDocument({ methodology: stored, subtitleAr: "س" }))).toEqual(documentLines(buildMethodologyDocument({ methodology: fromOld!, subtitleAr: "س" })));
  });
  it("the stored object sits next to the xlsx, named by the workbook's hash: two workbooks never share one", () => {
    const a = "a".repeat(64);
    const b = "b".repeat(64);
    expect(storedMethodologyPath(a)).toBe(`result/methodology-${a}.json`);
    expect(storedMethodologyPath(a)).not.toBe(storedMethodologyPath(b));
    expect(storedMethodologyPath(a).startsWith("result/")).toBe(true);
  });
  it("COUNTER: the stored object is bound to ITS workbook: another hash inside, a wrong version, a broken shape, an oversize body are all refused", () => {
    const h = "b".repeat(64);
    const good = storedMethodologyOf(h, { items: [{ label: "الفترة", values: ["اليوم"] }], table: { head: ["أ"], rows: [["١"]] }, reasons: [], sheets: [] });
    expect(parseStoredMethodology(JSON.stringify(good), h)).not.toBeNull();
    expect(parseStoredMethodology(JSON.stringify(good), "c".repeat(64))).toBeNull();
    expect(parseStoredMethodology(JSON.stringify({ ...good, version: 2 }), h)).toBeNull();
    expect(parseStoredMethodology(JSON.stringify({ ...good, items: [] }), h)).toBeNull();
    expect(parseStoredMethodology(JSON.stringify({ ...good, items: [{ label: 1, values: [] }] }), h)).toBeNull();
    expect(parseStoredMethodology(JSON.stringify({ ...good, table: { head: ["أ"], rows: [[1]] } }), h)).toBeNull();
    expect(parseStoredMethodology("{not json", h)).toBeNull();
    expect(parseStoredMethodology(JSON.stringify({ ...good, items: [{ label: "x".repeat(300_000), values: [] }] }), h)).toBeNull();
    expect(parseStoredMethodology(JSON.stringify(good), "short")).toBeNull();
  });
  it("P0 MUST-PASS: 3 upload failures on result/methodology-* -> delivery succeeds (3 rows, 900 charged, 100 released), methodology_not_stored flagged, and later PDF purchase is refused (409, zero charge)", async () => {
    const w = await world(tree(REPLY));
    await oldLog(w, ROWS);
    let methAttempts = 0;
    const origPutNew = w.store.putNew.bind(w.store);
    w.store.putNew = async (missionId: string, path: string, body: string | Buffer, contentType: string) => {
      if (path.startsWith("result/methodology-") && methAttempts < 3) {
        methAttempts += 1;
        throw new Error(`transient methodology upload failure #${methAttempts}`);
      }
      return origPutNew(missionId, path, body, contentType);
    };
    const logs: string[] = [];
    const baseDeps = w.deps(finish());
    await runExecution({ ...baseDeps, log: (msg: string) => logs.push(msg) } as unknown as RunnerDeps, w.record());

    expect(methAttempts).toBe(3);
    expect(w.record().status).toBe("completed");
    expect(w.record().delivered_units).toBe(3);
    const xlsx = (await w.store.getFileBytes(MISSION, "result/result.xlsx"))!;
    expect(await countWorkbookItems(xlsx)).toBe(3);
    expect(w.money.balance()).toBe(1_100); // 2000 start - 1000 hold + 100 released = 1100 (900 charged)
    expect(logs.some((l) => l.includes("settle_flags") && l.includes("methodology_not_stored"))).toBe(true);

    // COUNTER: a later PDF purchase for that mission (no stored methodology, data-only xlsx) is refused before any charge
    const h = sha(xlsx);
    const { admin } = fakeAdmin({ [`${MISSION}/result/result.xlsx`]: xlsx });
    const pdfLoad = await loadMissionMethodology(admin, { missionId: MISSION, xlsx: { path: "result/result.xlsx", sha256: h } });
    expect(pdfLoad).toMatchObject({ ok: false, status: 409 });
    if (!pdfLoad.ok) expect(pdfLoad.error).toContain("لم يتم خصم أي نقاط");
  });
  it("MUTANT: runMission.ts must flag methodology_not_stored on bounded sidecar failure instead of throwing", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync("agent/src/runMission.ts", "utf8");
    expect(src).not.toMatch(/if\s*\(\s*stored\s*!==\s*null\s*\)\s*throw\s+stored/);
    expect(src).toContain('if (stored !== null) flags.push("methodology_not_stored")');
  });
  it("P0 MUST-PASS (stalled upload): 3 stalled result/methodology-* uploads time out via 8s bounded I/O -> delivery completes (3 rows, 900 charged, 100 released) + methodology_not_stored flagged", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.setSystemTime(START);
    const w = await world(tree(REPLY));
    await oldLog(w, ROWS);
    let methAttempts = 0;
    const origPutNew = w.store.putNew.bind(w.store);
    w.store.putNew = async (missionId: string, path: string, body: string | Buffer, contentType: string) => {
      if (path.startsWith("result/methodology-")) {
        methAttempts += 1;
        return new Promise<void>(() => {});
      }
      return origPutNew(missionId, path, body, contentType);
    };
    const logs: string[] = [];
    const baseDeps = w.deps(finish());
    let settled = false;
    let execErr: unknown = null;
    const execPromise = runExecution({ ...baseDeps, log: (msg: string) => logs.push(msg) } as unknown as RunnerDeps, w.record())
      .then(() => { settled = true; }, (e) => { execErr = e; settled = true; });
    for (let i = 0; i < 20 && !settled; i += 1) {
      await new Promise<void>((r) => setImmediate(r));
      if (!settled && methAttempts <= 3) await vi.advanceTimersByTimeAsync(8_500);
    }
    await execPromise;
    expect({ settled, execErr, methAttempts }).toEqual({ settled: true, execErr: null, methAttempts: 3 });

    expect(methAttempts).toBe(3);
    expect(w.record().status).toBe("completed");
    expect(w.record().delivered_units).toBe(3);
    const xlsx = (await w.store.getFileBytes(MISSION, "result/result.xlsx"))!;
    expect(await countWorkbookItems(xlsx)).toBe(3);
    expect(w.money.balance()).toBe(1_100);
    expect(logs.some((l) => l.includes("settle_flags") && l.includes("methodology_not_stored"))).toBe(true);
  });
  it("MUTANT: runMission.ts must wrap the methodology JSON upload in bounded() 8s timeout", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync("agent/src/runMission.ts", "utf8");
    expect(src).toMatch(/bounded\(\(\)\s*=>\s*store\.putNew\(mission\.id,\s*`\$\{storedMethodologyPath\(xlsxSha\)\}`/);
  });
});

describe("3. the PDF source: the stored object first, the older workbook as the fallback, never a silent failure", () => {
  it("MUST-PASS: a delivery after the change is read from the stored object ALONE: the xlsx is not downloaded", async () => {
    const { w, xlsx } = await deliver();
    const h = sha(xlsx);
    const stored = (await w.store.getFile(MISSION, storedMethodologyPath(h)))!;
    const { admin, downloads } = fakeAdmin({ [`${MISSION}/${storedMethodologyPath(h)}`]: stored });
    const out = await loadMissionMethodology(admin, { missionId: MISSION, xlsx: { path: "result/result.xlsx", sha256: h } });
    expect(out).toMatchObject({ ok: true, from: "stored" });
    expect(downloads).toEqual([`${MISSION}/${storedMethodologyPath(h)}`]);
  });
  it("COUNTER (old deliveries): an xlsx WITH its summary sheet and nothing stored gives the same methodology, so the same PDF", async () => {
    const plan = tree(REPLY);
    const rows = { posts: [{ id: "p1", ...post("منشور أول"), [MARKS_KEY]: OKM }], comments: [{ id: "c1", parent_id: "p1", name: "تعليق" }] };
    const old = await buildMissionFiles(plan, rows, undefined, undefined, { now: START, keepSummarySheet: true });
    const { admin, downloads } = fakeAdmin({ [`${MISSION}/result/result.xlsx`]: old.xlsx });
    const h = sha(old.xlsx);
    const out = await loadMissionMethodology(admin, { missionId: MISSION, xlsx: { path: "result/result.xlsx", sha256: h } });
    expect(out).toMatchObject({ ok: true, from: "workbook" });
    expect(downloads).toEqual([`${MISSION}/${storedMethodologyPath(h)}`, `${MISSION}/result/result.xlsx`]);
    if (out.ok) expect(await pdfOf(out.methodology)).toEqual(await pdfOf((await readWorkbookMethodology(old.xlsx))!));
    const noHash = await loadMissionMethodology(fakeAdmin({ [`${MISSION}/result/result.xlsx`]: old.xlsx }).admin, { missionId: MISSION, xlsx: { path: "result/result.xlsx" } });
    expect(noHash).toMatchObject({ ok: true, from: "workbook" });
  });
  it("COUNTER: a stored object of ANOTHER workbook is not used; the data-only xlsx then has no methodology and the answer is the refusal that says nothing was charged (409)", async () => {
    const { w, xlsx } = await deliver();
    const h = sha(xlsx);
    const other = JSON.stringify(storedMethodologyOf("d".repeat(64), { items: [{ label: "x", values: ["y"] }], table: { head: [], rows: [] }, reasons: [], sheets: [] }));
    const { admin } = fakeAdmin({ [`${MISSION}/${storedMethodologyPath(h)}`]: other, [`${MISSION}/result/result.xlsx`]: xlsx });
    const out = await loadMissionMethodology(admin, { missionId: MISSION, xlsx: { path: "result/result.xlsx", sha256: h } });
    expect(out).toMatchObject({ ok: false, status: 409 });
    if (!out.ok) expect(out.error).toContain("لم يتم خصم أي نقاط");
    void w;
  });
  it("COUNTER: a storage failure that is not «not found» is 503, nothing charged, and the xlsx is NOT read as a silent fallback", async () => {
    const h = "e".repeat(64);
    const { admin, downloads } = fakeAdmin({}, (p) => (p.endsWith(".json") ? { status: 500, message: "storage down" } : undefined));
    const out = await loadMissionMethodology(admin, { missionId: MISSION, xlsx: { path: "result/result.xlsx", sha256: h } });
    expect(out).toMatchObject({ ok: false, status: 503 });
    if (!out.ok) expect(out.error).toContain("لم يتم خصم أي نقاط");
    expect(downloads).toEqual([`${MISSION}/${storedMethodologyPath(h)}`]);
    const thrown = await loadMissionMethodology({ storage: { from: () => ({ download: async () => { throw new Error("network"); } }) } }, { missionId: MISSION, xlsx: { path: "result/result.xlsx", sha256: h } });
    expect(thrown).toMatchObject({ ok: false, status: 503 });
  });
  it("COUNTER: no xlsx at all is 409 (nothing charged), as before", async () => {
    const out = await loadMissionMethodology(fakeAdmin({}).admin, { missionId: MISSION, xlsx: { path: "result/result.xlsx", sha256: "f".repeat(64) } });
    expect(out).toMatchObject({ ok: false, status: 409 });
  });
});

describe("4. everything that read the summary sheet reads BOTH shapes the same (counts, billing, CSV, the card)", () => {
  const plan = tree(REPLY);
  const rows = { posts: [{ id: "p1", ...post("منشور أول"), [MARKS_KEY]: OKM }, { id: "p2", ...post("منشور ثان"), [MARKS_KEY]: OKM }], comments: [{ id: "c1", parent_id: "p1", name: "تعليق" }] };
  it("settlement counts are equal for the data-only and the older workbook", async () => {
    const a = await buildMissionFiles(plan, rows, undefined, undefined, { now: START });
    const b = await buildMissionFiles(plan, rows, undefined, undefined, { now: START, keepSummarySheet: true });
    expect(await countWorkbookItems(a.xlsx)).toBe(await countWorkbookItems(b.xlsx));
    expect(await countWorkbookItems(a.xlsx)).toBe(3);
    expect(await countWorkbookSheets(a.xlsx)).toEqual(await countWorkbookSheets(b.xlsx));
  });
  it("billing read-back is equal for both shapes, and a layout with one sheet too many or too few is still refused in both", async () => {
    const a = await buildMissionFiles(plan, rows, undefined, undefined, { now: START });
    const b = await buildMissionFiles(plan, rows, undefined, undefined, { now: START, keepSummarySheet: true });
    const ra = await readDeliveredWorkbook(a.xlsx, a.billingLayout, plan as never);
    const rb = await readDeliveredWorkbook(b.xlsx, b.billingLayout, plan as never);
    expect(ra).toEqual(rb);
    expect(ra.ok).toBe(true);
    for (const x of [a, b]) {
      expect(await readDeliveredWorkbook(x.xlsx, x.billingLayout.slice(1), plan as never)).toEqual({ ok: false, code: "layout_mismatch" });
      expect(await readDeliveredWorkbook(x.xlsx, [...x.billingLayout, x.billingLayout[0]], plan as never)).toEqual({ ok: false, code: "layout_mismatch" });
    }
    expect(await readDeliveredWorkbook(Buffer.from("not an xlsx"), a.billingLayout, plan as never)).toEqual({ ok: false, code: "workbook_invalid" });
  });
  it("the CSV export: a data-only workbook has the stages and NO methodology CSV (the zip has no methodology entry); an older one keeps it", async () => {
    const a = await csvExportFromWorkbook((await buildMissionFiles(plan, rows, undefined, undefined, { now: START })).xlsx);
    const b = await csvExportFromWorkbook((await buildMissionFiles(plan, rows, undefined, undefined, { now: START, keepSummarySheet: true })).xlsx);
    expect(a.stages).toEqual(b.stages);
    expect(a.methodologyCsv).toBeNull();
    expect(b.methodologyCsv).not.toBeNull();
    const za = packageCsvExport(a);
    const zb = packageCsvExport(b);
    expect(za.kind).toBe("zip");
    if (za.kind === "zip" && zb.kind === "zip") {
      expect(za.entries.some((e) => /المنهجية/.test(e))).toBe(false);
      expect(zb.entries.some((e) => /المنهجية/.test(e))).toBe(true);
      expect(za.entries.length).toBe(zb.entries.length - 1);
      expect(za.rows).toBe(zb.rows);
    }
  });
  it("the card offers the Excel and the CSV, and no methodology CSV any more", () => {
    expect(customerFilesOf([{ name: "result.xlsx", kind: "xlsx" }, { name: "result.csv", kind: "csv" }]).map((f) => f.kind)).toEqual(["xlsx", "csv"]);
    expect(customerFilesOf([{ name: "result.xlsx", kind: "xlsx" }, { name: "result.csv", kind: "csv" }, { name: "methodology.csv", kind: "methodology" }]).map((f) => f.kind)).toEqual(["xlsx", "csv"]);
    expect(customerFilesOf([{ name: "result.csv", kind: "csv" }]).map((f) => f.kind)).toEqual(["xlsx"]);
  });
  it("dataSheetsOf: a summary sheet FIRST is skipped, anything else is data (a data sheet named like nothing special stays)", () => {
    const wb = new ExcelJS.Workbook();
    wb.addWorksheet("المنشورات");
    wb.addWorksheet("التعليقات");
    expect(dataSheetsOf(wb).map((s) => s.name)).toEqual(["المنشورات", "التعليقات"]);
    const old = new ExcelJS.Workbook();
    old.addWorksheet(SUMMARY_SHEET_AR);
    old.addWorksheet("المنشورات");
    expect(dataSheetsOf(old).map((s) => s.name)).toEqual(["المنشورات"]);
    expect(hasSummarySheet(new ExcelJS.Workbook())).toBe(false);
    expect(dataSheetsOf(new ExcelJS.Workbook())).toEqual([]);
  });
});

describe("5. the route keeps the charge order and does not read the xlsx for the PDF", () => {
  it("methodology route: the methodology comes from loadMissionMethodology; the route no longer opens the xlsx itself", async () => {
    const { readFileSync } = await import("node:fs");
    const route = readFileSync("src/app/api/jobs/[id]/methodology/route.ts", "utf8");
    expect(route).toContain("loadMissionMethodology(admin, mission)");
    expect(route).not.toContain("readWorkbookMethodology");
    expect(route).not.toContain("AGENT_BUCKET");
  });
  it("the xlsx builder is the only code that reads the summary sheet's methodology on the delivery path, and it does so BEFORE removing the sheet", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync("agent/src/workbook.ts", "utf8");
    expect(src.indexOf("methodologyOfWorkbook(wb)")).toBeGreaterThan(0);
    expect(src.indexOf("methodologyOfWorkbook(wb)")).toBeLessThan(src.indexOf("wb.removeWorksheet(summary.id)"));
  });
});

describe("6. the mission row hands the workbook's hash to the PDF source", () => {
  const row = (files: unknown[]) => ({ id: "msn_x", job_id: "job_x", status: "completed", delivered_units: 3, request_text: "منشورات", plan_public: { compiled: true, stages: [{ key: "posts", title_ar: "المنشورات", deliver: true }] }, files, created_at: "2026-12-05T10:00:00Z", updated_at: "2026-12-05T10:00:00Z" });
  it("the xlsx file entry's sha256 reaches the mission the route reads; an entry without one still gives a mission (the older delivery)", () => {
    const h = "a1".repeat(32);
    expect(methodologyMissionOf(row([{ name: "result.xlsx", path: "result/result.xlsx", kind: "xlsx", sha256: h }, { name: "result.csv", path: "result/result.csv", kind: "csv", sha256: "b".repeat(64) }]))?.xlsx).toMatchObject({ path: "result/result.xlsx", sha256: h });
    const old = methodologyMissionOf(row([{ name: "result.xlsx", path: "result/result.xlsx", kind: "xlsx" }]));
    expect(old).not.toBeNull();
    expect(old!.xlsx.sha256).toBeUndefined();
    expect(methodologyMissionOf(row([{ name: "result.xlsx", path: "result/result.xlsx", kind: "xlsx", sha256: 5 }]))!.xlsx.sha256).toBeUndefined();
  });
});

describe("7. no customer text says the Excel carries a summary or methodology sheet (the Excel holds data only)", () => {
  it("the «no saved data» answer no longer points at the first sheet; the chat answer about what an extraction gives says data only and a separate PDF; the card's e-mail body says data only", async () => {
    const { readFileSync } = await import("node:fs");
    const { methodologyNoDataAr } = await import("../src/lib/methodologyOffer");
    expect(methodologyNoDataAr()).not.toMatch(/الورقة الأولى|ملخص/);
    const chat = readFileSync("src/functions/shared/llmClient.ts", "utf8");
    expect(chat).not.toContain("وورقة المنهجية");
    expect(chat).toContain("فيه البيانات فقط");
    const { CUSTOMER_MESSAGE_PRESETS } = await import("../src/lib/customerMessage");
    const files = CUSTOMER_MESSAGE_PRESETS.map((p) => p.build({ name: "أحمد" })).find((m) => m.subject === "ملف نتائج طلبك من ديجر")!;
    expect(files.body).toContain("وفيه البيانات فقط");
    expect(files.body).not.toMatch(/ورقة الملخص|المنهجية/);
  });
});

import ExcelJS from "exceljs";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clearSavedResultColumnsCacheForTesting,
  columnChoicesAr,
  loadLatestResultColumns,
} from "../src/lib/server/savedResultColumns";
import { columnProfile, groupableKeys, loadLatestResultTable } from "../src/lib/server/resultTable";
import { AGENT_BUCKET, MISSION_TABLE } from "../src/lib/agentMission/constants";
import { DELIVERED_SHAPE_MAX_BYTES } from "../src/lib/agentMission/deliveredWorkbook";
import { fakeSupabase } from "./helpers/fakeSupabase";

async function makeWorkbook(sheets: Array<{ name: string; rows: Array<Array<string | number>> }>): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.addWorksheet("Summary");
  for (const s of sheets) {
    const ws = wb.addWorksheet(s.name);
    for (const r of s.rows) ws.addRow(r);
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}

function createFakeAdmin(opts: {
  jobs?: any[];
  missions?: any[];
  messages?: any[];
  files?: Record<string, Buffer | string>;
  storageError?: any;
  downloadDelayMs?: number;
}) {
  const supabase = fakeSupabase({
    tables: {
      jobs: opts.jobs ?? [],
      [MISSION_TABLE]: opts.missions ?? [],
      messages: opts.messages ?? [],
    },
  });
  const files = opts.files ?? {};
  let downloads = 0;
  return {
    downloads: () => downloads,
    from: (t: string) => supabase.from(t),
    storage: {
      from: (bucket: string) => ({
        download: async (path: string) => {
          downloads++;
          if (opts.downloadDelayMs) await new Promise((r) => setTimeout(r, opts.downloadDelayMs));
          if (opts.storageError) return { data: null, error: opts.storageError };
          const f = files[`${bucket}/${path}`];
          if (!f) return { data: null, error: { message: "not found", status: 404 } };
          return {
            data: {
              size: Buffer.isBuffer(f) ? f.length : Buffer.byteLength(String(f), "utf8"),
              text: async () => (Buffer.isBuffer(f) ? f.toString("utf8") : String(f)),
              arrayBuffer: async () =>
                Buffer.isBuffer(f)
                  ? f.buffer.slice(f.byteOffset, f.byteOffset + f.byteLength)
                  : Buffer.from(String(f)).buffer,
            },
            error: null,
          };
        },
      }),
    },
  };
}

describe("P2 / T2: savedResultColumns cache, timeout, size check, and structural groupable", () => {
  afterEach(() => {
    vi.useRealTimers();
    clearSavedResultColumnsCacheForTesting?.();
  });

  it("D2 memo: second loadLatestResultColumns for same job does zero storage read; never holds rows", async () => {
    const dataset = JSON.stringify({ rows: [{ company_name: "نيل", city: "القاهرة" }], metadata: {} });
    const admin = createFakeAdmin({
      jobs: [{ id: "job_c1", user_id: "u1", conversation_id: "c1", status: "completed" }],
      files: { "results/u1/job_c1/data.json": dataset },
    });
    const first = await loadLatestResultColumns(admin, { conversationId: "c1", userId: "u1" });
    const second = await loadLatestResultColumns(admin, { conversationId: "c1", userId: "u1" });
    expect(first).toEqual(second);
    expect("rows" in first).toBe(false);
    expect("sheet" in first).toBe(false);
    expect(admin.downloads()).toBe(1); // 1 download on first call, 0 on second
  });

  it("D2 memo expires after 5-minute TTL and evicts beyond 100 jobs", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-28T10:00:00Z"));
    const dataset = JSON.stringify({ rows: [{ company_name: "نيل", city: "القاهرة" }], metadata: {} });
    const admin = createFakeAdmin({
      jobs: [{ id: "job_ttl", user_id: "u1", conversation_id: "c_ttl", status: "completed" }],
      files: { "results/u1/job_ttl/data.json": dataset },
    });
    await loadLatestResultColumns(admin, { conversationId: "c_ttl", userId: "u1" });
    const afterFirst = admin.downloads();
    await loadLatestResultColumns(admin, { conversationId: "c_ttl", userId: "u1" });
    expect(admin.downloads()).toBe(afterFirst);

    vi.advanceTimersByTime(5 * 60 * 1000 + 1);
    await loadLatestResultColumns(admin, { conversationId: "c_ttl", userId: "u1" });
    expect(admin.downloads()).toBeGreaterThan(afterFirst);

    // 101 distinct jobs evicts the oldest
    clearSavedResultColumnsCacheForTesting();
    for (let i = 0; i < 101; i++) {
      const jobId = `job_cap_${i}`;
      const a = createFakeAdmin({
        jobs: [{ id: jobId, user_id: "u1", conversation_id: `c_${i}`, status: "completed" }],
        files: { [`results/u1/${jobId}/data.json`]: dataset },
      });
      await loadLatestResultColumns(a, { conversationId: `c_${i}`, userId: "u1" });
    }
    const checkFirst = createFakeAdmin({
      jobs: [{ id: "job_cap_0", user_id: "u1", conversation_id: "c_0", status: "completed" }],
      files: { "results/u1/job_cap_0/data.json": dataset },
    });
    await loadLatestResultColumns(checkFirst, { conversationId: "c_0", userId: "u1" });
    expect(checkFirst.downloads()).toBeGreaterThan(0);
  });

  it("SF4: storage errors and empty-by-failure are NEVER cached (subsequent call retries storage)", async () => {
    const failAdmin = createFakeAdmin({
      jobs: [{ id: "job_sf4", user_id: "u1", conversation_id: "c_sf4", status: "completed", charged_credits: 5, delivered_units: 1, endpoint_id: "agent-mission" }],
      missions: [{ id: "msn_sf4", user_id: "u1", job_id: "job_sf4", files: [{ name: "result.xlsx", path: "result/result.xlsx", kind: "xlsx" }] }],
      storageError: { message: "transient 500", status: 500 },
    });
    const res1 = await loadLatestResultColumns(failAdmin, { conversationId: "c_sf4", userId: "u1" });
    expect(res1.columns).toEqual([]);

    const wb = await makeWorkbook([{ name: "البيانات", rows: [["الاسم", "المدينة"], ["نيل", "القاهرة"]] }]);
    const recoveredAdmin = createFakeAdmin({
      jobs: [{ id: "job_sf4", user_id: "u1", conversation_id: "c_sf4", status: "completed", charged_credits: 5, delivered_units: 1, endpoint_id: "agent-mission" }],
      missions: [{ id: "msn_sf4", user_id: "u1", job_id: "job_sf4", files: [{ name: "result.xlsx", path: "result/result.xlsx", kind: "xlsx" }] }],
      files: { [`${AGENT_BUCKET}/msn_sf4/result/result.xlsx`]: wb },
    });
    const res2 = await loadLatestResultColumns(recoveredAdmin, { conversationId: "c_sf4", userId: "u1" });
    expect(res2.columns).toHaveLength(2);
    expect(res2.sheet).toEqual({ name: "البيانات", count: 1 });
  });

  it("SF5 + F2: rejects oversized data.json before JSON.parse; timed-out slow read fills memo once settled without caching transient errors", async () => {
    const huge = "{bad json" + "x".repeat(DELIVERED_SHAPE_MAX_BYTES + 10);
    const overAdmin = createFakeAdmin({
      jobs: [{ id: "job_huge", user_id: "u1", conversation_id: "c_huge", status: "completed" }],
      files: { "results/u1/job_huge/data.json": huge },
    });
    const rHuge = await loadLatestResultColumns(overAdmin, { conversationId: "c_huge", userId: "u1" });
    expect(rHuge).toEqual({ jobId: "job_huge", columns: [] });

    const dataset = JSON.stringify({ rows: [{ company_name: "نيل" }], metadata: {} });
    const slowAdmin = createFakeAdmin({
      jobs: [{ id: "job_slow", user_id: "u1", conversation_id: "c_slow", status: "completed" }],
      files: { "results/u1/job_slow/data.json": dataset },
      downloadDelayMs: 80,
    });
    const rSlow = await loadLatestResultColumns(slowAdmin, { conversationId: "c_slow", userId: "u1" }, { timeoutMs: 15 });
    expect(rSlow).toEqual({ jobId: null, columns: [] });

    // Late read finishes in background and fills the memo; next call hits cache with zero new storage read
    await new Promise((r) => setTimeout(r, 120));
    const dlBefore = slowAdmin.downloads();
    const rSlowAfter = await loadLatestResultColumns(slowAdmin, { conversationId: "c_slow", userId: "u1" });
    expect(rSlowAfter.jobId).toBe("job_slow");
    expect(rSlowAfter.columns.some((c) => c.key === "company_name")).toBe(true);
    expect(slowAdmin.downloads()).toBe(dlBefore);

    // SF4 preserved on timed-out transient error: never cached after late completion
    const slowErrAdmin = createFakeAdmin({
      jobs: [{ id: "job_slow_err", user_id: "u1", conversation_id: "c_slow_err", status: "completed", endpoint_id: "agent-mission" }],
      missions: [{ id: "msn_slow_err", user_id: "u1", job_id: "job_slow_err", files: [{ name: "result.xlsx", path: "result/result.xlsx", kind: "xlsx" }] }],
      storageError: { message: "transient 500", status: 500 },
      downloadDelayMs: 80,
    });
    const rErr = await loadLatestResultColumns(slowErrAdmin, { conversationId: "c_slow_err", userId: "u1" }, { timeoutMs: 15 });
    expect(rErr).toEqual({ jobId: null, columns: [] });
    await new Promise((r) => setTimeout(r, 120));
    const errDl = slowErrAdmin.downloads();
    await loadLatestResultColumns(slowErrAdmin, { conversationId: "c_slow_err", userId: "u1" });
    expect(slowErrAdmin.downloads()).toBeGreaterThan(errDl);
  });

  it("F2: two concurrent calls on same job do ONE storage download; timeoutMs=0 waits without timing out", async () => {
    const dataset = JSON.stringify({ rows: [{ company_name: "نيل", city: "القاهرة" }], metadata: {} });
    const concAdmin = createFakeAdmin({
      jobs: [{ id: "job_conc", user_id: "u1", conversation_id: "c_conc", status: "completed" }],
      files: { "results/u1/job_conc/data.json": dataset },
      downloadDelayMs: 60,
    });
    const [a, b] = await Promise.all([
      loadLatestResultColumns(concAdmin, { conversationId: "c_conc", userId: "u1" }),
      loadLatestResultColumns(concAdmin, { conversationId: "c_conc", userId: "u1" }),
    ]);
    expect(a.jobId).toBe("job_conc");
    expect(b).toEqual(a);
    expect(concAdmin.downloads()).toBe(1);

    clearSavedResultColumnsCacheForTesting();
    const slowAdmin = createFakeAdmin({
      jobs: [{ id: "job_no_to", user_id: "u1", conversation_id: "c_no_to", status: "completed" }],
      files: { "results/u1/job_no_to/data.json": dataset },
      downloadDelayMs: 60,
    });
    const res = await loadLatestResultColumns(slowAdmin, { conversationId: "c_no_to", userId: "u1" }, { timeoutMs: 0 });
    expect(res.jobId).toBe("job_no_to");
    expect(res.columns.length).toBeGreaterThan(0);
  });

  it("S7: agent file with col_1..col_5 (phone/email/url/id/city) offers ONLY city when groupable is passed; legacy keys unchanged without groupable", async () => {
    const bytes = await makeWorkbook([
      {
        name: "الشركات",
        rows: [
          ["الهاتف", "البريد", "الموقع", "المعرف", "المدينة"],
          ["+20 100 111 2222", "a@x.com", "https://a.com", "id_1", "القاهرة"],
          ["+20 100 333 4444", "b@x.com", "https://b.com", "id_2", "الجيزة"],
          ["+20 100 555 6666", "c@x.com", "https://c.com", "id_3", "القاهرة"],
          ["+20 100 777 8888", "d@x.com", "https://d.com", "id_4", "الجيزة"],
          ["+20 100 999 0000", "e@x.com", "https://e.com", "id_5", "الإسكندرية"],
        ],
      },
    ]);
    const admin = createFakeAdmin({
      jobs: [{ id: "job_s7", user_id: "u1", conversation_id: "c_s7", status: "completed", charged_credits: 5, delivered_units: 5, endpoint_id: "agent-mission" }],
      missions: [{ id: "msn_s7", user_id: "u1", job_id: "job_s7", files: [{ name: "result.xlsx", path: "result/result.xlsx", kind: "xlsx" }] }],
      files: { [`${AGENT_BUCKET}/msn_s7/result/result.xlsx`]: bytes },
    });
    const table = await loadLatestResultTable(admin, { conversationId: "c_s7", userId: "u1" });
    expect(table).not.toBeNull();
    const g = groupableKeys(columnProfile(table!));
    expect(columnChoicesAr(table!.columns, 8, true, [], g)).toEqual(["المدينة"]);
    // Without groupable, col_N has no key regex match so all 5 appear; legacy keys still filter by NOT_A_GROUPING_COLUMN
    expect(columnChoicesAr(table!.columns, 8, true)).toHaveLength(5);
    expect(
      columnChoicesAr(
        [
          { key: "phone", titleAr: "الهاتف" },
          { key: "work_email", titleAr: "البريد" },
          { key: "city", titleAr: "المدينة" },
        ],
        8,
        true,
      ),
    ).toEqual(["المدينة"]);
  });
});

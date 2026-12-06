import { SUMMARY_SHEET_AR } from "../src/lib/modelPlanner/missionWorkbook";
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
  wb.addWorksheet(SUMMARY_SHEET_AR);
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

  it("FIX1-N1 + G1-F: stale hung in-flight entry (>30s) is replaced; stale read settling late never deletes new entry so 3rd caller shares it", async () => {
    vi.useFakeTimers();
    const dataset = JSON.stringify({ rows: [{ company_name: "نيل", city: "القاهرة" }], metadata: {} });
    const pending: Array<{ resolve: (res: any) => void; reject: (err: any) => void }> = [];
    const supabase = fakeSupabase({
      tables: {
        jobs: [{ id: "job_inflight", user_id: "u1", conversation_id: "c_inf", status: "completed" }],
        [MISSION_TABLE]: [],
        messages: [],
      },
    });
    let downloads = 0;
    const deferredAdmin = {
      downloads: () => downloads,
      from: (t: string) => supabase.from(t),
      storage: {
        from: () => ({
          download: () =>
            new Promise((resolve, reject) => {
              downloads++;
              pending.push({ resolve, reject });
            }),
        }),
      },
    };
    const makeOkBlob = () => ({
      data: {
        size: Buffer.byteLength(dataset, "utf8"),
        text: async () => dataset,
        arrayBuffer: async () => Buffer.from(dataset).buffer,
      },
      error: null,
    });

    // Call 1 hangs (download #1 pending at t=0)
    const p1 = loadLatestResultColumns(deferredAdmin, { conversationId: "c_inf", userId: "u1" }, { timeoutMs: 0 });
    await vi.advanceTimersByTimeAsync(1);
    expect(downloads).toBe(1);

    // At t=31s (> 30s INFLIGHT_MAX_AGE_MS), Call 2 starts a NEW read (#2) and replaces entry1
    await vi.advanceTimersByTimeAsync(31_000);
    const p2 = loadLatestResultColumns(deferredAdmin, { conversationId: "c_inf", userId: "u1" }, { timeoutMs: 0 });
    await vi.advanceTimersByTimeAsync(1);
    expect(downloads).toBe(2);

    // Stale read #1 settles late (rejects without extra candidate-path downloads) while read #2 is STILL pending -> must NOT delete entry2!
    pending[0]!.reject(new Error("late timeout"));
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    // Call 3 joins while #2 is still pending -> MUST share #2 (downloads stays 2!)
    const p3 = loadLatestResultColumns(deferredAdmin, { conversationId: "c_inf", userId: "u1" }, { timeoutMs: 0 });
    await vi.advanceTimersByTimeAsync(1);
    expect(downloads).toBe(2);

    // Finish #2 with valid data -> both Call 2 and Call 3 receive columns
    pending[1]!.resolve(makeOkBlob());
    const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
    expect(r1.columns).toEqual([]);
    expect(r2.jobId).toBe("job_inflight");
    expect(r2.columns.some((c) => c.key === "company_name")).toBe(true);
    expect(r3).toEqual(r2);

    // Speculative caller (timeoutMs=15) at t>30s also skips a stale hung entry and starts a fresh read
    clearSavedResultColumnsCacheForTesting();
    let dlSpec = 0;
    const staleSpecAdmin = {
      from: (t: string) =>
        fakeSupabase({
          tables: { jobs: [{ id: "job_spec_stale", user_id: "u1", conversation_id: "c_spec", status: "completed" }], [MISSION_TABLE]: [], messages: [] },
        }).from(t),
      storage: { from: () => ({ download: () => { dlSpec++; return new Promise(() => {}); } }) },
    };
    const s1 = loadLatestResultColumns(staleSpecAdmin, { conversationId: "c_spec", userId: "u1" }, { timeoutMs: 15 });
    await vi.advanceTimersByTimeAsync(20);
    await s1;
    expect(dlSpec).toBe(1);
    await vi.advanceTimersByTimeAsync(31_000);
    const s2 = loadLatestResultColumns(staleSpecAdmin, { conversationId: "c_spec", userId: "u1" }, { timeoutMs: 15 });
    await vi.advanceTimersByTimeAsync(20);
    await s2;
    expect(dlSpec).toBe(2);
  });

  it("T6 + G1-S6: with timeoutMs=0, joining a hung entry waits <= 5s (not 30s) then N joiners share ONE fresh read", async () => {
    vi.useFakeTimers();
    const dataset = JSON.stringify({ rows: [{ company_name: "نيل", city: "القاهرة" }], metadata: {} });
    const supabase = fakeSupabase({
      tables: {
        jobs: [{ id: "job_g1g", user_id: "u1", conversation_id: "c_g1g", status: "completed" }],
        [MISSION_TABLE]: [],
        messages: [],
      },
    });
    let downloads = 0;
    const makeOk = () =>
      Promise.resolve({
        data: {
          size: Buffer.byteLength(dataset, "utf8"),
          text: async () => dataset,
          arrayBuffer: async () => Buffer.from(dataset).buffer,
        },
        error: null,
      });
    const hungAdmin = {
      downloads: () => downloads,
      from: (t: string) => supabase.from(t),
      storage: {
        from: () => ({
          download: () => {
            downloads++;
            if (downloads === 1) return new Promise(() => {}); // Hung permanently
            return makeOk();
          },
        }),
      },
    };

    // Call 1 starts hung download #1 at t=0 (speculative timeoutMs=15 returns empty quickly, entry remains)
    const p1 = loadLatestResultColumns(hungAdmin, { conversationId: "c_g1g", userId: "u1" }, { timeoutMs: 15 });
    await vi.advanceTimersByTimeAsync(20);
    const r1 = await p1;
    expect(r1).toEqual({ jobId: null, columns: [] });
    expect(downloads).toBe(1);

    // At t=20_000 (age ~ 20_015ms <= 30_000ms), N=3 shaping callers arrive together with timeoutMs=0
    await vi.advanceTimersByTimeAsync(20_000);
    let settledCount = 0;
    const joiners = [0, 1, 2].map(() =>
      loadLatestResultColumns(hungAdmin, { conversationId: "c_g1g", userId: "u1" }, { timeoutMs: 0 }).then((v) => {
        settledCount++;
        return v;
      }),
    );

    // At +4s: still waiting on #1, no second download yet
    await vi.advanceTimersByTimeAsync(4_000);
    expect(settledCount).toBe(0);
    expect(downloads).toBe(1);

    // At +5.1s: capped join wait expires, all 3 callers settle and share ONE fresh download (#2)
    await vi.advanceTimersByTimeAsync(1_100);
    expect(settledCount).toBe(3);
    expect(downloads).toBe(2);
    const results = await Promise.all(joiners);
    for (const res of results) {
      expect(res.jobId).toBe("job_g1g");
      expect(res.columns.some((c) => c.key === "company_name")).toBe(true);
    }

    // Fresh early-arrival test (caller arrives at t ~ 20ms, NOT waiting 30s)
    clearSavedResultColumnsCacheForTesting();
    downloads = 0;
    const early1 = loadLatestResultColumns(hungAdmin, { conversationId: "c_g1g", userId: "u1" }, { timeoutMs: 15 });
    await vi.advanceTimersByTimeAsync(20);
    await early1;
    expect(downloads).toBe(1);

    let earlySettled = false;
    const early2 = loadLatestResultColumns(hungAdmin, { conversationId: "c_g1g", userId: "u1" }, { timeoutMs: 0 }).then((v) => {
      earlySettled = true;
      return v;
    });
    await vi.advanceTimersByTimeAsync(4_000);
    expect(earlySettled).toBe(false);
    expect(downloads).toBe(1);
    await vi.advanceTimersByTimeAsync(1_100);
    expect(earlySettled).toBe(true);
    expect(downloads).toBe(2);
    expect((await early2).jobId).toBe("job_g1g");
  });
});

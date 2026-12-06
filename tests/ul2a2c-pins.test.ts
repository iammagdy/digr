import { SUMMARY_SHEET_AR } from "../src/lib/modelPlanner/missionWorkbook";
import { createHash } from "node:crypto";
import ExcelJS from "exceljs";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AGENT_BUCKET, MISSION_TABLE } from "../src/lib/agentMission/constants";
import { deliveredShapedCsv, deliveredShapedXlsx, readDeliveredTable } from "../src/lib/agentMission/deliveredTable";
import { readDeliveredWorkbook } from "../src/lib/agentMission/deliveredWorkbook";
import { PROVIDER_LABELS } from "../src/lib/agentMission/providerLabels";
import { applySpecToRows, encodeFileSpec } from "../src/lib/fileSpec";
import { NO_RELEASABLE_RESULT_AR } from "../src/lib/producedFormats";
import { parseCsv } from "../src/lib/server/excelFromCsv";
import { loadLatestResultTable } from "../src/lib/server/resultTable";
import { clearSavedResultColumnsCacheForTesting, loadLatestResultColumns } from "../src/lib/server/savedResultColumns";
import { fakeSupabase } from "./helpers/fakeSupabase";

const state = vi.hoisted(() => ({
  currentUser: "u_pin",
  job: {} as Record<string, unknown>,
  mission: {} as Record<string, unknown>,
  receipt: { data: null, error: null } as { data: unknown; error: unknown },
  objects: new Map<string, Buffer>(),
}));

vi.mock("@/lib/supabase/server", () => {
  const chain = (result: { data: unknown; error: unknown }) => {
    const query: any = {
      select: () => query,
      eq: () => query,
      order: () => query,
      limit: () => query,
      not: () => query,
      single: async () => result,
      maybeSingle: async () => result,
      then: (resolve: (val: any) => any) => Promise.resolve(result).then(resolve),
    };
    return query;
  };
  return {
    createServerSideClient: async () => ({
      auth: { getUser: async () => ({ data: { user: { id: state.currentUser, app_metadata: {} } } }) },
    }),
    createAdminClient: () => ({
      from: (table: string) => {
        if (table === "agent_delivery_receipts") return chain(state.receipt);
        if (table === "jobs") return chain({ data: state.job, error: null });
        if (table === "missions") return chain({ data: state.mission, error: null });
        return chain({ data: null, error: null });
      },
      storage: {
        from: (bucket: string) => ({
          download: async (path: string) => {
            const bytes = state.objects.get(`${bucket}/${path}`);
            return bytes ? { data: new Blob([new Uint8Array(bytes)]) } : { error: { status: 404, message: "not found" } };
          },
          upload: async (path: string, body: Buffer) => {
            if (Buffer.isBuffer(body)) state.objects.set(`${bucket}/${path}`, body);
            return { data: { path: "ok" }, error: null };
          },
          createSignedUrl: async (path: string) => ({ data: { signedUrl: `https://fixture.example/${path}` } }),
        }),
      },
    }),
  };
});

import { GET } from "../src/app/api/jobs/[id]/download/route";

async function makeWorkbook(rows: Array<Array<string | number>>): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.addWorksheet(SUMMARY_SHEET_AR);
  const ws = wb.addWorksheet("الشركات");
  for (const r of rows) ws.addRow(r);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

describe("P8 / T7: S8 security, scoping, zero-billable, and duplicate-row pins", () => {
  beforeEach(() => {
    clearSavedResultColumnsCacheForTesting();
    state.currentUser = "u_pin";
    state.objects.clear();
    state.receipt = { data: null, error: null };
  });

  it("(1) csvCell formula mark: shaped CSV cell AND header starting with «=» get leading apostrophe", async () => {
    const bytes = await makeWorkbook([
      ["=CMD()", "المدينة"],
      ["=SUM(A1)", "القاهرة"],
    ]);
    const table = await readDeliveredTable(bytes);
    if ("error" in table) throw new Error("read failed");
    const csv = (await deliveredShapedCsv(table, { version: 1, columns: ["col_1", "col_2"] })).toString("utf8");
    const parsed = parseCsv(csv);
    expect(parsed[0]![0]).toBe("'=CMD()");
    expect(parsed[1]![0]).toBe("'=SUM(A1)");
  });

  it("(2) provider-host removal: host URL in BOTH cell and header is stripped in shaped XLSX and CSV", async () => {
    const provider = PROVIDER_LABELS.find((p) => p.length >= 4)!;
    expect(provider).toBeTruthy();
    const hostUrl = `https://api.${provider}.com/v1/data`;
    const bytes = await makeWorkbook([
      [`اسم ${hostUrl}`, "المدينة"],
      [`شركة من ${hostUrl}`, "القاهرة"],
    ]);
    const table = await readDeliveredTable(bytes);
    if ("error" in table) throw new Error("read failed");

    const csv = (await deliveredShapedCsv(table, { version: 1, columns: ["col_1", "col_2"] })).toString("utf8");
    expect(csv.toLowerCase()).not.toContain(provider.toLowerCase());
    const parsedCsv = parseCsv(csv);
    expect(parsedCsv[0]![0]).toBe("اسم");
    expect(parsedCsv[1]![0]).toBe("شركة من");

    const xlsxBuf = await deliveredShapedXlsx(table, { version: 1, columns: ["col_1", "col_2"] });
    const outWb = new ExcelJS.Workbook();
    await outWb.xlsx.load(xlsxBuf as unknown as ArrayBuffer);
    const ws = outWb.worksheets[0]!;
    expect(String(ws.getRow(1).getCell(1).value)).toBe("اسم");
    expect(String(ws.getRow(2).getCell(1).value)).toBe("شركة من");
    expect(JSON.stringify(ws.getRow(1).values).toLowerCase()).not.toContain(provider.toLowerCase());
    expect(JSON.stringify(ws.getRow(2).values).toLowerCase()).not.toContain(provider.toLowerCase());
  });

  it("(3) zero billable rows: failed/0-charged job → /download?spec= returns 409 NO_RELEASABLE_RESULT_AR; receipt path unchanged; latestDeliveredJob ignores it", async () => {
    const bytes = await makeWorkbook([["الاسم", "المدينة"], ["شركة", "القاهرة"]]);
    const sha = createHash("sha256").update(bytes).digest("hex");
    const jobId = "job_zero_bill";
    const missionId = "msn_zero_bill";

    state.job = { id: jobId, user_id: "u_pin", endpoint_id: "agent-mission", status: "failed", charged_credits: 0, delivered_units: 1 };
    state.mission = { id: missionId, user_id: "u_pin", job_id: jobId, files: [{ name: "result.xlsx", path: "result/result.xlsx", kind: "xlsx", sha256: sha }], delivered_units: 1 };
    state.objects.set(`${AGENT_BUCKET}/${missionId}/result/result.xlsx`, bytes);
    const receiptPath = `u_pin/${jobId}/sealed/${sha}/result.xlsx`;
    state.objects.set(`results/${receiptPath}`, bytes);
    state.receipt = {
      error: null,
      data: { mission_id: missionId, user_id: "u_pin", physical_units: 1, xlsx_sha: sha, xlsx_path: receiptPath, binding: { files: [{ kind: "xlsx", name: "result.xlsx" }] } },
    };

    const specParam = encodeFileSpec({ version: 1, columns: ["col_1"] });
    const shapedRes = await GET(new NextRequest(`https://diger.test/api/jobs/${jobId}/download?spec=${specParam}`), { params: Promise.resolve({ id: jobId }) });
    expect(shapedRes.status).toBe(409);
    expect(await shapedRes.json()).toEqual({ success: false, error: NO_RELEASABLE_RESULT_AR });

    // Original receipt download (no spec) unchanged
    const origRes = await GET(new NextRequest(`https://diger.test/api/jobs/${jobId}/download`), { params: Promise.resolve({ id: jobId }) });
    expect(origRes.status).toBe(200);

    // latestDeliveredJob ignores failed job -> no columns
    const supabase = fakeSupabase({
      tables: {
        messages: [{ id: "m1", conversation_id: "c_zero", user_id: "u_pin", created_at: "2026-11-28T10:00:00Z", plan: { agentMissionId: missionId } }],
        missions: [state.mission],
        jobs: [{ ...state.job, conversation_id: "c_zero" }],
      },
    });
    expect(await loadLatestResultColumns(supabase, { conversationId: "c_zero", userId: "u_pin" })).toEqual({ jobId: null, columns: [] });
  });

  it("(4) #722-G2-N2: missing column spec → 400; valid Arabic-title spec is rewritten to col_N and builds matching file", async () => {
    const bytes = await makeWorkbook([
      ["اسم الشركة", "المدينة"],
      ["نيل", "القاهرة"],
      ["دلتا", "الجيزة"],
    ]);
    const sha = createHash("sha256").update(bytes).digest("hex");
    const jobId = "job_n2";
    const missionId = "msn_n2";
    state.job = { id: jobId, user_id: "u_pin", endpoint_id: "agent-mission", status: "completed", charged_credits: 5, delivered_units: 2 };
    state.mission = { id: missionId, user_id: "u_pin", job_id: jobId, files: [{ name: "result.xlsx", path: "result/result.xlsx", kind: "xlsx", sha256: sha }], delivered_units: 2 };
    state.objects.set(`${AGENT_BUCKET}/${missionId}/result/result.xlsx`, bytes);

    const badSpec = encodeFileSpec({ version: 1, filters: [{ column: "المحافظة", op: "equals", value: "القاهرة" }] });
    const badRes = await GET(new NextRequest(`https://diger.test/api/jobs/${jobId}/download?spec=${badSpec}`), { params: Promise.resolve({ id: jobId }) });
    expect(badRes.status).toBe(400);

    const goodSpec = encodeFileSpec({ version: 1, columns: ["المدينة"], filters: [{ column: "المدينة", op: "equals", value: "القاهرة" }] });
    const okRes = await GET(new NextRequest(`https://diger.test/api/jobs/${jobId}/download?format=csv&spec=${goodSpec}`), { params: Promise.resolve({ id: jobId }) });
    expect(okRes.status).toBe(200);
    const parsed = parseCsv(Buffer.from(await okRes.arrayBuffer()).toString("utf8"));
    expect(parsed).toEqual([["المدينة"], ["القاهرة"]]);
  });

  it("(5) #722-G2-N3 & (6) add-on marker: fakeSupabase honours .eq('user_id') and excludes add-on missions", async () => {
    const bytes = await makeWorkbook([["اسم الشركة"], ["ألفا"]]);
    const sha = createHash("sha256").update(bytes).digest("hex");
    const job = { id: "job_owner", user_id: "owner_1", conversation_id: "c_own", endpoint_id: "agent-mission", status: "completed", charged_credits: 5, delivered_units: 1 };
    const mission = { id: "msn_owner", user_id: "owner_1", job_id: "job_owner", files: [{ name: "result.xlsx", path: "result/result.xlsx", kind: "xlsx", sha256: sha }], delivered_units: 1 };
    const addonMission = { id: "msn_addon", user_id: "owner_1", job_id: "job_addon", plan: { addon: { kind: "review" } }, files: [{ name: "result.xlsx", path: "result/result.xlsx", kind: "xlsx", sha256: sha }], delivered_units: 1 };

    const supabase = fakeSupabase({
      tables: {
        messages: [{ id: "m1", conversation_id: "c_own", user_id: "owner_1", created_at: "2026-11-28T10:00:00Z", plan: { agentMissionId: "msn_owner" } }],
        missions: [mission, addonMission],
        jobs: [job, { ...job, id: "job_addon" }],
      },
    });
    const admin = {
      from: (t: string) => supabase.from(t),
      storage: {
        from: () => ({
          download: async () => ({
            data: { size: bytes.length, text: async () => "", arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) },
            error: null,
          }),
        }),
      },
    };

    // Another user cannot read owner's table or workbook
    expect(await loadLatestResultTable(admin, { conversationId: "c_own", userId: "intruder_2" })).toBeNull();
    expect(await readDeliveredWorkbook(admin, { job: { ...job, user_id: "intruder_2" } })).toEqual({ ok: false, reason: "not_found" });

    // Owner succeeds on regular mission, add-on mission -> not_found
    const ownerTable = await loadLatestResultTable(admin, { conversationId: "c_own", userId: "owner_1" });
    expect(ownerTable).not.toBeNull();
    expect(await readDeliveredWorkbook(admin, { job: { ...job, id: "job_addon" } })).toEqual({ ok: false, reason: "not_found" });
  });

  it("(7) two IDENTICAL data rows survive shaping (kills dedupe-rows mutant)", async () => {
    const bytes = await makeWorkbook([
      ["اسم الشركة", "المدينة"],
      ["نيل", "القاهرة"],
      ["نيل", "القاهرة"],
    ]);
    const table = await readDeliveredTable(bytes);
    if ("error" in table) throw new Error("read failed");
    const csv = parseCsv((await deliveredShapedCsv(table, { version: 1, columns: ["col_1", "col_2"] })).toString("utf8"));
    expect(csv).toHaveLength(3); // header + 2 identical rows

    const xlsxBuf = await deliveredShapedXlsx(table, { version: 1, columns: ["col_1", "col_2"] });
    const outWb = new ExcelJS.Workbook();
    await outWb.xlsx.load(xlsxBuf as unknown as ArrayBuffer);
    expect(outWb.worksheets[0]!.rowCount).toBe(3);
  });

  it("(8) G2-N2 legacy company-job contains parity: loadLatestResultTable + applySpecToRows equals /download CSV", async () => {
    const payload = {
      metadata: { entityType: "companies", title: "شركات" },
      rows: [
        { company_name: "ألفا", city: "القاهرة الجديدة" },
        { company_name: "بيتا", city: "الجيزة" },
        { company_name: "دلتا", city: "القاهرة" },
      ],
    };
    const jobId = "job_g2n2_company";
    state.job = { id: jobId, user_id: "u_pin", endpoint_id: "icypeas.companies.search", platform: "companies", status: "completed", charged_credits: 5, delivered_units: 3 };
    state.mission = {};
    state.objects.set(`results/u_pin/${jobId}/data.json`, Buffer.from(JSON.stringify(payload), "utf8"));

    const supabase = fakeSupabase({
      tables: {
        jobs: [{ ...state.job, conversation_id: "c_g2n2" }],
        messages: [],
        missions: [],
      },
    });
    const admin = {
      from: (t: string) => supabase.from(t),
      storage: {
        from: (bucket: string) => ({
          download: async (path: string) => {
            const buf = state.objects.get(`${bucket}/${path}`);
            if (!buf) return { data: null, error: { message: "not found", status: 404 } };
            return { data: { size: buf.length, text: async () => buf.toString("utf8"), arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) }, error: null };
          },
        }),
      },
    };
    const table = await loadLatestResultTable(admin, { conversationId: "c_g2n2", userId: "u_pin" });
    expect(table).not.toBeNull();
    const spec = { version: 1 as const, columns: ["company_name", "city"], filters: [{ column: "city", op: "contains" as const, value: "القاهرة" }] };
    const chatRows = applySpecToRows(table!.rows, spec);
    expect(chatRows).toHaveLength(2);

    const specParam = encodeFileSpec(spec);
    vi.stubGlobal("fetch", async (url: unknown) => {
      const u = String(url);
      const path = u.replace(/^https:\/\/fixture\.example\//, "");
      const buf = state.objects.get(`results/${path}`);
      if (!buf) return new Response("not found", { status: 404 });
      return new Response(new Uint8Array(buf), { status: 200 });
    });
    try {
      const dlRes = await GET(new NextRequest(`https://diger.test/api/jobs/${jobId}/download?stream=1&spec=${specParam}`), { params: Promise.resolve({ id: jobId }) });
      expect(dlRes.status).toBe(200);
      const outWb = new ExcelJS.Workbook();
      await outWb.xlsx.load(await dlRes.arrayBuffer());
      const ws = outWb.worksheets[0]!;
      expect(ws.rowCount).toBe(chatRows.length + 1);
      const col1 = Array.from({ length: ws.rowCount - 1 }, (_, i) => String(ws.getRow(i + 2).getCell(1).value));
      expect(col1).toEqual(["ألفا", "دلتا"]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

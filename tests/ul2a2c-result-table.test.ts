import { SUMMARY_SHEET_AR } from "../src/lib/modelPlanner/missionWorkbook";
import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import {
  RESULT_VALUES_MAX_PER_COLUMN,
  RESULT_VALUES_MAX_ROWS,
  columnProfile,
  distinctValues,
  groupableKeys,
  loadLatestResultTable,
  sampleValues,
  tableMatchesColumns,
  valueForm,
} from "../src/lib/server/resultTable";
import { shapedPayload } from "../src/functions/shared/fileGenerators";
import { sanitizeResultColumns } from "../src/lib/shapeTurn";
import { AGENT_BUCKET, MISSION_TABLE } from "../src/lib/agentMission/constants";
import { applySpecToRows, validateFileSpec } from "../src/lib/fileSpec";
import { DELIVERED_SHAPE_MAX_BYTES } from "../src/lib/agentMission/deliveredWorkbook";
import { fakeSupabase } from "./helpers/fakeSupabase";

function createFakeAdmin(opts: {
  jobs?: any[];
  missions?: any[];
  messages?: any[];
  files?: Record<string, Buffer | string>;
  storageError?: any;
}) {
  const supabase = fakeSupabase({
    tables: {
      jobs: opts.jobs ?? [],
      [MISSION_TABLE]: opts.missions ?? [],
      messages: opts.messages ?? [],
    },
  });
  const files = opts.files ?? {};
  return {
    from: (t: string) => supabase.from(t),
    storage: {
      from: (bucket: string) => ({
        download: async (path: string) => {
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

async function makeWorkbook(sheets: Array<{ name: string; rows: Array<Array<string | number>> }>): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.addWorksheet(SUMMARY_SHEET_AR);
  for (const s of sheets) {
    const ws = wb.addWorksheet(s.name);
    for (const r of s.rows) ws.addRow(r);
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}

describe("P1 / T1: resultTable", () => {
  it("valueForm detects url, email, number (incl. phone shapes), and text by string shape only", () => {
    expect(valueForm("https://diger.tech/path")).toBe("url");
    expect(valueForm("HTTP://example.com")).toBe("url");
    expect(valueForm("info@nile.example")).toBe("email");
    expect(valueForm("user@sub.domain.org")).toBe("email");
    expect(valueForm("+20 100 123 4567")).toBe("number");
    expect(valueForm("(02) 2345-6789")).toBe("number");
    expect(valueForm(42)).toBe("number");
    expect(valueForm("125")).toBe("number");
    expect(valueForm("١٢٣٤٥٦٧")).toBe("number");
    expect(valueForm("القاهرة")).toBe("text");
    expect(valueForm("شركة النيل للطاقة")).toBe("text");
    expect(valueForm("not an email @ here")).toBe("text");
    expect(valueForm("ext 1234567")).toBe("text");
  });

  it("groupableKeys keeps text columns with 2..maxSheets distinct values and <= ceil(0.8 * nonEmpty)", () => {
    const profile = columnProfile({
      columns: [
        { key: "city", titleAr: "المدينة" },
        { key: "phone", titleAr: "الهاتف" },
        { key: "email", titleAr: "البريد" },
        { key: "website", titleAr: "الموقع" },
        { key: "uid", titleAr: "المعرف" },
        { key: "single", titleAr: "ثابت" },
        { key: "_internal", titleAr: "داخلي" },
      ],
      rows: [
        { city: "القاهرة", phone: "+20 100 111 2222", email: "a@x.com", website: "https://a.com", uid: "u1", single: "مصر", _internal: "x" },
        { city: "الجيزة", phone: "+20 100 333 4444", email: "b@x.com", website: "https://b.com", uid: "u2", single: "مصر", _internal: "y" },
        { city: "القاهرة", phone: "+20 100 111 2222", email: "a@x.com", website: "https://a.com", uid: "u3", single: "مصر", _internal: "x" },
        { city: "الجيزة", phone: "+20 100 333 4444", email: "b@x.com", website: "https://b.com", uid: "u4", single: "مصر", _internal: "y" },
        { city: "الإسكندرية", phone: "+20 100 555 6666", email: "c@x.com", website: "https://c.com", uid: "u5", single: "مصر", _internal: "z" },
      ],
    });
    const keys = groupableKeys(profile);
    expect(keys.has("city")).toBe(true);
    expect(keys.has("phone")).toBe(false);
    expect(keys.has("email")).toBe(false);
    expect(keys.has("website")).toBe(false);
    expect(keys.has("uid")).toBe(false);
    expect(keys.has("single")).toBe(false);
    expect(keys.has("_internal")).toBe(false);
  });

  it("sampleValues excludes internal, email, url, number/phone, and long-text columns (SF8), cleans control chars/«» (SF9), orders by frequency", () => {
    const table = {
      jobId: "j1",
      sheet: null,
      columns: [
        { key: "city", titleAr: "المدينة" },
        { key: "email", titleAr: "البريد" },
        { key: "phone", titleAr: "الهاتف" },
        { key: "url", titleAr: "الرابط" },
        { key: "desc", titleAr: "الوصف" },
        { key: "_relevance_reason", titleAr: "سبب" },
      ],
      rows: [
        { city: "القاهرة\n  الجديدة «١»\u0007", email: "a@b.com", phone: "+20 100 000 0001", url: "https://a.example", desc: "وصف ".repeat(30), _relevance_reason: "سبب سري" },
        { city: "الجيزة", email: "b@b.com", phone: "+20 100 000 0002", url: "https://b.example", desc: "تفصيل ".repeat(30), _relevance_reason: "سبب سري ٢" },
        { city: "الجيزة", email: "c@b.com", phone: "+20 100 000 0003", url: "https://c.example", desc: "معلومة ".repeat(30), _relevance_reason: "سبب سري ٣" },
      ],
    };
    const samples = sampleValues(table);
    expect(samples.city).toEqual(["الجيزة", "القاهرة الجديدة ١"]);
    expect(samples.email).toBeUndefined();
    expect(samples.phone).toBeUndefined();
    expect(samples.url).toBeUndefined();
    expect(samples.desc).toBeDefined();
    expect(samples.desc!.length).toBeLessThanOrEqual(2);
    for (const s of samples.desc!) {
      expect(s.length).toBeLessThanOrEqual(31);
      expect(s.endsWith("…")).toBe(true);
      expect(/[\u0000-\u001f\u007f«»]/.test(s)).toBe(false);
    }
    expect(samples._relevance_reason).toBeUndefined();
  });

  it("distinctValues skips internal columns and obeys caps", () => {
    const rows = Array.from({ length: RESULT_VALUES_MAX_PER_COLUMN + 50 }, (_, i) => ({
      city: `مدينة_${i}`,
      _internal: `سر_${i}`,
    }));
    const vals = distinctValues({
      columns: [
        { key: "city", titleAr: "المدينة" },
        { key: "_internal", titleAr: "داخلي" },
      ],
      rows,
    });
    expect(vals._internal).toBeUndefined();
    expect(vals.city).toHaveLength(RESULT_VALUES_MAX_PER_COLUMN);
  });

  it("tableMatchesColumns uses subset match on sanitized keys (SF7)", () => {
    const table = {
      jobId: "j1",
      sheet: null,
      columns: [
        { key: "company_name", titleAr: "اسم الشركة" },
        { key: "city", titleAr: "المدينة" },
        { key: "bad key!", titleAr: "عمود غير قياسي" },
      ],
      rows: [],
    };
    const pageSent = sanitizeResultColumns([
      { key: "company_name", titleAr: "اسم الشركة" },
      { key: "city", titleAr: "المدينة" },
      { key: "bad key!", titleAr: "عمود غير قياسي" },
    ]);
    expect(pageSent).toHaveLength(2);
    expect(tableMatchesColumns(table, pageSent)).toBe(true);
    expect(tableMatchesColumns(table, [{ key: "other_job_col", titleAr: "آخر" }])).toBe(false);
    expect(tableMatchesColumns(table, [])).toBe(false);
  });

  it("SF6 legacy parity: loadLatestResultTable rows/columns match download shapedPayload for company & socialKind jobs", async () => {
    const socialPayload = {
      rows: [
        { text: "تعليق أول عن القاهرة", username: "ahmed", likes_count: 10 },
        { text: "تعليق ثان عن الجيزة", username: "sara", likes_count: 5 },
      ],
      metadata: { title: "تعليقات تيك توك" },
    };
    const job = {
      id: "job_soc_1",
      user_id: "u1",
      conversation_id: "c1",
      status: "completed",
      endpoint_id: "tikhub.tiktok.comments",
      template_slug: "tiktok-comments",
      platform: "tiktok",
    };
    const admin = createFakeAdmin({
      jobs: [job],
      files: { "results/u1/job_soc_1/data.json": JSON.stringify(socialPayload) },
    });
    const table = await loadLatestResultTable(admin, { conversationId: "c1", userId: "u1" });
    expect(table).not.toBeNull();
    expect(table!.sheet).toBeNull();

    const dlPayload = JSON.parse(JSON.stringify(socialPayload));
    dlPayload.metadata.template = job.template_slug;
    dlPayload.metadata.socialKind = "comments";
    const check = validateFileSpec({ filters: [{ column: table!.columns[0].titleAr, op: "not_empty" }] }, table!.columns);
    expect(check.ok).toBe(true);
    if (!check.ok) return;
    const chatMatched = applySpecToRows(table!.rows, check.spec);
    const downloadBuilt = shapedPayload(dlPayload, check.spec);
    expect(chatMatched).toHaveLength(downloadBuilt.rows.length);
  });

  it("returns null when legacy payload exceeds 15 MB before parse or exceeds 20,000 rows", async () => {
    const overBytes = "x".repeat(DELIVERED_SHAPE_MAX_BYTES + 10);
    const adminOverBytes = createFakeAdmin({
      jobs: [{ id: "job_big_bytes", user_id: "u1", conversation_id: "c1", status: "completed" }],
      files: { "results/u1/job_big_bytes/data.json": overBytes },
    });
    expect(await loadLatestResultTable(adminOverBytes, { conversationId: "c1", userId: "u1" })).toBeNull();

    const manyRows = Array.from({ length: RESULT_VALUES_MAX_ROWS + 1 }, (_, i) => ({ company_name: `شركة ${i}` }));
    const adminOverRows = createFakeAdmin({
      jobs: [{ id: "job_big_rows", user_id: "u1", conversation_id: "c1", status: "completed" }],
      files: { "results/u1/job_big_rows/data.json": JSON.stringify({ rows: manyRows, metadata: {} }) },
    });
    expect(await loadLatestResultTable(adminOverRows, { conversationId: "c1", userId: "u1" })).toBeNull();
  });

  it("loads agent workbook table with sheet metadata and enforces user scoping", async () => {
    const bytes = await makeWorkbook([
      { name: "الفيديوهات", rows: [["العنوان", "المدينة"], ["فيديو ١", "القاهرة"], ["فيديو ٢", "الجيزة"]] },
      { name: "التعليقات", rows: [["التعليق"], ["جميل"]] },
    ]);
    const admin = createFakeAdmin({
      jobs: [{ id: "job_a1", user_id: "u1", conversation_id: "c1", status: "completed", charged_credits: 5, delivered_units: 2, endpoint_id: "agent-mission" }],
      missions: [{ id: "msn_a1", user_id: "u1", job_id: "job_a1", files: [{ name: "result.xlsx", path: "result/result.xlsx", kind: "xlsx" }], delivered_units: 2 }],
      files: { [`${AGENT_BUCKET}/msn_a1/result/result.xlsx`]: bytes },
    });
    const mine = await loadLatestResultTable(admin, { conversationId: "c1", userId: "u1" });
    expect(mine).not.toBeNull();
    expect(mine!.sheet).toEqual({ name: "الفيديوهات", count: 2 });
    expect(mine!.rows).toHaveLength(2);
    expect(await loadLatestResultTable(admin, { conversationId: "c1", userId: "other_user" })).toBeNull();
  });
});

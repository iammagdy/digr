import { readFileSync } from "node:fs";
import ExcelJS from "exceljs";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fileNameFromDisposition } from "../src/lib/downloadName";
import { methodologyChargeId, METHODOLOGY_POINTS } from "../src/lib/methodologyOffer";
import { createHash } from "node:crypto";
import { replayMission } from "./helpers/missionReplay";
import { FB20, MISSIONS } from "./helpers/round14Missions";
import { readWorkbookMethodology } from "../src/lib/agentMission/methodology/readWorkbook";
import { storedMethodologyOf, storedMethodologyPath } from "../src/lib/agentMission/methodology/stored";
import { pdfDrawnText } from "./helpers/pdfText";

/**
 * ROUND 21, item 3 (the purchase): the EXISTING route `/api/jobs/<jobId>/methodology` and the EXISTING ledger row `chg_meth_<jobId>` serve a delivered compiled mission. Price 50 points; ONE charge per mission; the re-download is free; a failure before the charge never charges; a page that showed another price is refused;
 * the file is served by the site under its own Arabic name (`Content-Disposition` with `filename*`). The database, storage and the purchase function are an in-memory fake that behaves as the real ones do (the real RPC refuses an unaffordable charge and an existing id).
 */
const world = vi.hoisted(() => ({
  user: "u1",
  job: null as null | Record<string, unknown>,
  mission: null as null | Record<string, unknown>,
  ledger: [] as Array<{ id: string; user_id: string; delta: number }>,
  balance: 1000,
  agentFiles: {} as Record<string, Buffer>,
  agentFail: null as null | ((path: string) => unknown),
  uploads: [] as Array<{ bucket: string; path: string; body: Buffer }>,
  removed: [] as string[],
  signed: [] as Array<{ bucket: string; path: string; download?: string }>,
  rpc: [] as Array<{ name: string; args: Record<string, unknown>; uploadsSoFar: number }>,
  stored: {} as Record<string, Buffer>,
}));

vi.mock("../src/lib/supabase/server", () => {
  const rowsOf = (table: string): Array<Record<string, unknown>> => (table === "jobs" ? (world.job ? [world.job] : []) : table === "missions" ? (world.mission ? [world.mission] : []) : table === "credit_ledger" ? (world.ledger as unknown as Array<Record<string, unknown>>) : []);
  const from = (table: string) => {
    const filters: Array<(r: Record<string, unknown>) => boolean> = [];
    const run = () => rowsOf(table).filter((r) => filters.every((f) => f(r)));
    const c: Record<string, unknown> = {
      select: () => c,
      eq: (col: string, v: unknown) => { filters.push((r) => r[col] === v); return c; },
      in: (col: string, vs: unknown[]) => { filters.push((r) => vs.includes(r[col])); return c; },
      gt: () => c, order: () => c, limit: () => c,
      maybeSingle: async () => ({ data: run()[0] ?? null, error: null }),
      single: async () => { const r = run()[0]; return r ? { data: r, error: null } : { data: null, error: { message: "not found" } }; },
      then: (resolve: (v: unknown) => unknown) => resolve({ data: run(), error: null }),
    };
    return c;
  };
  const storage = {
    from: (bucket: string) => ({
      download: async (path: string) => (bucket === "agent-missions" ? (world.agentFail?.(path) ? { data: null, error: world.agentFail(path) } : world.agentFiles[path] ? { data: new Blob([new Uint8Array(world.agentFiles[path])]), error: null } : { data: null, error: { status: 404, message: "Object not found" } }) : world.stored[`${bucket}/${path}`] ? { data: new Blob([new Uint8Array(world.stored[`${bucket}/${path}`])]), error: null } : { data: null, error: { message: "not found" } }),
      upload: async (path: string, body: Buffer) => { world.uploads.push({ bucket, path, body }); world.stored[`${bucket}/${path}`] = Buffer.from(body); return { error: null }; },
      remove: async (paths: string[]) => { world.removed.push(...paths); for (const p of paths) delete world.stored[`${bucket}/${p}`]; return { error: null }; },
      createSignedUrl: async (path: string, _ttl: number, o?: { download?: string }) => { world.signed.push({ bucket, path, download: o?.download }); return { data: { signedUrl: `https://signed.example/${bucket}/${path}` }, error: null }; },
    }),
  };
  const rpc = async (name: string, args: Record<string, unknown>) => {
    world.rpc.push({ name, args, uploadsSoFar: world.uploads.length });
    if (name !== "purchase_methodology_atomic") return { data: null, error: null };
    const id = `chg_meth_${args.p_job_id}`;
    if (world.ledger.some((r) => r.id === id)) return { data: { success: true, already_purchased: true, balance: world.balance, charged: 0 }, error: null };
    if (world.balance < Number(args.p_amount)) return { data: { success: false, error: "insufficient_balance", balance: world.balance }, error: null };
    world.ledger.push({ id, user_id: String(args.p_user_id), delta: -Number(args.p_amount) });
    world.balance -= Number(args.p_amount);
    return { data: { success: true, already_purchased: false, balance: world.balance, charged: Number(args.p_amount) }, error: null };
  };
  return {
    createServerSideClient: vi.fn(async () => ({ auth: { getUser: vi.fn(async () => ({ data: { user: { id: world.user, app_metadata: {}, user_metadata: {} } }, error: null })) } })),
    createAdminClient: vi.fn(() => ({ from, storage, rpc })),
  };
});

import { GET, POST } from "../src/app/api/jobs/[id]/methodology/route";
import { setMethodologyPurchaseOpenForTests } from "../src/lib/methodologyOffer";
import { afterAll as afterAllPurchaseOpen } from "vitest";
// DT-20261206-launch-safety-1: this file pins the methodology PURCHASE flow, so it runs with the purchase switch open (the switch itself is closed in production)
setMethodologyPurchaseOpenForTests(true);
afterAllPurchaseOpen(() => setMethodologyPurchaseOpenForTests(null));

const JOB = "job_m21_1";
const TITLE = "تعليقات منشورات قناة العربية - ٨ - ٤ نوفمبر ٢٠٢٦";
const MISSION_ROW = { id: "msn_aaaaaaaaaaaaaaaaaaaa", user_id: "u1", status: "completed", job_id: JOB, delivered_units: 10, request_text: "هات منشورين من صفحة قناة العربية", plan_public: { compiled: true }, files: [{ name: "result.xlsx", path: "result/result.xlsx", kind: "xlsx", download_name: `${TITLE}.xlsx` }] };
const call = (method: "POST" | "GET", body?: unknown, query = "") => {
  const req = new NextRequest(`http://localhost/api/jobs/${JOB}/methodology${query}`, { method, headers: { "Content-Type": "application/json", Authorization: "Bearer t" }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const ctx = { params: Promise.resolve({ id: JOB }) };
  return method === "POST" ? POST(req, ctx) : GET(req, ctx);
};
const buy = () => call("POST", { confirmed: true, expectedPoints: METHODOLOGY_POINTS });
/**
 * DT-20261206-excel-data-only (D-0499) at the ROUTE: the customer's Excel holds data only, so the one-page methodology PDF is bought and built from the methodology the worker stored beside the delivered file; an older delivery (summary sheet in its xlsx, nothing stored)
 * still gets the same PDF. The charge order of the route is the one of #788 (tests/dt-20261206-meth-route-charge.test.ts pins it): every refusal here charges nothing. Synthetic fixtures; the storage, ledger and purchase function are the in-memory fake of round 21.
 */
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
let oldXlsx: Buffer;
let dataOnly: Buffer;
let stored: string;
let oldText: string[];
const setFiles = (xlsx: Buffer, withHash: boolean, sidecar?: string) => {
  world.agentFiles = { [`${MISSION_ROW.id}/result/result.xlsx`]: xlsx, ...(sidecar !== undefined ? { [`${MISSION_ROW.id}/${storedMethodologyPath(sha(xlsx))}`]: Buffer.from(sidecar) } : {}) };
  world.mission = { ...MISSION_ROW, files: [{ name: "result.xlsx", path: "result/result.xlsx", kind: "xlsx", download_name: `${TITLE}.xlsx`, ...(withHash ? { sha256: sha(xlsx) } : {}) }] };
};
const keyed = () => undefined;

beforeAll(async () => {
  const input = MISSIONS.find((m) => m.id === FB20)!.input;
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(input.readAt));
  oldXlsx = (await replayMission(input)).built.xlsx; // the test helper keeps the summary sheet: the OLDER shape
  vi.useRealTimers();
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(oldXlsx as never);
  expect(wb.worksheets[0].name).toBe("ملخص المهمة");
  const methodology = (await readWorkbookMethodology(oldXlsx))!;
  wb.removeWorksheet(wb.worksheets[0].id);
  dataOnly = Buffer.from(await wb.xlsx.writeBuffer());
  stored = JSON.stringify(storedMethodologyOf(sha(dataOnly), methodology));
}, 300_000);
afterAll(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

beforeEach(() => {
  world.user = "u1";
  world.job = { id: JOB, user_id: "u1", status: "completed", created_at: "2026-11-04T07:10:14Z" };
  world.ledger = [];
  world.balance = 1000;
  world.uploads = [];
  world.removed = [];
  world.signed = [];
  world.rpc = [];
  world.stored = {};
  world.agentFail = null;
});

describe("the PDF of a data-only delivery is built from the stored methodology (must-pass)", () => {
  it("the OLDER delivery (summary in its xlsx, nothing stored): the PDF the route builds is the reference", async () => {
    setFiles(oldXlsx, false); keyed();
    const res = await buy();
    expect(res.status).toBe(200);
    expect(world.uploads).toHaveLength(1);
    oldText = pdfDrawnText(world.uploads[0].body);
    expect(oldText.length).toBeGreaterThan(5);
  });
  it("MUST-PASS: a data-only xlsx WITH its stored methodology: 200, one charge of 50, and a PDF whose drawn text is the older delivery's, line for line", async () => {
    setFiles(dataOnly, true, stored); keyed();
    const res = await buy();
    expect(res.status).toBe(200);
    expect(world.ledger).toHaveLength(1);
    expect(world.uploads).toHaveLength(1);
    expect(pdfDrawnText(world.uploads[0].body)).toEqual(oldText);
  });
  it("COUNTER (fallback): the older xlsx, WITH its hash in the file list but nothing stored: the PDF is read from the workbook and is the same", async () => {
    setFiles(oldXlsx, true); keyed();
    const res = await buy();
    expect(res.status).toBe(200);
    expect(pdfDrawnText(world.uploads[0].body)).toEqual(oldText);
  });
  it("COUNTER: a data-only xlsx with NO stored methodology: 409, nothing charged, nothing saved, and the refusal says so", async () => {
    setFiles(dataOnly, true); keyed();
    const res = await buy();
    const json = await res.json();
    expect(res.status).toBe(409);
    expect(json.error).toContain("لم يتم خصم أي نقاط");
    expect(world.rpc).toEqual([]);
    expect(world.ledger).toEqual([]);
    expect(world.uploads).toEqual([]);
  });
  it("COUNTER: a stored object that is NOT this workbook's (another hash inside) is not used: 409, nothing charged", async () => {
    const other = JSON.stringify(storedMethodologyOf("a".repeat(64), { items: [{ label: "x", values: ["y"] }], table: { head: [], rows: [] }, reasons: [], sheets: [] }));
    setFiles(dataOnly, true, other); keyed();
    const res = await buy();
    expect(res.status).toBe(409);
    expect(world.ledger).toEqual([]);
    expect(world.uploads).toEqual([]);
  });
  it("COUNTER: the storage fails while the stored methodology is read (not «not found»): 503, nothing charged, no silent fall back to the workbook", async () => {
    setFiles(oldXlsx, true, stored); keyed();
    world.agentFail = (p) => (p.endsWith(".json") ? { status: 500, message: "storage down" } : undefined);
    const res = await buy();
    const json = await res.json();
    expect(res.status).toBe(503);
    expect(json.error).toContain("لم يتم خصم أي نقاط");
    expect(world.rpc).toEqual([]);
    expect(world.ledger).toEqual([]);
    expect(world.uploads).toEqual([]);
  });
});

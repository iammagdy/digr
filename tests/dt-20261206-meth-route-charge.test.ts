import { NextRequest } from "next/server";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * DT-20261206-deliverables, D-0485 #4 + D-0496 (Tier A): THE METHODOLOGY PURCHASE NEVER CHARGES WITHOUT A FILE.
 * The customer is charged only when the PDF is stored, reads back, and its signed link is in the same answer; every failure before
 * the charge charges nothing; a charge whose answer was lost is read back from the ledger, so a charged customer always gets the file;
 * a repeat after a purchase re-checks the stored file and rebuilds a missing one with no second charge; the closed switch refuses first.
 * Synthetic fakes only: a ledger that behaves like `purchase_methodology_atomic` (idempotent on `chg_meth_<job>`, refuses an
 * unaffordable charge), and a storage bucket that keeps what was uploaded.
 */
const W = vi.hoisted(() => ({
  ops: [] as string[],
  ledger: [] as Array<{ id: string; user_id: string; delta: number }>,
  stored: {} as Record<string, Buffer>,
  removed: [] as string[],
  uploadFails: false,
  uploadLosesBody: false,
  signFails: false,
  rpcMode: "ok" as "ok" | "errorNoCommit" | "commitThenError" | "commitThenThrow" | "throwNoCommit" | "refused" | "timeoutNoCommit" | "timeoutCommitLater" | "timeoutConnectionClass",
  lateCommit: null as null | (() => void),
  ledgerReadFails: false,
  pdf: Buffer.from("%PDF-1.4 synthetic methodology"),
}));

vi.mock("../src/lib/supabase/server", () => {
  const from = (table: string) => {
    const filters: Array<[string, unknown]> = [];
    const rows = (): Array<Record<string, unknown>> => {
      if (table === "jobs") return [{ id: "job1", user_id: "u1", status: "completed", created_at: "2026-12-01T00:00:00Z" }];
      if (table === "credit_ledger") return W.ledger as unknown as Array<Record<string, unknown>>;
      return [];
    };
    const run = () => {
      if (table === "credit_ledger") { W.ops.push("ledger:read"); if (W.ledgerReadFails) return { data: null, error: { message: "ledger read failed" } }; }
      return { data: rows().filter((r) => filters.every(([k, v]) => r[k] === v)), error: null };
    };
    const c: any = {
      select: () => c, in: () => c, gt: () => c, not: () => c, order: () => c, limit: () => c,
      eq: (k: string, v: unknown) => { filters.push([k, v]); return c; },
      maybeSingle: async () => { const r = run(); return r.error ? r : { data: r.data![0] ?? null, error: null }; },
      single: async () => { const r = run(); return r.data?.[0] ? { data: r.data[0], error: null } : { data: null, error: { message: "not found" } }; },
      then: (resolve: (v: unknown) => unknown) => resolve(run()),
    };
    return c;
  };
  const storage = {
    from: (bucket: string) => ({
      download: async (path: string) => {
        W.ops.push(`download:${bucket}/${path}`);
        if (path.endsWith("data.json")) return path === "u1/job1/data.json" ? { data: new Blob([JSON.stringify({ metadata: { title: "t" }, rows: [{ a: 1 }, { a: 2 }] })]), error: null } : { data: null, error: { message: "not found" } };
        const b = W.stored[`${bucket}/${path}`];
        return b ? { data: new Blob([new Uint8Array(b)]), error: null } : { data: null, error: { message: "not found" } };
      },
      upload: async (path: string, body: Buffer) => {
        W.ops.push(`upload:${bucket}/${path}`);
        if (W.uploadFails) return { error: { message: "upload failed" } };
        if (!W.uploadLosesBody) W.stored[`${bucket}/${path}`] = Buffer.from(body);
        return { error: null };
      },
      remove: async (paths: string[]) => { W.ops.push("remove"); W.removed.push(...paths); for (const p of paths) delete W.stored[`${bucket}/${p}`]; return { error: null }; },
      createSignedUrl: async (path: string) => {
        W.ops.push(`sign:${bucket}/${path}`);
        return W.signFails ? { data: null, error: { message: "sign failed" } } : { data: { signedUrl: `https://signed.example/${bucket}/${path}` }, error: null };
      },
    }),
  };
  const balance = (u: string) => W.ledger.filter((r) => r.user_id === u).reduce((s, r) => s + r.delta, 0);
  const commit = (args: Record<string, unknown>) => {
    const id = `chg_meth_${args.p_job_id}`;
    if (W.ledger.some((r) => r.id === id)) return { success: true, already_purchased: true, balance: balance(String(args.p_user_id)), charged: 0 };
    if (balance(String(args.p_user_id)) < Number(args.p_amount)) return { success: false, error: "insufficient_balance", balance: balance(String(args.p_user_id)) };
    W.ledger.push({ id, user_id: String(args.p_user_id), delta: -Number(args.p_amount) });
    return { success: true, already_purchased: false, balance: balance(String(args.p_user_id)), charged: Number(args.p_amount) };
  };
  const rpc = async (name: string, args: Record<string, unknown>) => {
    W.ops.push(`rpc:${name}`);
    // a PostgreSQL error from the function = the transaction rolled back (proven, nothing written)
    if (W.rpcMode === "errorNoCommit") return { data: null, error: { code: "P0001", message: "Profile for user does not exist" } };
    if (W.rpcMode === "refused") return { data: { success: false, error: "some_refusal" }, error: null };
    if (W.rpcMode === "throwNoCommit") throw new Error("network");
    // a timeout: no SQLSTATE; the transaction never committed
    if (W.rpcMode === "timeoutNoCommit") return { data: null, error: { message: "FetchError: request timed out" } };
    if (W.rpcMode === "timeoutConnectionClass") return { data: null, error: { code: "08006", message: "connection failure" } };
    // a timeout while the transaction is still in flight: it commits AFTER the route has answered (G1 r2 P0 4 probe)
    if (W.rpcMode === "timeoutCommitLater") { W.lateCommit = () => { commit(args); }; return { data: null, error: { message: "FetchError: request timed out" } }; }
    const res = commit(args);
    if (W.rpcMode === "commitThenError") return { data: null, error: { message: "answer lost" } };
    if (W.rpcMode === "commitThenThrow") throw new Error("answer lost");
    return { data: res, error: null };
  };
  return {
    createServerSideClient: vi.fn(async () => { W.ops.push("auth"); return { auth: { getUser: vi.fn(async () => ({ data: { user: { id: "u1", app_metadata: {}, user_metadata: {} } }, error: null })) } }; }),
    createAdminClient: vi.fn(() => { W.ops.push("admin"); return { from, storage, rpc }; }),
  };
});
vi.mock("../src/lib/server/accountSuspension", () => ({ suspensionBlock: async () => null }));
vi.mock("../src/lib/agentMission/methodology/missions", () => ({ methodologyMissionOfJob: async () => null }));
vi.mock("../src/lib/server/multiProvider/groupPartDataset", () => ({ groupPartDataset: async () => ({ kind: "not_group" }) }));
vi.mock("../src/functions/shared/fileGenerators", () => ({
  generateMethodologyText: () => "منهجية تجريبية",
  generatePdfReport: async () => Buffer.from(W.pdf),
}));

import { GET, POST } from "../src/app/api/jobs/[id]/methodology/route";
import { METHODOLOGY_POINTS, setMethodologyPurchaseOpenForTests } from "../src/lib/methodologyOffer";

const PATH = "results/u1/job1/methodology-addon.pdf";
const CHG = "chg_meth_job1";
const ctx = () => ({ params: Promise.resolve({ id: "job1" }) });
const buy = async () => {
  const res = await POST(new NextRequest("http://localhost/api/jobs/job1/methodology", { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer t" }, body: JSON.stringify({ confirmed: true, expectedPoints: METHODOLOGY_POINTS }) }), ctx());
  return { status: res.status, body: await res.json() };
};
const fileGetStatus = async () => (await GET(new NextRequest("http://localhost/api/jobs/job1/methodology?file=1", { headers: { authorization: "Bearer t" } }), ctx())).status;
const charges = () => W.ledger.filter((r) => r.id === CHG);
const net = () => charges().reduce((s, r) => s + r.delta, 0);
const fileReadable = () => Boolean(W.stored[PATH]?.subarray(0, 5).toString("latin1") === "%PDF-");
/** THE INVARIANT after any answer: either the customer has a working stored file or the net charge is 0. */
const expectFileOrNoCharge = () => { if (net() !== 0) expect(fileReadable()).toBe(true); };

// the GET serves the bought file by fetching its signed link: answered from the fake bucket (404 when the object is gone)
vi.stubGlobal("fetch", vi.fn(async (url: string) => {
  const key = String(url).replace("https://signed.example/", "");
  const b = W.stored[key];
  return b ? new Response(new Uint8Array(b), { status: 200, headers: { "content-type": "application/pdf" } }) : new Response("not found", { status: 404 });
}));

beforeEach(() => {
  setMethodologyPurchaseOpenForTests(true);
  W.ops = []; W.ledger = [{ id: "grant_1", user_id: "u1", delta: 1000 }]; W.stored = {}; W.removed = [];
  W.uploadFails = false; W.uploadLosesBody = false; W.signFails = false; W.rpcMode = "ok"; W.ledgerReadFails = false; W.lateCommit = null;
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterAll(() => { setMethodologyPurchaseOpenForTests(null); vi.unstubAllGlobals(); });

describe("counter-case: a clean purchase", () => {
  it("one charge of 50 AFTER the file is stored, read back and signed; the answer carries the working link", async () => {
    const r = await buy();
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ success: true, chargedPoints: 50, remainingBalance: 950, downloadPath: "u1/job1/methodology-addon.pdf", downloadUrl: `https://signed.example/${PATH}` });
    expect(charges()).toHaveLength(1);
    expect(fileReadable()).toBe(true);
    const i = (op: string) => W.ops.indexOf(op);
    expect(i(`upload:${PATH}`)).toBeLessThan(i(`download:${PATH}`));
    expect(i(`download:${PATH}`)).toBeLessThan(i(`sign:${PATH}`));
    expect(i(`sign:${PATH}`)).toBeLessThan(i("rpc:purchase_methodology_atomic"));
    expect(await fileGetStatus()).toBe(200);
  });
});

describe("C1 upload fails → 0 charge", () => {
  it("the upload errors: 503 that says no points were taken, no purchase call, no ledger row", async () => {
    W.uploadFails = true;
    const r = await buy();
    expect(r.status).toBe(503);
    expect(r.body.error).toContain("لم يتم خصم أي نقاط");
    expect(W.ops).not.toContain("rpc:purchase_methodology_atomic");
    expect(charges()).toEqual([]);
  });
  it("the upload says OK but the stored file does not read back: still 0 charge", async () => {
    W.uploadLosesBody = true;
    const r = await buy();
    expect(r.status).toBe(503);
    expect(W.ops).not.toContain("rpc:purchase_methodology_atomic");
    expect(charges()).toEqual([]);
  });
  it("the stored bytes differ from the file just built: still 0 charge", async () => {
    W.stored[PATH] = Buffer.from("%PDF-1.4 an older, different file");
    W.uploadLosesBody = true;
    const r = await buy();
    expect(r.status).toBe(503);
    expect(charges()).toEqual([]);
  });
});

describe("C2 signed URL fails → 0 charge", () => {
  it("503, no purchase call, no ledger row; the stored file is not removed", async () => {
    W.signFails = true;
    const r = await buy();
    expect(r.status).toBe(503);
    expect(r.body.error).toContain("لم يتم خصم أي نقاط");
    expect(W.ops).not.toContain("rpc:purchase_methodology_atomic");
    expect(charges()).toEqual([]);
    expect(W.removed).toEqual([]);
  });
});

describe("C3 the purchase call fails → 0 charge, or the charged customer gets the file", () => {
  for (const mode of ["errorNoCommit", "refused"] as const) {
    it(`${mode}: PROVEN not charged (a rollback error / the function's own refusal) → 503 says no points were taken; the file is kept but never served unbought`, async () => {
      W.rpcMode = mode;
      const r = await buy();
      expect(r.status).toBe(503);
      expect(r.body.purchaseUnconfirmed).toBeUndefined();
      expect(r.body.error).toContain("لم يتم خصم أي نقاط");
      expect(charges()).toEqual([]);
      expect(W.removed).toEqual([]);
      expect(await fileGetStatus()).toBe(402);
    });
  }
  for (const mode of ["throwNoCommit", "timeoutNoCommit", "timeoutConnectionClass"] as const) {
    it(`${mode}: AMBIGUOUS, lost answer before any commit → purchaseUnconfirmed (never the zero-charge wording), nothing charged, file kept`, async () => {
      W.rpcMode = mode;
      const r = await buy();
      expect(r.status).toBe(503);
      expect(r.body.purchaseUnconfirmed).toBe(true);
      expect(r.body.error).not.toContain("لم يتم خصم");
      expect(charges()).toEqual([]);
      expect(W.removed).toEqual([]);
      expect(fileReadable()).toBe(true);
    });
  }
  it("timeoutCommitLater (G1 r2 P0 4): the ledger read sees no row, the charge commits AFTER the answer → the answer was purchaseUnconfirmed, and the bought file is then served", async () => {
    W.rpcMode = "timeoutCommitLater";
    const r = await buy();
    expect(charges()).toEqual([]);                     // at answer time: no row visible
    expect(r.status).toBe(503);
    expect(r.body.purchaseUnconfirmed).toBe(true);
    expect(r.body.error).not.toContain("لم يتم خصم");
    W.lateCommit!();                                   // the in-flight transaction commits later
    expect(net()).toBe(-50);
    expect(fileReadable()).toBe(true);
    expect(await fileGetStatus()).toBe(200);
    expectFileOrNoCharge();
  });
  for (const mode of ["commitThenError", "commitThenThrow"] as const) {
    it(`${mode}: the charge was written but its answer lost → the ledger is read back: 200 with the working link, the file kept, ONE charge`, async () => {
      W.rpcMode = mode;
      const r = await buy();
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({ success: true, chargedPoints: 50, downloadUrl: `https://signed.example/${PATH}` });
      expect(charges()).toHaveLength(1);
      expect(fileReadable()).toBe(true);
      expect(W.removed).toEqual([]);
      expectFileOrNoCharge();
    });
  }
  it("the charge was written, its answer lost AND the ledger read-back fails → 503 that does not claim 0; the file stays, so the bought file is served", async () => {
    W.rpcMode = "commitThenError";
    const real = W.ops;
    // the first ledger read (the purchase lookup) succeeds; only the read-back after the failed call fails
    const origPush = real.push.bind(real);
    real.push = (...items: string[]) => { const n = origPush(...items); if (items.includes("rpc:purchase_methodology_atomic")) W.ledgerReadFails = true; return n; };
    const r = await buy();
    expect(r.status).toBe(503);
    expect(r.body.purchaseUnconfirmed).toBe(true);
    expect(r.body.error).not.toContain("لم يتم خصم");
    expect(charges()).toHaveLength(1);
    expect(fileReadable()).toBe(true);
    W.ledgerReadFails = false;
    expect(await fileGetStatus()).toBe(200);
  });
  it("not enough points: 402, nothing charged, the file is not removed (a concurrent buyer's file must survive)", async () => {
    W.ledger = [{ id: "grant_1", user_id: "u1", delta: 10 }];
    const r = await buy();
    expect(r.status).toBe(402);
    expect(r.body.insufficient_balance).toBe(true);
    expect(charges()).toEqual([]);
    expect(W.removed).toEqual([]);
  });
});

describe("C4 repeat after a purchase with the file gone → rebuilt, no second charge", () => {
  it("the stored file was deleted: 200, chargedPoints 0, one upload, a readable file, still ONE charge", async () => {
    await buy();
    delete W.stored[PATH];
    W.ops = [];
    const r = await buy();
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ success: true, chargedPoints: 0, downloadUrl: `https://signed.example/${PATH}` });
    expect(W.ops).toContain(`upload:${PATH}`);
    expect(W.ops).not.toContain("rpc:purchase_methodology_atomic");
    expect(fileReadable()).toBe(true);
    expect(charges()).toHaveLength(1);
  });
  it("the stored file is broken (not a PDF): rebuilt, no second charge", async () => {
    await buy();
    W.stored[PATH] = Buffer.from("garbage");
    const r = await buy();
    expect(r.status).toBe(200);
    expect(fileReadable()).toBe(true);
    expect(charges()).toHaveLength(1);
  });
  it("the rebuild cannot be saved: 503, still no second charge", async () => {
    await buy();
    delete W.stored[PATH];
    W.uploadFails = true;
    const r = await buy();
    expect(r.status).toBe(503);
    expect(charges()).toHaveLength(1);
  });
});

describe("C5 repeat with the file present → same path, 0 extra charge", () => {
  it("the kept file is signed as it is: same downloadPath, no upload, no purchase call, bytes unchanged", async () => {
    const first = await buy();
    const before = Buffer.from(W.stored[PATH]);
    W.ops = [];
    const r = await buy();
    expect(r.status).toBe(200);
    expect(r.body.chargedPoints).toBe(0);
    expect(r.body.downloadPath).toBe(first.body.downloadPath);
    expect(r.body.downloadUrl).toBe(first.body.downloadUrl);
    expect(W.ops.filter((o) => o.startsWith("upload:"))).toEqual([]);
    expect(W.ops).not.toContain("rpc:purchase_methodology_atomic");
    expect(W.stored[PATH].equals(before)).toBe(true);
    expect(charges()).toHaveLength(1);
  });
});

describe("C6 the purchase is closed → 403 before any write", () => {
  it("METHODOLOGY_PURCHASE_OPEN=false: 403 purchaseClosed, no sign-in, no storage, no ledger, no purchase call", async () => {
    setMethodologyPurchaseOpenForTests(null);
    const r = await buy();
    expect(r.status).toBe(403);
    expect(r.body.purchaseClosed).toBe(true);
    expect(W.ops).toEqual([]);
    expect(charges()).toEqual([]);
  });
});

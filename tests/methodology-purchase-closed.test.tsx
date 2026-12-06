import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { METHODOLOGY_DOWNLOAD_FAILED_AR, METHODOLOGY_POINTS, METHODOLOGY_PURCHASE_CLOSED_AR, METHODOLOGY_PURCHASE_OPEN, methodologyPurchaseOpen, setMethodologyPurchaseOpenForTests, methodologyAnswerAr, methodologyNoDataAr, methodologyOffered, methodologyPurchasedAr, methodologyUnavailableAr, planPdfLineAr } from "../src/lib/methodologyOffer";
import { buildSystemPrompt } from "../src/lib/agentMission/conversationModel";
import { METHODOLOGY_CHOOSER_SENTENCE_AR, methodologyReplyAr, methodologyTailAr, serviceAnswerAr } from "../src/lib/agentMission/messageType";
import { MethodologyChooser, MethodologyOffer } from "../src/components/mission/MethodologyOffer";
import { AgentMissionCardBody } from "../src/components/mission/AgentMissionCard";
import { customerMissionView } from "../src/lib/agentMission/customerView";
import { checkCustomerText } from "../src/lib/agentMission/text";
import { PLATFORM_GUIDE } from "../src/functions/shared/platformGuide";

/**
 * DT-20261206-launch-safety-1, part A (D-0485): the methodology PURCHASE is closed by ONE switch (`METHODOLOGY_PURCHASE_OPEN`, default false). Synthetic world only: an in-memory fake database, storage and purchase
 * function (nothing real is read or written), fetch is stubbed. The route must refuse BEFORE any call; a customer who already bought keeps the download; the screens and the chat draw no offer.
 */
const world = vi.hoisted(() => ({
  user: "u1",
  ledger: [] as Array<{ id: string; user_id: string; delta: number }>,
  calls: [] as string[],
  uploads: [] as string[],
  removed: [] as string[],
  rpc: [] as string[],
  signed: [] as string[],
  clientsCreated: 0,
}));

vi.mock("../src/lib/supabase/server", () => {
  const rows = (table: string): Array<Record<string, unknown>> => (table === "jobs" ? [{ id: "job_x", user_id: "u1", status: "done" }] : table === "credit_ledger" ? world.ledger : []);
  const from = (table: string) => {
    world.calls.push(`from:${table}`);
    const filters: Array<(r: Record<string, unknown>) => boolean> = [];
    const run = () => rows(table).filter((r) => filters.every((f) => f(r)));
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
      download: async () => { world.calls.push("storage:download"); return { data: null, error: { message: "not found" } }; },
      upload: async (path: string) => { world.calls.push("storage:upload"); world.uploads.push(`${bucket}/${path}`); return { error: null }; },
      remove: async (paths: string[]) => { world.calls.push("storage:remove"); world.removed.push(...paths); return { error: null }; },
      createSignedUrl: async (path: string) => { world.calls.push("storage:sign"); world.signed.push(`${bucket}/${path}`); return { data: { signedUrl: `https://signed.example/${bucket}/${path}` }, error: null }; },
    }),
  };
  const rpc = async (name: string) => { world.calls.push(`rpc:${name}`); world.rpc.push(name); return { data: { success: true, charged: 50, balance: 0 }, error: null }; };
  return {
    createServerSideClient: vi.fn(async () => { world.clientsCreated += 1; return { auth: { getUser: vi.fn(async () => ({ data: { user: { id: world.user, app_metadata: {}, user_metadata: {} } }, error: null })) } }; }),
    createAdminClient: vi.fn(() => { world.clientsCreated += 1; return { from, storage, rpc }; }),
  };
});

import { GET, POST } from "../src/app/api/jobs/[id]/methodology/route";

const JOB = "job_x";
const call = (method: "POST" | "GET", body?: unknown, query = "") => {
  const req = new NextRequest(`http://localhost/api/jobs/${JOB}/methodology${query}`, { method, headers: { "Content-Type": "application/json", Authorization: "Bearer t" }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const ctx = { params: Promise.resolve({ id: JOB }) };
  return method === "POST" ? POST(req, ctx) : GET(req, ctx);
};
const buy = () => call("POST", { confirmed: true, expectedPoints: METHODOLOGY_POINTS });
const html = (node: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(node);
const text = (markup: string) => markup.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();

beforeEach(() => {
  world.ledger.length = 0; world.calls.length = 0; world.uploads.length = 0; world.removed.length = 0; world.rpc.length = 0; world.signed.length = 0; world.clientsCreated = 0;
  vi.stubGlobal("fetch", async () => new Response(new Uint8Array(Buffer.from("%PDF-1.4 synthetic")), { status: 200, headers: { "content-type": "application/pdf" } }));
});

describe("the switch", () => {
  it("must-pass: it is OFF and defined in exactly one place, a plain constant (no env read, no word list)", () => {
    expect(METHODOLOGY_PURCHASE_OPEN).toBe(false);
    const src = readFileSync("src/lib/methodologyOffer.ts", "utf8");
    expect(src.match(/^export const METHODOLOGY_PURCHASE_OPEN = false;$/gm)?.length).toBe(1);
    expect(src.match(/^\s*(export\s+)?(const|let|var)\s+METHODOLOGY_PURCHASE_OPEN\b/gm)?.length).toBe(1);
    expect(methodologyPurchaseOpen()).toBe(false);
    setMethodologyPurchaseOpenForTests(true);
    expect(methodologyPurchaseOpen()).toBe(true);
    setMethodologyPurchaseOpenForTests(null);
    expect(methodologyPurchaseOpen()).toBe(false);
    for (const f of ["src/app/api/jobs/[id]/methodology/route.ts", "src/components/mission/MethodologyOffer.tsx", "src/lib/agentMission/messageType.ts", "src/lib/agentMission/conversationModel.ts", "src/app/dashboard/chat/page.tsx"]) {
      const s = readFileSync(f, "utf8");
      expect(s, f).not.toMatch(/(export\s+)?(const|let|var)\s+METHODOLOGY_PURCHASE_OPEN\b/);
      expect(s, f).not.toMatch(/process\.env[^\n]*METHODOLOGY/);
      expect(s, f).not.toContain("setMethodologyPurchaseOpenForTests");
    }
  });
});

describe("the purchase route (POST) refuses before anything is called", () => {
  it("must-pass: a confirmed purchase → 403 with the honest sentence; no database, storage or ledger call, no client is even created", async () => {
    const res = await buy();
    expect(res.status).toBe(403);
    const json = await res.json();
    expect(json).toMatchObject({ success: false, purchaseClosed: true, error: METHODOLOGY_PURCHASE_CLOSED_AR });
    expect(world.calls).toEqual([]);
    expect(world.rpc).toEqual([]);
    expect(world.uploads).toEqual([]);
    expect(world.removed).toEqual([]);
    expect(world.ledger).toEqual([]);
    expect(world.clientsCreated).toBe(0);
  });
  it("must-pass: a customer who ALREADY bought is refused the same way, and the refusal deletes nothing and writes no ledger row", async () => {
    world.ledger.push({ id: `chg_meth_${JOB}`, user_id: "u1", delta: -50 });
    const res = await buy();
    expect(res.status).toBe(403);
    expect(world.removed).toEqual([]);
    expect(world.uploads).toEqual([]);
    expect(world.rpc).toEqual([]);
    expect(world.ledger).toEqual([{ id: `chg_meth_${JOB}`, user_id: "u1", delta: -50 }]);
    expect(world.calls).toEqual([]);
  });
  it("must-pass: even a request without the confirmation, with a wrong price or a broken body is refused with the same 403 (nothing is read first)", async () => {
    for (const body of [undefined, { confirmed: false }, { confirmed: true, expectedPoints: 10 }]) {
      const res = await call("POST", body);
      expect(res.status).toBe(403);
    }
    expect(world.calls).toEqual([]);
  });
  it("the refusal sentence is formal Arabic: says nothing was charged and that a bought file can still be downloaded, passes the customer-text check", () => {
    expect(METHODOLOGY_PURCHASE_CLOSED_AR).toBe("شراء ملف المنهجية غير متاح حاليًا، ولم يُخصم منك شيء الآن. إذا سبق أن اشتريت الملف، افتح الطلب واضغط «تحميل المنهجية».");
    expect(checkCustomerText(METHODOLOGY_PURCHASE_CLOSED_AR, { maxChars: 400 }).issues).toEqual([]);
  });
  it("the Designer's final download-failure copy is one constant, used by the results page and the mission card (the old wording is gone from both)", () => {
    expect(METHODOLOGY_DOWNLOAD_FAILED_AR).toBe("تعذّر تنزيل المنهجية الآن. حاول مرة أخرى.");
    expect(checkCustomerText(METHODOLOGY_DOWNLOAD_FAILED_AR, { maxChars: 200 }).issues).toEqual([]);
    for (const f of ["src/app/dashboard/chat/page.tsx", "src/components/mission/MethodologyOffer.tsx"]) {
      const src = readFileSync(f, "utf8");
      expect(src, f).toContain("METHODOLOGY_DOWNLOAD_FAILED_AR");
      expect(src, f).not.toContain("حاول بعد قليل.\"");
      expect(src, f).not.toContain('"تعذّر تنزيل المنهجية الآن."');
    }
  });
  it("the platform guide (read by /services and by the assistant's product guide) no longer says a separate methodology can be ordered while closed", () => {
    expect(PLATFORM_GUIDE.product.descriptionAr).toBe("منصة بحث وجمع بيانات من الإنترنت لأي موضوع أو دولة أو لغة أو فترة يحددها العميل، مع ملفات منظمة.");
    expect(PLATFORM_GUIDE.product.descriptionAr).not.toMatch(/منهجي/);
  });
  it("the code's methodology answer while closed is the closed sentence ONLY (no «we write it» prefix, no description, no price, no chooser) for every delivered count and for a full-research ask", () => {
    for (const delivered of [0, 1, 3]) for (const text of ["اكتب لي المنهجية", "اكتب لي منهجية البحث كاملة بتصميم الدراسة والعينة والتحليل الإحصائي"]) {
      expect(methodologyReplyAr({ text, delivered })).toBe(METHODOLOGY_PURCHASE_CLOSED_AR);
    }
  });
});

describe("a customer who ALREADY paid keeps the file (GET unchanged)", () => {
  it("must-pass: GET says purchased, and GET ?file=1 serves the existing PDF from the stored path; nothing is charged, uploaded or deleted", async () => {
    world.ledger.push({ id: `chg_meth_${JOB}`, user_id: "u1", delta: -50 });
    const status = await call("GET");
    expect(status.status).toBe(200);
    expect(await status.json()).toMatchObject({ success: true, purchased: true });
    const file = await call("GET", undefined, "?file=1");
    expect(file.status).toBe(200);
    expect(Buffer.from(await file.arrayBuffer()).toString("latin1").startsWith("%PDF")).toBe(true);
    expect(world.signed).toContain(`results/u1/${JOB}/methodology-addon.pdf`);
    expect(world.rpc).toEqual([]);
    expect(world.uploads).toEqual([]);
    expect(world.removed).toEqual([]);
  });
  it("counter: GET ?file=1 for a customer who did NOT buy is still 402 (the file is never given for free)", async () => {
    const file = await call("GET", undefined, "?file=1");
    expect(file.status).toBe(402);
    expect(world.signed).toEqual([]);
  });
});

describe("the screens draw no purchase offer", () => {
  it("must-pass: the offer of an unbought request draws nothing at all (no empty box); a bought one draws only the free download", () => {
    expect(html(createElement(MethodologyOffer, { jobId: JOB, titleAr: "طلب", purchased: false }))).toBe("");
    const bought = html(createElement(MethodologyOffer, { jobId: JOB, titleAr: "طلب", purchased: true }));
    expect(bought).toContain('data-testid="methodology-offer-download"');
    expect(bought).not.toContain('data-testid="methodology-offer-ask"');
    expect(text(bought)).not.toContain("٥٠");
  });
  it("must-pass: the chat's chooser (an old message that still carries its sentence) draws nothing: no list, no loading box", () => {
    expect(html(createElement(MethodologyChooser, {}))).toBe("");
  });
  it("must-pass: a delivered mission card shows no methodology offer when it was not bought, and shows the download when it was", () => {
    const view = customerMissionView({ mission: { id: "m1", status: "completed", question_ar: null, plan_public: { compiled: true, summary_ar: "ستستلم ملف إكسل.", stages: [] } as never } as never, events: [], calls: [] } as never);
    const unbought = html(createElement(AgentMissionCardBody, { view, isGuest: false, methodology: { jobId: JOB, titleAr: "طلب", purchased: false } }));
    expect(unbought).not.toContain('data-testid="methodology-offer"');
    const boughtHtml = html(createElement(AgentMissionCardBody, { view, isGuest: false, methodology: { jobId: JOB, titleAr: "طلب", purchased: true } }));
    expect(boughtHtml).toContain('data-testid="methodology-offer"');
  });
  it("methodologyOffered (the results panel's two buttons): closed → only a bought request shows it", () => {
    const base = { status: "done", delivered: 10, savedRows: 10 };
    expect(methodologyOffered(base)).toBe(false);
    expect(methodologyOffered({ ...base, purchased: false })).toBe(false);
    expect(methodologyOffered({ ...base, purchased: true })).toBe(true);
    expect(methodologyOffered({ ...base, purchased: true, status: "running" })).toBe(false);
    expect(methodologyOffered({ ...base, purchased: true, delivered: 0 })).toBe(false);
  });
  it("the results panel and the chat page pass the bought state and never call the purchase route for a bought download", () => {
    const rc = readFileSync("src/app/dashboard/chat/components/ResultsCanvas.tsx", "utf8");
    expect(rc.match(/purchased: methodologyPurchased/g)?.length).toBe(2);
    const page = readFileSync("src/app/dashboard/chat/page.tsx", "utf8");
    expect(page).toMatch(/if \(methodologyPurchased\) \{[\s\S]{0,400}saveMethodologyFile\(jobId\)/);
    expect(page).toContain("methodologyPurchaseOpen() && methodologyConfirmOpen");
  });
});

describe("the chat and the plan card offer nothing", () => {
  const priceText = String(METHODOLOGY_POINTS);
  it("must-pass: every methodology sentence the code writes is the closed sentence, with no price and no chooser sentence", () => {
    for (const t of [methodologyUnavailableAr(), methodologyAnswerAr(), methodologyNoDataAr(), methodologyTailAr(0), methodologyTailAr(3), methodologyReplyAr({ text: "اكتب المنهجية", delivered: 2 }).replace(/^.*?(?=شراء)/, "")]) {
      expect(t).toContain(METHODOLOGY_PURCHASE_CLOSED_AR);
      expect(t).not.toContain("٥٠");
      expect(t).not.toContain(priceText);
      expect(t).not.toContain(METHODOLOGY_CHOOSER_SENTENCE_AR);
    }
    expect(methodologyReplyAr({ text: "اكتب المنهجية", delivered: 2 })).not.toContain(METHODOLOGY_CHOOSER_SENTENCE_AR);
  });
  it("counter: the sentence for a customer who already bought is unchanged (where the download is, nothing charged again)", () => {
    expect(methodologyPurchasedAr()).toContain("تحميل المنهجية");
  });
  it("must-pass: a question about the service's prices no longer names a methodology price", () => {
    const answer = serviceAnswerAr("بكام المنهجية");
    expect(answer).not.toContain("٥٠ نقطة");
    expect(answer).toContain(METHODOLOGY_PURCHASE_CLOSED_AR);
  });
  it("must-pass: the chat model's facts no longer carry the methodology price, and tell it the purchase is closed", () => {
    const prompt = buildSystemPrompt({ balancePoints: 100, open: null });
    expect(prompt).not.toContain("منهجية جمع البيانات بصيغة بي دي إف لطلب سُلّم له");
    expect(prompt).toContain("شراء ملف منهجية جمع البيانات غير متاح حاليًا");
  });
  it("must-pass: the plan card's PDF line promises the PDF plan only, with no methodology purchase and no price", () => {
    for (const formats of [undefined, [], ["pdf"], ["xlsx"]]) {
      const line = planPdfLineAr(formats as string[] | undefined);
      expect(line.length).toBeGreaterThan(10);
      expect(line).not.toMatch(/مقابل|٥٠|50|نقاط|المنهجية/);
    }
  });
});

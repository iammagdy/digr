import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { executeTregCall, DEADLINE_PASSED_ERROR, type TregCallOptions } from "../src/functions/shared/tregClient";
import { runTregJob } from "../agent/src/tregJob";
import { loadTregCatalog } from "../src/lib/treg/catalog";
import type { JobConfig } from "../src/lib/treg/asyncJobs";
import { classifyTregCharge } from "../src/lib/server/tregCharge";

/**
 * DT-20261209-crawl4ai-deadline (P0-4 residual of PR #798, D-0531): the transport checks the caller's ABSOLUTE deadline on every request, AFTER the key is chosen and immediately before the request. Key selection
 * that takes time (here: the key resolver, held 3 s on the fake clock) can never make a request start after the deadline. No network: a fake fetch, a fake clock (Date only), a fake key resolver.
 */
const keyDelayMs = { value: 0 };
vi.mock("../src/lib/server/providerKeys", async (orig) => ({
  ...(await orig<typeof import("../src/lib/server/providerKeys")>()),
  resolveProviderKey: async (provider: string) => {
    vi.setSystemTime(Date.now() + keyDelayMs.value);
    return { provider, key: "fake-pool-key", source: "env", last4: "-key", storeState: "ok", resolvedAt: Date.now() };
  },
}));

const catalog = loadTregCatalog();
const CRAWL = "crawl4ai.web.crawl";
const cfg = { ...(catalog.byId.get(CRAWL)!.async_config as unknown as JobConfig), max_age: 12 };
const T0 = Date.parse("2026-12-09T12:00:00Z");
const sleep = async (ms: number) => { vi.setSystemTime(Date.now() + ms); };
const respond = (status: number, body: unknown, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
let sent: Array<{ at: number; url: string }> = [];
let handler: (url: string) => Response = () => respond(500, {});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(T0);
  sent = [];
  keyDelayMs.value = 0;
  vi.stubGlobal("fetch", async (url: string) => { sent.push({ at: Date.now() - T0, url: String(url) }); return handler(String(url)); });
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

const base = { userId: "u_deadline", jobId: "job_deadline" };
const submitWire = { ...base, endpointId: CRAWL, method: "POST", params: { url: "https://a.example", max_pages: 1 }, routeMaxCostUsd: 0.01, singleAttempt: true } as TregCallOptions;

describe("the deadline is checked after key selection, immediately before each request", () => {
  it("a 12 s job: the submit goes out at 0; the poll's key selection takes 3 s (10 s -> 13 s), so the poll is NEVER sent; the job ends as a timeout", async () => {
    handler = (url) => (/crawl\.status/.test(url) ? respond(200, { status: "done", results: [] }) : respond(200, { data: { job_id: "j1", status: "pending" } }));
    const call = (w: TregCallOptions) => { keyDelayMs.value = w.endpointId === CRAWL ? 0 : 3_000; return executeTregCall({ ...w, sleep }); };
    const r = await runTregJob({ cfg, call, wire: submitWire, requestTimeoutMs: 90_000, clock: { now: () => Date.now(), sleep } });
    expect(sent).toEqual([{ at: 0, url: "https://treg.to/call/crawl4ai.web.crawl" }]);
    expect(r.failure).toBe("job_timeout");
    expect(Date.now() - T0).toBeGreaterThanOrEqual(12_000);
  });
  it("a call whose deadline passes during key selection sends nothing and returns a refusal with a KNOWN zero charge", async () => {
    handler = () => respond(200, { results: [] }, { "x-treg-cost-micro": "150" });
    keyDelayMs.value = 3_000;
    const r = await executeTregCall({ ...base, endpointId: "crawl4ai.web.search", method: "GET", params: { q: "x" }, sleep, deadlineAt: T0 + 2_000 });
    expect(sent).toEqual([]);
    expect([r.ok, r.httpStatus, r.error, r.costMicro]).toEqual([false, 0, DEADLINE_PASSED_ERROR, 0]);
    expect(classifyTregCharge(r)).toEqual({ known: true, usd: 0 });
  });
  it("less than the 1 s request window left is refused too; with enough left the request goes out", async () => {
    handler = () => respond(200, { results: [] }, { "x-treg-cost-micro": "150" });
    const short = await executeTregCall({ ...base, endpointId: "crawl4ai.web.search", method: "GET", params: { q: "x" }, sleep, deadlineAt: T0 + 999 });
    expect([sent.length, short.error]).toEqual([0, DEADLINE_PASSED_ERROR]);
    const ok = await executeTregCall({ ...base, endpointId: "crawl4ai.web.search", method: "GET", params: { q: "x" }, sleep, deadlineAt: T0 + 5_000 });
    expect([sent.length, ok.ok]).toEqual([1, true]);
  });
  it("an earlier request was sent (429 Retry-After 1) and the deadline passes before the retry: the retry is not sent and the first answer stands", async () => {
    handler = () => respond(429, { error: "rate_limited" }, { "retry-after": "1" });
    keyDelayMs.value = 0;
    const r = await executeTregCall({ ...base, endpointId: "crawl4ai.web.search", method: "GET", params: { q: "x" }, sleep: async (ms) => { vi.setSystemTime(Date.now() + ms + 3_000); }, deadlineAt: T0 + 3_500 });
    expect(sent.map((x) => x.at)).toEqual([0]);
    expect([r.ok, r.httpStatus]).toEqual([false, 429]);
  });
});

describe("COUNTER: no deadline -> today's behaviour, slow key selection included", () => {
  it("a slow key (3 s) and a 429 Retry-After 10: the request goes out after the key, waits 10 s and retries once", async () => {
    let n = 0;
    handler = () => { n += 1; return n === 1 ? respond(429, { error: "rate_limited" }, { "retry-after": "10" }) : respond(200, { results: [] }, { "x-treg-cost-micro": "150" }); };
    keyDelayMs.value = 3_000;
    const r = await executeTregCall({ ...base, endpointId: "crawl4ai.web.search", method: "GET", params: { q: "x" }, sleep });
    expect(sent.map((x) => x.at)).toEqual([3_000, 13_000]);
    expect(r.ok).toBe(true);
  });
});

import { describe, expect, it, vi } from "vitest";
import { createGateway, RAW_PATH, estimateCallUsd, readFundedExposure } from "../agent/src/gateway";
import { createMemoryStore, newMission } from "../agent/src/memoryStore";
import { createJobCallBudget } from "../src/lib/server/callBudget";
import { executionBudgetUsd } from "../src/lib/agentMission/price";
import { loadTregCatalog } from "../src/lib/treg/catalog";
import { jobIdOf, jobPollIdsOf, sealJobCopies, sealJobSize, usageUsdOf, type JobConfig } from "../src/lib/treg/asyncJobs";
import { executeTregCall, requestTimeoutOf } from "../src/functions/shared/tregClient";
import { runTregJob } from "../agent/src/tregJob";
import { assemblePlan, probeStep, probeTimeoutMsOf, PLANNER_PROBE_TIMEOUT_MS } from "../agent/src/llmPlanner/planner";
import { readFileSync } from "node:fs";
import { toolDescribeEndpoint } from "../src/lib/modelPlanner/tools";
import type { TregCallOptions, TregCallResult } from "../src/functions/shared/tregClient";
import { fakeRecorder, NOT_ADMIN, USER_ID } from "./helpers/agentHarness";

/**
 * DT-20261208-crawl4ai-fix PLAN-v3 (D-0527): a JOB-ONLY source runs as ONE gateway call (submit, polls on the transport, the finished answer), one reservation and one settlement.
 * The real gateway, a fake TREG with the documented contract (the submit header is a HOLD of 0.25 x (max_pages + 1) credits and a header below it is refused 402 route_max_cost at $0; the finished
 * job's usage.cost is its TOTAL cost; a poll is free) and a fake clock. No network.
 */
vi.stubGlobal("fetch", () => { throw new Error("a real network call was attempted"); });
const catalog = loadTregCatalog();
const MISSION = "msn_c4ai";
const CRAWL = "crawl4ai.web.crawl";
const CHAT = "crawl4ai.ai-search.chatgpt.scrape";
const SHOP = "crawl4ai.tiktok-shop.product.detail";
const POLL = "crawl4ai.web.crawl.status";
const CLIENT = { from: () => ({ insert: async () => ({ error: null }), update: () => ({ eq: async () => ({}) }), select: () => ({ eq: () => ({ gte: () => ({ lt: async () => ({ data: [], error: null }) }) }) }) }) };
const pages = (n: number) => Array.from({ length: n }, (_, i) => ({ url: `https://a.example/p${i}`, title: `page ${i}`, markdown: `text ${i}` }));
const crawlParams = (n: number | undefined) => ({ url: "https://a.example", ...(n === undefined ? {} : { max_pages: n }) });
const paramsOf = (id: string, n = 3) => (id === CRAWL ? crawlParams(n) : id === CHAT ? { prompt: "best crawlers" } : { product: "1732509604120924773" });

interface PollStep { status?: string; results?: unknown; usage?: number; truncated?: boolean; costMicro?: number; http?: number; throws?: boolean; body?: unknown }
interface FakeOpts {
  submitBody?: unknown; submitCostMicro?: number; submitHttp?: number; polls: PollStep[];
  /** ms each request takes on the fake clock */ latencyMs?: number; /** ms a sleep overshoots */ oversleepMs?: number;
}

function fakeTreg(o: FakeOpts) {
  let t = 1_000_000;
  const clock = { now: () => t, sleep: async (ms: number) => { t += ms + (o.oversleepMs ?? 0); } };
  const sent: Array<{ at: number; wire: TregCallOptions }> = [];
  let pollIndex = 0;
  const base = (data: unknown, costMicro: number, http = 200): TregCallResult => ({ ok: http === 200, httpStatus: http, tregCallId: `t${sent.length}`, costMicro, latencyMs: 1, data, isRouteMaxCost: false, isPlatformBalanceLow: false });
  const call = vi.fn(async (w: TregCallOptions): Promise<TregCallResult> => {
    sent.push({ at: t, wire: w });
    t += o.latencyMs ?? 0;
    if (w.endpointId !== POLL) {
      const n = Number((w.params as Record<string, unknown>).max_pages ?? 100);
      // DT-20261219-treg-undercharge-sweep (B2, CTO design note 2): the TikTok Shop fake holds TREG's real published hold (0.0009 a call), not the made-up 0.0032: B2 caps its header at 1.2 x 0.0009, and a fake hold above the real one would refuse a call that works today
      const holdUsd = w.endpointId === CRAWL ? 0.00025 * (n + 1) : w.endpointId === SHOP ? 0.0009 : 0.0032;
      if (!(Number(w.routeMaxCostUsd) >= holdUsd - 1e-12)) return { ...base(null, 0, 402), error: "route_max_cost", isRouteMaxCost: true };
      if (o.submitHttp && o.submitHttp !== 200) return base(null, o.submitCostMicro ?? 0, o.submitHttp);
      return base(o.submitBody ?? { data: { job_id: "j1", status: "pending" } }, o.submitCostMicro ?? Math.round(holdUsd * 1e6));
    }
    const step = o.polls[Math.min(pollIndex, o.polls.length - 1)];
    pollIndex += 1;
    if (step.throws) throw new Error("socket hang up");
    if (step.http && step.http !== 200) return base(null, 0, step.http);
    const body = step.body !== undefined ? step.body : {
      status: step.status ?? "running",
      ...(step.results !== undefined ? { results: step.results } : {}),
      ...(step.truncated !== undefined ? { results_truncated: step.truncated } : {}),
      ...(step.usage !== undefined ? { usage: { cost: step.usage } } : {}),
    };
    return base(body, step.costMicro ?? 0);
  });
  return { call, clock, sent, polls: () => sent.filter((s) => s.wire.endpointId === POLL) };
}

function world(o: FakeOpts & { budgetUsd?: number; store?: ReturnType<typeof createMemoryStore>; recordsSpend?: boolean }) {
  const store = o.store ?? createMemoryStore();
  if (!store.missions.has(MISSION)) store.missions.set(MISSION, newMission({ id: MISSION, user_id: USER_ID, request_text: "x", status: "executing", job_id: "job_c4ai" }));
  const rec = fakeRecorder({ dailyCapUsd: 100 });
  const treg = fakeTreg(o);
  const budget = createJobCallBudget({ ceilingUsd: o.budgetUsd ?? 1, spentUsd: 0 });
  const gateway = createGateway({
    store, client: CLIENT, missionId: MISSION, userId: USER_ID, jobId: "job_c4ai", phase: "execution", access: NOT_ADMIN, catalog, budget, recorder: rec.recorder, commit: rec.commit,
    call: treg.call, defaultPurpose: "test", counter: { seq: 0 }, jobClock: treg.clock,
    ...(o.recordsSpend ? { providerAdmission: { run: (c: () => Promise<never>) => c(), ownsPhase: async () => true, recordsSpend: () => true } } : {}),
  } as Parameters<typeof createGateway>[0]);
  return { store, rec, treg, budget, gateway };
}
const run = (w: ReturnType<typeof world>, id = CRAWL, params: Record<string, unknown> = paramsOf(id)) => w.gateway.tregCall({ endpoint_id: id, params });
const done = (n: number, usage?: number, extra: Partial<PollStep> = {}): PollStep => ({ status: "done", results: pages(n), ...(usage !== undefined ? { usage } : {}), ...extra });
async function ledgers(w: ReturnType<typeof world>) {
  const calls = await w.store.listCalls(MISSION);
  const row = calls.filter((c) => c.status !== "refused");
  return {
    budget: Number(w.budget.spentUsd().toFixed(9)),
    committed: w.rec.rows.map((r) => r.committedUsd),
    callRows: row.map((c) => Number(c.cost_usd)),
    calls,
  };
}

describe("M8: the job id: the configured path first, then data.job_id; only a non-blank string", () => {
  const cfg = catalog.byId.get(CRAWL)!.async_config as unknown as JobConfig;
  it.each([
    [{ job_id: "j1" }, "j1"], [{ data: { job_id: "j1" } }, "j1"], [{ job_id: "j1", data: { job_id: "j2" } }, "j1"],
    [{ job_id: "" }, null], [{ job_id: "  " }, null], [{ job_id: {} }, null], [{ job_id: true }, null], [{ job_id: 7 }, null], [{}, null], [null, null],
  ])("%j -> %s", (body, id) => expect(jobIdOf(body, cfg)).toBe(id));
  it("usage.cost is credits: 6.5 credits = $0.0065; a missing, negative or non-number usage is not a usage", () => {
    expect(usageUsdOf({ usage: { cost: 6.5 } }, cfg)).toBe(0.0065);
    for (const bad of [{}, { usage: { cost: -1 } }, { usage: { cost: "6.5" } }, { usage: null }]) expect(usageUsdOf(bad, cfg)).toBeNull();
  });
});

describe("M1 / M2 / M3: one job, one call, one settlement through the real gateway (usage settles, the hold header never adds)", () => {
  it.each([CRAWL, CHAT, SHOP])("%s: submit {data:{job_id}} -> one poll of the status endpoint with that id -> the results are the rows; nothing else is a call", async (id) => {
    const w = world({ polls: [{ status: "running" }, done(3, 0.75)] });
    const r = await run(w, id);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.rows_in_page).toBe(3);
    const polls = w.treg.polls();
    expect(polls).toHaveLength(2);
    expect(polls[0].wire.params).toEqual({ id: "j1" });
    expect(polls[0].wire.method).toBe("GET");
    expect(JSON.parse((await w.store.getFile(MISSION, RAW_PATH(r.call_id)))!)).toEqual(pages(3));
    const l = await ledgers(w);
    expect(l.calls).toHaveLength(1);
    expect(l.calls[0].endpoint_id).toBe(id);
    expect(l.budget).toBe(0.00075);
    expect(l.committed).toEqual([0.00075]);
    expect(l.callRows).toEqual([0.00075]);
    expect((r as { charge_usd?: number }).charge_usd).toBe(0.00075);
  });
  it.each([[1, 0.5, 0.0005], [25, 6.5, 0.0065]])("M1/M2 web.crawl %i page(s): usage %d credits -> $%d booked once on every ledger", async (n, usage, usd) => {
    const w = world({ budgetUsd: executionBudgetUsd(Math.ceil(n * 3.575 * 1.15)), polls: [done(n, usage)] });
    const r = await run(w, CRAWL, crawlParams(n));
    expect(r.ok && r.rows_in_page).toBe(n);
    const l = await ledgers(w);
    expect([l.budget, ...l.committed, ...l.callRows]).toEqual([usd, usd, usd]);
  });
  it("M3: done with results [] -> ok, 0 rows, no envelope row; usage 0.25 credits (the crawl fee) booked once", async () => {
    const w = world({ polls: [done(0, 0.25)] });
    const r = await run(w);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.rows_in_page).toBe(0);
    expect(JSON.parse((await w.store.getFile(MISSION, RAW_PATH(r.call_id)))!)).toEqual([]);
    expect((await ledgers(w)).budget).toBe(0.00025);
  });
});

describe("M6: the job's ONE charge, for both attribution cases (PLAN-v3 §0 table)", () => {
  it.each([
    ["M6u usage separate: hold header 0.0065 on submit, polls 0, usage 3.25 credits", { submitCostMicro: 6500, polls: [done(3, 3.25)] }, 0.00325],
    ["M6h no usage: submit header 0.001 + terminal poll header 0.002", { submitCostMicro: 1000, polls: [done(3, undefined, { costMicro: 2000 })] }, 0.003],
    ["M6e header = usage: terminal poll header 0.0065 and usage 6.5 credits", { submitCostMicro: 0, polls: [done(3, 6.5, { costMicro: 6500 })] }, 0.0065],
  ] as const)("%s -> booked once", async (_name, o, usd) => {
    const w = world({ ...o, polls: [...o.polls] });
    expect((await run(w)).ok).toBe(true);
    const l = await ledgers(w);
    expect([l.budget, ...l.committed, ...l.callRows]).toEqual([usd, usd, usd]);
  });
  it("M6t the job never finishes by the deadline: the charge is unknown, the WHOLE reservation stays booked on every ledger, no raw file", async () => {
    const w = world({ budgetUsd: 0.05, polls: [{ status: "running" }] });
    const r = await run(w);
    expect(r.ok).toBe(false);
    expect((r as { http_status?: number }).http_status).toBe(504);
    const l = await ledgers(w);
    const reserved = w.rec.rows[0].reservedUsd;
    expect(reserved).toBeGreaterThan(0.0065);
    expect([l.budget, ...l.committed, ...l.callRows]).toEqual([reserved, reserved, reserved]);
    expect(await w.store.getFile(MISSION, RAW_PATH(r.call_id))).toBeNull();
  });
  it("M6r a refused submit (402 route_max_cost, the header below the hold) books 0 and sends no poll", async () => {
    const w = world({ budgetUsd: 0.005, polls: [done(1, 0.5)] });
    const r = await run(w, CRAWL, crawlParams(25));
    expect(r.ok).toBe(false);
    expect(w.treg.polls()).toHaveLength(0);
    expect((await ledgers(w)).budget).toBe(0);
  });
  it.each([["failed", 1.0], ["cancelled", 0.5]])("M6f a %s job (billed failure): usage %d credits booked once, 0 rows, no raw file", async (status, usage) => {
    const w = world({ polls: [{ status, usage }] });
    const r = await run(w);
    expect(r.ok).toBe(false);
    expect((await ledgers(w)).budget).toBe(Number((usage * 0.001).toFixed(9)));
    expect(await w.store.getFile(MISSION, RAW_PATH(r.call_id))).toBeNull();
  });
  it("M6x restart while the job runs: the claim written before the send has no receipt, so a fresh reader counts the whole reservation and the phase is unproven", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const w = world({ budgetUsd: 0.05, recordsSpend: true, polls: [done(2, 0.75)] });
    const realCall = w.treg.call.getMockImplementation()!;
    w.treg.call.mockImplementation(async (o: TregCallOptions) => { if (o.endpointId === POLL) await gate; return realCall(o); });
    const pending = run(w);
    await new Promise((r) => setTimeout(r, 20));
    const mid = await readFundedExposure(w.store, MISSION, "execution", await w.store.listCalls(MISSION));
    expect(mid.proven).toBe(false);
    expect(mid.totalMicros).toBe(Math.round(w.rec.rows[0].reservedUsd * 1e6));
    release();
    expect((await pending).ok).toBe(true);
    const after = await readFundedExposure(w.store, MISSION, "execution", await w.store.listCalls(MISSION));
    expect(after.proven).toBe(true);
    expect(after.totalMicros).toBe(750);
  });
  it("M6 retry: job 1 times out, job 2 finishes; two calls, two receipts (reservation, then usage); never merged", async () => {
    const w = world({ budgetUsd: 0.05, polls: [{ status: "running" }] });
    const first = await run(w);
    expect(first.ok).toBe(false);
    const reserved = w.rec.rows[0].reservedUsd;
    const w2 = world({ store: w.store, budgetUsd: 0.05, polls: [done(3, 1.0)] });
    w2.rec.rows.push(...w.rec.rows);
    const second = await run(w2);
    expect(second.ok).toBe(true);
    const calls = (await w.store.listCalls(MISSION)).filter((c) => c.status !== "refused").map((c) => Number(c.cost_usd));
    expect(calls).toEqual([reserved, 0.001]);
  });
});

describe("P0-1: what is not a usable answer never looks like one (typed failures, no raw file)", () => {
  it.each([
    ["job id missing (ok submit, no id)", { submitBody: { data: { status: "pending" } }, polls: [done(1, 0.5)] }, 0],
    ["a refused poll (404)", { polls: [{ http: 404 }] }, 1],
    ["truncated terminal answer", { polls: [done(2, 0.75, { truncated: true })] }, 1],
    ["a finished job whose results are not an array", { polls: [{ status: "done", results: { a: 1 }, usage: 0.5 }] }, 1],
  ] as const)("%s -> ok:false, 0 rows, no raw file", async (_n, o, polls) => {
    const w = world({ budgetUsd: 0.05, ...o, polls: [...o.polls] } as unknown as FakeOpts);
    const r = await run(w);
    expect(r.ok).toBe(false);
    expect(w.treg.polls()).toHaveLength(polls);
    expect(await w.store.getFile(MISSION, RAW_PATH(r.call_id))).toBeNull();
  });
  it("M9 a truncated answer still books its usage (and only it)", async () => {
    const w = world({ polls: [done(2, 0.75, { truncated: true })] });
    await run(w);
    expect((await ledgers(w)).budget).toBe(0.00075);
  });
  it("M1f a poll that throws, answers 5xx or an unreadable body keeps polling; the deadline ends it with the reservation booked", async () => {
    const w = world({ budgetUsd: 0.05, polls: [{ throws: true }, { http: 503 }, { body: null }, { body: "oops" }] });
    const r = await run(w);
    expect((r as { http_status?: number }).http_status).toBe(504);
    expect(w.treg.polls().length).toBeGreaterThan(4);
  });
  it("M1w the results cannot be saved: raw_unsaved, ok:false, no call id with rows; its usage is booked", async () => {
    const w = world({ polls: [done(2, 0.75)] });
    const put = w.store.putFile.bind(w.store);
    w.store.putFile = async (m, p, c, t) => { if (p.startsWith("raw/")) throw new Error("storage down"); return put(m, p, c, t); };
    const r = await run(w);
    expect(r.ok).toBe(false);
    expect(await w.store.getFile(MISSION, RAW_PATH(r.call_id))).toBeNull();
    expect((await ledgers(w)).budget).toBe(0.00075);
  });
});

describe("P0-2: one sealed size, and the header funds the provider's hold", () => {
  it.each([[undefined], [0], [26], [2.5], ["5"], [-1]])("M11 a web.crawl call with max_pages %j is refused before any reservation or request", async (n) => {
    const w = world({ polls: [done(1, 0.5)] });
    const r = await run(w, CRAWL, { url: "https://a.example", ...(n === undefined ? {} : { max_pages: n }) });
    expect(r.ok).toBe(false);
    expect("refused" in r && r.refused).toBe("missing_params");
    expect(w.treg.call).not.toHaveBeenCalled();
    expect(w.rec.rows).toHaveLength(0);
  });
  // DT-20261218-treg-price-holds (revision 7, D-0649): a crawl is billed 0.0019 USD at least (TREG's crawl fee), so 1 page is estimated at the minimum
  it("M11 the estimate is the sealed size x $0.0005, at least the 0.0019 USD crawl minimum (never the 10-row default)", () => {
    const e = catalog.byId.get(CRAWL)!;
    expect(estimateCallUsd(e, crawlParams(1), catalog)).toBeCloseTo(0.0019, 12);
    expect(estimateCallUsd(e, crawlParams(4), catalog)).toBeCloseTo(0.002, 12);
    expect(estimateCallUsd(e, crawlParams(25), catalog)).toBeCloseTo(0.0125, 12);
  });
  it("M11 for every approved count 1..25 at 3.575 points, the execution money (the header) covers the provider's plain hold, and the real gateway's submit is accepted", async () => {
    for (let n = 1; n <= 25; n += 1) {
      const money = executionBudgetUsd(Math.ceil(n * 3.575 * 1.15));
      expect(money, `n=${n}`).toBeGreaterThanOrEqual(0.00025 * (n + 1));
      const w = world({ budgetUsd: money, polls: [done(n, 0.25 * (n + 1))] });
      const r = await run(w, CRAWL, crawlParams(n));
      expect(r.ok, `n=${n}`).toBe(true);
      expect(w.treg.sent[0].wire.params).toMatchObject({ max_pages: n });
    }
  });
  it("M2h hard pages measured by the sample raise the quote, so execution money covers a hard-page job; M2o an overrun is booked as it is and the next call is refused", async () => {
    const hardUsd = 0.00025 + 0.0037 * 25;
    const unit = Math.max(0.0005, hardUsd / 25) * 1.3 * 5500;
    const money = executionBudgetUsd(Math.ceil(25 * unit * 1.15));
    expect(money).toBeGreaterThanOrEqual(hardUsd);
    const plain = world({ budgetUsd: executionBudgetUsd(Math.ceil(25 * 3.575 * 1.15)), polls: [done(25, hardUsd * 1000)] });
    expect((await run(plain, CRAWL, crawlParams(25))).ok).toBe(true);
    expect((await ledgers(plain)).budget).toBeCloseTo(hardUsd, 9);
    const next = await run(plain, CRAWL, crawlParams(1));
    expect(next.ok).toBe(false);
    expect("refused" in next && next.refused).toBe("over_budget");
  });
  it("sealJobSize: the asked count, clamped to 1..25; no count -> 25; other endpoints untouched", () => {
    const e = catalog.byId.get(CRAWL)!;
    expect(sealJobSize(e, { url: "u" }, 10)).toEqual({ url: "u", max_pages: 10 });
    expect(sealJobSize(e, { url: "u", max_pages: 500 }, 100)).toEqual({ url: "u", max_pages: 25 });
    expect(sealJobSize(e, { url: "u" }, null)).toEqual({ url: "u", max_pages: 25 });
    expect(sealJobSize(e, { url: "u" }, 0)).toEqual({ url: "u", max_pages: 25 });
    expect(sealJobSize(catalog.byId.get(CHAT)!, { prompt: "p" }, 10)).toEqual({ prompt: "p" });
  });
});

describe("M12: the deadline (180 s) with real latency: no poll after it, a late answer is not read", () => {
  it("5 s latency, 10 s interval, done visible at the 11th poll (answer at ~170 s) -> success; every poll's time limit fits what is left", async () => {
    const w = world({ latencyMs: 5_000, polls: [...Array(10).fill({ status: "running" }), done(2, 0.75)] });
    const r = await run(w);
    expect(r.ok).toBe(true);
    const start = w.treg.sent[0].at + 5_000;
    for (const p of w.treg.polls()) {
      expect(p.at - start).toBeLessThanOrEqual(180_000 - 1_000);
      expect(Number(p.wire.timeoutMs)).toBeLessThanOrEqual(180_000 - (p.at - start));
    }
  });
  it("an answer that comes back after the deadline is not read: timeout, the reservation booked", async () => {
    const w = world({ budgetUsd: 0.05, latencyMs: 9_000, polls: [...Array(9).fill({ status: "running" }), done(2, 0.75)] });
    const r = await run(w);
    expect((r as { http_status?: number }).http_status).toBe(504);
  });
  it("a scheduler that oversleeps never sends after the deadline", async () => {
    const w = world({ budgetUsd: 0.05, oversleepMs: 15_000, polls: [{ status: "running" }] });
    await run(w);
    const start = w.treg.sent[0].at;
    for (const p of w.treg.polls()) expect(p.at - start).toBeLessThan(180_000);
  });
});

describe("M10: the status poll of a job-only source is internal; other async polls are unchanged", () => {
  it("M10a a direct call to crawl4ai.web.crawl.status with another mission's job id is refused at admission: no request, no reservation", async () => {
    const w = world({ polls: [done(1, 0.5)] });
    const r = await w.gateway.tregCall({ endpoint_id: POLL, params: { id: "j_other_mission" } });
    expect(r.ok).toBe(false);
    expect("refused" in r && r.refused).toBe("blocked");
    expect(w.treg.call).not.toHaveBeenCalled();
    expect(w.rec.rows).toHaveLength(0);
  });
  it("M10c the fence is ONLY the job-only polls: sixtyfour.jobs.get and the dataforseo task-get polls are not in it", () => {
    const fenced = jobPollIdsOf(catalog);
    // O-GH-LIST S3: the fiber GitHub -> LinkedIn trigger is job-only now (overlay async_config), so its poll joins the fence
    expect([...fenced].sort()).toEqual([POLL, "fiber-ai.people.github.to_linkedin.poll"].sort());
    for (const id of ["sixtyfour.jobs.get", "dataforseo.x.serp-google-jobs-task-get-advanced", "replicate.predictions.get"]) expect(fenced.has(id), id).toBe(false);
  });
  it("M10d describe_endpoint refuses the job-only poll and still describes the job tool itself", () => {
    expect(toolDescribeEndpoint({ id: POLL }, NOT_ADMIN, catalog).ok).toBe(false);
    expect(toolDescribeEndpoint({ id: CRAWL }, NOT_ADMIN, catalog).ok).toBe(true);
  });
});

describe("M14: synchronous and other async endpoints keep today's path (no job run, no poll)", () => {
  it("crawl4ai.web.search: one request, its own header charge", async () => {
    const w = world({ polls: [done(1, 0.5)] });
    w.treg.call.mockImplementation(async () => ({ ok: true, httpStatus: 200, tregCallId: "t", costMicro: 300, latencyMs: 1, data: { results: [{ url: "https://x.example", title: "x" }] }, isRouteMaxCost: false, isPlatformBalanceLow: false }));
    const r = await w.gateway.tregCall({ endpoint_id: "crawl4ai.web.search", params: { q: "x" } });
    expect(r, JSON.stringify(r)).toMatchObject({ ok: true });
    expect(w.treg.call).toHaveBeenCalledTimes(1);
    expect((await ledgers(w)).budget).toBe(0.0003);
  });
});

describe("D-0528 pin: a non-job sync and a non-job async endpoint keep base's estimate, admission and reservation (values measured on base 35e9f7fc with this same harness)", () => {
  const BASE: Array<{ id: string; params: Record<string, unknown>; data: unknown; estimate: number; ok: boolean; calls: number; header: number[]; reserved: number[]; committed: number[]; refused: string | null }> = [
    { id: "crawl4ai.web.search", params: { q: "x" }, data: { results: [{ url: "https://x.example", title: "x" }] }, estimate: 0.00089 /* DT-20261216-treg-repricing (revision 6): 0.00015 on base; the 0.05 USD header holds (20 x 0.00089 < 0.05) */, ok: true, calls: 1, header: [0.05], reserved: [0.05], committed: [0.00015], refused: null },
    { id: "dataforseo.x.serp-google-jobs-task-post", params: { keyword: "data engineer", location_code: 2818, language_code: "ar" }, data: { tasks: [{ id: "t1", status_code: 20100, result: null }] }, estimate: 0.0006, ok: true, calls: 1, header: [0.001] /* DT-20261219-treg-undercharge-sweep (B2): the header is capped at 1.2 x 0.0006, at least 0.001 (was the 0.05 default) */, reserved: [0.001], committed: [0.00015], refused: null },
    { id: "crawl4ai.web.scrape.job.start", params: { urls: ["https://a.example"] }, data: { job_id: "j1", status: "done", usage: { cost: 0.15 } }, estimate: 0.19 /* DT-20261219-treg-undercharge-sweep (rev 10, D-0651): 0.075 -> 0.19 a call; still blocked, nothing sent */, ok: false, calls: 0, header: [], reserved: [], committed: [], refused: "blocked" },
  ];
  it.each(BASE)("$id", async (c) => {
    const store = createMemoryStore();
    store.missions.set("m", newMission({ id: "m", user_id: USER_ID, request_text: "x", status: "executing", job_id: "j" }));
    const rec = fakeRecorder({ dailyCapUsd: 100 });
    const sent: TregCallOptions[] = [];
    const call = vi.fn(async (o: TregCallOptions): Promise<TregCallResult> => { sent.push(o); return { ok: true, httpStatus: 200, tregCallId: "t", costMicro: 150, latencyMs: 1, data: c.data, isRouteMaxCost: false, isPlatformBalanceLow: false }; });
    const gw = createGateway({ store, client: CLIENT, missionId: "m", userId: USER_ID, jobId: "j", phase: "execution", access: NOT_ADMIN, catalog, budget: createJobCallBudget({ ceilingUsd: 1, spentUsd: 0 }), recorder: rec.recorder, commit: rec.commit, call, defaultPurpose: "t", counter: { seq: 0 } } as Parameters<typeof createGateway>[0]);
    const r = await gw.tregCall({ endpoint_id: c.id, params: c.params });
    expect(estimateCallUsd(catalog.byId.get(c.id)!, c.params, catalog)).toBe(c.estimate);
    expect({ ok: r.ok, calls: sent.length, header: sent.map((s) => Number(s.routeMaxCostUsd)), wire: sent.map((s) => s.params), reserved: rec.rows.map((x) => x.reservedUsd), committed: rec.rows.map((x) => x.committedUsd), refused: (r as { refused?: string }).refused ?? null })
      .toEqual({ ok: c.ok, calls: c.calls, header: c.header, wire: c.calls ? [c.params] : [], reserved: c.reserved, committed: c.committed, refused: c.refused });
  });
  const T7_NON_JOB: Array<{ kind: string; id: string; params: Record<string, unknown>; data: unknown; booked: number; reserved: number; digest: Record<string, unknown> }> = [
    {
      kind: "sync",
      id: "crawl4ai.web.search",
      params: { q: "x" },
      data: { results: [{ url: "https://x.example", title: "x" }] },
      booked: 0.00015,
      reserved: 0.05,
      digest: { q: "x", __params_sig: "a69fbbcf7209c6f659a75067c9fa0303" },
    },
    {
      kind: "async non-job-only",
      id: "dataforseo.x.serp-google-jobs-task-post",
      params: { keyword: "data engineer", location_code: 2818, language_code: "ar" },
      data: { tasks: [{ id: "t1", status_code: 20100, result: null }] },
      booked: 0.00015,
      reserved: 0.001, // DT-20261219-treg-undercharge-sweep (B2): reserve = the capped header, 1.2 x 0.0006 at least 0.001 (was 0.05)
      digest: { keyword: "data engineer", location_code: 2818, language_code: "ar", __params_sig: "b8dbc77bccd8e59c4c722172cdca6c87" },
    },
    {
      kind: "ordinary listing",
      id: "dataforseo.x.serp-google-maps-live-advanced",
      params: { keyword: "coffee", location_code: 2840, language_code: "en" },
      data: { tasks: [{ result: [{ items: [{ title: "Cafe", place_id: "p1" }] }] }] },
      booked: 0.00015,
      reserved: 0.0024, // DT-20261219-treg-undercharge-sweep (B2): reserve = the capped header, 1.2 x 0.002 (was 0.05)
      digest: { keyword: "coffee", location_code: 2840, language_code: "en", __params_sig: "7b5530f047c6820a0082a9110b7d66e6" },
    },
  ];
  it.each(T7_NON_JOB)("T7 $kind ($id): call-row params deep-equal base (no cost_basis), same amounts, no treg_job_charge log", async (c) => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const w = world({ polls: [] });
      w.treg.call.mockImplementation(async () => ({ ok: true, httpStatus: 200, tregCallId: "t", costMicro: 150, latencyMs: 1, data: c.data, isRouteMaxCost: false, isPlatformBalanceLow: false }));
      const r = await w.gateway.tregCall({ endpoint_id: c.id, params: c.params });
      expect(r.ok).toBe(true);
      const l = await ledgers(w);
      expect(l.calls).toHaveLength(1);
      expect(Object.keys(l.calls[0].params_digest)).not.toContain("cost_basis");
      expect(l.calls[0].params_digest).toStrictEqual(c.digest);
      expect({ budget: l.budget, committed: l.committed, reserved: w.rec.rows.map((x) => x.reservedUsd), callRows: l.callRows })
        .toStrictEqual({ budget: c.booked, committed: [c.booked], reserved: [c.reserved], callRows: [c.booked] });
      expect(log.mock.calls.some((a) => String(a[0]).includes("treg_job_charge"))).toBe(false);
    } finally { log.mockRestore(); }
  });
});


describe("Gate 2 P0-2: the VALIDATED sample params reach every runnable copy, sealed at the approved count, and the real gateway runs them", () => {
  const crawl = catalog.byId.get(CRAWL)!;
  const step = (total: number) => ({ key: "pages", title_ar: "صفحات الموقع", platform: crawl.platform, capability: crawl.capability, parent: null, deliver: true, count: { total, per_parent: null, all: false }, source: null, topic: null, search_terms: [], period: null });
  async function sampleThenRun(optionParams: Record<string, unknown>, total: number) {
    const probed: Array<Record<string, unknown>> = [];
    const got = await probeStep(step(total) as never, [{ endpoint: crawl, params: optionParams, cursor: null, parent: null, more: [], notCarried: [] } as never], null, {
      probe: async (_id: string, params: Record<string, unknown>) => { probed.push(params); return { ok: true, call_id: "call_s", rows_in_page: 2, has_more: false, next_cursor: null }; },
      readPage: async () => pages(2), catalog, log: () => undefined,
    } as never, { left: 4 });
    if (!got) throw new Error("no sample");
    const b = { step: step(total), option: got.option, mapCode: "return []", columns: [{ key: "url", title_ar: "الرابط" }], carryKeys: [], sampleRows: [{ url: "https://a.example/p0" }], rowsPerPage: 2, callIds: got.callIds, hasMore: false,
      sample: { rowsPerPage: 2, chargedUsd: 0.00075, checkedParams: got.checkedParams } } as never;
    const card = assemblePlan({ understanding_ar: "صفحات موقع", assumptions_ar: [], steps: [step(total)] } as never, [b], [], undefined, [], undefined, catalog);
    const w = world({ budgetUsd: 0.05, polls: [done(2, 0.75)] });
    const engine = card.stages[0].engine!;
    const r = await w.gateway.tregCall({ endpoint_id: engine.endpoint_id, params: engine.params });
    return { probed, option: got.option.params, engine: engine.params, ok: r.ok, submits: w.treg.sent.filter((x) => x.wire.endpointId === CRAWL).map((x) => x.wire.params), transportCalls: w.treg.call.mock.calls.length };
  }
  it("an option with NO count field, 3 pages asked: sample, card recipe and dispatch all read 3; one submit and one poll", async () => {
    const r = await sampleThenRun({ url: "https://a.example" }, 3);
    expect(r.probed).toEqual([{ url: "https://a.example", max_pages: 3 }]);
    expect(r.option).toEqual({ url: "https://a.example", max_pages: 3 });
    expect(r.engine).toEqual({ url: "https://a.example", max_pages: 3 });
    expect([r.ok, r.submits, r.transportCalls]).toEqual([true, [{ url: "https://a.example", max_pages: 3 }], 2]);
  });
  it("an option with a DIFFERENT valid count (7), 3 pages asked: the stale 7 never reaches the card or the dispatch", async () => {
    const r = await sampleThenRun({ url: "https://a.example", max_pages: 7 }, 3);
    expect([r.probed[0].max_pages, r.option.max_pages, r.engine.max_pages, r.submits[0]]).toEqual([3, 3, 3, { url: "https://a.example", max_pages: 3 }]);
    expect(r.ok).toBe(true);
  });
  it("100 asked: the card is 25 pages and every copy reads 25", async () => {
    const r = await sampleThenRun({ url: "https://a.example" }, 100);
    expect([r.probed[0].max_pages, r.engine.max_pages, r.submits[0]?.max_pages]).toEqual([25, 25, 25]);
  });
  it("sealJobCopies reseals the recipe, its job-only alternatives and the side copies at the stage's count; another stage is returned as it is", () => {
    const stage: { planned_rows: number; engine: unknown; paid_sources?: unknown } = { planned_rows: 4, engine: { endpoint_id: CRAWL, params: { url: "u" }, alternatives: [{ endpoint_id: CRAWL, params: { url: "v", max_pages: 9 } }, { endpoint_id: "crawl4ai.web.search", params: { q: "x" } }] },
      paid_sources: { with_paid: { alternatives: [{ endpoint_id: CRAWL, params: { url: "w", max_pages: 25 } }] } } };
    const other: { planned_rows: number; engine: unknown; paid_sources?: unknown } = { planned_rows: 4, engine: { endpoint_id: "crawl4ai.web.search", params: { q: "x" } } };
    const [a, b] = sealJobCopies([stage, other], catalog);
    expect(a.engine).toEqual({ endpoint_id: CRAWL, params: { url: "u", max_pages: 4 }, alternatives: [{ endpoint_id: CRAWL, params: { url: "v", max_pages: 4 } }, { endpoint_id: "crawl4ai.web.search", params: { q: "x" } }] });
    expect(a.paid_sources).toEqual({ with_paid: { alternatives: [{ endpoint_id: CRAWL, params: { url: "w", max_pages: 4 } }] } });
    expect(b).toBe(other);
  });
});

describe("Gate 2 P0-3: the planner waits for a job-only sample under the job's one deadline; ordinary sources keep 30 s", () => {
  const crawl = catalog.byId.get(CRAWL)!;
  const search = catalog.byId.get("crawl4ai.web.search")!;
  const step = { key: "pages", title_ar: "صفحات", platform: "web", capability: crawl.capability, parent: null, deliver: true, count: { total: 2, per_parent: null, all: false }, source: null, topic: null, search_terms: [], period: null };
  async function sampleAfter(endpoint: typeof crawl, params: Record<string, unknown>, ms: number) {
    vi.useFakeTimers();
    try {
      let calls = 0;
      // the production planning seam: no probeTimeoutMs override (agent/src/llmPlanner/run.ts sets none)
      const pending = probeStep({ ...step, capability: endpoint.capability } as never, [{ endpoint, params, cursor: null, parent: null, more: [], notCarried: [] } as never], null, {
        probe: (_id: string) => { calls += 1; return new Promise((resolve) => setTimeout(() => resolve({ ok: true, call_id: "call_late", rows_in_page: 2, has_more: false, next_cursor: null }), ms)); },
        readPage: async () => pages(2), catalog, log: () => undefined,
      } as never, { left: 4 });
      await vi.advanceTimersByTimeAsync(ms + 1_000);
      return { got: await pending, calls };
    } finally { vi.useRealTimers(); }
  }
  it("production sets no override, and the limits are the job's deadline + grace (195 s) for a job-only source, 30 s otherwise", () => {
    expect(readFileSync("agent/src/llmPlanner/run.ts", "utf8")).not.toContain("probeTimeoutMs");
    expect(probeTimeoutMsOf(crawl)).toBe(195_000);
    expect(probeTimeoutMsOf(crawl, 30)).toBe(195_000);
    expect(probeTimeoutMsOf(search)).toBe(PLANNER_PROBE_TIMEOUT_MS);
    expect(PLANNER_PROBE_TIMEOUT_MS).toBe(30_000);
  });
  it("a crawl that finishes after 45 s (inside the job limit) is a real sample", async () => {
    const r = await sampleAfter(crawl, { url: "https://a.example" }, 45_000);
    expect(r.got?.option.endpoint.id).toBe(CRAWL);
    expect(r.calls).toBe(1);
  });
  it("COUNTER an ordinary source that answers after 45 s is still dropped at 30 s", async () => {
    const r = await sampleAfter(search, { q: "x" }, 45_000);
    expect(r.got).toBeNull();
  });
  it("COUNTER a crawl past the job limit (200 s) is dropped", async () => {
    const r = await sampleAfter(crawl, { url: "https://a.example" }, 200_000);
    expect(r.got).toBeNull();
  });
});

describe("Gate 2 P0-4: the REAL transport never sends after the job's deadline, Retry-After included; ordinary retries are unchanged", () => {
  const cfg = { ...(catalog.byId.get(CRAWL)!.async_config as unknown as JobConfig), max_age: 12 };
  const respond = (status: number, body: unknown, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
  async function withFetch<T>(handler: (url: string, init: RequestInit) => Response, body: (sent: number[]) => Promise<T>): Promise<{ out: T; sent: number[] }> {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.parse("2026-12-09T12:00:00Z"));
    const sent: number[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => { sent.push(Date.now()); return handler(String(url), init); });
    try { return { out: await body(sent), sent }; } finally {
      vi.stubGlobal("fetch", () => { throw new Error("a real network call was attempted"); });
      vi.useRealTimers();
    }
  }
  const sleep = async (ms: number) => { vi.setSystemTime(Date.now() + ms); };
  const base = { userId: USER_ID, jobId: "job_c4ai", token: "fake-token" };
  it("a 12 s job: the poll at 10 s gets 429 Retry-After 10; no second request is sent, and the job ends as a timeout with nothing after 12 s", async () => {
    const { out, sent } = await withFetch((url) => (/crawl\.status/.test(url) ? respond(429, { error: "rate_limited" }, { "retry-after": "10" }) : respond(200, { data: { job_id: "j1", status: "pending" } })), async () => {
      const t0 = Date.now();
      const r = await runTregJob({ cfg, call: (w) => executeTregCall({ ...w, sleep }), wire: { ...base, endpointId: CRAWL, method: "POST", params: { url: "https://a.example", max_pages: 1 }, routeMaxCostUsd: 0.01, singleAttempt: true } as TregCallOptions, requestTimeoutMs: 90_000, clock: { now: () => Date.now(), sleep } });
      return { r, t0 };
    });
    expect(out.r.failure).toBe("job_timeout");
    expect(sent.map((t) => t - out.t0)).toEqual([0, 10_000]);
    for (const t of sent) expect(t - out.t0).toBeLessThan(12_000);
  });
  it("COUNTER the same 429 Retry-After 10 on an ordinary call (no deadline): the transport waits 10 s and retries once, as before", async () => {
    let n = 0;
    const { out, sent } = await withFetch(() => { n += 1; return n === 1 ? respond(429, { error: "rate_limited" }, { "retry-after": "10" }) : respond(200, { results: [] }, { "x-treg-cost-micro": "150" }); }, async () => {
      const t0 = Date.now();
      const r = await executeTregCall({ ...base, endpointId: "crawl4ai.web.search", method: "GET", params: { q: "x" }, sleep, routeMaxCostUsd: 0.01, singleAttempt: true });
      return { r, t0 };
    });
    expect(sent.map((t) => t - out.t0)).toEqual([0, 10_000]);
    expect(out.r.ok).toBe(true);
  });
  it("requestTimeoutOf: the per-request limit clipped to the deadline; unchanged without one", () => {
    expect(requestTimeoutOf(90_000, undefined, 0)).toBe(90_000);
    expect(requestTimeoutOf(90_000, 5_000, 0)).toBe(5_000);
    expect(requestTimeoutOf(undefined, 5_000, 0)).toBe(5_000);
    expect(requestTimeoutOf(90_000, 5_000, 9_000)).toBe(1);
  });
});

describe("DT-20261212-crawl4ai-usage-cost F1/F2 (D-0540): a job-only call row says where its booked amount came from; every amount stays base's (T5, values measured on base fb011d0c with this same harness)", () => {
  const unknownPolls = (w: ReturnType<typeof world>) => {
    const real = w.treg.call.getMockImplementation()!;
    w.treg.call.mockImplementation(async (o: TregCallOptions) => { const r = await real(o); return o.endpointId === POLL ? { ...r, costUnreported: true } : r; });
  };
  const SIG3 = "06ae4959509f6624a5a344e700f0eb22";
  // base fb011d0c: charge_usd (planner-facing), budget, provider_costs commit, call row; the reservation is 0.05 in every case
  const CASES: Array<{ name: string; mk: () => ReturnType<typeof world>; ok: boolean; charge: number | null; booked: number; basis: string; failure?: string }> = [
    { name: "T1 finished, usage 3.25 credits, hold header 0.0065 on submit", mk: () => world({ submitCostMicro: 6500, polls: [done(3, 3.25)] }), ok: true, charge: 0.00325, booked: 0.00325, basis: "usage" },
    { name: "T2 finished, no usage, submit 0.001 + terminal poll 0.002", mk: () => world({ submitCostMicro: 1000, polls: [done(3, undefined, { costMicro: 2000 })] }), ok: true, charge: 0.003, booked: 0.003, basis: "headers" },
    { name: "T3 finished, no usage, the terminal poll reports no charge", mk: () => { const w = world({ budgetUsd: 0.05, submitCostMicro: 1000, polls: [done(3)] }); unknownPolls(w); return w; }, ok: true, charge: null, booked: 0.05, basis: "reserved_unknown" },
    { name: "T4 failed job with usage 0.25 credits", mk: () => world({ polls: [{ status: "failed", usage: 0.25 }] }), ok: false, charge: 0.00025, booked: 0.00025, basis: "usage", failure: "the job failed at the source" },
    { name: "T4 COUNTER failed job, no usage, the poll reports no charge", mk: () => { const w = world({ budgetUsd: 0.05, submitCostMicro: 1000, polls: [{ status: "failed" }] }); unknownPolls(w); return w; }, ok: false, charge: null, booked: 0.05, basis: "reserved_unknown", failure: "the job failed at the source" },
    { name: "COUNTER M6t timeout", mk: () => world({ budgetUsd: 0.05, polls: [{ status: "running" }] }), ok: false, charge: null, booked: 0.05, basis: "reserved_unknown", failure: "the job did not finish in time" },
    { name: "COUNTER the transport throws on submit", mk: () => { const w = world({ budgetUsd: 0.05, polls: [done(1, 0.5)] }); w.treg.call.mockImplementation(async () => { throw new Error("socket hang up"); }); return w; }, ok: false, charge: null, booked: 0.05, basis: "reserved_unknown", failure: "the call did not complete (no answer)" },
  ];
  it.each(CASES)("$name -> cost_basis $basis, amounts = base", async (c) => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const w = c.mk();
      const r = await run(w);
      const l = await ledgers(w);
      expect(r.ok).toBe(c.ok);
      // T5 money pin: strictly base's values on every ledger and the planner-facing charge
      expect((r as { charge_usd?: number | null }).charge_usd).toStrictEqual(c.charge);
      expect((r as { reserved_usd?: number }).reserved_usd).toStrictEqual(0.05);
      expect({ budget: l.budget, committed: l.committed, reserved: w.rec.rows.map((x) => x.reservedUsd), callRows: l.callRows })
        .toStrictEqual({ budget: c.booked, committed: [c.booked], reserved: [0.05], callRows: [c.booked] });
      expect(w.rec.commit).toHaveBeenCalledTimes(1);
      // the flag is the LAST key; the inputs' signature is base's (compiled.ts reuse is unchanged)
      expect(l.calls).toHaveLength(1);
      expect(l.calls[0].params_digest).toStrictEqual({ url: "https://a.example", max_pages: 3, ...(c.failure ? { _failure: c.failure } : {}), cost_basis: c.basis, __params_sig: SIG3 });
      const lines = log.mock.calls.map((a) => String(a[0])).filter((s) => s.includes("treg_job_charge")).map((s) => JSON.parse(s));
      expect(lines).toStrictEqual([{ tag: "treg_job_charge", endpointId: CRAWL, callId: l.calls[0].id.split(":").pop(), basis: c.basis, bookedUsd: c.booked, reservedUsd: 0.05 }]);
    } finally { log.mockRestore(); }
  });
  it("T6 replay: the source answers done on every poll -> the first terminal answer is read once: one poll, one commit, one call row, usage booked once", async () => {
    const w = world({ polls: [done(3, 1.0), done(3, 1.0)] });
    const r = await run(w);
    expect(r.ok).toBe(true);
    expect(w.treg.polls()).toHaveLength(1);
    expect(w.rec.commit).toHaveBeenCalledTimes(1);
    const l = await ledgers(w);
    expect(l.calls).toHaveLength(1);
    expect([l.budget, ...l.committed, ...l.callRows]).toStrictEqual([0.001, 0.001, 0.001]);
    expect(l.calls[0].params_digest.cost_basis).toBe("usage");
  });
  it("COUNTER a refused submit (no job started): no cost_basis, no log line, 0 booked (= M6r)", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const w = world({ budgetUsd: 0.005, polls: [done(1, 0.5)] });
      expect((await run(w, CRAWL, crawlParams(25))).ok).toBe(false);
      const l = await ledgers(w);
      expect(l.budget).toBe(0);
      expect(l.calls.every((c) => !("cost_basis" in c.params_digest))).toBe(true);
      expect(log.mock.calls.some((a) => String(a[0]).includes("treg_job_charge"))).toBe(false);
    } finally { log.mockRestore(); }
  });
  it("COUNTER a non-job call (crawl4ai.web.search): no cost_basis key, no log line, its own header charge", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const w = world({ polls: [done(1, 0.5)] });
      w.treg.call.mockImplementation(async () => ({ ok: true, httpStatus: 200, tregCallId: "t", costMicro: 300, latencyMs: 1, data: { results: [{ url: "https://x.example", title: "x" }] }, isRouteMaxCost: false, isPlatformBalanceLow: false }));
      expect((await w.gateway.tregCall({ endpoint_id: "crawl4ai.web.search", params: { q: "x" } })).ok).toBe(true);
      const l = await ledgers(w);
      expect(l.budget).toBe(0.0003);
      expect(Object.keys(l.calls[0].params_digest)).not.toContain("cost_basis");
      expect(log.mock.calls.some((a) => String(a[0]).includes("treg_job_charge"))).toBe(false);
    } finally { log.mockRestore(); }
  });
  it("F1 runTregJob: chargeSource is set exactly when chargeUsd is (refused submit: neither)", async () => {
    const cfg = catalog.byId.get(CRAWL)!.async_config as unknown as JobConfig;
    const runOf = async (o: FakeOpts, hold = 0.05) => { const t = fakeTreg(o); return runTregJob({ cfg, call: t.call, wire: { endpointId: CRAWL, method: "POST", params: crawlParams(3), routeMaxCostUsd: hold, userId: USER_ID, jobId: "job_c4ai" }, requestTimeoutMs: 30_000, clock: t.clock }); };
    const u = await runOf({ polls: [done(3, 3.25)] });
    expect([u.chargeUsd, u.chargeSource]).toStrictEqual([0.00325, "usage"]);
    const h = await runOf({ submitCostMicro: 1000, polls: [done(3, undefined, { costMicro: 2000 })] });
    expect([h.chargeUsd, h.chargeSource]).toStrictEqual([0.003, "headers"]);
    const refused = await runOf({ polls: [done(3, 3.25)] }, 0);
    expect([refused.chargeUsd, refused.chargeSource]).toStrictEqual([undefined, undefined]);
  });
});

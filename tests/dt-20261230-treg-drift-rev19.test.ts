import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
vi.hoisted(() => { process.env.JOB_MAX_POINTS_CAP = ""; });
import { createGateway, estimateCallUsd } from "../agent/src/gateway";
import { assemblePlan } from "../agent/src/llmPlanner/planner";
import { createMemoryStore, newMission } from "../agent/src/memoryStore";
import { planNeedsRequote } from "../src/lib/agentMission/catalogPriceGuard";
import { stagePriceInputs, type PricedPlan, type PricedStage } from "../src/lib/agentMission/plan";
import { applyPlanEdits } from "../src/lib/agentMission/planEdit";
import { executionBudgetUsd, priceMissionByCode, settlementCharge } from "../src/lib/agentMission/price";
import { unitCost } from "../src/lib/modelPlanner/pricing";
import { createJobCallBudget } from "../src/lib/server/callBudget";
import { billProblem, sealBillRows } from "../src/lib/treg/billRows";
import { CATALOG_PRICE_REV, loadTregCatalog, loadTregPriceBaseline, PINNED_PRICE_IDS, type CatalogEndpoint, type TregCatalog } from "../src/lib/treg/catalog";
import { LIMIT_PARAM_NAMES } from "../src/lib/treg/limitParamNames";
import { PRICE_SYNC_SHA256 } from "../src/lib/treg/priceRev";
import { priceNanos, validatePriceSyncFile } from "../src/lib/treg/priceSyncFile";
import { cappedCallOf } from "../src/lib/treg/requestCap";
import { withoutBlockedHold } from "../scripts/capabilities/sync-prices";
import type { TregCallOptions } from "../src/functions/shared/tregClient";
import { fakeRecorder, NOT_ADMIN, tregResult, USER_ID } from "./helpers/agentHarness";
import { catalogWithoutRev19, R19_A, R19_B, R19_RETIRED } from "./helpers/rev19";
import { undoRev20 } from "./helpers/rev20";

/**
 * DT-20261230-TREG-DRIFT (Tier A, catalog revision 19; architect/work/DT-20261230-TREG-DRIFT/PLAN.v2.md §5.1, rows R1 to R14). Every id and number below is a literal; the holds are TREG's own public price pages
 * (the plan's evidence/pages/, read again on the ship day). No network, no provider, no model, no money: the gateway runs on a memory store with a fake call.
 */
vi.stubGlobal("fetch", () => { throw new Error("a real network call was attempted"); });

const catalog = loadTregCatalog();
const tool = (id: string): CatalogEndpoint => catalog.byId.get(id)!;
const DFS = "dataforseo.x.";
const LABS = "dataforseo.x.dataforseo-labs-google-";
const OVERVIEW = `${LABS}keyword-overview-live`;
const HUNTER = "hunter.x.multi-domain-search-reveal";
const FOLLOWERS = "x.x.get-users-followers";
const GOOGLE_ADS = "leadmagic.x.google-ads-search";
const COMMENTS = "treg.linkedin.post.comments";
const REACTIONS = "treg.linkedin.post.reactions";
const TIKTOK_USERS = "treg.tiktok.search.users";

/** The list ids (billed per item of a list): [id, list field, max items, estimate and cap at 1 item, at 10, at the maximum]. */
const LISTS: ReadonlyArray<readonly [string, string, number, number, number, number, number, number, number]> = [
  [`${DFS}ai-optimization-ai-keyword-data-keywords-search-volume-live`, "keywords", 1000, 0.0101, 0.01212, 0.011, 0.0132, 0.11, 0.132],
  [`${DFS}backlinks-bulk-pages-summary-live`, "targets", 1000, 0.024036, 0.028844, 0.02436, 0.029232, 0.06, 0.072],
  [`${DFS}backlinks-bulk-referring-domains-live`, "targets", 1000, 0.024036, 0.028844, 0.02436, 0.029232, 0.06, 0.072],
  [`${DFS}backlinks-bulk-spam-score-live`, "targets", 1000, 0.024036, 0.028844, 0.02436, 0.029232, 0.06, 0.072],
  [`${DFS}dataforseo-labs-amazon-bulk-search-volume-live`, "keywords", 1000, 0.01212, 0.014544, 0.0132, 0.01584, 0.132, 0.1584],
  [`${LABS}bulk-keyword-difficulty-live`, "keywords", 1000, 0.01212, 0.014544, 0.0132, 0.01584, 0.132, 0.1584],
  [`${LABS}bulk-traffic-estimation-live`, "targets", 1000, 0.01212, 0.014544, 0.0132, 0.01584, 0.132, 0.1584],
  [`${LABS}historical-bulk-traffic-estimation-live`, "targets", 1000, 0.1212, 0.14544, 0.132, 0.1584, 1.32, 1.584],
  [`${LABS}historical-keyword-data-live`, "keywords", 700, 0.01212, 0.014544, 0.0132, 0.01584, 0.096, 0.1152],
  [OVERVIEW, "keywords", 700, 0.01212, 0.014544, 0.0132, 0.01584, 0.096, 0.1152],
  [`${LABS}search-intent-live`, "keywords", 1000, 0.01212, 0.014544, 0.0132, 0.01584, 0.132, 0.1584],
  [`${DFS}keywords-data-clickstream-data-bulk-search-volume-live`, "keywords", 1000, 0.01212, 0.014544, 0.0132, 0.01584, 0.132, 0.1584],
  [HUNTER, "handles", 100, 0.0245, 0.0294, 0.245, 0.294, 2.45, 2.94],
];
/** The `limit` and `depth` ids: [id, size field, declared default, estimate and cap with no size, max, estimate and cap at max]. */
const SIZED: ReadonlyArray<readonly [string, string, number, number, number, number, number, number]> = [
  [`${DFS}backlinks-domain-intersection-live`, "limit", 100, 0.0276, 0.03312, 1000, 0.06, 0.072],
  [`${DFS}backlinks-domain-pages-summary-live`, "limit", 100, 0.0276, 0.03312, 1000, 0.06, 0.072],
  [`${DFS}backlinks-page-intersection-live`, "limit", 100, 0.0276, 0.03312, 1000, 0.06, 0.072],
  [`${DFS}business-data-google-reviews-task-post`, "depth", 10, 0.00075, 0.0009, 4490, 0.33675, 0.4041],
  [`${DFS}business-data-trustpilot-reviews-task-post`, "depth", 20, 0.00075, 0.0009, 200, 0.0075, 0.009],
  [`${DFS}dataforseo-labs-amazon-related-keywords-live`, "limit", 10, 0.0132, 0.01584, 1000, 0.132, 0.1584],
  [`${LABS}keywords-for-app-live`, "limit", 100, 0.024, 0.0288, 1000, 0.132, 0.1584],
];
/** What TREG holds, from its public price pages: call fee + rows x unit (reviews: whole blocks of 10 or 20). [id, at the default size, at 1 item, at the maximum]. A list has no default size: with no list the maximum is priced. */
const TREG_HOLDS: ReadonlyArray<readonly [string, number, number, number]> = [
  [`${DFS}ai-optimization-ai-keyword-data-keywords-search-volume-live`, 0.11, 0.0101, 0.11],
  [`${DFS}backlinks-bulk-pages-summary-live`, 0.06, 0.024036, 0.06],
  [`${DFS}backlinks-bulk-referring-domains-live`, 0.06, 0.024036, 0.06],
  [`${DFS}backlinks-bulk-spam-score-live`, 0.06, 0.024036, 0.06],
  [`${DFS}backlinks-domain-intersection-live`, 0.0276, 0.024036, 0.06],
  [`${DFS}backlinks-domain-pages-summary-live`, 0.0276, 0.024036, 0.06],
  [`${DFS}backlinks-page-intersection-live`, 0.0276, 0.024036, 0.06],
  [`${DFS}business-data-google-reviews-task-post`, 0.00075, 0.00075, 0.33675],
  [`${DFS}business-data-trustpilot-reviews-task-post`, 0.00075, 0.00075, 0.0075],
  [`${DFS}dataforseo-labs-amazon-bulk-search-volume-live`, 0.132, 0.01212, 0.132],
  [`${DFS}dataforseo-labs-amazon-related-keywords-live`, 0.0132, 0.01212, 0.132],
  [`${LABS}bulk-keyword-difficulty-live`, 0.132, 0.01212, 0.132],
  [`${LABS}bulk-traffic-estimation-live`, 0.132, 0.01212, 0.132],
  [`${LABS}historical-bulk-traffic-estimation-live`, 1.32, 0.1212, 1.32],
  [`${LABS}historical-keyword-data-live`, 0.096, 0.01212, 0.096],
  [OVERVIEW, 0.096, 0.01212, 0.096],
  [`${LABS}keywords-for-app-live`, 0.024, 0.01212, 0.132],
  [`${LABS}search-intent-live`, 0.132, 0.01212, 0.132],
  [`${DFS}keywords-data-clickstream-data-bulk-search-volume-live`, 0.132, 0.01212, 0.132],
  [HUNTER, 2.45, 0.0245, 2.45],
];
/** The B ids: [id, size field, header of a call with no size = 1.2x of 10 rows]. */
const B_CALLS: ReadonlyArray<readonly [string, string, number]> = [
  [GOOGLE_ADS, "limit", 0.3], ["leadmagic.x.jobs-finder", "per_page", 0.3], ["leadmagic.x.meta-ads-search", "limit", 0.3],
  ["x.x.get-activity-subscriptions", "max_results", 0.06], ["x.x.get-lists-followers", "max_results", 0.12], ["x.x.get-lists-members", "max_results", 0.12], ["x.x.get-lists-posts", "max_results", 0.06],
  ["x.x.get-posts-liking-users", "max_results", 0.12], ["x.x.get-posts-reposted-by", "max_results", 0.12], ["x.x.get-posts-reposts", "max_results", 0.06], ["x.x.get-rules", "max_results", 0.06],
  ["x.x.get-spaces-posts", "max_results", 0.06], ["x.x.get-users-affiliates", "max_results", 0.12], ["x.x.get-users-followed-lists", "max_results", 0.06], [FOLLOWERS, "max_results", 0.12],
  ["x.x.get-users-following", "max_results", 0.12], ["x.x.get-users-liked-posts", "max_results", 0.06], ["x.x.get-users-list-memberships", "max_results", 0.06], ["x.x.get-users-owned-lists", "max_results", 0.06],
  ["x.x.search-spaces", "max_results", 0.06], ["x.x.search-users", "max_results", 0.12],
];

const items = (n: number) => Array.from({ length: n }, (_, i) => `k${i}`);

/** The inputs a tool requires, with placeholder values: the gateway refuses a call that misses one. */
const required = (e: CatalogEndpoint): Record<string, unknown> => Object.fromEntries(e.inputs.filter((i) => i.required).map((i) => [i.name, /^array/i.test(String(i.type ?? "")) ? ["a"] : "1"]));

/** A gateway on the committed catalog, a memory store, a fake recorder and a fake provider call that records what would have been sent. */
function rig(budgetUsd: number, chargeUsd = 0.001) {
  const store = createMemoryStore();
  store.missions.set("m1", newMission({ id: "m1", user_id: USER_ID, request_text: "x", status: "executing", job_id: "j1" }));
  const rec = fakeRecorder({ dailyCapUsd: 1000 });
  const budget = createJobCallBudget({ ceilingUsd: budgetUsd, spentUsd: 0 });
  const seen: TregCallOptions[] = [];
  const call = vi.fn(async (opts: TregCallOptions) => { seen.push(opts); return tregResult([{ name: "A" }], chargeUsd); });
  const gateway = createGateway({ store, client: {} as never, missionId: "m1", userId: USER_ID, jobId: "j1", phase: "execution", access: NOT_ADMIN, catalog, budget, recorder: rec.recorder, commit: rec.commit, call, defaultPurpose: "t", counter: { seq: 0 } });
  return { gateway, seen, call, budget };
}
/** The one request the gateway sends for this call, on a budget that never limits it. */
async function sent(id: string, params: Record<string, unknown>): Promise<TregCallOptions> {
  const r = rig(100);
  await r.gateway.tregCall({ endpoint_id: id, params: { ...required(tool(id)), ...params } });
  expect(r.seen.length, `${id} reached the provider call`).toBeGreaterThan(0);
  return r.seen[0];
}

/** A fresh model-planned card of one stage of this tool at `rows`, the sample a page of `rpp` rows charged at the catalog rate (the helpers of tests/dt-20261230-edit-count-price.test.ts). */
const fresh = (e: CatalogEndpoint, rows: number, rpp: number, from: TregCatalog = catalog): PricedPlan => {
  const uc = unitCost(e, from);
  const chargedUsd = uc ? (uc.unit === "call" ? uc.usd : uc.usd * rpp) : 0;
  const params = { q: "test" };
  const built = {
    step: { key: "items", title_ar: "العناصر", platform: e.platform, capability: e.capability?.trim() ? e.capability : `${e.platform}.other`, parent: null, deliver: true, count: { total: rows, per_parent: null, all: false } },
    option: { endpoint: e, params, cursor: null, parent: null, more: [], notCarried: [] },
    mapCode: "return []", columns: [{ key: "id", title_ar: "المعرّف" }], carryKeys: [], sampleRows: [{ id: "1" }], rowsPerPage: rpp, callIds: ["call_0001"], hasMore: rows > rpp,
    sample: { rowsPerPage: rpp, chargedUsd, checkedParams: params },
  };
  return assemblePlan({ understanding_ar: "طلب", assumptions_ar: [], steps: [built.step] } as never, [built as never], [], undefined, [], undefined, from);
};
const card = (p: PricedPlan) => [p.price.unitPricePoints, p.price.maxChargePoints, p.price.reservePoints, p.price.totalCostUsd.toFixed(12), p.stages[0].planned_rows];

describe("R1: the file loads at revision 19", () => {
  it("with revision 20 undone the file is revision 19 byte for byte, and the sha pin matches the exact bytes on disk", () => { // DT-20270101-PRICE-REV20 CHANGED
    const bytes = readFileSync(path.join(process.cwd(), "data/treg/price_sync.json"));
    const file = JSON.parse(bytes.toString("utf8")) as { revision: number; entries: { id: string }[] };
    expect([CATALOG_PRICE_REV, file.revision, file.entries.length]).toEqual([20, 20, 971]);
    const at19 = `${JSON.stringify({ ...file, revision: 19, entries: undoRev20(file.entries) }, null, 2)}\n`;
    expect(createHash("sha256").update(at19).digest("hex")).toBe("e493ea14433151da1fdb2e2b3dbd0b3ea32166b2065e5154a59d4a898ed6dc0d");
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(PRICE_SYNC_SHA256);
    expect([R19_A.length, R19_B.length, R19_RETIRED.length, catalog.retiredIds?.size]).toEqual([20, 21, 51, 51]);
  });
});

describe("R2: a fee above ten unit prices needs sent rows or a counted list", () => {
  const names = new Set(["keywords", "limit", "depth"]);
  const check = (rows: Record<string, unknown>) => billProblem({ rows, call_fee_usd: 0.012 }, 0.0001, names, priceNanos);
  it("accepted with count items or send, refused with neither", () => {
    expect(check({ path: "keywords", default: null, max: 1000, count: "items" })).toBeNull();
    expect(check({ path: "limit", default: 10, max: 1000, send: true })).toBeNull();
    expect(check({ path: "keywords", default: null, max: 1000 })).toBe("bill fee");
    expect(check({ path: "limit", default: 10, max: 1000 })).toBe("bill fee");
  });
});

describe("R3: floor is accepted only as false, with send, on a size-named path", () => {
  const names = new Set(["limit", "depth", "max_results"]);
  const check = (rows: Record<string, unknown>) => billProblem({ rows }, 0.01, names, priceNanos);
  it("false + send + size name passes; true, no send or a depth path is refused", () => {
    expect(check({ path: "max_results", default: 10, max: 100, send: true, floor: false })).toBeNull();
    expect(check({ path: "limit", default: 10, max: 100, send: true, floor: false })).toBeNull();
    expect(check({ path: "limit", default: 10, max: 100, send: true, floor: true })).toBe("bill floor");
    expect(check({ path: "limit", default: 10, max: 100, floor: false })).toBe("bill floor");
    expect(check({ path: "depth", default: 10, max: 100, send: true, floor: false })).toBe("bill floor");
  });
});

/*
 * R4(b): on a partly delivered list TREG bills every item sent (10), we charge delivered rows only (3): today's delivered-only rule, unchanged by this revision.
 */
describe("R4: list ids are priced fee + items x unit", () => {
  it.each(LISTS)("%s: 1, 10 and max items: estimate and 1.2x cap, the same on the gateway", (id, field, max, est1, cap1, est10, cap10, estMax, capMax) => {
    for (const [n, est, cap] of [[1, est1, cap1], [10, est10, cap10], [max, estMax, capMax]] as const) {
      const c = cappedCallOf(id, { [field]: items(n) })!;
      expect(c.estimateUsd, `${n} items`).toBeCloseTo(est, 9);
      expect(c.capUsd, `${n} items`).toBeCloseTo(cap, 9);
      expect(estimateCallUsd(tool(id), sealBillRows(tool(id), { [field]: items(n) }), catalog), `${n} items`).toBeCloseTo(est, 9);
    }
    expect(tool(id).cost!.bill!.rows).toMatchObject({ path: field, max, count: "items" });
  });
  it("the list table is the 13 list ids, the size table the other 7", () => {
    expect([...LISTS.map((x) => x[0]), ...SIZED.map((x) => x[0])].sort()).toEqual([...R19_A].sort());
    expect([LISTS.length, SIZED.length]).toEqual([13, 7]);
  });
  it.each([[OVERVIEW, 191, 50, 141], [HUNTER, 2097, 547, 1550]] as const)("%s partly delivered: a 10-item card with 3 delivered charges 3 rows and releases the rest", (id, reserve, charged, released) => {
    const price = fresh(tool(id), 10, 10).price;
    expect(price.reservePoints).toBe(reserve);
    expect(settlementCharge({ deliveredUnits: 3, unitPricePoints: price.unitPricePoints, reservedPoints: price.reservePoints })).toEqual({ chargedPoints: charged, releasedPoints: released });
  });
  it.each([[OVERVIEW, "keywords", 0.0132, 0.01584], [HUNTER, "handles", 0.245, 0.294]] as const)("%s retry: sealing and capping the sent request again gives the same params, estimate and cap", (id, field, est, cap) => {
    const once = cappedCallOf(id, { [field]: items(10) })!;
    expect(cappedCallOf(id, once.params)).toEqual(once);
    expect([once.estimateUsd, once.capUsd]).toEqual([expect.closeTo(est, 9), expect.closeTo(cap, 9)]);
  });
});

describe("R5: limit and depth ids are priced on the size sent; an omitted size writes the declared default", () => {
  it.each(SIZED)("%s", (id, field, dflt, est, cap, max, estMax, capMax) => {
    const omitted = cappedCallOf(id, {})!;
    expect(omitted.params).toEqual({ [field]: dflt });
    expect([omitted.estimateUsd, omitted.capUsd]).toEqual([expect.closeTo(est, 9), expect.closeTo(cap, 9)]);
    const top = cappedCallOf(id, { [field]: max })!;
    expect(top.params).toEqual({ [field]: max });
    expect([top.estimateUsd, top.capUsd]).toEqual([expect.closeTo(estMax, 9), expect.closeTo(capMax, 9)]);
    expect(sealBillRows(tool(id), {})).toEqual({ [field]: dflt });
  });
});

describe("R4 and R5, G1-r2: for each of the 20 A ids the header the gateway sends is at least TREG's hold", () => {
  const sizeOf = new Map<string, [string, "list" | "size", number]>([...LISTS.map((x) => [x[0], [x[1], "list", x[2]]] as const), ...SIZED.map((x) => [x[0], [x[1], "size", x[5]]] as const)] as never);
  it.each(TREG_HOLDS)("%s: default size, 1 item, maximum", async (id, holdDefault, holdOne, holdMax) => {
    const [field, kind, max] = sizeOf.get(id)!;
    const ask = (n: number) => ({ [field]: kind === "list" ? items(n) : n });
    // a list input the tool requires is given by `ask`; with no size the placeholder of a required list is left out
    const none = rig(100);
    await none.gateway.tregCall({ endpoint_id: id, params: kind === "list" && tool(id).inputs.some((i) => i.required && i.name === field) ? ask(max) : {} });
    expect(Number(none.seen[0].routeMaxCostUsd), "default size").toBeGreaterThanOrEqual(holdDefault);
    expect(Number((await sent(id, ask(1))).routeMaxCostUsd), "1 item").toBeGreaterThanOrEqual(holdOne);
    expect(Number((await sent(id, ask(max))).routeMaxCostUsd), "maximum").toBeGreaterThanOrEqual(holdMax);
  });
  it("the hold table is the 20 A ids", () => {
    expect(TREG_HOLDS.map((x) => x[0]).sort()).toEqual([...R19_A].sort());
  });
});

describe("R6: the quote of a B id is the same with and without its new entry", () => {
  const before = catalogWithoutRev19();
  it.each(B_CALLS)("%s: 1, 10, 100 and 1000 rows", (id, field) => {
    expect(tool(id).cost!.bill!.rows).toMatchObject({ path: field, default: 10, send: true, floor: false });
    expect(before.byId.get(id)!.cost!.bill).toBeUndefined();
    for (const rows of [1, 10, 100, 1000]) {
      expect(card(fresh(tool(id), rows, 10)), `${rows} rows`).toEqual(card(fresh(before.byId.get(id)!, rows, 10, before)));
    }
  });
});

describe("R7: a gateway call of a B id with no size asks 10 rows and is capped at 1.2x of 10 rows", () => {
  it("the table is the 21 B ids", () => {
    expect(B_CALLS.map((x) => x[0]).sort()).toEqual([...R19_B].sort());
  });
  it.each(B_CALLS)("%s", async (id, field, header) => {
    const request = await sent(id, {});
    expect((request.params as Record<string, unknown>)[field]).toBe(10);
    expect(Number(request.routeMaxCostUsd)).toBeCloseTo(header, 9);
  });
});

describe("R8: the three routed parents are priced from their living siblings only", () => {
  it("comments and reactions 0.004 (the free child still listed), tiktok users 0.00188", () => {
    const free = "tikhub.x.linkedin-web-v2-get-post-comments";
    expect(tool(COMMENTS).siblings).toContain(free);
    expect(catalog.retiredIds?.has(free)).toBe(false);
    expect([COMMENTS, REACTIONS, TIKTOK_USERS].map((id) => unitCost(tool(id), catalog)!.usd)).toEqual([0.004, 0.004, 0.00188]);
    const before = catalogWithoutRev19();
    expect([COMMENTS, REACTIONS, TIKTOK_USERS].map((id) => unitCost(before.byId.get(id)!, before)!.usd)).toEqual([0.02952, 0.02952, 0.01476]);
  });
});

describe("R9 COUNTER: only a retired sibling stops counting; withdrawn, blocked, held and paused ones still do", () => {
  const SIMILAR = "treg.companies.similar";
  const DEAREST = "companyenrich.companies.similar";
  const BLOCKED = "justoneapi.x.linkedin-get-post-comments-v1";
  const marked = (retired: ReadonlySet<string>): TregCatalog => ({ ...catalog, retiredIds: retired });
  it("companies.similar stays 0.049 on a sibling that is withdrawn but not retired", () => {
    expect([catalog.withdrawnIds?.has(DEAREST), catalog.retiredIds?.has(DEAREST)]).toEqual([true, false]);
    expect(unitCost(tool(SIMILAR), catalog)!.usd).toBe(0.049);
  });
  it("a policy-blocked, withdrawn sibling counts until it is marked retired", () => {
    const without = new Set([...catalog.retiredIds!].filter((id) => id !== BLOCKED));
    expect(unitCost(tool(COMMENTS), marked(without))!.usd).toBe(0.02952);
    expect(unitCost(tool(COMMENTS), marked(new Set([...without, BLOCKED])))!.usd).toBe(0.004);
  });
});

describe("R10: the validator refuses a half-made retirement", () => {
  const SYNC = JSON.parse(readFileSync(path.join(process.cwd(), "data/treg/price_sync.json"), "utf8")) as { revision: number; entries: Array<Record<string, unknown>> };
  const baseline = loadTregPriceBaseline();
  const ID = "justoneapi.x.linkedin-get-post-comments-v1";
  const mutated = (change: (entry: Record<string, unknown>) => void) => {
    const file = structuredClone(SYNC);
    change(file.entries.find((e) => e.id === ID)!);
    return () => validatePriceSyncFile(file, baseline, PINNED_PRICE_IDS);
  };
  it("the committed entry passes; retired without withdrawn and a bad sinceRev on a withdrawal-only entry are refused", () => {
    expect(SYNC.entries.find((e) => e.id === ID)).toMatchObject({ withdrawn: true, retired: true, sinceRev: 19 });
    expect(SYNC.entries.find((e) => e.id === ID)).not.toHaveProperty("now");
    expect(mutated(() => undefined)).not.toThrow();
    expect(mutated((e) => { delete e.withdrawn; })).toThrow(`invalid retirement for ${ID}`);
    expect(mutated((e) => { e.retired = false; })).toThrow(`invalid retirement for ${ID}`);
    expect(mutated((e) => { e.sinceRev = 21; })).toThrow(`invalid revision for ${ID}`); // DT-20270101-PRICE-REV20 CHANGED: 20 -> 21, the first revision above the file
    expect(mutated((e) => { e.sinceRev = 0; })).toThrow(`invalid revision for ${ID}`);
  });
});

describe("R11: an unapproved card is priced again when it reads a changed id", () => {
  const stage = (id: string): PricedStage => ({ key: "items", title_ar: "العناصر", endpoint_id: id, parent_key: null, expected_rows: 5, planned_rows: 5, measured_cost_per_row_usd: 0.01, measured_from_calls: [], deliver: true, columns: [], sample_rows: [], measured_by: [] } as unknown as PricedStage);
  const at = (id: string, revision: number | undefined): PricedPlan => {
    const stages = [stage(id)];
    return { summary_ar: "خطة", stages, price: { ...priceMissionByCode(stagePriceInputs(stages)), pricedUnder: revision } } as PricedPlan;
  };
  it.each([COMMENTS, REACTIONS, TIKTOK_USERS, OVERVIEW, HUNTER])("%s: a revision-18 card is re-quoted, a revision-19 card is not", (id) => {
    expect(planNeedsRequote(at(id, 18), catalog)).toBe(true);
    expect(planNeedsRequote(at(id, 19), catalog)).toBe(false);
  });
  it("a B id is not re-quoted from revision 3 up; a card with no revision stamp is re-quoted by the frozen rule of revisions 1 to 3", () => {
    for (const revision of [3, 18]) for (const id of R19_B) expect(planNeedsRequote(at(id, revision), catalog), `${id} ${revision}`).toBe(false);
    expect(planNeedsRequote(at(FOLLOWERS, undefined), catalog)).toBe(true);
    expect(planNeedsRequote(at(FOLLOWERS, 2), catalog)).toBe(true);
  });
});

describe("R12: the drift report drops hold_above_estimate only for a tool our policy blocks", () => {
  const BLOCKED = "x.x.get-chat-conversations";
  const row = (id: string, reasons: string[], unobserved: string[] = []) => ({ id, verdict: "drift" as const, reasons, unobserved, pinned: false });
  const baseline = loadTregPriceBaseline();
  it("blocked: only that reason is dropped; callable: kept", () => {
    expect(withoutBlockedHold([row(BLOCKED, ["hold_above_estimate"]), row(BLOCKED, ["hold_above_estimate"], ["price"]), row(BLOCKED, ["hold_above_estimate", "price_changed"]), row(FOLLOWERS, ["hold_above_estimate"])], baseline)).toEqual([
      { ...row(BLOCKED, []), verdict: "proven_unchanged" },
      { ...row(BLOCKED, [], ["price"]), verdict: "incomplete" },
      row(BLOCKED, ["price_changed"]),
      row(FOLLOWERS, ["hold_above_estimate"]),
    ]);
  });
});

describe("R13: for each of the 20 A ids an edit to N is a fresh card at N", () => {
  const pageRows = (e: CatalogEndpoint): number => {
    const input = (e.inputs ?? []).find((i) => LIMIT_PARAM_NAMES.includes(i.name)) as { default?: unknown; maximum?: number } | undefined;
    const d = input ? Number(input.default) : NaN;
    const n = Number.isFinite(d) && d > 0 ? d : 10;
    return Math.max(1, Math.floor(input?.maximum ? Math.min(n, input.maximum) : n));
  };
  it.each(TREG_HOLDS.map((x) => x[0]))("%s: 1 > page, 1 > 100, page > 1", (id) => {
    const e = tool(id);
    const page = pageRows(e);
    for (const rpp of [Math.min(10, page), page]) {
      for (const [from, to] of [[1, page], [1, 100], [page, 1]] as const) {
        if (from === to) continue;
        const want = fresh(e, to, rpp);
        const got = applyPlanEdits(fresh(e, from, rpp), { count: to }, { catalog });
        if (want.price.overCap === true) expect(got, `${from}>${to}`).toMatchObject({ ok: false, code: "over_cap" });
        else expect(got.ok ? card(got.plan) : got, `${from}>${to}`).toEqual(card(want));
      }
    }
  });
});

describe("R14: a 1-row card of a B id with no size stored (the agent engine sends the stored parameters)", () => {
  it("X followers: quoted 0.013, the call asks 10 rows (0.10 USD), run money 0.12, it runs; the approved maximum of 143 points covers it", async () => {
    const price = fresh(tool(FOLLOWERS), 1, 10).price;
    expect(price.totalCostUsd).toBeCloseTo(0.013, 9);
    expect(price.maxChargePoints).toBe(143);
    const money = executionBudgetUsd(price.reservePoints);
    expect(money).toBeCloseTo(0.12, 9);
    const r = rig(money, 0.1);
    const res = await r.gateway.tregCall({ endpoint_id: FOLLOWERS, params: { id: "1" } });
    expect(res).not.toHaveProperty("refused");
    expect((r.seen[0].params as Record<string, unknown>).max_results).toBe(10);
    expect(estimateCallUsd(tool(FOLLOWERS), r.seen[0].params as Record<string, unknown>, catalog)).toBeCloseTo(0.1, 9);
    expect(Number(r.seen[0].routeMaxCostUsd)).toBeGreaterThanOrEqual(0.1);
    expect(Number(r.seen[0].routeMaxCostUsd)).toBeLessThanOrEqual(0.12);
  });
  it("LeadMagic Google ads: the call costs 0.25 USD, run money 0.2095: refused free before the provider, nothing delivered", async () => {
    const money = executionBudgetUsd(fresh(tool(GOOGLE_ADS), 1, 10).price.reservePoints);
    expect(money).toBeCloseTo(0.2095, 4);
    const r = rig(money);
    const res = await r.gateway.tregCall({ endpoint_id: GOOGLE_ADS, params: {} });
    expect(res).toMatchObject({ refused: "over_budget" });
    expect(r.call).not.toHaveBeenCalled();
    expect(r.budget.spentUsd()).toBe(0);
  });
});

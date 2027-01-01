import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ItemStore } from "../agent/src/items/itemStore";
import { capabilityOf, candidatesFor, usableEndpoint } from "../agent/src/llmPlanner/catalogView";
import { createMemoryStore, newMission } from "../agent/src/memoryStore";
import { advanceMissionDelivery } from "../agent/src/missionSettlement";
import { runExecution, type RunnerDeps } from "../agent/src/runMission";
import { planNeedsRequote, planUsesWithdrawnEndpoint } from "../src/lib/agentMission/catalogPriceGuard";
import { approveMission, PLAN_CHANGED_AR } from "../src/lib/agentMission/lifecycle";
import { stagePriceInputs, type PricedPlan, type PricedStage } from "../src/lib/agentMission/plan";
import { priceMissionByCode } from "../src/lib/agentMission/price";
import { unitCost } from "../src/lib/modelPlanner/pricing";
import { CATALOG_PRICE_REV, isSellable, loadTregCatalog, loadTregPriceBaseline, PINNED_PRICE_IDS, type CatalogEndpoint, type TregCatalog } from "../src/lib/treg/catalog";
import { PRICE_SYNC_SHA256 } from "../src/lib/treg/priceRev";
import { buildPriceSync, type PriceObservation } from "../src/lib/treg/priceSync";
import { priceSyncTuple, type PriceSyncEntry, type PriceSyncFile } from "../src/lib/treg/priceSyncFile";
import { fakeMoneyClient } from "./helpers/agentMoney";
import { buildMissionFilesWithSummary as buildMissionFiles } from "./helpers/withSummary";
import { catalogWithoutRev19, undoRev19, undoRev19InPlace } from "./helpers/rev19";

/**
 * DT-20261229-RETIRED-41 (Tier A): TREG's own page says `status: retired` for these 41 tools, so we stop offering them. Data only (price_sync.json `withdrawn: true`,
 * revision 18 unchanged) plus one guard in the price sync: a tool its source still marks retired is never restored by a price read. No network, no model, no money.
 */
vi.stubGlobal("fetch", () => { throw new Error("a real network call was attempted"); });

/** The ids withdrawn on the ship day, each from its own page read that day (the handoff holds the script output). */
const RETIRED = [
  "cloro.ai-search.copilot.scrape",
  "cloro.ai-search.perplexity.answer",
  "dataforseo.x.business-data-social-media-pinterest-live",
  "diffbot.x.account",
  "exa.web.similar",
  "justoneapi.x.beike-community-list-v1",
  "justoneapi.x.beike-ershoufang-detail-v1",
  "justoneapi.x.beike-get-ershoufang-list-v1",
  "justoneapi.x.dewu-search-item-list-v1",
  "justoneapi.x.douyin-get-user-video-list-v3",
  "justoneapi.x.jd-get-item-comments-v2",
  "justoneapi.x.jd-get-item-detail-v2",
  "justoneapi.x.jd-get-item-price-v1",
  "justoneapi.x.jd-search-item-list-v2",
  "justoneapi.x.linkedin-get-company-employees-v1",
  "justoneapi.x.linkedin-get-post-comments-v1",
  "justoneapi.x.linkedin-get-post-reactions-v1",
  "justoneapi.x.linkedin-get-user-posts-v1",
  "justoneapi.x.linkedin-search-user-v1",
  "justoneapi.x.llm-doubao-answer-v1",
  "justoneapi.x.taobao-get-shop-item-list-v4",
  "justoneapi.x.tiktok-search-user-v1",
  "justoneapi.x.weixin-get-account-today-articles-v1",
  "openrouter.x.alibaba-wan-2-6",
  "openrouter.x.alibaba-wan-2-7",
  "openrouter.x.bytedance-seedance-1-5-pro",
  "openrouter.x.kwaivgi-kling-v3-0-pro",
  "openrouter.x.kwaivgi-kling-v3-0-std",
  "openrouter.x.kwaivgi-kling-video-o1",
  "openrouter.x.openai-sora-2-pro",
  "tikhub.x.douyin-xingtu-search-kol-v1",
  "tikhub.x.douyin-xingtu-v2-get-author-touch-distribution",
  "tikhub.x.douyin-xingtu-v2-get-excellent-case-category-list",
  "tikhub.x.instagram-v1-fetch-comment-replies",
  "tikhub.x.instagram-v1-fetch-post-comments-v2",
  "tikhub.x.instagram-v1-fetch-section-posts",
  "tikhub.x.instagram-v1-fetch-user-about-info",
  "tikhub.x.tiktok-web-fetch-general-search",
  "tikhub.x.tiktok-web-fetch-search-user",
  "tikhub.x.tiktok-web-fetch-search-video",
  "valyu.web.answer",
];
const SHIP_DAY = "2026-12-30";
const PINTEREST = "dataforseo.x.business-data-social-media-pinterest-live";
/** main's price_sync.json before this change (revision 18, DT-20261229-PRICE-REV18). */
const OLD_SYNC_PIN = "2f2224ab787b83af6a93c27465a5ce97c2435febe4aabb186fc47bf0ab668ba4";
/** A tool of the same provider that stays on sale. */
const KEPT = "justoneapi.x.jd-get-item-comments-v1";
const PERPLEXITY = "cloro.ai-search.perplexity.answer";

const SYNC_PATH = path.join(process.cwd(), "data/treg/price_sync.json");
const RAW = readFileSync(SYNC_PATH, "utf8");
const SYNC = JSON.parse(RAW) as PriceSyncFile;
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const retired = new Set(RETIRED);
const catalog = loadTregCatalog();
const baseline = loadTregPriceBaseline();

/** The data file with this change UNDONE: the new entries dropped, `withdrawn` taken off the one entry that already existed. */
// DT-20261230-TREG-DRIFT: revision 19 is undone first, so what is left is revision 18 with these withdrawals
const undoneText = () => {
  const entries = undoRev19(SYNC.entries)
    .filter((e) => !(retired.has(e.id) && !e.now))
    .map((e) => { if (!retired.has(e.id)) return e; const { withdrawn: _off, ...rest } = e; return rest; });
  return `${JSON.stringify({ ...SYNC, revision: 18, entries }, null, 2)}\n`;
};
const undone = (): TregCatalog => {
  const dir = mkdtempSync(path.join(tmpdir(), "ret41-"));
  try {
    const file = path.join(dir, "price_sync.json");
    writeFileSync(file, undoneText());
    const before = loadTregCatalog({ syncFile: file });
    undoRev19InPlace(before); // the two `limit` inputs revision 19 declares are not part of this change
    return before;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};
const sellableIds = (c: TregCatalog) => c.endpoints.filter((e) => isSellable(e.id, c)).map((e) => e.id);

const stage = (key: string, endpoint_id: string, rows = 10, usd = 0.01, parent_key: string | null = null): PricedStage => ({
  key, title_ar: key === "companies" ? "الشركات" : "شركات مشابهة", planned_rows: rows, expected_rows: rows, parent_key, deliver: true, endpoint_id,
  columns: [{ key: "name", title_ar: "الاسم" }], sample_rows: [], measured_by: [], measured_from_calls: [], measured_cost_per_row_usd: usd,
} as unknown as PricedStage);
const card = (stages: PricedStage[], extra: Partial<PricedPlan> = {}): PricedPlan => {
  const price = priceMissionByCode(stagePriceInputs(stages));
  return { summary_ar: "شركات ومشابهاتها", stages, price: { ...price, pricedUnder: CATALOG_PRICE_REV }, ...extra } as PricedPlan;
};
/** The three ways a card can depend on a tool: its stage, its recipe's next tool, a contact step's finder. */
const cardsNaming = (id: string): PricedPlan[] => [
  card([stage("companies", id)]),
  card([{ ...stage("companies", KEPT), engine: { endpoint_id: KEPT, params: { itemId: "1" }, cursor_param: null, map_code: "", map_file_id: "p", parent_binding: null, alternatives: [{ endpoint_id: id, params: {} }] } } as unknown as PricedStage]),
  card([stage("companies", KEPT)], { contact_steps: [{ kind: "email", stage_key: "companies", column_key: "email", status_key: "email_status", per_person_usd: 0, finders: [{ id }] }] } as unknown as Partial<PricedPlan>),
];

describe("RETIRED-41 the data: 41 tools are not offered, nothing else moved", () => {
  it("W1 every id is withdrawn: not sellable, not usable (funded or not), not a planner candidate", () => {
    expect(RETIRED).toHaveLength(41);
    for (const id of RETIRED) {
      const e = catalog.byId.get(id)!;
      expect(e, id).toBeDefined();
      expect(catalog.withdrawnIds?.has(id), id).toBe(true);
      expect(isSellable(id, catalog), id).toBe(false);
      expect([usableEndpoint(e, catalog, null, false), usableEndpoint(e, catalog, null, true)], id).toEqual([false, false]);
      for (const opts of [{}, { alsoSearch: true, hasSource: true }, { includeFunded: true }]) {
        expect(candidatesFor(catalog, null, e.platform, capabilityOf(e), 8, opts).map((x) => x.id), id).not.toContain(id);
      }
    }
  });

  it("W2 each entry is a withdrawal of the snapshot price (no new price); the one tool that had an entry keeps it", () => {
    const entry = (id: string) => SYNC.entries.find((e) => e.id === id);
    for (const id of RETIRED.filter((x) => x !== PINTEREST)) expect(entry(id), id).toEqual({ id, was: priceSyncTuple(baseline.byId.get(id)!.cost), withdrawn: true, since: SHIP_DAY, retired: true, sinceRev: 19 }); // DT-20261230-TREG-DRIFT CHANGED: revision 19 marks them retired
    expect(entry(PINTEREST)).toEqual({ id: PINTEREST, was: { unit: "call", usd: 0.00012 }, now: { unit: "call", usd: 0.00012, bill: { request_cap_x: 1.2 } }, withdrawn: true, since: "2026-12-19", retired: true, sinceRev: 19 });
    expect(SYNC.entries).toHaveLength(971); // DT-20270101-PRICE-REV20 CHANGED: revision 20, +15 entries (stamp and count only for this assertion). Earlier: DT-20261230-TREG-DRIFT CHANGED: 935 -> 956, revision 19 adds 21 row-size entries
    expect(SYNC.entries.map((e) => e.id)).toEqual(SYNC.entries.map((e) => e.id).sort());
  });

  it("W3 COUNTER with the withdrawals undone the file is main's byte for byte, every endpoint is identical, and exactly these 41 left the sellable set", () => {
    expect(sha(undoneText())).toBe(OLD_SYNC_PIN);
    const before = undone();
    expect(JSON.stringify(catalogWithoutRev19().endpoints)).toBe(JSON.stringify(before.endpoints));
    const now = new Set(sellableIds(catalog));
    const then = new Set(sellableIds(before));
    expect([...then].filter((id) => !now.has(id)).sort()).toEqual(RETIRED);
    expect([...now].filter((id) => !then.has(id))).toEqual([]);
    expect(catalog.withdrawnIds!.size - before.withdrawnIds!.size).toBe(41);
  });
});

describe("RETIRED-41 money: a card or job that depends on one of them costs 0", () => {
  it("W4 approval is refused plan_changed for a stage, a recipe's next tool and a contact finder: only the top-up in the ledger, no job", async () => {
    expect(RETIRED).toContain(PERPLEXITY);
    for (const id of RETIRED) {
      for (const plan of cardsNaming(id)) {
        expect(planUsesWithdrawnEndpoint(plan), id).toBe(true);
        expect(planNeedsRequote(plan), id).toBe(true);
        const m = fakeMoneyClient();
        expect(await approveMission(m.client, { id: "msn_r41", user_id: "user_r41", plan }), id).toEqual({ ok: false, code: "plan_changed", messageAr: PLAN_CHANGED_AR });
        expect(m.calls, id).toEqual([]);
        expect(m.ledger.map((r) => [r.type, r.delta]), id).toEqual([["topup", 100_000]]);
        expect([...m.jobs.values()], id).toEqual([]);
      }
    }
  }, 60_000);

  it("W6 COUNTER the jd comments tool that stays on sale: its cards are not refused and approve", async () => {
    expect(isSellable(KEPT, catalog)).toBe(true);
    for (const plan of cardsNaming(KEPT)) {
      expect(planNeedsRequote(plan)).toBe(false);
      expect(await approveMission(fakeMoneyClient().client, { id: "msn_r41", user_id: "user_r41", plan })).toMatchObject({ ok: true });
    }
  });
});

describe("W5 a job approved before the deploy, then run by a worker that has this catalog", () => {
  const USER = "fixture-user";
  const MISSION = "msn_r41";
  const START = Date.parse("2026-12-30T12:00:00Z");
  beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(START); });
  afterEach(() => vi.useRealTimers());

  // approved on stand-in ids (the card as it was accepted before the deploy), stored with the real ids
  const cardOn = (first: string, second: string) => {
    const stages = [stage("companies", first, 10, 0.00894), stage("similar", second, 10, 0.049)];
    return { summary_ar: "شركات ومشابهاتها", stages, price: priceMissionByCode(stagePriceInputs(stages)) } as PricedPlan;
  };
  const PLAN = cardOn(KEPT, PERPLEXITY);
  const rows = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => ({ id: `${prefix}-${i}`, name: `${prefix} ${i}` }));
  const NOTES = { date: new Date(START).toISOString(), llm: 0, executionTregUsd: 0, costUsd: 0, summary: null, outputError: null };

  async function world() {
    const money = fakeMoneyClient({ balance: 10_000 });
    const approved = await approveMission(money.client, { id: MISSION, user_id: USER, plan: cardOn("fixture.companies.first", "fixture.companies.second") });
    if (!approved.ok) throw new Error(`not approved: ${approved.code}`);
    const store = createMemoryStore();
    store.missions.set(MISSION, newMission({
      id: MISSION, user_id: USER, plan: PLAN, status: "executing", worker_id: "first", job_id: approved.jobId, quote_id: approved.quoteId,
      lease_until: new Date(START + 120000).toISOString(), reserved_points: approved.reservePoints, unit_price_points: approved.unitPricePoints,
    }));
    money.bindDeliveryMissions({ get: (id) => store.missions.get(id), park: (id, due) => Object.assign(store.missions.get(id)!, { status: "approved", worker_id: null, lease_until: due }) });
    const provider = vi.fn(async () => { throw new Error("a provider was called"); });
    const model = vi.fn(async () => { throw new Error("a model was called"); });
    const deps = (ownerId: string) => ({ store, client: money.client, ownerId, call: provider, driver: { run: model }, models: { execution: "fixture" }, catalog: loadTregCatalog() }) as unknown as RunnerDeps;
    const record = () => ({ ...store.missions.get(MISSION)! });
    const ledger = () => money.ledger.filter((row) => row.job_id === approved.jobId).map((row) => [row.id.slice(0, 4), row.delta]);
    const moneyCalls = () => money.calls.map((call) => call.name).filter((name) => /^(settle_|release_job)/.test(name));
    const toldToPlanAgain = () => store.events.filter((e) => e.kind === "result" && e.message_ar === PLAN_CHANGED_AR).length;
    return { money, store, deps, record, ledger, moneyCalls, toldToPlanAgain, provider, model, hold: approved.reservePoints };
  }

  /** A first worker builds a 10 + 0 delivery and stops: before the snapshot is bound, or after it (sealed). A second worker then claims the mission. */
  async function stopped(at: "before_bind" | "after_bind") {
    const w = await world();
    const output = await buildMissionFiles(PLAN, { companies: rows("c", 10), similar: [] });
    const realRead = w.store.getFileBytes.bind(w.store);
    const realPublish = w.store.publishResult.bind(w.store);
    let first = true;
    let manifestReads = 0;
    w.store.getFileBytes = async (id, file) => {
      if (first && at === "before_bind" && file === "settlement/v1.json" && ++manifestReads === 2) throw new Error("the first worker stopped here");
      return realRead(id, file);
    };
    w.store.publishResult = async (args) => {
      if (first && at === "after_bind") throw new Error("the first worker stopped here");
      return realPublish(args);
    };
    expect(await advanceMissionDelivery(w.deps("first"), w.record(), async () => ({ workbook: output, notes: NOTES }))).toBe("parked");
    first = false;
    const journal = w.money.attempts.get(w.record().job_id!);
    expect([Boolean(journal?.candidate), Boolean(journal?.delivery)]).toEqual([true, at === "after_bind"]);
    vi.setSystemTime(START + 15_001);
    const resume = async () => { await runExecution(w.deps("second"), (await w.store.claimMission("second", 120))!); };
    return { ...w, resume };
  }

  it("approved and not run (rows saved by an earlier try): no provider or model call, nothing delivered, the whole hold released, 0 charged", async () => {
    const w = await world();
    const items = await ItemStore.open(w.store, MISSION);
    await items.commit(rows("c", 10).map((row) => ({ t: "item" as const, stage: "companies", id: row.id, state: "accepted" as const, by: "rule" as const, row })));
    await runExecution(w.deps("first"), w.record()).catch(() => undefined); // without the withdrawal the run goes on and hits the fake's missing services
    expect(w.toldToPlanAgain()).toBe(1);
    expect(w.ledger()).toEqual([["res_", -w.hold], ["rel_", w.hold]]);
    expect(w.money.balance()).toBe(10_000);
    expect(w.record()).toMatchObject({ charged_points: 0, delivered_units: 0 });
    expect([w.provider.mock.calls.length, w.model.mock.calls.length, w.store.published.length]).toEqual([0, 0, 0]);
  });

  it("interrupted before the delivery was sealed: released whole on the resume, once", async () => {
    const w = await stopped("before_bind");
    await w.resume();
    expect(w.ledger()).toEqual([["res_", -w.hold], ["rel_", w.hold]]);
    expect(w.moneyCalls()).toEqual(["release_job_atomic"]);
    expect(w.money.balance()).toBe(10_000);
    expect(w.toldToPlanAgain()).toBe(1);
    expect([w.provider.mock.calls.length, w.model.mock.calls.length, w.store.published.length]).toEqual([0, 0, 0]);
  });

  it("COUNTER sealed before the deploy: it settles as sealed, exactly once, and a second claim charges nothing more", async () => {
    const w = await stopped("after_bind");
    await w.resume();
    const settled = w.ledger();
    expect(settled.map((row) => row[0])).toEqual(["res_", "rel_", "chg_"]);
    expect(w.moneyCalls()).toEqual(["settle_job_by_weights_atomic"]);
    expect(w.store.published).toHaveLength(1);
    vi.setSystemTime(START + 600_000);
    w.store.missions.set(MISSION, { ...w.store.missions.get(MISSION)!, status: "executing", worker_id: "third" });
    await runExecution(w.deps("third"), w.record());
    expect(w.ledger()).toEqual(settled);
    expect([w.provider.mock.calls.length, w.model.mock.calls.length]).toEqual([0, 0]);
  });
});

// DT-20261230-TREG-DRIFT CHANGED: revision 19 lowers 3 of these because TREG retired their dearest sibling (comments and reactions 0.02952 -> 0.004,
// TikTok user search 0.01476 -> 0.00188). This withdrawal itself still moves none.
describe("W7 COUNTER the routed estimates do not move", () => {
  it.each([
    ["treg.linkedin.post.comments", 0.004],
    ["treg.linkedin.post.reactions", 0.004],
    ["treg.tiktok.search.users", 0.00188],
    ["treg.ai-search.perplexity.answer", 0.005861],
    ["treg.douyin.user.videos", 0.01476],
    ["treg.linkedin.user.posts", 0.05],
  ] as const)("%s stays %s", (id, usd) => {
    expect(unitCost(catalog.byId.get(id)!, catalog)?.usd).toBe(usd);
  });
});

describe("W8 + W9 the price sync never restores a tool its source still marks retired", () => {
  /** TREG's page for one of our tools, unchanged from the snapshot: same price, same billing basis, same inputs. */
  const page = (ours: CatalogEndpoint, status?: string): PriceObservation => {
    const input: Record<string, Record<string, unknown>> = {};
    for (const f of ours.inputs) {
      const group = f.in === "path" || f.in === "params" ? "pathParams" : String(f.in);
      (input[group] ??= {})[f.name] = { min: f.minimum, max: f.maximum, default: f.default, enum: f.enum, note: f.note };
    }
    return { kind: "live", endpoint: { id: ours.id, cost: { ...ours.cost }, input, ...(status ? { status } : {}) } };
  };
  const withdrawal = (id: string): PriceSyncEntry => ({ id, was: priceSyncTuple(baseline.byId.get(id)!.cost), withdrawn: true, since: "2026-12-01" }) as PriceSyncEntry;
  const sync = (entries: PriceSyncEntry[], observations: Array<[string, PriceObservation]>) =>
    buildPriceSync(baseline, { revision: CATALOG_PRICE_REV, entries } as PriceSyncFile, new Map(observations), PINNED_PRICE_IDS, "2027-01-04");
  /** the tools the sync could write: the direct ones our snapshot sells */
  const syncable = RETIRED.filter((id) => baseline.byId.get(id)!.kind === "direct" && isSellable(id, baseline) && !PINNED_PRICE_IDS.has(id));

  it("W8 withdrawn + page says retired + the same price and basis: still_retired, every entry left as it was", () => {
    const entries = [...RETIRED].map(withdrawal);
    const out = sync(entries, syncable.map((id) => [id, page(baseline.byId.get(id)!, "retired")]));
    expect(syncable).toContain(PERPLEXITY);
    expect(out.rows.map((r) => [r.id, r.state, r.reason])).toEqual(syncable.map((id) => [id, "report-only", "still_retired"]));
    expect(out.file.entries).toEqual(entries);
    expect(out.file.revision).toBe(CATALOG_PRICE_REV);
  });

  it("W9 COUNTER the same page without `retired` restores it", () => {
    const out = sync([withdrawal(PERPLEXITY)], [[PERPLEXITY, page(baseline.byId.get(PERPLEXITY)!)]]);
    expect(out.rows[0]).toMatchObject({ state: "restored", reason: "restored" });
    expect(out.file.entries[0].withdrawn).toBeUndefined();
  });

  it("W9 COUNTER an unread page is unverified and the tool stays withdrawn", () => {
    const entries = [withdrawal(PERPLEXITY)];
    const out = sync(entries, [[PERPLEXITY, { kind: "unverified" }]]);
    expect(out.rows[0]).toMatchObject({ state: "unverified" });
    expect(out.file.entries).toEqual(entries);
  });

  it("W9 COUNTER `retired` alone withdraws nothing: a tool on sale is only reported, a person decides", () => {
    const out = sync([], [[PERPLEXITY, page(baseline.byId.get(PERPLEXITY)!, "retired")]]);
    expect(out.rows[0]).toMatchObject({ state: "same", reason: "same" });
    expect(out.file.entries).toEqual([]);
  });
});

describe("W10 /services: the two rows with no tool left go, one gets cheaper", () => {
  it("jd current price and taobao shop products are gone, jd keyword search is 230 / 15.8, 1011 rows, 39 core", async () => {
    vi.stubEnv("JOB_MAX_POINTS_CAP", "");
    vi.resetModules();
    try {
      const { getLiveServicesCatalog, catalogCounts } = await import("../src/lib/liveServicesCatalog");
      const sectors = getLiveServicesCatalog().sectors;
      const rows = new Map(sectors.flatMap((s) => s.platforms.flatMap((p) => p.services.map((v) => [`${p.slug}/${v.slug}`, v.pagePrice] as const))));
      expect([rows.has("jd/46c0bbc"), rows.has("taobao/44426e4")]).toEqual([false, false]);
      expect(rows.get("jd/164a571")).toEqual({ kind: "estimate", n: 230, r: 15.8 });
      expect(catalogCounts(sectors)).toMatchObject({ services: 1011, coreServices: 39 });
    } finally {
      vi.unstubAllEnvs();
    }
  }, 120_000);
});

describe("W11 COUNTER data only", () => {
  it("the pin and the file agree, the revision is 19, and no code names any of the 41", () => {
    expect(sha(RAW)).toBe(PRICE_SYNC_SHA256);
    expect([CATALOG_PRICE_REV, SYNC.revision]).toEqual([20, 20]); // DT-20270101-PRICE-REV20 CHANGED: revision 20, +15 entries (stamp and count only for this assertion). Earlier: DT-20261230-TREG-DRIFT CHANGED: 18 -> 19
    const hit = spawnSync("git", ["grep", "-l", "-F", ...RETIRED.flatMap((id) => ["-e", id]), "--", "src", "agent/src", "scripts"], { cwd: process.cwd(), encoding: "utf8" });
    expect([hit.status, hit.stdout]).toEqual([1, ""]);
  });
});

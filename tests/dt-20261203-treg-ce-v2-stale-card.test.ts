import { describe, expect, it, vi } from "vitest";
import { approveMission, settleMission } from "../src/lib/agentMission/lifecycle";
import { planEndpointIds, planNeedsRequote, planUsesWithdrawnEndpoint, priceChangedSince } from "../src/lib/agentMission/catalogPriceGuard";
import type { PricedPlan, PricedStage } from "../src/lib/agentMission/plan";
import { priceMissionByCode } from "../src/lib/agentMission/price";
import { buildCapabilityRegistry, discoverCapabilities, researchNeedOf } from "../src/lib/agentMission/capabilities";
import { CATALOG_PRICE_REV, isSellable, loadTregCatalog, PINNED_PRICE_IDS, SYNCED_PRICE_IDS } from "../src/lib/treg/catalog";
import { fakeMoneyClient } from "./helpers/agentMoney";

/**
 * DT-20261203-treg-ce-v2 fix round 1 (HoCR Gate 1+2 r1 P0, D-0257): a card planned before the withdrawal, still carrying a withdrawn endpoint, is refused at approval with `plan_changed` before any quote,
 * hold or reserve, at the unchanged revision. Live-only stale cards and fresh cards approve exactly as before.
 */
vi.stubGlobal("fetch", () => { throw new Error("a real network call was attempted"); });

const catalog = loadTregCatalog();
// DT-20261212-catalog-cost-drift PR-2 fix 2 (D-0563): tomba.companies.search.reveal is CORRECTED in revision 5 (D-0555), so an older card on it is re-quoted and it can no longer stand in for an unchanged live source.
// The counters use a live company search that no revision ever touched, with the SAME measured cost (its own catalog price, $0.00894 a record), so every pinned price below is unchanged.
const LIVE = "openmart.companies.search"; // a live, sellable companies source, unchanged by the withdrawal and by every price revision
const CORRECTED = "tomba.companies.search.reveal"; // live, but its price was corrected in revision 5
const WITHDRAWN = "companyenrich.companies.similar"; // withdrawn by price_sync.json (TREG rejects its stored v1 inputs)
const WITHDRAWN_FINDER = "companyenrich.people.email.bulk.start"; // withdrawn (retired at TREG)
const PLAN_CHANGED_AR = "تغيّر سعر الخطة عن المخزّن؛ أعد التخطيط.";

const stage = (key: string, endpointId: string, rows: number, usd: number, parent: string | null = null): PricedStage => ({
  key, title_ar: "شركات", endpoint_id: endpointId, parent_key: parent, expected_rows: rows, planned_rows: rows,
  measured_cost_per_row_usd: usd, measured_from_calls: [], deliver: true, columns: [], sample_rows: [], measured_by: [],
} as unknown as PricedStage);
function card(stages: PricedStage[], revision: number | null, extra: Partial<PricedPlan> = {}): PricedPlan {
  const price = priceMissionByCode(stages.map((s) => ({ rows: s.planned_rows, costPerRowUsd: s.measured_cost_per_row_usd, deliver: s.deliver })));
  return { summary_ar: "شركات", stages, price: revision === null ? price : { ...price, pricedUnder: revision }, ...extra } as PricedPlan;
}
const mission = (plan: PricedPlan) => ({ plan, id: "msn_ce2", user_id: "user_ce2" });
const noMoneyMoved = (m: ReturnType<typeof fakeMoneyClient>) => {
  expect(m.calls).toEqual([]);
  expect(m.ledger.map((r) => [r.type, r.delta])).toEqual([["topup", 100_000]]);
  expect([...m.jobs.values()]).toEqual([]);
};

describe("stale cards that still depend on a withdrawn endpoint", () => {
  it("the fixture ids are what they claim: LIVE sellable, the two withdrawn ids withdrawn, revision unchanged", () => {
    expect(isSellable(LIVE, catalog)).toBe(true);
    expect([PINNED_PRICE_IDS.has(LIVE), SYNCED_PRICE_IDS.has(LIVE), priceChangedSince(catalog).has(LIVE)]).toEqual([false, false, false]);
    for (const id of [WITHDRAWN, WITHDRAWN_FINDER]) { expect(isSellable(id, catalog), id).toBe(false); expect(catalog.withdrawnIds?.has(id), id).toBe(true); }
    expect(CATALOG_PRICE_REV).toBe(20); // DT-20270101-PRICE-REV20 CHANGED: revision 20, +15 entries (stamp and count only for this assertion). Earlier: DT-20261230-TREG-DRIFT CHANGED: revision 19, +21 entries (stamp and count only for this assertion); earlier: DT-20261229-PRICE-REV18 CHANGED (D-0982): revision 18, +25 entries (stamp and count only for this assertion); OPS-TREG-price-rev17 (D-0838): revision 17 (stamp only for this assertion); // OPS-TREG-price-rev16 (D-0810): revision 16 (4 price_sync entries sinceRev 16 + 3 limadata declared corrections sinceRev 16; stamp only for this assertion); // OPS-TREG-price-rev15 (D-0796): revision 15 (22 DFS per_result entries rewritten to a per-record price with a call fee, sinceRev 15; stamp only for this assertion); // OPS-TREG-price-rev14 (PART 2, D-0788): revision 14 (Akta cap-only, DFS serp organic 0.004, 3 leadsforge ids priced; DFS + leadsforge sinceRev 14, stamp only for this assertion); OPS-TREG-price-rev13 (A1, D-0781): revision 13 (7 Findymail finder rows, sinceRev 13; the employees price moved by the declared correction, sinceRev 13); OPS-TREG-price-rev12: revision 12 (13 TREG price rises, 2 hold ids, 2 SpyFu row maxima, all sinceRev 12); OPS-TREG-cloro-reprice: revision 11 (5 Cloro prices lose TREG's sync surcharge, sinceRev 11); DT-20261219-treg-undercharge-sweep: revision 10 (D-0651: 113 TREG price rows with sinceRev 10, 622 cap-only rows with no price move); DT-20261219-diffbot-facet-cap: revision 9 (2 diffbot search caps, sinceRev 9); DT-20261218-treg-rev8-holds: revision 8 (3 TREG row bills with sinceRev 8: icypeas x2, leadsforge phone bulk); DT-20261218-treg-price-holds: revision 7 (D-0649: 47 TREG billing entries with sinceRev 7, the crawl minimum per call); DT-20261216-treg-repricing: revision 6 (44 crawl4ai prices rose to TREG's live price); the withdrawals bumped nothing; revision 3 is the later web.crawl correction (DT-20261208-crawl4ai-fix), revision 4 the sixtyfour credit (DT-20261212-r6-oldpath), revision 5 the declared corrections (DT-20261212-catalog-cost-drift)
  });

  it("F1 a mixed stale card (live + withdrawn stage) → plan_changed before any quote or reserve: 0 held, 0 charged, the existing re-plan message", async () => {
    const m = fakeMoneyClient();
    const mixed = card([stage("companies", LIVE, 10, 0.00894), stage("similar", WITHDRAWN, 10, 0.049)], 2);
    const result = await approveMission(m.client, mission(mixed));
    expect(result).toEqual({ ok: false, code: "plan_changed", messageAr: PLAN_CHANGED_AR });
    noMoneyMoved(m);
    // the same through the atomic approval path
    const a = fakeMoneyClient();
    expect(await approveMission(a.client, mission(mixed), { atomicMission: { actorId: "user_ce2", expectedUpdatedAt: new Date().toISOString() } })).toMatchObject({ ok: false, code: "plan_changed" });
    noMoneyMoved(a);
  });

  it("F1 the dependency is found wherever the card carries it: a recipe's next tool, or a contact step's finder", async () => {
    const live = stage("companies", LIVE, 10, 0.00894);
    const viaRecipe = card([{ ...live, engine: { endpoint_id: LIVE, params: {}, cursor_param: null, map_code: "", map_file_id: "p", parent_binding: null, alternatives: [{ endpoint_id: WITHDRAWN, params: {}, cursor_param: null, map_code: "", map_file_id: "p" }] } } as unknown as PricedStage], 2);
    const viaContact = card([live], 2, { contact_steps: [{ kind: "email", stage_key: "companies", column_key: "e", status_key: "s", per_person_usd: 0.01, finders: [{ id: WITHDRAWN_FINDER, usd: 0.01, inputs: [] }] }] } as unknown as Partial<PricedPlan>);
    for (const plan of [viaRecipe, viaContact]) {
      const m = fakeMoneyClient();
      expect(await approveMission(m.client, mission(plan))).toMatchObject({ ok: false, code: "plan_changed" });
      noMoneyMoved(m);
    }
    expect(planEndpointIds(viaContact).sort()).toEqual([LIVE, WITHDRAWN_FINDER].sort());
  });

  it("F2 a withdrawn-only stale card → plan_changed with nothing held (before: 3,182 held, then released)", async () => {
    const m = fakeMoneyClient();
    const only = card([stage("similar", WITHDRAWN, 10, 0.049)], 2);
    expect(only.price.reservePoints).toBe(3182);
    expect(await approveMission(m.client, mission(only))).toEqual({ ok: false, code: "plan_changed", messageAr: PLAN_CHANGED_AR });
    noMoneyMoved(m);
  });

  it.each([1, 2])("F3 COUNTER a revision-%i stale card with only live ids approves and settles exactly at its stored price", async (revision) => {
    const m = fakeMoneyClient();
    const liveOnly = card([stage("companies", LIVE, 10, 0.00894)], revision);
    expect(planUsesWithdrawnEndpoint(liveOnly)).toBe(false);
    expect(planNeedsRequote(liveOnly)).toBe(false);
    const approved = await approveMission(m.client, mission(liveOnly));
    expect(approved).toMatchObject({ ok: true, reservePoints: liveOnly.price.reservePoints, unitPricePoints: liveOnly.price.unitPricePoints, deliveredRows: 10 });
    expect([liveOnly.price.reservePoints, liveOnly.price.unitPricePoints]).toEqual([648, 56.32]);
    if (!approved.ok) throw new Error("not approved");
    const job = m.jobs.get(approved.jobId)!;
    await m.client.rpc("claim_job_chunk", { p_job_id: job.id, p_expected_step: 0, p_lease_seconds: 30 });
    expect(await settleMission(m.client, { jobId: job.id, deliveredUnits: 10, unitPricePoints: job.unit_price, reservedPoints: job.reserved_credits, costUsd: 0, resultPath: "output.xlsx" }))
      .toMatchObject({ ok: true, kind: "settled", chargedPoints: 564, releasedPoints: 84 });
  });

  it.each([1, 2, 4])("a revision-%i live-only card on the CORRECTED tomba source is re-quoted: plan_changed before any quote, hold or reserve", async (revision) => {
    expect(isSellable(CORRECTED, catalog)).toBe(true);
    expect(priceChangedSince(catalog).get(CORRECTED)).toBe(5);
    const m = fakeMoneyClient();
    const stale = card([stage("companies", CORRECTED, 10, 0.00894)], revision);
    expect(planUsesWithdrawnEndpoint(stale)).toBe(false);
    expect(planNeedsRequote(stale)).toBe(true);
    expect(await approveMission(m.client, mission(stale))).toEqual({ ok: false, code: "plan_changed", messageAr: PLAN_CHANGED_AR });
    noMoneyMoved(m);
  });

  it("F4 COUNTER a fresh card planned after the withdrawal (current revision, live ids only) approves unaffected", async () => {
    const m = fakeMoneyClient();
    const fresh = card([stage("companies", LIVE, 10, 0.00894)], null);
    expect(fresh.price.pricedUnder).toBe(CATALOG_PRICE_REV);
    expect(await approveMission(m.client, mission(fresh))).toMatchObject({ ok: true, reservePoints: fresh.price.reservePoints });
  });

  it("F4 COUNTER with no withdrawal in the data the check is inert (the set is the only input)", () => {
    const mixed = card([stage("companies", LIVE, 10, 0.00894), stage("similar", WITHDRAWN, 10, 0.049)], 2);
    expect(planUsesWithdrawnEndpoint(mixed, new Set())).toBe(false);
    expect(planUsesWithdrawnEndpoint(mixed, new Set([WITHDRAWN]))).toBe(true);
  });

  it("F5 a policy-blocked (not withdrawn) source still says «غير مسموح بها لحسابك»", () => {
    const blocked = buildCapabilityRegistry(catalog, { isAllowed: () => false, webKeys: { contextdev: false, firecrawl: false } });
    const d = discoverCapabilities(researchNeedOf({ request: "عايز ٥٠ شركة مقاولات في مصر" }), blocked);
    expect(d.status).toBe("unsupported");
    expect(d.unsupported[0].reason).toBe("not_permitted");
    expect(d.messageAr).toContain("غير مسموح بها لحسابك");
  });
});

import { describe, expect, it } from "vitest";
import { approveMission, repriceStoredPlan, settleMission } from "../src/lib/agentMission/lifecycle";
import type { PricedPlan, PricedStage } from "../src/lib/agentMission/plan";
import { priceMissionByCode } from "../src/lib/agentMission/price";
import { expectedCost } from "../src/lib/agentMission/sourceRanking";
import { loadTregCatalog, loadTregPriceBaseline, PINNED_PRICE_IDS, SYNCED_PRICE_IDS } from "../src/lib/treg/catalog";
import { CATALOG_PRICE_REV } from "../src/lib/treg/priceRev";
import { priceChangedSince } from "../src/lib/agentMission/catalogPriceGuard";
import { applyPriceSync, priceSyncTuple } from "../src/lib/treg/priceSyncFile";
import { makeHarness, POSTS_ENDPOINT, postsPage, tregResult } from "./helpers/agentHarness";
import { fakeMoneyClient } from "./helpers/agentMoney";

const changed = "blitzapi.companies.search";
// DT-20261212-catalog-cost-drift PR-2 fix 2 (D-0563): tomba.companies.search.reveal is CORRECTED in revision 5 (D-0555), so it can no longer stand in for an unchanged source;
// the counter-case uses a company search that no revision ever touched (not withdrawn, not pinned or synced, absent from priceChangedSince; asserted below)
const unchanged = "aviato.companies.search";
const corrected = "tomba.companies.search.reveal";

function plan(endpointId: string, usd: number, revision?: number): PricedPlan {
  const stages: PricedStage[] = [{
    key: "companies", title_ar: "شركات", endpoint_id: endpointId, parent_key: null,
    expected_rows: 50, planned_rows: 50, measured_cost_per_row_usd: usd, measured_from_calls: [],
    deliver: true, columns: [], sample_rows: [], measured_by: [],
  }];
  const price = priceMissionByCode([{ rows: 50, costPerRowUsd: usd, deliver: true }]);
  return { summary_ar: "شركات", stages, price: revision === undefined ? price : { ...price, pricedUnder: revision } };
}
const mission = (stored: PricedPlan) => ({ plan: stored, id: "msn_test", user_id: "user_test" });

describe("approval across a catalog sync", () => {
  it("refuses the old card before reserving and approves a regenerated card at the new catalog price", async () => {
    const { client, calls, ledger } = fakeMoneyClient();
    const old = plan(changed, 0.000495, 1);
    expect(await approveMission(client, mission(old))).toMatchObject({ ok: false, code: "plan_changed" });
    expect(calls).toEqual([]);
    expect(ledger.map((row) => row.type)).toEqual(["topup"]);
    const catalog = loadTregCatalog();
    const usd = expectedCost(catalog.byId.get(changed)!, catalog, undefined).usdPerItem!;
    const current = plan(changed, usd);
    expect(current.price.pricedUnder).toBe(20); // DT-20270101-PRICE-REV20 CHANGED: revision 20, +15 entries (stamp and count only for this assertion). Earlier: DT-20261230-TREG-DRIFT CHANGED: revision 19, +21 entries (stamp and count only for this assertion); earlier: DT-20261229-PRICE-REV18 CHANGED (D-0982): revision 18, +25 entries (stamp and count only for this assertion); OPS-TREG-price-rev17 (D-0838): revision 17 (stamp only for this assertion); // OPS-TREG-price-rev16 (D-0810): revision 16 (4 price_sync entries sinceRev 16 + 3 limadata declared corrections sinceRev 16; stamp only for this assertion); // OPS-TREG-price-rev15 (D-0796): revision 15 (22 DFS per_result entries rewritten to a per-record price with a call fee, sinceRev 15; stamp only for this assertion); // OPS-TREG-price-rev14 (PART 2, D-0788): revision 14 (Akta cap-only, DFS serp organic 0.004, 3 leadsforge ids priced; DFS + leadsforge sinceRev 14, stamp only for this assertion); OPS-TREG-price-rev13 (A1, D-0781): revision 13 (7 Findymail finder rows, sinceRev 13; the employees price moved by the declared correction, sinceRev 13); OPS-TREG-price-rev12: revision 12 (13 TREG price rises, 2 hold ids, 2 SpyFu row maxima, all sinceRev 12); OPS-TREG-cloro-reprice: revision 11 (5 Cloro prices lose TREG's sync surcharge, sinceRev 11); DT-20261219-treg-undercharge-sweep: revision 10 (D-0651: 113 TREG price rows with sinceRev 10, 622 cap-only rows with no price move); DT-20261219-diffbot-facet-cap: revision 9 (2 diffbot search caps, sinceRev 9); DT-20261218-treg-rev8-holds: revision 8 (3 TREG row bills with sinceRev 8: icypeas x2, leadsforge phone bulk); DT-20261218-treg-price-holds: revision 7 (D-0649: 47 TREG billing entries with sinceRev 7, the crawl minimum per call); DT-20261216-treg-repricing: revision 6 (44 crawl4ai prices rose to TREG's live price); DT-20261208-crawl4ai-fix: revision 3; DT-20261212-r6-oldpath: revision 4; DT-20261212-catalog-cost-drift: revision 5 (a fresh price carries the current revision; the only serialized difference)
    expect([old.price.maxChargePoints, old.price.reservePoints]).toEqual([208, 239]);
    expect([current.price.maxChargePoints, current.price.reservePoints]).toEqual([347, 399]);
    expect(await approveMission(client, mission(current))).toMatchObject({ ok: true, reservePoints: 399 });
  });

  it("still approves a revision-1 card that only uses an unchanged source", async () => {
    const catalog = loadTregCatalog();
    expect([catalog.byId.has(unchanged), catalog.withdrawnIds?.has(unchanged) ?? false, PINNED_PRICE_IDS.has(unchanged), SYNCED_PRICE_IDS.has(unchanged), priceChangedSince(catalog).has(unchanged)]).toEqual([true, false, false, false, false]);
    const { client } = fakeMoneyClient();
    const old = plan(unchanged, 0.000178, 1);
    expect(await approveMission(client, mission(old))).toMatchObject({ ok: true, reservePoints: old.price.reservePoints });
  });

  it("the corrected tomba source (revision 5) is no longer unchanged: a revision-1 or revision-4 card is refused with plan_changed before any reservation; a card priced under the current revision approves", async () => {
    expect(priceChangedSince(loadTregCatalog()).get(corrected)).toBe(5);
    for (const rev of [1, 4]) {
      const { client, calls, ledger } = fakeMoneyClient();
      expect(await approveMission(client, mission(plan(corrected, 0.000178, rev))), String(rev)).toMatchObject({ ok: false, code: "plan_changed" });
      expect(calls, String(rev)).toEqual([]);
      expect(ledger.map((row) => row.type), String(rev)).toEqual(["topup"]);
    }
    const { client } = fakeMoneyClient();
    // a card the code priced under the current revision (the declared tomba floor applied: the stored sample alone is below it) approves at exactly its shown hold
    const raw = plan(corrected, 0.000178);
    const fresh: PricedPlan = { ...raw, price: repriceStoredPlan(raw) };
    expect(fresh.price.pricedUnder).toBe(CATALOG_PRICE_REV);
    expect(fresh.price.reservePoints).toBeGreaterThan(raw.price.reservePoints);
    expect(await approveMission(client, mission(fresh))).toMatchObject({ ok: true, reservePoints: fresh.price.reservePoints });
    // the same card with the raw (pre-floor) price shown is refused: the approval refresh still guards it
    expect(await approveMission(fakeMoneyClient().client, mission(raw))).toMatchObject({ ok: false, code: "plan_changed" });
  });

  it.each([0, 30])("settles %i delivered items at the sealed rate after a real gateway refuses a withdrawn source", async (rows) => {
    const { client, jobs } = fakeMoneyClient();
    const old = plan(changed, 0.000495, 1);
    // Seed the old accepted quote through the money boundary, independently of the current approval guard.
    const quote = {
      p_quote_id: "quote_old", p_user_id: "user_test", p_quote_hash: "a".repeat(64),
      p_items: [{ unitPricePoints: old.price.unitPricePoints, targetVolumeMax: 50 }],
      p_total_points: old.price.reservePoints, p_output_formats: ["xlsx"], p_expires_at: new Date(Date.now() + 60_000).toISOString(),
    };
    await client.rpc("create_quote_atomic", quote);
    const accepted = await client.rpc("accept_quote_atomic", {
      p_quote_id: quote.p_quote_id, p_user_id: quote.p_user_id, p_expected_quote_hash: quote.p_quote_hash,
    });
    expect(accepted.data).toMatchObject({ success: true });
    const job = jobs.get(accepted.data.job_id)!;
    await client.rpc("claim_job_chunk", { p_job_id: job.id, p_expected_step: 0, p_lease_seconds: 30 });
    const catalog = loadTregPriceBaseline();
    applyPriceSync(catalog, { revision: 3, entries: [{
      id: changed, was: priceSyncTuple(catalog.byId.get(changed)!.cost),
      withdrawn: true, since: "2026-11-20",
    }] }, PINNED_PRICE_IDS);
    const w = makeHarness({ catalog, phase: "execution", budgetUsd: 0.15, responses: [tregResult(postsPage(rows), 0.03)] });
    expect(await w.gateway.tregCall({ endpoint_id: changed, params: { max_results: 50 } })).toMatchObject({ ok: false, refused: "not_sellable" });
    expect(w.call).not.toHaveBeenCalled();
    expect(w.budget.spentUsd()).toBe(0);
    let deliveredUnits = 0;
    if (rows) {
      const fallback = await w.gateway.tregCall({ endpoint_id: POSTS_ENDPOINT, params: { query: "example" } });
      if (!fallback.ok) throw new Error(JSON.stringify(fallback));
      deliveredUnits = fallback.rows_in_page;
      expect(deliveredUnits).toBe(rows);
    }
    const charge = Math.ceil(deliveredUnits * old.price.unitPricePoints);
    expect(await settleMission(client, {
      jobId: job.id, deliveredUnits, unitPricePoints: job.unit_price, reservedPoints: job.reserved_credits,
      costUsd: w.budget.spentUsd(), resultPath: rows ? "output.xlsx" : null,
    })).toMatchObject({
      ok: true, kind: rows ? "settled" : "released", chargedPoints: charge, releasedPoints: old.price.reservePoints - charge,
    });
  });
});

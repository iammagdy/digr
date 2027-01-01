import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { approveMission } from "../src/lib/agentMission/lifecycle";
import { LEGACY_GLOBAL_PRICE_REV, planNeedsRequote, priceChangedSince } from "../src/lib/agentMission/catalogPriceGuard";
import { stagePriceInputs, type PricedPlan, type PricedStage } from "../src/lib/agentMission/plan";
import { priceMissionByCode } from "../src/lib/agentMission/price";
import { unitCost } from "../src/lib/modelPlanner/pricing";
import { CATALOG_PRICE_REV, DECLARED_PRICE_CORRECTIONS, loadTregCatalog, PINNED_PRICE_IDS, SYNCED_PRICE_IDS } from "../src/lib/treg/catalog";
import { fakeMoneyClient } from "./helpers/agentMoney";
import { R20_IDS } from "./helpers/rev20";

/**
 * DT-20261212-r6-oldpath, Gate 1 r1 P0-2: revision 4 re-quotes ONLY the unapproved cards that depend on what it changed (a stage, its recipe or alternative, a priced contact helper, or a routed endpoint whose price is read from a corrected
 * sibling). An unrelated revision-3 card (a crawl card) approves exactly as on main; the frozen rule of revisions 1 to 3 and the withdrawal rule are unchanged. Fakes only: no network, no real money.
 */
vi.stubGlobal("fetch", () => { throw new Error("a real network call was attempted"); });

const catalog = loadTregCatalog();
const CRAWL = "crawl4ai.web.crawl";
// DT-20261212-catalog-cost-drift PR-2 fix 2 (D-0563): revision 5 corrects the tomba reveal source, so it is no longer an unchanged stage. LIVE is an endpoint that NO revision changed (not withdrawn, not pinned,
// not synced, not in priceChangedSince) at the same measured cost ($0.00894 a row), so every stored price below is the same number; CORRECTED keeps the tomba case and proves it is re-quoted now.
const LIVE = "openmart.companies.search"; // unchanged by every revision
const CORRECTED = "tomba.companies.search.reveal"; // corrected in revision 5
const VERIFY = "sixtyfour.people.email.verify"; // corrected in revision 4 (0.024 -> 0.03)
const PLAN_CHANGED_AR = "تغيّر سعر الخطة عن المخزّن؛ أعد التخطيط.";
const since = priceChangedSince(catalog);
const UNCHANGED_VERIFY = catalog.endpoints.find((e) => e.capability === catalog.byId.get(VERIFY)!.capability && e.kind !== "routed" && !since.has(e.id) && (e.cost?.usd ?? 0) > 0)!.id;

const stage = (key: string, endpointId: string, rows: number, usd: number): PricedStage => ({
  key, title_ar: "صفحات", endpoint_id: endpointId, parent_key: null, expected_rows: rows, planned_rows: rows,
  measured_cost_per_row_usd: usd, measured_from_calls: [], deliver: true, columns: [], sample_rows: [], measured_by: [],
} as unknown as PricedStage);
const card = (stages: PricedStage[], revision: number, contact_steps?: unknown[]): PricedPlan => {
  const price = priceMissionByCode(stagePriceInputs(stages, contact_steps as never));
  return { summary_ar: "خطة", stages, price: { ...price, pricedUnder: revision }, ...(contact_steps ? { contact_steps } : {}) } as PricedPlan;
};
const verifierStep = (verifier: string, usd: number) => ({ kind: "email", stage_key: "people", column_key: "email", status_key: "email_status", per_person_usd: usd, max_person_usd: usd, finders: [], verifiers: [{ id: verifier, usd }] });
const mission = (plan: PricedPlan) => ({ plan, id: "msn_r6", user_id: "user_r6" });

describe("P0-2: a revision-3 card that depends on nothing revision 4 changed approves as on main", () => {
  it("an eight-page crawl card priced under revision 3: not re-quoted for revision 4 (re-quoted since revision 7); one priced under revision 7 approves at its stored price, money calls made", async () => {
    const m = fakeMoneyClient();
    // DT-20261218-treg-price-holds (D-0649): revision 7 adds the crawl's minimum per call (sinceRev 7), so the revision-3 crawl card is re-quoted now, by revision 7 and not by revision 4
    expect(planNeedsRequote(card([stage("pages", CRAWL, 8, 0.0005)], 3))).toBe(true);
    expect(priceChangedSince().get(CRAWL)).toBe(7);
    const crawl = card([stage("pages", CRAWL, 8, 0.0005)], 7);
    expect(planNeedsRequote(crawl)).toBe(false);
    const approved = await approveMission(m.client, mission(crawl));
    expect(approved).toMatchObject({ ok: true, reservePoints: crawl.price.reservePoints, unitPricePoints: crawl.price.unitPricePoints, deliveredRows: 8 });
    expect(m.calls.length).toBeGreaterThan(0);
  });
  it("the frozen rule of revisions 1 to 3 stays: a crawl card priced under revision 2 is refused before any money call", async () => {
    expect(LEGACY_GLOBAL_PRICE_REV).toBe(3);
    const m = fakeMoneyClient();
    expect(await approveMission(m.client, mission(card([stage("pages", CRAWL, 8, 0.0005)], 2)))).toEqual({ ok: false, code: "plan_changed", messageAr: PLAN_CHANGED_AR });
    expect(m.calls).toEqual([]);
  });
});

describe("P0-2: a card whose dependency changed in revision 4 is re-quoted, whatever role the endpoint plays", () => {
  it("a stage on a corrected endpoint: re-quoted under revision 3, not under the current one", () => {
    expect(planNeedsRequote(card([stage("people", "sixtyfour.people.search", 10, 0.024)], 3))).toBe(true);
    expect(planNeedsRequote(card([stage("people", "sixtyfour.people.search", 10, 0.03)], CATALOG_PRICE_REV))).toBe(false);
  });
  it("a corrected endpoint that is only the contact step's VERIFIER (no stage reads it): refused under revision 3 before any money call; the same card under revision 4 approves", async () => {
    const stale = card([stage("people", LIVE, 10, 0.00894)], 3, [verifierStep(VERIFY, 0.024)]);
    expect(planNeedsRequote(stale)).toBe(true);
    const m = fakeMoneyClient();
    expect(await approveMission(m.client, mission(stale))).toEqual({ ok: false, code: "plan_changed", messageAr: PLAN_CHANGED_AR });
    expect(m.calls).toEqual([]);
    const fresh = card([stage("people", LIVE, 10, 0.00894)], CATALOG_PRICE_REV, [verifierStep(VERIFY, 0.03)]);
    expect(planNeedsRequote(fresh)).toBe(false);
    expect(await approveMission(fakeMoneyClient().client, mission(fresh))).toMatchObject({ ok: true, reservePoints: fresh.price.reservePoints });
  });
  it("COUNTER: the same revision-3 card with an unchanged verifier is not re-quoted", () => {
    expect([catalog.byId.has(LIVE), PINNED_PRICE_IDS.has(LIVE), SYNCED_PRICE_IDS.has(LIVE), since.has(LIVE)]).toEqual([true, false, false, false]);
    expect(planNeedsRequote(card([stage("people", LIVE, 10, 0.00894)], 3, [verifierStep(UNCHANGED_VERIFY, 0.01)]))).toBe(false);
  });
  it("the same revision-3 and revision-4 card on the CORRECTED tomba source (revision 5) is re-quoted before any money call", async () => {
    expect(since.get(CORRECTED)).toBe(5);
    for (const rev of [3, 4]) {
      const stale = card([stage("people", CORRECTED, 10, 0.00894)], rev, [verifierStep(UNCHANGED_VERIFY, 0.01)]);
      expect(planNeedsRequote(stale), `rev ${rev}`).toBe(true);
      const m = fakeMoneyClient();
      expect(await approveMission(m.client, mission(stale))).toEqual({ ok: false, code: "plan_changed", messageAr: PLAN_CHANGED_AR });
      expect(m.calls).toEqual([]);
    }
  });
});

describe("P0-2: the two routed rows whose price moved with no change to their own row are re-quoted too", () => {
  const ROUTED = ["treg.people.email.find.personal", "treg.people.email.verify"];
  it("exactly these routed ids are in revision 4's set, each because its dearest sibling is a corrected row (pricing.ts: a routed price is the worst sibling)", () => {
    // OPS-TREG-price-rev17 CHANGED (D-0838): treg.web.map joins the set at revision 17 (its worst sibling moved, 0.005 -> 0.002). treg.people.phone.find left revision 13: at 0.25 it equals the baseline again, so it has NO entry (a card stored at the dearer 0.49 keeps its price; it is not under-charged)
    const routedInSet = [...since.keys()].filter((id) => catalog.byId.get(id)?.kind === "routed" && since.get(id) !== 17 && since.get(id) !== 18 && since.get(id) !== 19 && since.get(id) !== 20).sort();
    expect(routedInSet).toEqual(ROUTED);
    const routed17 = [...since.keys()].filter((id) => catalog.byId.get(id)?.kind === "routed" && since.get(id) === 17).sort();
    expect(routed17).toEqual(["treg.web.map"]);
    // DT-20261229-PRICE-REV18 CHANGED (D-0982): the two LinkedIn routed ids join the set at revision 18 (their worst sibling is a revision-18 row).
    const routed18 = [...since.keys()].filter((id) => catalog.byId.get(id)?.kind === "routed" && since.get(id) === 18).sort();
    expect(routed18).toEqual(["treg.linkedin.post.detail"]);
    // DT-20261230-TREG-DRIFT CHANGED (revision 19): four routed ids lose a retired sibling
    const routed19 = [...since.keys()].filter((id) => catalog.byId.get(id)?.kind === "routed" && since.get(id) === 19).sort();
    expect(routed19).toEqual(["treg.linkedin.post.comments", "treg.linkedin.post.reactions", "treg.linkedin.user.posts", "treg.tiktok.search.users"]);
    // DT-20270101-PRICE-REV20 CHANGED (revision 20): the worst sibling of two routed ids is a PredictLeads tool whose price halved
    const routed20 = [...since.keys()].filter((id) => catalog.byId.get(id)?.kind === "routed" && since.get(id) === 20).sort();
    expect(routed20).toEqual(["treg.companies.jobs.search", "treg.companies.news"]);
    expect(since.has("treg.people.phone.find")).toBe(false);
    expect(catalog.byId.get("treg.people.phone.find")!.siblings).toContain("findymail.search.phone");
    const corrected = new Map(DECLARED_PRICE_CORRECTIONS.filter((c) => c.sinceRev === 4).map((c) => [c.id, c]));
    for (const id of ROUTED) {
      const e = catalog.byId.get(id)!;
      const sib = e.siblings.filter((s) => corrected.has(s));
      expect(sib, id).toHaveLength(1);
      expect(unitCost(e, catalog)?.usd, id).toBe(corrected.get(sib[0])!.now.usd); // 0.6 and 0.03 now (0.48 and 0.024 on main)
      expect(since.get(id), id).toBe(4);
    }
  });
  it("a revision-3 card whose verifier is the routed verifier is re-quoted; every direct row outside the 12 corrections is not in the set", () => {
    expect(planNeedsRequote(card([stage("people", LIVE, 10, 0.00894)], 3, [verifierStep("treg.people.email.verify", 0.024)]))).toBe(true);
    // D-0563: the set is cumulative (revision 5 adds its own corrections); this historical check is scoped to the ids revision 4 changed, and the revision-5 ids are exactly revision 5's corrections
    const directSince = (rev: number) => [...since.entries()].filter(([id, r]) => r === rev && catalog.byId.get(id)?.kind !== "routed").map(([id]) => id).sort();
    expect(directSince(4)).toEqual(DECLARED_PRICE_CORRECTIONS.filter((c) => c.sinceRev === 4).map((c) => c.id).sort());
    expect(directSince(5)).toEqual(DECLARED_PRICE_CORRECTIONS.filter((c) => c.sinceRev === 5).map((c) => c.id).sort());
    expect(directSince(6)).toEqual(DECLARED_PRICE_CORRECTIONS.filter((c) => c.sinceRev === 6).map((c) => c.id).sort()); // DT-20261216-treg-repricing
    // DT-20261218-treg-price-holds (D-0649, Gate 1 P1-1): revision 7 is the crawl correction plus every price_sync entry that carries sinceRev 7 (47); no routed row moved with them (its dearest sibling is unchanged)
    const sync7 = (JSON.parse(readFileSync("data/treg/price_sync.json", "utf8")) as { entries: Array<{ id: string; sinceRev?: number }> }).entries.filter((e) => e.sinceRev === 7).map((e) => e.id);
    expect(sync7).toHaveLength(34); // DT-20270101-PRICE-REV20 CHANGED: 45 -> 34, the 11 PredictLeads entries of revision 7 are re-priced and carry sinceRev 20 (proven below). Earlier: // DT-20261219-diffbot-facet-cap: revision 9 (2 diffbot search caps, sinceRev 9): the 2 diffbot search entries moved from sinceRev 7 to 9
    expect(directSince(7)).toEqual([...DECLARED_PRICE_CORRECTIONS.filter((c) => c.sinceRev === 7).map((c) => c.id), ...sync7].sort());
    expect([...since.entries()].filter(([id, r]) => r === 7 && catalog.byId.get(id)?.kind === "routed")).toEqual([]);
    // DT-20261219-treg-undercharge-sweep (revision 10, D-0651): revision 10 is exactly the 113 price_sync entries with sinceRev 10 (the 622 cap-only entries carry no sinceRev, so no card is re-quoted for them)
    const sync10 = (JSON.parse(readFileSync("data/treg/price_sync.json", "utf8")) as { entries: Array<{ id: string; sinceRev?: number }> }).entries.filter((e) => e.sinceRev === 10).map((e) => e.id);
    expect(sync10).toHaveLength(107); // OPS-TREG-price-rev16 (D-0810): 109 -> 107, influencersclub.creators.search and .similar (sinceRev 10) moved to sinceRev 16; OPS-TREG-price-rev13 (A1): 111 -> 109, findymail.search.domain and .reverse-email (sinceRev 10) moved to sinceRev 13; OPS-TREG-price-rev12: 113 -> 111, the two SpyFu competitors rows (sinceRev 10) moved to sinceRev 12 with their 550-row maximum
    expect(directSince(10)).toEqual([...sync10].sort());
    // OPS-TREG-cloro-reprice (revision 11): revision 11 is exactly the 5 Cloro price_sync entries with sinceRev 11
    const sync11 = (JSON.parse(readFileSync("data/treg/price_sync.json", "utf8")) as { entries: Array<{ id: string; sinceRev?: number }> }).entries.filter((e) => e.sinceRev === 11).map((e) => e.id);
    expect(sync11).toHaveLength(5);
    expect(directSince(11)).toEqual([...sync11].sort());
    // OPS-TREG-price-rev12 (revision 12): exactly the 17 price_sync entries with sinceRev 12; no routed row moved with them (its dearest sibling is unchanged, tests/ops-treg-price-rev12.test.ts T8)
    const sync12 = (JSON.parse(readFileSync("data/treg/price_sync.json", "utf8")) as { entries: Array<{ id: string; sinceRev?: number }> }).entries.filter((e) => e.sinceRev === 12).map((e) => e.id);
    expect(sync12).toHaveLength(16); // DT-20261230-TREG-DRIFT CHANGED (revision 19): keywords-for-app moved to 19
    expect(directSince(12)).toEqual([...sync12].sort());
    // OPS-TREG-price-rev17 CHANGED (D-0838): the 7 Findymail entries and the declared employees correction of revision 13 are re-dated to revision 17, so nothing is left at 13
    expect(directSince(13)).toEqual([]);
    // OPS-TREG-price-rev14 (PART 2, D-0788): revision 14 is exactly the 4 price_sync entries with sinceRev 14 (DFS serp organic, 3 leadsforge ids); the Akta cap-only entry carries no sinceRev, so it re-quotes nothing; no routed row moved with them (proven in tests/ops-treg-price-rev14.test.ts)
    const sync14 = (JSON.parse(readFileSync("data/treg/price_sync.json", "utf8")) as { entries: Array<{ id: string; sinceRev?: number }> }).entries.filter((e) => e.sinceRev === 14).map((e) => e.id);
    expect(sync14).toEqual(["dataforseo.google.serp.organic", "leadsforge.companies.lookalike.preview", "leadsforge.people.search", "leadsforge.people.search.count"]);
    expect(directSince(14)).toEqual([...sync14].sort());
    // OPS-TREG-price-rev15 (D-0796): revision 15 is exactly the 22 price_sync entries with sinceRev 15 (the DFS per_result ids); no routed row moved with them (proven in tests/ops-treg-price-rev15.test.ts)
    const sync15 = (JSON.parse(readFileSync("data/treg/price_sync.json", "utf8")) as { entries: Array<{ id: string; sinceRev?: number }> }).entries.filter((e) => e.sinceRev === 15).map((e) => e.id);
    expect(sync15).toHaveLength(22);
    expect(directSince(15)).toEqual([...sync15].sort());
    // OPS-TREG-price-rev16 (D-0810): revision 16 is exactly 4 price_sync entries with sinceRev 16 (2 icypeas bill-block entries and 2 influencersclub page-limit entries) plus the 3 limadata declared corrections (sinceRev 16); no routed row moved with them (proven in tests/ops-treg-price-rev16.test.ts)
    const sync16 = (JSON.parse(readFileSync("data/treg/price_sync.json", "utf8")) as { entries: Array<{ id: string; sinceRev?: number }> }).entries.filter((e) => e.sinceRev === 16).map((e) => e.id);
    expect(sync16.sort()).toEqual(["icypeas.companies.search", "icypeas.people.search", "influencersclub.creators.search", "influencersclub.creators.similar"]);
    expect(DECLARED_PRICE_CORRECTIONS.filter((c) => c.sinceRev === 16).map((c) => c.id).sort()).toEqual(["limadata.companies.search", "limadata.people.employees.search", "limadata.people.search"]);
    expect(directSince(16)).toEqual([...sync16, ...DECLARED_PRICE_CORRECTIONS.filter((c) => c.sinceRev === 16).map((c) => c.id)].sort());
    // OPS-TREG-price-rev17 (D-0838): revision 17 is exactly the 29 price_sync entries with sinceRev 17 plus the declared employees correction (sinceRev 17); the one routed id that moves with them is treg.web.map (checked above)
    const sync17 = (JSON.parse(readFileSync("data/treg/price_sync.json", "utf8")) as { entries: Array<{ id: string; sinceRev?: number }> }).entries.filter((e) => e.sinceRev === 17).map((e) => e.id);
    expect(sync17).toHaveLength(29);
    expect(DECLARED_PRICE_CORRECTIONS.filter((c) => c.sinceRev === 17).map((c) => c.id)).toEqual(["findymail.search.employees"]);
    expect(directSince(17)).toEqual([...sync17, "findymail.search.employees"].sort());
    // DT-20261229-PRICE-REV18 CHANGED (D-0982): revision 18 is exactly the 25 price_sync entries with sinceRev 18.
    const sync18 = (JSON.parse(readFileSync("data/treg/price_sync.json", "utf8")) as { entries: Array<{ id: string; sinceRev?: number }> }).entries.filter((e) => e.sinceRev === 18).map((e) => e.id);
    expect(sync18).toHaveLength(25);
    expect(directSince(18)).toEqual([...sync18].sort());
    // DT-20270101-PRICE-REV20: revision 20 is exactly the 26 PredictLeads entries (11 re-priced, 15 new)
    const sync20 = (JSON.parse(readFileSync("data/treg/price_sync.json", "utf8")) as { entries: Array<{ id: string; sinceRev?: number }> }).entries.filter((e) => e.sinceRev === 20).map((e) => e.id);
    expect(sync20).toEqual(R20_IDS);
    expect(directSince(20)).toEqual([...R20_IDS]);
    expect([...since.values()].every((r) => r === 4 || r === 5 || r === 6 || r === 7 || r === 8 || r === 9 || r === 10 || r === 11 || r === 12 || r === 13 || r === 14 || r === 15 || r === 16 || r === 17 || r === 18 || r === 19 || r === 20)).toBe(true); /* DT-20261230-TREG-DRIFT CHANGED: revision 19 */ // OPS-TREG-price-rev16: revision 16; OPS-TREG-price-rev15: revision 15; OPS-TREG-price-rev14: revision 14; earlier: OPS-TREG-cloro-reprice: revision 11; DT-20261219-treg-undercharge-sweep: revision 10; DT-20261219-diffbot-facet-cap: revision 9 (2 diffbot search caps, sinceRev 9); DT-20261218-treg-rev8-holds: revision 8 adds 3 synced ids (checked in tests/dt-20261218-treg-rev8-holds.test.ts)
  });
});

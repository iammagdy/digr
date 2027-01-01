import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { CATALOG_PRICE_REV, DECLARED_PRICE_CORRECTIONS, applyPriceCorrections, parseCatalog, loadTregCatalog, type PriceCorrection, type TregCatalog } from "../src/lib/treg/catalog";
import { tregCallBoundOf } from "../agent/src/gateway";
import { expectedCost } from "../src/lib/agentMission/sourceRanking";
import { peopleEstimateOf } from "../src/lib/agentMission/peopleEstimate";
import { peopleSourcesForCompanies } from "../src/lib/agentMission/childSources";
import { priceMissionByCode } from "../src/lib/agentMission/price";
import { priceStep, unitCost } from "../src/lib/modelPlanner/pricing";
import { approveMission } from "../src/lib/agentMission/lifecycle";
import { planNeedsRequote } from "../src/lib/agentMission/catalogPriceGuard";
import { classifyNoCardEnd, noCardSentenceAr, INTERNAL_PLANNING_AR, SOURCES_FAILED_AR } from "../src/lib/agentMission/refusal";
import { B2B_CARDS } from "../src/lib/agentMission/stage3/b2bCards";

const DIR = `${process.cwd()}/data/treg/`;
/** A FRESH parse of the pinned snapshot: no shared cache, no shared objects (D8). */
const fresh = (): TregCatalog => parseCatalog(JSON.parse(readFileSync(`${DIR}treg_catalog_sellable.json`, "utf8")), JSON.parse(readFileSync(`${DIR}treg_write_actions.json`, "utf8")));
const FIND = "findymail.search.employees";
const BLITZ = ["blitzapi.people.employee-finder", "blitzapi.people.search", "blitzapi.people.waterfall-icp"];
// DT-20261212-catalog-cost-drift PR-2 (D-0555): aiark.people.search and tomba.companies.search.reveal are corrected at revision 5, so they left the controls
const CONTROLS = ["aviato.people.search", "aviato.people.search.simple", "icypeas.people.search"];

describe("T7 (D8): the declared correction layer checks the WHOLE old tuple and fails loudly on a surprise", () => {
  it("stale snapshot (the pinned one): every entry is applied; a second application to the corrected object is a no-op (already correct)", () => {
    const c = fresh();
    expect(applyPriceCorrections(c).map((r) => r.state)).toEqual(DECLARED_PRICE_CORRECTIONS.map(() => "applied"));
    // OPS-TREG-price-rev16 CHANGED (D-0810, HoCR G1-r1 P1-4 ruling, applied here too): the three limadata corrections of revision 16 change a `basis` only, so their old tuple (record, 0.002) still matches the corrected object and the second pass reports `applied` for them. It is a no-op in effect: the cost after the second pass deep-equals the cost after the first. The 17 older ones stay `already_correct`, pinned exactly.
    const costs = (x: TregCatalog) => JSON.stringify(x.endpoints.map((e) => [e.id, e.cost, e.inputs]));
    const afterPass1 = costs(c);
    const LIMADATA_R16 = ["limadata.companies.search", "limadata.people.employees.search", "limadata.people.search"];
    expect(DECLARED_PRICE_CORRECTIONS.filter((x) => x.sinceRev === 16).map((x) => x.id)).toEqual(LIMADATA_R16);
    expect(applyPriceCorrections(c).map((r) => [r.id, r.state])).toEqual(DECLARED_PRICE_CORRECTIONS.map((x) => [x.id, LIMADATA_R16.includes(x.id) ? "applied" : "already_correct"]));
    expect(costs(c)).toBe(afterPass1);
  });
  it("unexpected drift in ANY field of the tuple (unit, price, the size input's default / minimum / maximum) throws and names the endpoint; a missing endpoint throws", () => {
    const drift = (mutate: (c: TregCatalog) => void) => { const c = fresh(); mutate(c); return () => applyPriceCorrections(c); };
    expect(drift((c) => { (c.byId.get(FIND) as any).cost = { ...(c.byId.get(FIND) as any).cost, unit: "page" }; })).toThrow(/findymail\.search\.employees/);
    expect(drift((c) => { (c.byId.get(FIND) as any).cost = { ...(c.byId.get(FIND) as any).cost, usd: 0.03 }; })).toThrow(/findymail/);
    expect(drift((c) => { (c.byId.get(FIND) as any).inputs = (c.byId.get(FIND) as any).inputs.map((i: any) => (i.name === "count" ? { ...i, maximum: 5 } : i)); })).toThrow(/findymail/);
    expect(drift((c) => { (c.byId.get(FIND) as any).inputs = (c.byId.get(FIND) as any).inputs.map((i: any) => (i.name === "count" ? { ...i, default: 2 } : i)); })).toThrow(/findymail/);
    // DT-20261219-treg-undercharge-sweep (D-0651, G2): employee-finder and people.search left this layer for the price sync (validated by the sync's own `was` check); waterfall-icp is still a declared correction
    expect(drift((c) => { (c.byId.get(BLITZ[2]) as any).cost = { ...(c.byId.get(BLITZ[2]) as any).cost, usd: 0.0007 }; })).toThrow(/blitzapi\.people\.waterfall-icp/);
    expect(() => applyPriceCorrections(fresh(), [{ ...DECLARED_PRICE_CORRECTIONS[0], id: "no.such.endpoint" } as PriceCorrection])).toThrow(/not in the snapshot/);
  });
  it("a refreshed snapshot that already holds the corrected tuple is left alone (no throw)", () => {
    const c = fresh();
    applyPriceCorrections(c);
    expect(() => applyPriceCorrections(c)).not.toThrow();
  });
  it("the pinned snapshot bytes are untouched and the real loader applies every entry exactly once", () => {
    const real = loadTregCatalog();
    expect(real.byId.get(FIND)!.cost).toMatchObject({ unit: "result", usd: 0.0198 }); // OPS-TREG-price-rev17 CHANGED (D-0838): 0.049 -> 0.0198; unit, count default 1, min 1 and max 3 are as before
    expect(real.byId.get(FIND)!.inputs.find((i) => i.name === "count")).toMatchObject({ default: 1, minimum: 1, maximum: 3 });
    for (const id of BLITZ) expect(real.byId.get(id)!.cost?.usd).toBe(0.001);
    expect(CATALOG_PRICE_REV).toBe(20); // DT-20270101-PRICE-REV20 CHANGED: revision 20, +15 entries (stamp and count only for this assertion). Earlier: DT-20261230-TREG-DRIFT CHANGED: revision 19, +21 entries (stamp and count only for this assertion); earlier: DT-20261229-PRICE-REV18 CHANGED (D-0982): revision 18, +25 entries (stamp and count only for this assertion); OPS-TREG-price-rev17 (D-0838): revision 17 (stamp only for this assertion); // OPS-TREG-price-rev16 (D-0810): revision 16 (4 price_sync entries sinceRev 16 + 3 limadata declared corrections sinceRev 16; stamp only for this assertion); // OPS-TREG-price-rev15 (D-0796): revision 15 (22 DFS per_result entries rewritten to a per-record price with a call fee, sinceRev 15; stamp only for this assertion); // OPS-TREG-price-rev14 (PART 2, D-0788): revision 14 (Akta cap-only, DFS serp organic 0.004, 3 leadsforge ids priced; DFS + leadsforge sinceRev 14, stamp only for this assertion); OPS-TREG-price-rev13 (A1, D-0781): revision 13 (7 Findymail finder rows, sinceRev 13; the employees price moved by the declared correction, sinceRev 13); OPS-TREG-price-rev12: revision 12 (13 TREG price rises, 2 hold ids, 2 SpyFu row maxima, all sinceRev 12); OPS-TREG-cloro-reprice: revision 11 (5 Cloro prices lose TREG's sync surcharge, sinceRev 11); DT-20261219-treg-undercharge-sweep: revision 10 (D-0651: 113 TREG price rows with sinceRev 10, 622 cap-only rows with no price move); DT-20261219-diffbot-facet-cap: revision 9 (2 diffbot search caps, sinceRev 9); DT-20261218-treg-rev8-holds: revision 8 (3 TREG row bills with sinceRev 8: icypeas x2, leadsforge phone bulk); DT-20261218-treg-price-holds: revision 7 (D-0649: 47 TREG billing entries with sinceRev 7, the crawl minimum per call); DT-20261216-treg-repricing: revision 6 (44 crawl4ai prices rose to TREG's live price); DT-20261208-crawl4ai-fix: web.crawl was revision 3; DT-20261212-r6-oldpath: email.reverse's billed-miss price is revision 4; DT-20261212-catalog-cost-drift PR-2: aiark, tomba and anyapi are revision 5
  });
  it("T8 parity: the stage3 card copy of the blitz employee-finder price equals the catalog", () => {
    const card = B2B_CARDS.find((c) => c.endpointId === "blitzapi.people.employee-finder")!;
    expect(card.costUsd).toBe(loadTregCatalog().byId.get("blitzapi.people.employee-finder")!.cost!.usd);
  });
});

/** The settings of the time of this correction (D-0404 removed the minimum for new plans; a card stored before keeps these). */
const THEN = { markup: 10, minChargePoints: 200 };
describe("T8 (D8): estimates and customer quotes recomputed from the REAL correction on one of two independent parses", () => {
  const before = fresh();
  const after = fresh();
  applyPriceCorrections(after);
  // DT-20261219-treg-undercharge-sweep (D-0651, G2): two of the three blitz rows now get their 0.001 from the price sync (revision 10), so the blitz checks read the loaded catalog (corrections + sync); the list test below stays on the correction layer alone
  const loaded = loadTregCatalog();
  it("findymail estimate: 0.0198 x min(count, 3) (unset = 1) (OPS-TREG-price-rev17 CHANGED: 0.049 at revision 13); blitz 0.001 x max_results; controls identical", () => {
    const bound = (c: TregCatalog, id: string, p: Record<string, unknown>) => tregCallBoundOf(id, p, c)!;
    for (const [count, want] of [[undefined, 0.0198], [1, 0.0198], [2, 0.0396], [3, 0.0594], [5, 0.0594], [10, 0.0594]] as Array<[number | undefined, number]>) expect(bound(after, FIND, count === undefined ? {} : { count })).toBeCloseTo(want, 9);
    expect(bound(before, FIND, { count: 3 })).toBeCloseTo(0.0198, 9);
    for (const [n, want] of [[1, 0.001], [2, 0.002], [10, 0.01]] as Array<[number, number]>) for (const id of BLITZ) expect(bound(loaded, id, { max_results: n })).toBeCloseTo(want, 9);
    for (const id of CONTROLS) expect(bound(after, id, {})).toBe(bound(before, id, {}));
  });
  it("findymail is priced PER PERSON: 0.0198 (OPS-TREG-price-rev17 CHANGED: 0.049 at revision 13) whatever the sample size (the call-unit division by sample rows no longer applies); a call-unit endpoint WITHOUT per-result still divides", () => {
    for (const rows of [1, 3, 20]) expect(priceStep(unitCost(after.byId.get(FIND)!, after)!, { rowsPerCall: rows, passRate: 1, source: "sample" }).costPerRecordUsd).toBeCloseTo(0.0198, 9);
    expect(priceStep(unitCost(before.byId.get(FIND)!, before)!, { rowsPerCall: 3, passRate: 1, source: "sample" }).costPerRecordUsd).toBeCloseTo(0.0066, 9);
    const control = after.byId.get("aviato.people.search")!;
    expect(priceStep(unitCost(control, after)!, { rowsPerCall: 5, passRate: 1, source: "sample" }).costPerRecordUsd).toBeCloseTo(0.0025 / 5, 9);
  });
  it("the customer's quote (markup 10 and the 200-point minimum of the time, as stored on cards quoted before D-0404), before -> after, for (a) 2 companies + 1 manager each and (b) 5 companies + 2 each; companies-only unchanged", () => {
    const card = (c: TregCatalog, id: string, companies: number, people: number) => {
      const per = expectedCost(c.byId.get(id)!, c, undefined).usdPerItem as number;
      const p = priceMissionByCode([{ rows: companies, costPerRowUsd: 0.0005, deliver: true }, { rows: people, costPerRowUsd: per, deliver: true }], { settings: THEN });
      return [p.maxChargePoints, p.reservePoints];
    };
    const only = (rows: number) => { const p = priceMissionByCode([{ rows, costPerRowUsd: 0.0005, deliver: true }], { settings: THEN }); return [p.maxChargePoints, p.reservePoints]; };
    expect(only(2)).toEqual([200, 200]);
    expect(only(5)).toEqual([200, 200]);
    expect(card(before, FIND, 2, 2)).toEqual([200, 200]);
    expect(card(after, FIND, 2, 2)).toEqual([367, 422]); // OPS-TREG-price-rev17 CHANGED (D-0838): [688, 791] at 0.049; back to the 0.0198 values
    expect(card(before, FIND, 5, 10)).toEqual([212, 243]);
    expect(card(after, FIND, 5, 10)).toEqual([1246, 1433]); // OPS-TREG-price-rev17 CHANGED (D-0838): [2852, 3280] at 0.049
    expect(card(before, BLITZ[1], 2, 2)).toEqual([200, 200]);
    expect(card(loaded, BLITZ[1], 2, 2)).toEqual([200, 200]);
    expect(card(before, BLITZ[1], 5, 10)).toEqual([200, 212]);
    expect(card(loaded, BLITZ[1], 5, 10)).toEqual([212, 244]);
    for (const id of CONTROLS.slice(0, 3)) expect(card(after, id, 5, 10)).toEqual(card(before, id, 5, 10));
  });
  it("the estimated people stage: the dearest of the top 3 sources is blitz at 0.001 (was 0.000495); findymail leaves the table (its price per person is now real)", () => {
    const est = (c: TregCatalog) => peopleEstimateOf(peopleSourcesForCompanies(c, () => true, Date.parse("2026-11-19T12:00:00Z")), new Set());
    expect(est(before)!.costPerPersonUsd).toBeCloseTo(0.000495198, 8);
    // DT-20261219-treg-undercharge-sweep (D-0651, revision 10): getleadsio.people.decision_makers had no price (0) and stayed out of the table; at its revision-10 price (0.000855 a record, 0.000965 a person at its yield) it is the third of the top 3, so the dearest of the three is it, not blitz. The corrections-only catalog keeps blitz's 0.001 out of the top 3 (two of its rows are sync rows now).
    expect(est(loaded)!.costPerPersonUsd).toBeCloseTo(0.000965447, 8);
    expect(est(loaded)!.endpointIds.slice(0, 3)).toEqual(["aviato.companies.employees", "aviato.companies.founders", "getleadsio.people.decision_makers"]);
    expect(est(loaded)!.endpointIds).not.toContain(FIND);
    expect(est(before)!.endpointIds).toContain(FIND);
  });
  const SIXTYFOUR = ["companies.intelligence.start", "companies.search", "people.email.find.personal", "people.email.find.work", "people.email.reverse", "people.email.verify", "people.intelligence.start", "linkedin.enrich", "people.phone.find", "people.phone.reverse", "people.qualify.start", "people.search"].map((s) => `sixtyfour.${s}`);
  it("only the corrected endpoints differ between the two catalogs (price, unit and limits): the four of D-0135, crawl4ai.web.crawl (DT-20261208-crawl4ai-fix) the 12 sixtyfour rows at $0.30/credit (DT-20261212-r6-oldpath) aiark, tomba and anyapi (DT-20261212-catalog-cost-drift PR-2) and the two sinceRev-6 rows (DT-20261216-treg-repricing)", () => {
    const ids = before.endpoints.filter((e) => JSON.stringify([e.cost, e.inputs]) !== JSON.stringify([after.byId.get(e.id)!.cost, after.byId.get(e.id)!.inputs])).map((e) => e.id).sort();
    expect(ids).toEqual([FIND, BLITZ[2], "crawl4ai.web.crawl", ...SIXTYFOUR, "aiark.people.search", "tomba.companies.search.reveal", "anyapi.web.crawl", ...DECLARED_PRICE_CORRECTIONS.filter((c) => c.sinceRev === 6 || c.sinceRev === 16).map((c) => c.id)].sort()); // OPS-TREG-price-rev16 (D-0810): + the 3 limadata corrections of revision 16 (a minimum per call; `tests/ops-treg-price-rev16.test.ts` T4 proves them)
  });
});

describe("D7: an unapproved card quoted before the correction is refused at approval BEFORE anything is reserved or charged", () => {
  const stage = (endpoint: string) => ({ key: "people", endpoint_id: endpoint, planned_rows: 2, deliver: true, measured_cost_per_row_usd: 0.00099, columns: [], title_ar: "x", parent_key: null }) as never;
  const oldPlan = (endpoint: string, pricedUnder?: number) => ({ stages: [stage(endpoint)], price: { rule: 2, settings: { markup: 10, minChargePoints: 200 }, unitPricePoints: 1, reservePoints: 1, deliveredRows: 2, ...(pricedUnder === undefined ? {} : { pricedUnder }) } }) as never;
  it("planNeedsRequote: no stamp + a corrected endpoint -> true; the current stamp -> false (a regenerated card is never refused); an unrelated endpoint -> false", () => {
    expect(planNeedsRequote(oldPlan(FIND))).toBe(true);
    expect(planNeedsRequote(oldPlan("blitzapi.people.search", 0))).toBe(true);
    expect(planNeedsRequote(oldPlan(FIND, CATALOG_PRICE_REV))).toBe(false);
    expect(planNeedsRequote(oldPlan("aviato.people.search"))).toBe(false);
    expect(planNeedsRequote(oldPlan("aiark.people.search"))).toBe(true); // corrected at revision 5 (D-0555): an old direct aiark card re-quotes by design
  });
  it("a plan priced now carries the current revision", () => {
    expect(priceMissionByCode([{ rows: 2, costPerRowUsd: 0.01, deliver: true }]).pricedUnder).toBe(CATALOG_PRICE_REV);
  });
  it("approveMission answers plan_changed and touches the ledger NOT AT ALL (no quote, no reserve, no charge); the customer text is customerActions.ts's, verbatim", async () => {
    const rpc = vi.fn();
    const client = { rpc, from: vi.fn() };
    const out = await approveMission(client, { id: "m1", user_id: "u1", plan: oldPlan(FIND) });
    expect(out).toMatchObject({ ok: false, code: "plan_changed" });
    expect(rpc).not.toHaveBeenCalled();
    expect(client.from).not.toHaveBeenCalled();
    expect(readFileSync(`${process.cwd()}/src/lib/agentMission/customerActions.ts`, "utf8")).toContain("plan_changed: \"تغيّر سعر الخطة في النظام، ولم يُخصم شيء من رصيدك. أعد إرسال الطلب ليُحسب لك بالسعر المحدّث.\"");
    expect(readFileSync(`${process.cwd()}/src/lib/agentMission/customerActions.ts`, "utf8")).not.toContain("تغيّر سعر الخطة؛ اطلب المهمة من جديد");
  });
});

describe("D6: a planning that ended because every source failed never tells the customer «a limit on our side»", () => {
  const failed = (id: string) => ({ phase: "planning" as const, status: "failed" as const, endpoint_id: id, refused_reason: null, rows_returned: 0 });
  it("every planning call failed (the 402s of findymail and blitz): the typed admin reason stays sources_failed, the customer sentence is the neutral source-failure text", () => {
    const verdict = classifyNoCardEnd({ claim: null, endedWithoutAnswer: false, calls: [failed(FIND), failed(BLITZ[0]), failed(BLITZ[1])] } as never);
    expect(verdict).toEqual({ cls: "internal", reason: "sources_failed" });
    const sentence = noCardSentenceAr(verdict);
    expect(sentence).toBe(SOURCES_FAILED_AR);
    expect(sentence).not.toContain("حد من جانبنا");
    expect(sentence).not.toMatch(/route_max_cost|TREG|findymail|blitz|\d/i);
  });
  it("the real internal causes keep their own wording (an own limit, a plan that stayed invalid)", () => {
    expect(noCardSentenceAr({ cls: "internal", reason: "planning_over_budget" })).toBe(INTERNAL_PLANNING_AR);
    expect(noCardSentenceAr({ cls: "internal", reason: "plan_invalid_after_12_rejections" })).toBe(INTERNAL_PLANNING_AR);
  });
});

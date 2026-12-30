import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadTregCatalog, loadTregPriceBaseline, isSellable, type TregCatalog } from "../src/lib/treg/catalog";
import { buildLiveServicesCatalog, listedParsers, catalogCounts } from "../src/lib/liveServicesCatalog";
import { usableEndpoint, candidatesFor } from "../agent/src/llmPlanner/catalogView";
import { routeFactsOf } from "../agent/src/llmPlanner/routeCheck";

/**
 * DT-20261203-treg-ce-v2 (D-0427): TREG retired 9 of these ids (410) and rejects our stored v1 inputs on the other 8 (400
 * catalog_parameter_invalid). They are withdrawn through price_sync.json `withdrawn: true` (data only). Evidence:
 * /srv/diger-team/architect/work/DT-20261203-treg-ce-v2.md
 */
const RETIRED = [
  "companyenrich.companies.enrich.bulk.status", "companyenrich.companies.search.async.status", "companyenrich.companies.search.scroll",
  "companyenrich.companies.similar.count", "companyenrich.companies.similar.scroll", "companyenrich.people.email.bulk.start",
  "companyenrich.people.email.bulk.status", "companyenrich.people.search.async.status", "companyenrich.people.search.scroll",
];
const V1_REJECTED = [
  "companyenrich.companies.enrich.bulk.start", "companyenrich.companies.search.async.start", "companyenrich.people.search.async.start",
  "companyenrich.companies.search", "companyenrich.companies.similar", "companyenrich.people.search",
  "companyenrich.companies.search.count", "companyenrich.companies.search.preview",
];
const WITHDRAWN = [...RETIRED, ...V1_REJECTED];
const KEPT = [
  "companyenrich.companies.autocomplete", "companyenrich.companies.enrich", "companyenrich.companies.enrich.batch", "companyenrich.companies.enrich.by_properties",
  "companyenrich.companies.get", "companyenrich.companies.workforce", "companyenrich.geo.cities.search", "companyenrich.geo.countries.search",
  "companyenrich.geo.country.get", "companyenrich.geo.regions", "companyenrich.geo.states.search", "companyenrich.industries.list",
  "companyenrich.keywords.autocomplete", "companyenrich.technologies.autocomplete", "companyenrich.positions.autocomplete",
  "companyenrich.people.email", "companyenrich.people.get", "companyenrich.people.lookup",
];
// the rows that lose their only tool (start + poller both withdrawn): bulk company enrich, company export, bulk work-email, people export
const REMOVED_ROW_SLUGS = ["5d6b96b", "b438494", "d79d280", "e6be306"];

/** main's catalog for selection: a FRESH (uncached) load of the committed files with only the given withdrawals (prices are identical: withdrawals carry no rate). */
const withWithdrawn = (ids: ReadonlyArray<string>): TregCatalog => {
  const c = loadTregCatalog({ syncFile: path.join(process.cwd(), "data/treg/price_sync.json") });
  c.withdrawnIds = new Set([...(c.withdrawnIds ?? [])].filter((id) => !WITHDRAWN.includes(id)).concat(ids));
  return c;
};
const now = () => loadTregCatalog();
// PRICE-REV14 (PART 2, D-0788, HoCR P2-3): the 3 leadsforge ids that the revision-14 file prices (D-0785). The row «شركات مشابهة لشركة أو نطاق نموذجي» (slug be4e581) is the ONLY /services row they move.
const LEADSFORGE_PRICED = ["leadsforge.people.search", "leadsforge.people.search.count", "leadsforge.companies.lookalike.preview"];
const LOOKALIKE_SLUG = "be4e581";
/** The production-like world BEFORE revision 14: the committed file without the 3 leadsforge entries (so they are free again, as on main), the 17 withdrawals as in production. */
const beforeRev14 = (): TregCatalog => {
  const sync = JSON.parse(readFileSync(path.join(process.cwd(), "data/treg/price_sync.json"), "utf8")) as { entries: Array<{ id: string }> };
  sync.entries = sync.entries.filter((e) => !LEADSFORGE_PRICED.includes(e.id));
  const file = path.join(mkdtempSync(path.join(os.tmpdir(), "rev14-w4-")), "price_sync.json");
  writeFileSync(file, `${JSON.stringify(sync, null, 2)}\n`);
  return loadTregCatalog({ syncFile: file });
};
const pageOf = (r: { rows: Array<{ slug: string; json: string }> }) => {
  const hit = r.rows.filter((x) => x.slug === LOOKALIKE_SLUG);
  expect(hit).toHaveLength(1);
  const v = (JSON.parse(hit[0].json) as [string, string, { nameAr: string; pagePrice: unknown }])[2];
  expect(v.nameAr).toBe("شركات مشابهة لشركة أو نطاق نموذجي");
  return v.pagePrice;
};
const otherRows = (r: { rows: Array<{ slug: string; json: string }> }) => r.rows.filter((x) => x.slug !== LOOKALIKE_SLUG).map((x) => x.json);
const mainLike = () => withWithdrawn([]);
const rowsOf = (catalog: TregCatalog) => {
  const live = buildLiveServicesCatalog(catalog, listedParsers());
  const rows = live.sectors.flatMap((s) => s.platforms.flatMap((p) => p.services.map((v) => ({ slug: (v as { slug: string }).slug, json: JSON.stringify([s.id, p.slug, v]) }))));
  return { counts: catalogCounts(live.sectors), rows };
};
const PROBES: Array<[string, string]> = [
  ["companies", "companies.search"], ["companies", "companies.similar"], ["companies", "companies.search.count"],
  ["companies", "companies.export.start"], ["companies", "companies.enrich.bulk.start"], ["people", "people.search"], ["people", "people.export.start"],
];

describe("DT-20261203-treg-ce-v2: withdraw 17 dead CompanyEnrich ids (data only)", () => {
  it("W0 the lists are exact: 17 withdrawn, 18 kept, every one in the catalog, no overlap, and the loaded catalog withdraws exactly the 17", () => {
    const c = now();
    expect(WITHDRAWN).toHaveLength(17);
    expect(KEPT).toHaveLength(18);
    for (const id of [...WITHDRAWN, ...KEPT]) expect(c.byId.get(id), id).toBeDefined();
    expect(WITHDRAWN.filter((id) => KEPT.includes(id))).toEqual([]);
    expect([...(c.withdrawnIds ?? [])].filter((id) => id.startsWith("companyenrich.")).sort()).toEqual([...WITHDRAWN].sort()); // DT-20261214-douyin-collects-withdraw added one id of another provider (its own test pins it)
    const family = c.endpoints.filter((e) => e.id.startsWith("companyenrich.")).map((e) => e.id).sort();
    expect(family).toEqual([...WITHDRAWN, ...KEPT].sort());
  });

  it("W1 no withdrawn id is sellable, usable (funded or not), or a planner candidate for its own capability or the request probes", () => {
    const c = now();
    for (const id of WITHDRAWN) {
      const e = c.byId.get(id)!;
      expect(isSellable(id, c), id).toBe(false);
      expect(usableEndpoint(e, c, null, false), id).toBe(false);
      expect(usableEndpoint(e, c, null, true), id).toBe(false);
      for (const opts of [{}, { alsoSearch: true, hasSource: true }, { includeFunded: true }]) {
        expect(candidatesFor(c, null, e.platform, e.capability!, 8, opts).map((x) => x.id), `${id} ${JSON.stringify(opts)}`).not.toContain(id);
      }
    }
    for (const [platform, capability] of PROBES) {
      for (const opts of [{}, { alsoSearch: true, hasSource: true }]) {
        const ids = candidatesFor(c, null, platform, capability, 8, opts).map((x) => x.id);
        expect(ids.filter((id) => WITHDRAWN.includes(id)), `${platform}/${capability}`).toEqual([]);
      }
    }
  });

  it("W1 COUNTER on main's selection the same ids WERE usable and 14 of them were top-8 candidates (the test sees the withdrawal, not an empty catalog)", () => {
    const m = mainLike();
    for (const id of WITHDRAWN) expect(usableEndpoint(m.byId.get(id)!, m, null, false), id).toBe(true);
    const cand = WITHDRAWN.filter((id) => { const e = m.byId.get(id)!; return candidatesFor(m, null, e.platform, e.capability!, 8).some((x) => x.id === id); });
    expect(cand).toHaveLength(14);
  });

  it("W2 the 18 kept ids stay sellable and usable, keep every candidate place they had on main, and keep their price", () => {
    const c = now();
    const m = mainLike();
    const baseline = loadTregPriceBaseline();
    for (const id of KEPT) {
      const e = c.byId.get(id)!;
      expect(isSellable(id, c), id).toBe(true);
      expect(usableEndpoint(e, c, null, false), id).toBe(true);
      expect(e.cost, id).toEqual(m.byId.get(id)!.cost);
      expect(e.cost?.usd, id).toBe(baseline.byId.get(id)!.cost?.usd);
      const wasCandidate = candidatesFor(m, null, e.platform, e.capability!, 8).some((x) => x.id === id);
      if (wasCandidate) expect(candidatesFor(c, null, e.platform, e.capability!, 8).map((x) => x.id), id).toContain(id);
    }
  });

  it("W3 COUNTER a company / similar-companies / people request still has a route with live, sellable tools (not unserved)", () => {
    const c = now();
    const m = mainLike();
    const REQUESTS: Array<[string, string]> = [["companies", "companies.search"], ["companies", "companies.similar"], ["companies", "companies.search.count"], ["people", "people.search"]];
    for (const [platform, capability] of REQUESTS) {
      const facts = routeFactsOf(c, null, platform, capability);
      expect(facts, `${platform}/${capability}`).not.toBeNull();
      expect(facts!.tools, `${platform}/${capability}`).toBeGreaterThan(0);
      expect(facts!.tools, `${platform}/${capability}: only the withdrawn ids leave`).toBe(routeFactsOf(m, null, platform, capability)!.tools - WITHDRAWN.filter((id) => { const e = m.byId.get(id)!; return e.platform === platform && e.capability === capability; }).length);
      const ids = candidatesFor(c, null, platform, capability, 8).map((x) => x.id);
      expect(ids.length, `${platform}/${capability}`).toBeGreaterThan(0);
      for (const id of ids) if (c.byId.has(id)) expect(usableEndpoint(c.byId.get(id)!, c, null, true), id).toBe(true);
    }
    // the bulk / export routes had ONLY these tools, all dead at TREG (start rejected, poller retired): they leave with them (the 4 /services rows of W4)
    const lost = [...new Set(WITHDRAWN.map((id) => `${m.byId.get(id)!.platform}|${m.byId.get(id)!.capability}`))].filter((k) => { const [p, cap] = k.split("|"); return routeFactsOf(c, null, p, cap) === null; }).sort();
    expect(lost).toEqual([
      "companies|companies.enrich.bulk.start", "companies|companies.enrich.bulk.status", "companies|companies.export.start", "companies|companies.export.status",
      "people|people.email.bulk.start", "people|people.email.bulk.status", "people|people.export.start", "people|people.export.status",
    ]);
    for (const k of lost) { const [p, cap] = k.split("|"); expect(routeFactsOf(m, null, p, cap), `${k} existed on main`).not.toBeNull(); }
  });

  it("W4 /services: 1018 → 1014 (core 40 → 38; both include the 12 personal-contact rows of D-0430); exactly the 4 rows that lost their only tool go; every other row is byte-identical, price included", () => {
    const before = rowsOf(mainLike());
    const after = rowsOf(now());
    // DT-20261219-treg-undercharge-sweep (rev 10): both sides gain the 2 getleadsio rows priced at rev 10 (1018 -> 1020, 1014 -> 1016) (core +1: the new people row «جهات الاتصال في مؤسسة بالنطاق أو الدور» is a core row); the 4 removed rows and the byte-identical check below are unchanged
    // O-RETIRED-HOLD-2 (D-0828): the 28 held ids leave the live catalog: the restored side 1020 -> 1017 and the current side 1016 -> 1013
    expect(before.counts).toEqual({ sectors: 10, platforms: 101, services: 1015, coreServices: 41 }); // DT-20261229-RETIRED-41: 2 rows of retired tools leave both sides (1017 -> 1015, 1013 -> 1011)
    expect(after.counts).toEqual({ sectors: 10, platforms: 101, services: 1011, coreServices: 39 });
    expect(before.rows.filter((r) => !after.rows.some((a) => a.slug === r.slug)).map((r) => r.slug).sort()).toEqual([...REMOVED_ROW_SLUGS].sort());
    // PRICE-REV14 (PART 2, D-0788, HoCR P2-3): leadsforge.companies.lookalike.preview is priced now (it was a free route), so exactly ONE row is excluded by its exact slug and asserted on BOTH sides:
    // main-like (the 17 restored, companyenrich.companies.similar first) shows estimate n 422 / r 350.4; now (those ids gone, the max-n route is the routed treg.companies.similar) shows estimate n 422 / r 35. The counts line above and every other row stay byte-identical.
    expect(pageOf(before)).toEqual({ kind: "estimate", n: 422, r: 350.4 });
    expect(pageOf(after)).toEqual({ kind: "estimate", n: 422, r: 35 });
    expect(after.rows.filter((r) => r.slug === LOOKALIKE_SLUG)).toHaveLength(1);
    expect(otherRows(after)).toEqual(before.rows.filter((r) => r.slug !== LOOKALIKE_SLUG && !REMOVED_ROW_SLUGS.includes(r.slug)).map((r) => r.json));
  });

  it("W4b PRICE-REV14 (D-0785): on the production-like world the live row moves from «bound n 6 / r 5.5» (preview free) to «estimate n 422 / r 35» (preview priced), a customer-visible rise that is intended; the counts and every other row are byte-identical", () => {
    const was = rowsOf(beforeRev14());
    const is = rowsOf(now());
    expect(pageOf(was)).toEqual({ kind: "bound", n: 6, r: 5.5 });
    expect(pageOf(is)).toEqual({ kind: "estimate", n: 422, r: 35 });
    expect(is.counts).toEqual(was.counts);
    expect(is.rows.map((r) => r.slug)).toEqual(was.rows.map((r) => r.slug));
    expect(otherRows(is)).toEqual(otherRows(was));
  });

  it("W5 COUNTER withdrawing only the 9 retired ids would silently re-price the bulk/export rows (5.5 → 53.9 / 107.8 since D-0404; 200 under the old minimum): the 17 go together", () => {
    const before = rowsOf(mainLike());
    const partial = rowsOf(withWithdrawn(RETIRED));
    // DT-20261204-free-route-price C1: a catalog row shows its page price (`pagePrice`), not `startingUnitPoints`: a free row is `bound` at 5.5 an item (ceiling 6 for the smallest request); a row whose free routes are gone is an `estimate` of the paid route
    const priceOf = (rows: Array<{ slug: string; json: string }>, slug: string) => (JSON.parse(rows.find((r) => r.slug === slug)!.json)[2] as { pagePrice: { kind: string; n: number; r: number } }).pagePrice;
    // D-0404: no minimum any more, so the cost-0 rows show the sealed provider-free unit (was the 200 minimum)
    // The old counter (a partial withdrawal moved 5.5 to 53.9 / 107.8) came from the row's CHEAPEST endpoint setting the unit: the dead cost-0 ids made the row look provider-free. The page price replays the row's real routes instead, so these three rows
    // show the SAME estimate with the 9 retired ids withdrawn, with none withdrawn, and with all 17 (they are not listed then): the cheapest dead id no longer drives the page.
    const slugs = ["5d6b96b", "b438494", "e6be306"];
    const expected = [{ kind: "estimate", n: 142, r: 70.1 }, { kind: "estimate", n: 142, r: 70.1 }, { kind: "estimate", n: 212, r: 140.1 }];
    expect(slugs.map((x) => priceOf(before.rows, x))).toEqual(expected);
    expect(slugs.map((x) => priceOf(partial.rows, x))).toEqual(expected);
    // the shipped set never shows a lowered price: those rows are not listed at all
    const after = rowsOf(now());
    for (const slug of REMOVED_ROW_SLUGS) expect(after.rows.some((r) => r.slug === slug), slug).toBe(false);
  });

  it("W6 check-price-sync accepts the committed catalog directory", () => {
    const run = spawnSync(process.execPath, ["--import", "tsx", "scripts/capabilities/check-price-sync.ts", "data/treg"], { encoding: "utf8" });
    expect(run.status, run.stderr).toBe(0);
  });
});

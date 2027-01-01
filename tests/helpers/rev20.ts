/**
 * DT-20270101-PRICE-REV20 (catalog revision 20): the provider halved the published price of its 26 PredictLeads tools. Pins measured before that revision are checked on the data with
 * revision 20 UNDONE (the old entry of the 11 put back, the 15 new entries dropped), never on a filtered copy: an undone value equal to the old pin proves that nothing else moved.
 * Literal lists on purpose: nothing here is read from the file under test.
 */
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadTregCatalog, type TregCatalog } from "../../src/lib/treg/catalog";

/** The 11 ids that already had a price_sync entry. */
export const R20_CHANGED: readonly string[] = [
  "predictleads.companies.discover",
  "predictleads.companies.similar",
  "predictleads.financing.discover",
  "predictleads.jobs.discover",
  "predictleads.news.discover",
  "predictleads.portfolio_companies",
  "predictleads.products.discover",
  "predictleads.startup_platform_posts",
  "predictleads.technologies.detail",
  "predictleads.technologies.list",
  "predictleads.technologies.users",
];

/** The 15 ids that get their first price_sync entry. */
export const R20_NEW: readonly string[] = [
  "predictleads.companies.connections",
  "predictleads.companies.enrich",
  "predictleads.companies.financing_events",
  "predictleads.companies.github_repositories",
  "predictleads.companies.job_openings",
  "predictleads.companies.news_events",
  "predictleads.companies.products",
  "predictleads.companies.sec_filings",
  "predictleads.companies.technology_detections",
  "predictleads.companies.website_evolution",
  "predictleads.jobs.detail",
  "predictleads.news.detail",
  "predictleads.products.detail",
  "predictleads.sec_filings.detail",
  "predictleads.technologies.detection_detail",
];

export const R20_IDS: readonly string[] = [...R20_CHANGED, ...R20_NEW].sort();

/** The entries of the 11 ids as they were on main before revision 20. */
export const R20_OLD: Readonly<Record<string, Record<string, unknown>>> = {
  "predictleads.companies.discover": {"id":"predictleads.companies.discover","was":{"unit":"record","usd":0.04},"now":{"unit":"record","usd":0.04,"bill":{"rows":{"path":"limit","default":10,"max":100,"send":true}}},"since":"2026-12-18","sinceRev":7},
  "predictleads.companies.similar": {"id":"predictleads.companies.similar","was":{"unit":"record","usd":0.04},"now":{"unit":"record","usd":0.04,"bill":{"rows":{"path":"limit","default":10,"max":50,"send":true}}},"since":"2026-12-18","sinceRev":7},
  "predictleads.financing.discover": {"id":"predictleads.financing.discover","was":{"unit":"record","usd":0.04},"now":{"unit":"record","usd":0.04,"bill":{"rows":{"path":"limit","default":10,"max":100,"send":true}}},"since":"2026-12-18","sinceRev":7},
  "predictleads.jobs.discover": {"id":"predictleads.jobs.discover","was":{"unit":"record","usd":0.04},"now":{"unit":"record","usd":0.04,"bill":{"rows":{"path":"limit","default":10,"max":100,"send":true}}},"since":"2026-12-18","sinceRev":7},
  "predictleads.news.discover": {"id":"predictleads.news.discover","was":{"unit":"record","usd":0.04},"now":{"unit":"record","usd":0.04,"bill":{"rows":{"path":"limit","default":10,"max":100,"send":true}}},"since":"2026-12-18","sinceRev":7},
  "predictleads.portfolio_companies": {"id":"predictleads.portfolio_companies","was":{"unit":"record","usd":0.04},"now":{"unit":"record","usd":0.04,"bill":{"rows":{"path":"limit","default":10,"max":100,"send":true}}},"since":"2026-12-18","sinceRev":7},
  "predictleads.products.discover": {"id":"predictleads.products.discover","was":{"unit":"record","usd":0.04},"now":{"unit":"record","usd":0.04,"bill":{"rows":{"path":"limit","default":10,"max":100,"send":true}}},"since":"2026-12-18","sinceRev":7},
  "predictleads.startup_platform_posts": {"id":"predictleads.startup_platform_posts","was":{"unit":"record","usd":0.04},"now":{"unit":"record","usd":0.04,"bill":{"rows":{"path":"limit","default":10,"max":100,"send":true}}},"since":"2026-12-18","sinceRev":7},
  "predictleads.technologies.detail": {"id":"predictleads.technologies.detail","was":{"unit":"call","usd":0.04},"now":{"unit":"call","usd":0.12},"since":"2026-12-18","sinceRev":7},
  "predictleads.technologies.list": {"id":"predictleads.technologies.list","was":{"unit":"record","usd":0.12},"now":{"unit":"record","usd":0.12,"bill":{"rows":{"path":"limit","default":10,"max":100,"send":true}}},"since":"2026-12-18","sinceRev":7},
  "predictleads.technologies.users": {"id":"predictleads.technologies.users","was":{"unit":"record","usd":0.04},"now":{"unit":"record","usd":0.04,"bill":{"rows":{"path":"limit","default":10,"max":100,"send":true}}},"since":"2026-12-18","sinceRev":7},
};

const CHANGED = new Set(R20_CHANGED);
const NEW = new Set(R20_NEW);

/** price_sync entries as they were before revision 20, in the same order. */
export function undoRev20<E extends { id: string }>(entries: readonly E[]): E[] {
  return entries.filter((e) => !NEW.has(e.id)).map((e) => (CHANGED.has(e.id) ? (structuredClone(R20_OLD[e.id]) as unknown as E) : e));
}

/** A FRESH (uncached) load of the committed catalog with revision 20 undone. */
export function catalogWithoutRev20(): TregCatalog {
  const file = JSON.parse(readFileSync(path.join(process.cwd(), "data/treg/price_sync.json"), "utf8")) as { entries: { id: string }[] };
  const undone = path.join(mkdtempSync(path.join(os.tmpdir(), "rev20-undo-")), "price_sync.json");
  writeFileSync(undone, `${JSON.stringify({ revision: 19, entries: undoRev20(file.entries) }, null, 2)}\n`);
  return loadTregCatalog({ syncFile: undone });
}

/** The same, written into a catalog that is already loaded: for a freshly reset module that will read it (the /services page). */
export function undoRev20InPlace(catalog: TregCatalog): void {
  const before = catalogWithoutRev20();
  for (const id of R20_IDS) catalog.byId.get(id)!.cost = before.byId.get(id)!.cost;
}

/** The 4 rows of data/capabilities/registry.json that revision 20 regenerates: [row key, [new text, old text] pairs]. */
const REGISTRY_ROWS: ReadonlyArray<readonly [string, ReadonlyArray<readonly [string, string]>]> = [
  ["predictleads.companies.discover#companies.discover", [['"usd":0.02,', '"usd":0.04,'], ['"usd_per_row":0.02,', '"usd_per_row":0.04,']]],
  ["predictleads.companies.enrich#company.enrich", [['"usd":0.02,', '"usd":0.04,'], ['"usd_per_row":0.004,', '"usd_per_row":0.008,']]],
  ["predictleads.companies.news_events#web.search", [['"usd":0.02,', '"usd":0.04,'], ['"usd_per_row":0.001,', '"usd_per_row":0.002,']]],
  ["treg.companies.news#web.search", [['"usd_per_row":0.001,', '"usd_per_row":0.002,']]],
];

/** One registry line as it was before revision 20; every other line comes back unchanged. */
export function putBackRev20(line: string): string {
  const row = REGISTRY_ROWS.find(([key]) => line.includes(`"key":"${key}"`));
  return row ? row[1].reduce((text, [now, before]) => text.replace(now, before), line) : line;
}

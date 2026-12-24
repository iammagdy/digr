/**
 * DT-20261219-treg-undercharge-sweep: TREG's hold for one request, as TREG's money docs size it ("Sizing the hold"), from a frozen public cost block (tests/fixtures/treg-undercharge-rev10.json).
 * Test-only model, no network:
 * - a priced table row that matches the request (a `when` field the request does not send matches; `times` = per counted value), the dearest one;
 * - else `cost.reserve.rows` (the caller's field, else its default; a null or over-max count is TREG's 400);
 * - else an input-entity unit (`cost.reserve.entities`, or a unit that names an input such as a keyword or a target) counts the entities, one by default;
 * - else a `per_result` cost holds a page of the caller's page-size field, else 20 rows;
 * - else the call price. Credits and units convert at the block's own USD rate; a call fee is added.
 */
export type TregCost = {
  type?: string; unit?: string; currency?: string; value?: number; per?: number; usd?: number; usd_min?: number; usd_default?: number; call_fee?: number;
  table?: Array<{ value: number; times?: string; when?: Record<string, unknown> }>;
  reserve?: { rows?: { param: string; default?: { value?: number }; max?: number; platform_max?: number }; entities?: { param?: string } };
};

const PAGE_FIELDS = ["limit", "count", "page_size", "per_page", "size", "num", "max_results", "maxItems", "max_items", "n", "Count", "pageSize", "perPage", "numResults"];
/** Units that count an input entity, not a returned row (TREG `_ENTITY_UNITS`, as far as the public rows show it). */
const ENTITY_UNITS = new Set(["keyword", "index_item_unit", "quota_row", "target", "domain", "url", "symbol"]);
const micro = (x: number) => Math.ceil(Number((x * 1e6).toFixed(3))) / 1e6;
const strip = (p: string) => p.replace(/^(body|queryParams|query|pathParams)\./, "");
const getAt = (o: unknown, p: string): unknown => p.split(".").reduce<unknown>((n, k) => (n && typeof n === "object" ? (n as Record<string, unknown>)[k] : undefined), o);
const lookup = (sent: Record<string, unknown>, param: string): unknown => { const v = getAt(sent, strip(param)); return v !== undefined ? v : sent[strip(param).split(".").at(-1)!]; };
const countOf = (v: unknown): number | null => Array.isArray(v) ? v.length : typeof v === "string" ? v.split(",").map((x) => x.trim()).filter(Boolean).length : typeof v === "number" ? v : null;
// OPS-TREG-price-rev16 (D-0810): `paging` (influencersclub's `body.paging.limit`, TREG bills the creators sent in it) is a page-size source like `pagination`; it only lowers a hold when a request sends `paging.limit`, which no other revision-10 id does (checked: the only other `paging` inputs, diffbot extract-article/-discussion, are not objects with a limit)
const pageField = (sent: Record<string, unknown>): number | null => {
  for (const src of [sent, sent.pagination, sent.paging]) if (src && typeof src === "object") for (const k of PAGE_FIELDS) { const v = Number((src as Record<string, unknown>)[k]); if (Number.isFinite(v) && v > 0) return v; }
  return null;
};

/** The hold in USD, or TREG's 400 reason. `defaultRows` sizes a `times` row whose field the request does not send. */
export function tregHoldUsd(c: TregCost, sent: Record<string, unknown>, defaultRows: number | null): number | string {
  const usd = c.usd ?? 0;
  const ratio = (c.value ?? 0) > 0 && usd > 0 ? usd / c.value! : (c.usd_min ?? usd);
  const toUsd = (v: number) => (c.currency === "USD" ? v : v * ratio);
  const fee = c.call_fee ? toUsd(c.call_fee) : 0;
  const entities = c.reserve?.entities ? (countOf(lookup(sent, c.reserve.entities.param ?? "")) || 1) : ENTITY_UNITS.has(c.unit ?? "") ? 1 : null;
  if (Array.isArray(c.table) && c.table.length) {
    const fits = c.table.filter((r) => Object.entries(r.when ?? {}).every(([k, want]) => { const got = lookup(sent, k); return got === undefined || got === want; }));
    const vals = fits.map((r) => (r.times ? toUsd(r.value) * (countOf(lookup(sent, r.times)) ?? defaultRows ?? 1) : toUsd(r.value)));
    if (vals.length) return micro(Math.max(...vals) * (entities ?? 1) + fee);
  }
  let units = 1;
  const rr = c.reserve?.rows;
  if (rr) {
    const v = lookup(sent, rr.param);
    if (v === null) return "400 null count";
    const asked = v === undefined ? rr.default?.value : Number(v);
    const lim = rr.platform_max ?? rr.max;
    if (asked === undefined || !Number.isFinite(asked)) return "400 count required";
    if (lim && asked > lim) return "400 count above max";
    units = asked;
  } else if (entities !== null) units = entities;
  else if (c.type === "per_result") units = pageField(sent) ?? 20;
  return micro((c.usd_default ?? usd) * units + fee);
}

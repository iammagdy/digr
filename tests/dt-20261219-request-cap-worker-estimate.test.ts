import { describe, expect, it } from "vitest";
import { estimateCallUsd } from "../agent/src/gateway";
import { billRequestCapUsd, PER_CALL_UNITS, PER_RECORD_UNITS, sealBillRows } from "../src/lib/treg/billRows";
import { loadTregCatalog } from "../src/lib/treg/catalog";
import { LIMIT_PARAM_NAMES } from "../src/lib/treg/limitParamNames";
import { cappedCallFrom, cappedCallOf } from "../src/lib/treg/requestCap";
import priceSync from "../data/treg/price_sync.json";

/**
 * DT-20261219-diffbot-facet-cap C8 (HoCR P2-C, a CI test): the worker reads only price_sync.json (src/lib/treg/requestCap.ts); its estimate and cap of a request must be the gateway's,
 * for every entry whose bill declares `request_cap_x` (read from the data, no id named).
 * DT-20261219-treg-undercharge-sweep C1: revision 10 caps entries of every unit, with or without bill rows, so the worker branches like the gateway (per call, per record with the rows sent or the
 * page-size input or the default page, any other unit flat). The rows tried are absent and 1, 3, 10, 13, 50, 100 and the declared max, clamped to the declared max.
 * With no bill rows the rows go in the endpoint's OWN page-size input, clamped to its maximum: that is the only one the stage path sends (`stepParams` writes `limitName`, clamped to `limitMax`).
 */
const catalog = loadTregCatalog();
type Input = { name: string; maximum?: number };
type Entry = { id: string; now?: { unit?: string; usd?: number; bill?: { request_cap_x?: number; rows?: { path: string; max: number } } } };
const CAPPED = (priceSync.entries as Entry[]).filter((e) => e.now?.bill?.request_cap_x !== undefined);
const withRows = (path: string, rows: number): Record<string, unknown> => {
  const segments = path.split(".");
  const out: Record<string, unknown> = {};
  let node = out;
  segments.forEach((s, i) => { if (i === segments.length - 1) node[s] = rows; else { node[s] = {}; node = node[s] as Record<string, unknown>; } });
  return out;
};
/** The requests tried for one entry: rows absent, then each row count at the bill path, or at the endpoint's own page-size input when the bill declares no rows (none: absent only). */
const requestsOf = (e: Entry): Array<Record<string, unknown>> => {
  const rows = e.now!.bill!.rows;
  const input = (catalog.byId.get(e.id)!.inputs as Input[]).find((i) => LIMIT_PARAM_NAMES.includes(i.name));
  const max = rows ? rows.max : input?.maximum;
  const counts = [...new Set([1, 3, 10, 13, 50, 100, ...(max ? [max] : [])].map((n) => (max ? Math.min(n, max) : n)))];
  const paths = rows ? [rows.path] : input ? [input.name] : [];
  return [{}, ...paths.flatMap((p) => counts.map((n) => withRows(p, n)))];
};

describe("C8 the worker's estimate and cap are the gateway's", () => {
  it("revision 19: 765 entries declare a cap, every one with a positive price, of per-call, per-record and other units, with and without rows", () => {
    expect(CAPPED).toHaveLength(765); // DT-20261230-TREG-DRIFT CHANGED (revision 19): +21 row-size entries. Earlier: OPS-TREG-price-rev14 CHANGED (PART 2, D-0788): 740 -> 744, +4 = the Akta cap-only entry and the 3 leadsforge entries gain a first cap (the DFS serp organic entry already had one; its price moved in place, 0.002 -> 0.004). Earlier: OPS-TREG-price-rev13 CHANGED (D-0781): 735 -> 740, +5 = the five Findymail entries that gain a first cap (business-profile, company, name, technologies, phone.find; domain and reverse-email already had one)
    for (const e of CAPPED) expect(e.now!.usd!, e.id).toBeGreaterThan(0);
    const units = (pick: (u: string) => boolean) => CAPPED.filter((e) => pick(String(e.now!.unit).toLowerCase()));
    expect(units((u) => PER_CALL_UNITS.has(u)).length).toBeGreaterThan(0);
    expect(units((u) => PER_RECORD_UNITS.has(u)).filter((e) => e.now!.bill!.rows === undefined).length).toBeGreaterThan(0);
    expect(units((u) => PER_RECORD_UNITS.has(u)).filter((e) => e.now!.bill!.rows !== undefined).length).toBeGreaterThan(0);
    expect(units((u) => !PER_CALL_UNITS.has(u) && !PER_RECORD_UNITS.has(u)).length).toBeGreaterThan(0);
  });
  it("every capped entry, every request tried: the worker's params, estimate and cap equal the gateway's", () => {
    let checked = 0;
    const mismatches: string[] = [];
    for (const e of CAPPED) {
      const endpoint = catalog.byId.get(e.id)!;
      for (const params of requestsOf(e)) {
        const worker = cappedCallOf(e.id, params);
        const sealed = sealBillRows(endpoint, params);
        const gatewayEstimate = estimateCallUsd(endpoint, sealed, catalog);
        const want = { params: sealed, estimateUsd: gatewayEstimate, capUsd: billRequestCapUsd(endpoint, gatewayEstimate) };
        if (JSON.stringify(worker) !== JSON.stringify(want)) mismatches.push(`${e.id} ${JSON.stringify(params)}: ${JSON.stringify(worker)} != ${JSON.stringify(want)}`);
        checked++;
      }
    }
    expect(mismatches).toEqual([]);
    expect(checked).toBe(2145); // DT-20261230-TREG-DRIFT CHANGED (revision 19): the new ids declare bill rows. Earlier: OPS-TREG-price-rev15 CHANGED (D-0796): 1862 -> 1884, +22 = the 22 DFS ids now declare bill rows, so their request list is built from `rows` (counts 1, 3, 10, 13, 50, 100 and the max at `limit`) instead of from the endpoint's page-size input: net one more request each; the mismatch list stays empty: worker cap == gateway cap. Earlier: OPS-TREG-price-rev14 CHANGED (PART 2, D-0788): 1852 -> 1862, +10 = the requests tried for the 4 new capped entries (rows absent, then each page-size count; the mismatch list stays empty: worker cap == gateway cap). Earlier: OPS-TREG-price-rev13 CHANGED (D-0781): 1847 -> 1852, one request with the rows absent for each of the 5 new capped entries (the mismatch list stays empty: worker cap == gateway cap). Earlier pin: 1847 // 735 requests with the rows absent + the distinct row counts of the entries with bill rows or a page-size input
  });
  it("an id with no cap gets no worker cap (its stage call is unchanged)", () => {
    const capIds = new Set(CAPPED.map((e) => e.id));
    const other = catalog.endpoints.find((e) => !capIds.has(e.id) && (e.cost?.usd ?? 0) > 0)!;
    expect(cappedCallOf(other.id, { limit: 10 })).toBeNull();
  });
  it("whole blocks are billed: a block-10 entry at 13 rows is estimated at 20 rows", () => {
    const now = { unit: "record", usd: 0.01, bill: { rows: { path: "size", default: 10, max: 100, send: true as const }, block: 10, request_cap_x: 1.2 } };
    const out = cappedCallFrom(now, { size: 13 })!;
    expect(out.estimateUsd).toBeCloseTo(0.2, 12);
    expect(out.capUsd).toBe(0.24);
  });
  it("the three branches: per call is the price + fee at any rows; per record without bill rows reads the page-size input, else 10 rows; another unit is flat", () => {
    const cap = { request_cap_x: 1.2 };
    expect(cappedCallFrom({ unit: "call", usd: 0.002, bill: { ...cap, call_fee_usd: 0.001 } }, { limit: 50 })!.estimateUsd).toBeCloseTo(0.003, 12);
    expect(cappedCallFrom({ unit: "record", usd: 0.001, bill: cap }, { per_page: 37 })!.estimateUsd).toBeCloseTo(0.037, 12);
    expect(cappedCallFrom({ unit: "record", usd: 0.001, bill: cap }, {})!.estimateUsd).toBeCloseTo(0.01, 12);
    expect(cappedCallFrom({ unit: "credit", usd: 0.004, bill: cap }, { limit: 50 })!.estimateUsd).toBe(0.004);
    expect(cappedCallFrom({ unit: "call", usd: 0, bill: cap }, {})).toBeNull();
  });
});

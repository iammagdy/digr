import { describe, expect, it } from "vitest";
import { estimateCallUsd } from "../agent/src/gateway";
import { billRequestCapUsd, sealBillRows } from "../src/lib/treg/billRows";
import { loadTregCatalog } from "../src/lib/treg/catalog";
import { cappedCallFrom, cappedCallOf } from "../src/lib/treg/requestCap";
import priceSync from "../data/treg/price_sync.json";

/**
 * DT-20261219-diffbot-facet-cap C8 (HoCR P2-C, a CI test): the worker reads only price_sync.json (src/lib/treg/requestCap.ts); its estimate and cap of a request must be the gateway's,
 * for every entry whose bill declares `request_cap_x` (read from the data, no id named), at every row count and with the rows absent.
 */
const catalog = loadTregCatalog();
const CAPPED = (priceSync.entries as Array<{ id: string; now?: { unit?: string; bill?: { request_cap_x?: number; rows?: { path: string; max: number } } } }>).filter((e) => e.now?.bill?.request_cap_x !== undefined);
const withRows = (path: string, rows: number): Record<string, unknown> => {
  const segments = path.split(".");
  const out: Record<string, unknown> = {};
  let node = out;
  segments.forEach((s, i) => { if (i === segments.length - 1) node[s] = rows; else { node[s] = {}; node = node[s] as Record<string, unknown>; } });
  return out;
};

describe("C8 the worker's estimate and cap are the gateway's", () => {
  it("at least one entry declares a cap, and every one is per record with sealed rows (otherwise the worker would skip it)", () => {
    expect(CAPPED.length).toBeGreaterThan(0);
    for (const e of CAPPED) { expect(e.now!.unit, e.id).toBe("record"); expect(e.now!.bill!.rows, e.id).toBeDefined(); }
  });
  it.each(CAPPED.map((e) => e.id))("%s: rows 1..max and absent", (id) => {
    const endpoint = catalog.byId.get(id)!;
    const rows = CAPPED.find((e) => e.id === id)!.now!.bill!.rows!;
    let checked = 0;
    for (const params of [{}, ...Array.from({ length: rows.max }, (_, i) => withRows(rows.path, i + 1))]) {
      const worker = cappedCallOf(id, params)!;
      const gatewayEstimate = estimateCallUsd(endpoint, sealBillRows(endpoint, params), catalog);
      expect(worker.estimateUsd, JSON.stringify(params)).toBe(gatewayEstimate);
      expect(worker.capUsd, JSON.stringify(params)).toBe(billRequestCapUsd(endpoint, gatewayEstimate));
      expect(worker.params, JSON.stringify(params)).toEqual(sealBillRows(endpoint, params));
      checked++;
    }
    expect(checked).toBe(rows.max + 1);
  });
  it("whole blocks are billed: a block-10 entry at 13 rows is estimated at 20 rows", () => {
    const now = { unit: "record", usd: 0.01, bill: { rows: { path: "size", default: 10, max: 100, send: true as const }, block: 10, request_cap_x: 1.2 } };
    const out = cappedCallFrom(now, { size: 13 })!;
    expect(out.estimateUsd).toBeCloseTo(0.2, 12);
    expect(out.capUsd).toBe(0.24);
  });
});

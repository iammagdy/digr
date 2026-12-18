import { describe, expect, it } from "vitest";
import { driftJson } from "../scripts/capabilities/sync-prices";
import { parseCatalog, type CatalogEndpoint } from "../src/lib/treg/catalog";
import { buildPriceSync } from "../src/lib/treg/priceSync";
import type { PriceSyncFile } from "../src/lib/treg/priceSyncFile";
import type { CatalogBill } from "../src/lib/treg/billRows";

// DT-20261218-treg-drift-nightly (D-0649 Phase 2): the hold reasons of the cost-basis drift. Report only: the price file never moves because of them.

const id = "test.direct";
const date = "2026-12-18";
const FREE = "not billed on failure (billed on success only)";
const NEW_REASONS = ["block_changed", "fee_changed", "reserve_default_above_sent", "reserve_max_below_ours", "reserve_param_changed", "hold_above_estimate"];

/** A per-record endpoint whose rows field is `limit` (25 by default, 100 at most), every compared field stated. */
const stored = (): CatalogEndpoint => ({
  id, kind: "direct", scope: "public", siblings: [],
  inputs: [{ name: "limit", in: "body", type: "integer", required: false, minimum: 1, maximum: 100, default: 25, enum: null, example: null, note: null }],
  cost: { usd: 0.004, unit: "record", per: 1, type: "per_result", failed_or_empty_billed: FREE, settle: null, reported_charge: null },
} as unknown as CatalogEndpoint);

/** TREG's answer that matches the stored basis and the declared bill: 0.1 credit (1 credit = 1 USD) per block of 25 rows, 25 rows reserved by default. */
const live = (cost: Record<string, unknown> = {}, rows: Record<string, unknown> = {}): Record<string, unknown> => ({
  id, input: { body: { limit: { type: "integer", min: 1, max: 100, default: 25 } } },
  cost: {
    usd: 0.004, value: 0.1, currency: "credit", per: 25, unit: "record", type: "per_result", failed_or_empty_billed: FREE,
    reserve: { rows: { param: "body.limit", default: { value: 25, source: "docs" }, max: 100, ...rows } }, ...cost,
  },
});

/** The previous price file: one entry carrying the declared bill (send-less rows in blocks of 25 unless given). */
const fileWith = (bill: CatalogBill | null): PriceSyncFile => bill
  ? { revision: 7, entries: [{ id, was: { unit: "record", usd: 0.004 }, now: { unit: "record", usd: 0.004, bill }, since: date, sinceRev: 7 }] }
  : { revision: 7, entries: [] };
const SEND_LESS: CatalogBill = { rows: { path: "limit", default: 25, max: 100 }, block: 25 };
const SENT: CatalogBill = { rows: { path: "limit", default: 25, max: 100, send: true }, block: 25 };

const run = (answer: Record<string, unknown>, bill: CatalogBill | null = SEND_LESS) => {
  const previous = fileWith(bill);
  const result = buildPriceSync(parseCatalog({ endpoints: [structuredClone(stored())] }, []), previous, new Map([[id, { kind: "live" as const, endpoint: answer }]]), new Set(), date);
  return { previous, ...result, row: result.drift[0] };
};

/** One fixture per new reason; each must fire its own reason and nothing else. */
const FIXTURES: Array<[string, () => ReturnType<typeof run>]> = [
  ["block_changed", () => run(live({ per: 50, value: 0.2 }))],
  ["fee_changed", () => run(live({ call_fee: 0.01 }))],
  ["reserve_default_above_sent", () => run(live({}, { default: { value: 50, source: "docs" } }))],
  ["reserve_max_below_ours", () => run(live({}, { max: 50 }))],
  ["reserve_param_changed", () => run(live({}, { param: "body.page_size" }))],
  ["hold_above_estimate", () => run(live({ worst_case: 0.5 }))],
];

describe("hold drift: one fixture per reason", () => {
  it("the matching answer is proven unchanged and adds no unobserved field", () => {
    expect(run(live()).row).toMatchObject({ verdict: "proven_unchanged", reasons: [], unobserved: [] });
  });

  it.each(FIXTURES)("%s fires on its fixture, alone", (reason, fixture) => {
    expect(fixture().row).toMatchObject({ verdict: "drift", reasons: [reason] });
  });

  it("each new reason fires on exactly one fixture", () => {
    const fired = FIXTURES.flatMap(([, fixture]) => fixture().row.reasons);
    expect(fired.sort()).toEqual([...NEW_REASONS].sort());
  });

  it("U2: TREG's default rising on a send-less entry is drift; the same rise on an entry that sends its rows is not", () => {
    const rise = live({}, { default: { value: 26, source: "docs" } });
    expect(run(rise, SEND_LESS).row.reasons).toEqual(["reserve_default_above_sent"]);
    expect(run(rise, SENT).row).toMatchObject({ verdict: "proven_unchanged", reasons: [] });
    // a lower default reserves less than we price: not drift
    expect(run(live({}, { default: { value: 10, source: "docs" } })).row.reasons).toEqual([]);
  });

  it("a platform maximum below ours is reserve_max_below_ours; a larger TREG maximum is not drift", () => {
    expect(run(live({}, { max: 10_000, platform_max: 50 })).row.reasons).toEqual(["reserve_max_below_ours"]);
    expect(run(live({}, { max: 500 })).row.reasons).toEqual([]);
  });

  it("a call fee in USD is compared as it is; the declared fee equal to TREG's is not drift", () => {
    expect(run(live({ call_fee: 0.01 }), { ...SEND_LESS, call_fee_usd: 0.01 }).row.reasons).toEqual([]);
    expect(run(live({ currency: "USD", value: 0.1, call_fee: 0.02 }), { ...SEND_LESS, call_fee_usd: 0.01 }).row.reasons).toEqual(["fee_changed"]);
  });

  it("hold_above_estimate on an endpoint with no declared bill: TREG reserves more rows by default than we estimate", () => {
    expect(run(live({}, { default: { value: 50, source: "docs" } }), null).row).toMatchObject({ verdict: "drift", reasons: ["hold_above_estimate"] });
    expect(run(live(), null).row.reasons).toEqual([]);
  });

  it("`per` without a rows field is the price's denominator, not a block: a per-call price of 5 USD per 1000 calls is not drift", () => {
    const perCall: Record<string, unknown> = { ...live({ usd: 0.004, value: 4, currency: "USD", per: 1000, unit: "call", type: "per_call" }), input: {} };
    delete (perCall.cost as Record<string, unknown>).reserve;
    const result = buildPriceSync(parseCatalog({ endpoints: [{ ...structuredClone(stored()), inputs: [], cost: { ...stored().cost, unit: "call", type: "per_call", reserve: null } }] }, []), fileWith(null), new Map([[id, { kind: "live" as const, endpoint: perCall }]]), new Set(), date);
    expect(result.drift[0].reasons).toEqual([]);
  });
});

describe("counter-cases: report only, existing reasons unchanged", () => {
  it("no fixture creates or changes a price-sync entry: the file is the previous one and the price rows match the matching answer's", () => {
    const base = run(live());
    expect(base.file).toBe(base.previous);
    for (const [, fixture] of FIXTURES) {
      const result = fixture();
      expect(result.file).toBe(result.previous);
      expect(result.rows.map((r) => [r.state, r.reason])).toEqual(base.rows.map((r) => [r.state, r.reason]));
    }
  });

  it("a new price within the sync bounds is the price row's, never hold_above_estimate; above COST_RISE_FACTOR it stays cost_rise alone", () => {
    const small = run(live({ usd: 0.0044, value: 0.11 }));
    expect(small.row.reasons).toEqual([]);
    expect(run(live({ usd: 0.008, value: 0.2 })).row.reasons).toEqual(["cost_rise"]);
  });

  it("an earlier reason suppresses hold_above_estimate (the earlier reason explains the hold)", () => {
    const billed = run(live({ worst_case: 0.5, failed_or_empty_billed: "billed (empty answers are billed)" }));
    expect(billed.row.reasons).toEqual(["empty_billed"]);
  });

  it("an answer that states none of the hold fields adds no reason and no unobserved field", () => {
    const bare = live();
    const cost = bare.cost as Record<string, unknown>;
    delete cost.reserve; delete cost.per; delete cost.value; delete cost.currency;
    const result = run(bare);
    expect(result.row.reasons).toEqual([]);
    expect(result.row.unobserved).toEqual([]);
  });

  it("the nightly JSON counts drift and incomplete rows and lists the endpoints not read live", () => {
    const drifted = run(live({}, { max: 50 }));
    const json = driftJson(date, drifted.rows, true, drifted.drift);
    expect(json).toMatchObject({ date, healthy: true, checked: 1, counts: { drift: 1, proven_unchanged: 0, incomplete: 0 }, unverified: [] });
    expect(json.drift).toEqual([{ id, verdict: "drift", reasons: ["reserve_max_below_ours"], unobserved: [], pinned: false }]);
  });
});

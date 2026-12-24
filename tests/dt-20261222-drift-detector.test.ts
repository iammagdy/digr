import { describe, expect, it } from "vitest";
import { driftJson, driftSection } from "../scripts/capabilities/sync-prices";
import { loadTregCatalog, parseCatalog, type CatalogEndpoint } from "../src/lib/treg/catalog";
import { compareCostBasis, costDriftOf, dearerRateWithoutCap, liveCostBasis, liveHoldUsd, storedCostBasis } from "../src/lib/treg/costDrift";
import { buildPriceSync } from "../src/lib/treg/priceSync";
import type { PriceSyncFile } from "../src/lib/treg/priceSyncFile";

// DT-20261222-drift-detector (D-0741, D-0743, D-0744): the nightly detector compares the PUBLISHED default unit rate (else the minimum, else the legacy scalar) with the stored
// rate, clipped to the stored request cap. Report only: no price, hold, catalog or gateway behaviour moves here. Never mock the detector or the price readers.

const FREE = "not billed on failure (billed on success only)";

const TIKTOK = "anyapi.tiktok.video_transcript_full";
const YOUTUBE = "anyapi.youtube.channel_contact";
const FIBER = "fiber-ai.people.github.to_linkedin.trigger";
const PDL_COMPANIES = "pdl.companies.search";
const PDL_PEOPLE = "pdl.people.search";
const SE_ANCHORS = "seranking.web.anchors.list";
const SE_BACKLINKS = "seranking.web.backlinks.list";

const catalog = loadTregCatalog();
/** The stored side, deep-cloned so a test can never mutate the cached catalog. */
const clone = (id: string): CatalogEndpoint => structuredClone(catalog.byId.get(id)!);

type InputSpec = Partial<CatalogEndpoint["inputs"][number]>;
const input = (name: string, over: InputSpec = {}): CatalogEndpoint["inputs"][number] =>
  ({ name, in: "body", type: "integer", required: false, minimum: null, maximum: null, default: null, enum: null, example: null, note: null, ...over } as CatalogEndpoint["inputs"][number]);

/** A small direct endpoint fixture; `cost` is merged over the ordinary call basis. */
const stored = (over: { id?: string; unit?: string; type?: string; usd: number; inputs?: CatalogEndpoint["inputs"]; cost?: Record<string, unknown>; list_path?: string | null }): CatalogEndpoint =>
  ({
    id: over.id ?? "test.direct", provider: "test", kind: "direct", scope: "public", siblings: [],
    inputs: over.inputs ?? [],
    cost: { unit: over.unit ?? "call", type: over.type ?? "per_call", per: 1, usd: over.usd, failed_or_empty_billed: FREE, ...over.cost },
    list_path: over.list_path ?? null,
  } as unknown as CatalogEndpoint);

/** A live answer fixture: a fully observed basis unless a field is overridden. */
const live = (over: { id?: string; cost: Record<string, unknown>; input?: Record<string, unknown> }): Record<string, unknown> =>
  ({ id: over.id ?? "test.direct", input: over.input ?? {}, cost: { failed_or_empty_billed: FREE, settle: null, reported_charge: null, ...over.cost } });

/** Every fixture must give the same verdict through both entry points. */
const drift = (endpoint: CatalogEndpoint, answer: Record<string, unknown>) => {
  const viaOf = costDriftOf(endpoint, answer);
  const viaCompare = compareCostBasis(storedCostBasis(endpoint), liveCostBasis(answer));
  expect({ verdict: viaOf.verdict, reasons: viaOf.reasons, unobserved: viaOf.unobserved })
    .toEqual({ verdict: viaCompare.verdict, reasons: viaCompare.reasons, unobserved: viaCompare.unobserved });
  return viaOf;
};

// ------------------------------------------------------------------------------------------------ the incidents

/** Both AnyAPI rows: per-call, an extra `max_items` size field, a reported charge and no empty-billed rule. */
const anyapiLive = (id: string, cost: Record<string, unknown>): Record<string, unknown> =>
  ({ id, input: { queryParams: { max_items: { type: "integer", required: false, min: 0 } } }, cost: { type: "per_call", unit: "call", reported_charge: { path: "costUsd", unit: "usd" }, ...cost } });

describe("incident: the published tier, not the raw scalar", () => {
  it("1. tiktok: the published default (covered by the hold) is not a rise", () => {
    const result = drift(clone(TIKTOK), anyapiLive(TIKTOK, { usd: 0.0995, usd_default: 0.095, usd_min: 0.095 }));
    expect(result.reasons).toEqual(["limits_changed"]);
    expect(result.reasons).not.toContain("cost_rise");
    expect(result.unobserved).toEqual(["empty_billed", "reserve_rows", "reported_charge", "settle_count"]);
    expect(result.stored.usd).toBe(0.0176);
    expect(result.live.usd).toBe(0.0995);
    expect(result.stored.hold.estimateUsd).toBeCloseTo(0.095, 10);
  });

  it("2. youtube: the published default is not a rise; the nominal request bound is 0.132", () => {
    const result = drift(clone(YOUTUBE), anyapiLive(YOUTUBE, { usd: 0.452, usd_default: 0.11, usd_min: 0.11 }));
    expect(result.reasons).toEqual(["limits_changed"]);
    expect(result.reasons).not.toContain("cost_rise");
    expect(result.unobserved).toEqual(["empty_billed", "reserve_rows", "reported_charge", "settle_count"]);
    expect(result.stored.usd).toBe(0.11);
    expect(result.live.usd).toBe(0.452);
  });

  it("21a. fiber: the optional output tier is not a rise; raw and dearer-rate evidence are kept", () => {
    const answer = { id: FIBER, input: {}, cost: { type: "per_result", unit: "record", per: 1, currency: "credit", value: 5, usd: 0.16, usd_default: 0.1, usd_min: 0.06 } };
    const result = drift(clone(FIBER), answer);
    expect(result.reasons).not.toContain("cost_rise");
    expect(result.verdict).toBe("incomplete");
    expect(result.stored.usd).toBe(0.1);
    expect(result.live.usd).toBe(0.16);
    expect(dearerRateWithoutCap(FIBER, answer, undefined)).toEqual({ id: FIBER, usd: 0.16, usd_default: 0.1 });
  });
});

describe("incident 21b: a missing stored settle count uses the stored list path", () => {
  const pdlLive = (id: string, path: string): Record<string, unknown> => ({
    id, input: { queryParams: { size: { type: "integer", required: false } } },
    cost: { type: "per_result", value: 0.1, currency: "USD", per: 1, unit: "record", usd: 0.1,
      reserve: { rows: { param: "queryParams.size", default: { value: 1, source: "docs" }, max: 100 } }, settle: { count: { path } } },
  });
  const seLive = (id: string, path: string): Record<string, unknown> => ({
    id, input: { queryParams: { limit: { type: "integer", required: false } } },
    cost: { type: "per_result", unit: "row", per: 1, currency: "credit", value: 1, usd: 0.000179,
      reserve: { rows: { param: "queryParams.limit", default: { value: 100, source: "docs" }, max: 10000 } }, settle: { count: { path } } },
  });

  it("PDL: the equal stored list path is quiet, a changed path is not", () => {
    for (const id of [PDL_COMPANIES, PDL_PEOPLE]) {
      const equal = drift(clone(id), pdlLive(id, "data"));
      expect(equal.reasons).not.toContain("settle_count_changed");
      expect(equal.unobserved).not.toContain("settle_count");
      expect(drift(clone(id), pdlLive(id, "other.rows")).reasons).toContain("settle_count_changed");
    }
  });

  it("SE Ranking: the hold above the estimate is kept and the matching settle path is quiet", () => {
    for (const [id, path] of [[SE_ANCHORS, "anchors"], [SE_BACKLINKS, "backlinks"]] as const) {
      const equal = drift(clone(id), seLive(id, path));
      expect(equal.verdict).toBe("drift");
      expect(equal.reasons).toEqual(["hold_above_estimate"]);
      expect(equal.stored.hold.estimateUsd).toBeCloseTo(0.00179, 10);
      expect(liveHoldUsd(equal.stored.hold, equal.live.hold)).toBeCloseTo(0.0179, 10);
      expect(drift(clone(id), seLive(id, "other.rows")).reasons).toEqual(["settle_count_changed"]);
    }
  });
});

describe("incident 21c: a reserve maximum below ours is still drift (synthetic)", () => {
  it("keeps reserve_max_below_ours and does not expect the historical alarm on current data", () => {
    const endpoint = stored({
      id: "test.spyfu", unit: "record", type: "per_result", usd: 0.005,
      inputs: [input("pageSize", { minimum: 1, maximum: 1000, default: 10 })],
      cost: { reserve: null, settle: null, reported_charge: null, bill: { rows: { path: "pageSize", default: 10, max: 1000, send: true } } },
    });
    const answer = live({
      id: "test.spyfu",
      input: { body: { pageSize: { type: "integer", min: 1, max: 550, default: 5 } } },
      cost: { type: "per_result", unit: "record", per: 1, usd: 0.005, reserve: { rows: { param: "body.pageSize", default: { value: 5 }, max: 550 } } },
    });
    const result = drift(endpoint, answer);
    expect(result.reasons).toContain("reserve_max_below_ours");
  });
});

// ------------------------------------------------------------------------------------------------ counter-cases

describe("3. the strict default rate (calls and records)", () => {
  const callStored = (): CatalogEndpoint => stored({ id: "test.call", unit: "call", type: "per_call", usd: 0.1, cost: { reserve: null, settle: null, reported_charge: null } });
  const recordStored = (): CatalogEndpoint => stored({ id: "test.record", unit: "record", type: "per_result", usd: 0.1, cost: { reserve: null, settle: null, reported_charge: null } });

  it.each([
    ["call", callStored, "per_call", "call"],
    ["record", recordStored, "per_result", "record"],
  ] as const)("%s: 0.10 and 0.125 are quiet, 0.125001 and 0.16 rise", (_kind, make, type, unit) => {
    const run = (usdDefault: number) => drift(make(), live({ id: "test.direct", cost: { type, unit, per: 1, usd: 0.45, usd_min: 0.07, usd_default: usdDefault } }));
    expect(run(0.1).reasons).toEqual([]);
    expect(run(0.125).reasons).toEqual([]);
    expect(run(0.125001).reasons).toEqual(["cost_rise"]);
    expect(run(0.16).reasons).toEqual(["cost_rise"]);
  });
});

describe("4. the minimum is the fallback when the default is missing", () => {
  const make = (): CatalogEndpoint => stored({ id: "test.min", unit: "call", type: "per_call", usd: 0.1, cost: { reserve: null, settle: null, reported_charge: null } });
  const run = (cost: Record<string, unknown>) => drift(make(), live({ id: "test.min", cost: { type: "per_call", unit: "call", per: 1, ...cost } }));

  it("uses the minimum, then the raw scalar; zero stays zero; bad values are skipped", () => {
    expect(run({ usd: 0.45, usd_min: 0.11 }).reasons).toEqual([]);
    expect(run({ usd: 0.45, usd_min: 0.16 }).reasons).toEqual(["cost_rise"]);
    expect(run({ usd: 0.45, usd_default: null, usd_min: 0.11 }).reasons).toEqual([]);
    expect(run({ usd: 0.45, usd_default: null, usd_min: 0.16 }).reasons).toEqual(["cost_rise"]);
    expect(run({ usd: 0.16 }).reasons).toEqual(["cost_rise"]);
    expect(run({ usd: 0.45, usd_min: 0.16, usd_default: 0 }).reasons).toEqual([]);
    expect(run({ usd: 0.45, usd_default: "0.16", usd_min: 0.11 }).reasons).toEqual([]);
    expect(run({ usd: 0.45, usd_default: -0.16, usd_min: 0.11 }).reasons).toEqual([]);
    expect(run({ usd: 0.45, usd_default: Number.NaN, usd_min: 0.11 }).reasons).toEqual([]);
    expect(run({ usd: 0.45, usd_default: Number.POSITIVE_INFINITY, usd_min: 0.11 }).reasons).toEqual([]);
  });

  it("missing every USD field stays incomplete and adds no rise", () => {
    const missing = run({});
    expect(missing.reasons).toEqual([]);
    expect(missing.verdict).toBe("incomplete");
    expect(missing.unobserved).toContain("usd");
  });
});

describe("5. fee independence", () => {
  const make = (): CatalogEndpoint => stored({ id: "test.fee", unit: "call", type: "per_call", usd: 0.1, cost: { reserve: null, settle: null, reported_charge: null, bill: { call_fee_usd: 0.01 } } });
  const run = (cost: Record<string, unknown>) => drift(make(), live({ id: "test.fee", cost: { type: "per_call", unit: "call", per: 1, usd: 0.1, ...cost } }));

  it("an absent or null live fee is never a discrepancy; a stated one is compared", () => {
    expect(run({}).reasons).toEqual([]);
    expect(run({ call_fee: null }).reasons).toEqual([]);
    expect(run({ call_fee: 0, currency: "USD" }).reasons).toEqual(["fee_changed"]);
    expect(run({ call_fee: 0.02, currency: "USD" }).reasons).toEqual(["fee_changed"]);
  });

  it("a missing fee beside a real uncapped default rise still gives cost_rise", () => {
    expect(run({ usd: 0.16, usd_default: 0.16 }).reasons).toContain("cost_rise");
  });
});

describe("cap and unit conversion", () => {
  const callCap = (cost: Record<string, unknown>) => stored({ id: "test.cap", unit: "call", type: "per_call", usd: 0.1, cost: { reserve: null, settle: null, reported_charge: null, ...cost } });
  const callLive = () => live({ id: "test.cap", cost: { type: "per_call", unit: "call", per: 1, usd: 0.16, usd_default: 0.16 } });

  it("factor 1.2 → no rise; factor 2 → rise; a tighter declared max_call_usd wins", () => {
    expect(drift(callCap({ bill: { request_cap_x: 1.2 } }), callLive()).reasons).not.toContain("cost_rise");
    expect(drift(callCap({ bill: { request_cap_x: 2 } }), callLive()).reasons).toContain("cost_rise");
    expect(drift(callCap({ bill: { request_cap_x: 2 }, max_call_usd: 0.1 }), callLive()).reasons).not.toContain("cost_rise");
  });

  it("0.10 per record × 10 rows, factor 1.2 → 1.20 per request, 0.12 per row", () => {
    const endpoint = stored({ id: "test.rec", unit: "record", type: "per_result", usd: 0.1,
      inputs: [input("limit", { default: 10, maximum: 100 })],
      cost: { reserve: null, settle: null, reported_charge: null, bill: { rows: { path: "limit", default: 10, max: 100 }, request_cap_x: 1.2 } } });
    const answer = live({ id: "test.rec", input: { body: { limit: { type: "integer", default: 10, max: 100 } } }, cost: { type: "per_result", unit: "record", per: 1, usd: 0.16, usd_default: 0.16 } });
    expect(drift(endpoint, answer).reasons).not.toContain("cost_rise");
  });

  it("an uncapped unchanged unit with a doubled per-record page size stays quiet", () => {
    const endpoint = stored({ id: "test.dbl", unit: "record", type: "per_result", usd: 0.1,
      inputs: [input("limit", { default: 10, maximum: 50 })], cost: { reserve: null, settle: null, reported_charge: null } });
    const answer = live({ id: "test.dbl", input: { body: { limit: { type: "integer", default: 20, max: 100 } } }, cost: { type: "per_result", unit: "record", per: 1, usd: 0.1, usd_default: 0.1 } });
    expect(drift(endpoint, answer).reasons).not.toContain("cost_rise");
  });
});

describe("hold boundary", () => {
  const make = (over: Record<string, unknown> = {}): CatalogEndpoint => stored({ id: "test.hold", unit: "call", type: "per_call", usd: 0.0176,
    inputs: [input("url", { type: "string" })],
    cost: { reserve: null, settle: null, reported_charge: null, bill: { request_cap_x: 1.2 }, hold_usd: 0.095, ...over } });
  const answer = (cost: Record<string, unknown> = {}): Record<string, unknown> => live({ id: "test.hold",
    input: { queryParams: { max_items: { type: "integer", required: false, min: 0 } } },
    cost: { type: "per_call", unit: "call", per: 1, usd: 0.0995, usd_default: 0.095, usd_min: 0.095, reported_charge: { path: "costUsd", unit: "usd" }, ...cost } });

  it("the matched ceiling is not a rise, and the rule does not depend on the id", () => {
    expect(drift(make(), answer()).reasons).toEqual(["limits_changed", "reported_charge_changed"]);
  });

  it("a lower default breaks the match and rises despite the higher hold", () => {
    expect(drift(make(), answer({ usd_default: 0.08, usd_min: 0.07 })).reasons).toContain("cost_rise");
  });

  it("no reported charge breaks the match and rises", () => {
    const bare = answer();
    delete (bare.cost as Record<string, unknown>).reported_charge;
    expect(drift(make(), bare).reasons).toContain("cost_rise");
  });

  it("a different minimum breaks the match and rises", () => {
    expect(drift(make(), answer({ usd_min: 0.07 })).reasons).toContain("cost_rise");
  });

  it("without the hold the ordinary cap applies and there is no rise", () => {
    expect(drift(make({ hold_usd: undefined }), answer()).reasons).not.toContain("cost_rise");
  });

  it("without any cap the rise returns", () => {
    expect(drift(make({ hold_usd: undefined, bill: undefined }), answer()).reasons).toContain("cost_rise");
  });
});

describe("path presence: the stored list path stands in for a missing settle count", () => {
  const make = (listPath: string | null, settle?: unknown): CatalogEndpoint => stored({ id: "test.path", unit: "record", type: "per_result", usd: 0.1, list_path: listPath,
    cost: { reserve: null, reported_charge: null, ...(settle === undefined ? {} : { settle }) } });
  const answer = (settlePath: string | null, reported?: unknown): Record<string, unknown> => live({ id: "test.path",
    cost: { type: "per_result", unit: "record", per: 1, usd: 0.1, ...(settlePath === null ? {} : { settle: { count: { path: settlePath } } }), ...(reported === undefined ? {} : { reported_charge: reported }) } });

  it("an absent or explicitly-undefined stored count with a matching list path is quiet", () => {
    const absent = drift(make("result.items"), answer("result.items"));
    expect(absent.reasons).not.toContain("settle_count_changed");
    expect(absent.unobserved).not.toContain("settle_count");
    const explicitUndefined = stored({ id: "test.path", unit: "record", type: "per_result", usd: 0.1, list_path: "result.items",
      cost: { reserve: null, reported_charge: null, settle: undefined } });
    const viaUndefined = drift(explicitUndefined, answer("result.items"));
    expect(viaUndefined.reasons).not.toContain("settle_count_changed");
    expect(viaUndefined.unobserved).not.toContain("settle_count");
  });

  it("a changed parent is a change; an explicit stored path or null wins over the list", () => {
    expect(drift(make("result.items"), answer("other.items")).reasons).toContain("settle_count_changed");
    expect(drift(make("result.items", { count: { path: "result.other" } }), answer("result.items")).reasons).toContain("settle_count_changed");
    expect(drift(make("result.items", null), answer("result.items")).reasons).toContain("settle_count_changed");
  });

  it("both paths unavailable, or a stored list with no live settle, is unobserved and adds no drift", () => {
    expect(drift(make(null), answer(null)).unobserved).toContain("settle_count");
    expect(drift(make("result.items"), answer(null)).unobserved).toContain("settle_count");
    expect(drift(make("result.items"), answer(null)).reasons).not.toContain("settle_count_changed");
  });

  // DT-20261224-drift-noise (D-0812, HoCR G1-r1 P1-3): a SEMANTIC pin. D-0743 kept the one-sided change here; no runtime code reads a settle count and the 13 ids with no usable list_path
  // could never clear the alarm, so it is now `unobserved` (the stored list path still stands in for a missing settle count; an explicit stored count or null still wins, pinned above and in dt-20261224-drift-noise C6)
  it("no usable list (null, blank, NOT FOUND) beside a stated live path is unobserved, not a change", () => {
    for (const bad of [null, "", "NOT FOUND"]) {
      const result = drift(make(bad), answer("result.items"));
      expect(result.reasons, String(bad)).not.toContain("settle_count_changed");
      expect(result.unobserved, String(bad)).toContain("settle_count");
    }
  });

  it("a changed reported charge beside a matching list still fires", () => {
    expect(drift(make("result.items"), answer("result.items", { path: "otherCharge" })).reasons).toContain("reported_charge_changed");
  });
});

describe("report isolation", () => {
  const id = "test.iso";
  const make = (): CatalogEndpoint => stored({ id, unit: "call", type: "per_call", usd: 0.1 });
  const empty: PriceSyncFile = { revision: 1, entries: [] };
  const run = (usdDefault: number, pinned: ReadonlySet<string> = new Set()) =>
    buildPriceSync(parseCatalog({ endpoints: [structuredClone(make())] }, []), empty,
      new Map([[id, { kind: "live" as const, endpoint: { id, input: {}, cost: { type: "per_call", unit: "call", per: 1, usd: 0.16, usd_default: usdDefault } } }]]), pinned, "2026-12-22");

  it("the same file and rows whether or not the tier shows a rise; only the drift group moves", () => {
    const low = run(0.1);
    const high = run(0.16);
    expect(high.file).toEqual(low.file);
    expect(high.rows).toEqual(low.rows);
    expect(low.rows[0].observed).toBe(0.16);
    expect(low.drift[0].reasons).not.toContain("cost_rise");
    expect(high.drift[0].reasons).toContain("cost_rise");
    expect(driftJson("2026-12-22", high.rows, true, high.drift).counts.drift).toBe(1);
    expect(driftJson("2026-12-22", low.rows, true, low.drift).counts.drift).toBe(0);
    expect(driftSection(high.drift).join("\n")).toMatch(/### Drift[\s\S]*- test\.iso: cost_rise/);
  });

  it("a pinned id still computes the drift: the check does not move below the pin branch", () => {
    const high = run(0.16, new Set([id]));
    expect(high.rows[0].state).toBe("report-only");
    expect(high.drift[0].reasons).toContain("cost_rise");
    expect(high.drift[0].pinned).toBe(true);
  });
});

// ------------------------------------------------------------------------------------------------ P1 controls

describe("P1 combined reasons", () => {
  const INDEPENDENT = ["limits_changed", "settle_count_changed", "fee_changed"];
  const combinedLive = (cost: Record<string, unknown> = {}, maxItems: Record<string, unknown> = {}): Record<string, unknown> =>
    ({ id: TIKTOK,
      input: { queryParams: { max_items: { type: "integer", required: false, min: 0, ...maxItems } } },
      cost: { type: "per_call", unit: "call", currency: "USD", call_fee: 0.01, usd: 0.0995, usd_default: 0.095, usd_min: 0.095,
        reported_charge: { path: "costUsd", unit: "usd" }, settle: { count: { path: "other.rows" } }, ...cost } });

  it("a matched ceiling keeps every independent reason and no rise", () => {
    const combined = drift(clone(TIKTOK), combinedLive());
    expect(combined.reasons).toEqual(INDEPENDENT);
    expect(combined.unobserved).not.toContain("settle_count");
  });

  it("a broken match restores the rise and keeps every independent reason", () => {
    expect(drift(clone(TIKTOK), combinedLive({ usd_min: 0.07 })).reasons).toEqual(["cost_rise", ...INDEPENDENT]);
  });

  it("a smaller page at the matched hold still rises while the match holds", () => {
    const endpoint = clone(TIKTOK);
    endpoint.inputs = [input("max_items", { in: "queryParams", minimum: null, maximum: 100 })];
    expect(drift(endpoint, combinedLive({}, { max: 50 })).reasons).toEqual(["cost_rise", ...INDEPENDENT]);
  });
});

describe("P1 boundary table", () => {
  const EXPECT3 = ["cost_rise", "limits_changed"];
  const case1Live = (cost: Record<string, unknown>): Record<string, unknown> => anyapiLive(TIKTOK, { usd: 0.0995, usd_default: 0.095, usd_min: 0.095, ...cost });

  it("extra-equalRaw: raw equal to H still uses the stored rate and rises", () => {
    expect(drift(clone(TIKTOK), case1Live({ usd: 0.095 })).reasons).toEqual(EXPECT3);
  });

  it("extra-absentRaw: no raw USD keeps it unobserved and still rises from the tier", () => {
    const result = drift(clone(TIKTOK), anyapiLive(TIKTOK, { usd_default: 0.095, usd_min: 0.095 }));
    expect(result.reasons).toEqual(EXPECT3);
    expect(result.unobserved).toContain("usd");
  });

  it("extra-noCap: a hold alone does not qualify", () => {
    const endpoint = clone(TIKTOK);
    endpoint.cost = { ...endpoint.cost!, bill: undefined } as CatalogEndpoint["cost"];
    expect(drift(endpoint, case1Live({})).reasons).toEqual(EXPECT3);
  });

  it("extra-wideCap: a declared cap already above H did not lift it", () => {
    const endpoint = clone(TIKTOK);
    endpoint.cost = { ...endpoint.cost!, bill: undefined, max_call_usd: 0.1 } as CatalogEndpoint["cost"];
    expect(drift(endpoint, case1Live({})).reasons).toEqual(EXPECT3);
  });

  it("extra-noDefault: the surviving minimum is a rate fallback, never both tiers", () => {
    expect(drift(clone(TIKTOK), anyapiLive(TIKTOK, { usd: 0.0995, usd_min: 0.095 })).reasons).toEqual(EXPECT3);
  });

  it("extra-noMinimum: the surviving default is not both tiers either", () => {
    expect(drift(clone(TIKTOK), anyapiLive(TIKTOK, { usd: 0.0995, usd_default: 0.095 })).reasons).toEqual(EXPECT3);
  });

  const recordBound = (bill: Record<string, unknown>, path: string, cost: Record<string, unknown> = {}): CatalogEndpoint => stored({ id: "test.bound", unit: "record", type: "per_result", usd: 0.1,
    inputs: [input(path, { default: 10, maximum: 100 })], cost: { reserve: null, settle: null, reported_charge: null, bill, ...cost } });
  const recordBoundLive = (path: string, max: number): Record<string, unknown> => live({ id: "test.bound",
    input: { body: { [path]: { type: "integer", default: 10, max } } }, cost: { type: "per_result", unit: "record", per: 1, usd: 0.16, usd_default: 0.16 } });

  it("extra-items: an unknown list length derives no per-item cap → exactly cost_rise", () => {
    const endpoint = recordBound({ rows: { path: "items", count: "items", default: null, max: 10 }, request_cap_x: 1.2 }, "items");
    expect(drift(endpoint, recordBoundLive("items", 10)).reasons).toEqual(["cost_rise"]);
  });

  it("extra-block: the billed block is used in both the numerator and the divisor → exactly []", () => {
    const endpoint = recordBound({ rows: { path: "limit", default: 10, max: 100, send: true }, block: 25, request_cap_x: 1.2 }, "limit");
    expect(drift(endpoint, recordBoundLive("limit", 100)).reasons).toEqual([]);
    const fixed = recordBound({ rows: { path: "limit", default: 10, max: 100, send: true }, block: 25 }, "limit", { max_call_usd: 2.5 });
    expect(drift(fixed, recordBoundLive("limit", 100)).reasons).toEqual([]);
  });
});

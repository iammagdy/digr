import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { estimateCallUsd } from "../agent/src/gateway";
import { driftSection, report } from "../scripts/capabilities/sync-prices";
import { actualsReport, renderActualsReport, type ActualCallRow } from "../src/lib/treg/actualsReport";
import { loadTregCatalog, parseCatalog, type CatalogEndpoint } from "../src/lib/treg/catalog";
import { emptyBilledOf, storedCostBasis } from "../src/lib/treg/costDrift";
import { buildPriceSync, type PriceSyncRow } from "../src/lib/treg/priceSync";
import type { PriceSyncFile } from "../src/lib/treg/priceSyncFile";

// DT-20261212-catalog-cost-drift PR-1 (D-0555): F2 drift lists, F4 $0 report, F7 actuals. Report only: the price rows and the price file must not move.

const empty: PriceSyncFile = { revision: 1, entries: [] };
const date = "2026-12-12";
const id = "test.direct";
const FREE = "not billed on failure (billed on success only)";
const BILLED = "billed (empty and not-found answers are billed)";

/** A per-call endpoint whose only size is 1 row, with every compared field stated (reserve, settle and reported charge stated as absent). */
const perCall = (): CatalogEndpoint => ({
  id, kind: "direct", scope: "public", siblings: [],
  inputs: [{ name: "size", in: "body", type: "integer", required: true, minimum: 1, maximum: 1, default: null, enum: [1], example: null, note: null }],
  cost: { usd: 0.0026335, unit: "call", per: 1, type: "per_success", failed_or_empty_billed: FREE, reserve: null, settle: null, reported_charge: null },
} as unknown as CatalogEndpoint);
const livePerCall = () => ({
  id, input: { body: { size: { type: "integer", required: true, min: 1, max: 1, enum: [1] } } },
  cost: { usd: 0.0026335, unit: "call", per: 1, type: "per_success", failed_or_empty_billed: FREE },
});
const perRow = (): CatalogEndpoint => ({
  id, kind: "direct", scope: "public", siblings: [],
  inputs: [{ name: "size", in: "body", type: "integer", required: false, minimum: 1, maximum: 50, default: 10, enum: null, example: null, note: null }],
  cost: { usd: 0.000178, unit: "record", per: 1, type: "per_result", failed_or_empty_billed: FREE, reserve: { rows: { param: "body.size", max: 50 } }, settle: null, reported_charge: null },
} as unknown as CatalogEndpoint);
const livePerRow = () => ({
  id, input: { body: { size: { type: "integer", min: 1, max: 50, default: 10 } } },
  cost: { usd: 0.000178, unit: "record", per: 1, type: "per_result", failed_or_empty_billed: FREE, reserve: { rows: { param: "body.size", max: 50 } } },
});

type Live = Record<string, unknown>;
const run = (stored: CatalogEndpoint, live: Live, pinned: ReadonlySet<string> = new Set()) =>
  buildPriceSync(parseCatalog({ endpoints: [structuredClone(stored)] }, []), empty, new Map([[id, { kind: "live" as const, endpoint: live }]]), pinned, date);
const driftOf = (stored: CatalogEndpoint, live: Live, pinned?: ReadonlySet<string>) => run(stored, live, pinned).drift[0];
const withCost = (live: ReturnType<typeof livePerCall> | ReturnType<typeof livePerRow>, cost: Record<string, unknown>): Live => ({ ...live, cost: { ...live.cost, ...cost } });

describe("F2 normalized drift", () => {
  it("an unchanged, fully stated basis is proven unchanged", () => {
    expect(driftOf(perCall(), livePerCall())).toMatchObject({ verdict: "proven_unchanged", reasons: [], unobserved: [] });
    expect(driftOf(perRow(), livePerRow())).toMatchObject({ verdict: "proven_unchanged", reasons: [] });
  });

  it("1. call → result is drift", () => {
    expect(driftOf(perCall(), withCost(livePerCall(), { unit: "result", type: "per_result" })).reasons).toContain("billing_class_changed");
  });

  it("2. row → call (page) is drift", () => {
    expect(driftOf(perRow(), withCost(livePerRow(), { unit: "call", type: "per_call", usd: 0.0089 })).reasons).toContain("billing_class_changed");
  });

  it("3. a reported charge appearing is drift", () => {
    expect(driftOf(perCall(), withCost(livePerCall(), { reported_charge: { path: "costUsd", unit: "usd" } }))).toMatchObject({ verdict: "drift", reasons: ["reported_charge_changed"] });
  });

  it("4. an empty call becoming billed is drift; reworded words with the same meaning are not", () => {
    expect(driftOf(perCall(), withCost(livePerCall(), { failed_or_empty_billed: BILLED })).reasons).toEqual(["empty_billed"]);
    expect(driftOf(perCall(), withCost(livePerCall(), { failed_or_empty_billed: "Not billed when the call fails" })).verdict).toBe("proven_unchanged");
    expect(emptyBilledOf("something unclear")).toBeUndefined();
  });

  it("5. same per-call USD, size max 1 → 100 is drift (limits_changed), also for a declared/pinned id, and the price rows stay as main", () => {
    const live = { ...livePerCall(), input: { body: { size: { type: "integer", required: true, min: 1, max: 100, enum: [1] } } } };
    expect(driftOf(perCall(), live)).toMatchObject({ verdict: "drift", reasons: ["limits_changed"], pinned: false });
    const pinned = run(perCall(), live, new Set([id]));
    expect(pinned.drift[0]).toMatchObject({ verdict: "drift", reasons: ["limits_changed"], pinned: true });
    expect(pinned.rows.map((row) => [row.state, row.reason])).toEqual([["report-only", "pinned_by_review"]]);
    expect(pinned.file).toBe(empty);
  });

  it("5b. a declared id whose live default moves 1 → 20 drifts again", () => {
    const stored = perCall();
    stored.inputs[0] = { ...stored.inputs[0], maximum: 100, enum: null, default: 1 };
    const live = { ...livePerCall(), input: { body: { size: { type: "integer", required: true, min: 1, max: 100, default: 20 } } } };
    const result = run(stored, live, new Set([id]));
    expect(result.drift[0]).toMatchObject({ verdict: "drift", reasons: ["limits_changed"], pinned: true });
    expect(driftSection(result.drift).join("\n")).toMatch(/### Drift[^#]*test\.direct \(declared price\): limits_changed/);
  });

  it("5c. a snapshot without the reported charge vs a live entry without it is incomplete, never unchanged", () => {
    const stored = perCall();
    const { reported_charge: _r, settle: _s, reserve: _v, ...cost } = stored.cost as unknown as Record<string, unknown>;
    stored.cost = cost as unknown as CatalogEndpoint["cost"];
    const result = driftOf(stored, livePerCall());
    expect(result.verdict).toBe("incomplete");
    expect(result.unobserved).toEqual(expect.arrayContaining(["reported_charge", "settle_count", "reserve_rows"]));
    const lines = driftSection([result]).join("\n");
    expect(lines).toMatch(/### Proven unchanged\n\nNone\./);
    expect(lines).toMatch(/### Incomplete[^\n]*\n\n- test\.direct: not stated:/);
  });

  it("a cost rise above 1.25× is drift, 1.2× is not", () => {
    expect(driftOf(perCall(), withCost(livePerCall(), { usd: 0.0026335 * 1.3 })).reasons).toEqual(["cost_rise"]);
    expect(driftOf(perCall(), withCost(livePerCall(), { usd: 0.0026335 * 1.2 })).verdict).toBe("proven_unchanged");
    expect(driftOf(perRow(), withCost(livePerRow(), { usd: 0.000178 * 1.3 })).reasons).toEqual(["cost_rise"]);
  });

  it("a settle count change is drift", () => {
    expect(driftOf(perCall(), withCost(livePerCall(), { settle: { count: { path: "usage.pages" } } })).reasons).toEqual(["settle_count_changed"]);
  });

  it("counter 1: a renamed unit in the same per-row class at the same price is not drift", () => {
    expect(driftOf(perRow(), withCost(livePerRow(), { unit: "credit" })).verdict).toBe("proven_unchanged");
  });

  it("counter 4: a reserve or size bound change on a per-row basis is not drift", () => {
    const live = { ...withCost(livePerRow(), { reserve: { rows: { param: "body.size", max: 100 } } }), input: { body: { size: { type: "integer", min: 1, max: 100, default: 10 } } } };
    expect(driftOf(perRow(), live).verdict).toBe("proven_unchanged");
  });

  it("only live, sellable direct endpoints are compared; routed and unverified are not", () => {
    const routed = { ...perCall(), kind: "routed" } as CatalogEndpoint;
    expect(run(routed, livePerCall()).drift).toEqual([]);
    const base = parseCatalog({ endpoints: [structuredClone(perCall())] }, []);
    expect(buildPriceSync(base, empty, new Map([[id, { kind: "unverified" as const }]]), new Set(), date).drift).toEqual([]);
  });

  it("the omitted-size rows follow the gateway's own page rule", () => {
    const catalog = parseCatalog({ endpoints: [] }, []);
    const shapes: Array<Partial<CatalogEndpoint["inputs"][number]> | null> = [null, { default: 20 }, { default: 0, maximum: 5 }, { maximum: 50 }, { default: 30, maximum: 25 }, { default: "7" }];
    for (const shape of shapes) {
      const endpoint = { ...perRow(), inputs: shape ? [{ ...perRow().inputs[0], default: null, maximum: null, ...shape }] : [], cost: { ...perRow().cost!, usd: 0.001 } } as CatalogEndpoint;
      expect(storedCostBasis(endpoint).omittedRows).toBe(Math.round(estimateCallUsd(endpoint, {}, catalog) / 0.001));
    }
  });

  it("no provider name in the new code files", () => {
    const providers = new Set(loadTregCatalog().endpoints.map((endpoint) => endpoint.provider).filter((name) => name && name.length >= 3));
    for (const file of ["src/lib/treg/costDrift.ts", "src/lib/treg/actualsReport.ts", "scripts/capabilities/actuals-report.ts"]) {
      const source = readFileSync(path.join(process.cwd(), file), "utf8");
      for (const provider of providers) expect(source, `${file}: ${provider}`).not.toMatch(new RegExp(`\\b${provider.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\.[a-z]`));
    }
  });
});

describe("F4 the sync report survives a $0 price", () => {
  const row = (before: number | null, observed: number | null, state: PriceSyncRow["state"]): PriceSyncRow =>
    ({ id, unit: "record", before, observed, reason: "x", billingBefore: "per_result", billingObserved: "per_result", routedEstimate: null, state });
  const catalog = parseCatalog({ endpoints: [structuredClone(perRow())] }, []);

  it.each([
    [0, 0.0001, "held"], [0.0001, 0, "held"], [0, 0, "same"], [0.0001, 0, "applied"],
  ] as const)("before %s, observed %s (%s)", (before, observed, state) => {
    const text = report(date, [row(before, observed, state)], true, catalog);
    expect(text).toContain(`| ${id} |`);
    expect(text).toContain("## Cost basis drift");
  });
});

describe("F7 actuals vs estimate", () => {
  const call = (endpoint_id: string, cost: number, estimate = 0.01, extra: Partial<ActualCallRow> = {}): ActualCallRow =>
    ({ endpoint_id, status: "ok", cost_usd: cost, estimate_usd: estimate, is_estimate: false, ...extra });

  it("12. p90 above 2× on 3 calls proposes a review", () => {
    const result = actualsReport([call("a.x", 0.025), call("a.x", 0.03), call("a.x", 0.021)]);
    expect(result.endpoints[0]).toMatchObject({ id: "a.x", calls: 3, review: true });
    expect(renderActualsReport(result, "w")).toMatch(/## Proposed cost reviews[^\n]*\n\n- a\.x: p90 3\.00x over 3 calls\./);
  });

  it("one call above 5× proposes a review on its own", () => {
    expect(actualsReport([call("b.x", 0.06)]).endpoints[0]).toMatchObject({ review: true, why: ["one call 6.00x"] });
  });

  it("counter 5: 1.5× or fewer than 3 calls proposes nothing", () => {
    const result = actualsReport([call("c.x", 0.015), call("c.x", 0.015), call("c.x", 0.015), call("d.x", 0.03), call("d.x", 0.03)]);
    expect(result.endpoints.map((e) => e.review)).toEqual([false, false]);
    expect(renderActualsReport(result, "w")).toMatch(/\(p90[^\n]*\n\nNone\./);
  });

  it("estimates, unknown charges, refused or failed calls and calls without an estimate are skipped and counted", () => {
    const result = actualsReport([
      call("e.x", 0.5, 0.01, { is_estimate: true }), call("e.x", 0.5, 0.01, { is_estimate: null }),
      call("e.x", 0.5, 0.01, { status: "refused" }), call("e.x", 0.5, 0.01, { status: "failed" }),
      call("e.x", 0.5, 0), call("e.x", 0.5, 0.01, { estimate_usd: null }), call("e.x", 0, 0.01), call("e.x", "0.02" as unknown as number, "0.01" as unknown as number, { status: "empty" }),
    ]);
    expect(result.skipped).toEqual({ estimate_charge: 1, charge_unknown: 1, not_answered: 2, no_estimate: 2, no_charge: 1 });
    expect(result.endpoints).toEqual([expect.objectContaining({ id: "e.x", calls: 1, p90: 2, review: false })]);
  });
});

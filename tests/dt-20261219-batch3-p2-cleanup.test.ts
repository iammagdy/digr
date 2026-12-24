import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { dearerRateRows, dearerRateSection, driftJson, main, report, withoutWithdrawn } from "../scripts/capabilities/sync-prices";
import { compareCostBasis, dearerRateWithoutCap, liveCostBasis, liveHoldUsd, storedCostBasis } from "../src/lib/treg/costDrift";
import { loadTregPriceBaseline, parseCatalog, type CatalogEndpoint } from "../src/lib/treg/catalog";
import type { CatalogBill } from "../src/lib/treg/billRows";
import { buildPriceSync, type CostDriftRow, type PriceObservation } from "../src/lib/treg/priceSync";
import { priceSyncTuple, type PriceSyncFile } from "../src/lib/treg/priceSyncFile";

// DT-20261219-batch3-p2-cleanup (D-0650): the nightly drift check's P2 fixes. Report only: nothing here moves a price, a bill, a route or a cap.

const id = "test.direct";
const date = "2026-12-19";
const FREE = "not billed on failure (billed on success only)";

const stored = (name = id): CatalogEndpoint => ({
  id: name, kind: "direct", scope: "public", siblings: [],
  inputs: [{ name: "limit", in: "body", type: "integer", required: false, minimum: 1, maximum: 100, default: 25, enum: null, example: null, note: null }],
  cost: { usd: 0.004, unit: "record", per: 1, type: "per_result", failed_or_empty_billed: FREE, settle: null, reported_charge: null },
} as unknown as CatalogEndpoint);

/** TREG's answer that matches the stored basis: 0.1 credit per block of 25 rows, 25 rows reserved by default. */
const live = (cost: Record<string, unknown> = {}, name = id): Record<string, unknown> => ({
  id: name, input: { body: { limit: { type: "integer", min: 1, max: 100, default: 25 } } },
  cost: {
    usd: 0.004, value: 0.1, currency: "credit", per: 25, unit: "record", type: "per_result", failed_or_empty_billed: FREE,
    reserve: { rows: { param: "body.limit", default: { value: 25, source: "docs" }, max: 100 } }, ...cost,
  },
});

const SEND_LESS: CatalogBill = { rows: { path: "limit", default: 25, max: 100 }, block: 25 };
const fileWith = (bill: CatalogBill | null, name = id): PriceSyncFile => bill
  ? { revision: 7, entries: [{ id: name, was: { unit: "record", usd: 0.004 }, now: { unit: "record", usd: 0.004, bill }, since: date, sinceRev: 7 }] }
  : { revision: 7, entries: [] };
const run = (answer: Record<string, unknown>, bill: CatalogBill | null = SEND_LESS) => {
  const result = buildPriceSync(parseCatalog({ endpoints: [structuredClone(stored())] }, []), fileWith(bill), new Map([[id, { kind: "live" as const, endpoint: answer }]]), new Set(), date);
  return { ...result, row: result.drift[0] };
};
const withoutKey = (answer: Record<string, unknown>, key: string): Record<string, unknown> => {
  const copy = structuredClone(answer);
  delete (copy.cost as Record<string, unknown>)[key];
  return copy;
};

describe("P2-3: an absent call_fee is not stated, never 0", () => {
  it("the live basis reads absent, null and an unconvertible fee as undefined; a stated 0 as 0; a stated fee in USD", () => {
    expect(liveCostBasis(live()).hold.callFeeUsd).toBeUndefined();
    expect(liveCostBasis(live({ call_fee: null })).hold.callFeeUsd).toBeUndefined();
    expect(liveCostBasis(live({ call_fee: "0.01" })).hold.callFeeUsd).toBeUndefined();
    expect(liveCostBasis(live({ call_fee: 0 })).hold.callFeeUsd).toBe(0);
    expect(liveCostBasis(live({ currency: "USD", value: 0.1, call_fee: 0.02 })).hold.callFeeUsd).toBe(0.02);
  });

  it("MUST: our bill declares a fee and TREG's answer states none: no fee_changed (it used to fire)", () => {
    const result = run(live(), { ...SEND_LESS, call_fee_usd: 0.01 });
    expect(result.row).toMatchObject({ verdict: "proven_unchanged", reasons: [], unobserved: [] });
  });

  it("COUNTER: a stated fee of 0 against our declared fee is compared as 0 and drifts; the same 0 against no declared fee does not", () => {
    expect(run(live({ call_fee: 0 }), { ...SEND_LESS, call_fee_usd: 0.01 }).row.reasons).toEqual(["fee_changed"]);
    expect(run(live({ call_fee: 0 }), SEND_LESS).row.reasons).toEqual([]);
  });

  it("COUNTER: a changed fee is still fee_changed (stated in USD and in credits), an equal one is not", () => {
    expect(run(live({ currency: "USD", value: 0.1, call_fee: 0.02 }), { ...SEND_LESS, call_fee_usd: 0.01 }).row.reasons).toEqual(["fee_changed"]);
    expect(run(live({ currency: "USD", value: 0.1, call_fee: 0.01 }), { ...SEND_LESS, call_fee_usd: 0.01 }).row.reasons).toEqual([]);
    expect(run(live({ call_fee: 0.01 })).row.reasons).toEqual(["fee_changed"]);
  });

  it("COUNTER: the hold estimate treats an absent fee exactly as before (0): same liveHoldUsd, same hold_above_estimate verdict", () => {
    const bill = { ...SEND_LESS, call_fee_usd: 0.01 };
    const storedBasis = storedCostBasis({ ...stored(), cost: { ...stored().cost!, bill } });
    const absent = liveCostBasis(live());
    const zero = liveCostBasis(live({ call_fee: 0 }));
    expect(liveHoldUsd(storedBasis.hold, absent.hold)).toBe(liveHoldUsd(storedBasis.hold, zero.hold));
    expect(run(live({ worst_case: 0.5 }), null).row.reasons).toEqual(["hold_above_estimate"]);
  });

  it("COUNTER: an absent fee adds no unobserved field and no other reason (compareCostBasis on the stored side with no bill)", () => {
    const result = compareCostBasis(storedCostBasis(stored()), liveCostBasis(live()));
    expect(result.reasons).toEqual([]);
    expect(result.unobserved).toEqual([]);
  });
});

describe("rev-8 P2-4: withdrawn ids are noise in the drift lists", () => {
  const a = "test.alpha";
  const b = "test.beta";
  const catalog = () => parseCatalog({ endpoints: [structuredClone(stored(a)), structuredClone(stored(b))] }, []);
  const withdrawnFile = (...ids: string[]): PriceSyncFile => ({ revision: 9, entries: ids.map((name) => ({ id: name, was: { unit: "record", usd: 0.004 }, withdrawn: true as const, since: "2026-12-03" })) });
  /** Both ids carry the same real drift (a worst-case hold above our estimate). */
  const observed = new Map<string, PriceObservation>([[a, { kind: "live", endpoint: live({ worst_case: 0.5 }, a) }], [b, { kind: "live", endpoint: live({ worst_case: 0.5 }, b) }]]);
  const built = (file: PriceSyncFile) => buildPriceSync(catalog(), file, observed, new Set(), date);

  it("the builder alone still reports the withdrawn id (the noise this step removes)", () => {
    expect(built(withdrawnFile(a)).drift.map((row) => row.id)).toEqual([a, b]);
  });

  it("MUST: a withdrawn id is not in the filtered drift; a live id with real drift is still listed", () => {
    const result = built(withdrawnFile(a));
    const kept = withoutWithdrawn(result.drift, withdrawnFile(a));
    expect(kept.map((row) => [row.id, row.verdict, row.reasons])).toEqual([[b, "drift", ["hold_above_estimate"]]]);
  });

  it("COUNTER: with no withdrawn entry nothing is removed; withdrawing both leaves nothing; rows are returned untouched", () => {
    const result = built({ revision: 9, entries: [] });
    expect(withoutWithdrawn(result.drift, { revision: 9, entries: [] })).toEqual(result.drift);
    expect(withoutWithdrawn(result.drift, withdrawnFile(a, b))).toEqual([]);
  });

  it("COUNTER: an entry that only carries a price (not withdrawn) removes nothing", () => {
    const priced: PriceSyncFile = { revision: 9, entries: [{ id: a, was: { unit: "record", usd: 0.004 }, now: { unit: "record", usd: 0.004 }, since: date }] };
    expect(withoutWithdrawn(built(priced).drift, priced).map((row) => row.id)).toEqual([a, b]);
  });

  it("the price rows and the price file of the run are not touched by the filter (report only)", () => {
    const file = withdrawnFile(a);
    const result = built(file);
    withoutWithdrawn(result.drift, file);
    expect(result.file).toBe(file);
  });
});

describe("report-only flag: a dearer published rate while our bill declares no request_cap_x", () => {
  const cost = (usd: unknown, usdDefault: unknown): Record<string, unknown> => ({ cost: { usd, usd_default: usdDefault } });

  it("MUST: usd above usd_default with no bill, or a bill without request_cap_x, is flagged with both numbers", () => {
    expect(dearerRateWithoutCap(id, cost(0.1196, 0.0299), undefined)).toEqual({ id, usd: 0.1196, usd_default: 0.0299 });
    expect(dearerRateWithoutCap(id, cost(0.1196, 0.0299), null)).toEqual({ id, usd: 0.1196, usd_default: 0.0299 });
    expect(dearerRateWithoutCap(id, cost(0.1196, 0.0299), SEND_LESS)).toMatchObject({ id });
  });

  it("COUNTER: the same answer with a declared request_cap_x (any number) is not flagged", () => {
    expect(dearerRateWithoutCap(id, cost(0.1196, 0.0299), { ...SEND_LESS, request_cap_x: 1.2 })).toBeNull();
    expect(dearerRateWithoutCap(id, cost(0.1196, 0.0299), { request_cap_x: 3 })).toBeNull();
  });

  it.each([
    ["usd equals usd_default", cost(0.0299, 0.0299)],
    ["usd below usd_default", cost(0.01, 0.0299)],
    ["a float-noise difference", cost(0.0299 * (1 + 1e-12), 0.0299)],
    ["no usd_default", { cost: { usd: 0.1 } }],
    ["usd_default null", cost(0.1, null)],
    ["usd_default 0", cost(0.1, 0)],
    ["usd_default as text", cost(0.1, "0.0299")],
    ["usd as text", cost("0.1196", 0.0299)],
    ["no usd", { cost: { usd_default: 0.0299 } }],
    ["NaN and Infinity", cost(Number.POSITIVE_INFINITY, Number.NaN)],
    ["no cost object", {}],
  ])("COUNTER: not flagged when %s", (_name, answer) => {
    expect(dearerRateWithoutCap(id, answer as Record<string, unknown>, undefined)).toBeNull();
  });

  it("the decision reads metadata only: the same numbers give the same answer under any id", () => {
    for (const name of ["a.b", "zz.items.list", "diffbot.companies.search", "x"]) expect(dearerRateWithoutCap(name, cost(0.2, 0.1), undefined)).toEqual({ id: name, usd: 0.2, usd_default: 0.1 });
  });

  const rowsFor = (...ids: string[]): CostDriftRow[] => ids.map((name) => ({ id: name, verdict: "drift", reasons: [], unobserved: [], pinned: false }));
  const dearerLive = (name: string, usd = 0.1196, usdDefault = 0.0299): PriceObservation => ({ kind: "live", endpoint: { id: name, ...cost(usd, usdDefault) } });

  it("dearerRateRows: flags the uncapped entry, skips the capped one (read from the previous price file), skips ids not read live", () => {
    const file: PriceSyncFile = { revision: 9, entries: [{ id: "c.capped", was: { unit: "record", usd: 0.0299 }, now: { unit: "record", usd: 0.0299, bill: { ...SEND_LESS, request_cap_x: 1.2 } }, since: date }] };
    const observations = new Map<string, PriceObservation>([["a.open", dearerLive("a.open")], ["c.capped", dearerLive("c.capped")], ["g.gone", { kind: "gone" }], ["u.unread", { kind: "unverified" }], ["s.same", dearerLive("s.same", 0.03, 0.03)]]);
    const rows = dearerRateRows(rowsFor("a.open", "c.capped", "g.gone", "u.unread", "s.same"), observations, file);
    expect(rows).toEqual([{ id: "a.open", usd: 0.1196, usd_default: 0.0299 }]);
  });

  it("dearerRateRows reads only the rows it is given: a withdrawn id removed from the drift rows is never flagged", () => {
    const file: PriceSyncFile = { revision: 9, entries: [{ id: "w.old", was: { unit: "record", usd: 0.0299 }, withdrawn: true, since: "2026-12-03" }] };
    const observations = new Map<string, PriceObservation>([["w.old", dearerLive("w.old")], ["a.open", dearerLive("a.open")]]);
    const kept = withoutWithdrawn(rowsFor("w.old", "a.open"), file);
    expect(dearerRateRows(kept, observations, file).map((row) => row.id)).toEqual(["a.open"]);
  });

  it("the section lists the flagged ids with both numbers, or says None; the JSON carries the list and the drift counts do not move", () => {
    expect(dearerRateSection([]).join("\n")).toMatch(/## Dearer published rate with no per-request cap \(report only\): 0\n[\s\S]*\nNone\.$/);
    const text = dearerRateSection([{ id: "a.open", usd: 0.1196, usd_default: 0.0299 }]).join("\n");
    expect(text).toContain("(report only): 1");
    expect(text).toContain("- a.open: usd 0.1196, usd_default 0.0299 (4.00x).");
    const result = run(live());
    const plain = driftJson(date, result.rows, true, result.drift);
    const flagged = driftJson(date, result.rows, true, result.drift, [{ id: "a.open", usd: 0.1196, usd_default: 0.0299 }]);
    expect(plain.dearer_no_cap).toEqual([]);
    expect(flagged.dearer_no_cap).toEqual([{ id: "a.open", usd: 0.1196, usd_default: 0.0299 }]);
    expect({ ...flagged, dearer_no_cap: [] }).toEqual(plain);
  });

  it("the report text has the new section after the drift section, and is unchanged when nothing is flagged but the section", () => {
    const baseline = parseCatalog({ endpoints: [structuredClone(stored())] }, []);
    const result = run(live());
    const without = report(date, result.rows, true, baseline, result.drift);
    const flagged = report(date, result.rows, true, baseline, result.drift, [{ id: "a.open", usd: 0.2, usd_default: 0.1 }]);
    expect(without).toContain("## Dearer published rate with no per-request cap (report only): 0");
    expect(flagged.indexOf("## Cost basis drift")).toBeLessThan(flagged.indexOf("## Dearer published rate"));
    expect(flagged.replace(/## Dearer published rate[\s\S]*?(?=\nCOMMANDER merges)/, "")).toBe(without.replace(/## Dearer published rate[\s\S]*?(?=\nCOMMANDER merges)/, ""));
  });

  it("the flag changes no verdict and no price row: the answer with and without usd_default gives the same price file and rows", () => {
    const base = run(live(), null);
    const flagged = run(live({ usd_default: 0.004, usd: 0.004 }), null);
    expect(flagged.file).toEqual(base.file);
    expect(flagged.rows.map((row) => [row.state, row.reason])).toEqual(base.rows.map((row) => [row.state, row.reason]));
  });
});

describe("the whole run (main, offline of the network): withdrawn ids out of the lists, the flag in the report and the JSON", () => {
  const baseline = loadTregPriceBaseline({ dir: path.join(process.cwd(), "data/treg") });
  const WITHDRAWN = "blitzapi.companies.search";
  const OPEN = "blitzapi.people.search";
  const real: PriceSyncFile = JSON.parse(readFileSync(path.join(process.cwd(), "data/treg/price_sync.json"), "utf8"));
  const capped = real.entries.find((entry) => typeof entry.now?.bill?.request_cap_x === "number" && !entry.withdrawn)!;

  it("MUST: only the live ids with real drift are listed; the uncapped dearer one is flagged; the capped one and the withdrawn one are not", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "dt-b3p2-"));
    try {
      for (const name of ["treg_catalog_sellable.json", "treg_write_actions.json"]) symlinkSync(path.join(process.cwd(), "data/treg", name), path.join(dir, name));
      const file: PriceSyncFile = { revision: real.revision, entries: [
        { id: WITHDRAWN, was: priceSyncTuple(baseline.byId.get(WITHDRAWN)!.cost), withdrawn: true as const, since: "2026-12-03" },
        capped,
      ].sort((x, y) => x.id.localeCompare(y.id)) };
      writeFileSync(path.join(dir, "price_sync.json"), JSON.stringify(file));
      const answers: Record<string, unknown> = {};
      for (const name of [WITHDRAWN, OPEN, capped.id]) {
        const cost = baseline.byId.get(name)!.cost!;
        answers[name] = { endpoint: { id: name, input: {}, cost: { type: "per_call", unit: "call", per: 1, usd: 0.1196, usd_default: 0.0299, ...(name === capped.id ? { reported_charge: { path: "costUsd", unit: "usd" } } : {}), failed_or_empty_billed: cost.failed_or_empty_billed } } };
      }
      const out = path.join(dir, "report.md");
      const json = path.join(dir, "report.json");
      const fetched: string[] = [];
      await expect(main(["--dir", dir, "--date", date, "--scope", [WITHDRAWN, OPEN, capped.id].join(","), "--out", out, "--json", json], async (url) => {
        fetched.push(url);
        const name = decodeURIComponent(url.split("/").pop()!);
        return { ok: true, status: 200, text: url.endsWith("/meta") ? '{"treg_version":"test"}' : JSON.stringify(answers[name]) };
      })).resolves.toBe(0);
      const data = JSON.parse(readFileSync(json, "utf8"));
      // DT-20261224-drift-noise (D-0812): the capped id answers a live-only reported_charge, which is now "not stated" (incomplete), no longer a drift reason; the dearer-rate list still reads it and skips it by its cap
      expect(data.drift.map((row: { id: string }) => row.id)).toEqual([OPEN]);
      expect(data.incomplete.map((row: { id: string }) => row.id)).toEqual([capped.id]);
      expect(data.incomplete[0].reasons).toEqual([]);
      expect(data.incomplete[0].unobserved).toContain("reported_charge");
      expect(data.dearer_no_cap).toEqual([{ id: OPEN, usd: 0.1196, usd_default: 0.0299 }]);
      expect(data.counts.drift).toBe(1);
      expect(data.counts.incomplete).toBe(1);
      const text = readFileSync(out, "utf8");
      expect(text).toContain("## Dearer published rate with no per-request cap (report only): 1");
      expect(text).toContain(`- ${OPEN}: usd 0.1196, usd_default 0.0299 (4.00x).`);
      expect(text).not.toMatch(new RegExp(`### Drift[\\s\\S]*- ${WITHDRAWN}[^\\n]*:`));
      // report only: the price file is the one we wrote, byte for byte
      expect(readFileSync(path.join(dir, "price_sync.json"), "utf8")).toBe(JSON.stringify(file));
      expect(fetched.every((url) => url.startsWith("https://treg.to/"))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the doc lines", () => {
  const doc = (name: string) => readFileSync(path.join(process.cwd(), "docs/diger-team", name), "utf8");

  it("the price-holds doc says the website model-planner path is out of scope of that task", () => {
    const text = doc("DT-20261218-treg-price-holds.md");
    expect(text).toMatch(/website model-planner path[^\n]*stageCall[^\n]*executeTregCall[^\n]*out of scope/i);
  });

  it("the drift-nightly doc covers the four changes and the new doc exists", () => {
    const text = doc("DT-20261218-treg-drift-nightly.md");
    for (const needle of ["not stated", "withdrawn", "request_cap_x", "line 2", "exit code"]) expect(text.toLowerCase(), needle).toContain(needle);
    expect(doc("DT-20261219-batch3-p2-cleanup.md")).toContain("DT-20261219-batch3-p2-cleanup");
  });
});

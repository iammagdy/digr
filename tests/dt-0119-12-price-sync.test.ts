import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { isSellable, loadTregCatalog, loadTregPriceBaseline, parseCatalog, type CatalogEndpoint, type TregCatalog, PINNED_PRICE_IDS } from "../src/lib/treg/catalog";
import { applyPriceSync, type PriceSyncEntry, type PriceSyncFile } from "../src/lib/treg/priceSyncFile";
import { buildPriceSync, type PriceObservation } from "../src/lib/treg/priceSync";
import { main, observePrice, priceSyncRevisionMatches } from "../scripts/capabilities/sync-prices";
import { CATALOG_PRICE_REV } from "../src/lib/treg/priceRev";
import { catalogWithoutRev19, undoRev19 } from "./helpers/rev19";

const root = process.cwd();
const catalogDir = path.join(root, "data/treg");
const empty: PriceSyncFile = { revision: 1, entries: [] };
const id = "test.direct";
const stored = { id, kind: "direct", scope: "public", inputs: [], siblings: [], cost: { usd: 0.000495, unit: "record", per: 1, type: "per_result" } } as unknown as CatalogEndpoint;
const live = { id, cost: { ...stored.cost, usd: 0.001 }, input: {} };
const date = "2026-11-20";
const baseline = () => parseCatalog({ endpoints: [structuredClone(stored)] }, []);
const build = (previous: PriceSyncFile, observations: Record<string, PriceObservation>) =>
  buildPriceSync(baseline(), previous, new Map(Object.entries(observations)), new Set(), date);

it.each([
  [0.001, "apply"],
  [0.001485, "apply"],
  [0.0002475, "apply"],
  [0.000495, "same"],
  [0.001485001, "rise_over_bound"],
  [0.000247499, "fall_over_bound"],
  [null, "price_invalid"],
  [0, "price_invalid"],
  [-1, "price_invalid"],
  [Number.NaN, "price_invalid"],
  [Number.POSITIVE_INFINITY, "price_invalid"],
  [0.0000000001, "price_invalid"],
  [1000.1, "price_invalid"],
  ["0.001", "price_invalid"],
])("uses validated nano-dollar values for %s (%s)", (usd, reason) => {
  const { rows, file } = build(empty, { [id]: { kind: "live", endpoint: { ...live, cost: { ...live.cost, usd } } } });
  expect(rows[0].reason).toBe(reason);
  expect(file.entries).toHaveLength(reason === "apply" ? 1 : 0);
});

it("holds incomplete, differently billed, and differently limited inputs before applying a drop", () => {
  const base = baseline();
  base.endpoints[0].inputs = [
    { name: "size", minimum: null, maximum: null, default: null, enum: null, note: "1 to 50", in: "body" },
    { name: "mode", minimum: null, maximum: null, default: "normal", enum: ["normal"], note: null, in: "body" },
  ] as CatalogEndpoint["inputs"];
  const complete = { ...live, input: { body: { size: { note: "1 to 50" }, mode: { default: "normal", enum: ["normal"] } } }, cost: { ...live.cost, usd: 0.0003 } };
  const read = (endpoint: Record<string, unknown>) => buildPriceSync(base, empty, new Map([[id, { kind: "live", endpoint }]]), new Set(), date).rows[0].reason;
  expect(read(complete)).toBe("apply");
  expect(read({ ...complete, cost: { ...complete.cost, per: undefined } })).toBe("basis_unproven");
  expect(read({ ...complete, cost: { ...complete.cost, unit: undefined } })).toBe("basis_unproven");
  expect(read({ ...complete, cost: { ...complete.cost, type: "per_success" } })).toBe("billing_label_changed");
  expect(read({ ...complete, input: { body: { ...complete.input.body, size: { note: "1 to 60" } } } })).toBe("size_note_changed");
  expect(read({ ...complete, input: { body: { ...complete.input.body, mode: { default: "normal" } } } })).toBe("input_limits_changed");
});

it("keeps previous corrections against the immutable baseline and records verified returns", () => {
  const first = build(empty, { [id]: { kind: "live", endpoint: live } }).file;
  const higher = { ...live, cost: { ...live.cost, usd: 0.0012 } };
  const second = build(first, { [id]: { kind: "live", endpoint: higher } }).file;
  expect(second.entries).toHaveLength(1);
  expect(second.entries[0].was.usd).toBe(0.000495);
  const cold = baseline();
  applyPriceSync(cold, second, new Set());
  expect(cold.byId.get(id)?.cost?.usd).toBe(0.0012);
  expect(build(first, {}).file).toEqual(first);
  expect(build(first, { [id]: { kind: "unverified" } }).file).toEqual(first);
  expect(build(first, { [id]: { kind: "live", endpoint: { ...live, cost: { ...live.cost, per: null } } } }).file).toEqual(first);
  const gone = build(first, { [id]: { kind: "gone" } }).file;
  const withdrawn = baseline();
  applyPriceSync(withdrawn, gone, new Set());
  expect(isSellable(id, withdrawn)).toBe(false);
  expect(build(gone, { [id]: { kind: "unverified" } }).file).toEqual(gone);
  const reverted = build(gone, { [id]: { kind: "live", endpoint: { ...live, cost: { ...live.cost, usd: 0.0005 } } } }).file;
  const restored = build(reverted, { [id]: { kind: "live", endpoint: { ...live, cost: stored.cost } } }).file;
  const restoredCatalog = baseline();
  applyPriceSync(restoredCatalog, restored, new Set());
  expect(isSellable(id, restoredCatalog)).toBe(true);
  expect(restoredCatalog.byId.get(id)?.cost?.usd).toBe(0.000495);
  expect(restored.entries.map((entry) => entry.id)).toEqual([id]);
});

it("never writes a routed price or a direct adjustment that would move a routed estimate", () => {
  const routed = { ...stored, id: "test.route", kind: "routed", siblings: [id], cost: { ...stored.cost!, usd: 0.0008 } };
  const base = parseCatalog({ endpoints: [structuredClone(stored), routed] }, []);
  const decisions = buildPriceSync(base, empty, new Map([
    [routed.id, { kind: "live", endpoint: { ...live, id: routed.id } }],
    [id, { kind: "live", endpoint: live }],
  ]), new Set(), date);
  expect(decisions.rows.map((row) => row.reason)).toEqual(["routed_sibling_changes_estimate", "routed_report_only"]);
  expect(decisions.file.entries).toEqual([]);
  const harmless = buildPriceSync(base, empty, new Map([[id, { kind: "live", endpoint: { ...live, cost: { ...live.cost, usd: 0.0006 } } }]]), new Set(), date);
  expect(harmless.file.entries.map((entry) => entry.id)).toEqual([id]);
});

it.each([
  [{ ok: true, status: 404, text: '{"detail":{"error":"Unknown endpoint test.direct"}}' }, "gone"],
  [{ ok: true, status: 404, text: '{"detail":{"error":"Not found"}}' }, "unverified"],
  [{ ok: true, status: 503, text: '{"detail":{"error":"Unknown endpoint test.direct"}}' }, "unverified"],
  [{ ok: false, error: "timed out" }, "unverified"],
] as const)("distinguishes an explicit removal from an outage (%j)", (response, kind) => {
  expect(observePrice(id, response).kind).toBe(kind);
});

it("holds the saved response with absent per, even though its USD is within band", () => {
  const id = "sixtyfour.people.search";
  const payload = JSON.parse(readFileSync(`tests/fixtures/dt-0119-12/${id}.json`, "utf8"));
  const result = buildPriceSync(loadTregPriceBaseline(), empty, new Map([[id, { kind: "live", endpoint: payload.endpoint }]]), new Set(), date);
  expect(result.rows[0].reason).toBe("basis_unproven");
  expect(result.file.entries).toEqual([]);
});

it("refuses a mismatched revision even when the candidate's bytes are rehashed", () => {
  const data = readFileSync(path.join(catalogDir, "price_sync.json"));
  expect(priceSyncRevisionMatches(data)).toBe(true);
  expect(priceSyncRevisionMatches(Buffer.concat([data, Buffer.from("\n")]))).toBe(false);
  expect(priceSyncRevisionMatches(data, CATALOG_PRICE_REV + 1)).toBe(false);
});

it("allows an archived price in a dry report but rejects applying it over a newer rate", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "dt12-price-replay-"));
  try {
    const data = path.join(dir, "data/treg");
    const registry = path.join(dir, "data/capabilities/registry.json");
    const overlay = path.join(data, "price_sync.json");
    mkdirSync(data, { recursive: true });
    mkdirSync(path.dirname(registry), { recursive: true });
    for (const name of ["treg_catalog_sellable.json", "treg_write_actions.json"]) {
      symlinkSync(path.join(catalogDir, name), path.join(data, name));
    }
    const endpointId = "blitzapi.companies.search";
    const newer: PriceSyncFile = { revision: 3, entries: [{
      id: endpointId,
      was: { unit: "record", usd: 0.000495 },
      now: { unit: "record", usd: 0.0012 },
      since: "2026-11-23",
    }] };
    writeFileSync(overlay, JSON.stringify(newer));
    copyFileSync(path.join(root, "data/capabilities/registry.json"), registry);
    const overlayBefore = readFileSync(overlay);
    const registryBefore = readFileSync(registry);
    const args = [
      "--import", "tsx", "scripts/capabilities/sync-prices.ts",
      "--dir", data, "--scope", endpointId, "--date", "2026-11-27",
      "--offline", "tests/fixtures/dt-0119-12",
    ];

    const dryRun = spawnSync(process.execPath, args, { encoding: "utf8", timeout: 30_000 });
    expect(dryRun.status).toBe(0);
    expect(dryRun.stdout).toContain("0.0012 → 0.001");
    expect(readFileSync(overlay)).toEqual(overlayBefore);
    expect(readFileSync(registry)).toEqual(registryBefore);

    const rejected = spawnSync(process.execPath, [...args, "--apply"], { encoding: "utf8", timeout: 30_000 });
    expect({
      rejected: rejected.status === 1,
      clearError: /--offline.*--apply/.test(rejected.stderr),
      overlayUnchanged: readFileSync(overlay).equals(overlayBefore),
      registryUnchanged: readFileSync(registry).equals(registryBefore),
    }).toEqual({ rejected: true, clearError: true, overlayUnchanged: true, registryUnchanged: true });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("checks the full file in a fresh process and preserves corrupt target bytes on apply", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "dt12-price-sync-"));
  try {
    for (const name of ["treg_catalog_sellable.json", "treg_write_actions.json"]) symlinkSync(path.join(catalogDir, name), path.join(dir, name));
    const target = path.join(dir, "price_sync.json");
    const endpointId = "blitzapi.companies.search";
    const observation = readFileSync(`tests/fixtures/dt-0119-12/${endpointId}.json`, "utf8");
    writeFileSync(target, JSON.stringify(empty));
    await expect(main([
      "--dir", dir, "--date", date, "--scope", endpointId, "--apply", "--out", path.join(dir, "report.md"),
    ], async (url) => ({
      ok: true, status: 200, text: url.endsWith("/meta") ? '{"treg_version":"test"}' : observation,
    }))).resolves.toBe(0);
    const first: PriceSyncFile = JSON.parse(readFileSync(target, "utf8"));
    expect(first.revision).toBe(2);
    const child = spawnSync(process.execPath, ["--import", "tsx", "scripts/capabilities/check-price-sync.ts", dir], { encoding: "utf8" });
    expect(child.stderr).toBe("");
    expect(child.status).toBe(0);
    expect(loadTregCatalog({ dir, syncFile: target }).byId.get(endpointId)?.cost?.usd).toBe(0.001);
    const corrupt = JSON.stringify({ ...first, entries: [{ ...first.entries[0], now: { unit: "record", usd: 1e-12 } }] });
    writeFileSync(target, corrupt);
    const rejected = spawnSync(process.execPath, ["--import", "tsx", "scripts/capabilities/check-price-sync.ts", dir], { encoding: "utf8" });
    expect(rejected.status).not.toBe(0);
    await expect(main(["--dir", dir, "--date", date, "--apply"], async () => { throw new Error("unexpected fetch"); })).rejects.toThrow(/invalid price sync/);
    expect(readFileSync(target, "utf8")).toBe(corrupt);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});


it("only the proven fixture rates change and all other catalog fields are retained", () => {
  const fixtureDir = "tests/fixtures/dt-0119-12";
  const observations = new Map<string, PriceObservation>();
  for (const file of readdirSync(fixtureDir).filter((name) => name.endsWith(".json"))) {
    const id = file.slice(0, -5);
    observations.set(id, observePrice(id, { ok: true, status: 200, text: readFileSync(path.join(fixtureDir, file), "utf8") }));
  }
  const before = loadTregPriceBaseline();
  const { file, rows } = buildPriceSync(before, empty, observations, PINNED_PRICE_IDS, date);
  expect(rows.map((row) => row.reason)).toEqual([
    "apply", "apply", "apply", "apply",
    "size_note_changed", "size_note_changed", "size_note_changed", "input_added",
    // DT-20261212-r6-oldpath (amendment 1): the three sixtyfour fixture rows are declared corrections now, so the sync holds them as pinned (it never overwrites a reviewed price)
    "pinned_by_review", "pinned_by_review", "pinned_by_review",
  ]);
  // DT-20261203-treg-ce-v2 (D-0427): the withdrawals change no rate, so the revision stays (no re-quote); the fixture-proven rate entries stay exactly the ones on disk
  const onDisk = JSON.parse(readFileSync(path.join(catalogDir, "price_sync.json"), "utf8")) as { revision: number; entries: Array<{ withdrawn?: true; since: string }> };
  // DT-20261208-crawl4ai-fix: revision 3 comes from the declared web.crawl correction (catalog.ts), not from a sync: the fixture sync still rebuilds revision 2's entries, and only the revision moved
  expect(onDisk.revision).toBe(20); // DT-20270101-PRICE-REV20 CHANGED: revision 20, +15 entries (stamp and count only for this assertion). Earlier: DT-20261230-TREG-DRIFT CHANGED: revision 19, +21 entries (stamp and count only for this assertion); earlier: DT-20261229-PRICE-REV18 CHANGED (D-0982): revision 18, +25 entries (stamp and count only for this assertion); OPS-TREG-price-rev17 (D-0838): revision 17 (stamp only for this assertion); // OPS-TREG-price-rev16 (D-0810): revision 16 (4 price_sync entries sinceRev 16 + 3 limadata declared corrections sinceRev 16; stamp only for this assertion); // OPS-TREG-price-rev15 (D-0796): revision 15 (22 DFS per_result entries rewritten to a per-record price with a call fee, sinceRev 15; stamp only for this assertion); // OPS-TREG-price-rev14 (PART 2, D-0788): revision 14 (Akta cap-only, DFS serp organic 0.004, 3 leadsforge ids priced; DFS + leadsforge sinceRev 14, stamp only for this assertion); OPS-TREG-price-rev13 (A1, D-0781): revision 13 (7 Findymail finder rows, sinceRev 13; the employees price moved by the declared correction, sinceRev 13); OPS-TREG-price-rev12: revision 12 (13 TREG price rises, 2 hold ids, 2 SpyFu row maxima, all sinceRev 12); OPS-TREG-cloro-reprice: revision 11 (5 Cloro prices lose TREG's sync surcharge, sinceRev 11); DT-20261219-treg-undercharge-sweep: revision 10 (D-0651: 113 TREG price rows with sinceRev 10, 622 cap-only rows with no price move); DT-20261219-diffbot-facet-cap: revision 9 (2 diffbot search caps, sinceRev 9); DT-20261218-treg-rev8-holds: revision 8 (3 TREG row bills with sinceRev 8: icypeas x2, leadsforge phone bulk); DT-20261218-treg-price-holds: revision 7 (D-0649: 47 TREG billing entries with sinceRev 7, the crawl minimum per call); DT-20261216-treg-repricing: revision 6 (44 crawl4ai prices rose to TREG's live price); DT-20261212-r6-oldpath: the declared sixtyfour credit correction ($0.30/credit, 12 rows) was 4; DT-20261212-catalog-cost-drift PR-2: the declared aiark/tomba/anyapi corrections are 5
  // DT-20261216-treg-repricing: the revision-6 entries (dated from 2026-12-16) were reviewed by hand from TREG's live pages, not built from these fixtures
  // DT-20261219-treg-undercharge-sweep (revision 10): 4 of these fixture-proven entries changed at revision 10 (3 blitzapi rows re-priced with sinceRev 10, blitzapi.companies.enrich gained a cap-only bill); the fixture sync is compared with the revision-9 bytes (tests/fixtures/treg-price-sync-rev9.json, origin/main's file; tests/dt-20261219-treg-undercharge-sweep.test.ts proves the file on disk is those bytes plus the listed revision-10 changes only)
  const rev9 = JSON.parse(readFileSync(path.join(process.cwd(), "tests/fixtures/treg-price-sync-rev9.json"), "utf8")) as typeof onDisk;
  expect(file).toEqual({ revision: 2, entries: rev9.entries.filter((entry) => !entry.withdrawn && entry.since < "2026-12-16") });

  // DT-20261216-treg-repricing: the hand-reviewed revision-6 rates are on disk too, so they are the other prices the loader may change
  // DT-20261230-TREG-DRIFT CHANGED: from here on the file and the catalog are read with revision 19 undone, so the old 6 holds and 787 bills stay pinned
  const reviewed = (undoRev19(onDisk.entries as unknown as Array<{ id: string }>) as unknown as Array<{ id: string; since: string; now?: { usd: number; hold_usd?: number } }>).filter((entry) => entry.since >= "2026-12-16");
  const rates = new Map([...file.entries, ...reviewed].map((entry) => [entry.id, entry.now?.usd]));
  // DT-20261216-treg-hold-header: the loader now also applies TREG's published per-call hold (3 revision-6 entries); nothing else moves
  const holds = new Map(reviewed.filter((entry) => entry.now?.hold_usd !== undefined).map((entry) => [entry.id, entry.now!.hold_usd!]));
  expect([...holds.keys()].sort()).toEqual(["anyapi.tiktok.video_transcript_full", "crawl4ai.web.extract.batch", "crawl4ai.web.extract.structured", "dataforseo.x.ai-optimization-chat-gpt-llm-responses-live", "dataforseo.x.dataforseo-labs-google-keywords-for-app-live", "openrouter.ai-judge.decide"] /* OPS-TREG-price-rev12 (revision 12): + the transcript hold 0.095 and the keywords-for-app hold 0.132 (both hold-only: no price moves) */); // DT-20261219-treg-undercharge-sweep: + the dataforseo ai-optimization row (revision 10, TREG's reported bill as its hold)
  // DT-20261218-treg-price-holds (revision 7, D-0649): the 47 sinceRev-7 entries also carry TREG's bill (rows, block, call fee) and may move a per-call price to per-record
  const billed = new Map((undoRev19(onDisk.entries as unknown as Array<{ id: string }>) as unknown as Array<{ id: string; sinceRev?: number; now?: { unit: string; bill?: unknown } }>).filter((entry) => entry.now?.bill !== undefined).map((entry) => [entry.id, entry.now!]));
  expect(billed.size).toBe(787); // OPS-TREG-price-rev14 (PART 2, D-0788): + 4 new entries that carry the cap-only bill (Akta, 3 leadsforge; 783 -> 787; the DFS serp organic entry was billed already); OPS-TREG-price-rev13 (A1, D-0781): + 5 new Findymail entries that carry the cap-only bill (778 -> 783; the 2 others were already billed); DT-20261219-treg-undercharge-sweep: every entry with a bill: 49 of sinceRev 7-9 (6 of them now also carry a B2 cap), 113 of revision 10, 616 cap-only B2 entries (615 new, 1 merged into blitzapi.companies.enrich); before, the filter was the 50 entries of sinceRev 7-9 (one revision-7 row has no bill) // DT-20261219-diffbot-facet-cap: revision 9 (2 diffbot search caps, sinceRev 9): the 2 diffbot search entries move from sinceRev 7 to 9 (still billed, so the count stays 50); DT-20261218-treg-rev8-holds (revision 8): + 3 sinceRev-8 entries that add only a bill (unit and price as before)
  const assertOnlyProvenPricesChanged = (catalog: TregCatalog) => {
    for (const stored of before.endpoints) {
      const usd = rates.get(stored.id);
      const hold = holds.get(stored.id);
      const bill = billed.get(stored.id);
      const expected = usd === undefined ? stored : { ...stored, cost: { ...stored.cost, usd, ...(hold !== undefined ? { hold_usd: hold } : {}), ...(bill ? { unit: bill.unit, ...(bill.bill ? { bill: bill.bill } : {}) } : {}) } };
      assert.deepEqual(catalog.byId.get(stored.id), expected, stored.id);
    }
  };
  assertOnlyProvenPricesChanged(catalogWithoutRev19({ keepLimitInputs: true })); // the baseline carries today's overlay, so only price_sync.json is undone
  const control = before.endpoints.find((endpoint) => !rates.has(endpoint.id) && endpoint.cost?.usd)!;
  const mutant = catalogWithoutRev19({ keepLimitInputs: true });
  const observed = mutant.byId.get(control.id)!;
  observed.cost = { ...observed.cost!, usd: observed.cost!.usd! + 0.000001 };
  expect(() => assertOnlyProvenPricesChanged(mutant)).toThrow(control.id);
});

it("rejects invalid anchors, foreign units, and duplicate or pinned entries before changing the catalog", () => {
  const valid = { id, was: { unit: "record", usd: 0.000495 }, now: { unit: "record", usd: 0.001 }, since: date };
  const cases: Array<{ entries: PriceSyncEntry[]; pinned?: Set<string> }> = [
    { entries: [{ ...valid, was: { ...valid.was, usd: 0.0005 } }] },
    // DT-20261219-treg-undercharge-sweep C5 (iii'): per-record -> per-call is valid at the same price or higher with no rows (record 0.000495 -> page 0.001 is accepted now); a CHEAPER per-call price and a foreign unit are still refused
    { entries: [{ ...valid, now: { ...valid.now, unit: "page", usd: 0.0004 } }] },
    { entries: [{ ...valid, now: { ...valid.now, unit: "credit" } }] },
    { entries: [valid, valid] },
    { entries: [valid], pinned: new Set([id]) },
  ];
  for (const { entries, pinned } of cases) {
    const cold = baseline();
    expect(() => applyPriceSync(cold, { revision: 2, entries }, pinned ?? new Set())).toThrow(/invalid price sync/);
    expect(cold.byId.get(id)?.cost?.usd).toBe(0.000495);
  }
});

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, mkdtempSync, openSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { estimateCallUsd } from "../../agent/src/gateway";
import { TOOL_CARDS } from "../../src/lib/agentMission/foundation/toolCards";
import { B2B_CARDS } from "../../src/lib/agentMission/stage3/b2bCards";
import { callMoneyCapUsd } from "../../src/lib/server/callBudget";
import { unitPricePointsFromCost } from "../../src/lib/recordPricing";
import { blockedEndpointReason } from "../../src/lib/treg/blockList";
import { loadTregPriceBaseline, PINNED_PRICE_IDS, type TregCatalog } from "../../src/lib/treg/catalog";
import { buildPriceSync, type CostDriftRow, type PriceObservation, type PriceSyncRow } from "../../src/lib/treg/priceSync";
import { validatePriceSyncFile, type PriceSyncFile } from "../../src/lib/treg/priceSyncFile";
import { dearerRateWithoutCap, type DearerRateRow } from "../../src/lib/treg/costDrift";
import { CATALOG_PRICE_REV, PRICE_SYNC_SHA256 } from "../../src/lib/treg/priceRev";
import { createLiveFetcher, metadataUrls, type Fetched, type Fetcher } from "./sync-providers";
import { resolveTool } from "../../src/lib/treg/publishedNames";
import publishedNames from "../../data/treg/published_names.json";

type Declared = Readonly<Record<string, string>>;

const root = fileURLToPath(new URL("../../", import.meta.url));
const hash = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const parse = (text: string) => {
  try { return JSON.parse(text); } catch { return null; }
};

export function priceSyncRevisionMatches(bytes: Buffer, revision = CATALOG_PRICE_REV, digest = PRICE_SYNC_SHA256): boolean {
  return parse(bytes.toString("utf8"))?.revision === revision && hash(bytes) === digest;
}

export function observePrice(id: string, response: Fetched): PriceObservation {
  if (!response.ok) return { kind: "unverified" };
  const body = parse(response.text);
  if (response.status === 200 && body?.endpoint?.id === id) return { kind: "live", endpoint: body.endpoint };
  if (response.status === 404 && typeof body?.detail?.error === "string" && /^unknown endpoint\b/i.test(body.detail.error)) return { kind: "gone" };
  return { kind: "unverified" };
}

async function savedObservations(dir: string, ids: string[], catalog: TregCatalog, declared: Declared): Promise<Map<string, PriceObservation>> {
  const sums = new Map(readFileSync(path.join(dir, "SHA256SUMS"), "utf8").trim().split(/\r?\n/).map((line) => {
    const [digest, file] = line.split(/\s+/);
    return [file, digest];
  }));
  const get = async (id: string): Promise<Fetched> => {
    if (!/^[A-Za-z0-9._-]+$/.test(id)) throw new Error(`invalid fixture id: ${id}`);
    const name = `${id}.json`;
    if (!sums.has(name)) return { ok: false, error: "no stored answer" };
    const bytes = readFileSync(path.join(dir, name));
    if (hash(bytes) !== sums.get(name)) throw new Error(`checksum mismatch for ${name}`);
    return { ok: true, status: 200, text: bytes.toString("utf8") };
  };
  const observations = new Map<string, PriceObservation>();
  for (const id of ids) observations.set(id, await resolveTool(catalog.byId.get(id)!, get, declared));
  return observations;
}

async function liveObservations(ids: string[], fetchText: Fetcher, catalog: TregCatalog, declared: Declared) {
  const meta = await fetchText(metadataUrls.tregMeta);
  const document = meta.ok && meta.status === 200 ? parse(meta.text) : null;
  if (!document || typeof document !== "object" || Array.isArray(document) || Object.keys(document).length === 0) {
    return { healthy: false, observations: new Map<string, PriceObservation>(ids.map((id) => [id, { kind: "unverified" }])) };
  }
  const observations = new Map<string, PriceObservation>();
  for (let i = 0; i < ids.length; i += 5) {
    await Promise.all(ids.slice(i, i + 5).map(async (id) => observations.set(id, await resolveTool(catalog.byId.get(id)!, (name) => fetchText(metadataUrls.tregEndpoint(name)), declared))));
  }
  const results = [...observations.values()];
  const gone = results.filter((observation) => observation.kind === "gone").length;
  const massNotFound = gone > Math.max(5, Math.floor(ids.length * 0.2)) || (gone > 1 && gone === ids.length);
  if (massNotFound) {
    for (const [id, observation] of observations) if (observation.kind === "gone") observations.set(id, { kind: "unverified" });
  }
  const healthy = !massNotFound && results.filter((observation) => observation.kind === "unverified").length <= ids.length * 0.2;
  return { healthy, observations };
}

function writeChecked(dir: string, target: string, previous: Buffer, next: Buffer) {
  const candidateDir = mkdtempSync(path.join(dir, ".price-sync-"));
  try {
    for (const name of ["treg_catalog_sellable.json", "treg_write_actions.json"]) symlinkSync(path.join(dir, name), path.join(candidateDir, name));
    const candidate = path.join(candidateDir, "price_sync.json");
    writeFileSync(candidate, next);
    const child = spawnSync(process.execPath, ["--import", "tsx", "scripts/capabilities/check-price-sync.ts", candidateDir], {
      cwd: root, encoding: "utf8", timeout: 30_000,
    });
    if (child.status !== 0) throw new Error(`cold catalog check failed: ${child.error?.message ?? child.stderr.trim()}`);
    const lock = `${target}.lock`;
    const descriptor = openSync(lock, "wx");
    try {
      if (!readFileSync(target).equals(previous)) throw new Error("the price file changed during review; rerun sync");
      renameSync(candidate, target);
    } finally {
      closeSync(descriptor);
      rmSync(lock);
    }
  } finally {
    rmSync(candidateDir, { recursive: true, force: true });
  }
}

/** DT-20261212-catalog-cost-drift F2: the three drift lists, report only. An incomplete row is never counted as unchanged. */
export function driftSection(drift: readonly CostDriftRow[]): string[] {
  const list = (verdict: CostDriftRow["verdict"], line: (row: CostDriftRow) => string) => {
    const matching = drift.filter((row) => row.verdict === verdict);
    return matching.length ? matching.map(line) : ["None."];
  };
  const pinned = (row: CostDriftRow) => row.pinned ? " (declared price)" : "";
  return [
    "", `## Cost basis drift (report only): ${drift.filter((row) => row.verdict === "drift").length} drift, ${drift.filter((row) => row.verdict === "proven_unchanged").length} proven unchanged, ${drift.filter((row) => row.verdict === "incomplete").length} incomplete`, "",
    "### Drift: the stored basis no longer describes the billing. Review before any quote relies on it.", "",
    ...list("drift", (row) => `- ${row.id}${pinned(row)}: ${row.reasons.join(", ")}${row.unobserved.length ? `; not stated: ${row.unobserved.join(", ")}` : ""}.`),
    "", "### Proven unchanged", "",
    ...list("proven_unchanged", (row) => `- ${row.id}${pinned(row)}`),
    "", "### Incomplete: a compared field is not stated on one side (not counted as unchanged)", "",
    ...list("incomplete", (row) => `- ${row.id}${pinned(row)}: not stated: ${row.unobserved.join(", ")}.`),
  ];
}

/** A tool our policy blocks is never called, so nothing is held for it: its hold_above_estimate is noise. Other reasons stay. */
export function withoutBlockedHold(drift: readonly CostDriftRow[], catalog: TregCatalog): CostDriftRow[] {
  return drift.map((row) => {
    if (!row.reasons.includes("hold_above_estimate") || !blockedEndpointReason(row.id, catalog.byId.get(row.id)?.scope ?? null)) return row;
    const reasons = row.reasons.filter((r) => r !== "hold_above_estimate");
    return { ...row, reasons, verdict: reasons.length ? "drift" : row.unobserved.length ? "incomplete" : "proven_unchanged" };
  });
}

/** DT-20261219-batch3-p2-cleanup (rev-8 G2 P2-4): a withdrawn (retired) id is not sold, so a drift row for it is noise. Rows of the other ids are returned untouched. */
export function withoutWithdrawn(drift: readonly CostDriftRow[], file: PriceSyncFile): CostDriftRow[] {
  const withdrawn = new Set(file.entries.filter((entry) => entry.withdrawn === true).map((entry) => entry.id));
  return drift.filter((row) => !withdrawn.has(row.id));
}

/** DT-20261219-batch3-p2-cleanup: the compared live entries (the drift rows) whose published `usd` is above `usd_default` while the effective price-sync bill declares no `request_cap_x`. Report only. */
export function dearerRateRows(drift: readonly CostDriftRow[], observations: ReadonlyMap<string, PriceObservation>, file: PriceSyncFile): DearerRateRow[] {
  const bills = new Map(file.entries.map((entry) => [entry.id, entry.now?.bill]));
  return drift.flatMap((row) => {
    const seen = observations.get(row.id);
    const hit = seen?.kind === "live" ? dearerRateWithoutCap(row.id, seen.endpoint, bills.get(row.id)) : null;
    return hit ? [hit] : [];
  });
}

export function dearerRateSection(rows: readonly DearerRateRow[]): string[] {
  return [
    "", `## Dearer published rate with no per-request cap (report only): ${rows.length}`, "",
    "A live entry whose published `usd` is above its `usd_default`, while our bill declares no `request_cap_x`: TREG can hold the dearer rate on a request we price at the default. Not counted as drift.", "",
    ...(rows.length ? rows.map((row) => `- ${row.id}: usd ${row.usd}, usd_default ${row.usd_default} (${(row.usd / row.usd_default).toFixed(2)}x).`) : ["None."]),
  ];
}

/** DT-20261229-nightly-drift-names: what was really looked at, counted from the answers (a report-only row never hides an unread tool). */
export function coverageOf(observations: ReadonlyMap<string, PriceObservation>, ours: ReadonlyMap<string, { path?: unknown }>) {
  const seen = [...observations].sort(([a], [b]) => a.localeCompare(b));
  return {
    checked: seen.length,
    read: seen.filter(([, o]) => o.kind === "live").length,
    published: seen.filter(([, o]) => o.kind === "live" && o.publishedAs !== undefined).length,
    gone: seen.filter(([, o]) => o.kind === "gone").length,
    retired: seen.filter(([, o]) => o.kind === "live" && o.endpoint.status === "retired").map(([id]) => id),
    // accepted as before (our own id answered); counted so a changed path is visible
    otherPath: seen.filter(([id, o]) => o.kind === "live" && o.publishedAs === undefined && typeof o.endpoint.path === "string" && o.endpoint.path !== ours.get(id)?.path).length,
    unverified: seen.filter(([, o]) => o.kind === "unverified").map(([id]) => id),
    renamed: seen.flatMap(([id, o]) => o.kind === "unverified" && o.renamed ? [{ id, ...o.renamed }] : []),
  };
}
export type Coverage = ReturnType<typeof coverageOf>;

export function coverageSection(coverage: Coverage): string[] {
  return [
    `Coverage: checked ${coverage.checked}, read ${coverage.read} (${coverage.published} under a published name), unknown to TREG ${coverage.gone}, NOT READ ${coverage.unverified.length}.`,
    ...(coverage.retired.length ? ["", `Read, but marked retired by TREG: ${coverage.retired.length}: ${coverage.retired.join(", ")}.`] : []),
    ...(coverage.otherPath ? ["", `Read under our own id, but TREG shows another path than ours: ${coverage.otherPath}.`] : []),
    ...(coverage.renamed.length ? ["", `## Names that need review: ${coverage.renamed.length}`, "", ...coverage.renamed.map((r) => `- renamed: ${r.id} -> ${r.to}, needs review (${r.why}).`)] : []),
  ];
}

/** DT-20261229-nightly-drift-names: every row whose published price is above ours. Report only. */
export function riseRows(rows: readonly PriceSyncRow[]): PriceSyncRow[] {
  return rows.filter((row) => row.before !== null && row.observed !== null && row.observed > row.before);
}

/** DT-20261218-treg-drift-nightly: the run's drift as data: how many compared endpoints drifted or are incomplete, the endpoints that could not be read live, and every drift and incomplete row. */
export function driftJson(date: string, rows: readonly PriceSyncRow[], healthy: boolean, drift: readonly CostDriftRow[], dearer: readonly DearerRateRow[] = [], coverage?: Coverage) {
  const states: Record<string, number> = {};
  for (const row of rows) states[row.state] = (states[row.state] ?? 0) + 1;
  const of = (verdict: CostDriftRow["verdict"]) => drift.filter((row) => row.verdict === verdict);
  return {
    date, healthy, checked: rows.length, states,
    counts: { drift: of("drift").length, proven_unchanged: of("proven_unchanged").length, incomplete: of("incomplete").length },
    unverified: coverage ? coverage.unverified : rows.filter((row) => row.state === "unverified").map((row) => row.id),
    ...(coverage ? { coverage: { checked: coverage.checked, read: coverage.read, published: coverage.published, gone: coverage.gone, retired: coverage.retired }, renamed: coverage.renamed } : {}),
    price_rises: riseRows(rows).map(({ id, before, observed }) => ({ id, before, observed })),
    drift: of("drift"), incomplete: of("incomplete"),
    // DT-20261219-batch3-p2-cleanup: report only, never counted as drift
    dearer_no_cap: dearer,
  };
}

export function report(date: string, rows: PriceSyncRow[], healthy: boolean, catalog: TregCatalog, drift: readonly CostDriftRow[] = [], dearer: readonly DearerRateRow[] = [], coverage?: Coverage): string {
  const counts = new Map<string, number>();
  for (const row of rows) counts.set(row.state, (counts.get(row.state) ?? 0) + 1);
  // F4 (DT-20261212-catalog-cost-drift): a $0 or invalid price has no unit points; it must not end the report
  const points = (usd: number | null) => usd === null || !(usd > 0) ? "—" : String(unitPricePointsFromCost(usd));
  const cell = (value: string | null) => value?.replaceAll("|", "\\|").replace(/[\r\n]/g, " ") ?? "—";
  const applied = new Map(rows.filter((row) => row.state === "applied" || row.state === "restored").map((row) => [row.id, row.observed]));
  const cards = [...B2B_CARDS, ...TOOL_CARDS.map((card) => ({ endpointId: card.endpointId, costUsd: card.costUsdPerPage }))];
  const copyMismatches = cards.filter((card) => applied.has(card.endpointId) && card.costUsd !== applied.get(card.endpointId));
  const aboveCap = rows.filter((row) => {
    const endpoint = catalog.byId.get(row.id);
    if (row.state !== "held" || row.observed === null || !endpoint?.cost ||
      row.before === null || row.observed <= row.before) return false;
    // Compare the default call on the stored unit and input basis. A changed basis requires manual review.
    const old = { ...endpoint, cost: { ...endpoint.cost, usd: row.before } };
    const next = { ...endpoint, cost: { ...endpoint.cost, usd: row.observed } };
    return estimateCallUsd(next, {}, catalog) > callMoneyCapUsd(estimateCallUsd(old, {}, catalog));
  });
  return [
    `# Catalog price sync, ${date}`, "",
    `Checked ${rows.length} endpoints. ${[...counts].sort().map(([state, count]) => `${count} ${state}`).join(", ")}.`,
    healthy ? "Changes require a reviewed PR." : "Metadata coverage failed. Apply is disabled for this run.",
    ...(coverage ? coverageSection(coverage) : []),
    "", "| Endpoint | Unit | Billing label, stored → observed | USD, stored → observed | Change | Provider points, stored → proposed | Effective routed USD | Decision |",
    "| --- | --- | --- | ---: | ---: | ---: | ---: | --- |",
    ...rows.map((row) => {
      const effective = row.state === "applied" || row.state === "restored" ? row.observed : row.before;
      const reason = row.field ? `${row.reason} (${row.field.replaceAll("|", "\\|").replace(/[\r\n]/g, " ")})` : row.reason;
      const pct = row.before && row.observed !== null ? `${((row.observed / row.before - 1) * 100).toFixed(2)}%` : "—";
      return `| ${row.id} | ${cell(row.unit)} | ${cell(row.billingBefore)} → ${cell(row.billingObserved)} | ${row.before ?? "—"} → ${row.observed ?? "—"} | ${pct} | ${points(row.before)} → ${points(effective)} | ${row.routedEstimate ?? "—"} | ${row.state}/${reason} |`;
    }),
    "", "## Card prices to review", "",
    ...(copyMismatches.length ? copyMismatches.map((card) => `- ${card.endpointId}: ${card.costUsd} → ${applied.get(card.endpointId)} USD.`) : ["None."]),
    "", "## Dearer than our stored price (report only)", "",
    ...(riseRows(rows).length ? riseRows(rows).map((row) => `- ${row.id}: ${row.before} → ${row.observed} (${row.state}/${row.reason}).`) : ["None."]),
    "", "## Held rises above D-0138 on a default call using the stored billing basis", "",
    ...(aboveCap.length ? aboveCap.map((row) => `- ${row.id}: ${row.before} → ${row.observed} USD per stored billing unit.`) : ["None."]),
    ...driftSection(drift),
    ...dearerRateSection(dearer),
    "", "COMMANDER merges only after a read-only check shows zero approved or running jobs. Recheck immediately after deployment.",
    "When the overlay changes, regenerate the registry and update the price revision and its SHA-256 pin in the same PR.", "",
  ].join("\n");
}

export async function main(argv: string[], fetchOverride?: Fetcher, declared: Declared = publishedNames.names): Promise<number> {
  const { values } = parseArgs({ args: argv, options: {
    date: { type: "string" }, dir: { type: "string", default: path.join(root, "data/treg") },
    scope: { type: "string", default: "all" }, offline: { type: "string" }, out: { type: "string" },
    json: { type: "string" }, apply: { type: "boolean" },
  } });
  const { date, apply, offline, out } = values;
  if (offline !== undefined && apply) throw new Error("--offline is for dry reports only and cannot be combined with --apply");
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("provide --date YYYY-MM-DD");
  const dir = path.resolve(values.dir);
  const target = path.join(dir, "price_sync.json");
  const previous = readFileSync(target);
  const baseline = loadTregPriceBaseline({ dir });
  const current = validatePriceSyncFile(JSON.parse(previous.toString("utf8")), baseline, PINNED_PRICE_IDS);
  if (apply && dir === path.join(root, "data/treg") && !priceSyncRevisionMatches(previous)) {
    throw new Error("price file and revision pin disagree; review the uncommitted change before running apply again");
  }
  const ids = (values.scope === "all" ? [...baseline.byId.keys()] : [...new Set(values.scope.split(","))]).sort();
  if (ids.some((id) => !baseline.byId.has(id))) throw new Error("--scope must be all or a comma-separated list of snapshot ids");
  const { healthy, observations } = offline
    ? { healthy: true, observations: await savedObservations(path.resolve(offline), ids, baseline, declared) }
    : await liveObservations(ids, fetchOverride ?? createLiveFetcher(), baseline, declared);
  const proposal = buildPriceSync(baseline, current, observations, PINNED_PRICE_IDS, date);
  if (apply && !healthy) throw new Error("metadata coverage failed; no file written");
  if (apply && proposal.file !== current) {
    const bytes = Buffer.from(`${JSON.stringify(proposal.file, null, 2)}\n`);
    writeChecked(dir, target, previous, bytes);
    process.stderr.write(`Update priceRev.ts to revision ${proposal.file.revision}, SHA-256 ${hash(bytes)}\n`);
  }
  // DT-20261219-batch3-p2-cleanup: withdrawn ids are noise in the drift lists; the dearer-rate list reads the same compared rows
  const drift = withoutBlockedHold(withoutWithdrawn(proposal.drift, current), baseline);
  const dearer = dearerRateRows(drift, observations, current);
  const coverage = coverageOf(observations, baseline.byId);
  const rendered = report(date, proposal.rows, healthy, baseline, drift, dearer, coverage);
  if (out) writeFileSync(path.resolve(out), rendered);
  else process.stdout.write(rendered);
  // DT-20261218-treg-drift-nightly: the same run as data, for the nightly drift report (written only when asked; never read back)
  if (values.json) writeFileSync(path.resolve(values.json), `${JSON.stringify(driftJson(date, proposal.rows, healthy, drift, dearer, coverage), null, 2)}\n`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }).catch((error: Error) => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}

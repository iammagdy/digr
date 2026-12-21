/**
 * DT-20261221-retired-hold (D-0718): an offline check of the repository catalog against the latest complete
 * Provider Analyst (TREG) snapshot. It answers one question: which catalog ids are gone upstream?
 *
 * It is a READ-ONLY report. It never writes, never calls a provider, never reads a secret and never changes the
 * catalog. The catalog maintainer runs it after every completed scout refresh and before a catalog publication.
 * A missing upstream id is a finding to review, never an automatic release and never an automatic hold.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { isSellable, loadTregCatalog } from "../../src/lib/treg/catalog";
import { blockedEndpointReason, getValidatedAdditions } from "../../src/lib/treg/blockList";
import { policyRuleOf } from "../../src/lib/treg/dataPolicy";

/** The rule the seven D-0718 retired ids carry. A held id that vanished upstream is a diagnostic, not an alert. */
const HELD_RULE = "B6_held_contract";

/** A snapshot file name: `treg-YYYYMMDD-HHMM.json`. The width is fixed, so the greatest name is the newest run. */
const SNAPSHOT_NAME = /^treg-([0-9]{8})-([0-9]{4})\.json$/;

export interface LatestSnapshot {
  /** The basename of the file that was read. */
  file: string;
  /** Every endpoint id in it. */
  ids: Set<string>;
}

/** Raised for an input the check cannot trust. The CLI turns it into exit code 2 and never a clean report. */
export class InvalidInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidInputError";
  }
}

const isFilled = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";

/**
 * Read the newest complete TREG snapshot in `dir`.
 *
 * Only the greatest `treg-YYYYMMDD-HHMM.json` basename is considered. It is never backtracked to an older file:
 * if the newest one is broken, the check fails (exit 2) so a stale snapshot can never look like a clean refresh.
 */
export function readLatest(dir: string): LatestSnapshot {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch (err) {
    throw new InvalidInputError(`cannot read the snapshot folder: ${(err as Error).message}`);
  }

  const candidates = names
    .filter((n) => SNAPSHOT_NAME.test(n))
    .filter((n) => {
      try {
        return statSync(path.join(dir, n)).isFile();
      } catch {
        return false;
      }
    })
    .sort();

  const name = candidates[candidates.length - 1];
  if (!name) throw new InvalidInputError(`no ${"treg-YYYYMMDD-HHMM.json"} snapshot in ${dir}`);

  const match = SNAPSHOT_NAME.exec(name)!;
  const fileDate = `${match[1].slice(0, 4)}-${match[1].slice(4, 6)}-${match[1].slice(6, 8)}`;
  const fileTime = `${match[2].slice(0, 2)}:${match[2].slice(2, 4)}`;

  let raw: any;
  try {
    raw = JSON.parse(readFileSync(path.join(dir, name), "utf-8"));
  } catch (err) {
    throw new InvalidInputError(`the snapshot ${name} cannot be read: ${(err as Error).message}`);
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new InvalidInputError(`the snapshot ${name} is not an object`);
  if (raw.provider !== "treg") throw new InvalidInputError(`the snapshot ${name} is not a TREG snapshot`);
  if (raw.date !== fileDate || raw.last_run !== fileTime) {
    throw new InvalidInputError(`the snapshot ${name} carries an inconsistent stamp (${raw.date} ${raw.last_run})`);
  }
  if (!Number.isSafeInteger(raw.total_endpoints) || raw.total_endpoints <= 0) {
    throw new InvalidInputError(`the snapshot ${name} has no valid total_endpoints`);
  }
  if (!Array.isArray(raw.endpoint_ids)) throw new InvalidInputError(`the snapshot ${name} has no endpoint_ids array`);
  if (!Array.isArray(raw.endpoints)) throw new InvalidInputError(`the snapshot ${name} has no endpoints array`);
  if (raw.endpoint_ids.length !== raw.total_endpoints || raw.endpoints.length !== raw.total_endpoints) {
    throw new InvalidInputError(`the snapshot ${name} is truncated (${raw.endpoint_ids.length}/${raw.endpoints.length} of ${raw.total_endpoints})`);
  }

  const ids = new Set<string>();
  for (const id of raw.endpoint_ids) {
    if (!isFilled(id)) throw new InvalidInputError(`the snapshot ${name} carries a blank id`);
    const trimmed = id.trim();
    if (ids.has(trimmed)) throw new InvalidInputError(`the snapshot ${name} carries a duplicate id`);
    ids.add(trimmed);
  }
  const fromEndpoints = new Set<string>();
  for (const e of raw.endpoints) {
    const id = e && typeof e === "object" ? (e as any).id : undefined;
    if (!isFilled(id)) throw new InvalidInputError(`the snapshot ${name} carries a blank endpoint id`);
    const trimmed = id.trim();
    if (fromEndpoints.has(trimmed)) throw new InvalidInputError(`the snapshot ${name} carries a duplicate endpoint id`);
    fromEndpoints.add(trimmed);
  }
  if (ids.size !== fromEndpoints.size) throw new InvalidInputError(`the snapshot ${name} has two different id sets`);
  for (const id of ids) if (!fromEndpoints.has(id)) throw new InvalidInputError(`the snapshot ${name} has two different id sets`);

  return { file: name, ids };
}

/**
 * The one alias a local id may claim upstream.
 *
 * The upstream spelling drops the second `x.` segment of some ids (`p.x.slug` upstream, `p.slug` locally). The
 * rule is symmetric and touches exactly one segment: if the tail after the provider starts with `x.`, that single
 * marker is removed; otherwise `x.` is inserted right after the provider. Nothing else is stripped, collapsed,
 * lower-cased or shortened.
 */
function aliasCandidate(id: string): string | null {
  const firstDot = id.indexOf(".");
  if (firstDot <= 0) return null;
  const provider = id.slice(0, firstDot);
  const tail = id.slice(firstDot + 1);
  if (provider === "" || tail === "") return null;

  let candidate: string;
  if (tail.startsWith("x.")) {
    const suffix = tail.slice(2);
    if (suffix === "") return null;
    candidate = `${provider}.${suffix}`;
  } else {
    candidate = `${provider}.x.${tail}`;
  }
  // a partial or empty segment is never an alias
  if (candidate.split(".").some((s) => s === "")) return null;
  return candidate;
}

/**
 * The local ids that the upstream snapshot does not carry.
 *
 * Exact matches are reserved first, so an alias can never steal an id that already matched literally. An alias is
 * accepted only when its upstream id exists, is still unclaimed and has exactly one unmatched local claimant;
 * an ambiguous claim leaves every claimant in the missing list.
 */
export function compareIds(local: readonly string[], upstream: ReadonlySet<string>): string[] {
  const locals = [...new Set(local.map((id) => String(id ?? "").trim()).filter(isFilled))];

  const matched = new Set<string>();
  const claimed = new Set<string>();
  for (const id of locals) {
    if (upstream.has(id)) {
      matched.add(id);
      claimed.add(id);
    }
  }

  const unmatched = locals.filter((id) => !matched.has(id));
  const claimants = new Map<string, string[]>();
  for (const id of unmatched) {
    const candidate = aliasCandidate(id);
    if (!candidate || !upstream.has(candidate) || claimed.has(candidate)) continue;
    const list = claimants.get(candidate) ?? [];
    list.push(id);
    claimants.set(candidate, list);
  }
  for (const [candidate, list] of claimants) {
    if (list.length !== 1) continue; // ambiguous: every claimant stays missing
    matched.add(list[0]);
    claimed.add(candidate);
  }

  return locals.filter((id) => !matched.has(id)).sort();
}

export interface CatalogAudit {
  /** The snapshot that was read. */
  file: string;
  /** How many ids the snapshot carries. */
  upstreamCount: number;
  /** How many local ids are eligible to be offered at all. */
  eligibleCount: number;
  /** The eligible local ids that are gone upstream: the actionable list. */
  missing: string[];
  /** The held local ids that are gone upstream: a diagnostic, never an alert. */
  heldMissing: string[];
}

/**
 * Compare the whole repository catalog with the latest snapshot.
 *
 * "Eligible" means the id may be sold and is not blocked: the raw catalog keeps a held id, so the hold is read
 * from the policy, never from the catalog file. Sellability is the catalog's own answer, not a service listing
 * and not an account's permission.
 */
export function auditCatalog(dir: string): CatalogAudit {
  const additions = getValidatedAdditions();
  if (!additions.valid) throw new InvalidInputError(`the catalog additions are not valid: ${additions.rejectionReason ?? "unknown reason"}`);

  const catalog = loadTregCatalog();
  const localIds = catalog.endpoints.map((e) => e.id);
  if (localIds.length === 0) throw new InvalidInputError("the local catalog is empty");
  if (new Set(localIds).size !== localIds.length) throw new InvalidInputError("the local catalog carries a duplicate id");

  const latest = readLatest(dir);
  const unmatched = compareIds(localIds, latest.ids);

  const missing: string[] = [];
  const heldMissing: string[] = [];
  let eligibleCount = 0;
  for (const id of localIds) {
    const e = catalog.byId.get(id);
    const sellable = isSellable(id, catalog);
    const block = blockedEndpointReason(id, e?.scope ?? null);
    const held = policyRuleOf(id) === HELD_RULE;
    if (sellable && !block && !held) eligibleCount += 1;
  }
  for (const id of unmatched) {
    const e = catalog.byId.get(id);
    const sellable = isSellable(id, catalog);
    const block = blockedEndpointReason(id, e?.scope ?? null);
    if (policyRuleOf(id) === HELD_RULE) {
      heldMissing.push(id);
      continue;
    }
    if (sellable && !block) missing.push(id);
  }

  return {
    file: latest.file,
    upstreamCount: latest.ids.size,
    eligibleCount,
    missing: missing.sort(),
    heldMissing: heldMissing.sort(),
  };
}

/**
 * Run the check and emit one deterministic record.
 *
 * 0: no actionable miss. 1: the run found actionable misses (a real finding, not a failure). 2: the input could
 * not be trusted; there is no report and no fallback to an older snapshot.
 */
export function runCheck(dir: string, emit: (line: string) => void): 0 | 1 | 2 {
  try {
    const audit = auditCatalog(dir);
    emit(JSON.stringify(audit));
    return audit.missing.length > 0 ? 1 : 0;
  } catch (err) {
    const message = err instanceof InvalidInputError ? err.message : `unexpected failure: ${(err as Error).message}`;
    emit(JSON.stringify({ status: "error", error: message.slice(0, 300) }));
    return 2;
  }
}

/** The CLI: `--snapshot-dir DIR` only. Any other argument is a usage error (exit 2). */
function main(argv: readonly string[]): void {
  const args = argv.slice(2);
  let dir = "";
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === "--snapshot-dir") {
      dir = args[i + 1] ?? "";
      i += 1;
    } else {
      process.stderr.write("usage: check-retired.ts --snapshot-dir DIR\n");
      process.exitCode = 2;
      return;
    }
  }
  if (!dir) {
    process.stderr.write("usage: check-retired.ts --snapshot-dir DIR\n");
    process.exitCode = 2;
    return;
  }
  const code = runCheck(dir, (line) => process.stdout.write(`${line}\n`));
  if (code === 2) {
    process.stderr.write("the snapshot input could not be trusted; no report was produced\n");
  }
  process.exitCode = code;
}

const invokedDirectly = (() => {
  try {
    return path.resolve(process.argv[1] ?? "") === path.resolve(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

if (invokedDirectly) main(process.argv);

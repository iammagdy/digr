/**
 * D-0371 SIZE ENFORCEMENT (DT-20261130-size-enforce), the pure half. A company source that can filter by headcount carries a reviewed `size_input` marker in
 * data/treg/endpoint_metadata_overlay.json: the EXACT wire shape its provider documents. Code reads only that marker (no input-name pattern, no provider name):
 * from the customer's own range it computes the exact value(s) to send, and it proves a recipe sends them by comparing every required path, type included.
 * Buckets are closed integer ranges (A4): the union of the chosen buckets must equal the customer's range with no hole; an open bucket ("N+", ">N") never completes a finite range.
 */

export interface SizeFixed { path: string[]; value: string | number | boolean }
export type SizeInput =
  | { form: "min_max"; min_path: string[]; max_path: string[]; value_type: "number" | "string"; fixed?: SizeFixed[] }
  | { form: "buckets"; path: string[]; encoding: "array" | "csv" | "single"; buckets: string[]; fixed?: SizeFixed[] }
  | { form: "range_objects"; list_path: string[]; start_key: string; end_key: string; fixed?: SizeFixed[] };
export interface SizeRange { min: number; max: number }
/** One value the wire must hold: the path in the params and the exact value. `encoding` is set on a bucket list. */
export interface SizeWireEntry { path: string[]; value: unknown; encoding?: "array" | "csv" | "single" }

const isPath = (v: unknown): v is string[] => Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === "string" && x !== "");
const isScalar = (v: unknown): v is string | number | boolean => typeof v === "string" || typeof v === "boolean" || (typeof v === "number" && Number.isFinite(v));

/** A bucket label read as a closed integer range: "a-b", "N", "<N", ">N", "N+"; spaces are ignored and "K" means ×1000. Null: not a range label (e.g. "Not Available"). */
export function bucketRangeOf(label: string): { lo: number; hi: number | null } | null {
  const s = String(label ?? "").replace(/\s+/g, "");
  const num = (t: string): number | null => {
    const m = /^(\d+)([kK])?$/.exec(t);
    if (!m) return null;
    const n = Number(m[1]) * (m[2] ? 1000 : 1);
    return Number.isSafeInteger(n) ? n : null;
  };
  let m = /^([0-9]+[kK]?)-([0-9]+[kK]?)$/.exec(s);
  if (m) { const lo = num(m[1]); const hi = num(m[2]); return lo !== null && hi !== null && lo <= hi ? { lo, hi } : null; }
  m = /^<([0-9]+[kK]?)$/.exec(s);
  if (m) { const n = num(m[1]); return n !== null && n >= 1 ? { lo: 0, hi: n - 1 } : null; }
  m = /^>([0-9]+[kK]?)$/.exec(s);
  if (m) { const n = num(m[1]); return n !== null ? { lo: n + 1, hi: null } : null; }
  m = /^([0-9]+[kK]?)\+$/.exec(s);
  if (m) { const n = num(m[1]); return n !== null ? { lo: n, hi: null } : null; }
  const n = num(s);
  return n !== null ? { lo: n, hi: n } : null;
}

/** The reviewed marker made safe; null when it has not the shape (then the endpoint is never enforced). */
export function validateSizeInput(raw: unknown): SizeInput | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  let fixed: SizeFixed[] | undefined;
  if (r.fixed !== undefined) {
    if (!Array.isArray(r.fixed)) return null;
    fixed = [];
    for (const f of r.fixed) {
      if (typeof f !== "object" || f === null || !isPath((f as SizeFixed).path) || !isScalar((f as SizeFixed).value)) return null;
      fixed.push({ path: [...(f as SizeFixed).path], value: (f as SizeFixed).value });
    }
  }
  const withFixed = fixed && fixed.length > 0 ? { fixed } : {};
  if (r.form === "min_max") {
    if (!isPath(r.min_path) || !isPath(r.max_path) || (r.value_type !== "number" && r.value_type !== "string")) return null;
    return { form: "min_max", min_path: [...r.min_path], max_path: [...r.max_path], value_type: r.value_type, ...withFixed };
  }
  if (r.form === "buckets") {
    if (!isPath(r.path) || (r.encoding !== "array" && r.encoding !== "csv" && r.encoding !== "single")) return null;
    if (!Array.isArray(r.buckets) || !r.buckets.every((b) => typeof b === "string" && b !== "")) return null;
    const buckets = r.buckets as string[];
    if (!buckets.some((b) => bucketRangeOf(b) !== null)) return null;
    return { form: "buckets", path: [...r.path], encoding: r.encoding, buckets: [...buckets], ...withFixed };
  }
  if (r.form === "range_objects") {
    if (!isPath(r.list_path) || typeof r.start_key !== "string" || r.start_key === "" || typeof r.end_key !== "string" || r.end_key === "" || r.start_key === r.end_key) return null;
    return { form: "range_objects", list_path: [...r.list_path], start_key: r.start_key, end_key: r.end_key, ...withFixed };
  }
  return null;
}

/** The buckets whose union is EXACTLY [min, max] (closed integers, no hole; open buckets never chosen), in list order. Null when no exact union exists. */
export function exactBucketsFor(buckets: ReadonlyArray<string>, range: SizeRange): string[] | null {
  const chosen = buckets
    .map((label) => ({ label, r: bucketRangeOf(label) }))
    .filter((b): b is { label: string; r: { lo: number; hi: number } } => b.r !== null && b.r.hi !== null && b.r.lo >= range.min && b.r.hi <= range.max);
  if (chosen.length === 0) return null;
  const sorted = [...chosen].sort((a, b) => a.r.lo - b.r.lo || a.r.hi - b.r.hi);
  if (sorted[0].r.lo !== range.min) return null;
  let reach = sorted[0].r.hi;
  for (const b of sorted.slice(1)) {
    if (b.r.lo > reach + 1) return null;
    reach = Math.max(reach, b.r.hi);
  }
  if (reach !== range.max) return null;
  return chosen.map((b) => b.label);
}

/** The exact value(s) a recipe must send for the customer's range, one entry per required path (the fixed values included). Null when the marker cannot express the range exactly. */
export function sizeWireFor(marker: SizeInput, range: SizeRange): SizeWireEntry[] | null {
  if (!Number.isSafeInteger(range.min) || !Number.isSafeInteger(range.max) || range.min < 1 || range.min >= range.max) return null;
  const fixed: SizeWireEntry[] = (marker.fixed ?? []).map((f) => ({ path: f.path, value: f.value }));
  if (marker.form === "min_max") {
    const v = (n: number) => (marker.value_type === "string" ? String(n) : n);
    return [{ path: marker.min_path, value: v(range.min) }, { path: marker.max_path, value: v(range.max) }, ...fixed];
  }
  if (marker.form === "range_objects") {
    return [{ path: marker.list_path, value: [{ [marker.start_key]: range.min, [marker.end_key]: range.max }] }, ...fixed];
  }
  const labels = exactBucketsFor(marker.buckets, range);
  if (!labels) return null;
  if (marker.encoding === "single") return labels.length === 1 ? [{ path: marker.path, value: labels[0], encoding: "single" }, ...fixed] : null;
  if (marker.encoding === "csv") return [{ path: marker.path, value: labels.join(","), encoding: "csv" }, ...fixed];
  return [{ path: marker.path, value: labels, encoding: "array" }, ...fixed];
}

const valueAt = (params: unknown, path: ReadonlyArray<string>): unknown => {
  let at: unknown = params;
  for (const key of path) {
    if (typeof at !== "object" || at === null || Array.isArray(at) || !Object.prototype.hasOwnProperty.call(at, key)) return undefined;
    at = (at as Record<string, unknown>)[key];
  }
  return at;
};
const sameSet = (a: ReadonlyArray<string>, b: ReadonlyArray<string>): boolean => new Set(a).size === a.length && a.length === b.length && b.every((x) => a.includes(x));
const sameExact = (a: unknown, b: unknown): boolean => {
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => sameExact(x, b[i]));
  if (typeof a === "object" && a !== null && typeof b === "object" && b !== null) {
    const ka = Object.keys(a as object); const kb = Object.keys(b as object);
    return ka.length === kb.length && ka.every((k) => Object.prototype.hasOwnProperty.call(b, k) && sameExact((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
  }
  return a === b;
};

/** Whether the params send EXACTLY the wire: every required path holds its value, type included; a bucket list is compared as a set (no extra, no duplicate). Other params are not read. */
export function sizeCarried(params: unknown, wire: ReadonlyArray<SizeWireEntry>): boolean {
  return wire.length > 0 && wire.every((w) => {
    const got = valueAt(params, w.path);
    if (w.encoding === "array") return Array.isArray(got) && got.every((x) => typeof x === "string") && sameSet(got as string[], w.value as string[]);
    if (w.encoding === "csv") return typeof got === "string" && sameSet(got.split(",").map((x) => x.trim()), String(w.value).split(","));
    return sameExact(got, w.value);
  });
}

/** The structural part of a plan stage the size check reads. */
export interface SizeStage {
  key: string;
  endpoint_id: string;
  deliver?: boolean;
  parent_key?: string | null;
  engine?: { params?: unknown; sources?: Array<{ params?: unknown }>; alternatives?: Array<{ endpoint_id: string; params?: unknown }> } | null;
}
export interface SizeRecipe { stageKey: string; endpointId: string; params: unknown; via: "primary" | `source ${number}` | `alternative ${number}` }

/** EVERY params-carrying path the old path can dispatch for the rows (G2): for each root stage that delivers or feeds a delivered stage, its primary recipe, each `engine.sources[i]` (run.ts runSources) and each `engine.alternatives[i]`. */
export function deliveryRecipesOf(stages: ReadonlyArray<SizeStage>): SizeRecipe[] {
  const byKey = new Map(stages.map((s) => [s.key, s]));
  const rootOf = (s: SizeStage): SizeStage => {
    let at = s;
    for (let hops = 0; at.parent_key && byKey.has(at.parent_key) && hops < stages.length; hops += 1) at = byKey.get(at.parent_key)!;
    return at;
  };
  const roots = new Set<string>();
  for (const s of stages) if (s.deliver) roots.add(rootOf(s).key);
  const out: SizeRecipe[] = [];
  for (const s of stages) {
    if (!roots.has(s.key) || s.parent_key) continue;
    out.push({ stageKey: s.key, endpointId: s.endpoint_id, params: s.engine?.params, via: "primary" });
    (s.engine?.sources ?? []).forEach((src, i) => out.push({ stageKey: s.key, endpointId: s.endpoint_id, params: src?.params, via: `source ${i}` }));
    (s.engine?.alternatives ?? []).forEach((alt, i) => out.push({ stageKey: s.key, endpointId: alt.endpoint_id, params: alt.params, via: `alternative ${i}` }));
  }
  return out;
}

export interface SizeProof { proven: boolean; missing: Array<SizeRecipe & { wire: SizeWireEntry[] }> }

/** Proven ⇔ at least one recipe and EVERY recipe is a marked endpoint whose exact wire is carried. `missing`: the recipes the model can fix (marked, exact wire exists, not carried). */
export function sizeProofOf(stages: ReadonlyArray<SizeStage>, range: SizeRange, markerOf: (endpointId: string) => SizeInput | null): SizeProof {
  const recipes = deliveryRecipesOf(stages);
  let proven = recipes.length > 0;
  const missing: SizeProof["missing"] = [];
  for (const r of recipes) {
    const marker = markerOf(r.endpointId);
    const wire = marker ? sizeWireFor(marker, range) : null;
    if (!wire) { proven = false; continue; }
    if (!sizeCarried(r.params, wire)) { proven = false; missing.push({ ...r, wire }); }
  }
  return { proven, missing };
}

const wireText = (wire: ReadonlyArray<SizeWireEntry>): string => wire.map((w) => `${w.path.join(".")} = ${JSON.stringify(w.value)}`).join(", ");

/** ONE issue (A3) naming every recipe that can filter by the customer's range but does not send it; null when there is none. English, for the model. */
export function sizeRangeIssue(stages: ReadonlyArray<SizeStage>, range: SizeRange, markerOf: (endpointId: string) => SizeInput | null): string | null {
  const { missing } = sizeProofOf(stages, range, markerOf);
  if (missing.length === 0) return null;
  const each = missing.map((m) => `stage «${m.stageKey}» ${m.endpointId} (${m.via}): set ${wireText(m.wire)}`).join("; ");
  return `the customer asked for ${range.min}–${range.max} employees. These recipes can filter by it but do not send it: ${each}. Sample again with exactly these values (from the customer's words) and propose again, or use another source.`;
}

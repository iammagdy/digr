/**
 * D-0371 SIZE ENFORCEMENT (DT-20261130-size-enforce), the pure half. A company source that can filter by headcount carries a reviewed `size_input` marker in
 * data/treg/endpoint_metadata_overlay.json: the EXACT wire shape its provider documents. Code reads only that marker (no input-name pattern, no provider name):
 * from the customer's own range it computes the exact value(s) to send, and it proves a recipe sends them by comparing every required path, type included.
 * Buckets are closed integer ranges (A4): the union of the chosen buckets must equal the customer's range with no hole; an open bucket ("N+", ">N") never completes a finite range.
 */

export interface SizeFixed { path: string[]; value: string | number | boolean }
/** D-0371 FIX-1 (F1): where the source's RESPONSE gives one company's headcount, as the catalog documents it: the item list of the page and the cell inside one item. Absent: no sample check for the endpoint (the wire proof alone decides). */
export interface SizeHeadcount { list_path: string[]; path: string[] }
/**
 * DT-20261202-size-next (PA O3, CTO H2): a reviewed input of the SAME source that overrides the size input when it is sent (a size category that takes precedence over the
 * min/max, a pagination token that restores an earlier search and ignores every filter). A recipe carrying it with a value outside `allowed` never proves the size;
 * `allowed: []` means the input must be ABSENT. Data only (overlay), no input name in code.
 */
export interface SizeOverride { path: string[]; allowed: Array<string | number | boolean> }
interface SizeInputCommon { fixed?: SizeFixed[]; headcount?: SizeHeadcount; overrides?: SizeOverride[] }
export type SizeInput =
  | ({ form: "min_max"; min_path: string[]; max_path: string[]; value_type: "number" | "string" } & SizeInputCommon)
  | ({ form: "buckets"; path: string[]; encoding: "array" | "csv" | "single"; buckets: string[] } & SizeInputCommon)
  | ({ form: "range_objects"; list_path: string[]; start_key: string; end_key: string } & SizeInputCommon);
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
  let headcount: SizeHeadcount | undefined;
  if (r.headcount !== undefined) {
    const h = r.headcount as Record<string, unknown> | null;
    if (typeof h !== "object" || h === null || Array.isArray(h) || !isPath(h.list_path) || !isPath(h.path)) return null;
    headcount = { list_path: [...h.list_path], path: [...h.path] };
  }
  let overrides: SizeOverride[] | undefined;
  if (r.overrides !== undefined) {
    if (!Array.isArray(r.overrides) || r.overrides.length === 0) return null;
    overrides = [];
    for (const o of r.overrides) {
      const oo = o as Record<string, unknown> | null;
      if (typeof oo !== "object" || oo === null || Array.isArray(oo) || !isPath(oo.path) || !Array.isArray(oo.allowed) || !oo.allowed.every(isScalar)) return null;
      overrides.push({ path: [...oo.path], allowed: [...(oo.allowed as Array<string | number | boolean>)] });
    }
  }
  const withFixed = { ...(fixed && fixed.length > 0 ? { fixed } : {}), ...(headcount ? { headcount } : {}), ...(overrides ? { overrides } : {}) };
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

export const valueAtPath = (params: unknown, path: ReadonlyArray<string>): unknown => {
  let at: unknown = params;
  for (const key of path) {
    if (typeof at !== "object" || at === null || Array.isArray(at) || !Object.prototype.hasOwnProperty.call(at, key)) return undefined;
    at = (at as Record<string, unknown>)[key];
  }
  return at;
};
const valueAt = valueAtPath;
const sameSet = (a: ReadonlyArray<string>, b: ReadonlyArray<string>): boolean => new Set(a).size === a.length && a.length === b.length && b.every((x) => a.includes(x));
const sameExact = (a: unknown, b: unknown): boolean => {
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => sameExact(x, b[i]));
  if (typeof a === "object" && a !== null && typeof b === "object" && b !== null) {
    const ka = Object.keys(a as object); const kb = Object.keys(b as object);
    return ka.length === kb.length && ka.every((k) => Object.prototype.hasOwnProperty.call(b, k) && sameExact((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
  }
  return a === b;
};

/** DT-20261202-size-next2 G2: an overriding input of the same source is SENT with a value outside its reviewed `allowed` list (the existing H2 rule, one code path). */
export function overrideSent(params: unknown, overrides: ReadonlyArray<SizeOverride> = []): boolean {
  return overrides.some((o) => { const got = valueAt(params, o.path); return got !== undefined && !o.allowed.some((a) => sameExact(got, a)); });
}

/** Whether the params send EXACTLY the wire: every required path holds its value, type included; a bucket list is compared as a set (no extra, no duplicate). Other params are not read. */
export function sizeCarried(params: unknown, wire: ReadonlyArray<SizeWireEntry>, overrides: ReadonlyArray<SizeOverride> = []): boolean {
  // DT-20261202-size-next (H2): an overriding input of the same source, sent with a value outside its reviewed `allowed` list (none allowed: it must be absent), voids the wire
  if (overrideSent(params, overrides)) return false;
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
  /** the calls the stage cites as its measurement (P0-FIX: each one that measured a delivery endpoint of the stage with the exact size wire is sample evidence too) */
  measured_by?: string[];
  engine?: { params?: unknown; map_file_id?: string; sources?: Array<{ params?: unknown }>; alternatives?: Array<{ endpoint_id: string; params?: unknown; map_file_id?: string }> } | null;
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

/** One headcount cell read as a closed integer range: a positive whole number, or a bucket label («51-200», «>10000», «1,001-5,000»). Null: no usable value (missing, zero, text): it never contradicts. */
export function headcountSpanOf(cell: unknown): { lo: number; hi: number | null } | null {
  if (typeof cell === "number") return Number.isSafeInteger(cell) && cell > 0 ? { lo: cell, hi: cell } : null;
  if (typeof cell !== "string") return null;
  const span = bucketRangeOf(cell.replace(/,/g, ""));
  return span && (span.hi === null || span.hi > 0) ? span : null;
}

/** One recorded call as the size sample check needs it: the endpoint that answered, whether it answered ok, and its inputs. */
export interface SizeCallInfo { endpointId: string; ok: boolean; params: unknown }

/**
 * The measured pages the size sample check reads (P0-FIX, Gate 2 r2): for each root delivery stage, its primary page and each alternative's own page, AND every call the stage cites in `measured_by`
 * (`cited`: it counts only when it answered ok, from an endpoint that is one of the stage's recipes, with that endpoint's exact size wire; an earlier unfiltered exploration never counts).
 */
export function samplePagesOf(stages: ReadonlyArray<SizeStage>): Array<{ endpointId: string; fileId: string; cited?: string[] }> {
  const roots = new Set(deliveryRecipesOf(stages).map((r) => r.stageKey));
  const out: Array<{ endpointId: string; fileId: string; cited?: string[] }> = [];
  for (const s of stages) {
    if (!roots.has(s.key)) continue;
    const maps = new Set<string>();
    if (typeof s.engine?.map_file_id === "string" && s.engine.map_file_id !== "") { out.push({ endpointId: s.endpoint_id, fileId: s.engine.map_file_id }); maps.add(s.engine.map_file_id); }
    for (const alt of s.engine?.alternatives ?? []) if (typeof alt.map_file_id === "string" && alt.map_file_id !== "") { out.push({ endpointId: alt.endpoint_id, fileId: alt.map_file_id }); maps.add(alt.map_file_id); }
    const endpoints = [...new Set([s.endpoint_id, ...(s.engine?.alternatives ?? []).map((a) => a.endpoint_id)])];
    for (const id of new Set(s.measured_by ?? [])) if (typeof id === "string" && /^call_\d{4,6}$/.test(id) && !maps.has(id)) out.push({ endpointId: "", fileId: id, cited: endpoints });
  }
  return out;
}

/**
 * D-0371 FIX-1 (F1) + P0-FIX: whether a measured page CONTRADICTS the range: one of its items, at the headcount cell the reviewed marker declares, is not fully inside [min, max] (a number outside, a bucket with no or only
 * partial overlap, an open bucket). A missing or unreadable cell says nothing. A marker without a declared headcount, or a page that is not there, gives no contradiction. No column or provider name is read.
 * A cited page counts only with its call's record: ok, from one of the stage's recipe endpoints, carrying that endpoint's exact wire for the range.
 */
export function sampleContradicts(stages: ReadonlyArray<SizeStage>, range: SizeRange, markerOf: (endpointId: string) => SizeInput | null, pageOf: (fileId: string) => unknown, callOf: (fileId: string) => SizeCallInfo | undefined = () => undefined): boolean {
  return samplePagesOf(stages).some(({ endpointId: mapEndpoint, fileId, cited }) => {
    let endpointId = mapEndpoint;
    if (cited) {
      const call = callOf(fileId);
      if (!call || !call.ok || !cited.includes(call.endpointId)) return false;
      const marker = markerOf(call.endpointId);
      const wire = marker ? sizeWireFor(marker, range) : null;
      if (!wire || !sizeCarried(call.params, wire, marker?.overrides)) return false;
      endpointId = call.endpointId;
    }
    const hc = markerOf(endpointId)?.headcount;
    if (!hc) return false;
    const items = valueAt(pageOf(fileId), hc.list_path);
    if (!Array.isArray(items)) return false;
    return items.some((item) => {
      const span = headcountSpanOf(valueAt(item, hc.path));
      return span !== null && (span.hi === null || span.lo < range.min || span.hi > range.max);
    });
  });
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
    if (!sizeCarried(r.params, wire, marker?.overrides)) { proven = false; missing.push({ ...r, wire }); }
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

/** DT-20261202-size-next (S2): the customer's other conditions a size source must also take (the reviewed `condition_inputs` kinds). */
export type AskedKind = "location" | "industry" | "city";

/**
 * DT-20261202-size-next (S1/S2): a source that can REALLY apply the customer's size for this ask: its reviewed size marker gives the exact wire for the range AND its reviewed
 * condition inputs declare every other condition kind the customer asked (place, industry, city). Unknown means not capable. Catalog data only, no names.
 */
export function sizeCapableFor(endpointId: string, range: SizeRange, kinds: ReadonlyArray<AskedKind>, markerOf: (id: string) => SizeInput | null, inputsOf: (id: string) => Partial<Record<AskedKind, unknown>> | null): boolean {
  const marker = markerOf(endpointId);
  if (!marker || sizeWireFor(marker, range) === null) return false;
  const inputs = inputsOf(endpointId);
  return kinds.every((k) => Boolean(inputs?.[k]));
}

/** DT-20261202-size-next (A3 bounded): the ONE size send-back when the plan's sources cannot apply the size and the catalog has sources that can (at most 3, cheapest first by the caller). English, for the model. Null with none. */
export function sizeChoiceIssue(range: SizeRange, candidates: ReadonlyArray<{ id: string; wire: SizeWireEntry[]; inputs: Partial<Record<AskedKind, { path: string[] }>> }>): string | null {
  if (candidates.length === 0) return null;
  const each = candidates.slice(0, 3).map((c) => {
    const kinds = (Object.keys(c.inputs) as AskedKind[]).filter((k) => c.inputs[k]).map((k) => `${k}: ${c.inputs[k]!.path.join(".")}`);
    return `${c.id} (size: ${wireText(c.wire)}${kinds.length ? `; ${kinds.join("; ")}` : ""})`;
  }).join("; ");
  return `the customer asked for ${range.min}–${range.max} employees and the sources of this plan cannot apply it. These sources can, together with the customer's other conditions: ${each}. Sample one of them with ALL the customer's conditions and propose again. If none gives matching rows, propose this same plan again (it is kept) and the card will tell the customer the size is not guaranteed.`;
}

/** DT-20261202-size-next2 (RC1, D1.1): minimal shape of a declared condition input for wire validation. */
export interface ConditionInputSpec { path: string[]; value_type: "string_list" | "string" }

export interface ConditionWireMiss {
  stageKey: string;
  endpointId: string;
  via: SizeRecipe["via"];
  kind: AskedKind;
  path: string[];
  valueType: "string_list" | "string";
  reason: "missing" | "wrong_type";
  sentNear: string[];
}

function conditionValueStatus(got: unknown, valueType: "string_list" | "string"): "ok" | "missing" | "wrong_type" {
  if (got === undefined || got === null) return "missing";
  if (valueType === "string_list") {
    if (!Array.isArray(got)) return "wrong_type";
    if (got.length === 0) return "missing";
    return got.every((x) => typeof x === "string" && x.trim() !== "") ? "ok" : "wrong_type";
  }
  if (typeof got !== "string") return "wrong_type";
  return got.trim() !== "" ? "ok" : "missing";
}

function collectLeafPaths(val: unknown, prefix: string[], out: string[]): void {
  if (typeof val === "object" && val !== null && !Array.isArray(val)) {
    for (const k of Object.keys(val as Record<string, unknown>)) {
      collectLeafPaths((val as Record<string, unknown>)[k], [...prefix, k], out);
    }
    return;
  }
  if (prefix.length > 0) out.push(prefix.join("."));
}

/** DT-20261202-size-next2 (RC1, D1.1): every delivery recipe whose endpoint declares an asked kind must send a non-empty value of the declared type at the declared path. */
export function conditionWireMisses(
  stages: ReadonlyArray<SizeStage>,
  kinds: ReadonlyArray<AskedKind>,
  inputsOf: (endpointId: string) => Partial<Record<AskedKind, ConditionInputSpec>> | null,
): ConditionWireMiss[] {
  if (kinds.length === 0) return [];
  const misses: ConditionWireMiss[] = [];
  for (const recipe of deliveryRecipesOf(stages)) {
    const inputs = inputsOf(recipe.endpointId);
    if (!inputs) continue;
    const declaredDotPaths = new Set(
      (Object.values(inputs) as Array<ConditionInputSpec | undefined>)
        .filter((v): v is ConditionInputSpec => Boolean(v))
        .map((v) => v.path.join(".")),
    );
    for (const kind of kinds) {
      const spec = inputs[kind];
      if (!spec) continue;
      const status = conditionValueStatus(valueAtPath(recipe.params, spec.path), spec.value_type);
      if (status === "ok") continue;
      const firstSeg = spec.path[0];
      const leaves: string[] = [];
      const rootVal = firstSeg ? valueAtPath(recipe.params, [firstSeg]) : undefined;
      if (rootVal !== undefined) collectLeafPaths(rootVal, [firstSeg], leaves);
      const sentNear = leaves.filter((p) => !declaredDotPaths.has(p)).slice(0, 4);
      misses.push({
        stageKey: recipe.stageKey,
        endpointId: recipe.endpointId,
        via: recipe.via,
        kind,
        path: spec.path,
        valueType: spec.value_type,
        reason: status,
        sentNear,
      });
    }
  }
  return misses;
}

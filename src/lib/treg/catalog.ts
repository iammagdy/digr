import { existsSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { normalizeArabic } from "../arabicNormalize";
import { PAUSED_PROVIDERS, getValidatedAdditions, type ValidatedCatalogAdditions } from "./blockList";
import priceSync from "../../../data/treg/price_sync.json";
import catalogIndex from "../../../data/treg/treg_catalog_index.json";
import endpointMetadataOverlay from "../../../data/treg/endpoint_metadata_overlay.json";
import declaredPriceCorrections from "../../../data/treg/declared_price_corrections.json";
import { applyPriceSync } from "./priceSyncFile";
import { DECLARED_INPUT_ENUMS, declaredInputNoteOf } from "./inputEnums";
import type { CatalogBill } from "./billRows";
import { CATALOG_PRICE_REV } from "./priceRev";
import { validateSizeInput, type SizeInput } from "../agentMission/sizeWire";
import { jobConfigOf } from "./asyncJobs";

/**
 * The TREG catalog as DATA: a local snapshot (data/treg/treg_catalog_sellable.json, 3,276 endpoints with inputs, cost, observed stats, siblings, a test request, the
 * list and cursor paths, the item fields and a trimmed example answer) read with NO network call. Own-account endpoints, write actions and paused providers were
 * removed from the snapshot; the write actions are kept apart (data/treg/treg_write_actions.json) so they can be refused by name.
 *
 * Nothing here is wired into the chat or the worker (PR B is flag-free data and readers). The snapshot is large (10 MB): it is read lazily, once per process, and only
 * by code that asks for it. Whether the deployed function can see `data/` (file tracing) is NOT PROVEN and must be settled before any wiring.
 *
 * Field TYPES in an example can differ from a live call (anyapi.x.user.posts: the example has isReply as a boolean and createdUtc as a number; live rows carry the
 * text «True»/«False» and Unix seconds as text), and `cursor_path` is not complete (the same endpoint's cursor sits at output.data.nextCursor while the file says null):
 * `shapeReader.ts` never trusts one hint alone.
 */

export interface EndpointQuerySyntax {
  operators_supported: string[];
  operators_rejected: string[];
  notes: string | null;
}

export interface EndpointPaginationContract {
  cursor_in_param: string | null;
  cursor_out_path?: string | null;
  cursor_out_path_rest: string | null;
  cursor_out_path_mcp: string | null;
  mcp_cursor_out_path?: string | null;
  default_page_size: number | null;
  max_page_size: number | null;
  max_page_size_semantics: string | null;
  automated_paging_ready: boolean | null;
  stop_rule: string | null;
}

export interface EndpointAdapterContract {
  endpoint_id: string;
  best_for?: string | null;
  not_for?: string | null;
  query_syntax?: EndpointQuerySyntax;
  date_filter?: { supported: boolean | null; syntax: string | null; notes?: string | null } | null;
  pagination?: EndpointPaginationContract;
  results_path?: string | null;
  mcp_results_path?: string | null;
  dedupe_key?: string | null;
  row_entity_kind?: string | null;
  history_depth?: string | null;
  needs_session?: boolean;
  current_status?: "working" | "degraded" | "failing" | null;
  status_scope?: string | null;
  common_errors_and_fix?: Array<{ error: string; fix: string }>;
  billing?: {
    listed_usd_per_call?: number | null;
    actual_cost_varies?: boolean;
    settled_cost_mcp_field?: string;
    settled_cost_rest_header?: string;
    type?: string | null;
    value?: number | null;
    currency?: string | null;
    per?: number | null;
    unit?: string | null;
    source?: string | null;
    confidence?: string | null;
    note?: string | null;
    usd?: number | null;
  } | null;
  known_contract_discrepancies?: string[];
  [key: string]: unknown;
}

export interface CatalogNestedField {
  type: string;
  example?: unknown;
  note?: string;
}

export interface CatalogInput {
  name: string;
  in: string | null;
  type: string | null;
  required: boolean;
  enum: unknown[] | null;
  minimum: number | null;
  maximum: number | null;
  default: unknown;
  example: unknown;
  note: string | null;
  fields?: Record<string, CatalogNestedField>;
}

export interface CatalogCost {
  unit: string | null;
  usd: number | null;
  type: string | null;
  currency: string | null;
  value: number | null;
  per: number | null;
  billing_note: string | null;
  failed_or_empty_billed: string | null;
  /**
   * THE DECLARED BASIS (DT-20261212-catalog-cost-drift PR-2, D-0549/D-0551): set ONLY by a declared correction (the snapshot never has them). `page_priced`: one call is billed as one page whatever rows it returns, and a page returns
   * `rows_per_page_measured` rows at most (measured); `min_call_usd` / `max_call_usd`: what one call is billed at least / at most; `reported_charge`: where the answer reports the call's own charge.
   */
  page_priced?: boolean;
  rows_per_page_measured?: number;
  min_call_usd?: number;
  max_call_usd?: number;
  reported_charge?: { path: string };
  /** DT-20261216-treg-hold-header: TREG's published worst-case hold for ONE call (its catalog `worst_case`, in USD). Set ONLY by a price-sync entry (`now.hold_usd`); always above `usd`. */
  hold_usd?: number;
  /** DT-20261218-treg-price-holds (D-0649): how TREG bills and holds ONE call (rows field, blocks, a call fee), set ONLY by a price-sync entry (`now.bill`); see billRows.ts. */
  bill?: CatalogBill;
}

export interface CatalogItemField { type: string; example: string }

export interface CatalogEndpoint {
  id: string;
  provider: string;
  platform: string;
  category: string | null;
  capability: string | null;
  name: string;
  summary: string | null;
  method: "GET" | "POST" | string;
  path: string;
  kind: "direct" | "routed" | string;
  tier: string | null;
  async: unknown;
  async_config: unknown;
  inputs: CatalogInput[];
  pagination: string[];
  cost: CatalogCost | null;
  observed: (Record<string, unknown> & { diger_calls?: number; diger_hits?: number }) | null;
  scope: string;
  cost_confidence: string | null;
  siblings: string[];
  test_request: Record<string, unknown> | null;
  /** The path of the result list in an answer, «root» for a bare array, «NOT FOUND» when the snapshot could not find one, null when it had no example. */
  list_path: string | null;
  /** Reviewed overlay only. One record in the answer. The snapshot `list_path` stays as stored. */
  record_path?: string | null;
  cursor_path: string | null;
  item_fields: Record<string, CatalogItemField> | null;
  example_response_trimmed: unknown;
  adapter_contract?: EndpointAdapterContract | null;
  item_noun_ar?: {
    singular: string;
    dual: string;
    dual_gen: string;
    plural: string;
    tamyiz: string;
    feminine: boolean;
  };
  session_restriction?: {
    param: string;
    allowed_pattern: string;
    message: string;
  };
  /**
   * O-FIBER-NOPLAN P3: the LINKS this route gives (today: a person's profile link). The planner reads them to know what can follow this route (the capability that takes such a link as its input), so a route that gives only part of
   * the request is known from the catalog's own metadata and never from a name list.
   */
  output_links?: Array<{ kind: "person_profile_url"; platform: string }>;
};

export interface TregCatalog {
  source: string;
  count: number;
  excluded: { own_account: number; write: number; paused: number };
  endpoints: CatalogEndpoint[];
  byId: ReadonlyMap<string, CatalogEndpoint>;
  /** The ids of the write actions (create, edit, delete, post, reply, send…): never sellable. */
  writeIds: ReadonlySet<string>;
  withdrawnIds?: ReadonlySet<string>;
  /** Withdrawn tools TREG itself marks retired: its router no longer reaches them. */
  retiredIds?: ReadonlySet<string>;
}

export function normalizePaginationContract(p: any): EndpointPaginationContract | undefined {
  if (!p || typeof p !== "object") return undefined;
  const cursor_out_rest = p.cursor_out_path_rest ?? p.cursor_out_path ?? null;
  const cursor_out_mcp = p.cursor_out_path_mcp ?? p.mcp_cursor_out_path ?? null;
  return {
    ...p,
    cursor_in_param: p.cursor_in_param ?? null,
    cursor_out_path: cursor_out_rest,
    cursor_out_path_rest: cursor_out_rest,
    cursor_out_path_mcp: cursor_out_mcp,
    mcp_cursor_out_path: cursor_out_mcp,
    default_page_size: typeof p.default_page_size === "number" ? p.default_page_size : (p.default_page_size === null ? null : 20),
    max_page_size: typeof p.max_page_size === "number" ? p.max_page_size : null,
    max_page_size_semantics: p.max_page_size_semantics ?? null,
    automated_paging_ready: typeof p.automated_paging_ready === "boolean" ? p.automated_paging_ready : null,
    stop_rule: p.stop_rule ?? null,
  };
}

export function normalizeQuerySyntax(q: any): EndpointQuerySyntax | undefined {
  if (!q || typeof q !== "object") return undefined;
  return {
    operators_supported: Array.isArray(q.operators_supported) ? q.operators_supported : [],
    operators_rejected: Array.isArray(q.operators_rejected) ? q.operators_rejected : [],
    notes: q.notes ?? null,
  };
}

export function normalizeAdapterContract(raw: any): EndpointAdapterContract {
  return {
    ...raw,
    endpoint_id: String(raw.endpoint_id),
    best_for: raw.best_for ?? null,
    not_for: raw.not_for ?? null,
    query_syntax: normalizeQuerySyntax(raw.query_syntax),
    date_filter: raw.date_filter ? {
      supported: typeof raw.date_filter.supported === "boolean" ? raw.date_filter.supported : null,
      syntax: raw.date_filter.syntax ?? null,
      notes: raw.date_filter.notes ?? null,
    } : null,
    pagination: normalizePaginationContract(raw.pagination),
    results_path: raw.results_path ?? null,
    mcp_results_path: raw.mcp_results_path ?? null,
    dedupe_key: raw.dedupe_key ?? null,
    row_entity_kind: raw.row_entity_kind ?? null,
    history_depth: raw.history_depth ?? null,
    needs_session: typeof raw.needs_session === "boolean" ? raw.needs_session : false,
    current_status: raw.current_status ?? null,
    status_scope: raw.status_scope ?? null,
    common_errors_and_fix: Array.isArray(raw.common_errors_and_fix) ? raw.common_errors_and_fix : [],
    billing: raw.billing ? {
      ...raw.billing,
      listed_usd_per_call: raw.billing.usd ?? raw.billing.listed_usd_per_call ?? raw.cost_per_call_usd ?? null,
      actual_cost_varies: raw.billing.actual_cost_varies ?? (raw.billing.type !== "fixed" && raw.billing.type !== "per_call"),
      settled_cost_mcp_field: raw.actual_treg_charge?.mcp_field ?? raw.billing.settled_cost_mcp_field,
      settled_cost_rest_header: raw.actual_treg_charge?.rest_header ?? raw.billing.settled_cost_rest_header,
    } : null,
    known_contract_discrepancies: Array.isArray(raw.known_contract_discrepancies) ? raw.known_contract_discrepancies : [],
  };
}

export function applyAdapterRegistry(catalog: TregCatalog, registryData: unknown): void {
  const data = registryData as { endpoints?: unknown[] } | undefined;
  if (!data || !Array.isArray(data.endpoints)) return;
  const contractMap = new Map<string, EndpointAdapterContract>();
  for (const raw of data.endpoints) {
    if (raw && typeof raw === "object" && typeof (raw as any).endpoint_id === "string") {
      contractMap.set((raw as any).endpoint_id, normalizeAdapterContract(raw));
    }
  }
  for (const endpoint of catalog.endpoints) {
    const contract = contractMap.get(endpoint.id);
    endpoint.adapter_contract = contract ?? null;
  }
}

/** Builds the catalog from the two parsed files. Pure (no file access), so tests can hand it a small snapshot. */
export function parseCatalog(snapshot: unknown, writeActions: unknown, adapterContracts?: unknown): TregCatalog {
  const s = snapshot as { source?: string; count?: number; excluded?: TregCatalog["excluded"]; endpoints?: CatalogEndpoint[] };
  if (!s || !Array.isArray(s.endpoints)) throw new Error("the catalog snapshot has no endpoints list");
  const byId = new Map<string, CatalogEndpoint>();
  for (const endpoint of s.endpoints) {
    if (!endpoint || typeof endpoint.id !== "string") throw new Error("a catalog endpoint has no id");
    if (byId.has(endpoint.id)) throw new Error(`duplicate catalog endpoint id ${endpoint.id}`);
    byId.set(endpoint.id, endpoint);
  }
  const writeIds = new Set<string>(Array.isArray(writeActions) ? (writeActions as Array<{ id?: string }>).map((w) => String(w?.id ?? "")).filter(Boolean) : []);
  const catalog: TregCatalog = {
    source: String(s.source ?? ""),
    count: Number(s.count ?? byId.size),
    excluded: s.excluded ?? { own_account: 0, write: 0, paused: 0 },
    endpoints: s.endpoints,
    byId,
    writeIds,
  };

  let contractsData = adapterContracts;
  if (contractsData === undefined) {
    const registryPath = path.join(process.cwd(), "data", "treg", "treg_research_endpoint_registry.json");
    try {
      if (existsSync(registryPath)) {
        contractsData = JSON.parse(readFileSync(registryPath, "utf-8"));
      }
    } catch {
      // ignore
    }
  }

  if (contractsData) {
    applyAdapterRegistry(catalog, contractsData);
  } else {
    for (const endpoint of catalog.endpoints) {
      if (endpoint.adapter_contract === undefined) {
        endpoint.adapter_contract = null;
      }
    }
  }

  return catalog;
}

const warnedInvalidOutputLinks = new Set<string>();

export function applyEndpointMetadataOverlay(catalog: TregCatalog): void {
  for (const [id, meta] of Object.entries(endpointMetadataOverlay as Record<string, any>)) {
    const ep = catalog.byId.get(id);
    if (!ep) continue;
    if (meta.item_noun_ar) (ep as any).item_noun_ar = meta.item_noun_ar;
    if (meta.record_path !== undefined) {
      if (typeof meta.record_path !== "string" || !/^(root|(?:[A-Za-z_][\w]*\.)*[A-Za-z_][\w]*)$/.test(meta.record_path)) throw new Error(`endpoint metadata overlay for ${id}: record_path is not a path`);
      (ep as { record_path?: string }).record_path = meta.record_path;
    }
    if (meta.session_restriction) (ep as any).session_restriction = meta.session_restriction;
    if (meta.observed && typeof meta.observed === "object") {
      ep.observed = { ...((ep.observed as Record<string, unknown> | null) ?? {}), ...meta.observed };
    }
    // O-GH-LIST F1.3: a reviewed job config for an endpoint whose snapshot has none; anything else fails the load (CI catches a bad entry)
    if (meta.async_config !== undefined) {
      if (ep.async_config != null) throw new Error(`endpoint metadata overlay for ${id}: the snapshot already has an async_config`);
      if (jobConfigOf({ async_config: meta.async_config }) === null) throw new Error(`endpoint metadata overlay for ${id}: async_config is not a valid job config`);
      if (!catalog.byId.has(meta.async_config.poll.endpoint)) throw new Error(`endpoint metadata overlay for ${id}: poll endpoint is not in the snapshot`);
      ep.async_config = meta.async_config;
    }
    // O-FIBER-NOPLAN P3: copy output_links from overlay when valid
    if (meta.output_links !== undefined) {
      const links = meta.output_links;
      const platforms = platformKeysOf();
      const ok = Array.isArray(links) && links.length > 0 && links.every((l: any) => l && l.kind === "person_profile_url" && typeof l.platform === "string" && platforms.has(l.platform));
      if (ok) ep.output_links = links.map((l: any) => ({ kind: "person_profile_url" as const, platform: String(l.platform) }));
      else if (!warnedInvalidOutputLinks.has(id)) { warnedInvalidOutputLinks.add(id); console.warn(`output_links_invalid ${id}`); }
    }
    // DT-20261220-fiber-both-price: a reviewed narrowing of an input's values (the planner and the agent see only these; the gateway refuses any other value)
    for (const [name, allowed] of Object.entries(DECLARED_INPUT_ENUMS[id] ?? {})) {
      const input = ep.inputs.find((i) => i.name === name);
      if (!input) throw new Error(`endpoint metadata overlay for ${id}: input ${name} is not in the snapshot`);
      input.enum = [...allowed];
      const note = declaredInputNoteOf(id, name);
      if (note) input.note = note;
    }
  }
}

/**
 * INPUTS THE PROVIDER ACCEPTS THAT THE ATTACHED SNAPSHOT DOES NOT LIST (round 8).
 * Loaded from data/treg/endpoint_metadata_overlay.json overlay.
 */
function getDeclaredExtraInputs(): Record<string, ReadonlyArray<CatalogInput>> {
  const map: Record<string, ReadonlyArray<CatalogInput>> = {};
  for (const [id, meta] of Object.entries(endpointMetadataOverlay as Record<string, any>)) {
    if (meta.extra_inputs) map[id] = meta.extra_inputs;
  }
  return map;
}
export const DECLARED_EXTRA_INPUTS: Readonly<Record<string, ReadonlyArray<CatalogInput>>> = getDeclaredExtraInputs();

/**
 * Nested object-field schemas omitted by the pinned catalog snapshot (D-0086):
 * Loaded from data/treg/endpoint_metadata_overlay.json overlay.
 */
function getDeclaredInputShapes(): Record<string, Readonly<Record<string, { example?: unknown; fields?: Record<string, CatalogNestedField> }>>> {
  const map: Record<string, Record<string, { example?: unknown; fields?: Record<string, CatalogNestedField> }>> = {};
  for (const [id, meta] of Object.entries(endpointMetadataOverlay as Record<string, any>)) {
    if (meta.input_shapes) map[id] = meta.input_shapes;
  }
  return map;
}
export const DECLARED_INPUT_SHAPES: Readonly<Record<string, Readonly<Record<string, { example?: unknown; fields?: Record<string, CatalogNestedField> }>>>> = getDeclaredInputShapes();

/**
 * D-0371 SIZE INPUTS: the reviewed exact headcount wire of a company source (`size_input` in data/treg/endpoint_metadata_overlay.json). An entry without the shape is dropped (never enforced) with a log line.
 */
function getDeclaredSizeInputs(): Record<string, SizeInput> {
  const map: Record<string, SizeInput> = {};
  for (const [id, meta] of Object.entries(endpointMetadataOverlay as Record<string, any>)) {
    if (meta.size_input === undefined) continue;
    const valid = validateSizeInput(meta.size_input);
    if (valid) map[id] = valid;
    else console.warn(`size_input_invalid ${id}`);
  }
  return map;
}
export const DECLARED_SIZE_INPUTS: Readonly<Record<string, SizeInput>> = getDeclaredSizeInputs();
/** The reviewed size marker of an endpoint, or null (no marker: the endpoint is allowed and the card says the size is not guaranteed). */
export const declaredSizeInputOf = (endpointId: string): SizeInput | null => (Object.prototype.hasOwnProperty.call(DECLARED_SIZE_INPUTS, endpointId) ? DECLARED_SIZE_INPUTS[endpointId] : null);

function declareExtraInputs(catalog: TregCatalog): void {
  for (const [id, inputs] of Object.entries(DECLARED_EXTRA_INPUTS)) {
    const endpoint = catalog.byId.get(id);
    if (!endpoint) continue;
    for (const input of inputs) if (!endpoint.inputs.some((i) => i.name === input.name)) endpoint.inputs = [...endpoint.inputs, { ...input }].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  }
  for (const [id, shapes] of Object.entries(DECLARED_INPUT_SHAPES)) {
    const endpoint = catalog.byId.get(id);
    if (!endpoint) continue;
    endpoint.inputs = endpoint.inputs.map((inp) => {
      const patch = shapes[inp.name];
      if (!patch) return inp;
      return {
        ...inp,
        ...(inp.example === null && patch.example !== undefined ? { example: patch.example } : {}),
        ...(patch.fields ? { fields: { ...(inp.fields ?? {}), ...patch.fields } } : {}),
      };
    });
  }
}

/**
 * STORED PRICES AND LIMITS THAT THE PINNED SNAPSHOT HAS WRONG (DT-20261119-11, D-0135/D-0137; DT-20261119-12 reuses this layer for the other stale prices). The snapshot is pinned byte for byte and never edited, so a corrected
 * value is declared here and applied when the catalog is loaded, to ONE endpoint object that every reader shares (the gateway's estimate, the price of a plan, the planner's ranking and what the model is told).
 * Each entry names the WHOLE tuple it expects (`was`: unit, price and the size input's default / minimum / maximum) and the tuple it sets (`now`). A snapshot that already holds `now` is left alone; one that holds anything else, or lacks the endpoint, THROWS
 * (a refreshed snapshot with a surprise must never leave a stale rate silently in force: a human decides, and the test of this layer fails first).
 */
export interface PriceTuple {
  unit: string | null;
  usd: number | null;
  /** The size input of the endpoint (by name): its default, minimum and maximum. */
  input?: { name: string; default: unknown; minimum: unknown; maximum: unknown };
  /** The catalog's words on whether a failed or empty call is billed (`cost.failed_or_empty_billed`); compared and written only when the correction names it. */
  failed_or_empty_billed?: string;
  /** The catalog's billing type and its `per` (DT-20261212-catalog-cost-drift PR-2): compared and written only when the correction names them. */
  type?: string | null;
  per?: number | null;
  /** The declared basis this correction sets (`now` only; CatalogCost's declared fields): written as given, never read from a snapshot. */
  basis?: Pick<CatalogCost, "page_priced" | "rows_per_page_measured" | "min_call_usd" | "max_call_usd" | "reported_charge">;
}
/**
 * `sinceRev` (DT-20261212-r6-oldpath, Gate 1 r1 P0-2): the catalog price revision this correction first took effect in. A card priced under an older revision that depends on this endpoint (a stage, its recipe or alternative, or a priced
 * contact helper), or on a routed endpoint whose price is read from it, is re-quoted at approval; a card that depends on none of them is not. Absent on the corrections of revisions 1 to 3 (their frozen rule: catalogPriceGuard.ts).
 */
export interface PriceCorrection { id: string; why: string; was: PriceTuple; now: PriceTuple; sinceRev?: number; quoteFloor?: true }
export { CATALOG_PRICE_REV } from "./priceRev";
export const DECLARED_PRICE_CORRECTIONS: ReadonlyArray<PriceCorrection> = [
  { id: "findymail.search.employees", why: "TREG's live page: billed PER PERSON (1 credit per contact), `count` default 1, maximum 3; the snapshot says a per-call unit and no limits (D-0135); TREG's finder credit rose to 0.049 USD on 2026-12-22 (revision 13, D-0781); back to 0.0198 USD on 2026-12-30 (revision 17, D-0838)",
    was: { unit: "call", usd: 0.0198, input: { name: "count", default: null, minimum: null, maximum: null } }, now: { unit: "result", usd: 0.0198, input: { name: "count", default: 1, minimum: 1, maximum: 3 } }, sinceRev: 17 },
  // DT-20261219-treg-undercharge-sweep (D-0651, G2): employee-finder and people.search moved to the price sync (same 0.001 price, sealed rows and a request cap); waterfall-icp stays here unchanged (watch-only)
  ...["blitzapi.people.waterfall-icp"].map((id): PriceCorrection => ({ id, why: "TREG's live page and the 2026-11-14 provider sync: 0.001 USD per record (D-0135)", was: { unit: "record", usd: 0.000495 }, now: { unit: "record", usd: 0.001 } })),  // DT-20261208-crawl4ai-fix (D-0521, per page): TREG's live price is 0.25 credit a crawl + 0.25 a page, settled by the finished job's usage.cost; $0.0005 a delivered page covers the crawl fee for any page count, and one crawl reads 25 pages at most
  // DT-20261218-treg-price-holds (D-0649): TREG's public metadata 2026-12-18 bills 0.38 credit a crawl + 0.38 a page; the crawl fee is a minimum per call (0.0019 USD) and a floor on every quote, re-quoted from revision 7
  { id: "crawl4ai.web.crawl", why: "TREG live 2026-12-18: 0.38 credit a crawl + 0.38 a page (per_result), settled by the finished job's usage.cost; priced per delivered page with a 0.0019 USD minimum per crawl, 25 pages a crawl at most (D-0521, D-0649)",
    was: { unit: "call", usd: 0.07515, input: { name: "max_pages", default: 100, minimum: null, maximum: 500 } }, now: { unit: "result", usd: 0.0005, input: { name: "max_pages", default: 25, minimum: 1, maximum: 25 }, basis: { min_call_usd: 0.0019 } }, sinceRev: 7, quoteFloor: true },
  // DT-20261212-r6-oldpath (D-0535 and amendment 1): the revision-4 corrections (the Sixtyfour reverse-email miss billing and the 0.30 USD credit) are DATA in data/treg/declared_price_corrections.json (D-0086: no provider ids in code);
  // every call is costed at that price (no hit discount), so a billed miss is in the estimate and the hold; the customer still pays only for delivered rows
  ...(declaredPriceCorrections.corrections as ReadonlyArray<PriceCorrection>),
];

const sameValue = (a: unknown, b: unknown): boolean => (a ?? null) === (b ?? null);
const billedWordsOf = (e: CatalogEndpoint): string | null => {
  const v = (e.cost as { failed_or_empty_billed?: unknown } | null | undefined)?.failed_or_empty_billed;
  return typeof v === "string" ? v : null;
};
function tupleOf(e: CatalogEndpoint, ref: PriceTuple): PriceTuple {
  const input = ref.input;
  const i = input ? e.inputs.find((x) => x.name === input.name) : undefined;
  const billed = ref.failed_or_empty_billed !== undefined ? billedWordsOf(e) : null;
  return { unit: e.cost?.unit ?? null, usd: e.cost?.usd ?? null, ...(input ? { input: { name: input.name, default: i?.default ?? null, minimum: i?.minimum ?? null, maximum: i?.maximum ?? null } } : {}), ...(billed !== null ? { failed_or_empty_billed: billed } : {}),
    ...(ref.type !== undefined ? { type: e.cost?.type ?? null } : {}), ...(ref.per !== undefined ? { per: e.cost?.per ?? null } : {}) };
}
const tuplesEqual = (a: PriceTuple, b: PriceTuple): boolean => sameValue(a.unit, b.unit) && sameValue(a.usd, b.usd) && (!b.input || (!!a.input && sameValue(a.input.default, b.input.default) && sameValue(a.input.minimum, b.input.minimum) && sameValue(a.input.maximum, b.input.maximum)))
  && (b.failed_or_empty_billed === undefined || sameValue(a.failed_or_empty_billed, b.failed_or_empty_billed))
  && (b.type === undefined || sameValue(a.type, b.type)) && (b.per === undefined || sameValue(a.per, b.per));

/** Applies the corrections to a catalog object. Returns what happened per entry; throws on a missing endpoint or an unexpected tuple. Pure apart from the catalog it is given (tests pass a fresh parse). */
export function applyPriceCorrections(catalog: TregCatalog, corrections: ReadonlyArray<PriceCorrection> = DECLARED_PRICE_CORRECTIONS): Array<{ id: string; state: "applied" | "already_correct" }> {
  const out: Array<{ id: string; state: "applied" | "already_correct" }> = [];
  for (const c of corrections) {
    const e = catalog.byId.get(c.id);
    if (!e) throw new Error(`catalog price correction for ${c.id}: the endpoint is not in the snapshot`);
    const have = tupleOf(e, c.was);
    if (tuplesEqual(have, c.now) && !tuplesEqual(have, c.was)) { out.push({ id: c.id, state: "already_correct" }); continue; }
    if (!tuplesEqual(have, c.was)) throw new Error(`catalog price correction for ${c.id}: the snapshot holds ${JSON.stringify(have)}, expected ${JSON.stringify(c.was)} (or the corrected ${JSON.stringify(c.now)}): decide before the next load`);
    if (e.cost) e.cost = { ...e.cost, unit: c.now.unit, usd: c.now.usd, ...(c.now.failed_or_empty_billed !== undefined ? { failed_or_empty_billed: c.now.failed_or_empty_billed } : {}),
      ...(c.now.type !== undefined ? { type: c.now.type } : {}), ...(c.now.per !== undefined ? { per: c.now.per } : {}), ...(c.now.basis ?? {}) };
    if (c.now.input) {
      const name = c.now.input.name;
      e.inputs = e.inputs.map((i) => (i.name === name ? { ...i, default: c.now.input!.default, minimum: c.now.input!.minimum as number | null, maximum: c.now.input!.maximum as number | null } : i));
    }
    out.push({ id: c.id, state: "applied" });
  }
  return out;
}

export const PINNED_PRICE_IDS: ReadonlySet<string> = new Set(DECLARED_PRICE_CORRECTIONS.map((entry) => entry.id));
/**
 * THE QUOTE FLOOR (DT-20261212-catalog-cost-drift PR-2, r2 P0-2): the corrected endpoints whose declared price is a FLOOR on every quote. A sample saved before the correction (or a cheaper one measured after it) never prices
 * a card below the declared basis: every quoting path takes the larger of the two (modelPlanner/pricing.ts `declaredFloorRowUsd`). From the correction data (`quoteFloor`) and, DT-20261219-treg-undercharge-sweep C7,
 * every price-sync entry whose `now.quote_floor` is true: no id is named here.
 */
export const QUOTE_FLOOR_IDS: ReadonlySet<string> = new Set([
  ...DECLARED_PRICE_CORRECTIONS.filter((entry) => entry.quoteFloor === true).map((entry) => entry.id),
  ...(priceSync.entries as unknown as ReadonlyArray<{ id: string; now?: { quote_floor?: unknown } }>).filter((entry) => entry.now?.quote_floor === true).map((entry) => entry.id),
]);
/**
 * A CAP-ONLY ENTRY (DT-20261219-treg-undercharge-sweep B2, D-0654): no `sinceRev`, the same unit and price as `was`, and nothing in `now` but the price and a bill that holds only
 * `request_cap_x`. It moves no price, so it re-quotes no card, not even under the frozen rule of revisions 1 to 3 (catalogPriceGuard.ts LEGACY_GLOBAL_PRICE_REV).
 */
export function isCapOnlyEntry(entry: { sinceRev?: unknown; was?: { unit?: unknown; usd?: unknown }; now?: Record<string, unknown> }): boolean {
  const now = entry.now;
  if (entry.sinceRev !== undefined || !now || now.unit !== entry.was?.unit || now.usd !== entry.was?.usd) return false;
  if (Object.keys(now).some((k) => k !== "unit" && k !== "usd" && k !== "bill")) return false;
  const bill = now.bill;
  return typeof bill === "object" && bill !== null && !Array.isArray(bill) && Object.keys(bill).length === 1 && "request_cap_x" in bill;
}
/** The price-sync ids whose entry moves a price (every entry but a cap-only one): the frozen legacy re-quote rule reads this set. */
export const SYNCED_PRICE_IDS: ReadonlySet<string> = new Set((priceSync.entries as unknown as ReadonlyArray<Parameters<typeof isCapOnlyEntry>[0] & { id: string }>).filter((entry) => !isCapOnlyEntry(entry)).map((entry) => entry.id));
/** A price-sync entry that says which revision its change took effect in (`sinceRev`, DT-20261218-treg-price-holds P1-1) and the price it replaced: read by catalogPriceGuard.ts `priceChangedSince`. */
export interface SyncedPriceSince { id: string; sinceRev: number; wasUsd: number | null }
export const SYNCED_PRICE_SINCE: ReadonlyArray<SyncedPriceSince> = (priceSync.entries as unknown as ReadonlyArray<{ id: string; sinceRev?: number; was: { usd: number | null } }>)
  .filter((entry) => typeof entry.sinceRev === "number").map((entry) => ({ id: entry.id, sinceRev: entry.sinceRev!, wasUsd: entry.was.usd }));

const cache = new Map<string, TregCatalog>();
const defaultDir = () => path.join(process.cwd(), "data", "treg");

/** The immutable input to the runtime overlay and to each weekly rebuild. */
export function loadTregPriceBaseline(options: { dir?: string; additions?: ValidatedCatalogAdditions } = {}): TregCatalog {
  const dir = options.dir ?? defaultDir();
  const snapshotBytes = readFileSync(path.join(dir, "treg_catalog_sellable.json"));
  const snapshot = JSON.parse(snapshotBytes.toString("utf-8"));
  const writes = JSON.parse(readFileSync(path.join(dir, "treg_write_actions.json"), "utf-8"));
  let adapterContracts: any = undefined;
  const regPath = path.join(dir, "treg_research_endpoint_registry.json");
  try {
    if (existsSync(regPath)) {
      adapterContracts = JSON.parse(readFileSync(regPath, "utf-8"));
    }
  } catch {
    // fallback
  }

  const additions = options.additions ?? getValidatedAdditions();
  const isBundled = path.resolve(dir) === path.resolve(defaultDir());
  const snapshotSha = createHash("sha256").update(snapshotBytes).digest("hex");
  const isVerifiedBundled = isBundled && snapshotSha === catalogIndex.source.sha256;

  let mergedSnapshot = snapshot;
  if (isVerifiedBundled && additions.valid && additions.endpoints.length > 0) {
    mergedSnapshot = {
      ...snapshot,
      count: (snapshot.count ?? snapshot.endpoints.length) + additions.endpoints.length,
      endpoints: [...snapshot.endpoints, ...additions.endpoints],
    };
    if (adapterContracts && Array.isArray(adapterContracts.endpoints)) {
      adapterContracts = {
        ...adapterContracts,
        endpoints: [...adapterContracts.endpoints, ...additions.contracts],
      };
    } else {
      adapterContracts = {
        endpoints: [...additions.contracts],
      };
    }
  }

  const catalog = parseCatalog(mergedSnapshot, writes, adapterContracts);
  applyEndpointMetadataOverlay(catalog);
  declareExtraInputs(catalog);
  applyPriceCorrections(catalog);
  return catalog;
}

/** Loads the bundled overlay. The CLI supplies an explicit file to check proposed bytes cold. */
export function loadTregCatalog(options: { dir?: string; syncFile?: string; additions?: ValidatedCatalogAdditions } = {}): TregCatalog {
  const { dir = defaultDir(), syncFile, additions } = options;
  const hit = syncFile === undefined && additions === undefined ? cache.get(dir) : undefined;
  if (hit) return hit;
  const catalog = loadTregPriceBaseline({ dir, additions });
  const overlay: unknown = syncFile === undefined ? priceSync : JSON.parse(readFileSync(syncFile, "utf-8"));
  const file = applyPriceSync(catalog, overlay, PINNED_PRICE_IDS);
  if (syncFile === undefined && file.revision !== CATALOG_PRICE_REV) throw new Error("catalog price revision disagrees with the price sync file");
  if (syncFile === undefined && additions === undefined) cache.set(dir, catalog);
  return catalog;
}

/** For tests: forgets what was read. */
export function clearTregCatalogCache(): void {
  cache.clear();
}

/**
 * May this endpoint be sold and called? Only an endpoint that is IN the sellable snapshot, is not a write action and is not an own-account endpoint. An id the
 * catalog does not know is not sellable (a model made it up, or it is an own-account or paused endpoint that was removed from the snapshot).
 */
export function isSellable(id: string, catalog: TregCatalog = loadTregCatalog()): boolean {
  const key = String(id ?? "").trim();
  if (!key || catalog.writeIds.has(key) || catalog.withdrawnIds?.has(key)) return false;
  const endpoint = catalog.byId.get(key);
  if (!endpoint) return false;
  if (String(endpoint.scope ?? "").toLowerCase() === "own_account") return false;
  const provider = String(endpoint.provider ?? "").toLowerCase();
  return !PAUSED_PROVIDERS.includes(provider) && !PAUSED_PROVIDERS.includes(key.split(".")[0].toLowerCase()); // paused providers (apollo, datagma) are blocked by name, as in the hard block list
}

/** The full catalog entry of a SELLABLE endpoint (inputs, cost, observed stats, siblings, test request, paths, example), or null. */
export function describeEndpoint(id: string, catalog: TregCatalog = loadTregCatalog()): CatalogEndpoint | null {
  return isSellable(id, catalog) ? catalog.byId.get(String(id).trim()) ?? null : null;
}

export interface CatalogHit {
  id: string;
  name: string;
  platform: string;
  category: string | null;
  capability: string | null;
  summary: string | null;
  method: string;
  score: number;
  costUsd: number | null;
  costUnit: string | null;
  kind: string;
  requiredInputs: string[];
  observedOkRate: number | null;
  observedSamples: number | null;
}

const WORD_SPLIT = /[^\p{L}\p{N}]+/u;

function tokens(text: string | null | undefined): string[] {
  return normalizeArabic(String(text ?? "")).split(WORD_SPLIT).filter(Boolean);
}

function scoreWord(word: string, e: CatalogEndpoint): number {
  let score = 0;
  const hit = (list: string[]) => list.includes(word) || (word.length >= 4 && list.some((t) => t.startsWith(word) || (t.length >= 4 && word.startsWith(t))));
  if (tokens(e.platform).includes(word)) score += 5;
  if (hit(tokens(e.capability))) score += 4;
  if (hit(tokens(e.name))) score += 3;
  if (hit(tokens(e.id))) score += 2;
  if (hit(tokens(e.category))) score += 1;
  if (hit(tokens(e.summary))) score += 1;
  return score;
}

function okRateOf(e: CatalogEndpoint): number | null {
  const v = (e.observed as { ok_rate?: unknown } | null)?.ok_rate;
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}
function samplesOf(e: CatalogEndpoint): number | null {
  const v = (e.observed as { samples?: unknown } | null)?.samples;
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

/**
 * Looks an endpoint up by platform and words (English words as the catalog writes them; the caller translates Arabic). Only SELLABLE endpoints are returned. Ranking: the words
 * found in the platform, capability, name, id, category and summary (in that order of weight), then core tier, then the observed success rate. A platform filter keeps
 * the endpoints of that platform only (case and Arabic-insensitive).
 */
export function catalogSearch(
  query: { platform?: string | null; words?: string[]; limit?: number },
  catalog: TregCatalog = loadTregCatalog(),
): CatalogHit[] {
  const platform = query.platform ? normalizeArabic(query.platform) : null;
  const words = (query.words ?? []).flatMap((w) => tokens(w));
  const limit = Math.max(1, Math.min(50, Math.floor(query.limit ?? 10)));
  const hits: Array<CatalogHit & { tierBonus: number }> = [];
  for (const e of catalog.endpoints) {
    if (!isSellable(e.id, catalog)) continue;
    if (platform && normalizeArabic(e.platform) !== platform) continue;
    let score = 0;
    for (const word of words) score += scoreWord(word, e);
    if (words.length > 0 && score === 0) continue;
    hits.push({
      id: e.id, name: e.name, platform: e.platform, category: e.category, capability: e.capability, summary: e.summary, method: e.method, score,
      costUsd: e.cost?.usd ?? null, costUnit: e.cost?.unit ?? null, kind: e.kind,
      requiredInputs: e.inputs.filter((i) => i.required).map((i) => i.name),
      observedOkRate: okRateOf(e), observedSamples: samplesOf(e),
      tierBonus: e.tier === "core" ? 1 : 0,
    });
  }
  // equal relevance: the core tier, then the observed success rate, then the CHEAPER call (a price of 0 is a routed wrapper whose price is a range: it is not «cheap»), then the id
  const price = (h: CatalogHit) => (h.costUsd !== null && h.costUsd > 0 ? h.costUsd : Number.POSITIVE_INFINITY);
  hits.sort((a, b) => b.score - a.score || b.tierBonus - a.tierBonus || (b.observedOkRate ?? 0) - (a.observedOkRate ?? 0) || price(a) - price(b) || a.id.localeCompare(b.id));
  return hits.slice(0, limit).map(({ tierBonus: _t, ...hit }) => hit);
}

/** The catalog price of one call or unit in USD; null when the snapshot has no price. A routed endpoint's price is a range the snapshot cannot state (cost 0 with a note). */
export function endpointCostUsd(e: CatalogEndpoint): number | null {
  const usd = e.cost?.usd;
  return typeof usd === "number" && Number.isFinite(usd) ? usd : null;
}

/** DT-20261216-treg-hold-header: the USD that TREG holds for ONE call of this endpoint (catalog data, `cost.hold_usd`), rounded UP to the micro-dollar; 0 when none is published. */
export const holdUsdOf = (endpoint: { cost?: { hold_usd?: number } | null } | null | undefined): number => {
  const h = Number(endpoint?.cost?.hold_usd);
  return Number.isFinite(h) && h > 0 ? Math.ceil(h * 1e6 - 1e-6) / 1e6 : 0;
};

/** O-FIBER-NOPLAN P3: the platforms metadata of the catalogue's own platforms file (scripts/catalog/platforms.json), read once per process. The file is the one the services catalogue reads
 * (src/lib/liveServicesCatalog.ts), so a platform named here is named by the product and never by a list written in code.
 */
let platformsCache: { keys: Set<string>; namesAr: Map<string, string> } | null = null;
function loadPlatformsMeta(): { keys: Set<string>; namesAr: Map<string, string> } {
  if (platformsCache) return platformsCache;
  const keys = new Set<string>();
  const namesAr = new Map<string, string>();
  try {
    const raw = JSON.parse(readFileSync(path.join(process.cwd(), "scripts", "catalog", "platforms.json"), "utf-8")) as {
      platforms?: Record<string, { nameAr?: unknown }>;
    };
    for (const [key, entry] of Object.entries(raw.platforms ?? {})) {
      keys.add(key);
      if (typeof entry?.nameAr === "string" && entry.nameAr.trim()) {
        namesAr.set(key, entry.nameAr.trim());
      }
    }
  } catch {
    // no platforms file: no link is accepted (the route simply gives no declared link)
  }
  platformsCache = { keys, namesAr };
  return platformsCache;
}

function platformKeysOf(): Set<string> {
  return loadPlatformsMeta().keys;
}

/** O-FIBER-NOPLAN P3: the Arabic name of a platform key, from the catalogue's own platforms file (never a list written in code). */
export function platformNameArOf(key: string): string {
  return loadPlatformsMeta().namesAr.get(key) ?? "";
}

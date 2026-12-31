import { z } from "zod";
import { catalogSearch, describeEndpoint, type CatalogEndpoint, type CatalogHit, type TregCatalog, loadTregCatalog } from "../treg/catalog";
import { nextCapabilitiesFor } from "../agentMission/childSources";
import { blockedEndpointReason } from "../treg/blockList";
import { jobPollIdsOf } from "../treg/asyncJobs";
import { categoryOf, policyVerdict, type AccountAccess } from "../treg/dataPolicy";
import { recordFieldsOf } from "../treg/recordFields";
import { digestFromCatalogExample } from "./digest";
import { SAMPLE_ROWS_REQUESTED } from "./constants";
import { ProposePlanSchema } from "./types";
import { declaredRowUsd, unitCost } from "./pricing";
import { applyReverseOrder } from "../treg/reverseOrder";

/** The tools the planning model gets. `catalog_search` and `describe_endpoint` are local (zero cost); `sample_call` is a REAL call under the exploration caps; `propose_plan` ends the loop when it validates. */
export const TOOL_NAMES = ["catalog_search", "describe_endpoint", "sample_call", "propose_plan"] as const;
export type ToolName = (typeof TOOL_NAMES)[number];

const inlineRefs = (schema: any): any => {
  if (Array.isArray(schema)) return schema.map(inlineRefs);
  if (schema && typeof schema === "object") {
    const out: any = {};
    for (const [k, v] of Object.entries(schema)) {
      if (k === "$schema" || k === "id") continue;
      out[k === "oneOf" ? "anyOf" : k] = inlineRefs(v);
    }
    return out;
  }
  return schema;
};

export function proposePlanJsonSchema(): Record<string, unknown> {
  return inlineRefs(z.toJSONSchema(ProposePlanSchema, { target: "draft-7", io: "input" }));
}

export function anthropicToolDefinitions(): Array<Record<string, unknown>> {
  return [
    {
      name: "catalog_search",
      description: "Search the data catalog (3,000+ endpoints) by platform and English words. Returns up to 10 endpoints with id, what it does, its price unit and its required inputs. Translate the customer's request into English search words; try the platform first (for example platform «tiktok», words [«comments»]).",
      input_schema: { type: "object", properties: { platform: { type: "string", description: "platform name as the catalog writes it (x, tiktok, instagram, facebook, youtube, linkedin, companies, people, web, google…)" }, words: { type: "array", items: { type: "string" }, description: "English words for the capability («comments», «user posts», «search»)" }, limit: { type: "integer", minimum: 1, maximum: 10 } }, required: ["words"] },
    },
    {
      name: "describe_endpoint",
      description: "The full description of ONE endpoint: its inputs (type, required, allowed values, maximum), its price unit, how it pages, and a trimmed example of its answer. Call it before you plan or sample an endpoint.",
      input_schema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
    },
    {
      name: "sample_call",
      description: "ONE real call of an endpoint with a small page, to see its REAL answer shape (the app pays for it, within a small limit; you do not know the price). Use values the customer gave (quote their words in `quote` for each customer value). Returns the list path, the cursor, the field names with types and three real rows. Use it once per endpoint you intend to plan; never to explore many endpoints.",
      input_schema: { type: "object", properties: { id: { type: "string" }, params: { type: "array", items: { type: "object", properties: { name: { type: "string" }, value: {}, source: { type: "string", enum: ["customer_text", "derived", "literal", "prior_step"] }, quote: { type: "string" } }, required: ["name", "source"] } }, limit: { type: "integer", minimum: 1, maximum: SAMPLE_ROWS_REQUESTED } }, required: ["id", "params"] },
    },
    {
      name: "propose_plan",
      description: "Propose the plan: one step (or two: a listing step, then a step run once per listed item). Every parameter has a source: customer_text (with the customer's exact words in `quote`), literal (a fixed choice like a sort order; never an account, link or id) or prior_step. Add a filter only for what the customer asked (an account's own posts, no replies, a period THE CUSTOMER STATED). Never add a period the customer did not state. If a required value is missing from the customer's words, do not call this: answer in Arabic with ONE short question instead.",
      input_schema: proposePlanJsonSchema(),
    },
  ];
}

const clip = (s: unknown, n: number): string => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);

/** «0.001 USD per call» for the model (internal: never shown to a customer). */
function costLabel(e: CatalogEndpoint, catalog: TregCatalog): string {
  const c = unitCost(e, catalog);
  if (!c) return "not priced (cannot be sold)";
  // DT-20261212-catalog-cost-drift PR-2: a declared per-call minimum or a page-priced call is said (absent on every other endpoint, whose label is unchanged)
  const declared = `${typeof c.minCallUsd === "number" ? ` (at least ${c.minCallUsd} USD a call)` : ""}${e.cost?.page_priced === true && Number(e.cost.rows_per_page_measured) > 0 ? ` (one page of up to ${e.cost.rows_per_page_measured} rows)` : ""}`;
  return `${c.usd} USD per ${c.unit}${e.kind === "routed" ? " (worst case of the providers behind it)" : ""}${declared}`;
}

/** What one record costs from this endpoint, as the planner shows it (USD): a per-record price as is; a per-call price over the rows a call usually returns (its page size, at most 20). Null when it has no usable price. */
export function estimatedCostPerRecordUsd(e: CatalogEndpoint, catalog: TregCatalog): number | null {
  const c = unitCost(e, catalog);
  if (!c) return null;
  if (c.unit === "record" && c.minCallUsd === undefined) return c.usd;
  const limit = e.inputs.find((i) => ["limit", "count", "page_size", "per_page", "size", "num", "max_results"].includes(i.name))?.maximum ?? 20;
  const pageRows = e.cost?.page_priced === true && Number(e.cost.rows_per_page_measured) > 0 ? Number(e.cost.rows_per_page_measured) : Math.max(1, Math.min(20, limit));
  return declaredRowUsd(e, c, pageRows);
}

/** One candidate as the planner sees it (the same shape for every ranking): its rank, price label, inputs and observed rate. */
export function catalogHitView(e: CatalogEndpoint, catalog: TregCatalog, rank: number, costPerRecordUsd: number | null, options: { allInputs?: boolean } = {}): Record<string, unknown> {
  return { rank, id: e.id, name: clip(e.name, 80), platform: e.platform, capability: e.capability, summary: clip(e.summary, 140), price: costLabel(e, catalog), costPerRecordUsd: costPerRecordUsd === null ? undefined : Number(costPerRecordUsd.toFixed(6)), requiredInputs: e.inputs.filter((i) => i.required).map((i) => i.name), inputs: (options.allInputs ? e.inputs : e.inputs.slice(0, 10)).map((i) => `${i.name}${i.required ? "*" : ""}${i.type ? `:${i.type}` : ""}`), okRate: (e.observed as Record<string, unknown> | null)?.ok_rate };
}

export interface SearchToolResult { hits: Array<Record<string, unknown>>; hidden: number; restrictedTop: boolean }

/** `catalog_search` for one account: an endpoint the account may not use (blocked, or sensitive for an account that is not verified) is never listed. */
export function toolCatalogSearch(input: { platform?: string; words?: string[]; limit?: number }, access: AccountAccess, catalog: TregCatalog = loadTregCatalog()): SearchToolResult {
  const limit = Math.max(1, Math.min(10, Math.floor(input.limit ?? 8)));
  const all: CatalogHit[] = catalogSearch({ platform: input.platform ?? null, words: Array.isArray(input.words) ? input.words.map(String) : [], limit: 50 }, catalog);
  const allowed = all.filter((h) => policyVerdict(h.id, access).allowed && !blockedEndpointReason(h.id));
  const priceable = allowed.filter((h) => { const e = catalog.byId.get(h.id); return e ? unitCost(e, catalog) !== null : false; });
  const top = all[0];
  const restrictedTop = Boolean(top) && (categoryOf(top.id) === "sensitive" && !policyVerdict(top.id, access).allowed);
  const hidden = all.length - allowed.length;
  // The candidates are shown SORTED BY COST PER RECORD, cheapest first (an endpoint priced per call is divided by the rows a call usually returns: its page size, up to 20), each with its rank.
  // Relevance still decides WHICH candidates are listed; cost decides their order. The model samples the cheapest one that suits the request first.
  const listed = priceable.slice(0, limit).map((h) => {
    const e = catalog.byId.get(h.id)!;
    return { hit: h, e, perRecord: estimatedCostPerRecordUsd(e, catalog) };
  }).sort((a, b) => (a.perRecord ?? Number.POSITIVE_INFINITY) - (b.perRecord ?? Number.POSITIVE_INFINITY) || a.hit.id.localeCompare(b.hit.id));
  // The reverse lookups a verified business may use keep the order live evidence gave (src/lib/treg/reverseOrder.ts), the same order as the admin's «بحث عكسي»; every other candidate keeps its cost place.
  const ordered = applyReverseOrder(listed, (x) => x.hit.id);
  return {
    restrictedTop,
    hidden,
    hits: ordered.map(({ hit: h, e, perRecord }, index) => ({ rank: index + 1, id: h.id, name: clip(h.name, 80), platform: h.platform, capability: h.capability, summary: clip(h.summary, 140), price: costLabel(e, catalog), costPerRecordUsd: perRecord === null ? undefined : Number(perRecord.toFixed(6)), requiredInputs: h.requiredInputs, inputs: e.inputs.slice(0, 10).map((i) => `${i.name}${i.required ? "*" : ""}${i.type ? `:${i.type}` : ""}`), okRate: h.observedOkRate })),
  };
}

export type DescribeToolResult = { ok: true; endpoint: Record<string, unknown> } | { ok: false; reason: "unknown" | "not_allowed"; message: string };

export function toolDescribeEndpoint(input: { id?: string }, access: AccountAccess, catalog: TregCatalog = loadTregCatalog(), recipe?: { slug: string; steps: unknown } | null): DescribeToolResult {
  const id = String(input.id ?? "").trim();
  const e = describeEndpoint(id, catalog);
  if (!e) return { ok: false, reason: "unknown", message: `«${id}» is not an endpoint of the catalog` };
  const verdict = policyVerdict(id, access);
  // DT-20261208-crawl4ai-fix: the status endpoint of a job-only source is read only by the gateway inside its job, never described or called on its own
  if (!verdict.allowed || blockedEndpointReason(id, e.scope) || jobPollIdsOf(catalog).has(id)) return { ok: false, reason: "not_allowed", message: "this endpoint cannot be used for this customer" };
  const example = digestFromCatalogExample(e);
  const recorded = recordFieldsOf(e);
  return {
    ok: true,
    endpoint: {
      id: e.id, name: clip(e.name, 120), platform: e.platform, capability: e.capability, summary: clip(e.summary, 300), method: e.method, kind: e.kind,
      price: costLabel(e, catalog), billingNote: clip(e.cost?.billing_note, 200),
      inputs: e.inputs.map((i) => ({ name: i.name, type: i.type, required: i.required, enum: i.enum ?? undefined, minimum: i.minimum ?? undefined, maximum: i.maximum ?? undefined, default: i.default ?? undefined, ...(i.example !== null && i.example !== undefined ? { example: i.example } : {}), ...(i.fields ? { fields: i.fields } : {}), note: clip(i.note, 140) })),
      pagination: e.pagination,
      listPath: typeof e.record_path === "string" && e.record_path !== "" ? (e.record_path === "root" ? null : e.record_path) : e.list_path,
      cursorPath: e.cursor_path,
      itemFields: recorded !== null ? recorded : (e.item_fields ? Object.fromEntries(Object.entries(e.item_fields).slice(0, 40).map(([k, v]) => [k, v.type])) : null),
      exampleRows: example ? example.digest.sampleRows.slice(0, 2) : null,
      observed: e.observed ? { samples: (e.observed as any).samples, okRate: (e.observed as any).ok_rate } : null,
      recipe: recipe ? { note: "a previous plan on this endpoint delivered rows with this field map; reuse it when it fits the request and you may skip sample_call", steps: recipe.steps } : undefined,
      // O-FIBER-NOPLAN P3: what this route GIVES is what can follow it (the catalog's own inputs say what a capability takes). A route that gives only part of the request is known from here, never from a name.
      ...(e.output_links && e.output_links.length > 0 ? {
        nextSteps: nextCapabilitiesFor(e, catalog, (id) => policyVerdict(id, access).allowed && !blockedEndpointReason(id)).map((n) => ({ capability: n.capability, endpoint_ids: n.endpoint_ids, gives_work_email: n.gives_work_email })),
        nextStepsNote: "This route does not return everything a request may ask (e.g. email). If the customer asked for more, call offer_partial instead of stopping.",
      } : {}),
      sensitiveCategory: verdict.category === "sensitive" ? "personal data: used only with a stated purpose" : undefined,
    },
  };
}


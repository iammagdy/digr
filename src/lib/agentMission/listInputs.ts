import type { CatalogEndpoint } from "../treg/catalog";
import { PER_RECORD_UNITS } from "../treg/billRows";
import { jobConfigOf } from "../treg/asyncJobs";
import { AGENT_MAX_DELIVERED_ROWS, PLANNING_LIST_SAMPLE_ITEMS } from "./constants";
import { countAr, itemNounOf } from "./itemNoun";
import { formatAr } from "../arabicDigits";
import { pointsAr } from "../pointsFormat";

/**
 * O-FIBER-NOPLAN PR-2 (HoCR G1-r1 P0-1, P2-1..P2-4): A CUSTOMER LIST sent to a per-record source (a github → linkedin lookup of 300 people).
 * The planning sample sends only its first items (a 300-person sample is a 300-record charge the planning money never covers: live msn_b652dc42),
 * and the recipe keeps the whole list, so the run reads every item the customer gave.
 */

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** The items of a list value: an array as it is, or the trimmed non-empty comma parts of a string (the gateway's own count, billRows.ts itemCount). */
export function listItemsOf(value: unknown): unknown[] | null {
  if (Array.isArray(value)) return value;
  if (typeof value === "string") return value.split(",").map((s) => s.trim()).filter(Boolean);
  return null;
}

/** The value cut to its first `n` items, in its own form (a string stays a comma string). */
function firstItems(value: unknown, n: number): unknown {
  if (Array.isArray(value)) return value.slice(0, n);
  if (typeof value === "string") return value.split(",").map((s) => s.trim()).filter(Boolean).slice(0, n).join(",");
  return value;
}

/**
 * The customer list a call of this endpoint carries: a PER-RECORD endpoint with exactly ONE required array input (the gateway's hold rule, gateway.ts requiredListItemsOf), and that input present.
 * Null for any other endpoint or request.
 */
export function listInputOf(endpoint: Pick<CatalogEndpoint, "cost" | "inputs"> | null | undefined, params: Record<string, unknown> | null | undefined): { param: string; items: unknown[]; total: number } | null {
  if (!endpoint || !isRecord(params)) return null;
  const param = listInputShapeOf(endpoint);
  if (param === null || !Object.prototype.hasOwnProperty.call(params, param)) return null;
  const items = listItemsOf(params[param]);
  if (!items) return null;
  return { param, items, total: items.length };
}

/** O-NOPLAN-ROUTE r2: the endpoint half of `listInputOf`: the name of its one required array input when it is billed per record; null otherwise. */
export function listInputShapeOf(endpoint: Pick<CatalogEndpoint, "cost" | "inputs"> | null | undefined): string | null {
  if (!endpoint) return null;
  if (!PER_RECORD_UNITS.has(String(endpoint.cost?.unit ?? "").toLowerCase())) return null;
  const lists = (endpoint.inputs ?? []).filter((i) => i.required === true && /^array/i.test(String(i.type ?? "")));
  if (lists.length !== 1 || !lists[0].name) return null;
  return lists[0].name;
}

/** D-0688: how many items a planning sample of this endpoint's customer list sends: the job's own `planning_sample_items` (1..PLANNING_LIST_SAMPLE_ITEMS), else PLANNING_LIST_SAMPLE_ITEMS. */
export const planningSampleItemsOf = (endpoint: Pick<CatalogEndpoint, "async_config"> | null | undefined): number => jobConfigOf(endpoint)?.planning_sample_items ?? PLANNING_LIST_SAMPLE_ITEMS;

/** The planning sample of a list request: its first planningSampleItemsOf(endpoint) items (in the value's own form), and the full list kept beside it. A list of that many or fewer is sent as it is (the same object). */
export function sampleListParams(endpoint: Pick<CatalogEndpoint, "cost" | "inputs" | "async_config"> | null | undefined, params: Record<string, unknown>): { sent: Record<string, unknown>; list: { param: string; items: unknown[]; total: number } | null } {
  const list = listInputOf(endpoint, params);
  const n = planningSampleItemsOf(endpoint);
  if (!list || list.total <= n) return { sent: params, list: null };
  return { sent: { ...params, [list.param]: firstItems(params[list.param], n) }, list };
}

/** The rows a list stage is planned at: every item, at most the delivered-rows cap (HoCR P2-2). */
export const listPlannedRows = (total: number, endpoint?: Pick<CatalogEndpoint, "cost"> | null): number => {
  const bill = endpoint?.cost?.bill?.rows;
  return Math.max(1, Math.min(total, AGENT_MAX_DELIVERED_ROWS, bill?.count === "items" ? bill.max : AGENT_MAX_DELIVERED_ROWS));
};

/** DT-20261230: the card's reason when one job takes fewer items than the customer's number (no digits: plan.ts refuses a number in a reason). */
export const LIST_CAP_REASON_AR = "المهمة الواحدة لها حد أقصى، وعدد ما طلبته أكبر منه";

/** A recipe's params with the list input set to the first `n` items of `items`. */
export function withListItems(params: Record<string, unknown>, param: string, items: ReadonlyArray<unknown>, n: number): Record<string, unknown> {
  const value = params[param];
  const cut = items.slice(0, Math.max(0, n));
  return { ...params, [param]: typeof value === "string" ? cut.map(String).join(",") : cut };
}

/**
 * HoCR G1-r1 P0-2: EVERY RUNNABLE COPY of a list stage's recipe (the recipe, its alternatives, the named sources, the free/paid side copies) reads exactly the stage's planned count of the list.
 * The cut is taken from `list_input.items` (the whole list), so an edit back UP reads the items an earlier edit down left out. A stage with no `engine.list_input` is returned as it is (the same object). The walk mirrors asyncJobs.ts sealJobCopies.
 */
export function cutListCopies<S extends { planned_rows: number; engine?: unknown; paid_sources?: unknown }>(stages: ReadonlyArray<S>): S[] {
  return stages.map((s) => {
    const li = isRecord(s.engine) && isRecord(s.engine.list_input) ? s.engine.list_input : null;
    const param = li && typeof li.param === "string" ? li.param : null;
    if (!param) return s;
    const whole = Array.isArray(li?.items) ? li.items : null;
    const rows = Math.max(1, Math.floor(s.planned_rows));
    const walk = (v: unknown): unknown => {
      if (Array.isArray(v)) return v.map(walk);
      if (!isRecord(v)) return v;
      const out: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(v)) out[k] = k === "params" ? x : walk(x);
      if (isRecord(out.params) && Object.prototype.hasOwnProperty.call(out.params, param)) out.params = whole ? withListItems(out.params, param, whole, rows) : { ...out.params, [param]: firstItems(out.params[param], rows) };
      return out;
    };
    return {
      ...s,
      ...(s.engine !== undefined ? { engine: walk(s.engine) } : {}),
      ...(s.paid_sources !== undefined ? { paid_sources: walk(s.paid_sources) } : {}),
    };
  });
}

/**
 * O-NOPLAN-PR2-FIX1 (HoCR G2 P2-5): A LIST ABOVE THE CAP IS NEVER CUT SILENTLY. A root stage planned at the cap of a longer customer list says, in one line, that only the first items run and
 * what they cost at most. A stage the customer edited below the cap (it no longer reads «the first 5,000») and a list within the cap get no line.
 */
export function listCapLinesAr(plan: { stages: ReadonlyArray<{ parent_key: string | null; planned_rows: number; title_ar: string; engine?: { list_input?: { total: number; given?: number } } }>; price: { maxChargePoints: number } }): string[] {
  return plan.stages.flatMap((s) => {
    const li = s.engine?.list_input;
    if (s.parent_key !== null || !li || typeof li.given !== "number" || li.given <= li.total || s.planned_rows !== li.total) return [];
    return [`قائمتك فيها ${countAr(li.given, itemNounOf(s.title_ar))}، وأقصى ما تنفّذه المهمة الواحدة ${formatAr(li.total)}؛ فنشغّل أول ${formatAr(li.total)} فقط، وسعرها حتى ${pointsAr(plan.price.maxChargePoints)}. الباقي (${formatAr(li.given - li.total)}) لا يدخل في هذه المهمة.`];
  });
}

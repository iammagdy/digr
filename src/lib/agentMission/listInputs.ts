import type { CatalogEndpoint } from "../treg/catalog";
import { PER_RECORD_UNITS } from "../treg/billRows";
import { AGENT_MAX_DELIVERED_ROWS, PLANNING_LIST_SAMPLE_ITEMS } from "./constants";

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
  if (!PER_RECORD_UNITS.has(String(endpoint.cost?.unit ?? "").toLowerCase())) return null;
  const lists = (endpoint.inputs ?? []).filter((i) => i.required === true && /^array/i.test(String(i.type ?? "")));
  if (lists.length !== 1 || !lists[0].name || !Object.prototype.hasOwnProperty.call(params, lists[0].name)) return null;
  const items = listItemsOf(params[lists[0].name]);
  if (!items) return null;
  return { param: lists[0].name, items, total: items.length };
}

/** The planning sample of a list request: its first PLANNING_LIST_SAMPLE_ITEMS items (in the value's own form), and the full list kept beside it. A list of that many or fewer is sent as it is (the same object). */
export function sampleListParams(endpoint: Pick<CatalogEndpoint, "cost" | "inputs"> | null | undefined, params: Record<string, unknown>): { sent: Record<string, unknown>; list: { param: string; items: unknown[]; total: number } | null } {
  const list = listInputOf(endpoint, params);
  if (!list || list.total <= PLANNING_LIST_SAMPLE_ITEMS) return { sent: params, list: null };
  return { sent: { ...params, [list.param]: firstItems(params[list.param], PLANNING_LIST_SAMPLE_ITEMS) }, list };
}

/** The rows a list stage is planned at: every item, at most the delivered-rows cap (HoCR P2-2). */
export const listPlannedRows = (total: number): number => Math.max(1, Math.min(total, AGENT_MAX_DELIVERED_ROWS));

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

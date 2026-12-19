import type { CatalogEndpoint, TregCatalog } from "../../src/lib/treg/catalog";
import { callUsdOf, capabilityOf, isDocumentedFreeEndpoint, usableEndpoint } from "../../agent/src/llmPlanner/catalogView";

/**
 * DT-20261219-treg-undercharge-sweep: the free-route suites' "documented-free search + a paid search of the same capability", chosen from the catalog's data, no name in code.
 * Until revision 9 they used the web news search of tinyfish; revision 10 prices it (TREG bills it, D-0651), so no web news search is free any more.
 * The rule: a documented-free, usable, non-job endpoint of a `*.search` capability on a platform that is not personal data (people / companies) and not one of `exclude`
 * (the YouTube pair the suites already use), with at least one usable paid endpoint of the same platform and capability; the first such free endpoint by id,
 * and its cheapest paid sibling (then by id).
 */
export function freeRoutePair(catalog: TregCatalog, exclude: ReadonlyArray<string> = ["youtube"]): { free: CatalogEndpoint; paid: CatalogEndpoint } {
  const ok = (e: CatalogEndpoint) => usableEndpoint(e, catalog, null) && !e.async_config;
  const free = catalog.endpoints
    .filter((e) => isDocumentedFreeEndpoint(e) && ok(e) && /\.search$/.test(capabilityOf(e) ?? "") && !["people", "companies", ...exclude].includes(e.platform))
    .sort((a, b) => a.id.localeCompare(b.id));
  for (const f of free) {
    const paid = catalog.endpoints
      .filter((e) => e.id !== f.id && e.platform === f.platform && capabilityOf(e) === capabilityOf(f) && ok(e) && !isDocumentedFreeEndpoint(e) && callUsdOf(e) > 0)
      .sort((a, b) => callUsdOf(a) - callUsdOf(b) || a.id.localeCompare(b.id));
    if (paid.length > 0) return { free: f, paid: paid[0] };
  }
  throw new Error("the catalog has no documented-free search with a paid sibling");
}

type Input = { name: string; type: string | null; required: boolean; enum: unknown[] | null; example: unknown; default: unknown; minimum: number | null };
/** The endpoint's search-text input: a usual name first, else its first text input. */
export function textInputOf(e: CatalogEndpoint): string {
  const inputs = (e.inputs ?? []) as unknown as Input[];
  const named = inputs.find((i) => ["query", "q", "search_terms", "keyword", "keywords", "search"].includes(i.name));
  const text = named ?? inputs.find((i) => i.type === "string");
  if (!text) throw new Error(`${e.id} has no text input`);
  return text.name;
}
/** A valid request from the endpoint's own data: every required input (its example, default, first enum value, else a value of its type) and `text` in its search input. */
export function sampleParams(e: CatalogEndpoint, text: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const i of (e.inputs ?? []) as unknown as Input[]) {
    if (!i.required) continue;
    out[i.name] = i.example ?? i.default ?? i.enum?.[0] ?? (i.type === "array" ? ["x"] : i.type === "number" || i.type === "integer" ? Math.max(1, i.minimum ?? 1) : i.type === "boolean" ? true : i.type === "object" ? {} : "x");
  }
  out[textInputOf(e)] = text;
  return out;
}

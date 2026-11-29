import type { CatalogEndpoint, TregCatalog } from "../../../src/lib/treg/catalog";
import type { AccountAccess } from "../../../src/lib/treg/dataPolicy";
import { capabilityOf, usableEndpoint } from "./catalogView";
import type { Understanding, UnderstoodStep } from "./planner";

/**
 * ROUTE CHECK v2 (DT-20261129-route-card-truth, problem 1; D-0348 R1: NO fixed service choice). A company request used to reach a source that can filter by industry, country or size only when one model pick of the PLATFORM happened to name it
 * (live: the same request went to the companies platform once and to a map search once). After the understanding, a ONE-STEP request that is not on the company path yet gets an OFFER derived from the catalog:
 *   1. the model reads the step and writes, in English, the KIND of item wanted (a few nouns) and each CONDITION that narrows which items are wanted, with the names an API input would carry for it (`route_terms`);
 *   2. code searches the catalog's routes (platform + capability): a route is offered when its own metadata (its items' fields, what its tools say they do, its capability name) speaks of that kind AND its filter inputs cover at least as many of the stated conditions as the current route does (and at least one);
 *      ranked by the conditions covered, then by the share of its tools that speak of the kind, then by the number of filter inputs; at most MAX_OFFERS; nothing qualifies → nothing is offered and nothing changes (= main, no second call);
 *   3. the model compares the offered routes (shown as «A», «B», «C», never an id or a provider) with the current one and decides (`route_check`); the choice is logged.
 * No platform, capability, provider or word of the customer is named in this file; code reads no customer word. The gate is the SHAPE of the understanding and the catalog.
 */
export const TERMS_TOOL = "route_terms";
export const ROUTE_TOOL = "route_check";
export const MAX_OFFERS = 3;
const LABELS = ["A", "B", "C"] as const;
const FACT_INPUTS = 16;
const FACT_FIELDS = 16;
const FACT_WHAT = 2;

export interface RouteFacts { platform: string; capability: string; tools: number; what: string[]; filter_inputs: string[]; item_fields: string[] }
export interface RouteTerms { kind: string[]; conditions: Array<{ name: string; synonyms: string[] }> }

const clip = (s: unknown, n: number): string => { const t = String(s ?? "").replace(/\s+/g, " ").trim(); return t.length > n ? `${t.slice(0, n)}…` : t; };
const topNames = (counts: Map<string, number>, max: number): string[] => [...counts.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, max).map(([name]) => name);

/** The words of a catalog name or of a model's English term: split at separators and camelCase, lower-cased, plural folded. */
export function wordsOf(text: unknown): string[] {
  const parts = String(text ?? "").replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 2);
  return parts.map((w) => (w.length > 4 && w.endsWith("ies") ? `${w.slice(0, -3)}y` : w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w));
}

interface Profile { platform: string; capability: string; tools: CatalogEndpoint[]; inputCounts: Map<string, number>; inputPhrases?: string[][]; kindWords: Set<string>; toolKindWords: Array<Set<string>>; inputCount: number }

function profilesOf(catalog: TregCatalog, access: AccountAccess | null): Map<string, Profile> {
  const out = new Map<string, Profile>();
  for (const e of catalog.endpoints) {
    if (!usableEndpoint(e, catalog, access, true) || !e.capability || e.capability.trim() === "") continue; // a tool the catalog gave NO capability is not a route
    const key = `${e.platform}|${capabilityOf(e)}`;
    const p = out.get(key) ?? { platform: e.platform, capability: capabilityOf(e), tools: [], inputCounts: new Map<string, number>(), kindWords: new Set<string>(), toolKindWords: [], inputCount: 0 };
    p.tools.push(e);
    const paging = new Set(e.pagination ?? []);
    const seen = new Set<string>();
    for (const i of (e.inputs ?? []).filter((x) => !paging.has(x.name))) {
      p.inputCount += 1;
      seen.add(i.name);
      for (const k of Object.keys(i.fields ?? {})) seen.add(k);
    }
    for (const n of seen) p.inputCounts.set(n, (p.inputCounts.get(n) ?? 0) + 1);
    const mine = new Set<string>();
    for (const k of Object.keys(e.item_fields ?? {})) for (const w of wordsOf(k)) mine.add(w);
    for (const w of wordsOf(`${e.summary ?? ""} ${e.name ?? ""} ${capabilityOf(e)}`)) mine.add(w);
    for (const w of mine) p.kindWords.add(w);
    p.toolKindWords.push(mine);
    out.set(key, p);
  }
  for (const p of out.values()) p.inputPhrases = topNames(p.inputCounts, FACT_INPUTS).map((n) => wordsOf(n)).filter((ws) => ws.length > 0);
  return out;
}

const coveredBy = (p: Profile, terms: RouteTerms): number => {
  const phrases = p.inputPhrases ?? [];
  return terms.conditions.filter((c) => {
    const sets = [c.name, ...c.synonyms].map((t) => new Set(wordsOf(t))).filter((s) => s.size > 0);
    return phrases.some((iw) => sets.some((ts) => iw.every((w) => ts.has(w))));
  }).length;
};
const isKind = (p: Profile, terms: RouteTerms): boolean => terms.kind.some((t) => wordsOf(t).some((w) => p.kindWords.has(w)));
/** The share of the route's tools whose own text and fields speak of the kind: a route made of such tools ranks above one that only mentions it. */
const kindShare = (p: Profile, terms: RouteTerms): number => p.toolKindWords.filter((mine) => terms.kind.some((t) => wordsOf(t).some((w) => mine.has(w)))).length / Math.max(1, p.toolKindWords.length);

/** The routes offered for a step: derived from the catalog and the model's terms only (see the header). Empty when nothing qualifies. */
export function routeOffersFor(catalog: TregCatalog, access: AccountAccess | null, current: { platform: string; capability: string }, terms: RouteTerms): Array<{ platform: string; capability: string }> {
  const profiles = profilesOf(catalog, access);
  const currentKey = `${current.platform}|${current.capability}`;
  const here = profiles.get(currentKey);
  const currentCovered = here ? coveredBy(here, terms) : 0;
  const ranked = [...profiles.entries()]
    .filter(([key, p]) => key !== currentKey && p.tools.some((t) => t.list_path && t.list_path !== "NOT FOUND") && isKind(p, terms))
    .map(([, p]) => ({ p, covered: coveredBy(p, terms), share: kindShare(p, terms) }))
    .filter((r) => r.covered >= 1 && r.covered >= currentCovered)
    .sort((a, b) => b.covered - a.covered || b.share - a.share || b.p.inputCount - a.p.inputCount || (`${a.p.platform}.${a.p.capability}` < `${b.p.platform}.${b.p.capability}` ? -1 : 1));
  return ranked.slice(0, MAX_OFFERS).map((r) => ({ platform: r.p.platform, capability: r.p.capability }));
}

/** What the catalog says one route can do: the inputs its tools take (nested filter inputs as `parent.child`; paging inputs left out), the fields their items carry, and what they say they do. No tool id, no provider field. */
export function routeFactsOf(catalog: TregCatalog, access: AccountAccess | null, platform: string, capability: string): RouteFacts | null {
  const tools = catalog.endpoints.filter((e) => e.platform === platform && capabilityOf(e) === capability && usableEndpoint(e, catalog, access, true));
  if (tools.length === 0) return null;
  const inputs = new Map<string, number>();
  const fields = new Map<string, number>();
  const what: string[] = [];
  for (const e of tools) {
    const names = new Set<string>();
    const paging = new Set(e.pagination ?? []);
    for (const i of (e.inputs ?? []).filter((x) => !paging.has(x.name))) { names.add(i.name); for (const k of Object.keys(i.fields ?? {})) names.add(`${i.name}.${k}`); }
    for (const n of names) inputs.set(n, (inputs.get(n) ?? 0) + 1);
    for (const k of Object.keys(e.item_fields ?? {})) fields.set(k, (fields.get(k) ?? 0) + 1);
    const line = clip(e.summary ?? e.name, 160);
    if (line && !what.includes(line) && what.length < FACT_WHAT) what.push(line);
  }
  return { platform, capability, tools: tools.length, what, filter_inputs: topNames(inputs, FACT_INPUTS), item_fields: topNames(fields, FACT_FIELDS) };
}

/** The structure that makes a request eligible: ONE delivered top-level step, no named source, the people of the companies not asked, not an answer to a question about what the search found, planned by the general planner (not already handed to the company path). */
export function routeStepOf(u: Understanding, accept: ((u: Understanding) => boolean) | undefined): UnderstoodStep | null {
  if (u.decision !== "plan" || u.steps.length !== 1 || !accept || !accept(u)) return null;
  const step = u.steps[0];
  if (!step.deliver || step.parent || step.source) return null;
  if (u.people_of_companies?.asked === true) return null;
  if (u.accepts_available === true) return null;
  return step;
}

export const TERMS_SYSTEM = `You read ONE step of a customer's data request (already understood) and describe it for a catalog search. Write in English only.
- "kind": 1 to 4 singular nouns naming the KIND of item the customer wants, with their common synonyms (the thing each result row is).
- "conditions": every condition the customer stated that narrows WHICH items are wanted: an attribute of the items (what they are or what business they are in, where they are, how big they are, their rating, price, founding year and the like). NOT the number of items wanted, NOT a period of dates, NOT a language. For each: "name" = the attribute, "synonyms" = up to 4 other words an API input or a result field about that attribute is commonly named with. A request with no such condition has an empty list.`;

export const TERMS_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    kind: { type: "array", items: { type: "string" } },
    conditions: { type: "array", items: { type: "object", properties: { name: { type: "string" }, synonyms: { type: "array", items: { type: "string" } } }, required: ["name", "synonyms"] } },
  },
  required: ["kind", "conditions"],
};

export function termsPrompt(step: UnderstoodStep, said: ReadonlyArray<string>, current: RouteFacts | null): string {
  const view = { title_ar: step.title_ar, topic: step.topic ?? null, country: step.country ?? null, count: step.count, search_terms: (step.search_terms ?? []).slice(0, 4), language: step.language ?? null, order: step.order ?? null };
  return [
    "The customer's own messages for this request, oldest first (authoritative):",
    ...said.map((w, i) => `${i + 1}. ${w}`),
    "",
    "The step as read:",
    JSON.stringify(view),
    ...(current ? ["", "The route the step is on now (what its tools take and return):", JSON.stringify({ filter_inputs: current.filter_inputs, item_fields: current.item_fields })] : []),
  ].join("\n");
}

/** The model's terms, made safe: short English words only; null when the answer has not the shape or names nothing to search for. */
export function checkTerms(answer: unknown): RouteTerms | null {
  if (typeof answer !== "object" || answer === null) return null;
  const a = answer as Record<string, unknown>;
  const text = (v: unknown): string | null => (typeof v === "string" && /^[\x20-\x7e]{2,40}$/.test(v.trim()) ? v.trim() : null);
  const kind = Array.isArray(a.kind) ? a.kind.map(text).filter((x): x is string => x !== null).slice(0, 4) : [];
  const conditions = (Array.isArray(a.conditions) ? a.conditions : []).slice(0, 6).flatMap((c) => {
    if (typeof c !== "object" || c === null) return [];
    const o = c as Record<string, unknown>;
    const name = text(o.name);
    return name ? [{ name, synonyms: (Array.isArray(o.synonyms) ? o.synonyms : []).map(text).filter((x): x is string => x !== null).slice(0, 4) }] : [];
  });
  return kind.length === 0 || conditions.length === 0 ? null : { kind, conditions };
}

export const ROUTE_SYSTEM = `You decide which route collects ONE step of a customer's request best. The step was already read from the customer's words; "current_route" is how it was read, the routes "A", "B", "C" (some may be missing) are other routes of the catalog that can take the same kind of item. Each route is described only by what the catalog says: the inputs its tools take (these are what it can FILTER on), the fields its items carry, and what it does.

Choose an offered route when the customer asked for items selected by WHAT THEY ARE or by an attribute (their kind of business or industry, their size, revenue, technology or the like) and that route has inputs that can carry those conditions which the current route does not have.
Choose "current" when the customer wants items FOUND AT a location (a neighbourhood, a street, a city, near a point), a map, or anything only the current route's items carry (a rating, reviews, opening hours, a place's phone number or address), or when no offered route has an input that can carry what the customer stated.
Decide only by whether each route can apply the customer's stated conditions, never by price. When you are not sure, choose "current".

When you choose an offered route, the step is carried out by it from now on, so write in "understanding_ar" ONE Arabic sentence restating the customer's request as a description of what will be collected (what, where, how many), naming no map, platform, provider or tool; and in "assumptions_ar" 0 to 3 short Arabic lines of the assumptions that are still true for the offered route (none that mention the current route). Digits in Arabic-Indic form, no Latin letters. When you choose "current", leave both empty.`;

export const routeSchema = (labels: ReadonlyArray<string>): Record<string, unknown> => ({
  type: "object",
  properties: {
    choice: { type: "string", enum: ["current", ...labels] },
    why: { type: "string", description: "one short English sentence: which stated conditions decided it" },
    understanding_ar: { type: "string" },
    assumptions_ar: { type: "array", items: { type: "string" } },
  },
  required: ["choice", "why", "understanding_ar", "assumptions_ar"],
});

export function routePrompt(step: UnderstoodStep, said: ReadonlyArray<string>, current: RouteFacts, offered: ReadonlyArray<RouteFacts>): string {
  const view = { title_ar: step.title_ar, topic: step.topic ?? null, country: step.country ?? null, count: step.count, search_terms: (step.search_terms ?? []).slice(0, 4), language: step.language ?? null, order: step.order ?? null };
  const card = (f: RouteFacts) => ({ tools: f.tools, what: f.what, filter_inputs: f.filter_inputs, item_fields: f.item_fields });
  return [
    "The customer's own messages for this request, oldest first (authoritative):",
    ...said.map((w, i) => `${i + 1}. ${w}`),
    "",
    "The step as read:",
    JSON.stringify(view),
    "",
    "current_route:",
    JSON.stringify(card(current)),
    ...offered.flatMap((f, i) => ["", `route ${LABELS[i]}:`, JSON.stringify(card(f))]),
  ].join("\n");
}

export type Ask = (system: string, user: string, tool: { name: string; description: string; schema: Record<string, unknown> }, maxTokens: number) => Promise<unknown | null>;
export interface RouteDeps { catalog: TregCatalog; access: AccountAccess | null; accept?: (u: Understanding) => boolean; log?: (line: string) => void }

/** The model's answer, or null when it is not one of the offered choices. */
export function checkRoute(answer: unknown, labels: ReadonlyArray<string>): { choice: string; understanding_ar: string; assumptions_ar: string[] } | null {
  if (typeof answer !== "object" || answer === null) return null;
  const a = answer as Record<string, unknown>;
  if (typeof a.choice !== "string" || (a.choice !== "current" && !labels.includes(a.choice))) return null;
  return {
    choice: a.choice,
    understanding_ar: typeof a.understanding_ar === "string" ? a.understanding_ar : "",
    assumptions_ar: Array.isArray(a.assumptions_ar) ? a.assumptions_ar.filter((x): x is string => typeof x === "string").slice(0, 3) : [],
  };
}

/**
 * Offers the derived routes to an eligible step and moves the step to the one the model chooses (platform and capability of the step; the understanding sentence and the assumptions are the model's own rewrite for that route, or dropped).
 * No usable terms, no qualifying route, or no usable answer leaves the step as it was. The choice is logged with catalog keys only (never a customer value). Returns whether the step moved.
 */
export async function withRoutedStep(u: Understanding, said: ReadonlyArray<string>, deps: RouteDeps, ask: Ask, safe: (text: string, maxChars: number) => string | null): Promise<boolean> {
  const step = routeStepOf(u, deps.accept);
  if (!step) return false;
  const from = step.capability;
  const current = routeFactsOf(deps.catalog, deps.access, step.platform, step.capability);
  if (!current) return false;
  const terms = checkTerms(await ask(TERMS_SYSTEM, termsPrompt(step, said, current), { name: TERMS_TOOL, description: "The kind of item and the conditions, for a catalog search.", schema: TERMS_SCHEMA }, 500));
  if (!terms) { deps.log?.(`llm_planner_route step=${step.key} from=${from} terms=none`); return false; }
  const offers = routeOffersFor(deps.catalog, deps.access, step, terms)
    .map((o) => routeFactsOf(deps.catalog, deps.access, o.platform, o.capability))
    .filter((f): f is RouteFacts => f !== null);
  if (offers.length === 0) { deps.log?.(`llm_planner_route step=${step.key} from=${from} offers=0`); return false; }
  const labels = LABELS.slice(0, offers.length) as ReadonlyArray<string>;
  const answer = checkRoute(await ask(ROUTE_SYSTEM, routePrompt(step, said, current, offers), { name: ROUTE_TOOL, description: "Which route serves this step.", schema: routeSchema(labels) }, 700), labels);
  if (!answer) { deps.log?.(`llm_planner_route step=${step.key} from=${from} offers=${offers.length} choice=none`); return false; }
  if (answer.choice === "current") { deps.log?.(`llm_planner_route step=${step.key} from=${from} offers=${offers.length} choice=current`); return false; }
  const to = offers[labels.indexOf(answer.choice)];
  deps.log?.(`llm_planner_route step=${step.key} from=${from} offers=${offers.length} choice=offered to=${to.capability}`);
  step.platform = to.platform;
  step.capability = to.capability;
  const sentence = safe(answer.understanding_ar, 400);
  if (sentence) u.understanding_ar = sentence;
  u.assumptions_ar = answer.assumptions_ar.map((l) => safe(l, 160)).filter((l): l is string => l !== null);
  u.modelAssumptionsN = u.assumptions_ar.length;
  return true;
}

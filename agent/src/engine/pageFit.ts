/**
 * DT-20261231-size-not-cursor: puts the page size on each stage's recipe just before the engine runs it. The stored plan, the card and the hold are not touched.
 * DT-20261231-small-count-page: after that, a card whose FIRST call is above the money the run may spend (it would deliver nothing), and only such a card, runs with smaller pages.
 */
import { isEnabled } from "../../../src/lib/agentMission/filters";
import type { PricedStage } from "../../../src/lib/agentMission/plan";
import { jobConfigOf } from "../../../src/lib/treg/asyncJobs";
import { billPathSegments, billRowsOf, sealBillRows } from "../../../src/lib/treg/billRows";
import { getValidatedAdditions } from "../../../src/lib/treg/blockList";
import { holdUsdOf, type CatalogEndpoint, type TregCatalog } from "../../../src/lib/treg/catalog";
import { largestWithin, pageBoundsOf, pageRowsFor, pageSizeInputOf, pricedSizeInputOf, reachesNextPage, type PageNeed, type PageSizeInput } from "../../../src/lib/treg/fitPage";
import { pagingKind } from "../../../src/lib/treg/pagingRole";
import { clampOutgoingPageSize, estimateCallUsd } from "../gateway";
import { depthPagesOf, pinnedSubsetOf } from "./run";

const filled = (v: unknown): boolean => v !== undefined && v !== null && v !== "";

// page numbers count in the source's own size, so another size starts at other rows
const startsLater = (endpoint: CatalogEndpoint, params: Record<string, unknown>): boolean => endpoint.inputs.some((i) => pagingKind(endpoint, i.name) === "page" && Number(params[i.name]) > 1);

/** The rows each of the stage's calls needs, in the order of its calls (its named sources, else its one call); null: unknown. */
function needsOf(stages: ReadonlyArray<PricedStage>, stage: PricedStage): Array<PageNeed | null> {
  const sources = stage.engine?.sources;
  if (!stage.parent_key) {
    if (!sources) return [{ grow: stage.planned_rows, cap: null }];
    // the same share as run.ts runSources
    const account = (stage.filters ?? []).find((f) => f.kind === "account" && isEnabled(f) && (f.values ?? []).length > 0);
    const values = account?.values ?? sources.flatMap((s) => s.names);
    const perValue = Math.max(1, Math.ceil(stage.planned_rows / Math.max(1, values.length)));
    return sources.map((s) => ({ grow: Math.min(stage.planned_rows, perValue * s.names.length), cap: null }));
  }
  // one call for each parent: the need is one parent's share, never the stage's total
  const parent = stages.find((s) => s.key === stage.parent_key);
  const share = parent && parent.planned_rows > 0 ? Math.max(1, Math.ceil(stage.planned_rows / parent.planned_rows)) : null;
  if (share === null) return [null]; // how many parents there will be is unknown
  const per = stage.per_parent_rows;
  if (per === undefined) return [{ grow: share, cap: null }];
  const extra = stage.role_preference ? 1 : 0;
  return [{ grow: Math.min(per, share) + extra, cap: per + extra }];
}

/** Stages whose page is set by another rule: replies, catalog paging, a funded reserve. Neither grown nor made smaller. */
const leftAlone = (stage: PricedStage): boolean =>
  stage.replies_of !== undefined || stage.engine?.catalog_paging === true || stage.engine?.funded_recipe_version !== undefined || stage.execution_funding !== undefined;

function fitStage(stages: ReadonlyArray<PricedStage>, stage: PricedStage, catalog: TregCatalog): PricedStage {
  const engine = stage.engine;
  if (!engine || leftAlone(stage)) return stage;
  const endpoint = catalog.byId.get(engine.endpoint_id);
  const input = endpoint ? pageSizeInputOf(endpoint) : null;
  // a saved card whose next-page key is the size runs as it was saved
  if (!endpoint || !input || engine.cursor_param === input.name) return stage;
  const calls = engine.sources?.map((s) => s.params) ?? [engine.params];
  if (calls.some((p) => filled(p[input.name]))) return stage; // a size the recipe already carries is left alone, for the whole stage
  const pages = needsOf(stages, stage).map((need, i) => (need && !startsLater(endpoint, calls[i]) ? pageRowsFor(endpoint, input, need, catalog, reachesNextPage(endpoint, engine.cursor_param, calls[i])) : null));
  if (pages.every((page) => page === null)) return stage;
  const sized = (params: Record<string, unknown>, page: number | null): Record<string, unknown> =>
    page === null ? params : { ...params, [input.name]: input.type === "string" ? String(page) : page };
  return {
    ...stage,
    engine: {
      ...engine,
      ...(engine.sources
        ? { sources: engine.sources.map((s, i) => ({ ...s, params: sized(s.params, pages[i]) })) }
        : { params: sized(engine.params, pages[0]) }),
      grown_page: { endpoint_id: engine.endpoint_id, param: input.name },
    },
  };
}

/** Ten rows is the page worth asking when half of the money gives fewer. */
const WORTH_ASKING = 10;

interface Sized { endpoint: CatalogEndpoint; input: PageSizeInput; path: string[]; min: number; card: number; need: (page: number) => number }

const read = (params: Record<string, unknown>, path: string[]): unknown =>
  path.reduce<unknown>((node, key) => (node && typeof node === "object" ? (node as Record<string, unknown>)[key] : undefined), params);

function withPage(params: Record<string, unknown>, path: string[], value: unknown): Record<string, unknown> {
  const [head, ...rest] = path;
  if (rest.length === 0) return { ...params, [head]: value };
  const child = params[head] && typeof params[head] === "object" ? (params[head] as Record<string, unknown>) : {};
  return { ...params, [head]: withPage(child, rest, value) };
}

/** The rows these params ask, as the gateway counts them. */
function askedRows(endpoint: CatalogEndpoint, input: PageSizeInput, path: string[], params: Record<string, unknown>): number {
  const billed = billRowsOf(endpoint, params);
  if (billed !== null) return billed;
  const own = Number(read(params, path) ?? input.default);
  const asked = Number.isFinite(own) && own >= 1 ? Math.floor(own) : 10;
  return input.maximum ? Math.min(asked, input.maximum) : asked;
}

const asSent = (input: PageSizeInput, page: number): number | string => (input.type === "string" ? String(page) : page);

/** What one call of these params costs, as the gateway prices it (the same clamp and the same seal), or what the tool holds, whichever is more. */
const needUsd = (endpoint: CatalogEndpoint, params: Record<string, unknown>, catalog: TregCatalog): number =>
  Math.max(estimateCallUsd(endpoint, sealBillRows(endpoint, clampOutgoingPageSize(endpoint, params)), catalog), holdUsdOf(endpoint));

function sizedOf(stage: PricedStage, params: Record<string, unknown>, catalog: TregCatalog): Sized | null {
  const id = stage.engine?.endpoint_id;
  const endpoint = id ? catalog.byId.get(id) : undefined;
  // a funded tool has its own reserve rule, a job its sealed size
  if (!endpoint || leftAlone(stage) || getValidatedAdditions().byId.has(endpoint.id) || jobConfigOf(endpoint)?.size) return null;
  const input = pricedSizeInputOf(endpoint);
  // a saved card whose next-page key is the size runs as it was saved
  if (!input || stage.engine?.cursor_param === input.name) return null;
  const path = billPathSegments(input.name);
  if (!path) return null;
  const { min, max } = pageBoundsOf(endpoint, input);
  const asked = askedRows(endpoint, input, path, params);
  return { endpoint, input, path, min, card: max ? Math.min(asked, max) : asked, need: (page) => needUsd(endpoint, withPage(params, path, asSent(input, page)), catalog) };
}

/** The stage's run copy at this page (never above each call's own page). A call that starts on a later page keeps its size. */
function paged(stage: PricedStage, s: Sized, page: number, pagesPerParent?: number): PricedStage {
  const cut = (params: Record<string, unknown>) =>
    !startsLater(s.endpoint, params) && askedRows(s.endpoint, s.input, s.path, params) > page ? withPage(params, s.path, asSent(s.input, page)) : params;
  const engine = stage.engine!;
  return {
    ...stage,
    ...(pagesPerParent === undefined ? {} : { pages_per_parent: pagesPerParent }),
    engine: { ...engine, ...(engine.sources ? { sources: engine.sources.map((x) => ({ ...x, params: cut(x.params) })) } : { params: cut(engine.params) }) },
  };
}

/** The page of the first root call: the largest that fits half of the money (all of it for one stage with no paging input). 0: no page fits. */
function rootPage(s: Sized, calls: number, budget: number, oneStage: boolean, pages: boolean): number {
  const cost = (page: number) => calls * s.need(page);
  const min = Math.min(s.min, s.card);
  const whole = oneStage ? budget : budget / 2;
  let page = largestWithin(cost, min, s.card, oneStage && !pages ? budget : budget / 2);
  const ten = Math.min(Math.max(WORTH_ASKING, min), s.card);
  if (page < ten && cost(ten) <= whole + 1e-9) page = ten;
  if (page === 0) page = largestWithin(cost, min, ten, whole);
  // never a smaller page at the same price
  return page === 0 ? 0 : largestWithin(cost, page, s.card, cost(page));
}

/** Smaller pages for a card whose first call is above the money; the same plan object for every other card. */
function withinBudget<P extends { stages: PricedStage[] }>(plan: P, catalog: TregCatalog, budgetUsd: number, redesignStages?: ReadonlySet<string>): P {
  const roots = plan.stages.filter((s) => !s.parent_key);
  const root = roots[0];
  if (roots.length !== 1 || !root.engine || (redesignStages?.has(root.key) && pinnedSubsetOf(root))) return plan;
  const calls = root.engine.sources?.length || 1;
  const first = root.engine.sources?.[0]?.params ?? root.engine.params;
  const s = sizedOf(root, first, catalog);
  // THE SCOPE: only a card whose first call is above the money. Every other card returns here, unchanged.
  if (!s || needUsd(s.endpoint, first, catalog) <= budgetUsd + 1e-9 || startsLater(s.endpoint, first)) return plan;
  const page = rootPage(s, calls, budgetUsd, plan.stages.length === 1, Boolean(root.engine.cursor_param));
  if (page === 0) return plan;
  const stages = new Map<string, PricedStage>([[root.key, paged(root, s, page)]]);

  // the children share what the root's first page leaves, one page size for all of them
  const rest = budgetUsd - calls * s.need(page);
  const children = plan.stages.flatMap((stage) => {
    if (!stage.parent_key || !stage.engine) return [];
    const sized = sizedOf(stage, stage.engine.params, catalog);
    if (!sized) return [];
    const parents = plan.stages.find((p) => p.key === stage.parent_key)?.planned_rows ?? 0;
    // a stage ranked by role picks inside one page: never cut to the per-parent count
    const floor = Math.min(sized.card, Math.max(sized.min, stage.role_preference ? Math.max(WORTH_ASKING, (stage.per_parent_rows ?? 0) + 1) : 1));
    return [{ stage, sized, parents, floor, depth: depthPagesOf(stage, stage.engine) }];
  });
  if (rest > 0 && children.length > 0) {
    const costAt = (k: number, depths: number[]) => children.reduce((sum, c, i) => sum + c.parents * depths[i] * c.sized.need(Math.max(c.floor, Math.min(k, c.sized.card))), 0);
    const top = Math.max(...children.map((c) => c.sized.card));
    const depths = children.map((c) => c.depth);
    // fewer pages for each parent before a smaller page
    while (costAt(1, depths) > rest + 1e-9 && depths.some((d) => d > 1)) depths[depths.indexOf(Math.max(...depths))] -= 1;
    const k = largestWithin((n) => costAt(n, depths), 1, top, rest) || 1;
    children.forEach((c, i) => stages.set(c.stage.key, paged(c.stage, c.sized, Math.max(c.floor, Math.min(k, c.sized.card)), depths[i] < c.depth ? depths[i] : undefined)));
  }
  return { ...plan, stages: plan.stages.map((stage) => stages.get(stage.key) ?? stage) };
}

/** A copy of the plan with the sizes on it, or the same plan object when nothing changes. `budgetUsd`: the money the run may spend; without it no page is made smaller. */
export function fitPlanPages<P extends { stages: PricedStage[] }>(plan: P, catalog: TregCatalog, budgetUsd?: number, redesignStages?: ReadonlySet<string>): P {
  let changed = false;
  const stages = plan.stages.map((stage) => {
    const fitted = fitStage(plan.stages, stage, catalog);
    if (fitted !== stage) changed = true;
    return fitted;
  });
  const sizedPlan = changed ? { ...plan, stages } : plan;
  return budgetUsd === undefined ? sizedPlan : withinBudget(sizedPlan, catalog, budgetUsd, redesignStages);
}

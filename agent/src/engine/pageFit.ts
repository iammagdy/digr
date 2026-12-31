/**
 * DT-20261231-size-not-cursor: puts the page size on each stage's recipe just before the engine runs it. The stored plan, the card and the hold are not touched.
 */
import { isEnabled } from "../../../src/lib/agentMission/filters";
import type { PricedStage } from "../../../src/lib/agentMission/plan";
import type { CatalogEndpoint, TregCatalog } from "../../../src/lib/treg/catalog";
import { pageRowsFor, pageSizeInputOf, reachesNextPage, type PageNeed } from "../../../src/lib/treg/fitPage";
import { pagingKind } from "../../../src/lib/treg/pagingRole";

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

function fitStage(stages: ReadonlyArray<PricedStage>, stage: PricedStage, catalog: TregCatalog): PricedStage {
  const engine = stage.engine;
  if (!engine || stage.replies_of !== undefined || engine.catalog_paging === true || engine.funded_recipe_version !== undefined || stage.execution_funding !== undefined) return stage;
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

/** A copy of the plan with the sizes on it, or the same plan object when nothing changes. */
export function fitPlanPages<P extends { stages: PricedStage[] }>(plan: P, catalog: TregCatalog): P {
  let changed = false;
  const stages = plan.stages.map((stage) => {
    const fitted = fitStage(plan.stages, stage, catalog);
    if (fitted !== stage) changed = true;
    return fitted;
  });
  return changed ? { ...plan, stages } : plan;
}

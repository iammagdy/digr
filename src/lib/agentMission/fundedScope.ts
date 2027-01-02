import { createHash } from "node:crypto";
import type { FundedRequestDescriptor, FundedSchedule } from "../../../agent/src/gateway";
import { SAMPLE_ROWS_REQUESTED } from "../modelPlanner/constants";
import { unitCost } from "../modelPlanner/pricing";
import { getValidatedAdditions } from "../treg/blockList";
import type { TregCatalog } from "../treg/catalog";
import { AGENT_BUCKET, AGENT_PLANNING_BUDGET_CAP_USD } from "./constants";
import type { PricedPlan, PricedStage } from "./plan";
import { enginePageCapFor, executionBudgetUsd } from "./price";

/** Where the schedule of a paid company card is stored: one object per digest of the card. Written by planning (worker) and by the server's own edit (site); read by the worker before it sends anything. */
export const FUNDED_PLAN_PATH = "state/funded-plan";
/** The worker's refusal of a paid card whose stored schedule does not match it. */
export const FUNDED_SCOPE_REFUSED = "admin: funded_scope_unavailable";

const canon = (v: unknown): unknown => (Array.isArray(v) ? v.map(canon) : v !== null && typeof v === "object"
  ? Object.fromEntries(Object.keys(v as Record<string, unknown>).sort().filter((k) => (v as Record<string, unknown>)[k] !== undefined).map((k) => [k, canon((v as Record<string, unknown>)[k])]))
  : v);

export function fundedPlanScope(plan: PricedPlan, userId: string): string {
  const scope = { userId, stages: plan.stages.map(({ key, endpoint_id, planned_rows, parent_key, deliver, columns, filters, engine, max_pages }) =>
    ({ key, endpoint_id, planned_rows, parent_key, deliver, columns, filters, engine, max_pages })),
    unit: plan.price.unitPricePoints, reserve: plan.price.reservePoints };
  return createHash("sha256").update(JSON.stringify(canon(scope))).digest("hex").slice(0, 32);
}

export const isFundedStage = (stage: Pick<PricedStage, "engine">): boolean => stage.engine?.funded_recipe_version === 1;

const requestOf = (endpointId: string): FundedRequestDescriptor | undefined =>
  getValidatedAdditions().byId.get(endpointId)?.contract.request as FundedRequestDescriptor | undefined;
const pageSizeKeyOf = (endpointId: string): string | undefined => requestOf(endpointId)?.pageSizeKey;

/** A paid stage whose endpoint has a paid schedule contract: the only stage the site re-schedules (the worker refuses any other paid stage). */
export const hasPaidSchedule = (stage: Pick<PricedStage, "engine" | "endpoint_id">): boolean => isFundedStage(stage) && getValidatedAdditions().byId.has(stage.endpoint_id);

/** The worker's own per-call bound (gateway `fundedCallMicros`), pinned equal by a test: the gateway module is not imported by the site. */
export function fundedCallBoundMicros(endpointId: string, catalog: TregCatalog, pageSize: number | null): number | null {
  const endpoint = catalog.byId.get(endpointId);
  const rate = endpoint ? unitCost(endpoint, catalog) : null;
  if (!rate || (rate.unit === "record" && !(Number.isSafeInteger(pageSize) && pageSize! > 0))) return null;
  const micros = Math.ceil(rate.usd * (rate.unit === "record" ? pageSize! : 1) * 1_000_000 - 1e-7);
  return Number.isSafeInteger(micros) && micros > 0 ? micros : null;
}

export type FundedCount = { sizeKey: string | undefined; pageSize: number | null; pages: number; perCallMicros: number };

/** The planner's own schedule rule for `rows` rows of a paid stage (before the spare page). Null: the paid schedule cannot carry this count. */
export function fundedCountSchedule(endpointId: string, rows: number, catalog: TregCatalog): FundedCount | null {
  const entry = getValidatedAdditions().byId.get(endpointId);
  if (!entry || entry.contract.role !== "delivery") return null;
  const request = entry.contract.request as FundedRequestDescriptor;
  const sizeKey = request.pageSizeKey;
  const min = request.minPageSize ?? 1;
  const max = request.maxPageSize ?? 0;
  if (sizeKey ? !(Number.isSafeInteger(min) && Number.isSafeInteger(max) && min >= 1 && max >= min) : rows !== 1) return null;
  const pageSize = sizeKey ? Math.min(max, Math.max(min, Math.min(SAMPLE_ROWS_REQUESTED, rows))) : null;
  const pages = pageSize === null ? 1 : Math.ceil(rows / pageSize);
  const perCallMicros = fundedCallBoundMicros(endpointId, catalog, pageSize);
  if (perCallMicros === null || pages > enginePageCapFor(rows) || perCallMicros / 1_000_000 > AGENT_PLANNING_BUDGET_CAP_USD) return null;
  return { sizeKey, pageSize, pages, perCallMicros };
}

/** The planner's spare-page rule: one page more, only when the page cap and the hold both carry it. Null: the hold does not carry the schedule itself. */
export function fundedPagesWithin(count: FundedCount, rows: number, reservePoints: number): number | null {
  const carries = (pages: number) => executionBudgetUsd(reservePoints) >= (pages * count.perCallMicros) / 1_000_000;
  if (!carries(count.pages)) return null;
  return count.pageSize !== null && count.pages + 1 <= enginePageCapFor(rows) && carries(count.pages + 1) ? count.pages + 1 : count.pages;
}

/** A stage without what the count alone changes (page size, pages, cost per row): what two counts of the same paid search must share. */
export function fundedScopeWithoutCount<T extends Partial<PricedStage>>(stage: T): T {
  const { max_pages: _pages, measured_cost_per_row_usd: _cost, engine, ...rest } = stage;
  const key = pageSizeKeyOf(String(stage.endpoint_id ?? ""));
  return { ...rest, engine: engine && key ? { ...engine, params: { ...(engine.params ?? {}), [key]: null } } : engine } as T;
}

type StoredFunded = { version: 1; digest: string; schedule: FundedSchedule };

const proofPath = (missionId: string, digest: string) => `${missionId}/${FUNDED_PLAN_PATH}/${digest}.json`;

/** `absent`: no schedule is stored for this exact card. `unread`: storage could not be read now. */
export async function readFundedProof(client: any, missionId: string, userId: string, plan: PricedPlan): Promise<StoredFunded | "absent" | "unread"> {
  const digest = fundedPlanScope(plan, userId);
  try {
    const { data, error } = await client.storage.from(AGENT_BUCKET).download(proofPath(missionId, digest));
    if (error || !data) {
      const e = error as { status?: unknown; statusCode?: unknown; message?: unknown } | null;
      if (Number(e?.status ?? e?.statusCode) >= 500) return "unread";
      return !error || String(e?.status ?? e?.statusCode ?? "") === "404" || /not.?found|does not exist|no such/i.test(String(e?.message ?? "")) ? "absent" : "unread";
    }
    const raw = typeof data.text === "function" ? await data.text() : String(data);
    let proof: StoredFunded;
    try { proof = JSON.parse(raw) as StoredFunded; } catch { return "absent"; }
    return proof?.version === 1 && proof.digest === digest && proof.schedule ? proof : "absent";
  } catch {
    return "unread";
  }
}

/**
 * THE SERVER'S OWN CHANGE OF A PAID CARD carries its schedule to the new digest: only from a card whose schedule is already stored (so a card changed by anything else is never blessed), with the per-call bound computed here.
 * True for a card with no paid stage. False: nothing may be saved.
 */
export async function carryFundedProof(client: any, missionId: string, userId: string, previous: PricedPlan, next: PricedPlan, catalog: TregCatalog): Promise<boolean> {
  const stage = next.stages.find(isFundedStage);
  if (!stage) return true;
  const proof = await readFundedProof(client, missionId, userId, previous);
  if (proof === "absent" || proof === "unread") return false;
  const sizeKey = pageSizeKeyOf(proof.schedule.endpointId);
  const pageSize = sizeKey ? Number(stage.engine?.params?.[sizeKey]) : null;
  const perCall = fundedCallBoundMicros(proof.schedule.endpointId, catalog, pageSize);
  const pages = Number(stage.max_pages);
  if (next.stages.length !== 1 || stage.endpoint_id !== proof.schedule.endpointId || perCall === null || !(Number.isSafeInteger(pages) && pages > 0)) return false;
  const filterKey = requestOf(proof.schedule.endpointId)?.filterKey;
  if (filterKey && JSON.stringify(canon(stage.engine?.params?.[filterKey])) !== JSON.stringify(canon(proof.schedule.params[filterKey]))) return false;
  const digest = fundedPlanScope(next, userId);
  const schedule: FundedSchedule = { ...proof.schedule, pageSize, maxPages: pages, maxPerCallMicros: perCall, maxTotalMicros: pages * perCall };
  try {
    const { error } = await client.storage.from(AGENT_BUCKET).upload(proofPath(missionId, digest), JSON.stringify({ version: 1, digest, schedule }), { contentType: "application/json", upsert: true });
    return !error;
  } catch {
    return false;
  }
}

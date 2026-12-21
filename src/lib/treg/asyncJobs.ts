import type { CatalogEndpoint, TregCatalog } from "./catalog";
import { getPath } from "./shapeReader";
import { PLANNING_LIST_SAMPLE_ITEMS } from "../agentMission/constants";

/**
 * JOB-ONLY SOURCES (DT-20261208-crawl4ai-fix, D-0527): a catalog endpoint whose `async_config.job_only` is true answers a submit with a JOB, never with data. The gateway runs the whole
 * job (submit, polls, the finished answer) inside ONE paid call (agent/src/tregJob.ts): one reservation, one settlement. Everything here is pure and reads only the catalog's own data.
 */
export interface JobConfig {
  id_from: string;
  id_fallbacks?: string[];
  job_only: true;
  poll: { endpoint: string; param: { in?: string; name: string } };
  status: { path: string; progress?: unknown[]; success?: unknown[]; failure?: unknown[]; billed_failure?: unknown[] };
  result: { path: string; truncated_path?: string };
  usage?: { path: string; unit: "credit" | "usd" };
  interval?: number;
  max_age?: number;
  size?: { param: string; max: number };
  /** O-GH-LIST F1.1: read a finished job page by page on the SAME job id (the poll's own cursor input). */
  page?: { cursor_param: string; cursor_from: string; has_more_from: string; size_param?: string; size?: number };
  /** O-GH-LIST F1.1/F1.2: the job's charge is the submit's header (polls of a documented-free poll add 0). Without it: today's charge rule. */
  charge_at_submit?: boolean;
  /** O-GH-LIST F1.2: how long (seconds) a job may be resumed across calls, counted from its intent; at most JOB_MAX_TOTAL_S. */
  max_total?: number;
  /** D-0688: a planning sample of this job's customer list sends at most this many items (1..PLANNING_LIST_SAMPLE_ITEMS; it can only LOWER the default). */
  planning_sample_items?: number;
  /** D-0688 option A: "list_items" = a call is estimated (and held) at the items of the customer list it SENDS, without the 10-row default (TREG bills this job per person sent). */
  estimate_rows?: "list_items";
}

/** The longest a job may run (submit and polls together), seconds. */
export const JOB_MAX_AGE_S = 180;
/** The one deadline of a job (submit and polls together), ms: its catalog max_age, at most JOB_MAX_AGE_S. */
export const jobDeadlineMsOf = (cfg: Pick<JobConfig, "max_age">): number => Math.min(cfg.max_age ?? JOB_MAX_AGE_S, JOB_MAX_AGE_S) * 1000;
/** What the planner waits for a job-only sample beyond the job's own deadline (the gateway's reservation before the submit and its settlement after the answer). */
/** O-GH-LIST F1.2: the longest a job may be resumed across calls (from its intent), seconds. */
export const JOB_MAX_TOTAL_S = 3600;
/** The resume window of a job, ms: its max_total (else max_age, else JOB_MAX_AGE_S), at most JOB_MAX_TOTAL_S. */
export const jobMaxTotalMsOf = (cfg: Pick<JobConfig, "max_total" | "max_age">): number => Math.min(cfg.max_total ?? cfg.max_age ?? JOB_MAX_AGE_S, JOB_MAX_TOTAL_S) * 1000;
export const JOB_PLANNER_GRACE_MS = 15_000;

/** USD of one TREG credit. */
export const CREDIT_USD = 0.001;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** The endpoint's job config when it is a well-formed job-only config; null otherwise (then the endpoint is never treated as a job). */
export function jobConfigOf(endpoint: Pick<CatalogEndpoint, "async_config"> | null | undefined): JobConfig | null {
  const c = endpoint?.async_config as unknown;
  if (!isRecord(c) || c.job_only !== true) return null;
  const poll = c.poll as Record<string, unknown> | undefined;
  const param = isRecord(poll) ? (poll.param as Record<string, unknown> | undefined) : undefined;
  const status = c.status as Record<string, unknown> | undefined;
  const result = c.result as Record<string, unknown> | undefined;
  if (typeof c.id_from !== "string" || !c.id_from || !isRecord(poll) || typeof poll.endpoint !== "string" || !poll.endpoint) return null;
  if (!isRecord(param) || typeof param.name !== "string" || !param.name) return null;
  if (!isRecord(status) || typeof status.path !== "string" || !isRecord(result) || typeof result.path !== "string") return null;
  const size = c.size as Record<string, unknown> | undefined;
  if (size !== undefined && (!isRecord(size) || typeof size.param !== "string" || !Number.isSafeInteger(size.max) || (size.max as number) < 1)) return null;
  const nonBlank = (v: unknown): boolean => typeof v === "string" && v.trim() !== "";
  const page = c.page as Record<string, unknown> | undefined;
  if (page !== undefined && (!isRecord(page) || !nonBlank(page.cursor_param) || !nonBlank(page.cursor_from) || !nonBlank(page.has_more_from)
    || (page.size_param !== undefined && !nonBlank(page.size_param))
    || (page.size !== undefined && (!Number.isSafeInteger(page.size) || (page.size as number) < 1 || (page.size as number) > 1000)))) return null;
  if (c.charge_at_submit !== undefined && typeof c.charge_at_submit !== "boolean") return null;
  if (c.max_total !== undefined && (!Number.isSafeInteger(c.max_total) || (c.max_total as number) < 1)) return null;
  if (c.planning_sample_items !== undefined && (!Number.isSafeInteger(c.planning_sample_items) || (c.planning_sample_items as number) < 1 || (c.planning_sample_items as number) > PLANNING_LIST_SAMPLE_ITEMS)) return null;
  if (c.estimate_rows !== undefined && c.estimate_rows !== "list_items") return null;
  return c as unknown as JobConfig;
}

export function isJobOnlyEndpoint(catalog: Pick<TregCatalog, "byId">, id: string): boolean {
  return jobConfigOf(catalog.byId.get(id)) !== null;
}

/** The poll endpoints of the job-only sources: called only by the gateway inside a job, never admitted on their own. Other async polls are not in this set. */
const pollIdsCache = new WeakMap<TregCatalog, Set<string>>();
export function jobPollIdsOf(catalog: TregCatalog): Set<string> {
  const hit = pollIdsCache.get(catalog);
  if (hit) return hit;
  const ids = new Set<string>();
  pollIdsCache.set(catalog, ids);
  for (const e of catalog.endpoints) {
    const cfg = jobConfigOf(e);
    if (cfg) ids.add(cfg.poll.endpoint);
  }
  return ids;
}

/** The job id of a submit answer: the configured path, then each fallback, in order; only a non-blank string counts. */
export function jobIdOf(body: unknown, cfg: Pick<JobConfig, "id_from" | "id_fallbacks">): string | null {
  for (const path of [cfg.id_from, ...(cfg.id_fallbacks ?? [])]) {
    const v = getPath(body, path);
    if (typeof v === "string" && v.trim() !== "") return v;
  }
  return null;
}

/** The finished job's own total cost in USD (`usage.cost`), or null when the answer does not carry a usable one. */
export function usageUsdOf(body: unknown, cfg: Pick<JobConfig, "usage">): number | null {
  if (!cfg.usage) return null;
  const v = getPath(body, cfg.usage.path);
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0) return null;
  const usd = cfg.usage.unit === "credit" ? v * CREDIT_USD : v;
  return Number(usd.toFixed(9));
}

/** The one-shot size of a job source: the most rows one call can give (the size input's bound), or null for a source with no size. */
export function oneShotSizeOf(catalog: TregCatalog, id: string): number | null {
  return oneShotSizeOfEndpoint(catalog.byId.get(id));
}
export function oneShotSizeOfEndpoint(endpoint: Pick<CatalogEndpoint, "async_config"> | null | undefined): number | null {
  const cfg = jobConfigOf(endpoint);
  return cfg?.size ? cfg.size.max : null;
}

/** The sealed size of a job call: the size input's value when it is a whole number from 1 to the one-shot size; null when it is absent or anything else (the call is refused, never defaulted). */
export function jobSizeOf(endpoint: Pick<CatalogEndpoint, "async_config"> | null | undefined, params: Record<string, unknown>): number | null {
  const cfg = jobConfigOf(endpoint);
  if (!cfg?.size) return null;
  const v = params[cfg.size.param];
  return typeof v === "number" && Number.isSafeInteger(v) && v >= 1 && v <= cfg.size.max ? v : null;
}

/** Is a job call's size input missing or out of bounds (the gateway refuses it before any reservation)? False for a job source with no size and for any other endpoint. */
export function jobSizeInvalid(endpoint: Pick<CatalogEndpoint, "async_config"> | null | undefined, params: Record<string, unknown>): boolean {
  const cfg = jobConfigOf(endpoint);
  return Boolean(cfg?.size) && jobSizeOf(endpoint, params) === null;
}

/** Seals a job source's size input at the asked count: a whole number from 1 to the one-shot size (no count asked: the one-shot size). Other endpoints are returned as they are. */
export function sealJobSize(endpoint: Pick<CatalogEndpoint, "async_config"> | null | undefined, params: Record<string, unknown>, count: number | null | undefined): Record<string, unknown> {
  const cfg = jobConfigOf(endpoint);
  if (!cfg?.size) return params;
  const asked = typeof count === "number" && Number.isFinite(count) && count >= 1 ? Math.floor(count) : cfg.size.max;
  return { ...params, [cfg.size.param]: Math.max(1, Math.min(cfg.size.max, asked)) };
}

/**
 * DT-20261208-crawl4ai-fix Gate 2 P0-2: every RUNNABLE copy of a job-only source on a plan's stages (the recipe, its alternatives, the free/paid side copies) is resealed at the stage's approved count. A stage
 * that names no job-only source is returned as it is (the same object).
 */
export function sealJobCopies<S extends { planned_rows: number; engine?: unknown; paid_sources?: unknown }>(stages: ReadonlyArray<S>, catalog: Pick<TregCatalog, "byId">): S[] {
  const names = (v: unknown): boolean => Array.isArray(v) ? v.some(names) : isRecord(v) && ((typeof v.endpoint_id === "string" && jobConfigOf(catalog.byId.get(v.endpoint_id))?.size !== undefined) || Object.values(v).some(names));
  const walk = (v: unknown, rows: number): unknown => {
    if (Array.isArray(v)) return v.map((x) => walk(x, rows));
    if (!isRecord(v)) return v;
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) out[k] = walk(x, rows);
    if (typeof out.endpoint_id === "string" && isRecord(out.params)) out.params = sealJobSize(catalog.byId.get(out.endpoint_id), out.params, rows);
    return out;
  };
  return stages.map((s) => (!names(s.engine) && !names(s.paid_sources)) ? s : {
    ...s,
    ...(s.engine !== undefined ? { engine: walk(s.engine, s.planned_rows) } : {}),
    ...(s.paid_sources !== undefined ? { paid_sources: walk(s.paid_sources, s.planned_rows) } : {}),
  });
}

/** The words every one-shot note carries (an edit replaces the earlier note by them). */
export const ONE_SHOT_NOTE_MARK = "بحد أقصى في المرة الواحدة";

/** The card's sentence for a count above a source's one-shot size: what was asked, what one call reads, and that only what is delivered is paid. */
export function oneShotNoteAr(asked: number, cap: number, unitAr?: string): string {
  const ar = (n: number) => String(n).replace(/[0-9]/g, (d) => "٠١٢٣٤٥٦٧٨٩"[Number(d)]);
  return `${unitAr ? `${unitAr}: ` : ""}طلبت ${ar(asked)}، والمصدر يقرأ ${ar(cap)} ${ONE_SHOT_NOTE_MARK}، فالخطة ${ar(cap)} وتدفع فقط مقابل ما يُسلَّم.`;
}

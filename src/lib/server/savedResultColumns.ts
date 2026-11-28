import { latestDeliveredJob } from "./conversationJobs";
import { normalizeDataset } from "./normalizationPipeline";
import { inferSocialRowKind } from "./socialRows";
import { isInternalColumnKey, resolveColumn, type DatasetColumn } from "../fileSpec";
import { groupPartDataset } from "./multiProvider/groupPartDataset";
import { DELIVERED_SHAPE_MAX_BYTES, readDeliveredWorkbook } from "../agentMission/deliveredWorkbook";
import { readDeliveredTable } from "../agentMission/deliveredTable";

/**
 * The columns of the customer's latest delivered result, read from the saved data (never from the provider).
 * Used when a file-shaping request arrives and the page did not send the columns of the result on screen.
 */
export interface SavedResultColumns {
  /** the latest delivered job of this conversation, or null when there is none */
  jobId: string | null;
  columns: DatasetColumn[];
  sheet?: { name: string; count: number };
}

const COLUMNS_CACHE_MAX_JOBS = 100;
const COLUMNS_CACHE_TTL_MS = 5 * 60 * 1000;
const DEFAULT_COLUMNS_READ_TIMEOUT_MS = 3_000;
const INFLIGHT_MAX_AGE_MS = 30_000;
const INFLIGHT_JOIN_MAX_WAIT_MS = 5_000;
const INFLIGHT_TIMED_OUT = Symbol("inflight_timed_out");

interface CachedResultColumns {
  at: number;
  columns: DatasetColumn[];
  sheet?: { name: string; count: number };
}

interface InflightColumnEntry {
  promise: Promise<SavedResultColumns>;
  at: number;
}

/** Bounded memo of immutable delivered-file column headers (never holds rows; caches permanent outcomes only). */
const savedColumnsCache = new Map<string, CachedResultColumns>();
/** In-flight column reads per jobId so concurrent or timed-out turns never start duplicate storage reads/parses. */
const inflightColumnReads = new Map<string, InflightColumnEntry>();
let cacheGeneration = 0;

export function clearSavedResultColumnsCacheForTesting(): void {
  cacheGeneration++;
  savedColumnsCache.clear();
  inflightColumnReads.clear();
}

function setCachedColumns(jobId: string, entry: CachedResultColumns): void {
  if (savedColumnsCache.has(jobId)) savedColumnsCache.delete(jobId);
  else if (savedColumnsCache.size >= COLUMNS_CACHE_MAX_JOBS) {
    const oldest = savedColumnsCache.keys().next().value;
    if (oldest !== undefined) savedColumnsCache.delete(oldest);
  }
  savedColumnsCache.set(jobId, entry);
}

export async function readJobDatasetText(admin: any, job: { id: string; user_id: string }): Promise<string> {
  const group = await groupPartDataset(admin, job);
  if (group.kind === "frozen") return group.text;
  if (group.kind === "refuse") return "";
  const candidatePaths = [`${job.user_id}/${job.id}/data.json`, `${job.id}/data.json`, `json_${job.id}`];
  for (const bucketName of ["results", "partials"]) {
    const bucket = admin?.storage?.from?.(bucketName);
    if (!bucket || typeof bucket.download !== "function") continue;
    for (const path of candidatePaths) {
      const { data: blob, error } = await bucket.download(path);
      if (!error && blob) {
        if (typeof (blob as any).size === "number" && (blob as any).size > DELIVERED_SHAPE_MAX_BYTES) return "";
        return await blob.text();
      }
    }
  }
  return "";
}

async function deliveredColumnsFor(
  admin: any,
  job: any,
): Promise<{ columns: DatasetColumn[]; sheet?: { name: string; count: number }; permanent: boolean }> {
  try {
    const wb = await readDeliveredWorkbook(admin, { job });
    if (!wb.ok) return { columns: [], permanent: wb.reason !== "storage" };
    const table = await readDeliveredTable(wb.bytes, { headerOnly: true });
    if ("error" in table) return { columns: [], permanent: true };
    return {
      columns: table.columns.slice(0, 60),
      sheet: { name: table.sheetName, count: table.sheetCount },
      permanent: true,
    };
  } catch {
    return { columns: [], permanent: false };
  }
}

export async function loadLatestResultColumns(
  admin: any,
  scope: { conversationId: string; userId: string },
  options?: { timeoutMs?: number },
): Promise<SavedResultColumns> {
  const none: SavedResultColumns = { jobId: null, columns: [] };
  if (!admin || typeof admin.from !== "function") return none;
  const timeoutMs = options?.timeoutMs ?? DEFAULT_COLUMNS_READ_TIMEOUT_MS;
  const hasCallerTimeout = timeoutMs > 0 && Number.isFinite(timeoutMs);
  const epoch = cacheGeneration;

  const work = (async (): Promise<SavedResultColumns> => {
    try {
      const job = await latestDeliveredJob(admin, scope);
      if (!job?.id) return none;

      const hit = savedColumnsCache.get(job.id);
      if (hit && Date.now() - hit.at < COLUMNS_CACHE_TTL_MS) {
        return { jobId: job.id, columns: hit.columns, ...(hit.sheet ? { sheet: hit.sheet } : {}) };
      }
      if (hit) savedColumnsCache.delete(job.id);

      const startFresh = (): Promise<SavedResultColumns> => {
        let entry!: InflightColumnEntry;
        const promise = (async (): Promise<SavedResultColumns> => {
          try {
            const text = await readJobDatasetText(admin, job);
            if (!text) {
              if (job.endpoint_id === "agent-mission") {
                const res = await deliveredColumnsFor(admin, job);
                if (res.permanent && epoch === cacheGeneration) {
                  setCachedColumns(job.id, { at: Date.now(), columns: res.columns, ...(res.sheet ? { sheet: res.sheet } : {}) });
                }
                return { jobId: job.id, columns: res.columns, ...(res.sheet ? { sheet: res.sheet } : {}) };
              }
              return { jobId: job.id, columns: [] };
            }

            if (Buffer.byteLength(text, "utf8") > DELIVERED_SHAPE_MAX_BYTES) {
              if (epoch === cacheGeneration) setCachedColumns(job.id, { at: Date.now(), columns: [] });
              return { jobId: job.id, columns: [] };
            }

            const parsed = JSON.parse(text);
            parsed.metadata = parsed.metadata && typeof parsed.metadata === "object" ? parsed.metadata : {};
            const normalized = normalizeDataset(parsed, {
              platform: job.platform || undefined,
              title: parsed.metadata?.title || "نتائج",
              jobId: job.id,
              socialKind: inferSocialRowKind(job.endpoint_id, job.template_slug, job.capability_slug, job.platform),
            });
            const columns = (normalized.columns || []).slice(0, 60).map((key: string) => ({
              key,
              titleAr: normalized.codebook?.find((c: any) => c.field === key)?.titleAr || key,
            }));
            if (epoch === cacheGeneration) setCachedColumns(job.id, { at: Date.now(), columns });
            return { jobId: job.id, columns };
          } catch {
            return none;
          }
        })().finally(() => {
          if (inflightColumnReads.get(job.id) === entry) inflightColumnReads.delete(job.id);
        });
        entry = { promise, at: Date.now() };
        inflightColumnReads.set(job.id, entry);
        return promise;
      };

      const existing = inflightColumnReads.get(job.id);
      if (existing) {
        const age = Date.now() - existing.at;
        if (age <= INFLIGHT_MAX_AGE_MS) {
          if (hasCallerTimeout) return await existing.promise;
          const remaining = Math.max(0, Math.min(INFLIGHT_MAX_AGE_MS - age, INFLIGHT_JOIN_MAX_WAIT_MS));
          if (remaining > 0) {
            let ageTimer: ReturnType<typeof setTimeout> | undefined;
            let raced: SavedResultColumns | typeof INFLIGHT_TIMED_OUT;
            try {
              raced = await Promise.race([
                existing.promise,
                new Promise<typeof INFLIGHT_TIMED_OUT>((resolve) => {
                  ageTimer = setTimeout(() => resolve(INFLIGHT_TIMED_OUT), remaining);
                }),
              ]);
            } finally {
              if (ageTimer !== undefined) clearTimeout(ageTimer);
            }
            if (raced !== INFLIGHT_TIMED_OUT) return raced;
            const afterHit = savedColumnsCache.get(job.id);
            if (afterHit && Date.now() - afterHit.at < COLUMNS_CACHE_TTL_MS) {
              return { jobId: job.id, columns: afterHit.columns, ...(afterHit.sheet ? { sheet: afterHit.sheet } : {}) };
            }
            const current = inflightColumnReads.get(job.id);
            if (current && current !== existing && Date.now() - current.at <= INFLIGHT_MAX_AGE_MS) {
              return await current.promise;
            }
          }
        }
      }

      return await startFresh();
    } catch {
      return none;
    }
  })();

  if (!hasCallerTimeout) return work;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<SavedResultColumns>((resolve) => {
        timer = setTimeout(() => resolve(none), timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** Contact details, links, record ids and status flags: a sheet per one of these is never what a customer means. */
const NOT_A_GROUPING_COLUMN = /(?:^|_)(?:phone|email|url|website|linkedin|id)(?:_|$)|_status$/;

/**
 * One question's worth of choices: the columns a customer can actually split or sort by, longest text fields last. With `forGrouping` the contact, link, id and status columns are left out
 * (or filtered structurally by `groupable` when supplied). The product's own fields (`isInternalColumnKey`) are never offered. `preferred` (titles of real columns, the ones closest to what the customer asked for) come FIRST.
 */
export function columnChoicesAr(
  columns: DatasetColumn[],
  limit = 8,
  forGrouping = false,
  preferred: string[] = [],
  groupable?: ReadonlySet<string>,
): string[] {
  const long = /^(?:text|comment_text|description|bio|methodology)$/;
  const visible = columns.filter((c) => !isInternalColumnKey(c.key));
  const useGroupable = forGrouping && Boolean(groupable && groupable.size > 0);
  const usable = forGrouping
    ? (useGroupable ? visible.filter((c) => groupable!.has(c.key)) : visible.filter((c) => !NOT_A_GROUPING_COLUMN.test(c.key)))
    : visible;
  const ordered = [...usable.filter((c) => !long.test(c.key)), ...usable.filter((c) => long.test(c.key))];
  const titles = [...new Set(ordered.map((c) => c.titleAr))];
  const first = preferred.map((p) => resolveColumn(p, useGroupable ? visible : usable)?.titleAr).filter((t): t is string => Boolean(t));
  return [...new Set([...first, ...titles])].slice(0, limit);
}

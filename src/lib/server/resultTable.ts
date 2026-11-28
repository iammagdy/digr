import { latestDeliveredJob } from "./conversationJobs";
import { normalizeDataset } from "./normalizationPipeline";
import { inferSocialRowKind } from "./socialRows";
import { FILE_SPEC_LIMITS, isInternalColumnKey, type DatasetColumn } from "../fileSpec";
import { DELIVERED_SHAPE_MAX_BYTES, readDeliveredWorkbook } from "../agentMission/deliveredWorkbook";
import { readDeliveredTable } from "../agentMission/deliveredTable";
import { readJobDatasetText } from "./savedResultColumns";

export const RESULT_VALUES_MAX_ROWS = 20_000;
export const RESULT_VALUES_MAX_PER_COLUMN = 2_000;
export const RESULT_VALUE_MAX_CHARS = 80;
export const SAMPLE_VALUE_MAX_CHARS = 30;
export const SAMPLE_VALUES_MAX_PER_COLUMN = 4;
export const LONG_TEXT_P90_CHARS = 80;
const LONG_TEXT_SAMPLES_MAX_PER_COLUMN = 2;

export type ValueForm = "url" | "email" | "number" | "text";

export interface ResultTable {
  jobId: string;
  columns: DatasetColumn[];
  rows: Array<Record<string, any>>;
  sheet: { name: string; count: number } | null;
}

export interface ColumnProfileEntry {
  nonEmpty: number;
  distinct: number;
  form: ValueForm;
  p90Len: number;
}

/**
 * Pure string-shape classifier (no word lists, no locale assumptions):
 * url, email, numeric/phone shape (digits/+/-/()/space with >=7 digits and no letters, or plain finite number), or text.
 */
export function valueForm(v: unknown): ValueForm {
  if (typeof v === "number" && Number.isFinite(v)) return "number";
  if (v === null || v === undefined || typeof v === "object") return "text";
  const s = String(v).trim();
  if (!s) return "text";
  if (/^https?:\/\//i.test(s)) return "url";
  const at = s.indexOf("@");
  if (at > 0 && at === s.lastIndexOf("@") && at < s.length - 1 && !/\s/.test(s)) return "email";
  if (!/\p{L}/u.test(s)) {
    if (/^-?[\d\u0660-\u0669]+(?:[.,\u066c][\d\u0660-\u0669]+)?$/.test(s)) return "number";
    const digits = (s.match(/[\d\u0660-\u0669]/g) ?? []).length;
    if (digits >= 7 && /^[+\d\u0660-\u0669()\-.\s]+$/.test(s)) return "number";
  }
  return "text";
}

/** One bounded read of the conversation's latest delivered result (legacy JSON or sealed agent workbook). Never throws. */
export async function loadLatestResultTable(
  admin: any,
  scope: { conversationId: string; userId: string },
): Promise<ResultTable | null> {
  if (!admin || typeof admin.from !== "function") return null;
  try {
    const job = await latestDeliveredJob(admin, scope);
    if (!job?.id) return null;
    const text = await readJobDatasetText(admin, job);
    if (!text) {
      if (job.endpoint_id !== "agent-mission") return null;
      const wb = await readDeliveredWorkbook(admin, { job });
      if (!wb.ok) return null;
      const table = await readDeliveredTable(wb.bytes, { maxRows: RESULT_VALUES_MAX_ROWS });
      if ("error" in table) return null;
      return {
        jobId: job.id,
        columns: table.columns.slice(0, FILE_SPEC_LIMITS.maxColumns),
        rows: table.rows,
        sheet: { name: table.sheetName, count: table.sheetCount },
      };
    }
    if (Buffer.byteLength(text, "utf8") > DELIVERED_SHAPE_MAX_BYTES) return null;
    const parsed = JSON.parse(text);
    parsed.metadata = parsed.metadata && typeof parsed.metadata === "object" ? parsed.metadata : {};
    if (!parsed.metadata.template) parsed.metadata.template = job.template_slug || job.endpoint_id;
    const socialKind = inferSocialRowKind(job.endpoint_id, job.template_slug, job.capability_slug, job.platform);
    if (!parsed.metadata.socialKind && socialKind) parsed.metadata.socialKind = socialKind;
    const normalized = normalizeDataset(parsed, {
      platform: job.platform || undefined,
      title: parsed.metadata?.title || "نتائج",
      jobId: job.id,
      socialKind,
    });
    const rows = Array.isArray(normalized.rows) ? (normalized.rows as Array<Record<string, any>>) : [];
    if (rows.length > RESULT_VALUES_MAX_ROWS) return null;
    const columns = (normalized.columns || []).slice(0, FILE_SPEC_LIMITS.maxColumns).map((key: string) => ({
      key,
      titleAr: normalized.codebook?.find((c: any) => c.field === key)?.titleAr || key,
    }));
    return { jobId: job.id, columns, rows, sheet: null };
  } catch {
    return null;
  }
}

/** Distinct short values (<= 80 chars) per visible column, capped at 2,000 per column. Internal columns are skipped. */
export function distinctValues(table: Pick<ResultTable, "columns" | "rows">): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  const rows = table.rows.slice(0, RESULT_VALUES_MAX_ROWS);
  for (const col of table.columns) {
    if (isInternalColumnKey(col.key)) continue;
    const seen = new Set<string>();
    for (const row of rows) {
      const v = row?.[col.key];
      if (v === null || v === undefined || typeof v === "object") continue;
      const text = String(v).trim();
      if (text && text.length <= RESULT_VALUE_MAX_CHARS) seen.add(text);
      if (seen.size >= RESULT_VALUES_MAX_PER_COLUMN) break;
    }
    out[col.key] = [...seen];
  }
  return out;
}

/** Structural profile per visible column: non-empty count, distinct value count, dominant value form, and trimmed p90 length. */
export function columnProfile(table: Pick<ResultTable, "columns" | "rows">): Record<string, ColumnProfileEntry> {
  const profile: Record<string, ColumnProfileEntry> = {};
  const rows = table.rows.slice(0, RESULT_VALUES_MAX_ROWS);
  for (const col of table.columns) {
    if (isInternalColumnKey(col.key)) continue;
    let nonEmpty = 0;
    const seen = new Set<string>();
    const lengths: number[] = [];
    const forms: Record<ValueForm, number> = { url: 0, email: 0, number: 0, text: 0 };
    for (const row of rows) {
      const v = row?.[col.key];
      if (v === null || v === undefined || typeof v === "object") continue;
      const s = String(v).trim();
      if (!s) continue;
      nonEmpty++;
      lengths.push(s.length);
      seen.add(s);
      forms[valueForm(typeof v === "number" ? v : s)]++;
    }
    let form: ValueForm = "text";
    if (nonEmpty > 0) {
      const ranked = (["url", "email", "number", "text"] as ValueForm[]).sort((a, b) => forms[b] - forms[a]);
      if (ranked[0] !== "text" && forms[ranked[0]] * 2 >= nonEmpty) form = ranked[0];
    }
    lengths.sort((a, b) => a - b);
    const p90Len = lengths.length === 0 ? 0 : (lengths[Math.min(lengths.length - 1, Math.floor(0.9 * (lengths.length - 1)))] ?? 0);
    profile[col.key] = { nonEmpty, distinct: seen.size, form, p90Len };
  }
  return profile;
}

/** Keys structurally suitable for sheet-per-value splitting: short text form (p90Len <= 80), 2..maxSheets distinct values, <= ceil(0.8 * nonEmpty). */
export function groupableKeys(profile: Record<string, ColumnProfileEntry>): Set<string> {
  const keys = new Set<string>();
  for (const [key, entry] of Object.entries(profile)) {
    if (isInternalColumnKey(key)) continue;
    if (
      entry.form === "text" &&
      entry.p90Len <= LONG_TEXT_P90_CHARS &&
      entry.nonEmpty >= 2 &&
      entry.distinct >= 2 &&
      entry.distinct <= FILE_SPEC_LIMITS.maxSheets &&
      entry.distinct <= Math.ceil(entry.nonEmpty * 0.8)
    ) {
      keys.add(key);
    }
  }
  return keys;
}

/** Visible text keys whose trimmed p90 length exceeds LONG_TEXT_P90_CHARS (excluding internal, email, url, number/phone columns). */
export function longTextKeys(profile: Record<string, ColumnProfileEntry>): Set<string> {
  const keys = new Set<string>();
  for (const [key, entry] of Object.entries(profile)) {
    if (isInternalColumnKey(key)) continue;
    if (entry.nonEmpty > 0 && entry.form === "text" && entry.p90Len > LONG_TEXT_P90_CHARS) {
      keys.add(key);
    }
  }
  return keys;
}

function normalizeSampleText(raw: unknown): string {
  return String(raw ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/[«»]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function cleanSampleValue(raw: unknown): string {
  return normalizeSampleText(raw).slice(0, SAMPLE_VALUE_MAX_CHARS).trim();
}

function cleanLongSampleValue(raw: string): string {
  const normalized = normalizeSampleText(raw);
  if (!normalized) return "";
  if (normalized.length <= SAMPLE_VALUE_MAX_CHARS) return normalized;
  const cut = normalized.slice(0, SAMPLE_VALUE_MAX_CHARS).trim();
  return cut ? `${cut}…` : "";
}

function hasUnsafeLongTextSample(raw: string): boolean {
  return raw.includes("@") || raw.includes("://") || /[\d\u0660-\u0669]{7,}/.test(raw);
}

/**
 * Sample values per eligible visible column:
 * - Short text columns (p90 <= 80): up to 4 most frequent cleaned values (<= 30 chars each).
 * - Long-text columns (p90 > 80): first 2 distinct non-empty safe cells in row order (skipping @, ://, or 7+ digits; <= 30 chars + "…").
 * Excludes internal columns and email/url/number/phone-form columns.
 */
export function sampleValues(
  table: Pick<ResultTable, "columns" | "rows">,
  existingProfile?: Record<string, ColumnProfileEntry>,
): Record<string, string[]> {
  const profile = existingProfile ?? columnProfile(table);
  const rows = table.rows.slice(0, RESULT_VALUES_MAX_ROWS);
  const out: Record<string, string[]> = {};
  for (const col of table.columns) {
    if (isInternalColumnKey(col.key)) continue;
    const prof = profile[col.key];
    if (!prof || prof.nonEmpty === 0 || prof.form !== "text") continue;
    if (prof.p90Len > LONG_TEXT_P90_CHARS) {
      const seen = new Set<string>();
      const picked: string[] = [];
      for (const row of rows) {
        const v = row?.[col.key];
        if (v === null || v === undefined || typeof v === "object") continue;
        const raw = String(v).trim();
        if (!raw || hasUnsafeLongTextSample(raw)) continue;
        const cleaned = cleanLongSampleValue(raw);
        if (!cleaned || seen.has(cleaned)) continue;
        seen.add(cleaned);
        picked.push(cleaned);
        if (picked.length >= LONG_TEXT_SAMPLES_MAX_PER_COLUMN) break;
      }
      if (picked.length > 0) out[col.key] = picked;
      continue;
    }
    const counts = new Map<string, number>();
    for (const row of rows) {
      const v = row?.[col.key];
      if (v === null || v === undefined || typeof v === "object") continue;
      const raw = String(v).trim();
      if (!raw) continue;
      const cleaned = cleanSampleValue(raw);
      if (cleaned) counts.set(cleaned, (counts.get(cleaned) ?? 0) + 1);
    }
    const sorted = [...counts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, SAMPLE_VALUES_MAX_PER_COLUMN)
      .map(([val]) => val);
    if (sorted.length > 0) out[col.key] = sorted;
  }
  return out;
}

/** True only when the turn's columns are non-empty and every turn column key exists in the loaded table (subset match). */
export function tableMatchesColumns(table: Pick<ResultTable, "columns">, shapingColumns: DatasetColumn[]): boolean {
  if (shapingColumns.length === 0) return false;
  const tableKeys = new Set(table.columns.map((c) => c.key));
  return shapingColumns.every((c) => tableKeys.has(c.key));
}

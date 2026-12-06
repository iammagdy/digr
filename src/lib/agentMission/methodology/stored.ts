import { AGENT_BUCKET } from "../constants";
import { readWorkbookMethodology, type WorkbookMethodology } from "./readWorkbook";

/**
 * THE METHODOLOGY THE WORKER STORES AT DELIVERY (D-0499). The customer's Excel holds data only, so the methodology the one-page PDF is written from no longer travels in it. The worker reads it from the workbook it built (before the summary sheet is taken out) and stores it as
 * one small JSON object NEXT TO the delivered workbook, in the mission's own folder: `result/methodology-<sha256 of the xlsx>.json`. The name carries the workbook's hash, so the object belongs to exactly one delivered file: a preparation that ran again and built another
 * workbook wrote another object, and a stored one is never read for a workbook it does not belong to (the hash inside is checked too). Created once (create-only): nothing overwrites it. No database, no migration.
 * An OLDER delivery has no such object and its workbook still carries the summary sheet: the PDF is then read from the workbook, as it always was (`loadMissionMethodology`). Nothing here knows a provider, an endpoint or a price.
 */
export const STORED_METHODOLOGY_VERSION = 1;
export const STORED_METHODOLOGY_MAX_BYTES = 262_144;
export interface StoredMethodology { version: 1; xlsx_sha: string; items: Array<{ label: string; values: string[] }>; table: { head: string[]; rows: string[][] } }

const SHA_RE = /^[a-f0-9]{64}$/;
export const storedMethodologyPath = (xlsxSha: string): string => `result/methodology-${xlsxSha}.json`;

/** What is stored for a workbook: the items and the counts table the summary sheet stated (the PDF reads nothing else). */
export function storedMethodologyOf(xlsxSha: string, m: WorkbookMethodology): StoredMethodology {
  return { version: STORED_METHODOLOGY_VERSION, xlsx_sha: xlsxSha, items: m.items.map((i) => ({ label: i.label, values: [...i.values] })), table: { head: [...m.table.head], rows: m.table.rows.map((r) => [...r]) } };
}

const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");

/** The stored object as the methodology the document is built from; null when it is not a valid object of version 1 for THIS workbook hash. Pure. */
export function parseStoredMethodology(raw: string, xlsxSha: string): WorkbookMethodology | null {
  if (raw.length > STORED_METHODOLOGY_MAX_BYTES || !SHA_RE.test(xlsxSha)) return null;
  let v: unknown;
  try { v = JSON.parse(raw); } catch { return null; }
  if (!v || typeof v !== "object") return null;
  const o = v as { version?: unknown; xlsx_sha?: unknown; items?: unknown; table?: unknown };
  if (o.version !== STORED_METHODOLOGY_VERSION || o.xlsx_sha !== xlsxSha || !Array.isArray(o.items) || o.items.length === 0) return null;
  const items: WorkbookMethodology["items"] = [];
  for (const i of o.items) {
    const it = i as { label?: unknown; values?: unknown } | null;
    if (!it || typeof it.label !== "string" || !strings(it.values)) return null;
    items.push({ label: it.label, values: it.values });
  }
  const t = o.table as { head?: unknown; rows?: unknown } | null;
  if (!t || !strings(t.head) || !Array.isArray(t.rows) || !t.rows.every(strings)) return null;
  return { items, table: { head: t.head, rows: t.rows as string[][] }, reasons: [], sheets: [] };
}

const isMissingObject = (error: unknown): boolean => {
  const e = error as { status?: unknown; statusCode?: unknown; message?: unknown } | null;
  return String(e?.status ?? e?.statusCode ?? "") === "404" || /not.?found|does not exist|no such/i.test(String(e?.message ?? ""));
};
const bytesOf = async (blob: any): Promise<Buffer> => Buffer.from(typeof blob.arrayBuffer === "function" ? await blob.arrayBuffer() : blob);

export type LoadedMethodology = { ok: true; methodology: WorkbookMethodology; from: "stored" | "workbook" } | { ok: false; status: number; error: string };

/**
 * THE METHODOLOGY OF A DELIVERED MISSION: the stored object first (a delivery after D-0499); when there is none, the workbook's own summary sheet (an older delivery). A storage failure that is not «not found» is a failure (503), never a silent fall back. A stored object that
 * is invalid or belongs to another hash is not used (the workbook is read instead; a data-only workbook then has none and the answer is the «no recorded methodology» refusal). Every failure answer says that nothing was charged. Read only.
 */
export async function loadMissionMethodology(admin: any, mission: { missionId: string; xlsx: { path: string; sha256?: string | null } }): Promise<LoadedMethodology> {
  const bucket = admin.storage.from(AGENT_BUCKET);
  const sha = typeof mission.xlsx.sha256 === "string" ? mission.xlsx.sha256 : "";
  if (SHA_RE.test(sha)) {
    try {
      const { data: blob, error } = await bucket.download(`${mission.missionId}/${storedMethodologyPath(sha)}`);
      if (error && !isMissingObject(error)) return { ok: false, status: 503, error: "تعذر تجهيز ملف المنهجية؛ لم يتم خصم أي نقاط." };
      if (!error && blob) {
        const stored = parseStoredMethodology((await bytesOf(blob)).toString("utf8"), sha);
        if (stored) return { ok: true, methodology: stored, from: "stored" };
      }
    } catch {
      return { ok: false, status: 503, error: "تعذر تجهيز ملف المنهجية؛ لم يتم خصم أي نقاط." };
    }
  }
  const { data: blob, error } = await bucket.download(`${mission.missionId}/${mission.xlsx.path}`);
  if (error || !blob) return { ok: false, status: 409, error: "تعذر العثور على ملف النتائج؛ لم يتم خصم أي نقاط." };
  const methodology = await readWorkbookMethodology(await bytesOf(blob));
  if (!methodology) return { ok: false, status: 409, error: "ملف هذا الطلب لا يحمل قسم المنهجية المسجّل؛ لم يتم خصم أي نقاط." };
  return { ok: true, methodology, from: "workbook" };
}

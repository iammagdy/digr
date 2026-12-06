import type { WorkbookMethodology } from "./readWorkbook";

/**
 * THE DATA-COLLECTION METHODOLOGY DOCUMENT (round 21), built by code from the methodology the delivered file itself states (readWorkbook.ts) and the file's layout. Formal Arabic. White-label: it names the platforms and kinds of source the file already names, never a provider,
 * an endpoint, a price in dollars or a model's vendor. EVERY NUMBER IN IT IS A NUMBER OF THE DELIVERED FILE (its own lines, its counts table, its sheets' delivered records and date marks): the fixed sentences below carry no number at all, and the document has no date, no page
 * number and no count of its own. No model writes any of it, so nothing is rephrased and nothing can be added.
 */
export type DocBlock =
  | { kind: "label"; text: string }
  | { kind: "paragraph"; text: string }
  | { kind: "bullet"; text: string }
  | { kind: "table"; head: string[]; rows: string[][] };
export interface DocSection { heading: string; blocks: DocBlock[] }
export interface MethodologyDocument {
  /** The brand name in the band of the page (Diger's). */
  brand: string;
  title: string;
  /** What the request was, in a few words (the delivered file's title). */
  subtitle: string;
  sections: DocSection[];
}

export const METHODOLOGY_DOC_TITLE_AR = "منهجية جمع البيانات";
export const METHODOLOGY_BRAND_AR = "ديجر";
/** The methods item the delivered file states (agent/src/methodology.ts METHODS_LABEL). */
const METHODS_ITEM = "الطرق المستخدمة";
/** The three lines of an older file (written before the methods item existed): what it says it did to the results. */
const LEGACY_METHOD_LABELS = ["المرشّحات المطبّقة", "إزالة المكرر", "كيف فُحصت الصلة بطلبك"];
const REQUEST_LABEL = "طلبك (بكلماتك)";
const LIMITS_LABEL = "حدود هذا التسليم";
const NOT_RECORDED_PREFIX = "لا مرشّحات";
/** THE PAGE IS ONE PAGE (D-0485 item 5): the caps below keep every part short; the renderer then fits the rest on the page. */
export const MAX_METHODS = 8;
export const MAX_LIMITS = 3;
export const MAX_COUNT_ROWS = 5;
const LINE_CAP = 220;
const REQUEST_CAP = 240;
const ONE_LINE_AR = "كُتب هذا المستند آليًا من بيانات التسليم نفسها، وهو يصف طرق جمع البيانات فقط.";
const cap = (text: string, n: number): string => (text.length <= n ? text : `${text.slice(0, n - 1).trimEnd()}…`);

/**
 * THE ONE-PAGE METHODOLOGY (D-0485 item 5): Diger-branded (the renderer's band), Arabic, right to left, and it says in words the methods the mission REALLY used (the methods item of the delivered file, written from the stages the mission ran). It carries the request in a line,
 * the delivered counts table (the file's own numbers) and the limits of the delivery, nothing else: no sheet-and-column listing, no source names, no tool, code language or vendor. Built by code from the file's own lines; no model writes it.
 */
export function buildMethodologyDocument(input: { methodology: WorkbookMethodology; subtitleAr: string }): MethodologyDocument {
  const m = input.methodology;
  const byLabel = new Map(m.items.map((i) => [i.label, i.values] as const));
  const sections: DocSection[] = [];

  const stated = byLabel.get(METHODS_ITEM);
  const methods = (stated ?? LEGACY_METHOD_LABELS.flatMap((l) => byLabel.get(l) ?? []).filter((v) => !v.startsWith(NOT_RECORDED_PREFIX))).filter((v) => v.trim() !== "");
  if (methods.length > 0) sections.push({ heading: "الطرق التي استُخدمت في هذه المهمة", blocks: methods.slice(0, MAX_METHODS).map((t): DocBlock => ({ kind: "bullet", text: cap(t, LINE_CAP) })) });

  const asked: DocBlock[] = [];
  const request = byLabel.get(REQUEST_LABEL)?.[0];
  if (request) asked.push({ kind: "paragraph", text: cap(request, REQUEST_CAP) });
  if (m.table.head.length > 0 && m.table.rows.length > 0) asked.push({ kind: "table", head: m.table.head, rows: m.table.rows.slice(0, MAX_COUNT_ROWS) });
  if (asked.length > 0) sections.push({ heading: "ما طُلب وما سُلّم", blocks: asked });

  const limits = (byLabel.get(LIMITS_LABEL) ?? []).slice(0, MAX_LIMITS);
  if (limits.length > 0) sections.push({ heading: LIMITS_LABEL, blocks: limits.map((l): DocBlock => ({ kind: "bullet", text: cap(l, LINE_CAP) })) });

  sections.push({ heading: "عن هذا المستند", blocks: [{ kind: "paragraph", text: ONE_LINE_AR }] });
  return { brand: METHODOLOGY_BRAND_AR, title: METHODOLOGY_DOC_TITLE_AR, subtitle: input.subtitleAr, sections };
}

/** Every line of text the document draws, in order (the renderer draws exactly these). */
export function documentLines(doc: MethodologyDocument): string[] {
  const out: string[] = [doc.brand, doc.title, doc.subtitle];
  for (const s of doc.sections) {
    out.push(s.heading);
    for (const b of s.blocks) {
      if (b.kind === "table") out.push(...b.head, ...b.rows.flat());
      else out.push(b.text);
    }
  }
  return out.filter((l) => l !== "");
}

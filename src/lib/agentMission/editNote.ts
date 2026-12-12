import { formatAr } from "../arabicDigits";
import { pointsAr } from "../pointsFormat";
import { itemNounOf } from "./itemNoun";
import type { PricedPlan } from "./plan";

export const EDIT_DONE_PREFIX_AR = "اتعدّل الطلب";
export const EDIT_FAILED_PREFIX_AR = "تعذّر تطبيق التعديل";
export const EDIT_NOOP_AR = "الخطة كما هي بالفعل، لم يتغيّر شيء.";

export const editFailedAr = (reasonAr: string): string => `${EDIT_FAILED_PREFIX_AR}: ${reasonAr}`;

/** Customer-facing summary of what changed in an edited plan, built solely from stage structure and the already-priced total. */
export function editSummaryAr(before: PricedPlan, after: PricedPlan): string {
  const beforeByKey = new Map(before.stages.map((s) => [s.key, s]));
  const afterByKey = new Map(after.stages.map((s) => [s.key, s]));
  const parts: string[] = [];

  for (const s of after.stages) {
    if (s.deliver === false) continue;
    const prev = beforeByKey.get(s.key);
    if (!prev) continue;
    if (s.parent_key === null) {
      if (s.planned_rows !== prev.planned_rows) {
        parts.push(`${s.title_ar} ${formatAr(prev.planned_rows)} ← ${formatAr(s.planned_rows)}`);
      }
    } else if (
      s.per_parent_rows !== undefined
      && prev.per_parent_rows !== undefined
      && s.per_parent_rows !== prev.per_parent_rows
    ) {
      const parent = afterByKey.get(s.parent_key) ?? beforeByKey.get(s.parent_key);
      const parentNoun = itemNounOf(parent?.title_ar ?? "").singular;
      parts.push(`${s.title_ar} ${formatAr(prev.per_parent_rows)} ← ${formatAr(s.per_parent_rows)} لكل ${parentNoun}`);
    }
  }

  const maxLine = `أقصى سعر الآن ${pointsAr(after.price.maxChargePoints)}`;
  return parts.length > 0
    ? `${EDIT_DONE_PREFIX_AR}: ${parts.join(" · ")} · ${maxLine}`
    : `${EDIT_DONE_PREFIX_AR} · ${maxLine}`;
}

/** Classifies a card message produced by our fixed edit templates into done, failed, or null. */
export function cardNoteOf(contentAr: unknown): { kind: "done" | "failed"; textAr: string } | null {
  if (typeof contentAr !== "string") return null;
  if (contentAr.startsWith(EDIT_DONE_PREFIX_AR)) return { kind: "done", textAr: contentAr };
  if (contentAr.startsWith(EDIT_FAILED_PREFIX_AR)) return { kind: "failed", textAr: contentAr };
  return null;
}

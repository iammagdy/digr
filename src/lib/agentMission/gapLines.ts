import type { Gap } from "./toolInput";

/**
 * DT-20261206-card-filter-parity (D-0500, D-0501): Designer-approved plan-card copy (verbatim from DT-20261206-card-filter-parity-COPY.md).
 */
export const COPY = {
  HEADLINE_NEUTRAL: "جمع {count} {unit} عن {topic}",
  HEADLINE_NEUTRAL_NO_TOPIC: "جمع {count} {unit}",
  STAGE_TITLE_NEUTRAL: "جمع {count} {unit}",
  GAP_PARTIAL_REPLIES: "نصفّي الردود بقدر ما يتيحه المصدر؛ وقد يمرّ بعضها، وتظهر هذه النتائج في الملف.",
  GAP_PARTIAL_REPOSTS: "نصفّي إعادات النشر بقدر ما يتيحه المصدر؛ وقد يمرّ بعضها، وتظهر هذه النتائج في الملف.",
  GAP_PARTIAL_LANGUAGE: "نصفّي اللغة بقدر ما يتيحه المصدر؛ وقد تمرّ نتائج بلغة أخرى، وتظهر هذه النتائج في الملف.",
  GAP_NONE_REPLIES: "المصدر لا يتيح تصفية الردود، فقد تظهر ضمن النتائج. إن كان هذا مهمًا لك، اضغط «عدّل الطلب».",
  GAP_NONE_REPOSTS: "المصدر لا يتيح تصفية إعادات النشر، فقد تظهر ضمن النتائج. إن كان هذا مهمًا لك، اضغط «عدّل الطلب».",
  GAP_NONE_LANGUAGE: "المصدر لا يتيح تصفية اللغة، فقد تظهر نتائج بلغات أخرى. إن كان هذا مهمًا لك، اضغط «عدّل الطلب».",
  GAP_NONE_DATE: "المصدر لا يتيح تصفية الفترة الزمنية، فقد تظهر نتائج من تواريخ أخرى. إن كان هذا مهمًا لك، اضغط «عدّل الطلب».",
  GAP_NONE_COUNTRY: "المصدر لا يتيح تصفية البلد أو المكان، فقد تظهر نتائج من أماكن أخرى. إن كان هذا مهمًا لك، اضغط «عدّل الطلب».",
  METHOD_PARTIAL_SUFFIX: "(تصفية جزئية بقدر ما يتيحه المصدر)",
} as const;

export type CopyKey = keyof typeof COPY;

export function fillCopy(key: CopyKey, vars: { count?: string; unit?: string; platform?: string; topic?: string } = {}): string {
  return COPY[key]
    .replace(/\{count\}/g, vars.count ?? "")
    .replace(/\{unit\}/g, vars.unit ?? "")
    .replace(/\{platform\}/g, vars.platform ?? "")
    .replace(/\{topic\}/g, vars.topic ?? "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

const KEY_BY_CLS: Record<string, string> = {
  replies: "REPLIES",
  reposts: "REPOSTS",
  language: "LANGUAGE",
  date: "DATE",
  country: "COUNTRY",
};

/**
 * THE HONEST GAP STATEMENT (docs/REDESIGN.md section 3, S1 item 1.7, owner decision D7). The ranking has already tried every other tool that can carry the customer's conditions; for each condition no tool can carry, the plan card says so, in plain Arabic and
 * before approval, and the customer chooses: go on (D-0485: the condition is applied by code to every row read and a row it excludes is not delivered; only the named source keeps its column), change the request, or cancel. Nothing is charged before the choice. Pure; every sentence passes checkCustomerText (Arabic only, no source names).
 */
const WHAT_AR: Record<string, { no: string; mark: string }> = {
  date: { no: "الفترة الزمنية", mark: "فنستبعد ما كان خارج الفترة التي طلبتها قبل التسليم، وما يُستبعد لا يُحسب ولا يُخصم، وقد يقلّ العدد المسلَّم عن المطلوب." },
  language: { no: "اللغة", mark: "فنستبعد ما لم يكن باللغة التي طلبتها قبل التسليم، وما يُستبعد لا يُحسب ولا يُخصم، وقد يقلّ العدد المسلَّم عن المطلوب." },
  country: { no: "البلد", mark: "فقد تصلك نتائج من بلدان أخرى." },
  account: { no: "الحساب", mark: "فقد تصلك نتائج من حسابات أخرى، وفي الملف عمود يبيّن هل النتيجة من المصدر الذي سمّيته." },
  replies: { no: "استبعاد الردود أو تضمينها", mark: "فنطبّق شرطك على الردود وإعادات النشر قبل التسليم، وما يُستبعد لا يُسلَّم ولا يُحسب ولا يُخصم، وقد يقلّ العدد المسلَّم عن المطلوب." },
};
export const GAP_CHOICE_LINE_AR = "يمكنك المتابعة كما هي، أو أن تعدّل الطلب، أو الإلغاء قبل الاعتماد، ولن يُخصم منك شيء قبل اعتمادك.";

/** The lines for the conditions the chosen tool cannot carry: one per condition, then one closing line that names the choice. Empty when there is no gap. */
export function gapLinesAr(gaps: ReadonlyArray<Gap>): string[] {
  const seen = new Set<string>();
  const lines: string[] = [];
  for (const g of gaps) {
    const dedup = `${g.cls}|${g.unit_ar ?? ""}|${g.level ?? ""}`;
    if (seen.has(dedup)) continue;
    const k = KEY_BY_CLS[g.cls];
    if (g.level === "partial" && k && `GAP_PARTIAL_${k}` in COPY) {
      seen.add(dedup);
      lines.push(fillCopy(`GAP_PARTIAL_${k}` as CopyKey, { unit: g.unit_ar ?? "" }));
      continue;
    }
    if (g.level === "none" && k && `GAP_NONE_${k}` in COPY) {
      seen.add(dedup);
      lines.push(fillCopy(`GAP_NONE_${k}` as CopyKey, { unit: g.unit_ar ?? "" }));
      continue;
    }
    const what = WHAT_AR[g.cls];
    if (!what) continue;
    seen.add(dedup);
    lines.push(g.reason === "not_enforced" ? `المصدر المختار يستخدم ${what.no} لتوجيه الطلب فقط ولا يضمن أن تكون كل النتائج منه، ${what.mark}` : `المصدر المختار لا يسمح بتحديد ${what.no}، ${what.mark}`);
  }
  return lines.length > 0 ? [...lines, GAP_CHOICE_LINE_AR] : [];
}

/** Adds the gap lines to the plan's notes (shown open on the card), once: a line already there is not added again. */
export function applyGapNotes(plan: { notes_ar?: string[] }, gaps: ReadonlyArray<Gap>): void {
  const lines = gapLinesAr(gaps);
  if (lines.length === 0) return;
  const have = new Set(plan.notes_ar ?? []);
  const add = lines.filter((l) => !have.has(l));
  if (add.length > 0) plan.notes_ar = [...(plan.notes_ar ?? []), ...add];
}

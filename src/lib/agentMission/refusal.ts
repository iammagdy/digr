/**
 * WHY A MISSION ENDED WITHOUT A CARD, in exactly one of four classes, decided by CODE from what the planning really did (the calls and how it ended), never from the model's own wording:
 *
 *   needs_detail  the request lacks one essential detail: the agent asks ONE question with ready answers (status «needs_input»; the question tool refuses a question without 2 to 4 answers);
 *   unsupported   our sources cannot serve this request with the precision asked (the catalog has no source for it, or what the sources returned does not fit it): said as it is;
 *   internal      OUR planning failed (it ran out of its own budget or the provider's daily limit, every source it tried failed or was unavailable, or it ended without an answer): the hold is not taken, the admin is flagged,
 *                 the customer is told it was ours and is never told «nothing found»;
 *   empty_source  the source truly has nothing for this request: only when a REAL sample call returned no item and no call returned any.
 *
 * Each has its own Arabic sentence. Pure: no I/O.
 */
export type RefusalClass = "needs_detail" | "unsupported" | "internal" | "empty_source";

export interface PlanningCallFact { phase?: string; endpoint_id?: string; status: string; refused_reason?: string | null; rows_returned?: number | null }

export interface NoCardEndInput {
  /** What the model said when it ended with «cannot_serve»: a claim code checks. Null: it did not end that way. */
  claim: "unsupported" | "empty" | null;
  /** The planning run ended with no plan, no question and no ending (a crash, the turn or time limit, the memory limit). */
  endedWithoutAnswer: boolean;
  /** Why it ended without an answer (for the admin only). */
  stop?: string;
  calls: ReadonlyArray<PlanningCallFact>;
  /**
   * PLANNER RELIABILITY (docs/DIGER-INTELLIGENCE-FINAL-ACCEPTANCE.md): the plans the planner proposed that code refused, and what the LAST refusal was about. «formal»: the plan's form (yield_from, sample rows, columns, filters,
   * capabilities); «data»: what the sources returned contradicts the request (no sampled row matches the stage's rule). Absent: no plan was proposed.
   */
  planRejections?: { count: number; last: "formal" | "data" };
  /** DT-20261206-realestate-news-refusal: the capability discovery found validated sources for EVERY stage of the request (so a no-card end after our own plan refusals is never «our sources do not serve this»). */
  sourcesAvailable?: boolean;
  /** DT-20261118-09 F2: the planner understood the people of the companies, and the endpoint ids of the catalog's people-of-company tools (from the catalog's own capability metadata, never a name list). */
  peopleAsked?: boolean;
  peopleEndpointIds?: ReadonlySet<string>;
}

/** The refusals that mean the PLANNING ran out of something of ours (its source budget, the provider's daily limit, the cost recorder). */
// P0 (15 Nov 2026, msn_8824508f840f703dee69): a call refused because OUR request lacked an input the source requires (an X search with no query) is our malformed request, never «our sources do not serve this»
const OWN_LIMIT = /^(over_budget|daily_cap|recording_unavailable|missing_params)/;
const SOURCE_DOWN = /^source_unavailable/;

/**
 * DT-20261206-realestate-news-refusal: true only when the capability discovery found validated sources for EVERY stage of the request (at least one stage, each with an eligible source).
 * Pure, so the «every, not some» rule is pinned by a unit test instead of living inline in runMission.ts.
 */
export function sourcesAvailableOf(discovery: { stages: ReadonlyArray<{ eligible: ReadonlyArray<unknown> }> } | null | undefined): boolean {
  return Boolean(discovery) && discovery!.stages.length > 0 && discovery!.stages.every((s) => s.eligible.length > 0);
}

export function classifyNoCardEnd(input: NoCardEndInput): { cls: RefusalClass; reason: string } {
  if (input.endedWithoutAnswer) {
    // O-FIBER-NOPLAN P4: a plain end (no limit reached) with NO sent planning call: the sources did not give what was asked; never «a limit on our side»
    const stop = input.stop ?? "unknown";
    if (stop === "end" && !input.calls.some((c) => (c.phase ?? "planning") === "planning")) return { cls: "unsupported", reason: "no_plan_silent" };
    return { cls: "internal", reason: `no_plan(${stop.slice(0, 40)})` };
  }
  const planning = input.calls.filter((c) => (c.phase ?? "planning") === "planning");
  const limit = planning.find((c) => c.status === "refused" && OWN_LIMIT.test(String(c.refused_reason ?? "")));
  if (limit) return { cls: "internal", reason: `planning_${String(limit.refused_reason).split(":")[0]}` };
  const real = planning.filter((c) => c.status === "ok" || c.status === "empty");
  // DT-20261118-09 F2: the people were asked for and no people tool answered (every call failed or was refused, or none was made): that is a failure to reach them, never «they were not found» and never «not served».
  // A catalog with no people tool says nothing about them (an empty set is no evidence).
  const peopleIds = input.peopleEndpointIds;
  // FIX1 (Gate 2 P1-1): only when the COMPANIES answered with rows (something real was found for the people to hang on); a companies search that was empty or failed, or no call at all, keeps its own class
  const isPeople = (c: PlanningCallFact): boolean => c.endpoint_id !== undefined && peopleIds !== undefined && peopleIds.has(c.endpoint_id);
  if (input.peopleAsked && peopleIds && peopleIds.size > 0 && planning.some((c) => c.status === "ok" && (c.rows_returned ?? 0) > 0 && !isPeople(c)) && !planning.some((c) => c.endpoint_id !== undefined && peopleIds.has(c.endpoint_id) && (c.status === "ok" || c.status === "empty"))) {
    return { cls: "internal", reason: planning.some((c) => c.endpoint_id !== undefined && peopleIds.has(c.endpoint_id)) ? "people_sources_failed" : "people_sources_not_tried" };
  }
  // every source it tried failed or was unavailable: nothing was learned about the request, and that is ours
  if (planning.length > 0 && real.length === 0 && planning.some((c) => c.status === "failed" || SOURCE_DOWN.test(String(c.refused_reason ?? "")))) return { cls: "internal", reason: "sources_failed" };
  if (input.claim === "empty" && real.length > 0 && real.every((c) => (c.rows_returned ?? 0) === 0)) return { cls: "empty_source", reason: "sample_empty" };
  // the sources gave rows and the planner proposed plans that code refused for their FORM, then gave up: the data may well be available, the failure is OUR planner's, never «our sources do not serve this» (defect C)
  if (input.planRejections && input.planRejections.count > 0 && input.planRejections.last === "formal" && (real.some((c) => (c.rows_returned ?? 0) > 0) || input.sourcesAvailable === true)) return { cls: "internal", reason: `plan_invalid_after_${Math.min(input.planRejections.count, 99)}_rejections` };
  return { cls: "unsupported", reason: input.claim === "empty" ? "claimed_empty_but_rows_returned" : "not_served" };
}

export const UNSUPPORTED_AR = "مصادرنا لا تخدم هذا الطلب بالدقة المطلوبة الآن، فلم نجهّز له خطة ولم يُخصم منك شيء. يمكنك تعديل الطلب أو تجربة صيغة أخرى له.";
/** O-FIBER-NOPLAN P4 (COPY.md d751ab85): a silent end with no sent source call. */
export const NO_PLAN_SILENT_AR = "لم نتمكن من تجهيز خطة لهذا الطلب، لأن المصادر المتاحة لا تقدّم البيانات التي طلبتها. لم يُخصم منك شيء. عدّل الطلب: قلّل العدد أو اكتب البيانات التي تريدها بدقّة.";
export const INTERNAL_PLANNING_AR = "تعذّر تجهيز خطة لطلبك بسبب حد من جانبنا، وليس لأن المصدر خالٍ من النتائج. أبلغنا فريقنا ليراجعه، ولم يُخصم منك شيء. جرّب الطلب مرة أخرى بعد قليل.";
export const EMPTY_SOURCE_AR = "بحثنا في المصادر المتاحة فلم نجد ما يطابق طلبك، ولم يُخصم منك شيء.";

/** The sentence the customer reads for a class that has no question of its own. */
export const refusalSentenceAr = (cls: Exclude<RefusalClass, "needs_detail">): string => (cls === "internal" ? INTERNAL_PLANNING_AR : cls === "empty_source" ? EMPTY_SOURCE_AR : UNSUPPORTED_AR);

/** DT-20261118-09 F2: what the customer reads when the people sources could not be reached: ours, said as it is (passes checkCustomerText; nothing is held in a planning that ended without a card). */
export const PEOPLE_UNAVAILABLE_AR = "تعذّر الوصول إلى مصدر بيانات مسؤولي الشركات الآن، وليس لأنهم غير موجودين. أبلغنا فريقنا ليراجعه، ولم يُخصم منك شيء. جرّب الطلب مرة أخرى بعد قليل.";
/** DT-20261119-11 D6: every source the planning tried failed (a provider that answered an error, a price the approved planning money did not cover): a plain source failure, never «a limit on our side» and never a name, a number or a cause. The typed reason (`sources_failed`) stays for the admin only. */
export const SOURCES_FAILED_AR = "تعذّر الوصول إلى المصادر المناسبة لطلبك الآن، وليس لأن النتائج غير موجودة. لم نجهّز خطة ولم يُخصم منك شيء. جرّب الطلب مرة أخرى بعد قليل.";
/** The sentence of a no-card end: the people sentence when the reason is about the people sources, the source-failure sentence when every source failed, else the class's own. */
export const noCardSentenceAr = (v: { cls: RefusalClass; reason: string }): string => (v.reason === "no_plan_silent" ? NO_PLAN_SILENT_AR : v.cls === "internal" && /^people_sources_/.test(v.reason) ? PEOPLE_UNAVAILABLE_AR : v.cls === "internal" && v.reason === "sources_failed" ? SOURCES_FAILED_AR : refusalSentenceAr(v.cls as Exclude<RefusalClass, "needs_detail">));

/**
 * DT-20261128-treg-company-tools PR-5 CUSTOMER COPY (D-0306, D-0307, D-0308), keyed by the DESIGNER's copy ids (handoff customer-copy-v2.md / copy-v2.json). Code builds every customer string of the
 * closed question, the widening offer and the people offer from these templates only: no catalog description and no raw catalog value is ever shown. `PLACEHOLDER` marks the ids the DESIGNER set does not cover yet.
 */
export const PR5_COPY = {
  KINDS: { location: "البلد", city: "المدينة", industry: "مجال العمل", company_size: "حجم الشركة", count: "العدد" },
  B6_QUESTION_TITLE_PARTIAL: "لقينا شركات ببعض الشروط المطلوبة، تحب نكمّل إزاي؟",
  B6_QUESTION_TITLE_ALL_APPLIED: "لقينا شركات بالشروط اللي طلبتها، تحب نكمّل إزاي؟",
  B6_OPTION_DELIVER_FOUND_BUTTON: "سلّمني الشركات اللي لقيتوها",
  B6_OPTION_DELIVER_LOOKALIKE: ["سلّمني الشركات اللي لقيتوها (الخيار الأول)", "سلّمني الشركات اللي لقيتوها (الخيار الثاني)"],
  B6_STATUS_APPLIED: "اتطبق",
  B6_STATUS_UNCERTAIN: "مش متأكدين منه",
  B6_OPTION_WIDEN_HELD_TEMPLATE: "وسّع لـ: {held}",
  B6_OPTION_WIDEN_GENERIC: "وسّع البحث",
  B6_OPTION_EDIT: "عدّل الطلب",
  B6_OPTION_PEOPLE: "ضيف مسؤولي الشركات",
  CARD_NOTE_HELD_INDUSTRIES_TEMPLATE: "بعتنا: {sent}، ونقدر نوسّع لـ: {held}.",
  CARD_NOTE_PEOPLE_GENERIC: "لو حابب نضيف مسؤولي الشركات دي (زي المديرين أو أصحاب القرار)، عرفنا قبل ما توافق على الخطة.",
  /** PLACEHOLDER (not in the DESIGNER set yet): a requested condition whose kind has no label of its own (revenue, websites). */
  KIND_OTHER: "شرط تاني من طلبك",
  /** PLACEHOLDER: the requested conditions are not known for this request (no structured answer named them). */
  B6_OTHER_CONDITIONS_UNCERTAIN: "باقي الشروط اللي طلبتها: مش متأكدين منه",
  /** PLACEHOLDER: a held value whose checked label failed the customer-text check. */
  HELD_VALUE_GENERIC: "مجال قريب من طلبك",
  /** PLACEHOLDER: the line of the closed question that names an option before its conditions. */
  B6_OPTION_DETAIL_PREFIX: "{option}:",
} as const;

/** The condition kind of a filter of the reviewed company rows (their `filterContract` keys); null: no kind label of its own (shown with `KIND_OTHER`). */
export const CONDITION_KIND_OF_FILTER: Readonly<Record<string, keyof typeof PR5_COPY.KINDS>> = {
  headquarters_countries: "location",
  headquarters_cities: "city",
  industries: "industry",
  company_size: "company_size",
};

export const fillCopy = (template: string, slots: Record<string, string>): string => template.replace(/\{(\w+)\}/g, (_m, key: string) => slots[key] ?? "");

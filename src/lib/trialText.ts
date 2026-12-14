/**
 * DT-20261213 (PLAN.md §B7): the free trial's customer text, verbatim from the plan (DESIGNER reviews; no expiry wording anywhere).
 * Created by PR-B3 (the worker's trial ends need the two cap sentences); PR-B7 adds the rest of the file.
 */

/** The trial's day cap (account or pool) is used up: the planning or the approval ends, nothing charged. */
export const TRIAL_DAY_DONE_AR = "خلصت تجربتك المجانية النهارده. ارجع بكرة أو اشحن رصيدك وكمّل على طول. خططك محفوظة ومتخصمش منك حاجة.";

/** The trial's three priced plans are used: no new card is shown, nothing charged. */
export const TRIAL_PLANS_DONE_AR = "استخدمت الـ ٣ خطط بتوع التجربة المجانية. اشحن رصيدك علشان تعمل خطط جديدة. خططك محفوظة ومتخصمش منك حاجة.";

/** The trial text of a cap refusal reason: `plans` → the plans sentence; every other cap → the day sentence. */
export function trialRefusalTextAr(reason: string): string {
  return reason === "plans" ? TRIAL_PLANS_DONE_AR : TRIAL_DAY_DONE_AR;
}

/** PR-B7 (PLAN §B7, used by C5): the delivered sample rows could not be proved, so the rest of this plan does not run; nothing charged. */
export const TRIAL_SAMPLE_PROOF_MISSING_AR = "تعذّر التحقق من محتوى العيّنة المُسلَّمة، لذا لن نستكمل الباقي على هذه الخطة. لم يُخصم شيء من رصيدك، ويمكنك بدء طلب جديد.";

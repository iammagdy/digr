import { countAr, type ItemNoun } from "../agentMission/itemNoun";
import { formatAr } from "../arabicDigits";
import { pointsToEgp } from "../topupAmount";

/** Verbatim SPEC-v3.2 & SPEC-v3.1 copy constants (Arabic-only, zero Latin, zero provider names, zero promise tokens). */
export const CALC_TITLE = "حاسبة التكلفة";
export const MODE_BUDGET = "معايا كام؟";
export const MODE_TARGET = "عايز كام؟";
export const BUDGET_LABEL = "معاك كام جنيه؟";
export const CURRENCY_UNIT = "جنيه";
export const BUDGET_ZERO_HINT = "اكتب مبلغ أكبر من صفر عشان تشوف رصيدك يجيب إيه.";
/** DT-20261204-launch-ui-fixes (D-0447): the line for an amount over the box's 7-digit limit. No number in it: it states no price and no limit figure. */
export const BUDGET_TOO_LARGE_HINT = "المبلغ ده أكبر من اللي تقدر الحاسبة تحسبه. اكتب مبلغ أصغر.";
export const LIST_COL_KIND = "النوع";
export const LIST_COL_CAP_V32 = "تقريبًا لطلب زي ده";
export const ROW_ZERO = "لا يكفي لطلب واحد";
export const ROW_CEILING_VALUE = "٥٬٠٠٠ (أقصى عدد في الطلب الواحد)";
export const CALC_FOOTER_HONEST_LINE =
  "الأرقام دي محسوبة بنفس معادلة السعر على طلبات حقيقية؛ السعر النهائي لطلبك بيظهر في الخطة قبل ما توافق، وبتدفع بس للي يوصلك.";
export const CATALOG_EMPTY = "تعذّر تحميل أنواع البيانات حاليًا؛ جرّب التحديث بعد لحظات.";
export const TARGET_KIND_LABEL = "اختار نوع البيانات";
export const TARGET_COUNT_LABEL = "العدد المطلوب";
export const TARGET_DECREASE = "تقليل العدد";
export const TARGET_INCREASE = "زيادة العدد";
export const CHAT_LINK = "عندك طلب معيّن؟ اكتبه في المحادثة وهنجهّزلك خطة بسعرها";

export const SCOPE_BY_KEY: Record<string, string> = {
  news: "من نتايج البحث عن موضوع",
  companies: "ببياناتها المتاحة",
  facebook_posts: "من صفحة فيسبوك معروفة",
  youtube_comments: "على فيديو يوتيوب معيّن",
  tiktok_comments: "على فيديو تيك توك معيّن",
  youtube_videos: "من قناة يوتيوب",
  x_posts: "عن موضوع",
  places: "من الخرائط",
};

const ROW_TITLE_BY_ID: Record<string, string> = {
  news: "أخبار",
  companies: "شركات",
  "facebook-posts": "بوستات فيسبوك",
  "youtube-comments": "كومنتات يوتيوب",
  "tiktok-comments": "كومنتات تيك توك",
  "youtube-videos": "فيديوهات يوتيوب",
  "x-posts": "بوستات إكس",
  places: "أماكن",
};

export function rowTitleAr(id: string): string | null {
  return ROW_TITLE_BY_ID[id] ?? null;
}

export function timesAr(times: number): string {
  const n = Math.max(0, Math.floor(times));
  if (n === 1) return "مرة واحدة";
  if (n === 2) return "مرتين";
  if (n >= 3 && n <= 10) return `${formatAr(n)}\u00A0مرات`;
  return `${formatAr(n)}\u00A0مرة`;
}

export function pointsEgpAr(points: number, cv: number): string {
  return `${formatAr(points)}\u00A0نقطة · ${formatAr(pointsToEgp(points, cv))}\u00A0جنيه`;
}

export function targetResultAr(points: number, egp: number): string {
  return `حوالي ${formatAr(points)}\u00A0نقطة · ${formatAr(egp)}\u00A0جنيه لطلب زي ده`;
}

export function packageFitAr(packageEgp: number, times: number): string {
  return `أصغر باقة تكفيه: ${formatAr(packageEgp)}\u00A0جنيه (تكفي الطلب ده ${timesAr(times)}).`;
}

export function rowAr(count: number, noun: ItemNoun, ceilingRows: number): string {
  const c = Math.max(0, Math.floor(count));
  if (c <= 0) return ROW_ZERO;
  if (c >= ceilingRows) return ROW_CEILING_VALUE;
  return countAr(c, noun);
}

export function overCapAr(capPoints: number, cv: number, maxAllowedCount: number, noun: ItemNoun): string {
  return `الطلب ده أكبر من الحد الواحد (${pointsEgpAr(capPoints, cv)})؛ المتاح ${countAr(maxAllowedCount, noun)}.`;
}

export function minTopupAr(minPoints: number, cv: number): string {
  return `أقل مبلغ للشحن ${formatAr(pointsToEgp(minPoints, cv))}\u00A0جنيه (${formatAr(minPoints)}\u00A0نقطة).`;
}

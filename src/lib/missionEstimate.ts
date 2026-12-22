import type { CustomerAffordability } from "./agentMission/customerActions";
import type { CustomerMissionView } from "./agentMission/customerView";
import { pointsAr } from "./pointsFormat";
import { toArabicDigits } from "./arabicDigits";
import { countKindOfSlug, countPlainAr } from "./planCounts";
import { DEFAULT_JOB_POINTS_CAP, computePublicCalculatorQuote, getPublicCalculatorOptions } from "./calculatorPricing";
import { chargeForUnits, reserveForUnits } from "./recordPricing";
import { DEFAULT_MISSION_PRICING_SETTINGS, minimumLineAr } from "./missionPricing";
import { DECISION_MAKER_UNIT_PRICES_POINTS, decisionMakerQuotePoints, type ContactField } from "../functions/shared/decisionMakerPricing";
import { DEFAULT_PRICING_SETTINGS } from "../functions/shared/quotes";
import { SOCIAL_PLATFORM_LABEL_AR, detectSocialIntent, type SocialPlatformId } from "./socialTasks";
import { understandMission, understoodLineAr } from "./consultantCopy";
import { volumeForPointsCap } from "./pointsCap";
import { decisionMakersPerRequestLineAr, limitedByServiceCeiling, recordsInOneJob, reserveInOneJob } from "./jobSizing";
import { AGENT_MAX_DELIVERED_ROWS } from "./agentMission/constants";
import { defaultCalculatorRows } from "./calculator/rates";
import { largestFitting, priceFor } from "./calculator/math";

type CardFields = Pick<CustomerMissionView, "phase" | "summaryAr" | "requestPartsAr" | "countLinesAr" |
  "assumptionsAr" | "unservedAr" | "questionAr" | "questionOptionsAr" | "priceFacts" | "priceNoteAr" | "currentLineAr">;

export type CalculatorCard = CardFields & {
  stages: Array<Pick<CustomerMissionView["stages"][number], "titleAr" | "rowsAr" | "deliver">>;
  affordability?: Pick<CustomerAffordability, "mode">;
  limit?: { over: boolean };
};

/** Read only the facts the customer already sees on the saved mission card. */
export function calculatorCardOf(view: CustomerMissionView & { affordability?: CustomerAffordability }): CalculatorCard {
  const ready = view.phase === "plan";
  return {
    phase: view.phase,
    summaryAr: view.summaryAr,
    requestPartsAr: view.requestPartsAr,
    stages: view.stages.map(({ titleAr, rowsAr, deliver }) => ({ titleAr, rowsAr, deliver })),
    countLinesAr: view.countLinesAr,
    assumptionsAr: view.assumptionsAr,
    unservedAr: view.unservedAr,
    questionAr: view.questionAr,
    questionOptionsAr: view.questionOptionsAr,
    priceFacts: ready ? view.priceFacts : [],
    priceNoteAr: ready ? view.priceNoteAr : null,
    currentLineAr: view.currentLineAr,
    ...(ready && view.affordability ? { affordability: { mode: view.affordability.mode } } : {}),
    ...(ready && view.limit ? { limit: { over: view.limit.over } } : {}),
  };
}

/** The legacy unit estimate still used for historical examples and legacy quote compatibility. */
export type EstimateKind = "comments" | "posts" | "videos" | "companies" | "people";

export interface EstimateInput {
  kind: EstimateKind;
  platform?: SocialPlatformId | null;
  /** Records wanted. */
  volume?: number | null;
  /** The customer's budget in points: it sets the volume the reserve can hold. */
  budgetPoints?: number | null;
  /** «كل التعليقات / كل المنشورات» with no number: needs a cap. */
  openEnded?: boolean;
  /** Decision makers: the contact fields asked for. */
  contactFields?: ContactField[];
  /** The live daily limit as points, when known (the server reads it). */
  dailyCapPoints?: number;
  /** The posts are FOUND by a keyword or topic (not a link, a page or a channel): on Facebook that is another service, priced for the search that finds each post. */
  byKeyword?: boolean;
}

export type EstimateResult =
  | {
      status: "ok";
      slug: string;
      unitPricePoints: number;
      volume: number;
      /** What is charged if every record is delivered (never above the reserve). */
      expectedPoints: number;
      /** What is held while the job runs (the buffer is on the hold only). */
      reservePoints: number;
      expectedEgp: number;
      reserveEgp: number;
      creditValueEgp: number;
      /** One job's live limit, in points, and what that limit holds. */
      jobCapPoints: number;
      fitsInOneJob: boolean;
      maxVolumeInOneJob: number;
      jobsNeeded: number;
      notesAr: string[];
    }
  | { status: "needs_cap"; notesAr: string[] }
  | { status: "needs_platform"; notesAr: string[] }
  | { status: "unsupported"; notesAr: string[] };

const SOCIAL_SLUG: Record<string, string> = {
  "comments:youtube": "social-youtube-comments",
  "comments:tiktok": "social-tiktok-comments",
  "comments:facebook": "social-facebook-comments",
  "videos:youtube": "social-youtube-videos",
  "videos:tiktok": "social-tiktok-videos",
  "posts:x": "social-x-posts",
  "posts:facebook": "social-facebook-posts",
};

export function estimateSlug(kind: EstimateKind, platform?: SocialPlatformId | null, byKeyword = false): string | null {
  if (kind === "companies") return "icypeas-companies-search";
  if (kind === "people") return "professional-people-search";
  if (!platform) return null;
  if (byKeyword && kind === "comments" && platform === "facebook") return "social-facebook-keyword-comments";
  // «videos» on Facebook are its page posts
  const key = `${kind === "videos" && platform === "facebook" ? "posts" : kind}:${platform}`;
  return SOCIAL_SLUG[key] ?? null;
}

/** The price of one decision maker with the contact fields asked for (both by default, like the quote writer). */
function personUnitPoints(fields: ContactField[]): number {
  return DECISION_MAKER_UNIT_PRICES_POINTS.basePerson + (fields.includes("work_email") ? DECISION_MAKER_UNIT_PRICES_POINTS.workEmail : 0) + (fields.includes("phone") ? DECISION_MAKER_UNIT_PRICES_POINTS.phone : 0);
}

/**
 * How many decision makers ONE request holds, from the shared sizing function: the same one the estimate, the calculator and the
 * quote writer use, with the live daily limit when the page knows it. A public page states this number; it never types it.
 */
export function decisionMakersPerRequest(options: { contactFields?: ContactField[]; dailyCapPoints?: number } = {}): number {
  const fields: ContactField[] = options.contactFields && options.contactFields.length ? options.contactFields : ["work_email", "phone"];
  const jobCapPoints = Math.min(DEFAULT_JOB_POINTS_CAP, typeof options.dailyCapPoints === "number" && options.dailyCapPoints >= 0 ? Math.floor(options.dailyCapPoints) : DEFAULT_JOB_POINTS_CAP);
  return recordsInOneJob({ unitPricePoints: personUnitPoints(fields), capPoints: jobCapPoints, safetyBuffer: DEFAULT_PRICING_SETTINGS.safetyBuffer, chargeCapped: true });
}

/** «الطلب الواحد يتسع حتى ٣ صناع قرار؛ ويمكنك تقديم أكثر من طلب.» for a public page. */
export function decisionMakersPerRequestLine(options: { contactFields?: ContactField[]; dailyCapPoints?: number } = {}): string {
  return decisionMakersPerRequestLineAr(decisionMakersPerRequest(options));
}

const n = (value: number) => toArabicDigits(Math.max(0, Math.round(value)));
const egp = (points: number, creditValueEgp: number) => Number((points * creditValueEgp).toFixed(2));
const reserveNoteAr = (reservePoints: number) => `السعر تقريبي: يُخصم فقط مقابل النتائج المطابقة التي تصلك فعلًا، والحجز (${pointsAr(reservePoints, n)}) يشمل احتياطيًا، وما لم يُستخدم منه رجع لمحفظتك.`;

/**
 * The per-record estimate (unit price x volume, no model allowance). It is the price of the listed services and of the kinds with no calculator
 * example; for a kind the calculator prices (companies, X posts) a public page uses estimateMission, which reads the calculator rows instead.
 */
export function estimatePerRecord(input: EstimateInput): EstimateResult {
  const settings = DEFAULT_PRICING_SETTINGS;
  const slug = estimateSlug(input.kind, input.platform, input.byKeyword === true);
  if (!slug) {
    return input.kind === "comments" || input.kind === "posts" || input.kind === "videos"
      ? input.platform
        ? { status: "unsupported", notesAr: [`هذا النوع من البيانات غير متاح حاليًا على ${SOCIAL_PLATFORM_LABEL_AR[input.platform]}.`] }
        : { status: "needs_platform", notesAr: ["اختر المنصة لنحسب لك التكلفة."] }
      : { status: "unsupported", notesAr: ["هذا النوع غير متاح."] };
  }
  if (!getPublicCalculatorOptions().some((option) => option.slug === slug)) {
    return { status: "unsupported", notesAr: ["هذه الخدمة غير متاحة حاليًا."] };
  }

  // The unit price and the one-job limit come from the shared pricing function (the same one the quote writer uses).
  const probe = computePublicCalculatorQuote(slug, 1, 1, undefined, settings, undefined, undefined, input.dailyCapPoints);
  const isPeople = input.kind === "people";
  const fields: ContactField[] = input.contactFields && input.contactFields.length ? input.contactFields : ["work_email", "phone"];
  const perUnit = isPeople ? personUnitPoints(fields) : probe.unitPricePoints;
  const jobCapPoints = Math.min(DEFAULT_JOB_POINTS_CAP, typeof input.dailyCapPoints === "number" && input.dailyCapPoints >= 0 ? Math.floor(input.dailyCapPoints) : DEFAULT_JOB_POINTS_CAP);

  let volume = input.volume && input.volume > 0 ? Math.floor(input.volume) : 0;
  if (!volume && input.budgetPoints && input.budgetPoints > 0) volume = volumeForPointsCap(input.budgetPoints, perUnit, settings.safetyBuffer);
  if (!volume) {
    return input.openEnded || input.budgetPoints
      ? { status: "needs_cap", notesAr: ["الطلب المفتوح يحتاج حدًا أقصى: اكتب العدد المطلوب أو ميزانيتك بالنقاط."] }
      : { status: "needs_cap", notesAr: ["اكتب العدد المطلوب أو ميزانيتك بالنقاط لنحسب لك التكلفة."] };
  }

  // THE ONE PRICING RULE (missionPricing.ts): the same minimum charge the quote applies (max(minimum, ceil(volume x unit)); the reserve is max(minimum, ...) too); nothing delivered is never charged
  const minCharge = isPeople ? 0 : DEFAULT_MISSION_PRICING_SETTINGS.minChargePoints;
  const expectedPoints = Math.max(minCharge, chargeForUnits(volume, perUnit));
  // One shared rule for the one-job size (the quote writer's own: see jobSizing).
  const sizing = { unitPricePoints: perUnit, capPoints: jobCapPoints, safetyBuffer: settings.safetyBuffer, chargeCapped: isPeople, maxRecords: probe.maxRecordsPerJob };
  const maxVolumeInOneJob = recordsInOneJob(sizing);
  const fitsInOneJob = maxVolumeInOneJob >= volume;
  const unclippedReserve = isPeople
    ? decisionMakerQuotePoints(volume, fields, DECISION_MAKER_UNIT_PRICES_POINTS, settings.safetyBuffer, Number.MAX_SAFE_INTEGER)
    : reserveForUnits(volume, perUnit, settings.safetyBuffer);
  // Inside one job the writer clips a decision-maker hold to the cap; a request that needs several jobs shows the whole hold.
  const reservePoints = Math.max(minCharge, fitsInOneJob ? reserveInOneJob(volume, sizing) : unclippedReserve);
  const jobsNeeded = fitsInOneJob ? 1 : maxVolumeInOneJob > 0 ? Math.ceil(volume / maxVolumeInOneJob) : 0;

  const notesAr: string[] = [reserveNoteAr(reservePoints)];
  if (minCharge > 0) notesAr.push(minimumLineAr(DEFAULT_MISSION_PRICING_SETTINGS));
  if (!fitsInOneJob) {
    notesAr.push(maxVolumeInOneJob > 0
      ? `الطلب الواحد يتسع حاليًا لحوالي ${countPlainAr(Math.max(0, Math.round(maxVolumeInOneJob)), countKindOfSlug(slug))}${limitedByServiceCeiling(sizing) ? "" : ` (سقف الحجز ${pointsAr(jobCapPoints, n)})`}، فيلزم حوالي ${n(jobsNeeded)} طلبات منفصلة، أو سقف أعلى بعد موافقتنا.`
      : "سعر النتيجة الواحدة أعلى من سقف الحجز الحالي للطلب الواحد.");
  }
  return {
    status: "ok",
    slug,
    unitPricePoints: perUnit,
    volume,
    expectedPoints,
    reservePoints,
    expectedEgp: egp(expectedPoints, settings.creditValueEgp),
    reserveEgp: egp(reservePoints, settings.creditValueEgp),
    creditValueEgp: settings.creditValueEgp,
    jobCapPoints,
    fitsInOneJob,
    maxVolumeInOneJob,
    jobsNeeded,
    notesAr,
  };
}

/** The estimate slugs a public page prices from the calculator rows (the quote writer's own function, `priceFor`), and the example row of each. */
const CALCULATOR_EXAMPLE_BY_SLUG: Readonly<Record<string, string>> = {
  "icypeas-companies-search": "companies",
  "social-x-posts": "x-posts",
};

/**
 * The public estimate. Companies and X posts take charge and hold from the calculator rows (`priceFor`: the same function as the quote writer, with the
 * model allowance), so a page never shows less than the calculator. Listed services and the other kinds keep the per-record estimate.
 */
export function estimateMission(input: EstimateInput): EstimateResult {
  const slug = estimateSlug(input.kind, input.platform, input.byKeyword === true);
  const exampleId = slug ? CALCULATOR_EXAMPLE_BY_SLUG[slug] : undefined;
  if (!slug || !exampleId) return estimatePerRecord(input);
  const example = defaultCalculatorRows().find((row) => row.id === exampleId);
  // No calculator row: say so rather than fall back to the lower per-record price.
  if (!example) return { status: "unsupported", notesAr: ["هذه الخدمة غير متاحة حاليًا."] };

  const settings = DEFAULT_PRICING_SETTINGS;
  const jobCapPoints = Math.min(DEFAULT_JOB_POINTS_CAP, typeof input.dailyCapPoints === "number" && input.dailyCapPoints >= 0 ? Math.floor(input.dailyCapPoints) : DEFAULT_JOB_POINTS_CAP);
  const ctx = { settings: DEFAULT_MISSION_PRICING_SETTINGS, capPoints: jobCapPoints, ceilingRows: AGENT_MAX_DELIVERED_ROWS };
  let volume = input.volume && input.volume > 0 ? Math.floor(input.volume) : 0;
  if (!volume && input.budgetPoints && input.budgetPoints > 0) volume = largestFitting(example, input.budgetPoints, ctx);

  // The per-record estimate gives the status and the shared fields; its own price and fit fields are replaced below.
  const base = estimatePerRecord({ ...input, volume: volume || null, budgetPoints: null });
  if (base.status !== "ok") return base;

  const priced = priceFor(example, base.volume, ctx);
  // Price and hold come from the calculator. The one-job fit fields stay the per-record estimate's (they only matter above a page's fixed example volumes).
  return {
    ...base,
    unitPricePoints: priced.maxChargePoints / base.volume,
    expectedPoints: priced.maxChargePoints,
    reservePoints: priced.reservePoints,
    expectedEgp: egp(priced.maxChargePoints, settings.creditValueEgp),
    reserveEgp: egp(priced.reservePoints, settings.creditValueEgp),
    notesAr: [reserveNoteAr(priced.reservePoints), ...base.notesAr.slice(1)],
  };
}

/**
 * The wording of a result: «حتى حوالي X نقطة (حوالي Y ج.م)» — approximate, computed, never hand-typed. A range always reads LOW to HIGH, in points and in
 * pounds alike, and the pounds keep one decimal (a point is a tenth of a pound, so one decimal is exact and the two ends never collapse to the same
 * whole number or round to «٠»).
 */
export function estimateSummaryAr(result: Extract<EstimateResult, { status: "ok" }>): string {
  const egp = (value: number) => toArabicDigits(String(Number(value.toFixed(1))).replace(".", "٫"));
  const lowPoints = Math.min(result.expectedPoints, result.reservePoints);
  const highPoints = Math.max(result.expectedPoints, result.reservePoints);
  const lowEgp = Math.min(result.expectedEgp, result.reserveEgp);
  const highEgp = Math.max(result.expectedEgp, result.reserveEgp);
  return lowPoints === highPoints
    ? `حتى حوالي ${pointsAr(highPoints, n)} (حوالي ${egp(highEgp)} ج.م)`
    : `من حوالي ${n(lowPoints)} إلى ${pointsAr(highPoints, n)} (حوالي ${egp(lowEgp)} إلى ${egp(highEgp)} ج.م)`;
}

/* ---------------------------------------------------------------- the free-text box (deterministic, no model) */

export interface ParsedEstimateText {
  input: EstimateInput | null;
  /** What was understood, one sentence; null when nothing was. */
  understoodAr: string | null;
  /** What is still needed, in plain words. */
  missingAr: string[];
}

/** Reads a free-text request into an estimate input by code rules only (the same reader the chat uses). */
export function parseEstimateText(text: string, today: Date = new Date()): ParsedEstimateText {
  const body = String(text || "").trim().slice(0, 600);
  if (!body) return { input: null, understoodAr: null, missingAr: ["اكتب طلبك أو اختر من النموذج."] };
  const mission = understandMission(body, { today });
  const missingAr: string[] = [];

  let kind: EstimateKind | null = null;
  if (mission.kind === "companies") kind = "companies";
  else if (mission.kind === "people") kind = "people";
  else if (mission.kind === "social_ranked_comments" || mission.kind === "social_channel_topic" || mission.kind === "social_comments_url") kind = "comments";
  else if (mission.kind === "social_feed") kind = /تعليق|كومنت/.test(body) && !/بوست|منشور|تغريد|تويت/.test(body) ? "comments" : /فيديو|مقطع/.test(body) ? "videos" : "posts";
  if (!kind) return { input: null, understoodAr: null, missingAr: ["لم أفهم نوع البيانات؛ اذكر المنصة ونوع البيانات (تعليقات، منشورات، فيديوهات، شركات)."] };

  if ((kind === "comments" || kind === "posts" || kind === "videos") && !mission.platform) missingAr.push("اذكر المنصة.");
  const openEnded = mission.needsCap && !mission.volume && !mission.impliedVolume;
  if (!mission.volume && !mission.impliedVolume && !openEnded && kind !== "people" && kind !== "companies") missingAr.push("اذكر العدد المطلوب أو ميزانيتك بالنقاط.");
  const budget = /(?:ميزاني[ةه]|بحد\s*أقصى|حد\s*أقصى)[^\d٠-٩]{0,12}([\d٠-٩]+)\s*نقط/.exec(body.replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d))));
  return {
    input: { kind, platform: mission.platform, volume: mission.volume ?? mission.impliedVolume, byKeyword: kind === "comments" && mission.platform === "facebook" && detectSocialIntent(body).discover === "keyword", budgetPoints: budget ? Number(budget[1]) : null, openEnded, contactFields: kind === "people" ? (/إيميل|بريد|email/i.test(body) && !/هاتف|تليفون|رقم/.test(body) ? ["work_email"] : /هاتف|تليفون|رقم/.test(body) && !/إيميل|بريد|email/i.test(body) ? ["phone"] : ["work_email", "phone"]) : undefined },
    understoodAr: understoodLineAr(mission),
    missingAr,
  };
}

/** The biggest volume the public estimate accepts (the same bound the estimate route enforces). */
export const ESTIMATE_MAX_VOLUME = 1_000_000;

/**
 * What is wrong with the structured form, in plain Arabic, or null when it can be calculated. A volume the route would refuse (it used to come back as
 * «اكتب عدد السجلات» to someone who had written one) and a missing platform are said before anything is sent.
 */
export function estimateFormProblemAr(input: { kind: EstimateKind; platform?: string | null; volume: number; budget: number }): string | null {
  const social = input.kind === "comments" || input.kind === "posts" || input.kind === "videos";
  if (social && !input.platform) return "اختر المنصة لنحسب لك التكلفة.";
  if (input.volume > ESTIMATE_MAX_VOLUME) return `الحد الأقصى للحساب هنا ${countPlainAr(ESTIMATE_MAX_VOLUME, input.kind === "posts" && input.platform === "x" ? "tweets" : input.kind)}؛ اكتب عددًا أقل، أو قسّم طلبك على أكثر من طلب.`;
  if (!input.volume && !input.budget) return "اكتب العدد المطلوب أو ميزانيتك بالنقاط لنحسب السعر.";
  return null;
}

/** The detailed calculator's service for a kind and platform chosen in the estimate form, or null when that pair has no service. */
export function calculatorSlugForEstimate(kind: EstimateKind, platform?: SocialPlatformId | null): string | null {
  return estimateSlug(kind, platform ?? null);
}

import { deliveryCompletenessLineAr } from "../../src/lib/agentMission/foundation/discovery/plan";
import { EXCLUSION_POSSIBLE_MARK, exclusionMethodologyAr, exclusionPossibleLineAr } from "../../src/lib/agentMission/customerExclusion";
import type { PricedPlan, PricedStage } from "../../src/lib/agentMission/plan";
import type { ItemSnapshot, StageCounts, StopReason } from "./items/itemStore";
import { RELEVANCE_REASON_LIST } from "../../src/lib/agentMission/relevance";
import { cairoText, dateOnlyText, isDateValues, parseDateOnly, parseMoment } from "../../src/lib/agentMission/dateCells";
import { arabicDateLabel } from "../../src/lib/agentMission/fileNames";
import { mediaScopeLineAr } from "../../src/lib/agentMission/foundation/discovery/media";
import { countAr, itemNounOf, itemNounOfPlan, knownItemNoun } from "../../src/lib/agentMission/itemNoun";
import { filterLineAr, isEnabled, type StageFilter } from "../../src/lib/agentMission/filters";
import { COPY } from "../../src/lib/agentMission/gapLines";
import { APPROX_DATES_NOTE_AR, DATE_PRECISION_TITLE_AR, approxColumnsOf, dateUnreadColumnsOf } from "../../src/lib/agentMission/relativeDates";
import { unresolvedSourcesLineAr } from "../../src/lib/agentMission/namedSources";
import { formatAr, toArabicDigits } from "../../src/lib/arabicDigits";
import { plainSearchAr } from "../../src/lib/agentMission/plainSearchAr";
import { reasonTextAr, shortfallClauseAr, stageTruthBodyAr } from "./finalize";
import { isPeopleStage } from "../../src/lib/agentMission/people";
import { decisionMakersLeftOutAr } from "../../src/lib/agentMission/roles";
import { NORMAL_PARENT_STOPS, perParentShortfallAr } from "./perParentLimits";
import { contactColumnsOf } from "../../src/lib/agentMission/contactFinders";
import { B2B_NOT_SEARCHED_AR, NOT_AVAILABLE_AR } from "../../src/lib/agentMission/taskContracts";
import { threadCounterLinesOfPlan } from "./threadCounters";
import { TOPIC_RELATION_KEY, topicRelationAr } from "../../src/lib/agentMission/foundation/topicChoice";
import { PLATFORM_AR, sourceDisplay } from "../../src/lib/agentMission/platformLabels";
import { operationOfCapability, type Operation } from "../../src/lib/agentMission/capabilities/registry";
import { loadTregCatalog, type TregCatalog } from "../../src/lib/treg/catalog";
import rawWebSources from "../../data/capabilities/web-sources.json";

/**
 * THE «المنهجية» SECTION OF THE FIRST SHEET, built by CODE from what the mission RECORDED (the approved plan, the item store's counts, the request's own words, the delivered rows): the model never writes it, and a fact that was not
 * recorded says «غير مسجّل» (never a guess, never an estimate). It sits BELOW the existing summary in the first sheet, never in a sheet of its own: the settlement reads the delivered file back by sheet position (finalize.ts counts the
 * items of every sheet after the first), so a new sheet would be counted as delivered items.
 * Arabic only, Arabic-Indic digits; never a provider's name, an endpoint id, an internal id, a price or a model's vendor; never «صف» or «سجل».
 */
export const METHODOLOGY_TITLE_AR = "المنهجية";
export const NOT_RECORDED_AR = "غير مسجّل";

type Row = Record<string, unknown>;

/** What the item store recorded about one stage (a copy of its counts: read, duplicates, accepted by whom, left out per reason, how the stage stopped). */
export interface StageRecord {
  found: number;
  duplicates: number;
  accepted: number;
  excluded: number;
  pending: number;
  unchecked: number;
  acceptedByRule: number;
  acceptedByModel: number;
  excludedByReason: Record<string, number>;
  stop: StopReason | null;
  /** ROUND 16: for a comments stage, how many ALTERNATIVE routes answered for each parent (parent id -> number), read from the item store's own log of streams (`p:<parent>:alt<i>` with a page recorded). Absent when no alternative was ever read. */
  routes?: Record<string, number>;
  /** D-0485 item 5 (amendment 1): what the stage really did, from the item store's own log. `pages` = source pages (reads) recorded for it; `relevanceChecked` = items a relevance check judged (accepted by a rule with its basis, accepted by the model, or left out by a judged reason: never «not reviewed» or «review failed»). Absent in older records. */
  pages?: number;
  relevanceChecked?: number;
}

/** The mission's recorded facts that the plan does not hold. Every field is optional: a missing one is written «غير مسجّل». */
export interface MissionFacts {
  /** The customer's request, in their own words. */
  requestText?: string | null;
  /** P0 (15 Nov 2026): the customer's own messages (the research spec's), when stored: the item «طلبك (بكلماتك)» shows THEM, and the system's one-line summary is shown as the summary it is. */
  customerWords?: ReadonlyArray<string> | null;
  /** The moment the file is built (the delivery). */
  deliveredAt?: Date;
  stages?: Record<string, StageRecord>;
  /** How the automatic review ended (it ran out of its budget, or the source of the review failed). */
  reviewStop?: "budget" | "failed" | null;
  incompleteCells?: ReadonlyArray<{ stage: string; rowId: string; column: string }>;
  filterNotesAr?: ReadonlyArray<string>;
}

/** The alternative routes that ANSWERED for each parent, from the streams the item store persisted (the engine's keys: `p:<parent>` the main route, `p:<parent>:alt<i>` the i-th alternative). A route that never answered left no stream, so it is not counted: the number is a floor, never an overstatement. */
/** The routes of every stage that has any (stage key -> parent id -> alternatives answered), for the limits lines and the delivery contract. */
export const routesOfFacts = (facts: MissionFacts | undefined): Record<string, Record<string, number>> => Object.fromEntries(Object.entries(facts?.stages ?? {}).filter(([, v]) => v.routes !== undefined).map(([k, v]) => [k, v.routes!] as const));

export function alternativeRoutesOf(streams: ReadonlyMap<string, { pages: number }>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [key, state] of streams) {
    const m = /^p:(.+):alt\d+$/.exec(key);
    if (m && state.pages > 0) out[m[1]] = (out[m[1]] ?? 0) + 1;
  }
  return out;
}

/** The items a relevance check judged in a stage, from its counts (D-0485 item 5, amendment 1): accepted by a rule WITH its basis, accepted by the model, or left out by a judged reason. «Not reviewed» and «review failed» mean no check was done. */
const NOT_JUDGED_REASONS: ReadonlyArray<string> = ["not_reviewed", "review_failed"];
export function relevanceCheckedOf(c: Pick<StageCounts, "acceptedByModel" | "acceptedByRuleBasis" | "excludedByReason">): number {
  const byRule = Object.values(c.acceptedByRuleBasis).reduce<number>((n, v) => n + (v ?? 0), 0);
  const left = Object.entries(c.excludedByReason).reduce<number>((n, [reason, v]) => n + ((RELEVANCE_REASON_LIST as ReadonlyArray<string>).includes(reason) && !NOT_JUDGED_REASONS.includes(reason) ? (v ?? 0) : 0), 0);
  return c.acceptedByModel + byRule + left;
}

export function missionFactsOf(input: { requestText: string | null | undefined; customerWords?: ReadonlyArray<string> | null; plan: PricedPlan; snap: ItemSnapshot; reviewStop: "budget" | "failed" | null; deliveredAt?: Date; filterNotesAr?: ReadonlyArray<string> }): MissionFacts {
  const stages: Record<string, StageRecord> = {};
  for (const s of input.plan.stages) {
    const c = input.snap.counts(s.key);
    const routes = alternativeRoutesOf(input.snap.stage(s.key).streams);
    stages[s.key] = { found: c.found, duplicates: c.duplicates, accepted: c.accepted, excluded: c.excluded, pending: c.pending, unchecked: c.unchecked, acceptedByRule: c.acceptedByRule, acceptedByModel: c.acceptedByModel, excludedByReason: { ...c.excludedByReason } as Record<string, number>, stop: input.snap.stage(s.key).stop, ...(Object.keys(routes).length > 0 ? { routes } : {}), pages: c.pages, relevanceChecked: relevanceCheckedOf(c) };
  }
  return { requestText: input.requestText ?? null, ...(input.customerWords && input.customerWords.length > 0 ? { customerWords: [...input.customerWords] } : {}), deliveredAt: input.deliveredAt ?? new Date(), stages, reviewStop: input.reviewStop, ...(input.filterNotesAr && input.filterNotesAr.length > 0 ? { filterNotesAr: [...input.filterNotesAr] } : {}) };
}

/** The sheets of the file as the workbook lays them out (only what the dates need). */
export interface MethodologyLayout { stage: PricedStage; rows: Row[]; columns: Array<{ title: string; key?: string; kind?: "context" | "own"; get: (row: Row, parent: Row | null) => unknown }> }

export interface MethodologyModel {
  title: string;
  /** One line of the section: its label and what it says (several lines are written one under the other). */
  items: Array<{ label: string; values: string[] }>;
  /** The counts of every stage. */
  table: { head: string[]; rows: string[][] };
  /** Why items were left out, one line per stage that left some out (shown under the table). */
  reasons: string[];
  /** The label of the line after which the counts table is written. */
  tableAfterLabel: string;
}

let cachedCatalog: TregCatalog | null = null;
function getCatalog(): TregCatalog {
  if (!cachedCatalog) cachedCatalog = loadTregCatalog();
  return cachedCatalog;
}

const WEB_SOURCE_META: ReadonlyMap<string, { platform: string; capability: string | null }> = (() => {
  const map = new Map<string, { platform: string; capability: string | null }>();
  const parsers = (rawWebSources as { parsers?: Array<{ id?: string; platform?: string; capability?: string | null }> })?.parsers ?? [];
  for (const p of parsers) {
    if (p.id && p.platform) map.set(p.id, { platform: p.platform.toLowerCase(), capability: p.capability ? p.capability.toLowerCase() : null });
  }
  const sources = (rawWebSources as { webSources?: Array<{ id?: string; platform?: string; capability?: string | null }> })?.webSources ?? [];
  for (const s of sources) {
    if (s.id && s.platform) map.set(s.id, { platform: s.platform.toLowerCase(), capability: s.capability ? s.capability.toLowerCase() : null });
  }
  return map;
})();

/**
 * Resolves the platform Arabic label for an endpoint using catalog metadata (`endpoint.platform`, `endpoint.capability`),
 * falling back to stage metadata.
 */
export function platformOfEndpoint(endpointId: string | null | undefined, catalog?: TregCatalog | null): string | null {
  if (!endpointId) return null;
  const cat = catalog ?? getCatalog();
  const exact = cat.byId.get(endpointId);
  let platform = exact?.platform?.toLowerCase();
  let capability: string | null = exact?.capability ?? null;
  if (!platform) {
    const webMeta = WEB_SOURCE_META.get(endpointId);
    if (webMeta) {
      platform = webMeta.platform;
      capability = webMeta.capability;
    }
  }
  if (!platform) {
    for (const [key, val] of cat.byId.entries()) {
      if (key.startsWith(endpointId + ".") && val.platform) {
        platform = val.platform.toLowerCase();
        capability = val.capability ?? null;
        break;
      }
    }
  }
  if (!platform) return null;
  const display = sourceDisplay(platform, capability, endpointId);
  if (platform === "web") {
    return display && display.label_ar !== PLATFORM_AR["web"] ? display.label_ar : null;
  }
  if (display) return display.label_ar;
  if (platform === "twitter") return PLATFORM_AR["x"] ?? null;
  return null;
}

/**
 * WHAT KIND OF SOURCE A STAGE READ, in customer-safe Arabic: the platform when the source's name says one («إكس», «يوتيوب»); otherwise the KIND of data the source gives (live: A1 and A2 said «غير مسجّل» in «المنصات والمصادر المستخدمة» because their
 * sources are company, people and e-mail databases whose names say no platform). Read from the words of the source's name only (never from a table of providers) and never the name itself: a customer sees what was read, not who sold it.
 */
export function sourceLabelAr(endpointId: string | null | undefined, catalog?: TregCatalog | null): string | null {
  if (!endpointId) return null;
  const platform = platformOfEndpoint(endpointId, catalog);
  if (platform) return platform;
  const tokens = String(endpointId).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).slice(1);
  // a name that says nothing (no provider prefix, no capability) is not guessed at: the row says «غير مسجّل»
  if (tokens.length === 0) return null;
  const has = (...words: string[]): boolean => words.some((w) => tokens.includes(w));
  if (has("phone", "phones", "mobile", "tel", "telephone")) return "مصدر أرقام الهواتف";
  if (has("email", "emails", "mail")) return "مصدر عناوين البريد الإلكتروني للعمل";
  if (has("employees", "employee", "people", "person", "colleagues", "founders", "decision", "makers", "contacts", "profile", "profiles")) return "مصدر بيانات الموظفين والمسؤولين";
  if (has("companies", "company", "businesses", "business", "organizations", "organization", "accounts", "firms")) return "قاعدة بيانات الشركات";
  if (has("web", "search", "scrape", "crawl", "page", "pages", "site", "sites", "serp")) return "البحث في صفحات الويب";
  return "مصدر بيانات متخصص";
}

const reasonText = reasonTextAr;

const quoted = (names: ReadonlyArray<string>): string => names.map((n) => `«${n}»`).join("، ");
const fmt = (n: number): string => formatAr(Math.max(0, Math.floor(Number(n) || 0)));
const uniq = <T,>(xs: T[]): T[] => [...new Set(xs)];
const oneLine = (t: string): string => t.replace(/\s+/g, " ").trim();

/** «٣٠ أكتوبر ٢٠٢٦» of the moment, by the Cairo calendar. */
function cairoDateLabel(d: Date): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(cairoText(d));
  return m ? arabicDateLabel(new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])))) : NOT_RECORDED_AR;
}

const QUERY_KEY = /^(query|q|keyword|keywords|search|search_query|searchquery|text|topic|term|hashtag|phrase)$/i;
const ACCOUNT_KEY = /^(user|username|user_name|handle|channel|channel_name|page|page_name|account|profile|author)$/i;
const LINK_KEY = /^(url|link|post_url|profile_url|channel_url|page_url)$/i;

/** The keywords, queries, accounts and links the stage was recorded to read, in the customer's words as recorded. Empty when the plan holds none (a stage the model carried out has no recorded first-page inputs). */
function searchedOf(stage: PricedStage, planStages: ReadonlyArray<PricedStage>): string[] {
  const out: string[] = [];
  const params = stage.engine?.params ?? {};
  const texts: string[] = [];
  const accounts: string[] = [];
  const links: string[] = [];
  const take = (p: Record<string, unknown>) => {
    for (const [k, v] of Object.entries(p)) {
      if (k.startsWith("_")) continue;
      const list = Array.isArray(v) ? v : [v];
      for (const item of list) {
        if (typeof item !== "string") continue;
        const t = oneLine(item);
        if (t.length < 2 || t.length > 200) continue;
        if (QUERY_KEY.test(k)) texts.push(t);
        else if (ACCOUNT_KEY.test(k) && !/^https?:\/\//i.test(t)) accounts.push(t);
        else if (LINK_KEY.test(k) || (/^https?:\/\//i.test(t) && !QUERY_KEY.test(k))) links.push(t);
      }
    }
  };
  take(params);
  for (const src of stage.engine?.sources ?? []) { take(src.params); accounts.push(...src.names.map(oneLine)); }
  for (const f of (stage.filters ?? []) as StageFilter[]) if (isEnabled(f) && f.kind === "account") accounts.push(...(f.values ?? []).map(oneLine));
  // the search string as the source reads it («"محمد صلاح" lang:ar since:…») is told in plain Arabic; an operator we do not know is left out
  const plain = uniq(texts.map(plainSearchAr).filter((p) => p.text !== ""));
  if (plain.length) out.push(`كلمات أو عبارات البحث: ${plain.map((p) => p.text).join(plain.some((p) => p.operators) ? "؛ " : "، ")}`);
  if (uniq(accounts).length) out.push(`حسابات أو قنوات أو صفحات: ${quoted(uniq(accounts).filter(Boolean))}`);
  if (uniq(links).length) out.push(`روابط: ${uniq(links).join("، ")}`);
  const parent = stage.parent_key !== null ? planStages.find((p) => p.key === stage.parent_key) : undefined;
  if (parent) out.push(`تُقرأ لكل عنصر من مرحلة «${parent.title_ar}»`);
  return out;
}

/** The earliest and the latest date of the delivered items of a stage, from its first date column. Null when the sheet has no date column. */
interface Covered { from: string; to: string; approx: boolean; fromMs: number; toMs: number; /** every date of the column is a day with no time (so the span is counted in whole days) */ dayOnly: boolean }
function coveredOf(layout: MethodologyLayout): Covered | null {
  for (const c of layout.columns) {
    if (c.kind === "context") continue;
    const values = layout.rows.map((r) => c.get(r, null));
    if (!isDateValues(c.title, c.key, values)) continue;
    const points: Array<{ t: number; text: string; day: boolean }> = [];
    for (const v of values) {
      const day = parseDateOnly(v);
      if (day) { points.push({ t: Date.UTC(day.y, day.mo - 1, day.da), text: dateOnlyText(day), day: true }); continue; }
      const moment = parseMoment(v);
      if (moment) points.push({ t: moment.getTime(), text: cairoText(moment), day: false });
    }
    if (points.length === 0) continue;
    points.sort((a, b) => a.t - b.t);
    const approx = c.key !== undefined && layout.rows.some((r) => approxColumnsOf(r).includes(c.key as string));
    return { from: toArabicDigits(points[0].text), to: toArabicDigits(points[points.length - 1].text), approx, fromMs: points[0].t, toMs: points[points.length - 1].t, dayOnly: points.some((p) => p.day) };
  }
  return null;
}

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
/** A whole number of days / hours as the object of «غطّت»: «يومًا واحدًا», «يومين», «٥ أيام», «١٢ يومًا». */
const daysObjectAr = (n: number): string => (n === 1 ? "يومًا واحدًا" : n === 2 ? "يومين" : n <= 10 ? `${toArabicDigits(n)} أيام` : `${toArabicDigits(n)} يومًا`);
const hoursObjectAr = (n: number): string => (n === 1 ? "ساعة واحدة" : n === 2 ? "ساعتين" : n <= 10 ? `${toArabicDigits(n)} ساعات` : `${toArabicDigits(n)} ساعة`);

/** The length of the period the plan's enabled period filter asked for, in milliseconds, and how the customer worded it. Null when it has no length that can be told (a range with no start). */
function requestedSpanOf(f: StageFilter, deliveredAt: Date): { ms: number; wording: string } | null {
  const wording = filterLineAr(f).replace(/\.$/, "");
  if (f.days !== undefined) return f.days >= 1 ? { ms: f.days * DAY_MS, wording } : null;
  const day = (s: string | undefined): number | null => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(s ?? "")); return m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null; };
  const from = day(f.from);
  if (from === null) return null;
  const toDay = day(f.to);
  const end = toDay !== null ? toDay + DAY_MS : deliveredAt.getTime();
  return end > from ? { ms: end - from, wording: wording.startsWith("من") ? `الفترة ${wording}` : wording } : null;
}

/**
 * INFORMATION ONLY: when the dates of the delivered items cover less than HALF of the period the customer asked for, say so plainly and, when the stage's recorded stop is «target_reached», why
 * («طلبت آخر ٧ أيام، وغطّت النتائج نحو ١٦ ساعة فقط لأن العدد المطلوب اكتمل من أحدث النتائج.»). It never changes, blocks or refuses a delivery. Null when the coverage is not that short, when the dates are
 * only approximate (a relative time such as «قبل ٤ أيام» has no exact span), or when the period or the dates are not recorded.
 */
export function periodLimitLineAr(input: { filter: StageFilter | undefined; covered: Covered | null; deliveredAt: Date; targetReached: boolean; /** P0: how many items were delivered (one item covers no span). */ delivered?: number; planned?: number }): string | null {
  const { filter, covered } = input;
  if (!filter || !isEnabled(filter) || filter.kind !== "period" || !covered || covered.approx) return null;
  const asked = requestedSpanOf(filter, input.deliveredAt);
  if (!asked) return null;
  const got = covered.dayOnly ? (covered.toMs - covered.fromMs) + DAY_MS : covered.toMs - covered.fromMs;
  if (!(got * 2 < asked.ms)) return null;
  // P0 (15 Nov 2026, msn_6d86fb6f698bb8ca7320): ONE delivered tweet of a five-year request was told «وغطّت النتائج أقل من ساعة فقط», as if the period had been cut short. A single item, or items of one moment, cover no span: the line says
  // so plainly (why fewer were delivered is the shortfall line's, beside it)
  if (input.delivered === 1 || got <= 0) return `طلبت ${asked.wording}، و${input.delivered === 1 ? "سُلّمت نتيجة واحدة فقط" : "وقعت النتائج المسلّمة كلها في وقت واحد"}.`;
  let said: string;
  if (covered.dayOnly) said = daysObjectAr(Math.max(1, Math.round(got / DAY_MS)));
  else if (got < HOUR_MS) said = "أقل من ساعة";
  else if (got < 48 * HOUR_MS) said = `نحو ${hoursObjectAr(Math.round(got / HOUR_MS))}`;
  else said = `نحو ${daysObjectAr(Math.round(got / DAY_MS))}`;
  return `طلبت ${asked.wording}، وغطّت النتائج ${said} فقط${input.targetReached ? " لأن العدد المطلوب اكتمل من أحدث النتائج" : ""}.`;
}

const periodLineOf = (filters: ReadonlyArray<StageFilter> | undefined): string | null => {
  const f = (filters ?? []).find((x) => isEnabled(x) && x.kind === "period");
  return f ? filterLineAr(f).replace(/\.$/, "") : null;
};

/**
 * THE RELATION OF THE DELIVERED ITEMS TO THE TOPIC (round 28). A stage whose sheet carries the mark column «علاقة النص بالموضوع» says in the methodology how many delivered rows carry each value, counted from the delivered rows themselves and only from the three exact values the compiled plan writes
 * (topicRelationAr). A row with no value, or any other text, is counted as «unavailable»: nothing is inferred from the account name, the description or the provider's fields. Information only: the marks never removed a row, and this line never says they did. A stage with no such column
 * (every non-social stage, and a request with no topic) gets no line; a stage with no delivered rows gets none.
 */
export function topicRelationLinesOf(stages: ReadonlyArray<PricedStage>, rowsByStage: Record<string, Row[]>): string[] {
  const withMark = stages.filter((s) => s.deliver && (s.columns ?? []).some((c) => c.key === TOPIC_RELATION_KEY) && (rowsByStage[s.key] ?? []).length > 0);
  if (withMark.length === 0) return [];
  const ABOUT = topicRelationAr(2), TAGS = topicRelationAr(1), NONE = topicRelationAr(0);
  const many = withMark.length > 1;
  const out: string[] = [];
  for (const s of withMark) {
    const rows = rowsByStage[s.key] ?? [];
    const noun = itemNounOf(s.title_ar);
    const n = (v: string) => rows.filter((r) => r[TOPIC_RELATION_KEY] === v).length;
    const about = n(ABOUT), tags = n(TAGS), none = n(NONE);
    const unknown = rows.length - about - tags - none;
    const head = many ? `«${s.title_ar}»: ` : "";
    if (about + tags + none === 0) { out.push(`${head}لم يُسجَّل تصنيف لعلاقة النص بالموضوع لـ${countAr(rows.length, noun)} سُلّمت، فلا نذكر توزيعًا لها.`); continue; }
    out.push(`${head}النص يتحدث عن الموضوع: ${countAr(about, noun)}`);
    out.push(`${head}الموضوع مذكور في الوسوم فقط: ${countAr(tags, noun)}`);
    if (none > 0) out.push(`${head}لا يذكر الموضوع: ${countAr(none, noun)}`);
    if (unknown > 0) out.push(`${head}تصنيف غير متاح: ${countAr(unknown, noun)}`);
    // P0 (15 Nov 2026, msn_6d86fb6f698bb8ca7320): on a stage whose items were JUDGED against the request, «لم يُحذف بها شيء … وسُلّمت كلها» contradicted the counts table, which lists the items left out as not about the request. The marks
    // describe the delivered items; the exclusions are the judgment's, and are counted where the counts are
    out.push(s.relevance ? `${head}هذه العلامات تصف النتائج المسلّمة فقط؛ أما ما استُبعد لأنه لا يتناول طلبك فعدده في جدول الأعداد.` : `${head}هذه علامات في عمود «علاقة النص بالموضوع» فقط؛ لم يُحذف بها شيء من النتائج، وسُلّمت كلها.`);
  }
  return out;
}

/** THE LABEL OF THE METHODS ITEM (D-0485 item 5): the methodology PDF's one page is built from it (src/lib/agentMission/methodology/document.ts). */
export const METHODS_LABEL = "الطرق المستخدمة";
/** What each kind of step DID, in plain words (no tool, no provider, no code language is named). Keyed by the stage's typed operation, never by a word of the customer's text. */
const METHOD_OF_OPERATION: Partial<Record<Operation, string>> = {
  "social.parents": "بحثنا في المصادر العامة عن المنشورات والفيديوهات المطلوبة وقرأنا ما نُشر فيها علنًا",
  "social.comments": "قرأنا التعليقات المنشورة علنًا على العناصر التي وجدناها",
  "social.replies": "قرأنا الردود المنشورة علنًا على التعليقات",
  "social.profile": "قرأنا بيانات الحسابات العامة المنشورة علنًا",
  "companies.discover": "بحثنا في المصادر العامة للشركات وجمعنا ما نُشر عنها",
  "company.contacts": "قرأنا صفحات الشركات العامة لاستخراج وسائل التواصل الرسمية المنشورة",
  "company.enrich": "اطّلعنا على المواقع الرسمية للشركات لاستكمال بياناتها",
  "people.discover": "بحثنا في الملفات المهنية العامة عن الأشخاص وأدوارهم",
  "places.discover": "بحثنا في الخرائط العامة عن الأماكن المطلوبة",
  "places.reviews": "قرأنا التقييمات المنشورة علنًا للأماكن",
  "apps.discover": "بحثنا في المتاجر العامة عن التطبيقات المطلوبة",
  "apps.reviews": "قرأنا التقييمات المنشورة علنًا للتطبيقات",
  "web.search": "بحثنا في المصادر العامة على الويب بكلمات طلبك",
  "web.read": "قرأنا نصوص الصفحات العامة التي ظهرت في البحث",
  "catalog.data": "جمعنا البيانات المطلوبة من مصادر عامة متاحة",
};
const GENERIC_METHOD_AR = "جمعنا البيانات المطلوبة من مصادر عامة متاحة";

/** A stage the mission really ran: the item store recorded reads (pages) or items for it. A stage that was only planned (a helper that never started) has neither. */
const ranRecord = (r: StageRecord | undefined): r is StageRecord => r !== undefined && ((r.pages ?? 0) > 0 || r.found > 0 || r.accepted + r.excluded + r.pending + r.unchecked > 0);
/** A stage whose results the checks really met: it recorded at least one item (new or repeated). */
const sawResults = (r: StageRecord | undefined): r is StageRecord => r !== undefined && (r.found > 0 || r.accepted + r.excluded + r.pending + r.unchecked > 0);

/**
 * THE METHODS REALLY USED IN THIS MISSION, in words (D-0485 item 5). EVERY LINE COMES FROM EXECUTION EVIDENCE the item store recorded (amendment 1, HoCR Gate 1 P0 B): a step line only for a stage that recorded reads or items; the conditions, the de-duplication and
 * the exclusion file only when some stage recorded items they were applied to; the relevance check only when the store recorded items it judged. A plan, a stage's configuration or an empty record is no evidence: a step that never ran is never listed, and a mission that
 * recorded nothing lists nothing. Nothing is a fixed list. Pure: no I/O.
 */
export function methodsUsedAr(plan: PricedPlan, facts: MissionFacts | undefined): string[] {
  const out: string[] = [];
  const add = (line: string): void => { if (!out.includes(line)) out.push(line); };
  const record = (s: PricedStage): StageRecord | undefined => facts?.stages?.[s.key];
  const ran = plan.stages.filter((s) => ranRecord(record(s)));
  for (const s of ran) {
    const op = plan.capability_selection?.stages.find((x) => x.stage_key === s.key)?.operation ?? operationOfCapability(s.capability);
    // HoCR G1 r2 P0 3: a page-reading stage that returned an empty response (pages > 0, 0 extracted items) never claims completed text reading
    if (op === "web.read" && !sawResults(record(s))) continue;
    add((op && METHOD_OF_OPERATION[op]) || GENERIC_METHOD_AR);
  }
  const seen = ran.filter((s) => sawResults(record(s)));
  const conditions = seen.flatMap((s) => (s.filters ?? []).filter(isEnabled).map((f) => filterLineAr(f).replace(/\.$/, "")));
  if (conditions.length > 0) add(`طبّقنا شروطك على كل نتيجة قبل تسليمها: ${[...new Set(conditions)].slice(0, 4).join("؛ ")}`);
  if (ran.some((s) => (record(s)?.relevanceChecked ?? 0) > 0)) add("فحصنا صلة كل نتيجة بطلبك قبل تسليمها");
  if (seen.length > 0) add(seen.some((s) => (record(s)?.duplicates ?? 0) > 0) ? "أزلنا النتائج المكررة" : "فحصنا النتائج بحثًا عن التكرار");
  if (seen.length > 0 && plan.customer_exclusion?.applies) add("استبعدنا ما ورد في ملف الاستبعاد الذي أرفقته");
  return out;
}

export function buildMethodology(input: { plan: PricedPlan; layouts: ReadonlyArray<MethodologyLayout>; rowsByStage: Record<string, Row[]>; facts?: MissionFacts }): MethodologyModel {
  const { plan, layouts, rowsByStage } = input;
  const facts = input.facts ?? {};
  const stages = plan.stages;
  const many = stages.length > 1;
  /** One line per stage, each led by the stage's title when the mission has several. */
  const perStage = (each: (s: PricedStage) => string | null, only: (s: PricedStage) => boolean = () => true): string[] => {
    const out: string[] = [];
    for (const s of stages) { if (!only(s)) continue; const line = each(s); if (line) out.push(many ? `«${s.title_ar}»: ${line}` : line); }
    return out;
  };
  const orNotRecorded = (xs: string[]): string[] => (xs.length ? xs : [NOT_RECORDED_AR]);
  const delivering = stages.filter((s) => s.deliver);
  const noun = itemNounOfPlan(plan);
  /** The stage title's own noun when the table knows it (فيديو, تعليق, شركة), else undefined (the callers' defaults). */
  const knownNounOf = (title: string | undefined): string | undefined => { const n = itemNounOf(title); return knownItemNoun(n.singular) ? n.singular : undefined; };
  const items: MethodologyModel["items"] = [];

  // 1. the request, in the customer's own words
  const request = oneLine(String(facts.requestText ?? "")).slice(0, 1500);
  const own = (facts.customerWords ?? []).map((w) => oneLine(w)).filter((w) => w !== "");
  if (own.length > 0) {
    // the customer's own messages, as typed; the one-line summary the plan was built from is labeled as a summary (it is not the customer's words)
    items.push({ label: "طلبك (بكلماتك)", values: own.map((w) => w.slice(0, 900)) });
    if (request) items.push({ label: "ملخص الطلب الذي نُفّذ", values: [request] });
  } else items.push({ label: "طلبك (بكلماتك)", values: [request || NOT_RECORDED_AR] });

  // 2. the platforms (or kinds of source) the stages read
  items.push({ label: "المنصات والمصادر المستخدمة", values: orNotRecorded(perStage((s) => sourceLabelAr(s.engine?.endpoint_id ?? s.endpoint_id))) });

  // 2b. THE METHODS REALLY USED (D-0485 item 5): the one-page methodology document is built from this item
  items.push({ label: METHODS_LABEL, values: methodsUsedAr(plan, facts) });

  // 3. what was searched for
  const searched = perStage((s) => { const l = searchedOf(s, stages); return l.length ? l.join("؛ ") : null; });
  items.push({ label: "ما بُحث عنه", values: orNotRecorded(searched) });

  // 4. the period asked for, and the period the delivered items really cover
  const requestedPeriod = perStage((s) => { const p = periodLineOf(s.filters); return p; });
  items.push({ label: "الفترة المطلوبة", values: requestedPeriod.length ? requestedPeriod : ["لا فترة محددة في خطتك المعتمدة"] });
  const coveredLines: string[] = [];
  for (const lay of layouts) {
    const c = coveredOf(lay);
    if (!c) continue;
    const span = c.from === c.to ? `في ${c.from}` : `من ${c.from} إلى ${c.to}`;
    const text = `${span} (بتوقيت القاهرة)${c.approx ? ` — ${APPROX_DATES_NOTE_AR}` : ""}`;
    coveredLines.push(delivering.length > 1 ? `«${lay.stage.title_ar}»: ${text}` : text);
  }
  items.push({ label: "الفترة التي غطّتها النتائج", values: orNotRecorded(coveredLines) });

  // 5. the filters, as the plan stated them, and the removal of repeats
  const filterLines = perStage((s) => { const on = (s.filters ?? []).filter(isEnabled).map((f) => filterLineAr(f).replace(/\.$/, "") + (f.level === "partial" ? COPY.METHOD_PARTIAL_SUFFIX : "")); return on.length ? on.join("؛ ") : null; });
  const dedupe = perStage((s) => { const r = facts.stages?.[s.key]; return r ? (r.duplicates > 0 ? `أُزيل ${fmt(r.duplicates)} من النتائج المكررة` : "لم يظهر تكرار") : null; });
  items.push({ label: "المرشّحات المطبّقة", values: filterLines.length ? filterLines : ["لا مرشّحات في خطتك المعتمدة"] });
  items.push({ label: "إزالة المكرر", values: orNotRecorded(dedupe) });
  // PHASE 5.3: the customer's exclusion list the plan was approved with (only when it applied to a stage of the plan: a mark that did not apply says nothing here, the card already said so)
  if (plan.customer_exclusion?.applies) items.push({ label: "ملف الاستبعاد", values: [exclusionMethodologyAr(plan.customer_exclusion.entities)] });

  // 6. how relevance was checked
  const relevance = perStage((s) => {
    const r = facts.stages?.[s.key];
    const counts = r ? ` قُبل ${fmt(r.acceptedByRule)} بقاعدة البرنامج و${fmt(r.acceptedByModel)} بالمراجعة الآلية.` : ` تفاصيل القبول: ${NOT_RECORDED_AR}.`;
    if (s.relevance) {
      const spec = s.relevance;
      const terms = (spec.terms ?? []).filter(Boolean);
      const about = spec.subject_ar ? ` (المقصود: ${oneLine(spec.subject_ar)})` : "";
      // P0 (15 Nov 2026, msn_6d86fb6f698bb8ca7320): a research topic is judged by MEANING (`judge: "model"`): every item is reviewed against the request, and an item that only repeats a word is not accepted. The word-rule sentence («تُقبل إذا
      // ذكر نصها …») described a check that did not run
      if (spec.judge === "model") return `فُحصت كل نتيجة مقروءة قبل تسليمها بمراجعة آلية لمعناها مقابل طلبك بكلماتك${about}: تُقبل إذا تناولت ما طلبته فعلًا، ولا يكفي أن تذكر كلمة منه؛ وما لم يُراجَع أو لم تُحسم صلته لم يُسلَّم.${counts}`;
      const review = spec.review === false ? " وما لم تحسمه القاعدة لم يُسلَّم." : " وما لم تحسمه القاعدة عُرض على مراجعة آلية، ولم يُسلَّم ما لم يُراجَع.";
      const base = spec.entity
        ? `فُحصت كل جهة مقروءة قبل تسليمها: تُقبل إذا دلّ نصها على القطاع المطلوب${about}.`
        : `فُحصت كل نتيجة مقروءة قبل تسليمها: تُقبل إذا ذكر نصها ${terms.length ? quoted(terms) : "الموضوع المطلوب"}${about}.`;
      return `${base}${review}${counts}`;
    }
    // ROUND 37: a stage that carries the mark column «علاقة النص بالموضوع» DID record the relation of every row to the topic (it is the item «صلة النتائج بالموضوع», right below). Saying here that no relevance check was applied contradicted that item (live: «لم يُطبَّق فحص صلة» above «النص يتحدث عن الموضوع: ٥»).
    // The honest statement is that nothing was removed for relevance and that each row is marked.
    const marked = !s.parent_key && s.deliver && (s.columns ?? []).some((c) => c.key === TOPIC_RELATION_KEY) && (rowsByStage[s.key] ?? []).length > 0;
    if (marked) return "لم يُحذف أي نتيجة بسبب صلتها بالنص؛ وُسمت كل نتيجة في عمود «علاقة النص بالموضوع»، وتوزيع العلامات في بند «صلة النتائج بالموضوع» أدناه. تُسلَّم النتائج كما أعطاها المصدر بعد المرشّحات إن وُجدت.";
    return s.parent_key !== null ? "عناصر تابعة تُسلَّم كما أعطاها المصدر، بعد المرشّحات إن وُجدت." : "لم يُطبَّق فحص صلة بالنص على هذه المرحلة؛ تُسلَّم النتائج كما أعطاها المصدر بعد المرشّحات إن وُجدت.";
  });
  const RELEVANCE_LABEL = "كيف فُحصت الصلة بطلبك";
  items.push({ label: RELEVANCE_LABEL, values: orNotRecorded(relevance) });

  // 7. the counts, per stage
  const table = { head: ["المرحلة", "قُرئ", "استُبعد", "سُلّم", "ملاحظة"], rows: [] as string[][] };
  const reasons: string[] = [];
  for (const s of stages) {
    const r = facts.stages?.[s.key];
    const delivered = s.deliver ? fmt((rowsByStage[s.key] ?? []).length) : "مرحلة وسيطة";
    const notes: string[] = [];
    if (r && r.duplicates > 0) notes.push(`أُزيل ${fmt(r.duplicates)} مكررًا`);
    // items nobody reviewed because the approved count was already reached are surplus, not a review that ran out
    if (r && r.pending + r.unchecked > 0) notes.push(r.accepted >= s.planned_rows ? `بقي ${fmt(r.pending + r.unchecked)} دون مراجعة لأن العدد المطلوب اكتمل` : `بقي ${fmt(r.pending + r.unchecked)} دون مراجعة فلم يُسلَّم`);
    table.rows.push([s.title_ar, r ? fmt(r.found) : NOT_RECORDED_AR, r ? fmt(r.excluded) : NOT_RECORDED_AR, delivered, notes.length ? notes.join("؛ ") : r ? "" : NOT_RECORDED_AR]);
    const why = r ? Object.entries(r.excludedByReason).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${fmt(n)} ${reasonText(k)}`) : [];
    if (why.length) reasons.push(`${many ? `«${s.title_ar}»: ` : ""}استُبعد ${why.join("؛ ")}`);
  }

  // 8. the limits of this delivery, in the card's own honest words
  const limits: string[] = [];
  const q = plan.quantity;
  if (q && q.requested > q.target) limits.push(`العدد المعتمد في الخطة أقل مما طلبت${q.reason_ar ? ` لأن ${q.reason_ar.replace(/[.،\s]+$/, "")}` : ""}.`);
  for (const u of plan.unserved_steps ?? []) limits.push(`لم يُنفَّذ: ${u.what_ar}؛ ${u.reason_ar}`);
  // ROUND 33: a source discovered from the catalog says how its reading ended: complete within the source, partial (a limit or a failure) or unknown; a plan without the mark gets no line
  if (plan.compiled?.discovery) { const parent = stages.find((x) => x.parent_key === null && x.deliver) ?? stages[0]; if (parent) limits.push(deliveryCompletenessLineAr(plan.compiled.discovery, parent.title_ar, facts.stages?.[parent.key]?.stop ?? null, (rowsByStage[parent.key] ?? []).length)); }
  // ROUND 36: THE SCOPE OF A REQUEST FOR REELS, said as approved (the stage is «الريلز» only when the media type is proven; otherwise the file says it is posts whose type the source does not prove), and the fields the customer named that the source did not give
  if (plan.compiled?.media) limits.push(mediaScopeLineAr(plan.compiled.media));
  for (const f of plan.compiled?.fields ?? []) if (f.status === "unavailable" && (f.key === "posted_at" || f.key === "author")) limits.push(`${f.key === "posted_at" ? "التواريخ" : "أسماء أصحاب الحسابات"}: طلبتها، ولم يعطها المصدر في ما قرأناه؛ عمودها موجود وقيمه «غير متاح» ولم نكتب شيئًا من عندنا.`);
  for (const f of plan.compiled?.fields ?? []) if (f.status === "partial" && f.of && (f.key === "posted_at" || f.key === "author")) limits.push(`${f.key === "posted_at" ? "التواريخ" : "أسماء أصحاب الحسابات"}: أعطاها المصدر لبعض العناصر فقط؛ الباقي قيمه «غير متاح» ولم نكتب شيئًا من عندنا.`);
  for (const s of stages) if ((s.unresolved_sources ?? []).length) limits.push(unresolvedSourcesLineAr(s.unresolved_sources!));
  for (const s of delivering) {
    const r = facts.stages?.[s.key];
    const got = (rowsByStage[s.key] ?? []).length;
    // the replies are an estimate bought on top of the comments the customer asked for: fewer than estimated is not a shortfall (the counter lines below say what each video gave)
    if (!r || got >= s.planned_rows || s.replies_of !== undefined) continue;
    // WHAT THE STAGE FOUND AND LEFT OUT, from the recorded counts, when our own row rules left out what the source gave (live A1, A2: 31 and 32 people found, none delivered, «the source gave no more»)
    const truth = stageTruthBodyAr({ found: r.found, duplicates: r.duplicates, delivered: got, excludedByReason: r.excludedByReason, pending: r.pending, reviewStop: facts.reviewStop ?? null, stop: r.stop, people: isPeopleStage(s), noun: itemNounOf(s.title_ar) });
    if (truth) { limits.push(`${many ? `«${s.title_ar}»: ` : ""}سُلّم ${fmt(got)} من ${fmt(s.planned_rows)}: ${truth}.`); continue; }
    // THE COUNTS PER PARENT (companies with no people, with fewer than asked, people beyond the approved number): the shortfall of a child stage is said from them when they explain it (never «the source gave no more» when the other companies had surplus)
    const perParent = s.parent_key !== null && r.pending === 0 && !s.parent_key.startsWith("__") && NORMAL_PARENT_STOPS.has(r.stop) ? perParentShortfallAr({ parentIds: (rowsByStage[s.parent_key] ?? []).map((x) => String(x.id)), childParentIds: (rowsByStage[s.key] ?? []).map((x) => String(x.parent_id ?? "")), perParent: s.per_parent_rows, surplus: r.excludedByReason.target_reached ?? 0, parentNoun: knownNounOf(stages.find((x) => x.key === s.parent_key)?.title_ar), childNoun: isPeopleStage(s) ? "شخص" : knownNounOf(s.title_ar) ?? "عنصر", stop: r.stop }) : null;
    if (perParent) { limits.push(`${many ? `«${s.title_ar}»: ` : ""}سُلّم ${fmt(got)} من ${fmt(s.planned_rows)}: ${perParent}.`); continue; }
    const clause = shortfallClauseAr(r.stop, { pending: r.pending, stop: facts.reviewStop ?? null, languageLeftOut: r.excludedByReason.filter_language ?? 0 });
    limits.push(`${many ? `«${s.title_ar}»: ` : ""}سُلّم ${fmt(got)} من ${fmt(s.planned_rows)} ${clause}.`);
  }
  for (const line of contactSearchLimitLinesAr(plan, rowsByStage, facts.incompleteCells)) {
    if (!limits.includes(line)) limits.push(line);
  }
  // THE SOURCE'S OWN COUNTER next to what was delivered, per parent (a video's comments count against the comments and replies delivered under it)
  const threads = threadCounterLinesOfPlan(plan, rowsByStage, knownNounOf, Object.fromEntries(Object.entries(facts.stages ?? {}).map(([k, v]) => [k, v.stop] as const)), routesOfFacts(facts));
  for (const line of threads.limitLines) limits.push(line);
  // HOW MANY DATES ARE APPROXIMATE (round 14), per delivered stage: the file names them in the column beside the date and says here how many rows carry one
  for (const s of delivering) {
    const mine = rowsByStage[s.key] ?? [];
    const approx = mine.filter((r) => approxColumnsOf(r).length > 0).length;
    if (approx > 0) limits.push(`${many ? `«${s.title_ar}»: ` : ""}${fmt(approx)} من ${fmt(mine.length)} تاريخًا تقريبيًا، حُسب من وقت الجلب لأن المصدر يذكر وقت النشر نسبيًا فقط (مثل «قبل ٣ أيام»)، وهو مُعلَّم بكلمة «تقريبي» في عمود «${DATE_PRECISION_TITLE_AR}».`);
  }
  // A DATE THE SOURCE GAVE ONLY AS A RELATIVE TEXT THE CODE COULD NOT READ (YouTube comments, round 13): the cell is empty, and the number is said here
  for (const s of delivering) {
    const mine = rowsByStage[s.key] ?? [];
    const unread = mine.filter((r) => dateUnreadColumnsOf(r).length > 0).length;
    if (unread > 0) limits.push(`${many ? `«${s.title_ar}»: ` : ""}${fmt(unread)} من ${fmt(mine.length)} سُلّمت بلا تاريخ، لأن المصدر ذكر وقت النشر بنص لم نستطع تحويله إلى تاريخ، فتُرك الحقل فارغًا.`);
  }
  // PHASE 5.3: rows delivered although they RESEMBLE a listed company (a shared brand word only, never a certain match): their number is said, never hidden
  if (plan.customer_exclusion?.applies) for (const s of delivering) {
    const mine = rowsByStage[s.key] ?? [];
    const possible = mine.filter((r) => r[EXCLUSION_POSSIBLE_MARK] === true).length;
    if (possible > 0) limits.push(`${many ? `«${s.title_ar}»: ` : ""}${exclusionPossibleLineAr(possible, mine.length)}`);
  }
  // DECISION MAKERS: a people stage that prefers the decision makers says when people who are not fill the count (the titles of the delivered rows; a title the source did not give is not judged)
  for (const s of delivering) {
    const role = (s as { role_preference?: { role?: string } }).role_preference?.role;
    if (role !== "manager" || !isPeopleStage(s)) continue;
    const line = decisionMakersLeftOutAr(rowsByStage[s.key] ?? [], "manager");
    if (line) limits.push(`${many ? `«${s.title_ar}»: ` : ""}${line}.`);
  }
  // the period the results really cover is much shorter than the one asked for (information only; the delivery is never changed by it)
  const deliveredAt = facts.deliveredAt ?? new Date();
  for (const s of delivering) {
    const lay = layouts.find((l) => l.stage.key === s.key);
    const line = periodLimitLineAr({ filter: (s.filters ?? []).find((f) => isEnabled(f) && f.kind === "period"), covered: lay ? coveredOf(lay) : null, deliveredAt, targetReached: facts.stages?.[s.key]?.stop === "target_reached", delivered: (rowsByStage[s.key] ?? []).length, planned: s.planned_rows });
    if (line) limits.push(many ? `«${s.title_ar}»: ${line}` : line);
  }
  if (threads.counterLines.length > 0) items.push({ label: "عدّاد المصدر وما سُلّم", values: threads.counterLines.slice(0, 30) });
  // ROUND 28: the relation of the delivered items to the topic, in an item of its own (a relation mark is not an execution limit, and the line below keeps saying no limit was recorded when none was)
  const topicLines = topicRelationLinesOf(stages, rowsByStage);
  if (topicLines.length > 0) items.push({ label: "صلة النتائج بالموضوع", values: topicLines });
  if (facts.filterNotesAr && facts.filterNotesAr.length > 0) {
    for (const line of facts.filterNotesAr) {
      if (!limits.includes(line)) limits.push(line);
    }
  }
  items.push({ label: "حدود هذا التسليم", values: limits.length ? limits : ["لا قيود سُجّلت على هذا التسليم"] });

  // 9. one sentence the researcher can paste, with the delivery date
  const total = delivering.reduce((n, s) => n + (rowsByStage[s.key] ?? []).length, 0);
  const subject = delivering.map((s) => s.relevance?.subject_ar).find((x): x is string => typeof x === "string" && x.trim() !== "");
  const platforms = uniq(delivering.map((s) => sourceLabelAr(s.engine?.endpoint_id ?? s.endpoint_id)).filter((x): x is string => x !== null));
  const spans = layouts.map(coveredOf).filter((x): x is NonNullable<ReturnType<typeof coveredOf>> => x !== null);
  const from = spans.map((x) => x.from).sort()[0];
  const to = spans.map((x) => x.to).sort().slice(-1)[0];
  const when = cairoDateLabel(facts.deliveredAt ?? new Date());
  const what = subject ? `«${oneLine(subject)}»` : delivering.length ? quoted(delivering.map((s) => s.title_ar)) : NOT_RECORDED_AR;
  const citation = `ديجر. ${what}: ${countAr(total, noun)}، جُمعت من ${platforms.length ? platforms.join(" و") : NOT_RECORDED_AR}${from && to ? (from.slice(0, 10) === to.slice(0, 10) ? `، بتاريخ ${from.slice(0, 10)}` : `، في الفترة من ${from.slice(0, 10)} إلى ${to.slice(0, 10)}`) : ""}. تاريخ التسليم: ${when}.`;
  items.push({ label: "صيغة الاستشهاد المقترحة", values: [citation] });

  return { title: METHODOLOGY_TITLE_AR, items, table, reasons, tableAfterLabel: RELEVANCE_LABEL };
}

/**
 * N6: The limits line stating searched vs not reached / incomplete contact searches.
 */
export function contactSearchLimitLinesAr(
  plan: PricedPlan,
  rowsByStage: Record<string, ReadonlyArray<Record<string, unknown>>>,
  incompleteCells: ReadonlyArray<{ stage: string; rowId: string; column: string }> = [],
): string[] {
  const out: string[] = [];
  const incompleteSet = new Set(incompleteCells.map((x) => `${x.stage}|${x.rowId}|${x.column}`));
  for (const col of contactColumnsOf(plan)) {
    const rows = rowsByStage[col.stage] ?? [];
    if (rows.length === 0) continue;
    const incomplete = rows.filter(
      (r) => String(r[col.column] ?? "").trim() === B2B_NOT_SEARCHED_AR || incompleteSet.has(`${col.stage}|${String(r.id ?? "")}|${col.column}`),
    ).length;
    if (incomplete === 0) continue;
    const searched = rows.length - incomplete;
    const nounObj = knownItemNoun(col.noun === "company" ? "شركة" : "شخص")!;
    const line = searched > 0
      ? `«${col.titleAr}»: تم البحث لـ ${countAr(searched, nounObj)} من أصل ${countAr(rows.length, nounObj)}، ولم يكتمل البحث لـ ${countAr(incomplete, nounObj)} (تعذّر أو توقف قبل الوصول إليها)؛ كُتب «${B2B_NOT_SEARCHED_AR}» في خلاياها.`
      : `«${col.titleAr}»: لم يكتمل البحث لـ ${countAr(incomplete, nounObj)} من أصل ${countAr(rows.length, nounObj)} (تعذّر أو توقف قبل إتمام البحث)؛ كُتب «${B2B_NOT_SEARCHED_AR}» في خلاياها.`;
    out.push(line);
  }
  return out;
}


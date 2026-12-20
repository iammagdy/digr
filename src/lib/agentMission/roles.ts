import { countAr, knownItemNoun } from "./itemNoun";
import { normalizeText } from "./relevance";

/**
 * THE ROLE A CUSTOMER ASKED FOR AMONG THE PEOPLE OF A COMPANY («ومن كل شركة اتنين من المديرين»). A people source lists the employees of a company; it cannot pick the managers. When the source gives a job title, CODE ranks the people of each
 * company by it: a title that names the role first, a title it cannot read («موظف», empty, «consultant») next, a title of another role last, and the customer's count is taken from the top of that order. Nothing here invents a title or a person:
 * a company whose page holds fewer matching people delivers what the source has, and the card says so in one line. Pure: no I/O, no model (a title the table cannot read stays «unclear»; it is never guessed).
 */
export type RoleKey = "manager" | "engineer" | "sales" | "hr" | "accountant";
export type TitleVerdict = "match" | "unclear" | "other";

interface RoleDef {
  key: RoleKey;
  /** Stems of the noun the customer writes («مدير», «مديرين», «المديرين», «مسؤول»), compared after normalisation. */
  nounStems: string[];
  /** The plural as a subject, for the card's sentence. */
  pluralAr: string;
  /** Plural as a grammatical object (منصوب: مديرين، مهندسين، مسؤولي مبيعات...). */
  pluralAccAr: string;
  /** Singular role noun for singular stage title («مدير», «مهندس»). */
  singularAr: string;
  /** Title words (Arabic and Latin, lower case) that name the role. */
  words: string[];
  /** Phrases (several words) that name the role. */
  phrases?: string[];
  /**
   * NP-16 (DT-20261220-np16-title-tier): titles that name the role only when they are WHOLE: one `core` (every word of one alternative) plus nothing but `modifiers` («Partner», «Managing Partner», «شريك إداري»,
   * «Board Member», «عضو مجلس الإدارة»). In a longer title the same words name something else («HR Business Partner», «Channel Partner», «Advisory Board Member», «عضو مجلس استشاري»), so one other word keeps
   * today's verdict. Words are compared after normalisation and without «ال».
   */
  wholeTitles?: ReadonlyArray<{ core: string[][]; modifiers: string[] }>;
}

const ROLES: ReadonlyArray<RoleDef> = [
  // the DECISION MAKERS («صناع القرار») are this role: the owner, the founders, the chairman, the chiefs, the general manager, the directors, the managers and the heads
  { key: "manager", nounStems: ["مدير", "مدرا", "مسؤول", "مسئول", "رئيس", "قيادي", "صناع", "صانع", "manager", "director", "decision"], pluralAr: "مديرون", pluralAccAr: "مديرين", singularAr: "مدير", words: ["manager", "managers", "director", "directors", "head", "chief", "ceo", "coo", "cfo", "cto", "cmo", "cio", "president", "vp", "gm", "owner", "owners", "founder", "founders", "cofounder", "co-founder", "chairman", "chairwoman", "مدير", "مديرة", "مديرين", "رئيس", "رئيسة", "مسؤول", "مسئول", "مدير عام", "مالك", "مالكة", "صاحب", "صاحبة", "مؤسس", "مؤسسة"], phrases: ["vice president", "general manager", "managing director", "team lead", "head of", "chief executive", "chief operating", "chief financial"], wholeTitles: [
    // an owner-partner of the firm
    { core: [["partner"], ["partners"], ["co-partner"], ["شريك"], ["شريكة"], ["شركاء"]], modifiers: ["managing", "senior", "founding", "co", "equity", "general", "executive", "name", "and", "إداري", "إدارية", "أول", "تنفيذي", "عام", "منتدب"] },
    // a member of the company's own board (not an advisory board)
    { core: [["board", "member"], ["عضو", "مجلس"], ["عضوة", "مجلس"], ["عضو", "بمجلس"], ["عضوة", "بمجلس"]], modifiers: ["of", "the", "directors", "independent", "non", "non-executive", "executive", "إدارة", "في", "مستقل", "مستقلة", "تنفيذي", "تنفيذية", "غير"] },
  ] },
  { key: "engineer", nounStems: ["مهندس", "engineer"], pluralAr: "مهندسون", pluralAccAr: "مهندسين", singularAr: "مهندس", words: ["engineer", "engineers", "engineering", "مهندس", "مهندسة", "مهندسين"] },
  { key: "sales", nounStems: ["مبيع", "مندوب", "sales"], pluralAr: "مسؤولو مبيعات", pluralAccAr: "مسؤولي مبيعات", singularAr: "مسؤول مبيعات", words: ["sales", "salesman", "salesperson", "مبيعات", "مندوب", "business development"] },
  { key: "hr", nounStems: ["موارد", "hr"], pluralAr: "مسؤولو موارد بشرية", pluralAccAr: "مسؤولي موارد بشرية", singularAr: "مسؤول موارد بشرية", words: ["hr", "recruiter", "recruitment", "talent", "موارد", "توظيف"], phrases: ["human resources"] },
  { key: "accountant", nounStems: ["محاسب", "accountant"], pluralAr: "محاسبون", pluralAccAr: "محاسبين", singularAr: "محاسب", words: ["accountant", "accounting", "finance", "financial", "محاسب", "محاسبة", "حسابات"] },
];

/** Titles that do not say what the person does (a person of such a title may or may not hold the role): unclear, never «other». */
const GENERIC_TITLES = new Set(["employee", "staff", "member", "team member", "consultant", "associate", "specialist", "executive", "partner", "founder", "co-founder", "cofounder", "owner", "co-owner", "موظف", "موظفة", "عضو", "مستشار", "شريك", "مؤسس", "مالك", "اخصائي", "أخصائي"]);

const wordsOf = (text: string): string[] => normalizeText(text).replace(/[^\p{L}\p{N}\s-]/gu, " ").split(/\s+/).filter(Boolean);

/** The role a per-parent noun («المديرين», «مدير», «مهندسين») asks for, or null when the table does not know it (no ranking then: the people come as the source gives them). */
export function roleOfNoun(noun: string | null | undefined): RoleDef | null {
  const w = normalizeText(String(noun ?? "")).replace(/^(?:لل|ال)(?=.{2,})/, "");
  if (!w) return null;
  return ROLES.find((r) => r.nounStems.some((s) => w.startsWith(normalizeText(s)))) ?? null;
}

export const roleDefOf = (key: string | null | undefined): RoleDef | null => ROLES.find((r) => r.key === key) ?? null;

/** Does this job title name the role? `unclear` for an empty or generic title, `other` for a title that names something else. */
export function titleRoleVerdict(title: unknown, role: RoleKey): TitleVerdict {
  const def = roleDefOf(role);
  const text = typeof title === "string" ? title.trim() : "";
  if (!def || !text) return "unclear";
  const norm = normalizeText(text);
  const words = wordsOf(text);
  if (def.phrases?.some((p) => norm.includes(normalizeText(p)))) return "match";
  // a word is compared as written and without the Arabic definite article («المدير» is «مدير»)
  if (words.some((w) => def.words.some((d) => normalizeText(d) === w || normalizeText(d) === w.replace(/^ال(?=.{2,})/, "")))) return "match";
  // a lone dash between parts («Partner - Managing», «عضو مجلس الإدارة - مستقل») is a separator, not a word; a joined word («Managing-Partner») is not split (it keeps today's verdict)
  const bare = words.filter((w) => !/^-+$/.test(w)).map((w) => w.replace(/^ال(?=.{2,})/, ""));
  for (const whole of def.wholeTitles ?? []) {
    const allowed = new Set([...whole.core.flat(), ...whole.modifiers].map(normalizeText));
    if (whole.core.some((alt) => alt.every((c) => bare.includes(normalizeText(c)))) && bare.every((w) => allowed.has(w))) return "match";
  }
  if (GENERIC_TITLES.has(norm) || words.every((w) => GENERIC_TITLES.has(w))) return "unclear";
  return "other";
}

const TITLE_FIELD = /^(?:job_?title|jobtitle|title|position|role|designation|headline|job|occupation|المسمى(?:_الوظيفي)?|الوظيفة)$/i;

/** The field of a mapped person row that holds the job title: a known name, else a key that contains one. Null when the row has none (the people then come as the source gives them). */
export function titleFieldOf(row: Record<string, unknown>): string | null {
  const keys = Object.keys(row);
  return keys.find((k) => TITLE_FIELD.test(k)) ?? keys.find((k) => /title|position|role|مسمى|وظيف/i.test(k) && typeof row[k] === "string") ?? null;
}

/**
 * DECISION MAKERS ARE NEVER LEFT BEHIND BY THE LOWEST TITLES (live 2026-11-01: a «عامل» and a «محاسب» delivered when the page held nothing better in the ranking's eyes: «unclear» and «other» were one group in the page's order). For the decision makers' role the verdict gets a fourth
 * tier: 0 = a title that names the role (manager, director, head, chief, owner), 1 = a title the table cannot read, 2 = a title of another role, 3 = the lowest titles (worker, accountant, intern, trainee, junior, driver, receptionist...). A «junior» or an «intern» is tier 3 even
 * when the title says «manager». For every other role the tiers are the old three-way verdict (0, 1, 2).
 */
const LOW_WORDS: ReadonlySet<string> = new Set([
  "worker", "workers", "labor", "labour", "laborer", "labourer", "helper", "driver", "chauffeur", "receptionist", "cleaner", "clerk", "accountant", "accountants", "bookkeeper", "intern", "interns", "internship", "trainee", "trainees", "apprentice", "junior", "jr", "student", "graduate",
  "عامل", "عمال", "عاملة", "محاسب", "محاسبة", "محاسبين", "متدرب", "متدربة", "تدريب", "مبتدئ", "سائق", "سكرتير", "سكرتيرة", "ريسيبشن", "مساعد اداري", "طالب", "حديث التخرج",
].map((w) => normalizeText(w)));
const DISQUALIFIERS: ReadonlySet<string> = new Set(["junior", "jr", "intern", "interns", "internship", "trainee", "trainees", "apprentice", "student", "متدرب", "متدربة", "تدريب", "مبتدئ", "طالب"].map((w) => normalizeText(w)));
export type TitleTier = 0 | 1 | 2 | 3;

export function titleTierOf(title: unknown, role: RoleKey): TitleTier {
  const text = typeof title === "string" ? title.trim() : "";
  const verdict = titleRoleVerdict(title, role);
  if (role !== "manager" || !text) return verdict === "match" ? 0 : verdict === "unclear" ? 1 : 2;
  const words = wordsOf(text).map((w) => w.replace(/^ال(?=.{2,})/, ""));
  if (words.some((w) => DISQUALIFIERS.has(w))) return 3;
  if (verdict === "match") return 0;
  if (words.some((w) => LOW_WORDS.has(w)) || LOW_WORDS.has(normalizeText(text))) return 3;
  return verdict === "unclear" ? 1 : 2;
}

/** The rows of one page of a company's people, best match first (stable inside each tier: the source's order is kept). Rows are returned untouched; a page with no title field comes back as it is. */
/** A key that says the position ENDED («end_date», «ended_at», «until», «to_date», «endDate»). Field-name structure, like titleFieldOf; no value list. */
const END_KEY = /^(?:end(?:ed)?|until|to)(?:_?(?:date|at|on))?$|(?:^|_)end(?:ed)?_?(?:date|at|on)$/i;
/**
 * DT-20261119-03 R3: does this person row carry the END of its position? A key that says «end» holding a DATE (a parsable date or timestamp, or a year) means the role is past; «Present», an empty value or no such field means current.
 * The source's past positions are still delivered (with their date in a column), only after the current ones of the same title tier.
 */
export function roleEnded(row: Record<string, unknown>): boolean {
  for (const [k, v] of Object.entries(row)) {
    if (!(END_KEY.test(k) || END_KEY.test(k.replace(/([a-z])([A-Z])/g, "$1_$2")))) continue;
    // a key that says «ended» holding true is an ended position; a number is a year; a text is a date only when it says a YEAR (a bare «12» parses as a date but is a month, a count or an id)
    if (v === true) return true;
    if (typeof v === "number") { if (Number.isFinite(v) && v >= 1900 && v <= 2200) return true; continue; }
    if (typeof v === "string" && /(?<![0-9])(?:19|20|21)[0-9]{2}(?![0-9])/.test(v) && Number.isFinite(Date.parse(v.trim()))) return true;
  }
  return false;
}

export function rankPeopleByRole<T extends Record<string, unknown>>(rows: ReadonlyArray<T>, role: RoleKey): { rows: T[]; matching: number } {
  const field = rows.map(titleFieldOf).find((f) => f !== null) ?? null;
  if (field === null) return { rows: [...rows], matching: 0 };
  const scored = rows.map((row, i) => ({ row, i, t: titleTierOf(row[field], role), e: roleEnded(row) ? 1 : 0 }));
  scored.sort((a, b) => a.t - b.t || a.e - b.e || a.i - b.i);
  return { rows: scored.map((s) => s.row), matching: scored.filter((s) => s.t === 0).length };
}

/**
 * THE LIMITS SENTENCE FOR DECISION MAKERS NOT FOUND: from the delivered people's job titles (a person with no title is not judged), how many are not decision makers and in how many companies, so a file that holds a «consultant» or an engineer where a manager was asked for says it.
 * Null when every person with a known title is a decision maker (or no title is known). Only for the decision makers' role; Arabic-Indic digits, no provider.
 */
export function decisionMakersLeftOutAr(people: ReadonlyArray<Record<string, unknown>>, role: RoleKey): string | null {
  if (role !== "manager") return null;
  let notDm = 0;
  const companies = new Set<string>();
  for (const p of people) {
    const field = titleFieldOf(p);
    const title = field ? String(p[field] ?? "").trim() : "";
    if (!title) continue;
    if (titleTierOf(title, role) > 0) { notDm += 1; companies.add(String(p.parent_id ?? "")); }
  }
  if (notDm === 0) return null;
  const person = knownItemNoun("شخص");
  const company = knownItemNoun("شركة");
  if (!person || !company) return null;
  return `لم يوجد في المصدر عدد كافٍ من صناع القرار في ${countAr(companies.size, company)}، فاكتمل العدد بـ${countAr(notDm, person)} من غيرهم بأقرب المسميات الوظيفية المتاحة`;
}

/** The one line the card shows for a people stage that prefers a role: what is sought, honest fallback when sources lack the role, and file marking ONLY where the workbook computes the decision-maker flag («manager»). No number, no provider. */
export const roleLineAr = (role: RoleKey, parentNounSingularAr: string): string => {
  const def = roleDefOf(role);
  const pluralAcc = def ? def.pluralAccAr : "المطلوبين";
  const singular = def ? def.singularAr : "المسمى المطلوب";
  const completion = `وإن لم يتوفر ${singular} في المصادر يكتمل العدد من أقرب الموظفين الأعلى مسؤولية`;
  if (role === "manager") {
    return `نستخرج ${pluralAcc} في كل ${parentNounSingularAr}؛ ${completion}، ويُوضِّح الملف صانع القرار من غيره.`;
  }
  return `نستخرج ${pluralAcc} في كل ${parentNounSingularAr}؛ ${completion}.`;
};

/** Shared helper: normalizes third-person customer phrasing (Egyptian or standard) to impersonal card phrasing. */
export const impersonalAr = (t: string): string =>
  t.replace(
    /^\s*(?:ال)?(?:طالب|عميل|باحث|مستخدم)(?:ة)?\s+(?:عايز(?:ة)?|عاوز(?:ة)?|محتاج(?:ة)?|(?:ب)?(?:ي|ت)(?:ريد|طلب|حتاج|رغب|بحث\s+عن))\s+(?:أن\s+)?/u,
    "المطلوب: "
  );

/**
 * THE TITLE OF A PEOPLE STAGE DOES NOT PROMISE A ROLE THE STAGE DOES NOT FILTER. The customer's «اتنين من المديرين» only RANKS the people of each company by the job title the source gives (never excludes: when fewer match, the count is completed from
 * the company's other people), so a stage title such as «موظفو الإدارة في كل شركة» (the live sheet, which held an accountant and a water-plant operator) would promise what the file does not hold. A title that names the role (or «الإدارة») is replaced by the
 * plain one, «موظفو كل شركة»; the card's own line says the matching titles come first. A title that names no role is kept as it is.
 */
const ADMIN_STEM = ["ادار", "اداري"];
/** Does this text name the role the customer asked for («مديريها», «موظفو الإدارة»)? Read from the role's own noun stems (the table above), after normalisation. */
export function namesRoleAr(text: string, role: RoleKey, withAdminStem = true): boolean {
  const def = roleDefOf(role);
  const n = normalizeText(text);
  const claims = [...(def?.nounStems ?? []).filter((x) => /[\u0600-\u06ff]/.test(x)), ...(role === "manager" && withAdminStem ? ADMIN_STEM : [])].map((x) => normalizeText(x));
  return claims.some((c) => n.includes(c));
}
export function neutralPeopleTitleAr(title: string, role: RoleKey, parentNounSingularAr: string): string {
  if (!namesRoleAr(title, role)) return title;
  return `موظفو كل ${parentNounSingularAr || "عنصر"}`;
}

/**
 * THE HEADLINE DOES NOT PROMISE A ROLE THE STAGE ONLY RANKS BY (DT-20261118-09 item 7; live run 3: the headline read «ثلاثة من مديريها» while the card's own line says that when the source gives too few managers the count is completed from the
 * company's other people). A sentence of the summary that names the role is replaced, once, by the code's own sentence about WHO is delivered: the people of each company, as many as asked, the matching titles first (that line is the card's role line).
 * Sentences that name no role are kept as the model wrote them. Pure.
 */
export function summaryWithoutRoleClaimAr(summary: string, role: RoleKey, parentTitleAr: string, perParent: number | null, parentNounSingularAr: string): string {
  const sentences = summary.split(/(?<=[.؟!])\s+/u).map((x) => x.trim()).filter(Boolean);
  // FIX1 (Gate 2 P2): «إدارة» in a sentence about the companies' own trade («شركات إدارة العقارات») is not a role claim: only the role's own nouns are read here, not the stem of «الإدارة»
  const claims = (x: string): boolean => namesRoleAr(x, role, false);
  if (!sentences.some(claims)) return summary;
  const person = knownItemNoun("شخص");
  const amount = perParent !== null && perParent > 0 && person ? `${countAr(perParent, person)} من العاملين` : "عدد من العاملين";
  const parent = parentTitleAr.replace(/[.،\s]+$/u, "");
  const kept = sentences.filter((x) => !claims(x));
  // a kept sentence that already names the companies is not repeated: the code's sentence then says only who is delivered
  const named = kept.some((x) => normalizeText(x).includes(normalizeText(parent)));
  const own = `${named ? "" : `${parent}، `}مع ${amount} في كل ${parentNounSingularAr || "عنصر"}.`;
  const out: string[] = [];
  let placed = false;
  for (const x of sentences) {
    if (!claims(x)) { out.push(x); continue; }
    if (!placed) { out.push(own); placed = true; }
  }
  return out.join(" ");
}

/** The roles (of the code's own table) a text names, ignoring the stem of «الإدارة». */
const ALL_ROLE_KEYS: ReadonlyArray<RoleKey> = ["manager", "engineer", "sales", "hr", "accountant"];
/**
 * DT-20261119-03 R4: the headline of a people stage the code does NOT filter by role names no role (live run 2: «موظفيها القياديين، وإيميل المدير التنفيذي» over the rule line «تُجمع الموظفون … دون تصفية»). A sentence that names a role
 * of the table is replaced, once, by the code's own sentence; a role the PARENT's own title already names (a company trade: «شركات مبيعات», «شركات المهندسين») is the companies' trade, not a claim about the people.
 */
export function summaryWithoutAnyRoleClaimAr(summary: string, parentTitleAr: string, perParent: number | null, parentNounSingularAr: string): string {
  const tradeRoles = new Set(ALL_ROLE_KEYS.filter((r) => namesRoleAr(parentTitleAr, r, false)));
  const claimed = ALL_ROLE_KEYS.filter((r) => !tradeRoles.has(r));
  const claims = (x: string): boolean => claimed.some((r) => namesRoleAr(x, r, false));
  const sentences = summary.split(/(?<=[.؟!])\s+/u).map((x) => x.trim()).filter(Boolean);
  if (!sentences.some(claims)) return summary;
  const person = knownItemNoun("شخص");
  const amount = perParent !== null && perParent > 0 && person ? `${countAr(perParent, person)} من العاملين` : "عدد من العاملين";
  const parent = parentTitleAr.replace(/[.،\s]+$/u, "");
  const kept = sentences.filter((x) => !claims(x));
  const named = kept.some((x) => normalizeText(x).includes(normalizeText(parent)));
  const own = `${named ? "" : `${parent}، `}مع ${amount} في كل ${parentNounSingularAr || "عنصر"}.`;
  const out: string[] = [];
  let placed = false;
  for (const x of sentences) {
    if (!claims(x)) { out.push(x); continue; }
    if (!placed) { out.push(own); placed = true; }
  }
  return out.join(" ");
}

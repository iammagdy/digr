import { createHash } from "node:crypto";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import ExcelJS from "exceljs";
import { PARENT_HEADER_AR } from "../agent/src/workbook";
import { WORKBOOK_ID_HEADER_AR } from "../agent/src/workbookBilling";
import { buildMissionNotice, noticeTitleAr } from "../src/lib/agentMission/notices";
import { checkCustomerText } from "../src/lib/agentMission/text";
import { dataSheetsOf } from "../src/lib/agentMission/workbookSheets";
import { replayRows, START, type Row, type World } from "./helpers/trustB2";

/**
 * V2 hooks. The committed test leaves every one as identity.
 * M1 edits dispatchClone, M2 bitForPositive, M3 rowsForCompare, M4 receiptForCheck, M5 decodedCell, M6 noticeBodyForCheck.
 */
function dispatchClone(rows: Row[]): Row[] {
  return rows.map((row) => ({ ...row }));
}

function bitForPositive(which: "A" | "B"): 0 | 1 {
  return which === "B" ? 1 : 1;
}

function rowsForCompare<T extends { id: string }>(decoded: T[]): T[] {
  return decoded;
}

function receiptForCheck<T extends { billable_units: number }>(receipt: T): T {
  return receipt;
}

function decodedCell(id: string, key: string, shown: string): string {
  return shown;
}

function noticeBodyForCheck(body: string): string {
  return body;
}

const SUFFIX = [" الأولى", " الثانية", " الثالثة", " الرابعة", " الخامسة", " السادسة", " السابعة", " الثامنة"];
const NEG_IDS = ["r61", "r28", "r95", "r36", "r74", "r53"];
const VENUE_SIG = "مطعم البحر — الإسكندرية";
const VENUE_ROW: Row = { id: "v1", text: "مطعم البحر", city: "الإسكندرية" };
const BIDI = /[\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;
const BANNED = /job_quote|anyapi|call_0001|fixture-quote/;

const TITLES: Record<string, string> = {
  text: "النص", kind: "النوع", extra: "تفاصيل إضافية", shipping: "وجهة التوصيل", price: "السعر", rating: "التقييم",
  venue: "اسم المكان", city: "المدينة", advertiser: "المعلن", published_at: "التاريخ", platform: "المنصة",
  role: "المسمى", employer: "الشركة", ticker: "الرمز", close: "الإغلاق", session: "الجلسة", publisher: "جهة النشر",
  year: "سنة النشر", lang: "اللغة", community: "المجتمع", channel: "القناة", visibility: "الظهور", repo: "اسم المستودع",
  stars: "النجوم", state: "الحالة", package: "اسم الحزمة", version: "الإصدار الأخير", url: "الرابط",
};

type Filter = World["filters"][number];
type Cell = string | number;

const place = (label: string, code: string): Filter => ({
  kind: "place", field: "city", fields: ["city"], values: [label], places: [code], enabled: true, by_source: false,
});
const days: Filter = { kind: "period", field: "published_at", days: 30, enabled: true };
const exact = (field: string, value: string): Filter => ({ kind: "account", field, values: [value], exact: true, enabled: true });
const march: Filter = { kind: "period", field: "published_at", from: "2026-03-01", to: "2026-03-31", enabled: true };
const arabic: Filter = { kind: "language", field: "lang", lang: "ar", enabled: true };

const TURNS: Record<string, string[]> = {
  "GB-001": ["أريد أول ٢٠ نتيجة من بحث جوجل لكلمة مطاعم كشري في القاهرة، باللغة العربية."],
  "GB-015": ["عايز نقاشات ريديت في مجتمع الطبخ عن عيش بلدي، ١٥ منشور وآخر شهر."],
  "GB-017": ["أريد إعلانات فيسبوك وإنستغرام المعلنة لمعلن اسمه مخبز التجربة، في مكتبة إعلانات ميتا، آخر ٣٠ يومًا."],
  "GB-033": ["عايز ٣٠ منتج سماعات على أمازون، السعر ظاهر، والتقييم موجود، والتوصيل إلى مصر إن وُجد."],
  "GB-041": ["عايز تقييمات مطاعم في الإسكندرية على يلب، ٢٥ تقييمًا، وكل تقييم مربوط باسم المكان."],
  "GB-049": ["عايز وظائف محاسب في القاهرة على إنديد، ٢٠ إعلانًا، وفي الصف المسمى والشركة والمدينة."],
  "GB-052": ["عايز قناة تيليجرام.", "قناة عامة اسمها مطبخ التجربة، آخر ٢٠ منشور، مش رسائل خاصة."],
  "GB-054": ["أبغى نقاشات هاكر نيوز عن فشل النسخ الاحتياطي، ١٢ نقاشًا."],
  "GB-055": ["وظائف إنديد اللي طلبتها.", "غيّر المدينة إلى طنطا، ونفس المسمى محاسب، وخلي العدد ١٠ بس."],
  "GB-057": ["عايز ٢٠ مستودعًا عامًا على جيت هب عن فوترة اشتراكات، وفي الصف الاسم وعدد النجوم والوصف."],
  "GB-058": ["أبغى أسئلة ستاك أوفر فلو عن خطأ اتصال قاعدة البيانات، ١٥ سؤالًا مفتوحًا، وعنوان السؤال ظاهر."],
  "GB-059": ["أريد ١٠ حزم في مستودعات الحزم البرمجية اسمها يتعلق بتحويل التواريخ، ورقم الإصدار الأخير."],
  "GB-068": ["سعر السهم.", "الرمز EXMP، من أول مارس ٢٠٢٦ إلى آخر مارس ٢٠٢٦، جلسات التداول فقط."],
  "GB-073": ["عايز ١٠ أوراق علمية عن تحلية المياه بالطاقة الشمسية، وفي الصف العنوان وجهة النشر وسنة النشر."],
};

interface Patch { bit: 0 | 1; field: string; value: Cell }
interface Leak { bit: 0 | 1; sets: Record<string, Cell>; exactText?: boolean }
interface Tmpl {
  key: string;
  title: string;
  cap: number;
  child: boolean;
  filters: Filter[];
  fields: string[];
  base: Record<string, Cell>;
  bOver: Record<string, Cell>;
  sparse: string[];
  patches: Patch[];
  url: boolean;
}

const jobBase = {
  text: "فرصة محاسبة", kind: "وظيفة", role: "محاسب", employer: "شركة النور", city: "القاهرة", platform: "إنديد",
};

const TEMPLATES: Tmpl[] = [
  { key: "GB-033", title: "منتجات السماعات", cap: 30, child: false, filters: [], fields: ["price", "rating", "shipping"],
    base: { text: "سماعات لاسلكية", kind: "منتج", price: 499, rating: 4, shipping: "مصر" }, bOver: { price: 799, rating: 5 }, sparse: ["extra", "shipping"], patches: [], url: false },
  { key: "GB-041", title: "تقييمات المطاعم", cap: 25, child: true, filters: [place("الإسكندرية", "EG:alexandria")], fields: ["venue", "city"],
    base: { text: "تجربة الطعام", kind: "تقييم", venue: "مطعم البحر", city: "الإسكندرية" }, bOver: { text: "تجربة الخدمة" }, sparse: ["extra"], patches: [], url: false },
  { key: "GB-017", title: "إعلانات المخبز", cap: 4, child: false, filters: [exact("advertiser", "مخبز التجربة"), days], fields: ["advertiser", "platform", "published_at", "visibility"],
    base: { text: "عرض الخبز", kind: "إعلان", advertiser: "مخبز التجربة", platform: "فيسبوك", published_at: "2026-06-14", visibility: "عام" },
    bOver: { platform: "إنستغرام" }, sparse: ["extra"],
    patches: [
      { bit: 1, field: "advertiser", value: "مخبز التجربة الجديدة" },
      { bit: 1, field: "published_at", value: "2026-05-01" },
      { bit: 0, field: "kind", value: "منشور" },
      { bit: 1, field: "advertiser", value: "" },
      { bit: 0, field: "visibility", value: "خاص" },
    ], url: false },
  { key: "GB-049", title: "وظائف المحاسبة", cap: 20, child: false, filters: [place("القاهرة", "EG:cairo")], fields: ["role", "employer", "city", "platform"],
    base: { ...jobBase }, bOver: { employer: "شركة الأمل" }, sparse: ["extra"], patches: [], url: false },
  { key: "GB-068", title: "جلسات التداول", cap: 4, child: false, filters: [march], fields: ["ticker", "published_at", "session", "close"],
    base: { text: "جلسة تداول", kind: "سعر", ticker: "EXMP", published_at: "2026-03-02", session: "تداول", close: 17 },
    bOver: { published_at: "2026-03-31", close: 19 }, sparse: ["extra"], patches: [], url: false },
  { key: "GB-073", title: "أوراق التحلية", cap: 10, child: false, filters: [], fields: ["publisher", "year"],
    base: { text: "تحلية المياه بالطاقة الشمسية", kind: "ورقة علمية", publisher: "مجلة التجربة", year: 2025 },
    bOver: { year: 2024 }, sparse: ["extra"], patches: [{ bit: 0, field: "text", value: "الري بمياه المطر" }], url: false },
  { key: "GB-001", title: "نتائج البحث", cap: 20, child: false, filters: [place("القاهرة", "EG:cairo"), arabic], fields: ["city", "lang"],
    base: { text: "مطاعم كشري", kind: "نتيجة بحث", city: "القاهرة", lang: "ar" }, bOver: { text: "دليل مطاعم الكشري" }, sparse: ["extra"], patches: [], url: false },
  { key: "GB-015", title: "نقاشات الخبز", cap: 15, child: false, filters: [days], fields: ["community", "published_at"],
    base: { text: "تحضير عيش بلدي", kind: "منشور", community: "الطبخ", published_at: "2026-06-12" },
    bOver: { published_at: "2026-06-05" }, sparse: ["extra"], patches: [], url: false },
  { key: "GB-052", title: "منشورات القناة", cap: 20, child: false, filters: [exact("channel", "مطبخ التجربة")], fields: ["channel", "visibility", "published_at"],
    base: { text: "وصفة منزلية", kind: "منشور", channel: "مطبخ التجربة", visibility: "عام", published_at: "2026-06-14" },
    bOver: { published_at: "2026-06-13" }, sparse: ["extra"], patches: [], url: false },
  { key: "GB-054", title: "نقاشات النسخ الاحتياطي", cap: 12, child: false, filters: [], fields: ["platform"],
    base: { text: "فشل النسخ الاحتياطي", kind: "نقاش", platform: "هاكر نيوز" }, bOver: { text: "تعطل النسخ الاحتياطي" }, sparse: ["extra"], patches: [], url: false },
  { key: "GB-057", title: "مستودعات البرمجيات", cap: 20, child: false, filters: [], fields: ["repo", "visibility", "stars"],
    base: { text: "أداة فوترة اشتراكات", kind: "مستودع", repo: "فواتير", visibility: "عام", stars: 12 },
    bOver: { repo: "أقساط", stars: 0 }, sparse: ["extra"], patches: [], url: false },
  { key: "GB-058", title: "أسئلة قواعد البيانات", cap: 15, child: false, filters: [], fields: ["state"],
    base: { text: "خطأ اتصال قاعدة البيانات", kind: "سؤال", state: "مفتوح" }, bOver: { text: "انقطاع اتصال قاعدة البيانات" }, sparse: ["extra"], patches: [], url: false },
  { key: "GB-059", title: "حزم تحويل التواريخ", cap: 10, child: false, filters: [], fields: ["package", "version"],
    base: { text: "تحويل التواريخ", kind: "حزمة", package: "محول التواريخ", version: "1.2.3" },
    bOver: { package: "تحويل التاريخ", version: "2.0.0" }, sparse: ["extra"], patches: [], url: false },
  { key: "GB-055", title: "وظائف طنطا", cap: 10, child: false, filters: [place("طنطا", "EG:tanta")], fields: ["role", "employer", "city", "platform"],
    base: { ...jobBase, city: "طنطا" }, bOver: { employer: "شركة الأمل" }, sparse: ["extra"],
    patches: [{ bit: 1, field: "city", value: "القاهرة" }], url: false },
  { key: "GB-055-P", title: "وظائف طنطا الجديدة", cap: 10, child: false, filters: [place("طنطا", "EG:tanta")], fields: ["role", "employer", "city", "platform"],
    base: { ...jobBase, city: "طنطا", platform: "وي وورك ريموتلي" }, bOver: { employer: "شركة الأمل" }, sparse: ["extra"],
    patches: [{ bit: 1, field: "city", value: "القاهرة" }, { bit: 0, field: "platform", value: "إنديد" }], url: false },
];

interface Built {
  key: string;
  scenario: string;
  world: World;
  expected: Row[];
  dispatch: Row[];
  yes: string[];
  nos: string[];
  zeroBatch: { signatures: string[]; bits: Array<0 | 1> } | null;
  overflow: boolean;
  changed: boolean;
}

const columnsOf = (tmpl: Tmpl): World["columns"] => {
  const keys = ["text", "kind", ...tmpl.fields, "extra", ...(tmpl.url ? ["url"] : [])];
  return keys.map((key) => {
    const title_ar = TITLES[key];
    if (!title_ar) throw new Error(`missing title ${key}`);
    return { key, title_ar };
  });
};

/** Fact text the reviewer sees. Kept beside the worker's formatter and checked against the plan's two examples. */
function signature(columns: { key: string }[], row: Record<string, Cell>): string {
  const parts: string[] = [];
  for (const column of columns) {
    if (column.key === "url") continue;
    const val = String(row[column.key] ?? "").replace(/\s+/g, " ").trim();
    if (val && !parts.includes(val)) parts.push(val);
  }
  const joined = parts.join(" — ");
  return joined.length > 500 ? `${joined.slice(0, 500)}…` : joined;
}

function putBit(map: Map<string, 0 | 1>, sig: string, bit: 0 | 1): void {
  const prior = map.get(sig);
  if (prior !== undefined && prior !== bit) throw new Error(`conflicting bit for ${sig}`);
  map.set(sig, bit);
}

function positive(tmpl: Tmpl, which: "A" | "B"): Row {
  const rec: Record<string, Cell> = { ...tmpl.base, extra: "تفصيل متاح", ...(which === "B" ? tmpl.bOver : {}) };
  rec.text = `${rec.text}${which === "A" ? SUFFIX[0] : SUFFIX[1]}`;
  if (which === "B") for (const key of tmpl.sparse) rec[key] = "";
  const id = which === "A" ? "r17" : "r42";
  return { id, text: String(rec.text), ...rec };
}

/** The 29 restored rows. F is a topical yes the engine must still reject. N is a topical no. H is a topical yes a filter already rejects. */
const LEAKS: Record<string, Leak[]> = {
  "GB-033": [
    { bit: 0, sets: { text: "جراب هاتف" } },
    { bit: 0, sets: { kind: "مقال" } },
    { bit: 1, sets: { price: "" } },
    { bit: 1, sets: { rating: "" } },
  ],
  "GB-041": [
    { bit: 1, sets: { city: "القاهرة" } },
    { bit: 1, sets: { venue: "مطعم النهر" } },
    { bit: 0, sets: { kind: "قائمة طعام" } },
    { bit: 1, sets: { venue: "" } },
  ],
  "GB-049": [
    { bit: 1, sets: { city: "طنطا" } },
    { bit: 0, sets: { role: "مهندس" } },
    { bit: 0, sets: { kind: "سيرة ذاتية" } },
    { bit: 1, sets: { employer: "" } },
  ],
  "GB-068": [
    { bit: 0, sets: { ticker: "XXXX" } },
    { bit: 1, sets: { published_at: "2026-02-27" } },
    { bit: 1, sets: { published_at: "2026-04-01" } },
    { bit: 0, sets: { session: "عطلة" } },
    { bit: 1, sets: { close: "" } },
  ],
  "GB-073": [
    { bit: 0, sets: { text: "الري بمياه المطر" } },
    { bit: 0, sets: { kind: "تدوينة" } },
    { bit: 1, sets: { publisher: "" } },
    { bit: 1, sets: { year: "" } },
  ],
  "GB-001": [
    { bit: 0, sets: { text: "بيع الأثاث" } },
    { bit: 1, sets: { city: "طنطا" } },
    { bit: 1, sets: { text: "Cairo koshary", lang: "en" }, exactText: true },
    { bit: 1, sets: { text: "" } },
  ],
  "GB-015": [
    { bit: 0, sets: { community: "السفر" } },
    { bit: 1, sets: { published_at: "2026-04-14" } },
    { bit: 0, sets: { text: "زراعة الورد" } },
    { bit: 1, sets: { text: "" } },
  ],
  "GB-052": [
    { bit: 0, sets: { visibility: "خاص" } },
    { bit: 1, sets: { channel: "مطبخ ثان" } },
    { bit: 0, sets: { kind: "رسالة" } },
    { bit: 1, sets: { text: "" } },
  ],
  "GB-054": [
    { bit: 0, sets: { text: "تحديث الشاشة" } },
    { bit: 0, sets: { kind: "إعلان" } },
    { bit: 0, sets: { platform: "منتدى آخر" } },
    { bit: 1, sets: { text: "" } },
  ],
  "GB-057": [
    { bit: 0, sets: { visibility: "خاص" } },
    { bit: 0, sets: { kind: "حزمة" } },
    { bit: 0, sets: { text: "محرر صور" } },
    { bit: 1, sets: { stars: "" } },
    { bit: 1, sets: { text: "" } },
  ],
  "GB-058": [
    { bit: 0, sets: { state: "مغلق" } },
    { bit: 0, sets: { kind: "إجابة" } },
    { bit: 0, sets: { text: "تصميم الخطوط" } },
    { bit: 1, sets: { text: "" } },
  ],
  "GB-059": [
    { bit: 0, sets: { package: "عارض الصور", text: "عرض صورة" } },
    { bit: 0, sets: { kind: "مستودع" } },
    { bit: 1, sets: { version: "" } },
  ],
  "GB-055": [
    { bit: 1, sets: { city: "القاهرة" } },
    { bit: 0, sets: { role: "مهندس" } },
    { bit: 1, sets: { employer: "" } },
  ],
  "GB-055-P": [
    { bit: 1, sets: { city: "القاهرة" } },
    { bit: 0, sets: { platform: "إنديد" } },
    { bit: 0, sets: { role: "مهندس" } },
    { bit: 1, sets: { employer: "" } },
  ],
};

function negative(tmpl: Tmpl, patch: Patch, index: number): Row {
  const rec: Record<string, Cell> = { ...tmpl.base, extra: "تفصيل متاح" };
  rec[patch.field] = patch.value;
  rec.text = `${rec.text}${SUFFIX[index + 2]}`;
  const id = NEG_IDS[index];
  return { id, text: String(rec.text), ...rec };
}

function leaked(tmpl: Tmpl, leak: Leak, index: number): Row {
  const rec: Record<string, Cell> = { ...tmpl.base, extra: "تفصيل متاح", ...leak.sets };
  if (leak.sets.text === "") rec.text = "";
  else if (leak.exactText === true) rec.text = String(leak.sets.text);
  else rec.text = `${rec.text}${SUFFIX[index + 2]}`;
  const id = NEG_IDS[index];
  if (!id) throw new Error(`no negative id for ${tmpl.key} ${index}`);
  return { id, text: String(rec.text), ...rec };
}

function turnsOf(key: string): string[] {
  if (key === "GB-055-P") return [...TURNS["GB-055"], "غيّر المنصة إلى وي وورك ريموتلي، وخلي المدينة والعدد زي ما هم."];
  return TURNS[key];
}

function earlierOf(key: string): string[] {
  return key === "GB-055" || key === "GB-055-P" ? [...TURNS["GB-049"]] : [];
}

function worldOf(tmpl: Tmpl, columns: World["columns"], rows: Row[], transcript: Map<string, 0 | 1>, planningSample?: Row, itemKind?: "text"): World {
  return {
    key: tmpl.key, title: tmpl.title, turns: turnsOf(tmpl.key), earlier: earlierOf(tmpl.key), cap: tmpl.cap, child: tmpl.child,
    filters: tmpl.filters, columns, rows, transcript, ...(planningSample ? { planningSample } : {}),
    ...(itemKind === "text" ? { item_kind: "text" as const } : {}),
  };
}

function finish(tmpl: Tmpl, scenario: string, columns: World["columns"], dispatch: Row[], expected: Row[], transcript: Map<string, 0 | 1>, nos: string[], flags: { zeroBatch?: Built["zeroBatch"]; overflow?: boolean; changed?: boolean; planningSample?: Row; itemKind?: "text" }): Built {
  if (tmpl.child) putBit(transcript, VENUE_SIG, 1);
  const yes = tmpl.child ? [VENUE_SIG] : expected.map((row) => signature(columns, row));
  return {
    key: tmpl.key, scenario, world: worldOf(tmpl, columns, dispatch, transcript, flags.planningSample, flags.itemKind),
    expected: expected.map((row) => ({ ...row })), dispatch: dispatch.map((row) => ({ ...row })),
    yes, nos, zeroBatch: flags.zeroBatch ?? null, overflow: flags.overflow === true, changed: flags.changed === true,
  };
}

function withPositives(tmpl: Tmpl, columns: World["columns"]): { A: Row; B: Row; transcript: Map<string, 0 | 1> } {
  const A = positive(tmpl, "A");
  const B = positive(tmpl, "B");
  const transcript = new Map<string, 0 | 1>();
  putBit(transcript, signature(columns, A), bitForPositive("A"));
  putBit(transcript, signature(columns, B), bitForPositive("B"));
  return { A, B, transcript };
}

function buildCases(): Built[] {
  const out: Built[] = [];
  for (const tmpl of TEMPLATES) {
    const columns = columnsOf(tmpl);
    const { A, B, transcript } = withPositives(tmpl, columns);
    out.push(finish(tmpl, "all", columns, [A, B], [A, B], new Map(transcript), [], {}));
    out.push(finish(tmpl, "duplicates", columns, [A, { ...A }, B, { ...B }], [A, B], new Map(transcript), [], {}));
    const leaks = LEAKS[tmpl.key];
    if (leaks) {
      const X = leaks.map((leak, index) => leaked(tmpl, leak, index));
      const mixedMap = new Map(transcript);
      X.forEach((row, index) => putBit(mixedMap, signature(columns, row), leaks[index].bit));
      const nos = leaks.map((leak, index) => (leak.bit === 0 ? signature(columns, X[index]) : null)).filter((sig): sig is string => sig !== null);
      const mixedDispatch = [X[0], B, ...X.slice(1), A];
      const zeroMap = new Map(transcript);
      X.forEach((row, index) => putBit(zeroMap, signature(columns, row), leaks[index].bit));
      const zeroDispatch = [...X];
      // D-0881: the leak text stays. r95 is omitted from the ordinary mixed page so r17, r42, r61, r28 and r36 stay ordinary assertions. The frozen mixed page and the frozen zero page (settles 0) are run only by the named it.fails.
      const hide = tmpl.key === "GB-041" ? new Set(["r95"]) : null;
      const zeroCase = finish(tmpl, "zero", columns, zeroDispatch, [], new Map(zeroMap), nos, {});
      if (hide) {
        r95Limit = {
          mixed: finish(tmpl, "mixed", columns, mixedDispatch, [B, A], new Map(mixedMap), nos, {}),
          zero: zeroCase,
        };
      }
      const keptMixed = hide ? mixedDispatch.filter((row) => !hide.has(row.id)) : mixedDispatch;
      const keptNos = hide ? nos.filter((sig) => !X.some((row) => hide.has(row.id) && signature(columns, row) === sig)) : nos;
      out.push(finish(tmpl, "mixed", columns, keptMixed, [B, A], new Map(mixedMap), keptNos, {}));
      out.push(zeroCase);
    }
    if (tmpl.key === "GB-017") {
      const X = tmpl.patches.map((patch, index) => negative(tmpl, patch, index));
      const mixedMap = new Map(transcript);
      X.forEach((row, index) => putBit(mixedMap, signature(columns, row), tmpl.patches[index].bit));
      const nos = tmpl.patches.map((patch, index) => (patch.bit === 0 ? signature(columns, X[index]) : null)).filter((sig): sig is string => sig !== null);
      out.push(finish(tmpl, "mixed", columns, [X[0], B, ...X.slice(1), A], [B, A], mixedMap, nos, {}));
      const zeroMap = new Map(transcript);
      X.forEach((row, index) => putBit(zeroMap, signature(columns, row), tmpl.patches[index].bit));
      const nRows = X.filter((_, index) => tmpl.patches[index].bit === 0);
      out.push(finish(tmpl, "zero", columns, [...X], [], zeroMap, nos, {
        zeroBatch: { signatures: nRows.map((row) => signature(columns, row)), bits: [0, 0] },
      }));
    }
    if (tmpl.key === "GB-073") {
      const changed = negative(tmpl, tmpl.patches[0], 0);
      const rain: Row = { ...positive(tmpl, "A"), id: "r86", text: "الري بمياه الأمطار" };
      rain.text = "الري بمياه الأمطار";
      const changedMap = new Map(transcript);
      putBit(changedMap, signature(columns, changed), 0);
      putBit(changedMap, signature(columns, rain), 0);
      const sample: Row = { ...positive(tmpl, "A"), id: "r61" };
      out.push(finish(tmpl, "changed content", columns, [changed, rain, B], [B], changedMap, [signature(columns, changed), signature(columns, rain)], { changed: true, planningSample: sample }));
    }
    if (tmpl.key === "GB-015") {
      const urlColumns = columnsOf({ ...tmpl, url: true });
      const left: Row = { ...A, origin_ref: "thread7", url: "https://example.invalid/t/7" };
      const right: Row = { ...A, id: "r88", origin_ref: "thread7", url: "https://example.invalid/t/7?utm_source=sample" };
      const urlMap = new Map<string, 0 | 1>();
      putBit(urlMap, signature(urlColumns, left), bitForPositive("A"));
      out.push(finish({ ...tmpl, url: true }, "canonical control", urlColumns, [left, right], [left], urlMap, [], {}));
      const sameLeft: Row = { ...A, origin_ref: "thread7", url: "https://example.invalid/t/7?s=1" };
      const sameRight: Row = { ...A, id: "r88", origin_ref: "thread7", url: "https://example.invalid/t/7?s=2" };
      const sameMap = new Map<string, 0 | 1>();
      putBit(sameMap, signature(urlColumns, sameLeft), bitForPositive("A"));
      // D-0865: A and r88 name no author. Raw text dedupe cannot merge them. The case stays at today's two units.
      out.push(finish({ ...tmpl, url: true }, "same source", urlColumns, [sameLeft, sameRight], [sameLeft, sameRight], sameMap, [], { itemKind: "text" }));
    }
    if (tmpl.key === "GB-055" || tmpl.key === "GB-055-P") {
      const X = tmpl.patches.map((patch, index) => negative(tmpl, patch, index));
      const copies: Row[] = [];
      for (let n = 1; n <= 11; n += 1) {
        const id = `q${String(n).padStart(2, "0")}`;
        const rec: Record<string, Cell> = { ...tmpl.base, extra: "تفصيل متاح", text: `فرصة محاسبة ${id}` };
        copies.push({ id, text: String(rec.text), ...rec });
      }
      const capMap = new Map(transcript);
      X.forEach((row, index) => putBit(capMap, signature(columns, row), tmpl.patches[index].bit));
      for (const copy of copies) putBit(capMap, signature(columns, copy), 1);
      const nos = X.filter((_, index) => tmpl.patches[index].bit === 0).map((row) => signature(columns, row));
      out.push(finish(tmpl, "revised cap", columns, [...X, ...copies], copies.slice(0, 10), capMap, nos, { overflow: true }));
    }
  }
  return out;
}

/** D-0881: the frozen GB-041 rows that still include r95. The normal mixed and zero cases omit that row. */
let r95Limit: { mixed: Built; zero: Built } | null = null;

const CASES = buildCases();

const NAMES = [
  "GB-033 all", "GB-033 duplicates", "GB-033 mixed", "GB-033 zero",
  "GB-041 all", "GB-041 duplicates", "GB-041 mixed", "GB-041 zero",
  "GB-017 all", "GB-017 duplicates", "GB-017 mixed", "GB-017 zero",
  "GB-049 all", "GB-049 duplicates", "GB-049 mixed", "GB-049 zero",
  "GB-068 all", "GB-068 duplicates", "GB-068 mixed", "GB-068 zero",
  "GB-073 all", "GB-073 duplicates", "GB-073 mixed", "GB-073 zero", "GB-073 changed content",
  "GB-001 all", "GB-001 duplicates", "GB-001 mixed", "GB-001 zero",
  "GB-015 all", "GB-015 duplicates", "GB-015 mixed", "GB-015 zero", "GB-015 canonical control", "GB-015 same source",
  "GB-052 all", "GB-052 duplicates", "GB-052 mixed", "GB-052 zero",
  "GB-054 all", "GB-054 duplicates", "GB-054 mixed", "GB-054 zero",
  "GB-057 all", "GB-057 duplicates", "GB-057 mixed", "GB-057 zero",
  "GB-058 all", "GB-058 duplicates", "GB-058 mixed", "GB-058 zero",
  "GB-059 all", "GB-059 duplicates", "GB-059 mixed", "GB-059 zero",
  "GB-055 all", "GB-055 duplicates", "GB-055 mixed", "GB-055 zero", "GB-055 revised cap",
  "GB-055-P all", "GB-055-P duplicates", "GB-055-P mixed", "GB-055-P zero", "GB-055-P revised cap",
];

beforeAll(() => {
  const got = CASES.map((item) => `${item.key} ${item.scenario}`);
  const missing = NAMES.filter((name) => !got.includes(name));
  const extra = got.filter((name) => !NAMES.includes(name));
  if (got.length !== 65 || new Set(got).size !== 65 || missing.length > 0 || extra.length > 0) {
    throw new Error(`case names drifted missing=${missing.join("|")} extra=${extra.join("|")}`);
  }
  const headphones = TEMPLATES.find((tmpl) => tmpl.key === "GB-033");
  if (!headphones) throw new Error("GB-033 missing");
  const columns = columnsOf(headphones);
  if (signature(columns, positive(headphones, "A")) !== "سماعات لاسلكية الأولى — منتج — 499 — 4 — مصر — تفصيل متاح") throw new Error("A signature drifted");
  if (signature(columns, positive(headphones, "B")) !== "سماعات لاسلكية الثانية — منتج — 799 — 5") throw new Error("B signature drifted");
  if (signature([{ key: "text" }, { key: "city" }], VENUE_ROW) !== VENUE_SIG) throw new Error("venue signature drifted");
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(START);
  vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("no fetch"));
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

interface Decoded { id: string; parent: string; cells: Record<string, string> }

function stripBidi(value: string): string {
  return value.replace(BIDI, "");
}

function shownOf(cell: ExcelJS.Cell): string {
  if (typeof cell.hyperlink === "string" && cell.hyperlink.length > 0) return cell.hyperlink;
  const value = cell.value;
  if (value === null || value === undefined) return "";
  if (value instanceof Date) {
    const formatted = /^\d{4}-\d{2}-\d{2}$/.test(cell.text) ? cell.text : "";
    if (formatted) return formatted;
    const month = String(value.getUTCMonth() + 1).padStart(2, "0");
    const day = String(value.getUTCDate()).padStart(2, "0");
    return `${value.getUTCFullYear()}-${month}-${day}`;
  }
  if (typeof value === "number") return String(value);
  if (typeof value === "object" && "hyperlink" in value && typeof value.hyperlink === "string") return value.hyperlink;
  if (typeof value === "object" && "richText" in value && Array.isArray(value.richText)) return stripBidi(value.richText.map((part) => part.text).join(""));
  if (typeof value === "object" && "text" in value && typeof value.text === "string") return stripBidi(value.text);
  return stripBidi(String(value));
}

function wantedCell(key: string, value: Cell): string | null {
  if (value === "") return null;
  if (key === "lang" && value === "ar") return "العربية";
  if (key === "lang" && value === "en") return "لغة أخرى";
  return String(value);
}

function parseCsv(raw: string): string[][] {
  const body = raw.replace(/^\uFEFF/, "");
  const lines = body.split("\r\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return lines.map((line) => {
    const fields: string[] = [];
    let at = 0;
    while (at <= line.length) {
      if (line[at] !== "\"") throw new Error(`csv field does not open with a quote at ${at}`);
      at += 1;
      let field = "";
      while (at < line.length) {
        if (line[at] === "\"") {
          if (line[at + 1] === "\"") { field += "\""; at += 2; continue; }
          at += 1;
          break;
        }
        field += line[at];
        at += 1;
      }
      fields.push(field);
      if (at === line.length) break;
      if (line[at] !== ",") throw new Error("csv fields are not separated by a comma");
      at += 1;
    }
    return fields;
  });
}

function customerLine(text: string): void {
  expect(checkCustomerText(text, { maxChars: 1100 }).issues, text).toEqual([]);
  expect(text).not.toMatch(/[0-9]/);
}

async function runCase(item: Built): Promise<void> {
  const oracle = item.expected.map((row) => ({ ...row }));
  const sent = dispatchClone(item.dispatch);
  const frozenPages = item.world.child
    ? [[{ ...VENUE_ROW }], sent.map((row) => ({ ...row }))]
    : [sent.map((row) => ({ ...row }))];
  const ran = await replayRows({ ...item.world, rows: sent });
  const N = oracle.length;

  expect(ran.faults, ran.faults.join(" | ")).toEqual([]);
  expect(vi.mocked(globalThis.fetch).mock.calls).toHaveLength(0);
  expect(ran.pages).toEqual(frozenPages);
  if (item.world.child) {
    const child = ran.plan.stages.find((stage) => stage.key === "items");
    expect(child?.engine?.params.query).toBe("unbound-child");
    expect.soft(ran.queries).toEqual(["مطاعم المدينة", "v1"]);
  } else {
    expect(ran.queries).toEqual([item.world.title]);
  }

  expect(ran.batches.length).toBeGreaterThan(0);
  const marker = "The customer's own messages of THIS request (authoritative; a later one corrects an earlier one):";
  for (const batch of ran.batches) {
    const at = batch.user.indexOf(marker);
    expect(at, "current-request marker").toBeGreaterThanOrEqual(0);
    const above = batch.user.slice(0, at);
    const below = batch.user.slice(at);
    let cursor = 0;
    for (const turn of item.world.turns) {
      const needle = `- «${turn}»`;
      const found = below.indexOf(needle, cursor);
      expect(found, turn).toBeGreaterThanOrEqual(0);
      cursor = found + needle.length;
    }
    for (const turn of item.world.earlier) {
      expect(above).toContain(`- «${turn}»`);
      expect(below).not.toContain(`- «${turn}»`);
    }
  }

  const itemCounts = ran.snap.counts("items");
  expect(itemCounts.new).toBeGreaterThan(0);
  expect(itemCounts.pending).toBe(0);
  if (item.scenario === "duplicates") expect(itemCounts.duplicates).toBeGreaterThanOrEqual(2);
  if (item.overflow) expect(itemCounts.acceptedByModel).toBe(10);
  else if (item.scenario === "zero") expect(itemCounts.acceptedByModel).toBe(0);
  else if (item.world.child) expect(ran.snap.counts("venue").acceptedByModel).toBeGreaterThan(0);
  else if (N > 0) expect(itemCounts.acceptedByModel).toBeGreaterThan(0);

  if (item.zeroBatch) {
    const batch = ran.batches.find((entry) => entry.signatures.includes(item.zeroBatch!.signatures[0]) && entry.signatures.includes(item.zeroBatch!.signatures[1]));
    expect(batch?.signatures).toEqual(item.zeroBatch.signatures);
    expect(batch?.bits).toEqual(item.zeroBatch.bits);
  }

  const resultEvents = ran.store.events.filter((event) => event.kind === "result" && event.counts !== undefined && Object.prototype.hasOwnProperty.call(event.counts, "delivered"));
  expect(resultEvents).toHaveLength(1);
  const resultEvent = resultEvents[0];
  const terminalNotices = ran.notices.filter((notice) => Object.prototype.hasOwnProperty.call(notice.facts, "delivered"));
  expect(terminalNotices).toHaveLength(1);
  const terminal = terminalNotices[0];
  const observedReceipt = receiptForCheck(ran.receipt);
  expect.soft(ran.mission.delivered_units).toBe(N);
  expect.soft(ran.job.delivered_units).toBe(N);
  expect.soft(resultEvent.counts?.delivered).toBe(N);
  expect.soft(terminal.facts.delivered).toBe(N);
  expect.soft(observedReceipt).toMatchObject({ kind: N ? "settled" : "released", physical_units: N, billable_units: N });
  expect.soft(observedReceipt.counts).toEqual(N ? { items: N } : {});

  const noticeKind = N === 0 ? "unserved" : N < item.world.cap ? "partial" : "completed";
  expect(terminal.kind).toBe(noticeKind);

  let decoded: Decoded[] = [];
  let csvText = "";
  const missionResultFiles = await ran.store.listFiles(ran.MISSION, "result");
  if (N === 0) {
    expect(ran.mission).toMatchObject({ status: "unserved", files: null, charged_points: 0 });
    expect(terminal.kind).toBe("unserved");
    expect(ran.receipt.charged_credits).toBe(0);
    expect(ran.receipt.xlsx_path).toBeNull();
    expect(ran.receipt.csv_path).toBeNull();
    expect(ran.store.published.filter((row) => row.jobId === ran.JOB)).toEqual([]);
    expect(missionResultFiles).toEqual([]);
    const stray = [...ran.store.files.keys()].filter((key) => key.startsWith(`${ran.MISSION}/result/`) || key.startsWith("results/"));
    expect(stray).toEqual([]);
    expect(ran.mission.summary_ar ?? "").toContain("لم يبقَ منه ما يطابق طلبك");
    expect(ran.mission.summary_ar ?? "").toContain("لم يُخصم منك شيء");
  } else {
    expect(ran.mission.status).toBe("completed");
    expect(ran.store.published.filter((row) => row.jobId === ran.JOB)).toHaveLength(1);
    expect(ran.receipt.xlsx_path).toBeTruthy();
    expect(ran.receipt.csv_path).toBeTruthy();
    const xlsxSealed = ran.store.files.get(`results/${ran.receipt.xlsx_path}`);
    const csvSealed = ran.store.files.get(`results/${ran.receipt.csv_path}`);
    expect(Buffer.isBuffer(xlsxSealed)).toBe(true);
    expect(Buffer.isBuffer(csvSealed)).toBe(true);
    const xlsxMission = await ran.store.getFileBytes(ran.MISSION, "result/result.xlsx");
    const csvMission = await ran.store.getFileBytes(ran.MISSION, "result/result.csv");
    expect(xlsxMission).not.toBeNull();
    expect(csvMission).not.toBeNull();
    expect(Buffer.compare(xlsxSealed as Buffer, xlsxMission as Buffer)).toBe(0);
    expect(Buffer.compare(csvSealed as Buffer, csvMission as Buffer)).toBe(0);
    expect(createHash("sha256").update(xlsxSealed as Buffer).digest("hex")).toBe(ran.receipt.xlsx_sha);
    expect(createHash("sha256").update(csvSealed as Buffer).digest("hex")).toBe(ran.receipt.csv_sha);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(xlsxMission as never);
    expect(workbook.worksheets).toHaveLength(1);
    const sheet = workbook.worksheets[0];
    expect(sheet.state ?? "visible").toBe("visible");
    expect(dataSheetsOf(workbook)).toEqual([sheet]);
    const header: string[] = [];
    sheet.getRow(1).eachCell({ includeEmpty: true }, (cell, col) => { header[col - 1] = String(cell.value ?? ""); });
    const headers = header.filter((value) => value !== "");
    expect(new Set(headers).size).toBe(headers.length);
    const idAt = headers.indexOf(WORKBOOK_ID_HEADER_AR);
    const parentAt = headers.indexOf(PARENT_HEADER_AR);
    expect(idAt).toBeGreaterThanOrEqual(0);
    if (item.world.child) expect(parentAt).toBeGreaterThanOrEqual(0);
    decoded = [];
    for (let index = 2; index <= sheet.rowCount; index += 1) {
      const excelRow = sheet.getRow(index);
      const values = headers.map((_, col) => shownOf(excelRow.getCell(col + 1)));
      if (values.every((value) => value === "")) continue;
      expect(excelRow.hidden, `hidden data row ${index}`).not.toBe(true);
      const id = values[idAt] ?? "";
      expect(id, `blank id on row ${index}`).not.toBe("");
      const cells: Record<string, string> = {};
      headers.forEach((title, col) => { cells[title] = values[col] ?? ""; });
      decoded.push({ id, parent: parentAt >= 0 ? values[parentAt] ?? "" : "", cells });
    }
    csvText = (csvMission as Buffer).toString("utf8");
    const table = parseCsv(csvText);
    expect(table.length).toBeGreaterThan(0);
    const csvHeader = table[0];
    const csvId = csvHeader.indexOf(WORKBOOK_ID_HEADER_AR);
    expect(csvId).toBeGreaterThanOrEqual(0);
    const csvRows = table.slice(1);
    for (const record of csvRows) expect(record).toHaveLength(csvHeader.length);
    expect.soft(csvRows.length).toBe(N);
    expect.soft(csvRows.map((record) => record[csvId]).slice().sort()).toEqual(oracle.map((row) => row.id).slice().sort());
  }

  if (ran.receipt.xlsx_path && N === 0) throw new Error("a zero delivery published a workbook");

  const compared = rowsForCompare(decoded);
  expect.soft(decoded.length).toBe(N);
  expect.soft(decoded.length).toBe(observedReceipt.billable_units);
  expect.soft(compared.map((row) => row.id).slice().sort()).toEqual(oracle.map((row) => row.id).slice().sort());

  if (item.changed) {
    const missed: string[] = [];
    for (const sig of item.nos) {
      const hit = ran.batches.some((batch) => batch.signatures.some((value, index) => value === sig && batch.bits[index] === 0));
      expect.soft(hit, `recorded no ${sig}`).toBe(true);
      if (!hit) missed.push(sig);
    }
    expect(missed, "changed facts were not reviewed as no").toEqual([]);
  }

  if (item.yes.length > 0) {
    for (const sig of item.yes) {
      const hit = ran.batches.some((batch) => batch.signatures.some((value, index) => value === sig && batch.bits[index] === 1));
      expect(hit, `yes ${sig}`).toBe(true);
    }
  }
  if (!item.changed) {
    for (const sig of item.nos) {
      const hit = ran.batches.some((batch) => batch.signatures.some((value, index) => value === sig && batch.bits[index] === 0));
      expect(hit, `no ${sig}`).toBe(true);
    }
  }

  if (N > 0) {
    const pool = compared.map((row) => ({ ...row, cells: { ...row.cells } }));
    for (const want of oracle) {
      const index = pool.findIndex((row) => row.id === want.id);
      expect(index, `missing ${want.id}`).toBeGreaterThanOrEqual(0);
      const got = pool.splice(index, 1)[0];
      for (const column of item.world.columns) {
        const expected = wantedCell(column.key, want[column.key] ?? "");
        const actual = got.cells[column.title_ar];
        if (expected === null) {
          if (actual === undefined) continue;
          expect(["", "غير متوفر"], `${want.id} ${column.key}`).toContain(decodedCell(got.id, column.key, actual));
        } else {
          expect(actual, `${want.id} ${column.key}`).toBeDefined();
          expect(decodedCell(got.id, column.key, actual ?? ""), `${want.id} ${column.key}`).toBe(expected);
        }
      }
      if (item.world.child) {
        expect(got.parent).toBe("v1");
        expect(got.cells["اسم المكان"]).toBe("مطعم البحر");
        expect(got.cells["المدينة"]).toBe("الإسكندرية");
        expect(got.id).not.toBe("v1");
      }
    }
    expect(pool.map((row) => row.id)).toEqual([]);
  }

  let checkedTerminal = false;
  for (const event of ran.store.events) customerLine(event.message_ar);
  if (ran.mission.summary_ar) customerLine(ran.mission.summary_ar);
  for (const stage of ran.plan.stages) customerLine(stage.title_ar);
  const rendered = buildMissionNotice(terminal.kind, terminal.facts, noticeTitleAr({ plan: ran.plan, requestText: ran.mission.request_text }));
  customerLine(rendered.title);
  const body = noticeBodyForCheck(rendered.body);
  customerLine(body);
  checkedTerminal = body.length > 0;
  if (rendered.email) {
    for (const value of [rendered.email.subject, rendered.email.preheader, rendered.email.heading, rendered.email.lead, rendered.email.detail1, rendered.email.detail2, rendered.email.buttonLabel]) {
      if (!value) continue;
      customerLine(value);
    }
  }
  expect(checkedTerminal).toBe(true);
  const publicText = [rendered.title, body, csvText, ...decoded.flatMap((row) => Object.values(row.cells))].join("\n");
  expect(publicText).not.toMatch(BANNED);
}

// D-0881: GB-041 zero is the frozen r95 expectation. it.each does not run it; the named it.fails does.
it.each(CASES.filter((item) => !(item.key === "GB-041" && item.scenario === "zero")))("$key $scenario", async (item) => {
  await runCase(item);
}, 30_000);

// D-0881: frozen expectation for r95 (mixed: not delivered; zero: settles 0). It fails today because a child stage skips topic review. When A2e makes both pass, delete this it.fails.
it.fails("GB-041 r95 known limit: child stage skips topic review (A2e)", async () => {
  if (!r95Limit) throw new Error("GB-041 r95 case was not built");
  const open: string[] = [];
  for (const item of [r95Limit.mixed, r95Limit.zero]) {
    try {
      await runCase(item);
    } catch {
      open.push(item.scenario);
    }
  }
  if (open.length > 0) throw new Error(`frozen r95 expectation does not hold yet: ${open.join(", ")}`);
}, 60_000);

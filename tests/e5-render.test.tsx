import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import IntentPage from "../src/components/seo/IntentPage";
import { INTENT_PAGES, intentByPath, type IntentPage as IntentPageData } from "../src/lib/intentPages";
import { intentSeoMeta } from "../src/lib/seoMetadata";
import { checkCustomerText } from "../src/lib/agentMission/text";
import { formatAr } from "../src/lib/arabicDigits";

/**
 * E5 buying-intent pages — the render layer (PR-C, DT-20261220-sec-seo-audit).
 *
 * Every expectation here is transcribed INDEPENDENTLY from the approved copy (COPY.md r4, Megz D-0758 + D-0761) and the
 * build plan (BUILD-PLAN §C), not from the component: the component is rendered to real server markup, the markup is
 * parsed, and the order, the headings, the visible text, the links, the injected points and the structured data are
 * compared to the copy. The points are INJECTED by the test (the component never reads the calculator), so a page with a
 * missing or invalid price fails, and the fixed copy is proved to stay fixed when only the prices change.
 *
 * The three gaps the G2 review left for this PR are folded in: (1) the fixture file itself is scanned for a literal point
 * amount, with the positive sample assembled at runtime; (2) every section's ordered contents and the exactly-one price
 * slot per page are pinned, with a distinct injected value; (3) the guide links are compared as exact ordered
 * label/target pairs.
 */

type JsdomInstance = { window: { document: Document; close(): void } };
const loadDom = (html: string): JsdomInstance => {
  const req = createRequire(import.meta.url);
  const { JSDOM } = req("jsdom") as { JSDOM: new (html: string) => JsdomInstance };
  return new JSDOM(html);
};
const norm = (value: string | null | undefined) => (value ?? "").replace(/\s+/g, " ").trim();

const HOME = "ديجر";
const CTA_HEADING = "جاهز تبدأ؟";
const CTA_BUTTON = "ابدأ طلبك";
const CTA_LINE = "مفيش أي خصم قبل موافقتك.";
const FIELD_NOTE = "كل حقل بيظهر بس لو كان موجود فعلًا في المصدر، ومفيش عمود فاضي في الملف.";
const DEMO_NOTE = "ده مثال توضيحي. خطتك وسعرك الفعلي بيظهروا لك قبل ما توافق.";
const PAYMENT_LINE = "سعر طلبك الفعلي والحجز المؤقت بيظهروا في خطة طلبك قبل الموافقة، وتدفع فقط مقابل ما وصلك.";
const HONESTY_NOTE = "لو الحقل مش موجود في المصدر، مش بنكتبه.";
const COLLECT_ANSWER = "لأ. بنجمع ما هو متاح علنًا، وبتختار القطاع والمكان والعدد في طلبك، وبتشوف الخطة وسعرها قبل ما توافق.";
const Q_FILES = "إيه الملفات اللي بوصلها؟";
const A_FILES = "ملف إكسل واحد منظم، أو ملف مفصول بفواصل، وفيه الأعمدة اللي اتوصفت فوق.";
const Q_PRICE = "السعر بيتحسب إزاي؟";
const A_PRICE = "السعر تقديري بيظهر قبل الموافقة، والسعر النهائي لطلبك بيظهر في خطتك، وتدفع فقط مقابل ما وصلك.";
const Q_GAPS = "وإيه اللي ممكن يطلع ناقص؟";
const A_GAPS = "لو المصدر مش فيه حقل بنحطه، مش بنكتبه. ولو وصل أقل مما طلبت، الفرق يرجع لمحفظتك.";
const LEADS_NAV = "عملاء محتملين من قوائم الشركات";

const questions = (place: string) => [
  { heading: `هل بتجمع كل الشركات في ${place}؟`, text: COLLECT_ANSWER },
  { heading: Q_FILES, text: A_FILES },
  { heading: Q_PRICE, text: A_PRICE },
  { heading: Q_GAPS, text: A_GAPS },
];

const P = {
  home: "/",
  hub: "/data/egypt-companies",
  s1: "/data/egypt-contractors",
  s2: "/data/cairo-restaurants",
  s3: "/data/egypt-real-estate",
  s4: "/data/egypt-textile-manufacturers",
  s5: "/data/egypt-marketing-agencies",
  leads: "/use-cases/b2b-leads",
  g2: "/guides/workbook-or-csv",
  g4: "/guides/company-or-contact",
  about: "/about",
  pricing: "/pricing",
  calculator: "/calculator",
  services: "/services",
  help: "/help",
  terms: "/legal/terms",
  privacy: "/legal/privacy",
  contact: "/contact",
  companies: "/services/companies",
  sales: "/for/sales-teams",
  agencies: "/for/marketing-agencies",
  places: "/services/google",
  people: "/services/people",
} as const;

const L = {
  pricing: "الأسعار",
  calculator: "حاسبة التكلفة",
  services: "خدماتنا",
  help: "مركز المساعدة",
  terms: "الشروط والأحكام",
  privacy: "سياسة الخصوصية",
  contact: "تواصل",
  companies: "خدمات البحث عن الشركات",
  sales: "قوائم لفرق المبيعات",
  agencies: "وكالات التسويق",
  places: "بحث عن الأماكن",
  people: "بيانات المسؤول",
} as const;

const H1 = {
  hub: "بيانات شركات في مصر",
  s1: "شركات المقاولات في مصر",
  s2: "مطاعم في القاهرة",
  s3: "شركات العقارات في مصر",
  s4: "شركات النسيج في مصر",
  s5: "وكالات التسويق في مصر",
  leads: "عملاء محتملين من قوائم الشركات في مصر",
  g2: "ملف إكسل ولا ملف مفصول بفواصل: أيهم يناسب تحليلك",
  g4: "شركات ولا بيانات تواصل: إيه الأول اللي تطلبه في طلبك؟",
  about: "من نحن",
} as const;

const HUBLINE = {
  s1: "شركات المقاولات في مصر: الاسم ونشاط البناء والموقع والمدينة",
  s2: "مطاعم القاهرة: العنوان ورابط الخريطة والهاتف والتقييم",
  s3: "شركات العقارات في مصر: النشاط والموقع وعنوان الشركة",
  s4: "شركات النسيج في مصر: النشاط والموقع والوصف",
  s5: "وكالات التسويق في مصر: النشاط والموقع والهاتف",
} as const;

/** The approved records, transcribed from the copy: the table order, the H1 and the intent line. */
const APPROVED = [
  { path: P.hub, kind: "hub", h1: H1.hub, intent: "شركات في مصر بالقطاع والمدينة: الاسم والنشاط والتواصل" },
  { path: P.s1, kind: "sector", h1: H1.s1, intent: "شركات المقاولات: الاسم ونشاط البناء والموقع والمدينة" },
  { path: P.s2, kind: "sector", h1: H1.s2, intent: "مطاعم القاهرة: العنوان ورابط الخريطة والهاتف" },
  { path: P.s3, kind: "sector", h1: H1.s3, intent: "شركات العقارات: النشاط والموقع وعنوان الشركة" },
  { path: P.s4, kind: "sector", h1: H1.s4, intent: "شركات النسيج: النشاط والموقع والوصف" },
  { path: P.s5, kind: "sector", h1: H1.s5, intent: "وكالات التسويق: النشاط والموقع والهاتف" },
  { path: P.leads, kind: "leads", h1: H1.leads, intent: "من قائمة شركات إلى قائمة اتصالات: جهات التواصل المتاحة" },
  { path: P.g2, kind: "guide", h1: H1.g2, intent: H1.g2 },
  { path: P.g4, kind: "guide", h1: H1.g4, intent: H1.g4 },
  { path: P.about, kind: "about", h1: H1.about, intent: "منصة عربية لجمع البيانات المتاحة علنًا في ملفات منظمة" },
] as const;

/** The section order of the DOM per family, after the two moves the wireframes ask for (R375–492). */
const ORDER: Record<string, string[]> = {
  [P.hub]: ["intro", "sectors", "fields", "example", "price", "limits", "questions", "cta"],
  [P.s1]: ["intro", "fields", "price", "example", "limits", "questions", "siblings", "cta"],
  [P.s2]: ["intro", "fields", "price", "example", "limits", "questions", "siblings", "cta"],
  [P.s3]: ["intro", "fields", "price", "example", "limits", "questions", "siblings", "cta"],
  [P.s4]: ["intro", "fields", "price", "example", "limits", "questions", "siblings", "cta"],
  [P.s5]: ["intro", "fields", "price", "example", "limits", "questions", "siblings", "cta"],
  [P.leads]: ["intro", "deliverables", "how-to-order", "example", "who", "limits", "cta"],
  [P.g2]: ["intro", "lines", "limits", "cta"],
  [P.g4]: ["intro", "lines", "limits", "cta"],
  [P.about]: ["what", "sources", "coverage", "price", "legal", "contact", "cta"],
};

/** The breadcrumb of a sector: the place in the middle, the editorial sector title in front of the page. */
const SECTOR_CRUMB: Record<string, { place: string; title: string }> = {
  [P.s1]: { place: "مصر", title: "شركات المقاولات" },
  [P.s2]: { place: "القاهرة", title: "مطاعم" },
  [P.s3]: { place: "مصر", title: "شركات العقارات" },
  [P.s4]: { place: "مصر", title: "شركات النسيج" },
  [P.s5]: { place: "مصر", title: "وكالات التسويق" },
};

/** The heading of a section the generic tables do not carry: the family list and the CTA. */
const FAMILY_HEADING = "قطاعات تانية";

type ExpItem = { heading?: string; text?: string; slot?: boolean };
type ExpSection = { id: string; heading?: string; paragraphs: string[]; items: ExpItem[] };

function sectorSections(opts: { intro: string; fields: string; example: string[]; limits: string[]; place: string }): ExpSection[] {
  return [
    { id: "intro", paragraphs: [opts.intro], items: [] },
    { id: "fields", heading: "اللي بتستلمه", paragraphs: [opts.fields, FIELD_NOTE], items: [] },
    { id: "price", heading: "السعر التقريبي", paragraphs: [], items: [{ slot: true }, { text: PAYMENT_LINE }] },
    { id: "example", heading: "مثال على طلب", paragraphs: opts.example, items: [] },
    { id: "limits", heading: "حدود التغطية", paragraphs: opts.limits, items: [] },
    { id: "questions", heading: "أسئلة سريعة", paragraphs: [], items: questions(opts.place) },
  ];
}

const HUB_SECTIONS: ExpSection[] = [
  { id: "intro", paragraphs: ["تبحث عن شركات في مصر؟ اكتب طلبك بالعربية كما تقوله لزميل، وتظهر لك خطة وسعرها قبل الموافقة."], items: [] },
  {
    id: "fields",
    heading: "اللي بتستلمه",
    paragraphs: [
      "اسم الشركة، ومجال النشاط، والموقع الإلكتروني، والمدينة أو العنوان، والهاتف التجاري المنشور.",
      FIELD_NOTE,
      "تختار الشركة بنشاطها والفرع بمكانه.",
    ],
    items: [],
  },
  {
    id: "example",
    heading: "مثال على طلب",
    paragraphs: [
      "عايز ١٠ شركات مقاولات في مصر",
      "المنصة: بحث عن شركات",
      "الموضوع: مقاولات في مصر",
      "العدد: حتى ١٠ شركات",
      "ملف إكسل واحد: اسم الشركة، ومجال النشاط، والموقع الإلكتروني، والمدينة أو العنوان، والهاتف التجاري المنشور.",
      DEMO_NOTE,
    ],
    items: [],
  },
  { id: "price", heading: "السعر التقريبي", paragraphs: [], items: [{ slot: true }, { text: PAYMENT_LINE }] },
  {
    id: "limits",
    heading: "حدود التغطية",
    paragraphs: ["مش بنضمن سجل وطني كامل ولا قائمة أرقام مضمونة ولا إجمالي عدد الشركات.", HONESTY_NOTE],
    items: [],
  },
  { id: "questions", heading: "أسئلة سريعة", paragraphs: [], items: questions("مصر") },
];

const S1_SECTIONS = sectorSections({
  intro: "تبحث عن شركات المقاولات في مصر؟ اكتب طلبك بالعربية كما تقوله لزميل، وتظهر لك خطة وسعرها قبل الموافقة.",
  fields: "اسم الشركة، ونشاط البناء، والموقع الإلكتروني، والمدينة لو اتوفرت.",
  example: [
    "عايز ٥٠ شركة مقاولات في مصر",
    "المنصة: بحث عن شركات",
    "الموضوع: مقاولات في مصر",
    "العدد: حتى ٥٠ شركة",
    "ملف إكسل واحد: اسم الشركة، ونشاط البناء، والموقع الإلكتروني، والمدينة لو اتوفرت.",
    DEMO_NOTE,
  ],
  limits: [
    "بنفرّق بين المقاول ومورّد الخامات والمطوّر من النشاط والوصف، ولو النشاط مش واضح بيسيبه مفتوح.",
    "مش بنذكر عقود أو تراخيص أو درجات ترخيص أو قوائم مشاريع.",
    "مش بنضمن سجل وطني كامل ولا قائمة أرقام مضمونة ولا إجمالي عدد الشركات.",
    HONESTY_NOTE,
  ],
  place: "مصر",
});

const S2_SECTIONS = sectorSections({
  intro: "تبحث عن مطاعم في القاهرة؟ اكتب طلبك بالعربية كما تقوله لزميل، وتظهر لك خطة وسعرها قبل الموافقة.",
  fields: "اسم المكان، والعنوان، ورابط الخريطة، والهاتف المنشور، والتقييم مع عدد التقييمات.",
  example: [
    "عايز ١٠ مطاعم في القاهرة",
    "المنصة: بحث عن الأماكن",
    "الموضوع: مطاعم في القاهرة",
    "العدد: حتى ١٠ أماكن",
    "ملف إكسل واحد: اسم المكان، والعنوان، ورابط الخريطة، والهاتف المنشور، والتقييم مع عدد التقييمات.",
    DEMO_NOTE,
  ],
  limits: [
    "بنفرّق بين الفروع بالعنوان ورابط الخريطة، وقد يكون أكتر من فرع لنشاط واحد.",
    "التقييم بيتكتب مع عدد التقييمات عشان يبان سياقه.",
    "مش بنذكر قائمة مالكين ولا منيوهات ولا نصوص مراجعات ولا عدد فروع كامل.",
    HONESTY_NOTE,
  ],
  place: "القاهرة",
});

const S3_SECTIONS = sectorSections({
  intro: "تبحث عن شركات العقارات في مصر؟ اكتب طلبك بالعربية كما تقوله لزميل، وتظهر لك خطة وسعرها قبل الموافقة.",
  fields: "اسم الشركة، ومجال النشاط، والموقع الإلكتروني، وعنوان الشركة لو اتوفر.",
  example: [
    "عايز ٢٠ شركة عقارات في مصر",
    "المنصة: بحث عن شركات",
    "الموضوع: عقارات في مصر",
    "العدد: حتى ٢٠ شركة",
    "ملف إكسل واحد: اسم الشركة، ومجال النشاط، والموقع الإلكتروني، وعنوان الشركة لو اتوفر.",
    DEMO_NOTE,
  ],
  limits: [
    "بنفرّق بين الوسيط والمطوّر من النشاط، ولو الدور مش واضح بيسيبه مفتوح.",
    "العنوان اللي مع الشركة عنوان الشركة نفسه، مش عنوان عقار.",
    "مش بندرج قوائم عقارات ولا أسعار وحدات ولا جهات اتصال بالمشترين.",
    HONESTY_NOTE,
  ],
  place: "مصر",
});

const S4_SECTIONS = sectorSections({
  intro: "تبحث عن شركات النسيج في مصر؟ اكتب طلبك بالعربية كما تقوله لزميل، وتظهر لك خطة وسعرها قبل الموافقة.",
  fields: "اسم الشركة، ومجال النشاط، والموقع الإلكتروني، ووصف أو عنوان الشركة لو اتوفر.",
  example: [
    "عايز ٢٥ شركة نسيج في مصر",
    "المنصة: بحث عن شركات",
    "الموضوع: نسيج في مصر",
    "العدد: حتى ٢٥ شركة",
    "ملف إكسل واحد: اسم الشركة، ومجال النشاط، والموقع الإلكتروني، ووصف الشركة أو عنوانها لو اتوفر.",
    DEMO_NOTE,
  ],
  limits: [
    "بنفرّق بين تصنيع النسيج وبيع الملابس من النشاط.",
    "عنوان الشركة ما يثبتش إن المصنع نفسه في العنوان ده.",
    "مش بنعمل حصر للمصانع ولا طاقة إنتاج ولا حجم إنتاج.",
    HONESTY_NOTE,
  ],
  place: "مصر",
});

const S5_SECTIONS = sectorSections({
  intro: "تبحث عن وكالات التسويق في مصر؟ اكتب طلبك بالعربية كما تقوله لزميل، وتظهر لك خطة وسعرها قبل الموافقة.",
  fields: "اسم الوكالة، ومجال النشاط، والموقع الإلكتروني، والهاتف التجاري المنشور لو موجود.",
  example: [
    "عايز ١٥ وكالة تسويق في مصر",
    "المنصة: بحث عن شركات",
    "الموضوع: وكالات تسويق في مصر",
    "العدد: حتى ١٥ وكالة",
    "ملف إكسل واحد: اسم الوكالة، ومجال النشاط، والموقع الإلكتروني، والهاتف التجاري المنشور لو موجود.",
    DEMO_NOTE,
  ],
  limits: [
    "بنفرّق بين وكالة التسويق واللي شغّال إنتاج بس، من وصف الخدمات.",
    "مش بنذكر قائمة عملاء ولا عقود ولا أداء حملات ولا أسماء موظفين.",
    "الصفحة دي بتلاقي وكالات، وصفحة «وكالات التسويق» على الموقع بتخدم من هو بيشتغل في المجال.",
    HONESTY_NOTE,
  ],
  place: "مصر",
});

const LEADS_SECTIONS: ExpSection[] = [
  {
    id: "intro",
    paragraphs: ["عندك قطاع في بالك؟ بنطلع لك قائمة شركات فيه، ومع كل اسم بتفضل بيانات التواصل المتاحة فيه: الهاتف التجاري، والموقع الإلكتروني، والعنوان."],
    items: [],
  },
  {
    id: "deliverables",
    heading: "إيه اللي بتستلمه",
    paragraphs: ["كل رقم هنا من مصادر متاحة علنًا، وأي حقل مش موجود مش بنكتبه."],
    items: [
      { text: "شركات البرمجيات في مصر، وهما قطاع مدعوم في البحث." },
      { text: "الاسم والنشاط والموقع الإلكتروني، والهاتف التجاري أو العنوان لو متاح." },
      { slot: true },
    ],
  },
  {
    id: "how-to-order",
    heading: "إزاي تطلبها",
    paragraphs: [],
    items: [
      { heading: "اطلب", text: "اكتب طلبك بالعربية: القطاع، والمكان، والعدد." },
      { heading: "راجع الخطة والسعر", text: "تظهر لك خطة قابلة للتعديل وسعرها بالنقاط." },
      { heading: "استلم ملفك", text: "ملف إكسل أو ملف مفصول بفواصل، منظم جاهز للاتصال." },
    ],
  },
  {
    id: "example",
    heading: "مثال على طلب",
    paragraphs: [
      "عايز ٣٠ شركة برمجيات في مصر",
      "المنصة: بحث عن شركات",
      "الموضوع: برمجيات في مصر",
      "العدد: حتى ٣٠ شركة",
      "ملف إكسل واحد: اسم الشركة، ومجال النشاط، والموقع الإلكتروني، والهاتف التجاري أو العنوان لو اتوفر.",
      DEMO_NOTE,
    ],
    items: [],
  },
  {
    id: "who",
    heading: "مين بيفيدك",
    paragraphs: [
      "فرق المبيعات: قائمة حسابات في قطاع محدد تبدأ منها.",
      "وكالات التسويق: أسماء شركات في قطاع عميلك، مع ما يتوفر من بيانات تواصلها.",
      "الباحثون: عيّنة منظمة من سوق أو قطاع.",
    ],
    items: [],
  },
  {
    id: "limits",
    heading: "حدود الكلام",
    paragraphs: [
      "مش بنجمع بيانات شخصية إلا لما تكون متاحة علنًا في المصدر، وأي حقل مش موجود مش بنكتبه.",
      "مش بنضمن وجود مشتري ولا موافقة ولا رد ولا مسؤول في كل شركة.",
      "بيانات التواصل الإضافية، زي اسم المسؤول وبيانات عمله، مش في السعر الأساسي وبتتسع في خطة منفصلة.",
      "لو الطلب الأساسي مش كافي، اطلب التاني في طلب لوحده وبيتسع على حدة.",
      "وسعر طلبك الفعلي والحجز المؤقت بيظهروا في خطة طلبك قبل الموافقة.",
    ],
    items: [],
  },
];

const G2_SECTIONS: ExpSection[] = [
  {
    id: "intro",
    paragraphs: ["ملف إكسل ولا ملف مفصول بفواصل: الفرق في طريقة الفتح والفلترة والربط بالأنظمة، وبنفس البيانات، وأمثلة من مطاعم القاهرة بأرقامها."],
    items: [],
  },
  {
    id: "lines",
    paragraphs: [],
    items: [
      { text: "الملف الإكسل: جدول بأعمدة وصفوف مرتبة، بتفتحه وتفلتره على طول." },
      { text: "الملف المفصول بفواصل: نفس البيانات في سطور وأعمدة، مناسب لو بتربطه بنظام تاني." },
      { slot: true },
    ],
  },
  { id: "limits", paragraphs: ["مش بنقول إن كل برنامج بيفتح الملفين بنفس الشكل، ولا بنحدد حجم الملف مقدمًا."], items: [] },
];

const G4_SECTIONS: ExpSection[] = [
  {
    id: "intro",
    paragraphs: ["شركات ولا بيانات تواصل: الفرق بين طلب بيانات الشركة وطلب بيانات المسؤول في الشركة، وأيهما تطلب الأول، وأيهما بيحتاج خطة منفصلة."],
    items: [],
  },
  {
    id: "lines",
    paragraphs: [],
    items: [
      { text: "بيانات الشركة: الاسم والنشاط والموقع الإلكتروني والهاتف التجاري المنشور لو موجود." },
      { text: "بيانات المسؤول: الاسم الوظيفي وبيانات عمله، وممكن تتضاف في نفس الملف لو اتطلبت." },
      { slot: true },
    ],
  },
  { id: "limits", paragraphs: ["مفيش توفير تلقائي لو طلبت الاتنين، لأن كل جزء بيتسعّر لوحده."], items: [] },
];

const ABOUT_SECTIONS: ExpSection[] = [
  { id: "what", heading: "إيه اللي بنعمله", paragraphs: ["نجمع البيانات المتاحة علنًا من مصادر مفتوحة، ونجهّزها في ملفات منظمة، ونديك السعر والحجز المؤقت في خطة طلبك قبل ما توافق."], items: [] },
  { id: "sources", heading: "البيانات منين", paragraphs: ["من المصادر المتاحة علنًا. البيانات الشخصية بنجمعها بس لما تكون متاحة علنًا في المصدر، وأي حقل مش موجود في المصدر مش بنكتبه."], items: [] },
  {
    id: "coverage",
    heading: "التغطية",
    paragraphs: [
      "مصر، والقاهرة منفردة.",
      "المقاولات، والمطاعم، والعقارات، وتصنيع النسيج، ووكالات التسويق، وشركات البرمجيات.",
      "بحث عن شركات بقطاع ومكان، وبحث عن الأماكن بخريطة ورقم منشور.",
    ],
    items: [{ slot: true }],
  },
  { id: "price", heading: "السعر والشفافية", paragraphs: ["السعر تقديري بيظهر قبل الموافقة، وتدفع فقط مقابل ما وصلك، وأي مبلغ مش مستخدم بيعود لمحفظتك."], items: [] },
  { id: "legal", heading: "الهوية القانونية", paragraphs: ["تُضاف بيانات الشركة القانونية بعد اعتمادها رسميًا.", "أي بيانات قانونية عن الشركة أو التواصل الرسمي هتبقى هنا أول ما تتأكد."], items: [] },
  { id: "contact", heading: "تواصل", paragraphs: ["عندك سؤال أو ملاحظة؟ اكتب لنا من صفحة التواصل، وهنرد عليك على بريدك الإلكتروني."], items: [] },
];

const GENERIC: Record<string, ExpSection[]> = {
  [P.hub]: HUB_SECTIONS,
  [P.s1]: S1_SECTIONS,
  [P.s2]: S2_SECTIONS,
  [P.s3]: S3_SECTIONS,
  [P.s4]: S4_SECTIONS,
  [P.s5]: S5_SECTIONS,
  [P.leads]: LEADS_SECTIONS,
  [P.g2]: G2_SECTIONS,
  [P.g4]: G4_SECTIONS,
  [P.about]: ABOUT_SECTIONS,
};

/** The two standard links the copy puts under the price of the hub and the sectors (R81, R117): the same destinations
 * repeat in the CTA, because the copy allows one destination in two navigation blocks (BUILD-PLAN R71). */
const PRICE_CARD_PAIR: [string, string][] = [
  [L.pricing, P.pricing],
  [L.calculator, P.calculator],
];

/** The exact ordered label/target pairs of every link in the page, from the copy's destinations. */
const PAIRS: Record<string, [string, string][]> = {
  [P.hub]: [
    [HOME, P.home],
    [H1.hub, P.hub],
    [HUBLINE.s1, P.s1],
    [HUBLINE.s2, P.s2],
    [HUBLINE.s3, P.s3],
    [HUBLINE.s4, P.s4],
    [HUBLINE.s5, P.s5],
    ...PRICE_CARD_PAIR,
    [LEADS_NAV, P.leads],
    [L.companies, P.companies],
    [L.sales, P.sales],
    [H1.g2, P.g2],
    [H1.g4, P.g4],
    [CTA_BUTTON, "/register"],
    [L.pricing, P.pricing],
    [L.calculator, P.calculator],
    [L.services, P.services],
    [L.help, P.help],
  ],
  [P.s1]: [
    [HOME, P.home],
    ["مصر", P.hub],
    ["شركات المقاولات", P.s1],
    ...PRICE_CARD_PAIR,
    [H1.hub, P.hub],
    [H1.s2, P.s2],
    [H1.s3, P.s3],
    [H1.s4, P.s4],
    [H1.s5, P.s5],
    [L.companies, P.companies],
    [L.sales, P.sales],
    [CTA_BUTTON, "/register"],
    [L.pricing, P.pricing],
    [L.calculator, P.calculator],
    [L.services, P.services],
    [L.help, P.help],
  ],
  [P.s2]: [
    [HOME, P.home],
    ["القاهرة", P.hub],
    ["مطاعم", P.s2],
    ...PRICE_CARD_PAIR,
    [H1.hub, P.hub],
    [H1.s1, P.s1],
    [H1.s3, P.s3],
    [H1.s4, P.s4],
    [H1.s5, P.s5],
    [L.places, P.places],
    [L.agencies, P.agencies],
    [H1.g2, P.g2],
    [CTA_BUTTON, "/register"],
    [L.pricing, P.pricing],
    [L.calculator, P.calculator],
    [L.services, P.services],
    [L.help, P.help],
  ],
  [P.s3]: [
    [HOME, P.home],
    ["مصر", P.hub],
    ["شركات العقارات", P.s3],
    ...PRICE_CARD_PAIR,
    [H1.hub, P.hub],
    [H1.s1, P.s1],
    [H1.s2, P.s2],
    [H1.s4, P.s4],
    [H1.s5, P.s5],
    [L.companies, P.companies],
    [LEADS_NAV, P.leads],
    [CTA_BUTTON, "/register"],
    [L.pricing, P.pricing],
    [L.calculator, P.calculator],
    [L.services, P.services],
    [L.help, P.help],
  ],
  [P.s4]: [
    [HOME, P.home],
    ["مصر", P.hub],
    ["شركات النسيج", P.s4],
    ...PRICE_CARD_PAIR,
    [H1.hub, P.hub],
    [H1.s1, P.s1],
    [H1.s2, P.s2],
    [H1.s3, P.s3],
    [H1.s5, P.s5],
    [L.companies, P.companies],
    [L.sales, P.sales],
    [CTA_BUTTON, "/register"],
    [L.pricing, P.pricing],
    [L.calculator, P.calculator],
    [L.services, P.services],
    [L.help, P.help],
  ],
  [P.s5]: [
    [HOME, P.home],
    ["مصر", P.hub],
    ["وكالات التسويق", P.s5],
    ...PRICE_CARD_PAIR,
    [H1.hub, P.hub],
    [H1.s1, P.s1],
    [H1.s2, P.s2],
    [H1.s3, P.s3],
    [H1.s4, P.s4],
    [L.companies, P.companies],
    [L.agencies, P.agencies],
    [H1.g4, P.g4],
    [CTA_BUTTON, "/register"],
    [L.pricing, P.pricing],
    [L.calculator, P.calculator],
    [L.services, P.services],
    [L.help, P.help],
  ],
  [P.leads]: [
    [HOME, P.home],
    [H1.leads, P.leads],
    [H1.hub, P.hub],
    [H1.s5, P.s5],
    [L.sales, P.sales],
    [L.companies, P.companies],
    [H1.g2, P.g2],
    [H1.g4, P.g4],
    [CTA_BUTTON, "/register"],
    [L.pricing, P.pricing],
    [L.calculator, P.calculator],
    [L.help, P.help],
  ],
  [P.g2]: [
    [HOME, P.home],
    [H1.g2, P.g2],
    [H1.hub, P.hub],
    [H1.s2, P.s2],
    [L.places, P.places],
    [L.help, P.help],
    [H1.g4, P.g4],
    [L.services, P.services],
    [L.pricing, P.pricing],
    [L.calculator, P.calculator],
    [CTA_BUTTON, "/register"],
    [L.pricing, P.pricing],
    [L.calculator, P.calculator],
    [L.help, P.help],
  ],
  [P.g4]: [
    [HOME, P.home],
    [H1.g4, P.g4],
    [H1.s5, P.s5],
    [LEADS_NAV, P.leads],
    [L.companies, P.companies],
    [L.people, P.people],
    [H1.g2, P.g2],
    [L.services, P.services],
    [L.pricing, P.pricing],
    [L.calculator, P.calculator],
    [CTA_BUTTON, "/register"],
    [L.pricing, P.pricing],
    [L.calculator, P.calculator],
    [L.help, P.help],
  ],
  [P.about]: [
    [HOME, P.home],
    [H1.about, P.about],
    [L.calculator, P.calculator],
    [H1.hub, P.hub],
    [L.contact, P.contact],
    [L.terms, P.terms],
    [L.privacy, P.privacy],
    [L.services, P.services],
    [L.pricing, P.pricing],
    [CTA_BUTTON, "/register"],
    [L.pricing, P.pricing],
    [L.services, P.services],
    [L.help, P.help],
    [L.terms, P.terms],
    [L.privacy, P.privacy],
  ],
};

/** The synthetic points the test injects. The five sector rows are distinct, so copying one to all summaries fails. */
const POINTS_A: Record<string, number> = {
  [P.hub]: 121,
  [P.s1]: 319,
  [P.s2]: 78,
  [P.s3]: 171,
  [P.s4]: 196,
  [P.s5]: 146,
  [P.leads]: 221,
  [P.g2]: 84,
  [P.g4]: 250,
  [P.about]: 310,
};
/** The same ten pages with different prices only, one of them a grouped four-digit number. */
const POINTS_B: Record<string, number> = {
  [P.hub]: 900,
  [P.s1]: 1234,
  [P.s2]: 80,
  [P.s3]: 172,
  [P.s4]: 197,
  [P.s5]: 147,
  [P.leads]: 222,
  [P.g2]: 85,
  [P.g4]: 900,
  [P.about]: 900,
};

const renderPage = (page: IntentPageData, points: Record<string, number>) =>
  renderToStaticMarkup(createElement(IntentPage, { page, pointsByPath: new Map(Object.entries(points)) }));

const withDom = <T,>(html: string, run: (doc: Document) => T): T => {
  const dom = loadDom(html);
  try {
    return run(dom.window.document);
  } finally {
    dom.window.close();
  }
};

const sentenceOf = (path: string, points: Record<string, number>) => {
  const page = intentByPath(path)!;
  return `${page.example.priceBefore}${formatAr(points[path])}${page.example.priceAfter}`;
};

describe("E5 render · the shell and the heading levels", () => {
  it.each(APPROVED)("$path renders one RTL Arabic main, one H1 and the intent H2", (approved) => {
    const page = intentByPath(approved.path)!;
    const html = renderPage(page, POINTS_A);
    withDom(html, (doc) => {
      const main = doc.querySelectorAll("main");
      expect(main).toHaveLength(1);
      expect(main[0].getAttribute("dir")).toBe("rtl");
      expect(main[0].getAttribute("lang")).toBe("ar");
      const h1 = doc.querySelectorAll("h1");
      expect(h1).toHaveLength(1);
      expect(norm(h1[0].textContent)).toBe(approved.h1);
      const header = doc.querySelector("header");
      expect(norm(header?.querySelector("h2")?.textContent)).toBe(approved.intent);
    });
  });
});

describe("E5 render · the section order and the headings", () => {
  it.each(APPROVED)("$path renders its sections in the wireframe order", (approved) => {
    const page = intentByPath(approved.path)!;
    const html = renderPage(page, POINTS_A);
    const ids = withDom(html, (doc) =>
      Array.from(doc.querySelectorAll("main [data-section]")).map((el) => el.getAttribute("data-section")),
    );
    expect(ids).toEqual(ORDER[approved.path]);
  });

  it.each(APPROVED)("$path gives every section its approved heading", (approved) => {
    const page = intentByPath(approved.path)!;
    const html = renderPage(page, POINTS_A);
    const generic = new Map(GENERIC[approved.path].map((section) => [section.id, section.heading ?? ""]));
    withDom(html, (doc) => {
      for (const section of Array.from(doc.querySelectorAll("main [data-section]"))) {
        const id = section.getAttribute("data-section")!;
        const expected =
          id === "cta" ? CTA_HEADING : id === "sectors" || id === "siblings" ? FAMILY_HEADING : generic.get(id) ?? "";
        const heading = section.querySelector(":scope > h2");
        expect(norm(heading?.textContent) ?? "", `${approved.path} · ${id}`).toBe(expected);
      }
    });
  });
});

describe("E5 render · the ordered contents of every section", () => {
  it.each(APPROVED)("$path keeps every section's paragraphs and items in order", (approved) => {
    const page = intentByPath(approved.path)!;
    const html = renderPage(page, POINTS_A);
    const expected = GENERIC[approved.path];
    withDom(html, (doc) => {
      for (const section of expected) {
        const node = doc.querySelector(`main [data-section="${section.id}"]`)!;
        expect(node, `${approved.path} · ${section.id}`).not.toBeNull();
        const paragraphs = Array.from(node.querySelectorAll(":scope > p:not([data-item])")).map((p) => norm(p.textContent));
        expect(paragraphs, `${approved.path} · ${section.id} · paragraphs`).toEqual(section.paragraphs);
        const items = Array.from(node.querySelectorAll("[data-item]")).map((el) => {
          if (el.getAttribute("data-slot") === "true") return { slot: true } as ExpItem;
          const h3 = el.querySelector("h3");
          const p = el.querySelector("p");
          if (h3) return { heading: norm(h3.textContent), text: p ? norm(p.textContent) : undefined } as ExpItem;
          return { text: norm(el.textContent) } as ExpItem;
        });
        expect(items, `${approved.path} · ${section.id} · items`).toEqual(section.items);
      }
    });
  });

  it("renders the CTA block of the nine pages with the shared line, and About without it", () => {
    for (const approved of APPROVED) {
      const page = intentByPath(approved.path)!;
      const html = renderPage(page, POINTS_A);
      withDom(html, (doc) => {
        const cta = doc.querySelector('main [data-section="cta"]')!;
        expect(norm(cta.querySelector("h2")?.textContent), approved.path).toBe(CTA_HEADING);
        const button = cta.querySelector("a")!;
        expect(norm(button.textContent), approved.path).toBe(CTA_BUTTON);
        expect(button.getAttribute("href"), approved.path).toBe("/register");
        const paragraphs = Array.from(cta.querySelectorAll(":scope > p")).map((p) => norm(p.textContent));
        expect(paragraphs, approved.path).toEqual(approved.path === P.about ? [] : [CTA_LINE]);
      });
    }
  });
});

describe("E5 render · the injected points", () => {
  it.each(APPROVED)("$path renders exactly one price slot, in its expected section", (approved) => {
    const page = intentByPath(approved.path)!;
    const html = renderPage(page, POINTS_B);
    withDom(html, (doc) => {
      const slots = doc.querySelectorAll('main [data-testid="intent-points"]');
      expect(slots, approved.path).toHaveLength(1);
      const section = slots[0].closest("[data-section]")!;
      const expectedSection =
        approved.path === P.leads ? "deliverables" : approved.path === P.about ? "coverage" : approved.path === P.g2 || approved.path === P.g4 ? "lines" : "price";
      expect(section.getAttribute("data-section"), approved.path).toBe(expectedSection);
      expect(norm(slots[0].textContent), approved.path).toBe(sentenceOf(approved.path, POINTS_B));
    });
  });

  it("shows the five sector rows on the hub with their own distinct summaries", () => {
    const html = renderPage(intentByPath(P.hub)!, POINTS_A);
    const sentences = withDom(html, (doc) =>
      Array.from(doc.querySelectorAll('main [data-testid="intent-sector-price"]')).map((el) => norm(el.textContent)),
    );
    const sectorPaths = [P.s1, P.s2, P.s3, P.s4, P.s5];
    expect(sentences).toEqual(sectorPaths.map((path) => sentenceOf(path, POINTS_A)));
    expect(new Set(sentences).size).toBe(5);
  });

  it("renders a grouped four-digit amount with the Arabic thousands separator", () => {
    const html = renderPage(intentByPath(P.s1)!, POINTS_B);
    expect(html).toContain(formatAr(1234));
    expect(formatAr(1234)).toBe("١٬٢٣٤");
  });

  it("changes only the prices when the injected map changes", () => {
    const sentences = [...Object.keys(POINTS_A), ...Object.keys(POINTS_B)].flatMap((path) => [
      sentenceOf(path, POINTS_A),
      sentenceOf(path, POINTS_B),
    ]);
    const strip = (html: string) => sentences.reduce((out, sentence) => out.split(sentence).join("«PRICE»"), html);
    for (const approved of APPROVED) {
      const page = intentByPath(approved.path)!;
      const before = strip(renderPage(page, POINTS_A));
      const after = strip(renderPage(page, POINTS_B));
      expect(after, approved.path).toBe(before);
    }
  });

  it("keeps the metadata free of any price", () => {
    for (const approved of APPROVED) {
      const page = intentByPath(approved.path)!;
      const meta = intentSeoMeta(page);
      for (const value of [POINTS_A[approved.path], POINTS_B[approved.path]]) {
        expect(meta.title).not.toContain(formatAr(value));
        expect(meta.description ?? "").not.toContain(formatAr(value));
      }
    }
  });

  it("fails the render for a missing or invalid points value", () => {
    const page = intentByPath(P.hub)!;
    expect(() => renderPage(page, {})).toThrow(/no points/);
    for (const bad of [0, -5, 1.5, Number.NaN]) {
      const map = { ...POINTS_A, [P.hub]: bad };
      expect(() => renderPage(page, map), String(bad)).toThrow(/invalid points/);
    }
  });
});

describe("E5 render · the links", () => {
  it.each(APPROVED)("$path renders the copy's ordered label/target pairs", (approved) => {
    const page = intentByPath(approved.path)!;
    const html = renderPage(page, POINTS_A);
    const pairs = withDom(html, (doc) =>
      Array.from(doc.querySelectorAll("main a")).map(
        (a) => [norm(a.textContent), a.getAttribute("href") ?? ""] as [string, string],
      ),
    );
    expect(pairs).toEqual(PAIRS[approved.path]);
  });

  it("sends every start button to the registration", () => {
    for (const approved of APPROVED) {
      const page = intentByPath(approved.path)!;
      const html = renderPage(page, POINTS_A);
      withDom(html, (doc) => {
        const button = doc.querySelector('main [data-section="cta"] a')!;
        expect(button.getAttribute("href"), approved.path).toBe("/register");
      });
    }
  });
});

describe("E5 render · the structured data", () => {
  const extract = (html: string) =>
    withDom(html, (doc) => {
      const scripts = Array.from(doc.querySelectorAll('script[type="application/ld+json"]'));
      expect(scripts).toHaveLength(1);
      const raw = scripts[0].textContent ?? "";
      return { raw, parsed: JSON.parse(raw) as { "@context": string; "@graph": Record<string, unknown>[] } };
    });

  it.each(APPROVED)("$path emits one graph with exactly the breadcrumbs and the page node", (approved) => {
    const page = intentByPath(approved.path)!;
    const html = renderPage(page, POINTS_A);
    const { raw, parsed } = extract(html);
    expect(parsed["@context"]).toBe("https://schema.org");
    expect(parsed["@graph"]).toHaveLength(2);

    const url = `https://diger.tech${approved.path}`;
    const crumbItems =
      approved.kind === "sector"
        ? [
            { "@type": "ListItem", position: 1, name: HOME, item: "https://diger.tech/" },
            { "@type": "ListItem", position: 2, name: SECTOR_CRUMB[approved.path].place, item: "https://diger.tech" + P.hub },
            { "@type": "ListItem", position: 3, name: SECTOR_CRUMB[approved.path].title, item: url },
          ]
        : [
            { "@type": "ListItem", position: 1, name: HOME, item: "https://diger.tech/" },
            { "@type": "ListItem", position: 2, name: approved.h1, item: url },
          ];
    expect(parsed["@graph"][0]).toEqual({ "@type": "BreadcrumbList", itemListElement: crumbItems });

    const expectedNode =
      approved.kind === "hub"
        ? { "@type": "CollectionPage", name: approved.h1, url, description: page.description }
        : approved.kind === "sector" || approved.kind === "leads"
          ? { "@type": "Service", name: approved.h1, url, description: page.description }
          : approved.kind === "guide"
            ? { "@type": "Article", headline: approved.h1, url, description: page.description }
            : { "@type": "AboutPage", name: approved.h1, url, description: page.description };
    expect(parsed["@graph"][1]).toEqual(expectedNode);
    expect(raw).not.toContain(formatAr(POINTS_A[approved.path]));
  });

  it("escapes a hostile string instead of closing the script", () => {
    const hub = intentByPath(P.hub)!;
    const hostile: IntentPageData = {
      ...hub,
      h1: '<b>عنوان</b>',
      description: 'اقتباس </script><script>alert("x")</script>',
    };
    const html = renderPage(hostile, POINTS_A);
    expect(html).not.toContain("</script><script>");
    expect(html.split("</script").length - 1).toBe(1);
    const { parsed } = extract(html);
    expect(parsed["@graph"]).toHaveLength(2);
    expect((parsed["@graph"][1] as Record<string, unknown>).description).toBe(hostile.description);
  });
});

describe("E5 render · the language guard", () => {
  it.each(APPROVED)("$path shows only customer Arabic, with the text unchanged", (approved) => {
    const page = intentByPath(approved.path)!;
    const html = renderPage(page, POINTS_A);
    const phrases = withDom(html, (doc) =>
      Array.from(doc.querySelectorAll("main *"))
        .filter((el) => el.children.length === 0 && el.tagName !== "SCRIPT" && el.tagName !== "STYLE")
        .map((el) => norm(el.textContent))
        .filter((text) => /[\u0600-\u06FF]/.test(text)),
    );
    for (const phrase of phrases) {
      const result = checkCustomerText(phrase);
      expect(result.issues, `${approved.path}: ${phrase}`).toEqual([]);
      expect(result.text, `${approved.path}: ${phrase}`).toBe(phrase);
    }
  });

  it.each(APPROVED)("$path keeps its accessible labels and graph fields clean too", (approved) => {
    const page = intentByPath(approved.path)!;
    const html = renderPage(page, POINTS_A);
    withDom(html, (doc) => {
      const labels = Array.from(doc.querySelectorAll("main [aria-label]")).map((el) => el.getAttribute("aria-label")!);
      expect(labels.length, approved.path).toBeGreaterThan(0);
      const graph = (
        JSON.parse(doc.querySelector('script[type="application/ld+json"]')?.textContent ?? "{}") as {
          "@graph": Record<string, unknown>[];
        }
      )["@graph"];
      const fields = graph
        .flatMap((node) => [node.name, node.headline, node.description])
        .filter((value): value is string => typeof value === "string");
      for (const value of [...labels, ...fields]) {
        const result = checkCustomerText(value);
        expect(result.issues, `${approved.path}: ${value}`).toEqual([]);
        expect(result.text, `${approved.path}: ${value}`).toBe(value);
      }
    });
  });
});

describe("E5 render · the fixture itself", () => {
  const SOURCE = readFileSync(new URL(import.meta.url), "utf8");
  const ARABIC_DIGITS = ["٠", "١", "٢", "٣", "٤", "٥", "٦", "٧", "٨", "٩"];
  const arabicNumber = (value: number) =>
    String(value)
      .split("")
      .map((digit) => ARABIC_DIGITS[Number(digit)])
      .join("");
  const POINT_AMOUNT = /[0-9٠-٩][0-9٠-٩٬,.\s]*نقطة/;

  it("writes no literal point amount, proved on a sample assembled at runtime", () => {
    expect(POINT_AMOUNT.test(`سعر تقريبي: من حوالي ${arabicNumber(1234)} نقطة`)).toBe(true);
    expect(POINT_AMOUNT.test("سعر تقريبي: من حوالي")).toBe(false);
    expect(POINT_AMOUNT.test(SOURCE)).toBe(false);
  });
});

describe("E5 render · the registry is the ten frozen records", () => {
  it("renders every record of the module", () => {
    expect(INTENT_PAGES.map((page) => page.path)).toEqual(APPROVED.map((approved) => approved.path));
  });
});

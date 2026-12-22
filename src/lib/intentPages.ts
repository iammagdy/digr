/**
 * E5 buying-intent pages — the frozen page data (PR-B, DT-20261220-sec-seo-audit).
 *
 * Every visible string here is transcribed from the approved copy (COPY.md r4, Megz D-0758 + D-0761). The module holds
 * DATA only: no route, no page, no middleware, no public path, no calculator, no admin or catalog import. A later PR
 * renders it; a later PR still binds the points numbers at build time.
 *
 * Two rules shape the shape of a record:
 *
 * 1. **No point amount is written here.** The only number a customer reads next to a price is the example quantity
 *    («حتى ١٠ شركات»). The points number itself is a build-time calculator result, so the sentence around it is stored
 *    as two immutable fragments (`priceBefore` / `priceAfter`) with a slot in the middle. The grammar around the slot
 *    (and the «نقطة» word) never changes; only the number does.
 * 2. **No runtime linguistic parsing.** The sector title and the place are stored as separate copy fields, exactly as
 *    the plan requires, and every composed sentence is written out literally.
 *
 * The titles are the RAW titles: the brand suffix (« — ديجر») is added once by the root title template, never here.
 */

export type IntentPageKind = "hub" | "sector" | "leads" | "guide" | "about";

/** The calculator row an example belongs to. `companies` is the companies row, `places` is the places row. */
export type IntentExampleRow = "companies" | "places";

export interface IntentExample {
  /** The calculator row this page's example belongs to. */
  row: IntentExampleRow;
  /** The Arabic-Indic quantity of the example (the customer-facing count, never a price). */
  count: string;
  /** The immutable text before the points slot. */
  priceBefore: string;
  /** The immutable text after the points slot. */
  priceAfter: string;
}

/** One visible sub-block: a question with its answer, a card, a step, or the price slot. */
export interface IntentItem {
  /** The visible sub-heading (the question, the card title, the step name). */
  heading?: string;
  /** The visible body. Empty when the item is the price slot. */
  text?: string;
  /** True when this item shows the example's price sentence instead of `text`. */
  priceSlot?: boolean;
}

/** One visible section of a page, in the order the customer reads it. */
export interface IntentSection {
  /** A stable id for the section (not shown to the customer). */
  id: string;
  /** The visible heading of the section (H2). Empty for the intro. */
  heading?: string;
  /** The visible body lines of the section. */
  paragraphs: readonly string[];
  /** The visible sub-blocks of the section. */
  items: readonly IntentItem[];
  /** The paths of the sector records this section summarizes (the hub's sector list). */
  sectorRefs: readonly string[];
}

export type IntentLinkContext = "nav" | "cta" | "example";

export interface IntentLink {
  /** The visible label. Empty when the label comes from the referenced sector record. */
  label?: string;
  /** The real destination. Never a dummy anchor. */
  href: string;
  /** The path of the sector record that owns this link's label. */
  sectorRef?: string;
  /** Where the link sits on the page. */
  context?: IntentLinkContext;
}

export interface IntentPage {
  /** The canonical path of the page. */
  path: string;
  /** What the page is. */
  kind: IntentPageKind;
  /** The raw title, without the brand suffix. */
  title: string;
  /** The meta description, verbatim. */
  description: string;
  /** The H1, the search phrase itself. */
  h1: string;
  /** The H2 intent line: the object plus the fields, in the customer's words. */
  intent: string;
  /** The visible line this sector shows on the hub. Empty outside the sector pages. */
  hubLine: string;
  /** The editorial sector title. Empty outside the sector pages. */
  sectorTitle: string;
  /** The place. Empty outside the sector pages. */
  place: string;
  /** The body sections, in the order the customer reads them. */
  sections: readonly IntentSection[];
  /** Every real destination of the page, with its label. */
  links: readonly IntentLink[];
  /** The worked example of the page. */
  example: IntentExample;
}

// ------------------------------------------------------------------------------------------------------ the shared copy

/** The four shared lines, byte for byte, on every sector page (copy r4, section 3.1). */
const SECTOR_FIELD_NOTE = "كل حقل بيظهر بس لو كان موجود فعلًا في المصدر، ومفيش عمود فاضي في الملف.";
const SECTOR_DEMO_NOTE = "ده مثال توضيحي. خطتك وسعرك الفعلي بيظهروا لك قبل ما توافق.";
const SECTOR_PAYMENT_LINE =
  "سعر طلبك الفعلي والحجز المؤقت بيظهروا في خطة طلبك قبل الموافقة، وتدفع فقط مقابل ما وصلك.";
const SECTOR_HONESTY_NOTE = "لو الحقل مش موجود في المصدر، مش بنكتبه.";

/** The shared CTA block, byte for byte (copy r4, section 3.1). */
const CTA_HEADING = "جاهز تبدأ؟";
const CTA_BUTTON = "ابدأ طلبك";
const CTA_LINE = "مفيش أي خصم قبل موافقتك.";

/** The shared four questions, same on the hub and the five sectors (copy r4, section 3.1). */
const FAQ_COLLECT = "هل بتجمع كل الشركات في {place}؟";
const FAQ_COLLECT_ANSWER =
  "لأ. بنجمع ما هو متاح علنًا، وبتختار القطاع والمكان والعدد في طلبك، وبتشوف الخطة وسعرها قبل ما توافق.";
const FAQ_FILES = "إيه الملفات اللي بوصلها؟";
const FAQ_FILES_ANSWER = "ملف إكسل واحد منظم، أو ملف مفصول بفواصل، وفيه الأعمدة اللي اتوصفت فوق.";
const FAQ_PRICE = "السعر بيتحسب إزاي؟";
const FAQ_PRICE_ANSWER =
  "السعر تقديري بيظهر قبل الموافقة، والسعر النهائي لطلبك بيظهر في خطتك، وتدفع فقط مقابل ما وصلك.";
const FAQ_GAPS = "وإيه اللي ممكن يطلع ناقص؟";
const FAQ_GAPS_ANSWER = "لو المصدر مش فيه حقل بنحطه، مش بنكتبه. ولو وصل أقل مما طلبت، الفرق يرجع لمحفظتك.";

/** The standard destinations and their labels (copy r4, lines 134, 309 and the guide furniture). */
const LINK_PRICING = { label: "الأسعار", href: "/pricing" };
const LINK_CALCULATOR = { label: "حاسبة التكلفة", href: "/calculator" };
const LINK_SERVICES = { label: "خدماتنا", href: "/services" };
const LINK_HELP = { label: "مركز المساعدة", href: "/help" };
const LINK_TERMS = { label: "الشروط والأحكام", href: "/legal/terms" };
const LINK_PRIVACY = { label: "سياسة الخصوصية", href: "/legal/privacy" };
const LINK_CONTACT = { label: "تواصل", href: "/contact" };
const LINK_COMPANIES = { label: "خدمات البحث عن الشركات", href: "/services/companies" };
const LINK_SALES = { label: "قوائم لفرق المبيعات", href: "/for/sales-teams" };
const LINK_AGENCIES_AUDIENCE = { label: "وكالات التسويق", href: "/for/marketing-agencies" };
const LINK_PLACES = { label: "بحث عن الأماكن", href: "/services/google" };
const LINK_PEOPLE = { label: "بيانات المسؤول", href: "/services/people" };

const PATH_HUB = "/data/egypt-companies";
const PATH_S1 = "/data/egypt-contractors";
const PATH_S2 = "/data/cairo-restaurants";
const PATH_S3 = "/data/egypt-real-estate";
const PATH_S4 = "/data/egypt-textile-manufacturers";
const PATH_S5 = "/data/egypt-marketing-agencies";
const PATH_LEADS = "/use-cases/b2b-leads";
const PATH_G2 = "/guides/workbook-or-csv";
const PATH_G4 = "/guides/company-or-contact";
const PATH_ABOUT = "/about";

const TITLE_HUB = "بيانات شركات في مصر: الاسم والنشاط والتواصل";
const TITLE_S1 = "شركات المقاولات في مصر: الاسم والنشاط والموقع";
const TITLE_S2 = "مطاعم القاهرة: العنوان والهاتف والتقييم";
const TITLE_S3 = "شركات العقارات في مصر: النشاط والموقع والعنوان";
const TITLE_S4 = "شركات النسيج في مصر: النشاط والموقع والوصف";
const TITLE_S5 = "وكالات التسويق في مصر: النشاط والموقع والهاتف";
const TITLE_LEADS = "عملاء محتملين من قوائم الشركات في مصر";
const TITLE_G2 = "ملف إكسل ولا ملف مفصول بفواصل: أيهم يناسب تحليلك";
const TITLE_G4 = "شركات ولا بيانات تواصل: إيه الأول اللي تطلبه في طلبك؟";
const TITLE_ABOUT = "من نحن";

const H1_HUB = "بيانات شركات في مصر";
const H1_S1 = "شركات المقاولات في مصر";
const H1_S2 = "مطاعم في القاهرة";
const H1_S3 = "شركات العقارات في مصر";
const H1_S4 = "شركات النسيج في مصر";
const H1_S5 = "وكالات التسويق في مصر";
const H1_LEADS = "عملاء محتملين من قوائم الشركات في مصر";
const H1_G2 = "ملف إكسل ولا ملف مفصول بفواصل: أيهم يناسب تحليلك";
const H1_G4 = "شركات ولا بيانات تواصل: إيه الأول اللي تطلبه في طلبك؟";
const H1_ABOUT = "من نحن";

/** The four questions of a page, with the place filled in literally (never parsed at runtime). */
function questions(place: string): readonly IntentItem[] {
  return [
    { heading: FAQ_COLLECT.replace("{place}", place), text: FAQ_COLLECT_ANSWER },
    { heading: FAQ_FILES, text: FAQ_FILES_ANSWER },
    { heading: FAQ_PRICE, text: FAQ_PRICE_ANSWER },
    { heading: FAQ_GAPS, text: FAQ_GAPS_ANSWER },
  ];
}

/** The price section of the hub and the sectors: the price slot, then the payment line. */
function priceSection(): IntentSection {
  return {
    id: "price",
    heading: "السعر التقريبي",
    paragraphs: [],
    items: [{ priceSlot: true }, { text: SECTOR_PAYMENT_LINE }],
    sectorRefs: [],
  };
}

// ------------------------------------------------------------------------------------------------------ the records

const HUB: IntentPage = {
  path: PATH_HUB,
  kind: "hub",
  title: TITLE_HUB,
  description:
    "قوائم شركات في مصر بالقطاع والمدينة: الاسم والنشاط والموقع الإلكتروني والهاتف المنشور، وتختار الشركة بنشاطها، بس مفيش ضمان لقائمة كاملة.",
  h1: H1_HUB,
  intent: "شركات في مصر بالقطاع والمدينة: الاسم والنشاط والتواصل",
  hubLine: "",
  sectorTitle: "",
  place: "",
  sections: [
    {
      id: "intro",
      paragraphs: [
        "تبحث عن شركات في مصر؟ اكتب طلبك بالعربية كما تقوله لزميل، وتظهر لك خطة وسعرها قبل الموافقة.",
      ],
      items: [],
      sectorRefs: [],
    },
    {
      id: "fields",
      heading: "اللي بتستلمه",
      paragraphs: [
        "اسم الشركة، ومجال النشاط، والموقع الإلكتروني، والمدينة أو العنوان، والهاتف التجاري المنشور.",
        SECTOR_FIELD_NOTE,
        "تختار الشركة بنشاطها والفرع بمكانه.",
      ],
      items: [],
      sectorRefs: [],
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
        SECTOR_DEMO_NOTE,
      ],
      items: [],
      sectorRefs: [],
    },
    priceSection(),
    {
      id: "limits",
      heading: "حدود التغطية",
      paragraphs: [
        "مش بنضمن سجل وطني كامل ولا قائمة أرقام مضمونة ولا إجمالي عدد الشركات.",
        SECTOR_HONESTY_NOTE,
      ],
      items: [],
      sectorRefs: [],
    },
    {
      id: "questions",
      heading: "أسئلة سريعة",
      paragraphs: [],
      items: questions("مصر"),
      sectorRefs: [],
    },
    {
      id: "sectors",
      heading: "قطاعات تانية",
      paragraphs: [],
      items: [],
      sectorRefs: [PATH_S1, PATH_S2, PATH_S3, PATH_S4, PATH_S5],
    },
    {
      id: "cta",
      heading: CTA_HEADING,
      paragraphs: [CTA_LINE],
      items: [{ text: CTA_BUTTON }],
      sectorRefs: [],
    },
  ],
  links: [
    { href: PATH_S1, sectorRef: PATH_S1, context: "nav" },
    { href: PATH_S2, sectorRef: PATH_S2, context: "nav" },
    { href: PATH_S3, sectorRef: PATH_S3, context: "nav" },
    { href: PATH_S4, sectorRef: PATH_S4, context: "nav" },
    { href: PATH_S5, sectorRef: PATH_S5, context: "nav" },
    { label: "عملاء محتملين من قوائم الشركات", href: PATH_LEADS, context: "nav" },
    { ...LINK_COMPANIES, context: "nav" },
    { ...LINK_SALES, context: "nav" },
    { label: H1_G2, href: PATH_G2, context: "nav" },
    { label: H1_G4, href: PATH_G4, context: "nav" },
    { ...LINK_PRICING, context: "cta" },
    { ...LINK_CALCULATOR, context: "cta" },
    { ...LINK_SERVICES, context: "cta" },
    { ...LINK_HELP, context: "cta" },
  ],
  example: {
    row: "companies",
    count: "١٠",
    priceBefore: "سعر تقريبي: من حوالي ",
    priceAfter: " نقطة",
  },
};

const S1: IntentPage = {
  path: PATH_S1,
  kind: "sector",
  title: TITLE_S1,
  description:
    "شركات المقاولات في مصر: الاسم ونشاط البناء والموقع الإلكتروني والمدينة لو اتوفرت، وبتفرق بين المقاول ومورّد الخامات من النشاط والوصف.",
  h1: H1_S1,
  intent: "شركات المقاولات: الاسم ونشاط البناء والموقع والمدينة",
  hubLine: "شركات المقاولات في مصر: الاسم ونشاط البناء والموقع والمدينة",
  sectorTitle: "شركات المقاولات",
  place: "مصر",
  sections: [
    {
      id: "intro",
      paragraphs: [
        "تبحث عن شركات المقاولات في مصر؟ اكتب طلبك بالعربية كما تقوله لزميل، وتظهر لك خطة وسعرها قبل الموافقة.",
      ],
      items: [],
      sectorRefs: [],
    },
    {
      id: "fields",
      heading: "اللي بتستلمه",
      paragraphs: [
        "اسم الشركة، ونشاط البناء، والموقع الإلكتروني، والمدينة لو اتوفرت.",
        SECTOR_FIELD_NOTE,
      ],
      items: [],
      sectorRefs: [],
    },
    {
      id: "example",
      heading: "مثال على طلب",
      paragraphs: [
        "عايز ٥٠ شركة مقاولات في مصر",
        "المنصة: بحث عن شركات",
        "الموضوع: مقاولات في مصر",
        "العدد: حتى ٥٠ شركة",
        "ملف إكسل واحد: اسم الشركة، ونشاط البناء، والموقع الإلكتروني، والمدينة لو اتوفرت.",
        SECTOR_DEMO_NOTE,
      ],
      items: [],
      sectorRefs: [],
    },
    priceSection(),
    {
      id: "limits",
      heading: "حدود التغطية",
      paragraphs: [
        "بنفرّق بين المقاول ومورّد الخامات والمطوّر من النشاط والوصف، ولو النشاط مش واضح بيسيبه مفتوح.",
        "مش بنذكر عقود أو تراخيص أو درجات ترخيص أو قوائم مشاريع.",
        "مش بنضمن سجل وطني كامل ولا قائمة أرقام مضمونة ولا إجمالي عدد الشركات.",
        SECTOR_HONESTY_NOTE,
      ],
      items: [],
      sectorRefs: [],
    },
    {
      id: "questions",
      heading: "أسئلة سريعة",
      paragraphs: [],
      items: questions("مصر"),
      sectorRefs: [],
    },
    {
      id: "siblings",
      heading: "قطاعات تانية",
      paragraphs: [],
      items: [],
      sectorRefs: [],
    },
    {
      id: "cta",
      heading: CTA_HEADING,
      paragraphs: [CTA_LINE],
      items: [{ text: CTA_BUTTON }],
      sectorRefs: [],
    },
  ],
  links: [
    { label: H1_HUB, href: PATH_HUB, context: "nav" },
    { label: H1_S2, href: PATH_S2, context: "nav" },
    { label: H1_S3, href: PATH_S3, context: "nav" },
    { label: H1_S4, href: PATH_S4, context: "nav" },
    { label: H1_S5, href: PATH_S5, context: "nav" },
    { ...LINK_COMPANIES, context: "nav" },
    { ...LINK_SALES, context: "nav" },
    { ...LINK_PRICING, context: "cta" },
    { ...LINK_CALCULATOR, context: "cta" },
    { ...LINK_SERVICES, context: "cta" },
    { ...LINK_HELP, context: "cta" },
  ],
  example: {
    row: "companies",
    count: "٥٠",
    priceBefore: "سعر تقريبي: من حوالي ",
    priceAfter: " نقطة",
  },
};

const S2: IntentPage = {
  path: PATH_S2,
  kind: "sector",
  title: TITLE_S2,
  description:
    "مطاعم القاهرة: اسم المكان والعنوان ورابط الخريطة والهاتف المنشور والتقييم مع عدد التقييمات، والفروع ممكن تكون لنشاط واحد.",
  h1: H1_S2,
  intent: "مطاعم القاهرة: العنوان ورابط الخريطة والهاتف",
  hubLine: "مطاعم القاهرة: العنوان ورابط الخريطة والهاتف والتقييم",
  sectorTitle: "مطاعم",
  place: "القاهرة",
  sections: [
    {
      id: "intro",
      paragraphs: [
        "تبحث عن مطاعم في القاهرة؟ اكتب طلبك بالعربية كما تقوله لزميل، وتظهر لك خطة وسعرها قبل الموافقة.",
      ],
      items: [],
      sectorRefs: [],
    },
    {
      id: "fields",
      heading: "اللي بتستلمه",
      paragraphs: [
        "اسم المكان، والعنوان، ورابط الخريطة، والهاتف المنشور، والتقييم مع عدد التقييمات.",
        SECTOR_FIELD_NOTE,
      ],
      items: [],
      sectorRefs: [],
    },
    {
      id: "example",
      heading: "مثال على طلب",
      paragraphs: [
        "عايز ١٠ مطاعم في القاهرة",
        "المنصة: بحث عن الأماكن",
        "الموضوع: مطاعم في القاهرة",
        "العدد: حتى ١٠ أماكن",
        "ملف إكسل واحد: اسم المكان، والعنوان، ورابط الخريطة، والهاتف المنشور، والتقييم مع عدد التقييمات.",
        SECTOR_DEMO_NOTE,
      ],
      items: [],
      sectorRefs: [],
    },
    priceSection(),
    {
      id: "limits",
      heading: "حدود التغطية",
      paragraphs: [
        "بنفرّق بين الفروع بالعنوان ورابط الخريطة، وقد يكون أكتر من فرع لنشاط واحد.",
        "التقييم بيتكتب مع عدد التقييمات عشان يبان سياقه.",
        "مش بنذكر قائمة مالكين ولا منيوهات ولا نصوص مراجعات ولا عدد فروع كامل.",
        SECTOR_HONESTY_NOTE,
      ],
      items: [],
      sectorRefs: [],
    },
    {
      id: "questions",
      heading: "أسئلة سريعة",
      paragraphs: [],
      items: questions("القاهرة"),
      sectorRefs: [],
    },
    {
      id: "siblings",
      heading: "قطاعات تانية",
      paragraphs: [],
      items: [],
      sectorRefs: [],
    },
    {
      id: "cta",
      heading: CTA_HEADING,
      paragraphs: [CTA_LINE],
      items: [{ text: CTA_BUTTON }],
      sectorRefs: [],
    },
  ],
  links: [
    { label: H1_HUB, href: PATH_HUB, context: "nav" },
    { label: H1_S1, href: PATH_S1, context: "nav" },
    { label: H1_S3, href: PATH_S3, context: "nav" },
    { label: H1_S4, href: PATH_S4, context: "nav" },
    { label: H1_S5, href: PATH_S5, context: "nav" },
    { ...LINK_PLACES, context: "nav" },
    { ...LINK_AGENCIES_AUDIENCE, context: "nav" },
    { label: H1_G2, href: PATH_G2, context: "nav" },
    { ...LINK_PRICING, context: "cta" },
    { ...LINK_CALCULATOR, context: "cta" },
    { ...LINK_SERVICES, context: "cta" },
    { ...LINK_HELP, context: "cta" },
  ],
  example: {
    row: "places",
    count: "١٠",
    priceBefore: "سعر تقريبي: من حوالي ",
    priceAfter: " نقطة",
  },
};

const S3: IntentPage = {
  path: PATH_S3,
  kind: "sector",
  title: TITLE_S3,
  description:
    "شركات العقارات في مصر: الاسم والنشاط والموقع الإلكتروني وعنوان الشركة، وبتفرق بين الوسيط والمطوّر من النشاط، والعنوان بتاع الشركة مش بتاع العقار.",
  h1: H1_S3,
  intent: "شركات العقارات: النشاط والموقع وعنوان الشركة",
  hubLine: "شركات العقارات في مصر: النشاط والموقع وعنوان الشركة",
  sectorTitle: "شركات العقارات",
  place: "مصر",
  sections: [
    {
      id: "intro",
      paragraphs: [
        "تبحث عن شركات العقارات في مصر؟ اكتب طلبك بالعربية كما تقوله لزميل، وتظهر لك خطة وسعرها قبل الموافقة.",
      ],
      items: [],
      sectorRefs: [],
    },
    {
      id: "fields",
      heading: "اللي بتستلمه",
      paragraphs: [
        "اسم الشركة، ومجال النشاط، والموقع الإلكتروني، وعنوان الشركة لو اتوفر.",
        SECTOR_FIELD_NOTE,
      ],
      items: [],
      sectorRefs: [],
    },
    {
      id: "example",
      heading: "مثال على طلب",
      paragraphs: [
        "عايز ٢٠ شركة عقارات في مصر",
        "المنصة: بحث عن شركات",
        "الموضوع: عقارات في مصر",
        "العدد: حتى ٢٠ شركة",
        "ملف إكسل واحد: اسم الشركة، ومجال النشاط، والموقع الإلكتروني، وعنوان الشركة لو اتوفر.",
        SECTOR_DEMO_NOTE,
      ],
      items: [],
      sectorRefs: [],
    },
    priceSection(),
    {
      id: "limits",
      heading: "حدود التغطية",
      paragraphs: [
        "بنفرّق بين الوسيط والمطوّر من النشاط، ولو الدور مش واضح بيسيبه مفتوح.",
        "العنوان اللي مع الشركة عنوان الشركة نفسه، مش عنوان عقار.",
        "مش بندرج قوائم عقارات ولا أسعار وحدات ولا جهات اتصال بالمشترين.",
        SECTOR_HONESTY_NOTE,
      ],
      items: [],
      sectorRefs: [],
    },
    {
      id: "questions",
      heading: "أسئلة سريعة",
      paragraphs: [],
      items: questions("مصر"),
      sectorRefs: [],
    },
    {
      id: "siblings",
      heading: "قطاعات تانية",
      paragraphs: [],
      items: [],
      sectorRefs: [],
    },
    {
      id: "cta",
      heading: CTA_HEADING,
      paragraphs: [CTA_LINE],
      items: [{ text: CTA_BUTTON }],
      sectorRefs: [],
    },
  ],
  links: [
    { label: H1_HUB, href: PATH_HUB, context: "nav" },
    { label: H1_S1, href: PATH_S1, context: "nav" },
    { label: H1_S2, href: PATH_S2, context: "nav" },
    { label: H1_S4, href: PATH_S4, context: "nav" },
    { label: H1_S5, href: PATH_S5, context: "nav" },
    { ...LINK_COMPANIES, context: "nav" },
    { label: "عملاء محتملين من قوائم الشركات", href: PATH_LEADS, context: "nav" },
    { ...LINK_PRICING, context: "cta" },
    { ...LINK_CALCULATOR, context: "cta" },
    { ...LINK_SERVICES, context: "cta" },
    { ...LINK_HELP, context: "cta" },
  ],
  example: {
    row: "companies",
    count: "٢٠",
    priceBefore: "سعر تقريبي: من حوالي ",
    priceAfter: " نقطة",
  },
};

const S4: IntentPage = {
  path: PATH_S4,
  kind: "sector",
  title: TITLE_S4,
  description:
    "شركات النسيج في مصر: الاسم والنشاط والموقع الإلكتروني ووصف أو عنوان الشركة، وبتفرق بين تصنيع النسيج وبيع الملابس من النشاط.",
  h1: H1_S4,
  intent: "شركات النسيج: النشاط والموقع والوصف",
  hubLine: "شركات النسيج في مصر: النشاط والموقع والوصف",
  sectorTitle: "شركات النسيج",
  place: "مصر",
  sections: [
    {
      id: "intro",
      paragraphs: [
        "تبحث عن شركات النسيج في مصر؟ اكتب طلبك بالعربية كما تقوله لزميل، وتظهر لك خطة وسعرها قبل الموافقة.",
      ],
      items: [],
      sectorRefs: [],
    },
    {
      id: "fields",
      heading: "اللي بتستلمه",
      paragraphs: [
        "اسم الشركة، ومجال النشاط، والموقع الإلكتروني، ووصف أو عنوان الشركة لو اتوفر.",
        SECTOR_FIELD_NOTE,
      ],
      items: [],
      sectorRefs: [],
    },
    {
      id: "example",
      heading: "مثال على طلب",
      paragraphs: [
        "عايز ٢٥ شركة نسيج في مصر",
        "المنصة: بحث عن شركات",
        "الموضوع: نسيج في مصر",
        "العدد: حتى ٢٥ شركة",
        "ملف إكسل واحد: اسم الشركة، ومجال النشاط، والموقع الإلكتروني، ووصف الشركة أو عنوانها لو اتوفر.",
        SECTOR_DEMO_NOTE,
      ],
      items: [],
      sectorRefs: [],
    },
    priceSection(),
    {
      id: "limits",
      heading: "حدود التغطية",
      paragraphs: [
        "بنفرّق بين تصنيع النسيج وبيع الملابس من النشاط.",
        "عنوان الشركة ما يثبتش إن المصنع نفسه في العنوان ده.",
        "مش بنعمل حصر للمصانع ولا طاقة إنتاج ولا حجم إنتاج.",
        SECTOR_HONESTY_NOTE,
      ],
      items: [],
      sectorRefs: [],
    },
    {
      id: "questions",
      heading: "أسئلة سريعة",
      paragraphs: [],
      items: questions("مصر"),
      sectorRefs: [],
    },
    {
      id: "siblings",
      heading: "قطاعات تانية",
      paragraphs: [],
      items: [],
      sectorRefs: [],
    },
    {
      id: "cta",
      heading: CTA_HEADING,
      paragraphs: [CTA_LINE],
      items: [{ text: CTA_BUTTON }],
      sectorRefs: [],
    },
  ],
  links: [
    { label: H1_HUB, href: PATH_HUB, context: "nav" },
    { label: H1_S1, href: PATH_S1, context: "nav" },
    { label: H1_S2, href: PATH_S2, context: "nav" },
    { label: H1_S3, href: PATH_S3, context: "nav" },
    { label: H1_S5, href: PATH_S5, context: "nav" },
    { ...LINK_COMPANIES, context: "nav" },
    { ...LINK_SALES, context: "nav" },
    { ...LINK_PRICING, context: "cta" },
    { ...LINK_CALCULATOR, context: "cta" },
    { ...LINK_SERVICES, context: "cta" },
    { ...LINK_HELP, context: "cta" },
  ],
  example: {
    row: "companies",
    count: "٢٥",
    priceBefore: "سعر تقريبي: من حوالي ",
    priceAfter: " نقطة",
  },
};

const S5: IntentPage = {
  path: PATH_S5,
  kind: "sector",
  title: TITLE_S5,
  description:
    "وكالات التسويق في مصر: الاسم والنشاط والموقع الإلكتروني والهاتف التجاري المنشور، وبتفرق بين وكالة التسويق والوكالة اللي بتعمل إنتاج بس.",
  h1: H1_S5,
  intent: "وكالات التسويق: النشاط والموقع والهاتف",
  hubLine: "وكالات التسويق في مصر: النشاط والموقع والهاتف",
  sectorTitle: "وكالات التسويق",
  place: "مصر",
  sections: [
    {
      id: "intro",
      paragraphs: [
        "تبحث عن وكالات التسويق في مصر؟ اكتب طلبك بالعربية كما تقوله لزميل، وتظهر لك خطة وسعرها قبل الموافقة.",
      ],
      items: [],
      sectorRefs: [],
    },
    {
      id: "fields",
      heading: "اللي بتستلمه",
      paragraphs: [
        "اسم الوكالة، ومجال النشاط، والموقع الإلكتروني، والهاتف التجاري المنشور لو موجود.",
        SECTOR_FIELD_NOTE,
      ],
      items: [],
      sectorRefs: [],
    },
    {
      id: "example",
      heading: "مثال على طلب",
      paragraphs: [
        "عايز ١٥ وكالة تسويق في مصر",
        "المنصة: بحث عن شركات",
        "الموضوع: وكالات تسويق في مصر",
        "العدد: حتى ١٥ وكالة",
        "ملف إكسل واحد: اسم الوكالة، ومجال النشاط، والموقع الإلكتروني، والهاتف التجاري المنشور لو موجود.",
        SECTOR_DEMO_NOTE,
      ],
      items: [],
      sectorRefs: [],
    },
    priceSection(),
    {
      id: "limits",
      heading: "حدود التغطية",
      paragraphs: [
        "بنفرّق بين وكالة التسويق واللي شغّال إنتاج بس، من وصف الخدمات.",
        "مش بنذكر قائمة عملاء ولا عقود ولا أداء حملات ولا أسماء موظفين.",
        "الصفحة دي بتلاقي وكالات، وصفحة «وكالات التسويق» على الموقع بتخدم من هو بيشتغل في المجال.",
        SECTOR_HONESTY_NOTE,
      ],
      items: [],
      sectorRefs: [],
    },
    {
      id: "questions",
      heading: "أسئلة سريعة",
      paragraphs: [],
      items: questions("مصر"),
      sectorRefs: [],
    },
    {
      id: "siblings",
      heading: "قطاعات تانية",
      paragraphs: [],
      items: [],
      sectorRefs: [],
    },
    {
      id: "cta",
      heading: CTA_HEADING,
      paragraphs: [CTA_LINE],
      items: [{ text: CTA_BUTTON }],
      sectorRefs: [],
    },
  ],
  links: [
    { label: H1_HUB, href: PATH_HUB, context: "nav" },
    { label: H1_S1, href: PATH_S1, context: "nav" },
    { label: H1_S2, href: PATH_S2, context: "nav" },
    { label: H1_S3, href: PATH_S3, context: "nav" },
    { label: H1_S4, href: PATH_S4, context: "nav" },
    { ...LINK_COMPANIES, context: "nav" },
    { ...LINK_AGENCIES_AUDIENCE, context: "nav" },
    { label: H1_G4, href: PATH_G4, context: "nav" },
    { ...LINK_PRICING, context: "cta" },
    { ...LINK_CALCULATOR, context: "cta" },
    { ...LINK_SERVICES, context: "cta" },
    { ...LINK_HELP, context: "cta" },
  ],
  example: {
    row: "companies",
    count: "١٥",
    priceBefore: "سعر تقريبي: من حوالي ",
    priceAfter: " نقطة",
  },
};

const LEADS: IntentPage = {
  path: PATH_LEADS,
  kind: "leads",
  title: TITLE_LEADS,
  description:
    "قوائم شركات برمجيات في مصر لحساب مبيعاتك الأول: الاسم والنشاط والموقع الإلكتروني والهاتف أو العنوان المتاح، من غير ضمان وجود مشتري.",
  h1: H1_LEADS,
  intent: "من قائمة شركات إلى قائمة اتصالات: جهات التواصل المتاحة",
  hubLine: "",
  sectorTitle: "",
  place: "",
  sections: [
    {
      id: "intro",
      paragraphs: [
        "عندك قطاع في بالك؟ بنطلع لك قائمة شركات فيه، ومع كل اسم بتفضل بيانات التواصل المتاحة فيه: الهاتف التجاري، والموقع الإلكتروني، والعنوان.",
      ],
      items: [],
      sectorRefs: [],
    },
    {
      id: "deliverables",
      heading: "إيه اللي بتستلمه",
      paragraphs: ["كل رقم هنا من مصادر متاحة علنًا، وأي حقل مش موجود مش بنكتبه."],
      items: [
        { text: "شركات البرمجيات في مصر، وهما قطاع مدعوم في البحث." },
        { text: "الاسم والنشاط والموقع الإلكتروني، والهاتف التجاري أو العنوان لو متاح." },
        { priceSlot: true },
      ],
      sectorRefs: [],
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
      sectorRefs: [],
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
        SECTOR_DEMO_NOTE,
      ],
      items: [],
      sectorRefs: [],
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
      sectorRefs: [],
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
      sectorRefs: [],
    },
    {
      id: "cta",
      heading: CTA_HEADING,
      paragraphs: [CTA_LINE],
      items: [{ text: CTA_BUTTON }],
      sectorRefs: [],
    },
  ],
  links: [
    { label: H1_HUB, href: PATH_HUB, context: "nav" },
    { label: H1_S5, href: PATH_S5, context: "nav" },
    { ...LINK_SALES, context: "nav" },
    { ...LINK_COMPANIES, context: "nav" },
    { label: H1_G2, href: PATH_G2, context: "nav" },
    { label: H1_G4, href: PATH_G4, context: "nav" },
    { ...LINK_PRICING, context: "cta" },
    { ...LINK_CALCULATOR, context: "cta" },
    { ...LINK_HELP, context: "cta" },
  ],
  example: {
    row: "companies",
    count: "٣٠",
    priceBefore: "سعر تقريبي ",
    priceAfter: " نقطة لطلب ٣٠ شركة.",
  },
};

const GUIDE_G2: IntentPage = {
  path: PATH_G2,
  kind: "guide",
  title: TITLE_G2,
  description:
    "ملف إكسل ولا ملف مفصول بفواصل: الفرق في طريقة الفتح والفلترة والربط بالأنظمة، وبنفس البيانات، وأمثلة من مطاعم القاهرة بأرقامها.",
  h1: H1_G2,
  intent: "ملف إكسل ولا ملف مفصول بفواصل: أيهم يناسب تحليلك",
  hubLine: "",
  sectorTitle: "",
  place: "",
  sections: [
    {
      id: "intro",
      paragraphs: [
        "ملف إكسل ولا ملف مفصول بفواصل: الفرق في طريقة الفتح والفلترة والربط بالأنظمة، وبنفس البيانات، وأمثلة من مطاعم القاهرة بأرقامها.",
      ],
      items: [],
      sectorRefs: [],
    },
    {
      id: "lines",
      paragraphs: [],
      items: [
        { text: "الملف الإكسل: جدول بأعمدة وصفوف مرتبة، بتفتحه وتفلتره على طول." },
        { text: "الملف المفصول بفواصل: نفس البيانات في سطور وأعمدة، مناسب لو بتربطه بنظام تاني." },
        { priceSlot: true },
      ],
      sectorRefs: [],
    },
    {
      id: "limits",
      paragraphs: [
        "مش بنقول إن كل برنامج بيفتح الملفين بنفس الشكل، ولا بنحدد حجم الملف مقدمًا.",
      ],
      items: [],
      sectorRefs: [],
    },
    {
      id: "cta",
      heading: CTA_HEADING,
      paragraphs: [CTA_LINE],
      items: [{ text: CTA_BUTTON }],
      sectorRefs: [],
    },
  ],
  links: [
    { label: H1_HUB, href: PATH_HUB, context: "nav" },
    { label: H1_S2, href: PATH_S2, context: "nav" },
    { ...LINK_PLACES, context: "nav" },
    { ...LINK_HELP, context: "nav" },
    { label: H1_G4, href: PATH_G4, context: "nav" },
    { ...LINK_SERVICES, context: "nav" },
    { ...LINK_PRICING, context: "nav" },
    { ...LINK_CALCULATOR, context: "nav" },
    { ...LINK_PRICING, context: "cta" },
    { ...LINK_CALCULATOR, context: "cta" },
    { ...LINK_HELP, context: "cta" },
  ],
  example: {
    row: "places",
    count: "٢٠",
    priceBefore: "مثال: ٢٠ مطعم في القاهرة بتكلفة تقريبية ",
    priceAfter: " نقطة — الرقم ده للطلب نفسه، مش لكل صيغة على حدة.",
  },
};

const GUIDE_G4: IntentPage = {
  path: PATH_G4,
  kind: "guide",
  title: TITLE_G4,
  description:
    "شركات ولا بيانات تواصل: الفرق بين طلب بيانات الشركة وطلب بيانات المسؤول في الشركة، وأيهما تطلب الأول، وأيهما بيحتاج خطة منفصلة.",
  h1: H1_G4,
  intent: "شركات ولا بيانات تواصل: إيه الأول اللي تطلبه في طلبك؟",
  hubLine: "",
  sectorTitle: "",
  place: "",
  sections: [
    {
      id: "intro",
      paragraphs: [
        "شركات ولا بيانات تواصل: الفرق بين طلب بيانات الشركة وطلب بيانات المسؤول في الشركة، وأيهما تطلب الأول، وأيهما بيحتاج خطة منفصلة.",
      ],
      items: [],
      sectorRefs: [],
    },
    {
      id: "lines",
      paragraphs: [],
      items: [
        { text: "بيانات الشركة: الاسم والنشاط والموقع الإلكتروني والهاتف التجاري المنشور لو موجود." },
        { text: "بيانات المسؤول: الاسم الوظيفي وبيانات عمله، وممكن تتضاف في نفس الملف لو اتطلبت." },
        { priceSlot: true },
      ],
      sectorRefs: [],
    },
    {
      id: "limits",
      paragraphs: ["مفيش توفير تلقائي لو طلبت الاتنين، لأن كل جزء بيتسعّر لوحده."],
      items: [],
      sectorRefs: [],
    },
    {
      id: "cta",
      heading: CTA_HEADING,
      paragraphs: [CTA_LINE],
      items: [{ text: CTA_BUTTON }],
      sectorRefs: [],
    },
  ],
  links: [
    { label: H1_S5, href: PATH_S5, context: "nav" },
    { label: "عملاء محتملين من قوائم الشركات", href: PATH_LEADS, context: "nav" },
    { ...LINK_COMPANIES, context: "nav" },
    { ...LINK_PEOPLE, context: "nav" },
    { label: H1_G2, href: PATH_G2, context: "nav" },
    { ...LINK_SERVICES, context: "nav" },
    { ...LINK_PRICING, context: "nav" },
    { ...LINK_CALCULATOR, context: "nav" },
    { ...LINK_PRICING, context: "cta" },
    { ...LINK_CALCULATOR, context: "cta" },
    { ...LINK_HELP, context: "cta" },
  ],
  example: {
    row: "companies",
    count: "١٠",
    priceBefore: "مثال: ١٠ وكالات تسويق في مصر بسعر تقريبي ",
    priceAfter: " نقطة للشركات بس.",
  },
};

const ABOUT: IntentPage = {
  path: PATH_ABOUT,
  kind: "about",
  title: TITLE_ABOUT,
  description:
    "منصة عربية بتجمع البيانات المتاحة علنًا من مصادر مفتوحة وتجهّزها في ملفات منظمة جاهزة للتحليل، والسعر بيظهر في خطة طلبك قبل ما توافق.",
  h1: H1_ABOUT,
  intent: "منصة عربية لجمع البيانات المتاحة علنًا في ملفات منظمة",
  hubLine: "",
  sectorTitle: "",
  place: "",
  sections: [
    {
      id: "what",
      heading: "إيه اللي بنعمله",
      paragraphs: [
        "نجمع البيانات المتاحة علنًا من مصادر مفتوحة، ونجهّزها في ملفات منظمة، ونديك السعر والحجز المؤقت في خطة طلبك قبل ما توافق.",
      ],
      items: [],
      sectorRefs: [],
    },
    {
      id: "sources",
      heading: "البيانات منين",
      paragraphs: [
        "من المصادر المتاحة علنًا. البيانات الشخصية بنجمعها بس لما تكون متاحة علنًا في المصدر، وأي حقل مش موجود في المصدر مش بنكتبه.",
      ],
      items: [],
      sectorRefs: [],
    },
    {
      id: "coverage",
      heading: "التغطية",
      paragraphs: [
        "مصر، والقاهرة منفردة.",
        "المقاولات، والمطاعم، والعقارات، وتصنيع النسيج، ووكالات التسويق، وشركات البرمجيات.",
        "بحث عن شركات بقطاع ومكان، وبحث عن الأماكن بخريطة ورقم منشور.",
      ],
      items: [{ priceSlot: true }],
      sectorRefs: [],
    },
    {
      id: "price",
      heading: "السعر والشفافية",
      paragraphs: [
        "السعر تقديري بيظهر قبل الموافقة، وتدفع فقط مقابل ما وصلك، وأي مبلغ مش مستخدم بيعود لمحفظتك.",
      ],
      items: [],
      sectorRefs: [],
    },
    {
      id: "legal",
      heading: "الهوية القانونية",
      paragraphs: [
        "تُضاف بيانات الشركة القانونية بعد اعتمادها رسميًا.",
        "أي بيانات قانونية عن الشركة أو التواصل الرسمي هتبقى هنا أول ما تتأكد.",
      ],
      items: [],
      sectorRefs: [],
    },
    {
      id: "contact",
      heading: "تواصل",
      paragraphs: [
        "عندك سؤال أو ملاحظة؟ اكتب لنا من صفحة التواصل، وهنرد عليك على بريدك الإلكتروني.",
      ],
      items: [],
      sectorRefs: [],
    },
    {
      id: "cta",
      heading: CTA_HEADING,
      paragraphs: [],
      items: [{ text: CTA_BUTTON }],
      sectorRefs: [],
    },
  ],
  links: [
    { label: H1_HUB, href: PATH_HUB, context: "nav" },
    { ...LINK_CONTACT, context: "nav" },
    { ...LINK_TERMS, context: "nav" },
    { ...LINK_PRIVACY, context: "nav" },
    { ...LINK_SERVICES, context: "nav" },
    { ...LINK_PRICING, context: "nav" },
    { label: "حاسبة التكلفة", href: "/calculator", context: "example" },
    { ...LINK_PRICING, context: "cta" },
    { ...LINK_SERVICES, context: "cta" },
    { ...LINK_HELP, context: "cta" },
    { ...LINK_TERMS, context: "cta" },
    { ...LINK_PRIVACY, context: "cta" },
  ],
  example: {
    row: "companies",
    count: "١٠",
    priceBefore:
      "مثال: تبحث عن ١٠ شركات برمجيات في مصر، فتحصل على الاسم والنشاط والموقع الإلكتروني، والسعر التقريبي ",
    priceAfter: " نقطة.",
  },
};

// ------------------------------------------------------------------------------------------------------ the registry

/** Every E5 buying-intent page, in the approved table order: the hub, the five sectors, the leads page, the two guides, About. */
export const INTENT_PAGES: readonly IntentPage[] = [HUB, S1, S2, S3, S4, S5, LEADS, GUIDE_G2, GUIDE_G4, ABOUT];

/** The page of one exact path. Nothing else resolves: no slug, no family root, no trailing slash, no query. */
export function intentByPath(path: string): IntentPage | undefined {
  return INTENT_PAGES.find((page) => page.path === path);
}

/** The visible label of a link. A link that points at a sector takes the sector's own visible line. */
export function intentLinkLabel(link: IntentLink): string {
  if (link.label) return link.label;
  if (link.sectorRef) {
    const sector = INTENT_PAGES.find((page) => page.path === link.sectorRef);
    if (sector) return sector.hubLine;
  }
  return "";
}

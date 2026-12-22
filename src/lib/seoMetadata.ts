import type { PageCopy } from "./pageMetadata";
import type { CatalogPlatform } from "./servicesCatalogView";
import type { IntentPage } from "./intentPages";
import type { Segment } from "./segments";
import { servicesCountAr } from "./servicesCatalogText";

export const fixedCopy: Readonly<Record<string, PageCopy>> = {
  "/services": {
    title: "خدماتنا",
    description:
      "تصفح خدمات ديجر على كل منصة ومصدر: تعليقات ومنشورات وشركات وصناع قرار وبيانات تواصل، مع عدد الخدمات في كل منصة، والسعر يظهر بالنقاط قبل الموافقة.",
  },
  "/pricing": {
    title: "الأسعار",
    description:
      "تعرّف على تكلفة التسليم الكامل والحجز المؤقت قبل موافقتك، وكم تساوي النقطة الواحدة، وكيف تشحن رصيدك عبر إنستاباي خطوة بخطوة.",
  },
  "/help": {
    title: "مركز المساعدة",
    description:
      "أجوبة قصيرة عن أسئلة العملاء: كيف أطلب، وكيف تعمل النقاط، وماذا يحدث عند الاعتماد، وكيف أستلم ملفاتي، وماذا لو وصلني أقل مما طلبت أو تعذّر الطلب.",
  },
  "/contact": {
    title: "تواصل معنا",
    description:
      "راسل فريق ديجر في أي وقت: اكتب سؤالك أو مشكلتك في طلب بعينه، وسنرد عليك على بريدك الإلكتروني، أو كلّمنا مباشرة على واتساب من نفس الصفحة.",
  },
  "/calculator": {
    title: "حاسبة تكلفة طلبك",
    description:
      "حاسبة تكلفة طلبك بطريقتين: اكتب مبلغًا بالجنيه لترى كم نتيجة تقريبًا يشتريه لكل نوع بيانات، أو اختر نوع البيانات وعددها لترى النقاط والجنيه.",
  },
  "/legal/terms": {
    title: "الشروط والأحكام",
    description:
      "شروط وأحكام استخدام منصة ديجر: ما تقدّمه الخدمة، والمصادر المتاحة التي نجمع منها، وكيف تُحتسب النقاط، وماذا يحدث لبقية رصيدك.",
  },
  "/legal/privacy": {
    title: "سياسة الخصوصية",
    description:
      "سياسة خصوصية ديجر: ما البيانات التي نجمعها منك، ولماذا نحتاجها، ومن يطّلع عليها، ومتى نحذفها، وحقوقك في طلب نسخة أو تصحيح أو حذف.",
  },
  "/legal/refunds": {
    title: "سياسة الرصيد وإلغاء الطلبات",
    description:
      "سياسة الرصيد في ديجر: كيف تشحن نقاطك، ومتى يحجز الطلب مبلغًا مؤقتًا، ومتى يُخصم منك مقابل ما وصل فقط، وماذا يحدث لغير المستخدم.",
  },
  "/legal/acceptable-use": {
    title: "سياسة الاستخدام المقبول",
    description:
      "سياسة الاستخدام المقبول: ما يُسمح بجمعه من البيانات وما يُمنع، ومسؤوليتك عن مشروعية الغرض، وحقنا في إيقاف أي طلب يخالف هذه السياسة.",
  },
  "/legal/cookies": {
    title: "إشعار ملفات تعريف الارتباط",
    description:
      "إشعار ملفات تعريف الارتباط: ما الملفات التي نستخدمها لتشغيل المنصة وحفظ جلستك، وكيف تتحكم فيها أو تحذفها من متصفحك في أي وقت.",
  },
  "/login": {
    title: "تسجيل الدخول",
    description:
      "سجّل الدخول إلى حسابك في ديجر لمتابعة طلباتك، ومعرفة رصيد نقاطك، وتنزيل الملفات التي سُلّمت لك في كل طلب بالتفصيل من مكان واحد.",
  },
  "/register": {
    title: "إنشاء حساب جديد",
    description:
      "أنشئ حسابك في ديجر وابدأ طلبك الأول: اشحن رصيدك، واكتب طلبك بالعربية كما تقوله لزميل، وراجع الخطة وسعرها في النقاط قبل أن توافق.",
  },
  "404": {
    title: "الصفحة غير موجودة",
    description:
      "الرابط الذي فتحته غير موجود أو تم نقل الصفحة. ابدأ من الصفحة الرئيسية، أو تصفّح كتالوج الخدمات، أو اكتب لنا سؤالك وسنساعدك.",
  },
};

const PLATFORM_TAILS = [
  "والسعر والحجز المؤقت يظهران في خطة طلبك قبل الموافقة.",
  "اطلب البيانات بالعربية، والسعر والحجز المؤقت يظهران في خطة طلبك قبل الموافقة.",
  "اطلب البيانات بالعربية من ديجر، والسعر والحجز المؤقت يظهران في خطة طلبك قبل الموافقة، وتظهر النتائج في ملف منظم.",
  "اطلب البيانات بالعربية من ديجر، والسعر والحجز المؤقت يظهران في خطة طلبك قبل الموافقة، وتظهر النتائج في ملف منظم جاهز للتحليل.",
] as const;

export function platformSeoMeta(platform: CatalogPlatform): PageCopy {
  const countPart = `${servicesCountAr(platform.services.length)} في ديجر`;
  const cleanDesc = platform.descAr.replace(/\.$/, "");
  const heads = [`${platform.nameAr}: ${cleanDesc}`, platform.nameAr];

  for (const head of heads) {
    for (const tail of PLATFORM_TAILS) {
      const description = `${head} ${countPart}، ${tail}`;
      if (description.length >= 120 && description.length <= 155) {
        return {
          title: `${platform.nameAr} — خدماتنا`,
          description,
        };
      }
    }
  }

  throw new Error(`seoMetadata: no description fits 120..155 chars for platform ${platform.slug}`);
}

export function segmentSeoMeta(segment: Segment): PageCopy {
  return {
    title: segment.nameAr,
    description: `${segment.nameAr}: ${segment.headlineAr} في ديجر، والسعر والحجز المؤقت يظهران في خطة طلبك قبل الموافقة، وتدفع فقط مقابل ما وصلك.`,
  };
}

/**
 * The metadata of one E5 buying-intent page (DT-20261220-sec-seo-audit, PR-B): the raw title and the description of
 * the page, verbatim. The title is the raw one — the brand suffix is added once by the root title template, never here.
 */
export function intentSeoMeta(page: IntentPage): PageCopy {
  return {
    title: page.title,
    description: page.description,
  };
}

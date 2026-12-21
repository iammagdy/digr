import {
  getLiveServicesCatalog,
  type CatalogPlatform,
  type CatalogSector,
  type CatalogService,
  type LiveServicesCatalog,
} from "./liveServicesCatalog";
import { isProven } from "./servicesAvailability";
import { loadTregCatalog } from "./treg/catalog";
import { toArabicDigits, formatAr } from "./arabicDigits";
import { FINAL_PRICE_CLAUSE_AR, pointsPhraseAr } from "./pointsPhraseAr";
import type { RowPagePrice } from "./servicePagePrice";
import { DEFAULT_CREDIT_VALUE_EGP } from "./creditValue";
import { egpApproxAr } from "./egpApproxAr";

export type { CatalogPlatform, CatalogSector, CatalogService };

export interface PlatformEntry {
  platform: CatalogPlatform;
  sector: CatalogSector;
}

export function getPlatformEntries(): PlatformEntry[] {
  const catalog = getLiveServicesCatalog();
  return catalog.sectors.flatMap((sector) =>
    sector.platforms.map((platform) => ({ platform, sector })),
  );
}

export function getPlatformEntryBySlug(slug: string): PlatformEntry | undefined {
  return getPlatformEntries().find((entry) => entry.platform.slug === slug);
}

/** Legacy array export kept for backwards-compatibility. Evaluated lazily to always reflect the live catalog. */
export const PLATFORM_ENTRIES: PlatformEntry[] = getPlatformEntries();

export const platformEntryBySlug = (slug: string): PlatformEntry | undefined =>
  getPlatformEntryBySlug(slug);

/** The path of a platform's own page. The slug is only part of the address, never shown as text. */
export { platformHref } from "./servicesCatalogText";

/** The first services of a platform, ordered by the internal proven list (never shown) and then by the catalog's own order. */
export function featuredServices(platform: CatalogPlatform, count: number): CatalogService[] {
  return platform.services
    .map((service, index) => ({ service, index, proven: isProven(platform.slug, service.nameAr) }))
    .sort((a, b) => Number(b.proven) - Number(a.proven) || a.index - b.index)
    .slice(0, count)
    .map((entry) => entry.service);
}

/** The services after the featured ones, in the catalog's order. */
export function remainingServices(platform: CatalogPlatform, featured: CatalogService[]): CatalogService[] {
  const taken = new Set(featured.map((service) => service.slug));
  return platform.services.filter((service) => !taken.has(service.slug));
}

/** The decision-makers services shown as cards at the top of the catalog page; the rest of the core list sits behind «عرض الكل». Every name must exist in the core list (a test checks). */
export const FEATURED_CORE_NAMES: readonly string[] = [
  "البحث عن أشخاص بالدور أو الشركة أو الموقع",
  "ترتيب صناع القرار في شركة",
  "البريد المهني لشخص من الاسم أو نطاق الشركة أو الملف",
  "رقم هاتف العمل لشخص",
  "بيانات التواصل المهنية لشخص",
  "التحقق من صحة بريد إلكتروني وقابليته للتوصيل",
];

// ============================================================================
// Ph3 Data Contract Mapping (FX-CAT-Ph3-spec.md:39-65)
// ============================================================================

/** الواجهة البرمجية لعنصر القدرة/الخدمة الفردية */
export interface SellableCapabilityItem {
  id: string; // المعرف التقني الداخلي للقدرة (مثال: 'companies.discover')
  titleAr: string; // عنوان الخدمة بالعربية
  summaryAr: string; // شرح موجز في سطر واحد لما تنجزه الخدمة للعميل
  outputColumnsAr: string[]; // أسماء أعمدة ملف النتائج بكلمات واضحة للعميل
  sampleQueryAr: string; // نص الطلب الجاهز الذي يُملأ تلقائياً في المحادثة
  badgeAr?: string; // شارة اختيارية
  pricingUnitLabelAr?: string; // وحدة الاحتساب
  /** DT-20261204-free-route-price C0: a catalog row priced by its page price (bound, estimate, over the limit): the card gives the price the full card width above the button (390 px). */
  pricingWide?: true;
}

/** الواجهة البرمجية لمجموعة القدرات المترابطة */
export interface SellableCapabilityGroup {
  id: string; // معرف المجموعة
  nameAr: string; // اسم المجموعة بالعربية
  descAr: string; // نبذة تعريفية قصيرة عن المجموعة
  iconName: "building" | "users" | "message" | "map-pin" | "globe" | "apps"; // اسم الأيقونة المعتمدة
  items: SellableCapabilityItem[]; // قائمة الخدمات والقدرات التابعة للمجموعة
}

/** الكائن الشامل الذي تتلقاه صفحة الخدمات */
export interface SellableCatalogViewData {
  groups: SellableCapabilityGroup[];
  totalCapabilitiesCount: number;
  lastUpdatedAr: string;
}

const SECTOR_ICON_MAP: Record<string, "building" | "users" | "message" | "map-pin" | "globe" | "apps"> = {
  s1: "globe", // SEO/AEO
  s2: "message", // Social
  s3: "message", // Advertising
  s4: "users", // Enrichment
  s5: "building", // E-commerce
  s6: "apps", // Reviews & Apps
  s7: "message", // Community
  s8: "apps", // AI generation
  s9: "apps", // Developer
  s10: "globe", // Market data
  s11: "globe", // Research & public data
};

export function defaultColumnsForSector(sectorId: string): string[] {
  switch (sectorId) {
    case "s1":
      return ["رابط الصفحة", "عنوان الصفحة", "الترتيب", "عدد الزيارات التقديري", "الكلمات المفتاحية"];
    case "s2":
      return ["اسم الحساب", "الاسم الظاهر", "رابط الملف", "نص المنشور أو التعليق", "تاريخ النشر", "عدد التفاعلات"];
    case "s3":
      return ["اسم الحملة أو المعلن", "المنصة", "نص الإعلان", "الرابط المستهدف", "تاريخ الظهور"];
    case "s4":
      return ["اسم المنشأة", "المدينة والمحافظة", "الموقع الرسمي", "اسم المسؤول", "المسمى الوظيفي", "البريد المهني", "هاتف العمل"];
    case "s5":
      return ["اسم المنتج", "السعر", "اسم المتجر", "التقييم", "عدد المبيعات", "رابط المنتج"];
    case "s6":
      return ["اسم المنشأة", "العنوان والمدينة", "التقييم العام", "عدد المراجعات", "رقم الهاتف", "الإحداثيات"];
    case "s7":
      return ["المسمى الوظيفي", "اسم الشركة", "المدينة", "مجال العمل", "رابط الإعلان"];
    case "s9":
      return ["اسم المستودع أو الحزمة", "الرابط", "الوصف", "تاريخ آخر تحديث", "الترخيص"];
    case "s10":
      return ["الرمز أو الأصل", "السعر الحالي", "نسبة التغير", "حجم التداول", "القيمة السوقية"];
    case "s11":
      return ["عنوان البحث أو المصدر", "الجهة المصدرة", "تاريخ النشر", "الملخص", "الرابط المرجعي"];
    default:
      return ["البيان", "القيمة", "تاريخ الرصد", "الرابط المرجعي"];
  }
}

/** C0 (Designer-approved, COPY.md): the three page price lines. The points come from the row's replayed page price; the «(≈ … جنيه)» after each points figure is display only (egpApproxAr at DEFAULT_CREDIT_VALUE_EGP, DT-20261221-sunzu-ux). */
export const PAGE_PRICE_OVER_CAP_AR = "أصغر طلب أكبر من حد الطلب الواحد";
export function pagePriceLineAr(p: RowPagePrice, creditValueEgp: number = DEFAULT_CREDIT_VALUE_EGP): string {
  if (p.kind === "over_cap") return PAGE_PRICE_OVER_CAP_AR;
  const n = `${pointsPhraseAr(p.n)} ${egpApproxAr(p.n, creditValueEgp)}`.trimEnd();
  const r = `${pointsPhraseAr(p.r)} ${egpApproxAr(p.r, creditValueEgp)}`.trimEnd();
  if (p.kind === "bound") return `أصغر طلب بحد أقصى ${n}، ثم ${r} للعنصر`;
  return `أصغر طلب حوالي ${n}، ثم حوالي ${r} للعنصر، ${FINAL_PRICE_CLAUSE_AR}`;
}

export function getSellableCatalogView(catalog: LiveServicesCatalog = getLiveServicesCatalog(), creditValueEgp: number = DEFAULT_CREDIT_VALUE_EGP): SellableCatalogViewData {
  const groups: SellableCapabilityGroup[] = catalog.sectors.map((sector) => {
    const items: SellableCapabilityItem[] = sector.platforms.flatMap((platform) =>
      platform.services.map((service) => ({
        id: service.slug,
        titleAr: service.nameAr,
        summaryAr: service.explainAr,
        outputColumnsAr: defaultColumnsForSector(sector.id),
        sampleQueryAr: `أريد ${service.nameAr}`,
        badgeAr: service.core ? "صناع القرار" : undefined,
        pricingUnitLabelAr: service.pagePrice
          ? pagePriceLineAr(service.pagePrice, creditValueEgp)
          : service.startingRequestPoints
            ? `أصغر طلب بحد أقصى ${formatAr(service.startingRequestPoints)} نقطة ${egpApproxAr(service.startingRequestPoints, creditValueEgp)}`.trimEnd()
            : service.startingUnitPoints ? `${formatAr(service.startingUnitPoints)} نقطة ${egpApproxAr(service.startingUnitPoints, creditValueEgp)}`.trimEnd() : undefined,
        ...(service.pagePrice ? { pricingWide: true as const } : {}),
      })),
    );

    return {
      id: sector.id,
      nameAr: sector.nameAr,
      descAr: sector.descAr,
      iconName: SECTOR_ICON_MAP[sector.id] ?? "globe",
      items,
    };
  }).filter((group) => group.items.length > 0);

  const treg = loadTregCatalog();
  const dateMatch = treg.source.match(/\d{4}-\d{2}-\d{2}/);
  const lastUpdatedAr = dateMatch ? toArabicDigits(dateMatch[0]) : "";

  return {
    groups,
    totalCapabilitiesCount: catalog.counts.services,
    lastUpdatedAr,
  };
}

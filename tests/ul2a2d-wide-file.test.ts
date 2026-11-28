import { describe, expect, it } from "vitest";
import {
  LONG_TEXT_P90_CHARS,
  columnProfile,
  groupableKeys,
  longTextKeys,
  sampleValues,
} from "../src/lib/server/resultTable";

describe("UL2a-2d P1 / T1-d: wide-file resultTable profile, groupableKeys, longTextKeys, and safe long samples", () => {
  it("LONG_TEXT_P90_CHARS is 80 and columnProfile computes trimmed non-empty p90Len", () => {
    expect(LONG_TEXT_P90_CHARS).toBe(80);
    const prof = columnProfile({
      columns: [
        { key: "col_1", titleAr: "النص" },
        { key: "col_2", titleAr: "المدينة" },
      ],
      rows: [
        { col_1: "   " + "أ".repeat(95) + "   ", col_2: "القاهرة" },
        { col_1: "   " + "ب".repeat(85) + "   ", col_2: "الجيزة" },
        { col_1: "", col_2: null },
      ],
    });
    expect(prof.col_1!.p90Len).toBe(85);
    expect(prof.col_2!.p90Len).toBe(6);

    const tenProf = columnProfile({
      columns: [{ key: "col_1", titleAr: "النص" }],
      rows: Array.from({ length: 10 }, (_, i) => ({ col_1: "أ".repeat((i + 1) * 10) })),
    });
    expect(tenProf.col_1!.p90Len).toBe(90);
  });

  it("groupableKeys excludes long-text columns even when distinct ratio passes (<= ceil(0.8 * nonEmpty))", () => {
    const postA = "منشور تفصيلي طويل عن شركة تعمل في مجال الطاقة المتجددة والتوزيع المحلي في القاهرة الكبرى ".repeat(2);
    const postB = "تقرير ميداني موسع عن مشاريع البنية التحتية والخدمات اللوجستية في المنطقة الصناعية ".repeat(2);
    const prof = columnProfile({
      columns: [
        { key: "col_1", titleAr: "النص" },
        { key: "col_2", titleAr: "المدينة" },
      ],
      rows: [
        { col_1: postA, col_2: "القاهرة" },
        { col_1: postA, col_2: "الجيزة" },
        { col_1: postB, col_2: "القاهرة" },
        { col_1: postB, col_2: "الجيزة" },
        { col_1: postA, col_2: "القاهرة" },
        { col_1: postB, col_2: "الجيزة" },
      ],
    });
    const groupable = groupableKeys(prof);
    expect(groupable.has("col_1")).toBe(false);
    expect(groupable.has("col_2")).toBe(true);
    expect(longTextKeys(prof)).toEqual(new Set(["col_1"]));
  });

  it("longTextKeys skips internal, email, url, and number/phone columns even if p90Len > 80", () => {
    const longUrl = "https://example.com/" + "path/".repeat(20);
    const prof = columnProfile({
      columns: [
        { key: "col_1", titleAr: "النص" },
        { key: "col_url", titleAr: "الرابط" },
        { key: "_internal_long", titleAr: "داخلي" },
      ],
      rows: [
        { col_1: "نص طويل ".repeat(20), col_url: longUrl, _internal_long: "داخلي ".repeat(20) },
        { col_1: "وصف آخر ".repeat(20), col_url: longUrl + "2", _internal_long: "داخلي ".repeat(20) },
      ],
    });
    expect(longTextKeys(prof)).toEqual(new Set(["col_1"]));
  });

  it("sampleValues returns <=2 distinct clean long-text cells in row order with «…», skipping @, ://, or 7+ digit runs (G1-D), and accepts cached profile", () => {
    const clean1 = "إعلان\n جديد «١» عن خدمات التسويق الرقمي والشراكات التجارية في الشرق الأوسط";
    const clean2 = "تغطية خاصة لمؤتمر التكنولوجيا والاستثمار الزراعي في الأسواق العربية";
    const clean3 = "محتوى ثالث يجب ألا يظهر لأن الحد صفان فقط";
    const table = {
      columns: [
        { key: "col_1", titleAr: "النص" },
        { key: "city", titleAr: "المدينة" },
      ],
      rows: [
        { col_1: "تواصل عبر a@b.com لمزيد من التفاصيل حول الخدمة المقدمة على مدار اليوم وطوال الأسبوع", city: "القاهرة" },
        { col_1: "زوروا موقعنا https://example.com/offer لمعرفة الأسعار والتفاصيل الكاملة للباقة", city: "الجيزة" },
        { col_1: "اتصل على 01012345678 لخدمة العملاء والتوصيل السريع لجميع المحافظات في مصر", city: "القاهرة" },
        { col_1: "الرقم ٠١٠١٢٣٤٥٦٧٨ متاح يوميًا للاستفسارات والطلبات الجديدة طوال الأسبوع في القاهرة", city: "القاهرة" },
        { col_1: clean1, city: "الجيزة" },
        { col_1: clean1, city: "القاهرة" },
        { col_1: clean2, city: "القاهرة" },
        { col_1: clean3, city: "الجيزة" },
      ],
    };
    const prof = columnProfile(table);
    const samples = sampleValues(table, prof);
    expect(samples.city).toEqual(["القاهرة", "الجيزة"]);
    expect(samples.col_1).toHaveLength(2);
    expect(samples.col_1![0]).toBe("إعلان جديد ١ عن خدمات التسويق…");
    expect(samples.col_1![0]!.length).toBeLessThanOrEqual(31);
    expect(samples.col_1![1]).toBe("تغطية خاصة لمؤتمر التكنولوجيا…");
    expect(samples.col_1![1]!.length).toBeLessThanOrEqual(31);
    for (const v of samples.col_1!) {
      expect(v).not.toContain("@");
      expect(v).not.toContain("://");
      expect(/[\d\u0660-\u0669]{7,}/.test(v)).toBe(false);
    }
  });
});

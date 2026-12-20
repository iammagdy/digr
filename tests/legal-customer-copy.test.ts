import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { TERMS } from "../src/lib/legalText";
import { checkCustomerText } from "../src/lib/agentMission/text";

/** The approved first and fifth sections (D-0672): independent literals, never read from the module under test. */
const SECTION_ONE_HEADING = "١. الخدمة";
const SECTION_ONE_BODY =
  "ديجر منصة متخصصة تساعد الباحثين والمؤسسات على تصميم خطط استخراج وتنظيم البيانات من المصادر العامة المتاحة وتنفيذها بعد موافقتهم الصريحة، وتسليم النتائج في ملفات إكسل منظمة أو ملفات جدولية مفصولة بفواصل.";
const SECTION_FIVE_HEADING = "٥. حدود المسؤولية";
const SECTION_FIVE_BODY =
  "نبذل أقصى جهد للتحقق، ولا نضمن حداثة كل معلومة. تقع على العميل مسؤولية استخدام النتائج وفق الأنظمة وشروط المصادر.";

describe("customer legal and brand wording", () => {
  it("section 1 says what is delivered: the organized Excel file or the separated columns, and nothing more", () => {
    expect(TERMS).toHaveLength(6);
    expect(TERMS[0][0]).toBe(SECTION_ONE_HEADING);
    expect(TERMS[0][1]).toBe(SECTION_ONE_BODY);
    expect(TERMS[0][1]).not.toContain("المعتمدة");
    expect(TERMS[0][1]).not.toContain("وموثقة");
    expect(TERMS[0][1]).not.toContain("موثّقة");
    expect(checkCustomerText(TERMS[0][1]).issues).toEqual([]);
  });

  it("section 5 states the liability limit without promising a status for every field", () => {
    expect(TERMS[4][0]).toBe(SECTION_FIVE_HEADING);
    expect(TERMS[4][1]).toBe(SECTION_FIVE_BODY);
    expect(TERMS[4][1]).toContain("لا نضمن حداثة كل معلومة");
    expect(TERMS[4][1]).toContain("مسؤولية استخدام النتائج");
    expect(checkCustomerText(TERMS[4][1]).issues).toEqual([]);
  });

  it("no terms body promises a verification status, and the old fifth heading is gone", () => {
    const bodies = TERMS.map(([, body]) => body).join(" ");
    const headings = TERMS.map(([heading]) => heading).join(" ");
    expect(bodies).not.toContain("حالة التحقق");
    expect(headings).not.toContain("٥. حدود المسؤولية والتحقق المنهجي");
    expect(bodies).not.toContain("معدلات التحقق");
  });

  it("the legal page keeps its own disclaimers", () => {
    const legalPage = readFileSync("src/components/LegalPage.tsx", "utf8");
    expect(legalPage).not.toContain("مسودة للتصميم");
    expect(legalPage).not.toContain("مستشار قانوني");
  });

  it("uses sources-available wording in the visible email footer", () => {
    const templates = readFileSync("src/functions/shared/emailTemplates.ts", "utf8");
    expect(templates).toContain("مصادر متاحة جاهزة للتحليل");
    expect(templates).not.toContain("بيانات عامة جاهزة للتحليل");
  });
});

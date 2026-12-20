import { describe, expect, it } from "vitest";
import { OVERVIEW_PAYMENT_AR } from "../src/components/landing/Overview";
import { PRICING_FAQ_AR } from "../src/lib/pricingPage";
import { PRIVACY, TERMS } from "../src/lib/legalText";
import { checkCustomerText } from "../src/lib/agentMission/text";

/**
 * DT-20261204-launch-ui-fixes PR-3 (wording only), rows 10 and 11 of the launch UX audit. Row 11 touches payment wording: the meaning, every number and every promise stay; only the noun changes
 * from «سجلات» to «النتائج». OWNER GATE: CTO decides before this PR is applied (STEPS-B §5).
 */
describe("row 10: the Terms service clause has no Latin file-format label", () => {
  it("W10 clause 1 names the two file kinds in Arabic only and keeps the rest of the clause", () => {
    const clause = TERMS[0]![1];
    expect(clause).toContain("ملفات إكسل منظمة أو ملفات جدولية مفصولة بفواصل.");
    expect(clause).not.toContain("وموثقة");
    expect(clause).not.toContain("المعتمدة");
    expect(clause).not.toMatch(/[A-Za-z]/);
    expect(clause).toContain("بعد موافقتهم الصريحة");
    expect(clause).toContain("المصادر العامة المتاحة");
  });
});

describe("row 11: the customer-facing explanations say «النتائج» where they said «سجلات»", () => {
  it("W11a the landing payment line: same meaning, same promises", () => {
    expect(OVERVIEW_PAYMENT_AR).toBe("تدفع مقابل ما يُسلَّم فعلًا من النتائج المطابقة فقط. يُحجز مبلغ مؤقت يشمل احتياطيًا، وما لا يُستخدم منه رجع لمحفظتك.");
  });
  it("W11b the pricing answers: same claims, no digits added or lost", () => {
    const [when, less] = [PRICING_FAQ_AR.find(([q]) => q === "متى يُخصم الرصيد؟")!, PRICING_FAQ_AR.find(([q]) => q === "ماذا لو وصلني أقل مما طلبت؟")!];
    expect(when[1]).toBe("لا يُخصم شيء أثناء المحادثة أو إعداد الخطة. عند موافقتك يُحجز مبلغ مؤقت، ثم يُخصم فقط مقابل النتائج المطابقة التي وصلتك فعلًا، والباقي رجع لمحفظتك.");
    expect(less[1]).toBe("تدفع مقابل ما وصلك فقط. إن لم تتوفر نتائج كافية بالمواصفات التي حددتها، الفرق رجع لمحفظتك كاملًا.");
    for (const text of [when[1], less[1]]) expect(text).not.toMatch(/[0-9٠-٩]/);
  });
  it("W11c the privacy clause on technical providers: «النتائج» twice, the caution sentence untouched", () => {
    const clause = PRIVACY.find(([title]) => title === "مقدمو الخدمات التقنية")![1];
    expect(clause).toContain("لجمع النتائج من المصادر المتاحة");
    expect(clause).toContain("وتدقيق ملاءمة النتائج.");
    expect(clause).not.toContain("السجلات");
    expect(clause).toContain("قد لا تعني إتاحة المصدر أن كل قيمة منشورة أو تم التحقق منها مستقلاً.");
  });
  it("W11d counters: the other «سجل» wordings stay as they are (history of queries; one-record capacity line)", () => {
    expect(PRIVACY.find(([title]) => title === "ما نجمعه عنك")![1]).toContain("سجل استفساراتك البحثية");
  });
  it("W11e every changed text still passes the customer-text check", () => {
    const texts = [TERMS[0]![1], OVERVIEW_PAYMENT_AR, ...PRICING_FAQ_AR.map(([, a]) => a), PRIVACY.find(([t]) => t === "مقدمو الخدمات التقنية")![1]];
    for (const t of texts) expect(checkCustomerText(t, { maxChars: 1200 }).issues, t.slice(0, 40)).toEqual([]);
  });
});

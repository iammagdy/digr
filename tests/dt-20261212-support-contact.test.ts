import { describe, expect, it } from "vitest";
import { missionSupportMessageAr, validateSupportMessage } from "../src/lib/supportContact";

describe("DT-20261212-iran-split-p0 (C1): missionSupportMessageAr", () => {
  it("formats the Designer template with request, sawAr, and Arabic date", () => {
    const msg = missionSupportMessageAr({
      requestText: "عايز ١٠ شركات\n  برمجيات في مصر",
      sawAr: "لم تتوفر مصادر كافية.",
      dateAr: "١٢ ديسمبر ٢٠٢٦",
      phase: "unserved",
    });
    expect(msg).toBe(
      "مرحبًا فريق الدعم،\n" +
      "واجهت مشكلة في طلبي:\n" +
      "- الطلب: «عايز ١٠ شركات برمجيات في مصر»\n" +
      "- ما ظهر لي: لم تتوفر مصادر كافية.\n" +
      "- مرجع الطلب: طلب بتاريخ ١٢ ديسمبر ٢٠٢٦\n\n" +
      "تفاصيل إضافية:",
    );
    expect(validateSupportMessage({ name: "أحمد", email: "a@example.com", message: msg }).ok).toBe(true);
  });

  it("cuts long requestText at 300 chars with ellipsis", () => {
    const longReq = "ش".repeat(350);
    const msg = missionSupportMessageAr({ requestText: longReq, sawAr: "توقف التنفيذ.", dateAr: "١٢ ديسمبر ٢٠٢٦", phase: "failed" });
    expect(msg).toContain(`«${"ش".repeat(300)}…»`);
  });

  it("uses the failed-plan sawAr fallback ONLY for failed or unserved phases (P2-4)", () => {
    const unserved = missionSupportMessageAr({ requestText: "طلب", sawAr: "", dateAr: "١٢ ديسمبر ٢٠٢٦", phase: "unserved" });
    expect(unserved).toContain("- ما ظهر لي: تعذّر تجهيز خطة للطلب.");

    const failed = missionSupportMessageAr({ requestText: "طلب", sawAr: null, dateAr: "١٢ ديسمبر ٢٠٢٦", phase: "failed" });
    expect(failed).toContain("- ما ظهر لي: تعذّر تجهيز خطة للطلب.");

    const running = missionSupportMessageAr({ requestText: "طلب", sawAr: "", dateAr: "١٢ ديسمبر ٢٠٢٦", phase: "planning" });
    expect(running).not.toContain("- ما ظهر لي:");
    expect(running).not.toContain("تعذّر تجهيز خطة للطلب.");

    const done = missionSupportMessageAr({ requestText: "طلب", sawAr: "", dateAr: "١٢ ديسمبر ٢٠٢٦", phase: "done" });
    expect(done).not.toContain("- ما ظهر لي:");
  });

  it("omits the date line when dateAr is empty", () => {
    const msg = missionSupportMessageAr({ requestText: "طلب", sawAr: "انتهت المهلة.", dateAr: "", phase: "failed" });
    expect(msg).not.toContain("مرجع الطلب");
  });

  it("never exceeds 4000 chars and still passes validateSupportMessage", () => {
    const msg = missionSupportMessageAr({
      requestText: "طلب طويل",
      sawAr: "س".repeat(4500),
      dateAr: "١٢ ديسمبر ٢٠٢٦",
      phase: "failed",
    });
    expect(msg.length).toBeLessThanOrEqual(4000);
    expect(msg.endsWith("تفاصيل إضافية:")).toBe(true);
    expect(validateSupportMessage({ name: "أحمد", email: "a@example.com", message: msg }).ok).toBe(true);
  });
});

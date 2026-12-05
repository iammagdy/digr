import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * DT-20261205-launch-polish. Item 8: the signed-in requests page said «لم تتوفر سجلات كافية» on a request whose hold was released; the product word for what a customer receives is «نتائج»
 * (the same swap #769/#771 made on the public pages). Item 10: the admin note under «حساب أعمال موثّق» describes a gate that no longer exists.
 * The page and the admin sheet are read as text, the way tests/requests-page-replay.test.ts reads the same page.
 */
const page = readFileSync("src/app/dashboard/requests/page.tsx", "utf8");
const sheet = readFileSync("src/components/admin/UserSheet.tsx", "utf8");
const gate = readFileSync("src/lib/treg/dataPolicy.ts", "utf8");

describe("item 8: «سجلات» -> «النتائج» on the requests page (wording only)", () => {
  it("MUST PASS: the refunded request reads «لم تتوفر نتائج كافية — » + the released-hold sentence, and no «سجلات» is left on the page", () => {
    expect(page).toContain("return `لم تتوفر نتائج كافية — ${released}`;");
    expect(page).not.toContain("لم تتوفر سجلات كافية");
    expect(page.split("\n").filter((l) => !l.trim().startsWith("//")).join("\n")).not.toContain("سجلات");
  });
  it("COUNTER: the released-hold sentence next to it is byte-identical (no number or money meaning changed), and the other «سجل» wordings on the page (a different sentence, not ordered) are untouched", () => {
    expect(page).toContain("const released = `رجع لمحفظتك: ${pointsAr(reservedCredits)} كاملة، ولم يُخصم منك شيء.`;");
    expect(page).toContain("لم يصل أي سجل، لذلك لا توجد ملفات بيانات لهذا الطلب");
  });
});

describe("item 10: the stale admin note under «حساب أعمال موثّق» is gone, the control stays", () => {
  it("MUST PASS: the sentence about sensitive services after stating the purpose, and its words, are no longer in the sheet", () => {
    expect(sheet).not.toContain("الحساب الموثّق يستطيع طلب الخدمات الحسّاسة");
    expect(sheet).not.toContain("وكل استعلام يُسجَّل");
  });
  it("COUNTER: the section, its heading, the toggle (aria-pressed), its status line and the badge stay; the flag is still stored, so nothing else changes", () => {
    expect(sheet).toContain("حساب أعمال موثّق</h3>");
    expect(sheet).toContain("onClick={toggleVerified}");
    expect(sheet).toContain("aria-pressed={vb?.verified === true}");
    expect(sheet).toContain("تم توثيق الحساب كحساب أعمال.");
    expect(sheet).toContain("verified: vb?.verified === true");
  });
  it("EVIDENCE the note was false: `mayUseSensitive` lets every account through, so the flag gates nothing today (if this changes, the note may be needed again)", () => {
    expect(gate).toMatch(/export function mayUseSensitive\([^)]*\): boolean \{\s*return true;\s*\}/);
  });
});

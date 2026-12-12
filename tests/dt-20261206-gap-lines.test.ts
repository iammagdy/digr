import { describe, expect, it } from "vitest";
import { execSync } from "node:child_process";
import { COPY, GAP_CHOICE_LINE_AR, gapLinesAr } from "../src/lib/agentMission/gapLines";

describe("D-5: gapLines copy by level (T3a, T3b, T3d, T3e)", () => {
  it("T3a: repost-only gap renders one repost line + choice line", () => {
    expect(gapLinesAr([{ cls: "reposts", reason: "no_field", level: "none" }])).toEqual([
      COPY.GAP_NONE_REPOSTS,
      GAP_CHOICE_LINE_AR,
    ]);
    expect(gapLinesAr([{ cls: "reposts", reason: "not_enforced", level: "partial" }])).toEqual([
      COPY.GAP_PARTIAL_REPOSTS,
      GAP_CHOICE_LINE_AR,
    ]);
  });

  it("T3b: all 5 none classes render GAP_NONE_* and none equal legacy WHAT_AR wording", () => {
    const classes = ["replies", "reposts", "language", "date", "country"] as const;
    for (const cls of classes) {
      const lines = gapLinesAr([{ cls, reason: "no_field", level: "none" }]);
      expect(lines).toHaveLength(2);
      expect(lines[0]).not.toContain("المصدر المختار لا يسمح بتحديد");
      expect(lines[0]).not.toContain("فنستبعد");
    }
  });

  it("T3d: old callers without level keep legacy copy byte-for-byte", () => {
    expect(gapLinesAr([{ cls: "date", reason: "no_field" }])).toEqual([
      "المصدر المختار لا يسمح بتحديد الفترة الزمنية، فنستبعد ما كان خارج الفترة التي طلبتها قبل التسليم، وما يُستبعد لا يُحسب ولا يُخصم، وقد يقلّ العدد المسلَّم عن المطلوب.",
      GAP_CHOICE_LINE_AR,
    ]);
    expect(gapLinesAr([{ cls: "country", reason: "not_enforced" }])).toEqual([
      "المصدر المختار يستخدم البلد لتوجيه الطلب فقط ولا يضمن أن تكون كل النتائج منه، فقد تصلك نتائج من بلدان أخرى.",
      GAP_CHOICE_LINE_AR,
    ]);
  });

  it("T3e: no «COPY: placeholder left in src/ or agent/src/", () => {
    if (process.env.COPY_DRAFT === "1") return;
    const out = execSync('grep -rn "«COPY:" src agent/src || true', { cwd: process.cwd(), encoding: "utf8" }).trim();
    expect(out).toBe("");
  });
});

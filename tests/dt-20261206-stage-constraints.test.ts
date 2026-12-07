import { describe, expect, it } from "vitest";
import { compileStageConstraints } from "../src/lib/agentMission/stageConstraints";
import { assumptionLinesShown } from "../src/lib/agentMission/filters";

const shape = (isChild = false) => ({
  columns: [{ key: "text", title_ar: "النص" }],
  textColumns: ["text"],
  isChild,
  unitAr: isChild ? "تعليق" : "تغريدة",
});

describe("D-6: compileStageConstraints (T2e, T2f, T2g totality)", () => {
  it("T2e: primary has reply flag, alternate has text only -> partial filter, no full condition line, gap emitted", () => {
    const r = compileStageConstraints(
      { period: null, language: null, country: null, exclude: ["replies"] },
      [{ mappedKeys: ["is_reply", "text"] }, { mappedKeys: ["text"] }],
      shape(false),
      ["is_reply", "text"],
    );
    expect(r.constraints).toEqual([{ kind: "exclude_replies", value: true, level: "partial", recipes: 2 }]);
    expect(r.filters).toHaveLength(1);
    expect(r.filters[0].level).toBe("partial");
    expect(r.gaps).toEqual([{ cls: "replies", reason: "not_enforced", level: "partial" }]);
    expect(assumptionLinesShown([], r.filters)).toEqual([]);
  });

  it("T2f: web fallback with mappedKeys: null -> demotes to none, no filter, no_field gap", () => {
    const r = compileStageConstraints(
      { period: { from: "2026-12-01", to: "2026-12-06" }, language: null, country: null, exclude: [] },
      [{ mappedKeys: ["created_at", "text"] }, { mappedKeys: null }],
      shape(false),
      ["created_at", "text"],
    );
    expect(r.constraints).toEqual([{ kind: "period", value: { from: "2026-12-01", to: "2026-12-06" }, level: "none", recipes: 2 }]);
    expect(r.filters).toEqual([]);
    expect(r.gaps).toEqual([{ cls: "date", reason: "no_field", level: "none" }]);
  });

  it("T2g totality: every declared ask item is in constraints; filters iff level != none; gaps iff level != full", () => {
    const r = compileStageConstraints(
      { period: { from: "2026-12-01", to: "2026-12-06" }, language: "en", country: "EG", exclude: ["replies", "reposts"] },
      [{ mappedKeys: ["is_reply", "lang", "created_at", "text"] }],
      shape(true),
      ["is_reply", "lang", "created_at", "text"],
    );
    expect(r.constraints.map((c) => c.kind)).toEqual(["exclude_replies", "exclude_reposts", "language", "period", "place"]);
    for (const c of r.constraints) {
      const hasFilter = r.filters.some((f) => f.kind === c.kind);
      expect(hasFilter).toBe(c.level !== "none");
    }
    const nonFull = r.constraints.filter((c) => c.level !== "full");
    expect(r.gaps).toHaveLength(nonFull.length);
    expect(r.gaps.every((g) => g.unit_ar === "تعليق")).toBe(true);
  });
});

import { describe, expect, it } from "vitest";
import { RAW_CHILD_ENFORCED_KINDS, RAW_ROOT_ENFORCED_KINDS, recipeLevel, stageLevel, type RecipeKeys, type StageShape } from "../src/lib/agentMission/enforcement";
import { MARK_FILTER_KINDS } from "../src/lib/agentMission/rawMarks";
import type { FilterKind } from "../src/lib/agentMission/filters";

describe("D-1: enforcement.ts shared table and T2g level matrix", () => {
  it("MARK_FILTER_KINDS is a subset of RAW_ROOT_ENFORCED_KINDS", () => {
    for (const k of MARK_FILTER_KINDS) expect(RAW_ROOT_ENFORCED_KINDS).toContain(k);
    expect(RAW_CHILD_ENFORCED_KINDS).toEqual(["exclude_replies", "exclude_reposts", "period"]);
  });

  const shapeOf = (isChild: boolean): StageShape => ({
    columns: [{ key: "text", title_ar: "النص" }],
    textColumns: ["text"],
    isChild,
  });

  const KINDS: ReadonlyArray<{ kind: FilterKind; lang: "ar" | "en" | null; flagKey: string }> = [
    { kind: "exclude_replies", lang: null, flagKey: "is_reply" },
    { kind: "exclude_reposts", lang: null, flagKey: "is_repost" },
    { kind: "language", lang: "ar", flagKey: "lang" },
    { kind: "language", lang: "en", flagKey: "lang" },
    { kind: "period", lang: null, flagKey: "created_at" },
    { kind: "place", lang: null, flagKey: "country" },
  ];

  it("T2g matrix: kind x evidence x mode x multi-recipe minimum", () => {
    for (const { kind, lang, flagKey } of KINDS) {
      const fullKeys: RecipeKeys = { mappedKeys: [flagKey, "text"] };
      const textOnly: RecipeKeys = { mappedKeys: ["text"] };
      const noEv: RecipeKeys = { mappedKeys: ["id"] };
      const unrec: RecipeKeys = { mappedKeys: null };

      const root = shapeOf(false);
      const child = shapeOf(true);

      const expectedPartial = kind === "exclude_replies" || kind === "exclude_reposts" || kind === "language";
      expect(recipeLevel(kind, lang, fullKeys, root)).toBe("full");
      expect(recipeLevel(kind, lang, textOnly, root)).toBe(expectedPartial ? "partial" : "none");
      expect(recipeLevel(kind, lang, noEv, { columns: [], isChild: false })).toBe("none");
      expect(recipeLevel(kind, lang, unrec, root)).toBe("none");

      // Root stage
      expect(stageLevel(kind, lang, [fullKeys], root)).toBe("full");
      expect(stageLevel(kind, lang, [fullKeys, textOnly], root)).toBe(expectedPartial ? "partial" : "none");
      expect(stageLevel(kind, lang, [fullKeys, unrec], root)).toBe("none");

      // Child stage: language and place are always none; replies/reposts/period enforce
      const childAllowed = kind === "exclude_replies" || kind === "exclude_reposts" || kind === "period";
      expect(stageLevel(kind, lang, [fullKeys], child)).toBe(childAllowed ? "full" : "none");
      expect(stageLevel(kind, lang, [fullKeys, textOnly], child)).toBe(childAllowed ? (expectedPartial ? "partial" : "none") : "none");
    }
    expect(recipeLevel("language", "other", { mappedKeys: ["lang", "text"] }, shapeOf(false))).toBe("none");
  });
});

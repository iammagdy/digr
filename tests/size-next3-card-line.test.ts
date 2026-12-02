import { describe, expect, it } from "vitest";
import { notSureLineAr, OUTAGE_LINE_AR, withCardAudit } from "../agent/src/cardAudit";
import type { PlannerModel } from "../agent/src/llmPlanner/planner";
import { loadTregCatalog } from "../src/lib/treg/catalog";
import { planOf, SIZE_QUOTE, SIZE_REQUEST } from "./helpers/routeCardFixtures";

const catalog = loadTregCatalog();
const REVIEWS_QUOTE = "ويكون عندهم ٢٠٠ تقييم";
const EXTRA_SAID = `${SIZE_REQUEST} ${REVIEWS_QUOTE}`;

function strictSize(proofOf: (min: number, max: number) => boolean = () => true) {
  return {
    strict: true as const,
    ask: { quote: SIZE_QUOTE, min: 51, max: 200 },
    proofOf,
  };
}

describe("DT-20261202-size-next3 (2, D-0389): cardAudit unaskedDropped honest line", () => {
  it("L1: audit names reviews condition (column '') plus size quote -> exactly one honest line (reviews)", async () => {
    const plan = planOf({ employees: [60, 120] });
    const model: PlannerModel = async () => ({
      input: {
        conditions: [
          { quote: SIZE_QUOTE, column: "", kind: "between", min: 51, max: 200 },
          { quote: REVIEWS_QUOTE, column: "", kind: "at_least", min: 200, max: 0 },
        ],
        claim_lines: [],
      },
      costUsd: 0.001,
    });
    const res = await withCardAudit({
      plan,
      said: [EXTRA_SAID],
      model,
      catalog,
      size: strictSize(),
      unaskedDropped: true,
    } as Parameters<typeof withCardAudit>[0]);

    const expectedLine = notSureLineAr(REVIEWS_QUOTE);
    const honestLines = (res.plan.notes_ar ?? []).filter((l) => l === expectedLine || l === OUTAGE_LINE_AR || l.includes("مش متأكدين"));
    expect(res.outcome).toBe("fixed");
    expect(honestLines).toEqual([expectedLine]);
  });

  it("L1b: when audit backs conditions (empty applied0.honest) + unaskedDropped, extraLine skips size quote and names reviews condition", async () => {
    const plan = planOf({ employees: [60, 120] });
    const model: PlannerModel = async () => ({
      input: {
        conditions: [
          { quote: SIZE_QUOTE, column: "", kind: "between", min: 51, max: 200 },
          { quote: REVIEWS_QUOTE, column: "", kind: "between", min: 200, max: 200 },
        ],
        claim_lines: [],
      },
      costUsd: 0.001,
    });
    const res = await withCardAudit({
      plan,
      said: [EXTRA_SAID],
      model,
      catalog,
      size: strictSize(),
      unaskedDropped: true,
    } as Parameters<typeof withCardAudit>[0]);

    const expectedLine = notSureLineAr(REVIEWS_QUOTE);
    const honestLines = (res.plan.notes_ar ?? []).filter((l) => l === expectedLine || l === OUTAGE_LINE_AR || l.includes("مش متأكدين"));
    expect(res.outcome).toBe("fixed");
    expect(honestLines).toEqual([expectedLine]);
  });

  it("L2: empty audit + unaskedDropped -> exactly [OUTAGE_LINE_AR] honest", async () => {
    const plan = planOf({ employees: [60, 120] });
    const model: PlannerModel = async () => ({
      input: { conditions: [], claim_lines: [] },
      costUsd: 0.001,
    });
    const res = await withCardAudit({
      plan,
      said: [EXTRA_SAID],
      model,
      catalog,
      size: strictSize(),
      unaskedDropped: true,
    } as Parameters<typeof withCardAudit>[0]);

    const honestLines = (res.plan.notes_ar ?? []).filter((l) => l === OUTAGE_LINE_AR || l.includes("مش متأكدين"));
    expect(res.outcome).toBe("fixed");
    expect(honestLines).toEqual([OUTAGE_LINE_AR]);
  });

  it("L3: unaskedDropped absent -> byte-identical to baseline result", async () => {
    const plan = planOf({ employees: [60, 120] });
    const model: PlannerModel = async () => ({
      input: { conditions: [], claim_lines: [] },
      costUsd: 0.001,
    });
    const baseline = await withCardAudit({
      plan,
      said: [EXTRA_SAID],
      model,
      catalog,
      size: strictSize(),
    });
    const withoutFlag = await withCardAudit({
      plan,
      said: [EXTRA_SAID],
      model,
      catalog,
      size: strictSize(),
      unaskedDropped: false,
    } as Parameters<typeof withCardAudit>[0]);

    expect(withoutFlag).toEqual(baseline);
  });

  it("L4: audit already left an honest line -> no second honest line added", async () => {
    const plan = planOf({ employees: [60, 120] });
    const otherQuote = "عندهم ٣ فروع";
    const model: PlannerModel = async () => ({
      input: {
        conditions: [
          { quote: otherQuote, column: "employees", kind: "at_least", min: 3, max: 0 },
        ],
        claim_lines: [],
      },
      costUsd: 0.001,
    });
    const res = await withCardAudit({
      plan,
      said: [`${EXTRA_SAID} ${otherQuote}`],
      model,
      catalog,
      size: strictSize(),
      unaskedDropped: true,
    } as Parameters<typeof withCardAudit>[0]);

    const expectedLine = notSureLineAr(otherQuote);
    const honestLines = (res.plan.notes_ar ?? []).filter((l) => l === OUTAGE_LINE_AR || l.includes("مش متأكدين"));
    expect(res.outcome).toBe("fixed");
    expect(honestLines).toEqual([expectedLine]);
  });
});

import { describe, expect, it } from "vitest";
import { createMemoryStore } from "../agent/src/memoryStore";
import { ingestRows, type IngestDeps } from "../agent/src/items/ingest";
import { ItemStore } from "../agent/src/items/itemStore";
import { hasWrittenBody } from "../agent/src/items/writtenBody";
import { billedUnits } from "../src/lib/agentMission/billableRows";
import type { PricedPlan } from "../src/lib/agentMission/plan";
import { priceMissionByCode } from "../src/lib/agentMission/price";
import { stagePriceInputs } from "../src/lib/agentMission/plan";
import { REVIEWS_ID, SEARCH_ID, FIRST_WRITTEN, W_WRITTEN, bodyOk, lookupFieldMaps, lookupReviewsPlan, lookupToolChoices, mappedReview, rowsOf, runScript, spansWrittenOnly, type Recorded, type Script } from "./fixtures/dt-20261213-reviews-few/harness";

/**
 * DT-20261213-reviews-few PR-2 (BUILD-CONDITIONS B1/B2, PLAN-v2 3.4-C): the planner replays against the anonymized fixture. The model is scripted by tool name; the pages are the fixture's.
 */
const ALL = rowsOf("reviews_page.json");
const WRITTEN = ALL.filter((r) => String(r.text).trim() !== "");
const STAR_ONLY = ALL.filter((r) => String(r.text).trim() === "");
const stageOf = (r: Recorded, key = "reviews"): any => (r.result.kind === "plan" ? r.result.plan.stages.find((s) => s.key === key) : undefined);

/** the stage's rows through ingest, then the bill (settlement unit = billedUnits of the accepted rows) */
async function deliver(plan: PricedPlan, rows: Array<Record<string, unknown>>) {
  const stage: any = plan.stages.find((s) => s.key === "reviews")!;
  const items = await ItemStore.open(createMemoryStore(), "msn_rvf");
  const deps: IngestDeps = { items, plan, addEvent: async () => undefined };
  await ingestRows(deps, stage, rows.map(mappedReview), { raw: true, now: Date.parse("2026-12-13T12:00:00Z"), targetRows: stage.planned_rows });
  const accepted = items.acceptedRows("reviews") as Array<Record<string, unknown>>;
  const billed = billedUnits({ delivered: accepted.length, unbilledTotal: 0, unbilledInGroup: 0, stageCounts: null } as never).deliveredUnits;
  return { accepted, billed, excluded: items.excludedItems("reviews") };
}

/** a lookup child asked for the written reviews only, the reviews page ends after six rows: ONE written, five star-only */
const SIX = [WRITTEN[0]!, ...STAR_ONLY.slice(0, 5)];
const writtenOnlyScript = (over: Partial<Script> = {}, planOver: Parameters<typeof lookupReviewsPlan>[0] = {}): Script => ({
  words: [W_WRITTEN],
  answers: {
    request_plan: [lookupReviewsPlan({ total: 5, ...planOver })],
    item_conditions: [spansWrittenOnly()],
    body_check: [bodyOk(FIRST_WRITTEN())],
    tool_choice: lookupToolChoices(),
    field_map: lookupFieldMaps(),
    pick_item: [{ index: 1 }],
  },
  pages: { [SEARCH_ID]: { rows: rowsOf("lookup_search.json") }, [REVIEWS_ID]: { rows: SIX } },
  ...over,
});

describe("B1: taking what was found keeps the proved written-only condition (HoCR r2 P0-1/P0-3)", () => {
  it("two turns: 5 written reviews asked, the page ends with 6 rows (1 written, 5 star-only): the question, then «take what exists» → a 1-row card with the stored filter; the workbook and the bill hold 1 row and 0 star-only rows", async () => {
    const t1 = await runScript(writtenOnlyScript());
    expect(t1.result.kind).toBe("question");
    if (t1.result.kind !== "question") return;
    expect(t1.result.scout).toBe(true);
    const snapshot = t1.result.scoutSnapshot;
    expect(snapshot?.length).toBeGreaterThan(0);

    const t2 = await runScript(writtenOnlyScript({
      words: [W_WRITTEN, "سلّمني الموجود"],
      priorScout: JSON.parse(JSON.stringify(snapshot)),
      exchanges: [{ question: t1.result.question_ar, answer: "سلّمني الموجود" }],
      answers: {
        request_plan: [lookupReviewsPlan({ total: 5, accepts: true })],
        // the button answer is not covered by the customer's words, so a fresh read of the conditions is null: the conditions must come from the first turn
        item_conditions: [null],
        body_check: [bodyOk(FIRST_WRITTEN())],
        tool_choice: lookupToolChoices(), field_map: lookupFieldMaps(), pick_item: [{ index: 1 }],
      },
    }));
    expect(t2.result.kind).toBe("plan");
    if (t2.result.kind !== "plan") return;
    const stage = stageOf(t2);
    expect(stage.planned_rows).toBe(1);
    expect(stage.text_required).toBe(true);
    expect(stage.parent_key ?? null).toBeNull();
    const got = await deliver(t2.result.plan, SIX);
    expect(got.accepted).toHaveLength(1);
    expect(got.accepted.every(hasWrittenBody)).toBe(true);
    expect(got.billed).toBe(1);
    // the card never prices more than the one written review that exists
    expect(t2.result.plan.price.deliveredRows).toBe(1);
    expect(t2.result.plan.price).toEqual(priceMissionByCode(stagePriceInputs(t2.result.plan.stages as never)));
  });
});

describe("B2: an owner's reply is never the review's body", () => {
  /** every review has a blank body and an owner reply; the model maps the owner reply to `text` and nothing else reads that path */
  const replyRows = STAR_ONLY.filter((r) => String(r.ownerResponse).trim() !== "").slice(0, 6);
  it("(a) blank body + owner reply uniquely mapped to text: the model says the column is not the author's words → nothing is planned for the step, nothing is billed", async () => {
    const r = await runScript(writtenOnlyScript({
      answers: {
        request_plan: [lookupReviewsPlan({ total: 5 })], item_conditions: [spansWrittenOnly()],
        body_check: [{ author_written: false, quote: String(replyRows[0]!.ownerResponse) }],
        tool_choice: lookupToolChoices(),
        field_map: [lookupFieldMaps()[0], { fields: { id: ["reviewId"], text: ["ownerResponse"], rating: ["rating"] }, extra: [] }],
        pick_item: [{ index: 1 }],
      },
      pages: { [SEARCH_ID]: { rows: rowsOf("lookup_search.json") }, [REVIEWS_ID]: { rows: replyRows } },
    }));
    if (r.result.kind === "plan") {
      const got = await deliver(r.result.plan, replyRows);
      expect(got.billed).toBe(0);
      expect(got.accepted).toHaveLength(0);
    } else {
      expect(r.result.kind).not.toBe("plan");
    }
    expect(r.logs.join("\n")).toMatch(/body_not_proven|body_unproven/);
  });
  it("(b) the owner reply is also supplied as an extra on the same path: normalization removes the duplicate, the raw mapping still fails the proof", async () => {
    const r = await runScript(writtenOnlyScript({
      answers: {
        request_plan: [lookupReviewsPlan({ total: 5 })], item_conditions: [spansWrittenOnly()],
        // even a model that vouches for the column cannot save a mapping that reads the path twice
        body_check: [bodyOk(String(replyRows[0]!.ownerResponse))],
        tool_choice: lookupToolChoices(),
        field_map: [lookupFieldMaps()[0], { fields: { id: ["reviewId"], text: ["ownerResponse"], rating: ["rating"] }, extra: [{ key: "owner_reply", title_ar: "رد المالك", path: ["ownerResponse"] }] }],
        pick_item: [{ index: 1 }],
      },
      pages: { [SEARCH_ID]: { rows: rowsOf("lookup_search.json") }, [REVIEWS_ID]: { rows: replyRows } },
    }));
    if (r.result.kind === "plan") {
      const got = await deliver(r.result.plan, replyRows);
      expect(got.billed).toBe(0);
    } else {
      expect(r.result.kind).not.toBe("plan");
    }
    expect(r.logs.join("\n")).toMatch(/body_not_proven|body_unproven/);
  });
  it("(c) a stars-only row is excluded and never billed, a written one is delivered", async () => {
    const r = await runScript(writtenOnlyScript());
    expect(r.result.kind === "plan" || r.result.kind === "question").toBe(true);
    const t2 = await runScript(writtenOnlyScript({}, { total: 1 }));
    expect(t2.result.kind).toBe("plan");
    if (t2.result.kind !== "plan") return;
    const got = await deliver(t2.result.plan, SIX);
    expect(got.accepted).toHaveLength(1);
    expect(got.excluded.filter((i) => i.reason === "no_text")).toHaveLength(5);
    expect(got.billed).toBe(1);
  });
});

describe("B1: the count the customer is charged for is the observed written count", () => {
  it("«take what exists» with no scout available (limit reached): the card is clamped to the 1 written review that was read, never 5", async () => {
    const t1 = await runScript(writtenOnlyScript());
    expect(t1.result.kind).toBe("question");
    if (t1.result.kind !== "question") return;
    const t = await runScript(writtenOnlyScript({
      words: [W_WRITTEN, "سلّمني الموجود"], scoutAllowed: false,
      answers: { request_plan: [lookupReviewsPlan({ total: 5, accepts: true })], item_conditions: [null], body_check: [bodyOk(FIRST_WRITTEN())], tool_choice: lookupToolChoices(), field_map: lookupFieldMaps(), pick_item: [{ index: 1 }] },
      priorScout: JSON.parse(JSON.stringify(t1.result.scoutSnapshot)),
    }));
    expect(t.result.kind).toBe("plan");
    if (t.result.kind !== "plan") return;
    expect(stageOf(t).planned_rows).toBe(1);
    expect(stageOf(t).text_required).toBe(true);
  });
  it("R3 written-only, count 5, terminal page with 5+ written rows: no judge call, text_required, no relevance, the written-only note, billed = the written rows only", async () => {
    const page = [...WRITTEN.slice(0, 6), ...STAR_ONLY.slice(0, 6)];
    const r = await runScript(writtenOnlyScript({ pages: { [SEARCH_ID]: { rows: rowsOf("lookup_search.json") }, [REVIEWS_ID]: { rows: page } } }));
    expect(r.result.kind).toBe("plan");
    if (r.result.kind !== "plan") return;
    const st = stageOf(r);
    expect(r.calls.filter((c) => c.tool === "judge_sample")).toHaveLength(0);
    expect(st.text_required).toBe(true);
    expect(st.relevance).toBeUndefined();
    expect(st.parent_key ?? null).toBeNull();
    expect(JSON.stringify(r.result.plan)).toContain("نسلّم المكتوب فقط");
    const got = await deliver(r.result.plan, page);
    expect(got.accepted.every(hasWrittenBody)).toBe(true);
    expect(got.billed).toBe(got.accepted.length);
    expect(got.billed).toBeLessThanOrEqual(5);
  });
});

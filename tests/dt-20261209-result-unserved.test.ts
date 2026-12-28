import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { customerPlanView, validateAndPricePlan, unservedStepLineAr, unservedResultLineAr, type PlanLookup } from "../src/lib/agentMission/plan";
import { customerMissionView, type MissionRowForCustomer } from "../src/lib/agentMission/customerView";
import { deliveredChargedLineAr } from "../src/lib/jobs/requestStatus";
import { AgentMissionCardBody } from "../src/components/mission/AgentMissionCard";
import { checkCustomerText } from "../src/lib/agentMission/text";

// DT-20261209-partial-delivery-r2 (O4): after the delivery the result card says again, one plain line per part, what the plan left out and why (plan.unserved_steps, the plan card's own words)
const calls = new Map([["call_0001", { id: "call_0001", endpointId: "x.x.search-posts-all", ok: true, costUsd: 0.05, rows: 10, durationMs: 3000 }]]);
const lookup: PlanLookup = { call: (id) => calls.get(id) ?? null, evidenceText: () => "9000 https://x.example/p/9000", endpointAllowed: () => true };
function basePlan() {
  const checked = validateAndPricePlan({
    summary_ar: "ستحصل على منشورات القهوة.",
    stages: [{ key: "posts", title_ar: "المنشورات", endpoint_id: "x.x.search-posts-all", expected_rows: 20, parent_key: null, deliver: true,
      columns: [{ key: "text", title_ar: "النص" }, { key: "url", title_ar: "الرابط" }], sample_rows: [{ text: "post 0", url: "https://x.example/p/9000" }], measured_by: ["call_0001"] }],
  }, lookup);
  if (!checked.ok) throw new Error(checked.issues.join("; "));
  return checked.plan;
}
// the two producers of plan.unserved_steps: a tool that could not serve a step (keyed, code words) and a part the model said the index cannot give (the plan card's disclosure)
const TOOL_STEP = { key: "replies", what_ar: "الردود", reason_ar: "جرّبنا الأدوات المتاحة لهذه الخطوة فلم تُعطِ نتائج الآن، فلن تُضاف ولن تُحسب في السعر." };
const MODEL_PART = { what_ar: "قائمة بأسماء من شاهدوا كل فيديو", reason_ar: "المنصة لا تنشر أسماء من شاهدوا الفيديوهات." };
const planWith = (unserved?: Array<{ what_ar: string; reason_ar: string }>) => ({ ...basePlan(), ...(unserved ? { unserved_steps: unserved } : {}) });
const row = (plan_public: unknown, over: Partial<MissionRowForCustomer> = {}): MissionRowForCustomer => ({ id: "msn_r2000001", status: "completed", question_ar: null, plan_public, reserved_points: 100, unit_price_points: 5, delivered_units: 19, charged_points: 95, summary_ar: null, files: [{ name: "result.xlsx", kind: "xlsx" }, { name: "result.csv", kind: "csv" }], created_at: "2026-12-09T10:00:00Z", ...over });
const html = (view: ReturnType<typeof customerMissionView>) => renderToStaticMarkup(createElement(AgentMissionCardBody, { view, isGuest: false }));
const count = (text: string, part: string): number => text.split(part).length - 1;

describe("R2: the public plan carries one result line per unserved step", () => {
  it("MUST-PASS 1 (plan side): one line per part, in the plan card's own words (what + reason), the plan-card lines unchanged", () => {
    const view = customerPlanView(planWith([TOOL_STEP, MODEL_PART]) as never);
    expect(view.unserved_result_ar).toEqual([
      "لم نتمكّن من جلب: «الردود» — السبب: جرّبنا الأدوات المتاحة لهذه الخطوة فلم تُعطِ نتائج الآن، فلن تُضاف ولن تُحسب في السعر.",
      "لم نتمكّن من جلب: «قائمة بأسماء من شاهدوا كل فيديو» — السبب: المنصة لا تنشر أسماء من شاهدوا الفيديوهات.",
    ]);
    expect(view.unserved_result_ar).toEqual([TOOL_STEP, MODEL_PART].map((u) => unservedResultLineAr(u)));
    expect(view.unserved_ar).toEqual([TOOL_STEP, MODEL_PART].map((u) => unservedStepLineAr(u)));
  });
  it("MUST-PASS 2 (plan side): no unserved step (absent or empty) → the key is absent and the public plan is byte-identical", () => {
    const none = customerPlanView(planWith() as never);
    const empty = customerPlanView(planWith([]) as never);
    expect("unserved_result_ar" in none).toBe(false);
    expect("unserved_ar" in none).toBe(false);
    expect(JSON.stringify(empty)).toBe(JSON.stringify(none));
  });
  it("MUST-PASS 4: the line is built from the step's own two texts only (no word test, no provider name), and ends the reason with one full stop", () => {
    expect(unservedResultLineAr({ what_ar: "س", reason_ar: "ص،  " })).toBe("لم نتمكّن من جلب: «س» — السبب: ص.");
    expect(unservedResultLineAr({ what_ar: "س", reason_ar: "ص." })).toBe("لم نتمكّن من جلب: «س» — السبب: ص.");
    const src = readFileSync(new URL("../src/lib/agentMission/plan.ts", import.meta.url), "utf8");
    const body = src.slice(src.indexOf("export const unservedResultLineAr"), src.indexOf("\n", src.indexOf("export const unservedResultLineAr")));
    expect(body).not.toMatch(/\.test\(|\.match\(|includes\(|RegExp/);
  });
});

describe("R2: the result card after delivery", () => {
  const partialPublic = (unserved?: Array<{ what_ar: string; reason_ar: string }>) => customerPlanView(planWith(unserved) as never);
  it("MUST-PASS 1: a partial mission → the line appears ONCE per part on the result card (view + card)", () => {
    const v = customerMissionView({ mission: row(partialPublic([TOOL_STEP, MODEL_PART])), events: [] });
    expect(v.phase).toBe("partial");
    expect(v.unservedResultAr).toHaveLength(2);
    const out = html(v);
    for (const line of v.unservedResultAr ?? []) expect(count(out, line)).toBe(1);
    expect(out).toContain('data-testid="agent-unserved-result"');
    // the card's pre-approval box and its approve-without button are for the plan, not for the result
    expect(out).not.toContain('data-testid="agent-unserved"');
    expect(out).not.toContain('data-testid="agent-unserved-choice"');
  });
  it("MUST-PASS 1 (done): a delivery that fills the request while a part is missing is told too", () => {
    const v = customerMissionView({ mission: row(partialPublic([MODEL_PART]), { delivered_units: 20, charged_points: 100 }), events: [] });
    expect(v.phase).toBe("done");
    expect(count(html(v), v.unservedResultAr![0])).toBe(1);
  });
  it("MUST-PASS 2: no unserved step → no block, and the card is byte-identical to the card with the block taken out", () => {
    const without = customerMissionView({ mission: row(partialPublic()), events: [] });
    expect("unservedResultAr" in without).toBe(false);
    const htmlWithout = html(without);
    expect(htmlWithout).not.toContain("agent-unserved-result");
    const withLine = customerMissionView({ mission: row(partialPublic([MODEL_PART])), events: [] });
    const block = /<div class="[^"]*" role="note" data-testid="agent-unserved-result">[\s\S]*?<\/ul><\/div>/.exec(html(withLine))?.[0];
    expect(block).toBeTruthy();
    expect(html(withLine).replace(block!, "")).toBe(htmlWithout);
  });
  it("MUST-PASS 3: the money lines are pinned: the same words, numbers and order with or without an unserved part; the new line is NOT among them", () => {
    const a = customerMissionView({ mission: row(partialPublic()), events: [] });
    const b = customerMissionView({ mission: row(partialPublic([TOOL_STEP, MODEL_PART])), events: [] });
    expect(b.resultLinesAr).toEqual(a.resultLinesAr);
    expect(b.endLineAr).toBe(a.endLineAr);
    expect(b.fileRowsAr).toBe(a.fileRowsAr);
    expect((b as { partialRefundAr?: unknown }).partialRefundAr).toEqual((a as { partialRefundAr?: unknown }).partialRefundAr);
    expect(a.resultLinesAr).toEqual(["طلبك ٢٠، وخُطّط لِـ ٢٠، وتم تسليم ١٩.", "خُصم ٩٥ نقطة مقابل ١٩ تغريدة."]);
    expect(b.resultLinesAr.some((l) => l.includes("لم نتمكّن من جلب"))).toBe(false);
    // the card's money line is the same text in the same place
    const moneyOf = (out: string): string => /خُصم[^<]*/.exec(out)?.[0] ?? "";
    expect(moneyOf(html(a))).toBe("خُصم ٩٥ نقطة مقابل ١٩ تغريدة. رجع لمحفظتك ٥ نقاط.");
    expect(moneyOf(html(b))).toBe(moneyOf(html(a)));
  });
  it("MUST-PASS 3 (source pin): the money code is not edited: the new line is a separate view field, the money lines are still built by the same pushes", () => {
    const src = readFileSync(new URL("../src/lib/agentMission/customerView.ts", import.meta.url), "utf8");
    expect(src.match(/resultLinesAr\.push\(/g)?.length).toBe(6);
    expect(src).toContain("A4_RESULT_FOUR_AR");
    expect(src).toContain("A4_RESULT_THREE_AR");
    expect(src).toContain("resultLinesAr.push(deliveredChargedLineAr(");
    const finite = customerMissionView({ mission: row(partialPublic(), { charged_units: 10 }), events: [] });
    expect(finite.resultLinesAr[0]).toBe("طلبك ٢٠، وخُطّط لِـ ٢٠، وتم تسليم ١٩.");
    expect(finite.resultLinesAr[1]).toBe(deliveredChargedLineAr({ delivered: 19, charged: 10 }));
    expect(finite.resultLinesAr.join("\n")).not.toContain("المحسوب");
    const unknown = customerMissionView({ mission: row(partialPublic(), { charged_units: null }), events: [] });
    expect(unknown.resultLinesAr[0]).toBe("طلبك ٢٠، وخُطّط لِـ ٢٠، وتم تسليم ١٩.");
    expect(src).toContain("moneyLineAr({ reservedPoints: Number(mission.reserved_points), chargedPoints: Number(mission.charged_points), delivered, noun,");
    expect(src).not.toMatch(/resultLinesAr\.push\([^)]*unserved/i);
  });
  it("the plan phase keeps its own box and button; the result block never shows before delivery", () => {
    const planView = customerMissionView({ mission: row(partialPublic([MODEL_PART]), { status: "plan_ready", delivered_units: null, charged_points: null, files: null }), events: [] });
    expect(planView.phase).toBe("plan");
    const out = html(planView);
    expect(out).toContain('data-testid="agent-unserved"');
    expect(out).not.toContain("agent-unserved-result");
  });
  it("an old mission (stored plan without the new field) shows no block and does not crash", () => {
    const old = { ...partialPublic([MODEL_PART]) } as Record<string, unknown>;
    delete old.unserved_result_ar;
    const v = customerMissionView({ mission: row(old), events: [] });
    expect("unservedResultAr" in v).toBe(false);
    expect(html(v)).not.toContain("agent-unserved-result");
  });
  it("the line passes the customer text check (Arabic, no Latin word, no raw id)", () => {
    expect(checkCustomerText(unservedResultLineAr(MODEL_PART)).issues).toEqual([]);
  });
  it("P2 pin: the result block is NOT drawn in a running phase", () => {
    const runningView = customerMissionView({ mission: row(partialPublic([MODEL_PART]), { status: "executing", delivered_units: null, charged_points: null, files: null }), events: [] });
    expect(runningView.phase).toBe("running");
    expect(html(runningView)).not.toContain("agent-unserved-result");
  });
  it("P2 pin: identical unserved parts merge into one line", () => {
    const v = customerMissionView({ mission: row(partialPublic([MODEL_PART, MODEL_PART])), events: [] });
    expect(v.unservedResultAr).toEqual([unservedResultLineAr(MODEL_PART)]);
    expect(count(html(v), v.unservedResultAr![0])).toBe(1);
  });
  it("P2 pin: the text guard strips a Latin unserved part so it is not shown", () => {
    const latinPart = { what_ar: "follower_ids", reason_ar: "API limit" };
    const v = customerMissionView({ mission: row(partialPublic([latinPart])), events: [] });
    expect("unservedResultAr" in v).toBe(false);
    expect(html(v)).not.toContain("agent-unserved-result");
  });
});

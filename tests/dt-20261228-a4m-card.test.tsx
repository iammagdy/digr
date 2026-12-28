import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { customerMissionView, holdLineOf, priceExplainOf, type MissionRowForCustomer } from "../src/lib/agentMission/customerView";
import { AgentMissionCardBody } from "../src/components/mission/AgentMissionCard";
import { checkCustomerText } from "../src/lib/agentMission/text";
import { pointsAr } from "../src/lib/pointsFormat";

// Pasted from Designer A4M-COPY.md D1-A (sha 79d85144). The test does not invent a sentence.
const D1A_NORMAL = "الحجز المؤقت يشمل هامش أمان فوق أقصى السعر، وهو ليس خصمًا: يُخصم منه مقابل ما يُسلَّم فقط، ولا يتجاوز الخصم أقصى السعر، ويعود الباقي إلى رصيدك.";
const D1A_FUNDING = "الحجز المؤقت يشمل تغطية جمع العدد المخطط، ويُحرَّر ما لا يُستخدم منه، ويعود الباقي إلى رصيدك.";

const NUMBERED = `الحجز المؤقت ${pointsAr(230)} = أقصى السعر ${pointsAr(200)} + هامش أمان ${pointsAr(30)}؛ وهو ليس خصمًا، ولا يُخصم أكثر من أقصى السعر، ويُحرَّر ما لا يُستخدم منه بعد التسليم.`;
const NUMBERED_FUNDING = `الحجز المؤقت ${pointsAr(230)} لتغطية جمع العدد المخطط. أقصى سعر للتسليم الكامل ${pointsAr(200)}، ويُحرَّر ما لا يُستخدم من الحجز.`;
const TODAY = `تُحجز ${pointsAr(230)} عند الاعتماد، ويُخصم منها مقابل ما يُسلَّم فقط، ويعود الباقي إلى رصيدك.`;

function plan(price: Record<string, unknown>) {
  return {
    summary_ar: "ستحصل على شركات.",
    stages: [{ key: "co", title_ar: "الشركات", expected_rows: 10, deliver: true, columns: [{ key: "name", title_ar: "الاسم" }] }],
    price,
  };
}

function viewOf(price: Record<string, unknown>, status = "plan_ready") {
  const mission = {
    id: "msn_a4ms1",
    status,
    question_ar: null,
    plan_public: plan(price),
    reserved_points: Number(price.reserve_points),
    unit_price_points: 1,
    delivered_units: null,
    charged_points: null,
    summary_ar: null,
    files: null,
    created_at: "2026-12-28T00:00:00Z",
  } as MissionRowForCustomer;
  return customerMissionView({ mission, events: [] });
}

function sentenceOf(html: string): string {
  return /data-testid="agent-price-sentence"[\s\S]*?<\/p>/.exec(html)?.[0] ?? "";
}

function explainOf(html: string): string[] {
  return [...html.matchAll(/data-testid="agent-price-explain"[^>]*>([^<]*)</g)].map((m) => m[1]);
}

describe("A4M S1: the visible price line states the hold rule", () => {
  const gap = { max_charge_points: 200, reserve_points: 230 };

  it("S1-1: price 200 and hold 230 show the rule on the price line, and the fold keeps the numbers", () => {
    const view = viewOf(gap);
    expect(view.holdLineAr).toBe(D1A_NORMAL);
    const html = renderToStaticMarkup(createElement(AgentMissionCardBody, { view, isGuest: false }));
    const sentence = sentenceOf(html);
    expect(sentence).toContain(D1A_NORMAL);
    expect(sentence).not.toContain("٢٣٠");
    expect(sentence).not.toContain("٢٠٠");
    expect(explainOf(html)).toContain(NUMBERED);
  });

  it("S1-2: the visible line passes the customer text check", () => {
    const line = viewOf(gap).holdLineAr;
    expect(line).toBe(D1A_NORMAL);
    expect(checkCustomerText(line ?? "", { maxChars: 400 }).issues).toEqual([]);
  });

  it("S1-3: the fold sentence is the one priceExplainOf already wrote", () => {
    expect(priceExplainOf(plan(gap))).toEqual([NUMBERED]);
    expect(holdLineOf(plan(gap))).toBe(D1A_NORMAL);
  });

  it("S1-4: a funded execution shows the funding rule, and the fold keeps its numbers", () => {
    const price = { ...gap, execution_funding_applied: true };
    const view = viewOf(price);
    expect(view.holdLineAr).toBe(D1A_FUNDING);
    expect(priceExplainOf(plan(price))).toEqual([NUMBERED_FUNDING]);
    const html = renderToStaticMarkup(createElement(AgentMissionCardBody, { view, isGuest: false }));
    expect(sentenceOf(html)).toContain(D1A_FUNDING);
    expect(explainOf(html)).toContain(NUMBERED_FUNDING);
    expect(checkCustomerText(D1A_FUNDING, { maxChars: 400 }).issues).toEqual([]);
  });

  it("C-1: a hold equal to the price keeps today's sentence and has no hold line", () => {
    const view = viewOf({ max_charge_points: 200, reserve_points: 200 });
    expect(view).not.toHaveProperty("holdLineAr");
    const html = renderToStaticMarkup(createElement(AgentMissionCardBody, { view, isGuest: false }));
    expect(sentenceOf(html)).toContain(`تُحجز ${pointsAr(200)} عند الاعتماد، ويُخصم منها مقابل ما يُسلَّم فقط، ويعود الباقي إلى رصيدك.`);
    expect(sentenceOf(html)).not.toContain(D1A_NORMAL);
  });

  it("C-2: a counted split keeps today's sentence and has no hold line", () => {
    const price = { max_charge_points: 200, reserve_points: 230, open_rows: 5, counted_max_points: 150, open_max_points: 50 };
    expect(holdLineOf(plan(price))).toBeNull();
    const view = viewOf(price);
    expect(view).not.toHaveProperty("holdLineAr");
    const html = renderToStaticMarkup(createElement(AgentMissionCardBody, { view, isGuest: false }));
    expect(sentenceOf(html)).toContain(TODAY);
  });

  it("C-3: the approving line stays today's short sentence", () => {
    const view = viewOf(gap);
    const html = renderToStaticMarkup(createElement(AgentMissionCardBody, { view, isGuest: false, pendingAction: "approve" }));
    expect(html).toContain(`تُحجز ${pointsAr(230)} الآن، ويُخصم منها مقابل ما يُسلَّم فقط.`);
    expect(html).not.toContain(D1A_NORMAL);
  });

  it("a finished card does not carry the plan's hold line", () => {
    const view = viewOf(gap, "completed");
    expect(view.phase).not.toBe("plan");
    expect(view).not.toHaveProperty("holdLineAr");
  });
});

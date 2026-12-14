import { readFileSync } from "node:fs";
import { createElement, isValidElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { customerPlanView, validateAndPricePlan, type PlanLookup, type PricedPlan } from "../src/lib/agentMission/plan";
import { customerMissionView, type MissionRowForCustomer } from "../src/lib/agentMission/customerView";
import { checkCustomerText } from "../src/lib/agentMission/text";
import { CONTINUE_NOTHING_LEFT_AR, CONTINUE_NO_TOPUP_AR } from "../src/lib/agentMission/sampleContinuation";
import { TRIAL_SAMPLE_PROOF_MISSING_AR } from "../src/lib/trialText";
import { CONTINUATION_UNSERVED_AR } from "../agent/src/sampleContinuation";
import {
  AgentMissionCardBody, SAMPLE_CONTINUE_BUTTON_AR, SAMPLE_NEEDS_TOPUP_AR, SAMPLE_NOTHING_LEFT_AR, SAMPLE_OFFER_AR, SAMPLE_REST_AR, type CardSampleContinuation,
} from "../src/components/mission/AgentMissionCard";

/**
 * DT-20261213-trial-points C5 (PR-C/SPLIT.md row C5): the trial sample on the mission card.
 * - the offer of a sample names the full plan's price P and «بحد أقصى» the rest (the exact sentence is pinned: a word added, an expiry one included, turns it red);
 * - a delivered sample shows the continue button ONLY when the server's status is complete (and the account topped up); the button asks for `continue_sample`;
 * - any incomplete status: no button; a missing proof says TRIAL_SAMPLE_PROOF_MISSING_AR, nothing left says the approved line 5;
 * - an ordinary card (no sample offer, no status) renders exactly as without the C5 props.
 */
const rows = [1, 2, 3, 4].map((n) => ({ id: `s${n}`, text: `القهوة العربية في منشور رقم ${n}`, url: `https://x.example/s/${n}`, author: `fan${n}`, created_at: "2026-12-10T10:00:00Z", is_reply: "لا" }));
const lookup: PlanLookup = {
  call: (id) => (id === "call_0001" ? { id, endpointId: "anyapi.x.search.posts", ok: true, costUsd: 0.00075, rows: 20, params: { query: "القهوة العربية" } } : null),
  evidenceText: (id) => (id === "out_0001" ? JSON.stringify(rows) : `${JSON.stringify(rows)} https://x.example/s/1 s1`),
  endpointAllowed: () => true, requestText: "هات ١٠٠ منشور عن القهوة العربية",
};
const plan = (): PricedPlan => {
  const r = validateAndPricePlan({ summary_ar: "ستحصل على منشورات عن القهوة العربية مع نص كل منشور ورابطه.", stages: [{
    key: "posts", title_ar: "المنشورات", endpoint_id: "anyapi.x.search.posts", expected_rows: 100, parent_key: null, deliver: true,
    columns: [{ key: "text", title_ar: "نص المنشور" }, { key: "url", title_ar: "رابط المنشور" }, { key: "author", title_ar: "الحساب" }, { key: "created_at", title_ar: "التاريخ والوقت" }],
    sample_rows: rows.slice(0, 2), measured_by: ["call_0001", "out_0001"], relevance: { subject_ar: "القهوة العربية", terms: ["القهوة العربية"], text_columns: ["text"], min_own_words: 0 }, yield_from: "out_0001", filters: [{ kind: "exclude_replies" }],
  }] }, lookup);
  if (!r.ok) throw new Error(r.issues.join("; "));
  return r.plan;
};
const row = (patch: Partial<MissionRowForCustomer> = {}): MissionRowForCustomer => ({ id: "msn_c5", status: "plan_ready", question_ar: null, plan_public: customerPlanView(plan()), reserved_points: null, unit_price_points: null, delivered_units: null, charged_points: null, summary_ar: null, files: null, created_at: "2026-12-14T09:00:00.000Z", ...patch } as MissionRowForCustomer);
const planView = () => customerMissionView({ mission: row(), events: [] });
const sample = { fullRows: 100, fullPricePoints: 410, restUpToPoints: 328 };
const offerView = (withSample: boolean) => ({ ...planView(), affordability: {
  mode: "offer", capPoints: 600, availablePoints: 90, reservePoints: 410, limitedBy: "wallet",
  offer: { kind: "count", count: 20, reservePoints: 82, maxChargePoints: 82, countAr: "٢٠ منشور", ...(withSample ? { sample } : {}) },
} }) as any;
const doneView = () => ({ ...planView(), phase: "done" }) as any;
const complete = (toppedUp: boolean): CardSampleContinuation => ({ complete: true, rows: 80, remainderPoints: 328, priorRows: 20, priorCharged: 82, unitPoints: 4.1, fullPricePoints: 410, toppedUp });
const html = (view: any, props: Record<string, unknown> = {}) => renderToStaticMarkup(createElement(AgentMissionCardBody, { view, isGuest: false, authoritative: true, ...props }));
/** the card body is a plain function of its props: walk the elements it returns (DOM elements only) to reach a button's own click handler */
function findByTestId(node: ReactNode, id: string): any {
  if (Array.isArray(node)) { for (const n of node) { const f = findByTestId(n, id); if (f) return f; } return null; }
  if (!isValidElement(node)) return null;
  const props = node.props as any;
  if (props?.["data-testid"] === id) return node;
  return findByTestId(props?.children, id);
}
const tree = (view: any, props: Record<string, unknown> = {}) => (AgentMissionCardBody as any)({ view, isGuest: false, authoritative: true, ...props });

describe("C5 the sample offer: P and «بحد أقصى» the rest", () => {
  it("a sample offer shows the full price P and the rest «بحد أقصى», in the exact approved shape (PR-C/C5/COPY-C5.md), no expiry or other word added [sample_offer] [expiry_wording]", () => {
    const out = html(offerView(true));
    const line = out.match(/<p data-testid="agent-sample-offer">([^<]*)<\/p>/)?.[1];
    expect(line).toBe("سعر الخطة كاملة (١٠٠ نتيجة) ٤١٠ نقطة. بعد العيّنة يمكنك استكمال الباقي بحد أقصى ٣٢٨ نقطة، ولن يُخصم شيء منه قبل موافقتك.");
    expect(line).toBe(SAMPLE_OFFER_AR(100, 410, 328));
  });
  it("an ordinary offer (no sample) has no sample line and renders as before C5 [ordinary_card]", () => {
    const out = html(offerView(false));
    expect(out).not.toContain("agent-sample-offer");
    expect(out).toContain('data-testid="agent-smaller-line"');
    expect(html(offerView(false), { sampleContinuation: null })).toBe(out);
  });
});

describe("C5 the continue button: only on a complete proof status", () => {
  it("complete + topped up: the rest line and ONE button that asks for continue_sample; the rest line is exact (no expiry wording) [button_complete] [expiry_wording]", () => {
    const out = html(doneView(), { sampleContinuation: complete(true) });
    expect(out.match(/<p[^>]*data-testid="agent-sample-rest"[^>]*>([^<]*)<\/p>/)?.[1]).toBe("بقي ٨٠ نتيجة من الخطة الكاملة، واستكمالها بحد أقصى ٣٢٨ نقطة. لن يُخصم شيء قبل موافقتك على الخطة الجديدة.");
    expect(out.match(/data-testid="agent-sample-continue-button"/g)).toHaveLength(1);
    expect(out).toContain(SAMPLE_CONTINUE_BUTTON_AR);
    const acts: string[] = [];
    const button = findByTestId(tree(doneView(), { sampleContinuation: complete(true), onAct: (a: string) => acts.push(a) }), "agent-sample-continue-button");
    button.props.onClick();
    expect(acts).toEqual(["continue_sample"]);
  });
  it("the card's act posts {action: continue_sample} and refuses it unless the status is complete and topped up [button_complete]", () => {
    const src = readFileSync("src/components/mission/AgentMissionCard.tsx", "utf8");
    expect(src).toContain('|| (action === "continue_sample" && !(answer?.sampleContinuation?.complete === true && answer.sampleContinuation.toppedUp))) return;');
    expect(src).toContain("sampleContinuation={answer?.sampleContinuation ?? null}");
  });
  it("complete but no top-up after the sample: no button, the approved top-up line and the top-up link [button_on_incomplete]", () => {
    const out = html(doneView(), { sampleContinuation: complete(false) });
    expect(out).not.toContain("agent-sample-continue-button");
    expect(out).toContain(SAMPLE_NEEDS_TOPUP_AR);
    expect(out).toContain('href="/dashboard/topup"');
  });
  it.each(["sample_proof_missing", "nothing_left"] as const)("incomplete (%s): no button, the honest line [button_on_incomplete]", (reason) => {
    const out = html(doneView(), { sampleContinuation: { complete: false, reason } });
    expect(out).not.toContain("agent-sample-continue-button");
    expect(out).not.toContain(SAMPLE_CONTINUE_BUTTON_AR);
    expect(out.match(/<p[^>]*data-testid="agent-sample-closed"[^>]*>([^<]*)<\/p>/)?.[1]).toBe(reason === "nothing_left" ? SAMPLE_NOTHING_LEFT_AR : TRIAL_SAMPLE_PROOF_MISSING_AR);
  });
  it("no status, a guest, or a card that is not finished: no continue block at all [button_on_incomplete]", () => {
    expect(html(doneView())).not.toContain("agent-sample-continue");
    expect(html(doneView(), { sampleContinuation: complete(true), isGuest: true })).not.toContain("agent-sample-continue");
    expect(html(planView(), { sampleContinuation: complete(true) })).not.toContain("agent-sample-continue");
    expect(html(doneView(), { sampleContinuation: null })).toBe(html(doneView()));
  });
});

describe("C5 the card's copy", () => {
  it("the top-up and nothing-left lines are the approved lines 4 and 5 (equal to the server's) [final_copy]", () => {
    expect(SAMPLE_NEEDS_TOPUP_AR).toBe(CONTINUE_NO_TOPUP_AR);
    expect(SAMPLE_NOTHING_LEFT_AR).toBe(CONTINUE_NOTHING_LEFT_AR);
  });
  it("the worker's unserved continuation says line 2 verbatim (PR-C/C5/COPY-C4.md) [final_copy]", () => {
    expect(CONTINUATION_UNSERVED_AR).toBe("تعذّر تجهيز باقي النتائج لهذه المهمة، ولم يُخصم شيء من رصيدك. يمكنك بدء طلب جديد إن أردت.");
    expect(checkCustomerText(CONTINUATION_UNSERVED_AR).issues).toEqual([]);
  });
  it("a missing proof says the final line verbatim (PR-C/C5/COPY-C5.md) [final_copy]", () => {
    expect(TRIAL_SAMPLE_PROOF_MISSING_AR).toBe("تعذّر التحقق من محتوى العيّنة المُسلَّمة، لذا لن نستكمل الباقي على هذه الخطة. لم يُخصم شيء من رصيدك، ويمكنك بدء طلب جديد.");
  });
  it("every card string passes checkCustomerText: offer, rest, button, «جارٍ التجهيز…», «اشحن رصيدك», lines 4 and 5, the missing-proof line [final_copy] [copy_check]", () => {
    const strings = [SAMPLE_OFFER_AR(100, 410, 328), SAMPLE_REST_AR(80, 328), SAMPLE_CONTINUE_BUTTON_AR, "جارٍ التجهيز…", "اشحن رصيدك", SAMPLE_NEEDS_TOPUP_AR, SAMPLE_NOTHING_LEFT_AR, TRIAL_SAMPLE_PROOF_MISSING_AR];
    for (const t of strings) expect(checkCustomerText(t).issues, t).toEqual([]);
    const src = readFileSync("src/components/mission/AgentMissionCard.tsx", "utf8");
    expect(src).toContain('pendingAction === "continue_sample" ? "جارٍ التجهيز…" : SAMPLE_CONTINUE_BUTTON_AR');
    expect(src).toContain('data-testid="agent-sample-topup">اشحن رصيدك</a>');
  });
  it("the continue block is right-to-left and fits a phone: inside the RTL card, full-width button on a phone, auto from sm (390 px and 1440 px) [rtl_layout]", () => {
    const out = html(doneView(), { sampleContinuation: complete(true) });
    expect(out).toMatch(/^<section dir="rtl"/);
    expect(out.match(/<button[^>]*data-testid="agent-sample-continue-button"[^>]*>/)?.[0]).toMatch(/class="[^"]*\bw-full sm:w-auto\b/);
    expect(out.match(/<div[^>]*data-testid="agent-sample-continue"[^>]*>/)?.[0]).toMatch(/class="flex flex-col [^"]*\bsm:items-start\b/);
  });
});

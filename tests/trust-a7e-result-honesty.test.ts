import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { assemblePlan, type UnderstoodStep } from "../agent/src/llmPlanner/planner";
import { AgentMissionCardBody } from "../src/components/mission/AgentMissionCard";
import { customerMissionView, type MissionRowForCustomer } from "../src/lib/agentMission/customerView";
import { FIELD_LABEL_AR } from "../src/lib/agentMission/fields";
import { publicPlanOf } from "../src/lib/agentMission/overLimit";
import { unservedResultLineAr, validateAndPricePlan, type PricedPlan } from "../src/lib/agentMission/plan";
import { rowUnservedLinesOf, unservedResultLinesOf } from "../src/lib/agentMission/unservedResult";
import { loadTregCatalog } from "../src/lib/treg/catalog";
import { planOf } from "./helpers/routeCardFixtures";

const EMAIL_LINE = "ملفك فيه أرقام تليفون من بيانات المصدر؛ ما نقدرش نضمن الإيميل.";
const CONTACT_PREFIX = "ملفك فيه أرقام تليفون من بيانات المصدر؛ ما نقدرش نضمن ";
const ENDPOINT = loadTregCatalog().byId.get("anyapi.maps.contacts")!;
const row = (plan_public: unknown, over: Partial<MissionRowForCustomer> = {}): MissionRowForCustomer => ({
  id: "msn_a7e", status: "completed", question_ar: null, plan_public,
  reserved_points: 10, unit_price_points: 1, delivered_units: 10, charged_points: 10,
  summary_ar: null, files: [{ name: "result.xlsx", kind: "xlsx" }], created_at: "2026-12-29T00:00:00Z",
  ...over,
});
const viewOf = (pub: unknown, over?: Partial<MissionRowForCustomer>) =>
  customerMissionView({ mission: row(pub, over), events: [], now: Date.parse("2026-12-29T00:00:00Z") });
const html = (view: ReturnType<typeof viewOf>) => renderToStaticMarkup(createElement(AgentMissionCardBody, { view, isGuest: false }));

function built(key: string, note: string): Parameters<typeof assemblePlan>[1][number] {
  const step: UnderstoodStep = {
    key, title_ar: "العيادات", platform: "google", capability: "google.other",
    parent: null, deliver: true, count: { total: 10, per_parent: null, all: false },
    source: null, topic: null, search_terms: [], period: null,
  };
  return {
    step, option: { endpoint: ENDPOINT, params: {}, cursor: null, parent: null, more: [], notCarried: [] },
    mapCode: "return []", columns: [{ key: "phone", title_ar: "رقم الهاتف", kind: "phone" }],
    carryKeys: [], sampleRows: [{ id: key, phone: "+201000000001" }], rowsPerPage: 10,
    callIds: ["call_0001"], hasMore: true, unmetContactAr: note, unmetContactLabelAr: FIELD_LABEL_AR.phone,
  };
}

describe("A7e: the delivered result carries contact disclosures", () => {
  it("shows a contact note once before approval and once after delivery without exposing the internal field", () => {
    const plan = { ...planOf({ notes: [EMAIL_LINE] }), stages: [], result_notes_ar: [EMAIL_LINE] } satisfies PricedPlan;
    const pub = publicPlanOf(plan);
    expect(pub).not.toHaveProperty("result_notes_ar");
    const before = html(viewOf(pub, { status: "plan_ready", delivered_units: null, charged_points: null, files: null }));
    expect(before.split(EMAIL_LINE)).toHaveLength(2);
    expect(before).not.toContain('data-testid="agent-unserved-result"');
    const done = viewOf(pub);
    expect(done.unservedResultAr).toEqual([EMAIL_LINE]);
    const after = html(done);
    expect(after).toContain('data-testid="agent-unserved-result"');
    expect(after.split(EMAIL_LINE)).toHaveLength(2);
    for (const status of ["executing", "cancelled", "unserved", "failed"]) {
      expect(html(viewOf(pub, { status, delivered_units: 0, charged_points: 0, files: null }))).not.toContain(EMAIL_LINE);
    }
    const orderNotes = unservedResultLinesOf(pub.unserved_result_ar);
    expect(rowUnservedLinesOf("done", false, orderNotes)).toEqual([EMAIL_LINE]);
    expect(rowUnservedLinesOf("done", true, orderNotes)).toEqual([]);
  });

  it("keeps existing unserved steps first and displays a duplicated result note once", () => {
    const unserved = { what_ar: "تقييمات الزوّار", reason_ar: "المصدر لا يعرض التقييمات." };
    const stepLine = unservedResultLineAr(unserved);
    const base = { ...planOf(), stages: [] };
    expect(publicPlanOf(base)).not.toHaveProperty("unserved_result_ar");
    const pub = publicPlanOf({ ...base, unserved_steps: [unserved], result_notes_ar: [stepLine, EMAIL_LINE] } satisfies PricedPlan);
    expect(viewOf(pub).unservedResultAr).toEqual([stepLine, EMAIL_LINE]);
  });

  it("keeps both lines after delivery when two long asks for the same label do not fit together", () => {
    const first = "عناوين البريد الإلكتروني الرسمية لصناديق الاستقبال وخدمة المرضى وإدارة الفروع والحجز والاستفسارات ومواعيد الأطباء وتنسيق الزيارات";
    const second = "أرقام واتساب الخاصة بالتنسيق الطبي والتأمين ومراجعة التقارير والمعامل ونتائج التحاليل وبرامج المتابعة والاستشارات ومساعدة الحالات الطارئة";
    const expected = [`${CONTACT_PREFIX}${first}.`, `${CONTACT_PREFIX}${second}.`];
    const steps = expected.map((note, i) => built(`places${i}`, note));
    const plan = assemblePlan({ decision: "plan", understanding_ar: "قائمة بالعيادات", steps: steps.map(({ step }) => step) }, steps, []);
    expect(plan.notes_ar?.slice(0, 2)).toEqual(expected);
    expect(plan).toHaveProperty("result_notes_ar", expected);
    const after = html(viewOf(publicPlanOf(plan)));
    for (const note of expected) expect(after.split(note)).toHaveLength(2);
  });

  it("carries the validated model-path contact note into the delivered result", () => {
    const note = "المصدر لا ينشر البريد الإلكتروني لهذه الجهات.";
    const result = validateAndPricePlan({
      summary_ar: "ستحصل على منشورات القهوة.",
      contacts_note_ar: note,
      stages: [{
        key: "posts", title_ar: "المنشورات", endpoint_id: "x.x.search-posts-all", expected_rows: 10,
        parent_key: null, deliver: true, columns: [{ key: "text", title_ar: "النص" }],
        sample_rows: [{ text: "post 0" }], measured_by: ["call_0001"],
      }],
    }, {
      requestText: "عايز منشورات القهوة ومعاها الإيميلات",
      call: (id) => id === "call_0001" ? { id, endpointId: "x.x.search-posts-all", ok: true, costUsd: 0.05, rows: 10, durationMs: 1 } : null,
      evidenceText: () => "post 0",
      endpointAllowed: () => true,
      isContactSource: () => false,
    });
    if (!result.ok) throw new Error(result.issues.join("\n"));
    expect(result.plan.notes_ar).toContain(note);
    expect(viewOf(publicPlanOf(result.plan)).unservedResultAr).toEqual([note]);
  });
});

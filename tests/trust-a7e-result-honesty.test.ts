import ExcelJS from "exceljs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { assemblePlan, planWithLlm, type LlmPlannerDeps, type UnderstoodStep } from "../agent/src/llmPlanner/planner";
import { AgentMissionCardBody } from "../src/components/mission/AgentMissionCard";
import { customerMissionView, type MissionRowForCustomer } from "../src/lib/agentMission/customerView";
import { FIELD_LABEL_AR } from "../src/lib/agentMission/fields";
import { publicPlanOf } from "../src/lib/agentMission/overLimit";
import { unservedResultLineAr, validateAndPricePlan, type PricedPlan } from "../src/lib/agentMission/plan";
import { rowUnservedLinesOf, unservedResultLinesOf } from "../src/lib/agentMission/unservedResult";
import { loadTregCatalog } from "../src/lib/treg/catalog";
import { sealCardParity } from "../src/lib/agentMission/cardParity";
import { applyPlanEdits } from "../src/lib/agentMission/planEdit";
import { buildMissionFiles } from "../agent/src/workbook";
import { PHONE_MAY_BE_INCOMPLETE_AR } from "../src/lib/phoneDisplay";
import UnservedResultNote from "../src/components/mission/UnservedResultNote";

const EMAIL_LINE = "ملفك فيه أرقام تليفون من بيانات المصدر؛ ما نقدرش نضمن الإيميل.";
const EMAIL_RESULT = "ما نقدرش نضمن الإيميل.";
const CONTACT_PREFIX = "ملفك فيه أرقام تليفون من بيانات المصدر؛ ما نقدرش نضمن ";
const catalog = loadTregCatalog();
const ENDPOINT = catalog.byId.get("anyapi.maps.contacts")!;

async function mappedListingPlan(phone = "+201000000001"): Promise<PricedPlan> {
  const rows = Array.from({ length: 12 }, (_, i) => ({ placeId: `P${i}`, name: `عيادة ${i + 1}`, phone }));
  const answers: Record<string, unknown> = {
    request_plan: {
      decision: "plan", missing: [], understanding_ar: "قائمة بالعيادات في المعادي.", assumptions_ar: [],
      steps: [{
        key: "places", title_ar: "العيادات", platform: "google", capability: "google.other", parent: null, deliver: true,
        count: { total: 10, per_parent: null, all: false }, topic: "عيادات المعادي",
        search_terms: ["عيادات المعادي"], fields_wanted: ["البريد الإلكتروني"],
      }],
    },
    tool_choice: {
      options: [{ endpoint_id: ENDPOINT.id, params: { query: "clinics", location: "Maadi, Cairo, Egypt", limit: 10, language: "en" }, cursor_input: null, parent_input: null, more_params: [] }],
      unit_noun: "مكان",
    },
    field_map: {
      fields: { id: ["placeId"], text: ["name"] },
      extra: [{ key: "phone", title_ar: "رقم الهاتف", kind: "phone", path: ["phone"] }], unmet_contact: "email",
    },
  };
  const deps: LlmPlannerDeps = {
    catalog: { ...catalog, endpoints: [ENDPOINT], byId: new Map([[ENDPOINT.id, ENDPOINT]]), count: 1 },
    access: null, today: "2026-12-29",
    model: async ({ tool }) => answers[tool.name] ? { input: answers[tool.name] as never, costUsd: 0 } : null,
    probe: async () => ({ ok: true, call_id: "call_0001", http_status: 200, rows_in_page: rows.length, has_more: true, next_cursor: "c2", shape: null, first_rows: [], warnings: [], saved: "call_0001" }),
    readPage: async () => ({ output: { data: { items: rows } } }),
  };
  const result = await planWithLlm({ words: ["عايز إيميلات ١٠ عيادات في المعادي"], request: "" }, deps);
  if (result.kind !== "plan") throw new Error(`No listing plan: ${result.kind}`);
  return sealCardParity(result.plan).plan;
}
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

function assemble(steps: ReturnType<typeof built>[]): PricedPlan {
  return assemblePlan({ decision: "plan", understanding_ar: "قائمة بالعيادات", steps: steps.map(({ step }) => step) }, steps, []);
}

describe("A7e F2: contact limitations on finished results", () => {
  it.each(["removed in the editor", "empty at delivery"] as const)("keeps the limitation when phones are %s", async (scenario) => {
    let plan = await mappedListingPlan();
    const [stage] = plan.stages;
    expect(stage.columns.map((column) => column.key)).toContain("x_phone");
    const original = publicPlanOf(plan);
    const before = html(viewOf(original, { status: "plan_ready", delivered_units: null, charged_points: null, files: null }));
    expect(before.split(EMAIL_LINE)).toHaveLength(2);
    expect(before).not.toContain('data-testid="agent-unserved-result"');

    let deliveredRows = stage.sample_rows;
    if (scenario === "removed in the editor") {
      const edit = applyPlanEdits(plan, { stages: [{ key: stage.key, columns: stage.columns.filter((column) => column.key !== "x_phone").map((column) => column.key) }] });
      if (!edit.ok) throw new Error(edit.errorAr);
      plan = sealCardParity(edit.plan).plan;
    } else {
      deliveredRows = deliveredRows.map((cell) => ({ ...(cell as Record<string, unknown>), x_phone: null }));
    }
    const { csv } = await buildMissionFiles(plan, { places: deliveredRows as Record<string, unknown>[] });
    expect(csv).not.toContain("+201000000001");
    const pub = publicPlanOf(plan);
    expect(pub.stages[0]).not.toHaveProperty("unmet_contact_asks_ar");
    const done = viewOf(pub);
    expect(done.unservedResultAr).toEqual([EMAIL_RESULT]);
    const after = html(done);
    expect(after).toContain(EMAIL_RESULT);
    expect(after).not.toContain("ملفك فيه");
  });

  it("omits a contact ask from a hidden parent when only its reviews are delivered", () => {
    const parent = built("places", EMAIL_LINE);
    parent.step.deliver = false;
    const reviews = built("reviews", "");
    reviews.step.parent = "places";
    reviews.step.count.per_parent = 1;
    reviews.columns = [{ key: "text", title_ar: "التقييم" }];
    const pub = publicPlanOf(assemble([parent, reviews]));
    expect(viewOf(pub).unservedResultAr).toBeUndefined();
  });

  it("drops a delivering stage's ask when the editor removes that stage", () => {
    const comments = built("comments", EMAIL_LINE);
    const replies = built("replies", `${CONTACT_PREFIX}أرقام واتساب.`);
    replies.step.parent = "comments";
    replies.step.count.per_parent = 1;
    const plan = assemble([comments, replies]);
    plan.stages[1].replies_of = "comments";
    const edit = applyPlanEdits(plan, { stages: [{ key: "comments", replies: false }] });
    if (!edit.ok) throw new Error(edit.errorAr);
    expect(edit.plan.stages.map((stage) => stage.key)).toEqual(["comments"]);
    expect(viewOf(publicPlanOf(sealCardParity(edit.plan).plan)).unservedResultAr).toEqual([EMAIL_RESULT]);
  });

  it("shows all five long asks in one line in the result and order row", () => {
    const asks = [
      "عناوين البريد الإلكتروني الرسمية لخدمة المرضى في الفروع",
      "أرقام واتساب الخاصة بمنسقي التأمين الطبي في كل عيادة",
      "عناوين صناديق الاستقبال الخاصة بالحجز في المقر الرئيسي",
      "أرقام الأرضي لفريق متابعة مواعيد الزيارات والاستشارات",
      "بيانات اتصال مديري خدمة العملاء في العيادات الخارجية",
    ];
    const steps = [...asks, asks[0]].map((ask, i) => built(`places${i}`, `${CONTACT_PREFIX}${ask}.`));
    const plan = assemble(steps);
    const expected = `ما نقدرش نضمن ${asks.join(" ولا ")}.`;
    expect(expected.length).toBeGreaterThan(240);
    expect(plan.notes_ar?.some((note) => note.startsWith("ملفك فيه"))).toBe(true);
    const pub = publicPlanOf(plan);
    expect(viewOf(pub).unservedResultAr).toEqual([expected]);
    const orderNotes = rowUnservedLinesOf("done", false, unservedResultLinesOf(pub.unserved_result_ar));
    const order = renderToStaticMarkup(createElement(UnservedResultNote, { lines: orderNotes }));
    expect(order).toContain(expected);
    expect(order).not.toContain("ملفك فيه");
  });

  it("names the kind for generic asks and keeps independent unserved steps first", () => {
    const generic = "ملفك فيه رقم الهاتف من بيانات المصدر؛ ما نقدرش نضمن النوع اللي طلبته بالظبط.";
    const plan = assemble([built("places", generic)]);
    const unserved = { what_ar: "تقييمات الزوّار", reason_ar: "المصدر لا يعرض التقييمات." };
    plan.unserved_steps = [unserved];
    expect(viewOf(publicPlanOf(plan)).unservedResultAr).toEqual([
      unservedResultLineAr(unserved), "ما نقدرش نضمن النوع اللي طلبته بالظبط من رقم الهاتف.",
    ]);
  });

  it("makes no file claim when delivery is empty or has not finished", () => {
    const pub = publicPlanOf(assemble([built("places", EMAIL_LINE)]));
    for (const status of ["completed", "executing", "cancelled", "unserved", "failed"]) {
      expect(html(viewOf(pub, { status, delivered_units: 0, charged_points: 0, files: null }))).not.toContain("ملفك فيه");
    }
    expect(rowUnservedLinesOf("done", true, unservedResultLinesOf(pub.unserved_result_ar))).toEqual([]);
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
    expect(viewOf(publicPlanOf(result.plan)).unservedResultAr).toEqual([EMAIL_RESULT]);
  });
});

it("F3: a sealed mapped listing shows the phone note in XLSX without changing the priced plan", async () => {
  const short = "+20 02 1234567";
  const original = await mappedListingPlan(short);
  const stripPhoneMark = (plan: PricedPlan): PricedPlan => ({
    ...plan,
    stages: plan.stages.map((stage) => ({
      ...stage,
      columns: stage.columns.map(({ display_phone: _mark, ...column }) => column),
    })),
  });
  const edits = { stages: [{ key: "places", columns: original.stages[0].columns.map(({ key }) => key) }] };
  const marked = applyPlanEdits(original, edits);
  const control = applyPlanEdits(stripPhoneMark(original), edits);
  if (!marked.ok) throw new Error(marked.errorAr);
  if (!control.ok) throw new Error(control.errorAr);
  const plan = sealCardParity(marked.plan).plan;
  const withoutMark = sealCardParity(control.plan).plan;
  expect(stripPhoneMark(plan)).toEqual(withoutMark);
  const [stage] = plan.stages;
  expect(stage.columns.find((column) => column.key === "x_phone")?.kind).toBeUndefined();
  expect(publicPlanOf(plan).stages[0].columns.find((column) => column.key === "x_phone")).not.toHaveProperty("display_phone");
  const { xlsx } = await buildMissionFiles(plan, { places: stage.sample_rows as Record<string, unknown>[] });
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(xlsx as never);
  const row = workbook.worksheets[0].getRow(2);
  const phone = Array.from({ length: row.cellCount }, (_, i) => row.getCell(i + 1)).find((cell) => cell.text === short);
  expect(phone?.text).toBe(short);
  expect(phone?.note).toBe(PHONE_MAY_BE_INCOMPLETE_AR);
});

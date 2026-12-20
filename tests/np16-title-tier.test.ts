import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMemoryStore, newMission } from "../agent/src/memoryStore";
import { ItemStore } from "../agent/src/items/itemStore";
import { approveMission } from "../src/lib/agentMission/lifecycle";
import { stagePriceInputs } from "../src/lib/agentMission/plan";
import { priceMissionByCode } from "../src/lib/agentMission/price";
import { deliveryKeysOf } from "../src/lib/agentMission/priorDelivery";
import { advanceMissionDelivery } from "../agent/src/missionSettlement";
import type { RunnerDeps } from "../agent/src/runMission";
import { buildMissionFiles } from "../agent/src/workbook";
import { readDeliveredWorkbook, WORKBOOK_ID_HEADER_AR } from "../agent/src/workbookBilling";
import { checkCustomerText } from "../src/lib/agentMission/text";
import { billedUnits, noBillableUnconfirmedReasonAr, unconfirmedLineAr, peopleWithoutRequestedContact, unbilledLinesAr, unbilledLineAr, unbilledRowsOf, unconfirmedRowIds, UNCONFIRMED_ROW_KEY } from "../src/lib/agentMission/billableRows";
import { titleTierOf, titleRoleVerdict } from "../src/lib/agentMission/roles";
import { withContractColumns } from "../src/lib/agentMission/taskContracts";
import type { PricedPlan, PricedStage } from "../src/lib/agentMission/plan";
import { fakeMoneyClient, quoteJobId } from "./helpers/agentMoney";

/**
 * NP-16 (DT-20261220-np16-title-tier, HoCR NP-14 G1 P2-2). An owner-partner or a board member is a decision maker: «Partner», «Managing Partner», «Founding Partner», «Board Member», «شريك إداري», «عضو مجلس الإدارة»
 * get tier 0, so their «صانع قرار» cell says «نعم» and they are charged like a CEO (D-0662: the customer pays for the right person). A title we cannot judge (empty, no title field) stays «لا» and is not charged (NP-14, unchanged).
 * The same noun in a longer title («HR Business Partner», «Channel Partner») and every low title keep today's tier. Fakes only: fakeMoneyClient + createMemoryStore. No price, hold, SQL or e-mail rule is touched.
 */
const USER = "np14-user";
const MISSION = "msn_np14";
const JOB = quoteJobId("np14-quote");
const START = Date.parse("2026-12-19T08:00:00Z");
const NOTES = { date: new Date(START).toISOString(), llm: 0, executionTregUsd: 0, costUsd: 0, summary: null, outputError: null };

beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(START); });
afterEach(() => vi.useRealTimers());

const stage = (key: string, title_ar: string, planned_rows: number, parent_key: string | null, endpoint_id: string, columns: PricedStage["columns"], extra: Partial<PricedStage> = {}): PricedStage => ({
  key, title_ar, planned_rows, expected_rows: planned_rows, parent_key, columns, deliver: true,
  endpoint_id, sample_rows: [], measured_by: [], measured_from_calls: [], measured_cost_per_row_usd: 0, ...extra,
});

/** The R3c plan shape (rebuilt from the delivered file's headers; the stored plan JSON is a prod row): companies + «المدير من كل شركة» (role manager), the contract columns, an e-mail step on the people. */
function r3cPlan(companies: number, unitPricePoints: number, reservePoints: number): PricedPlan {
  const raw = [
    stage("companies", "شركات البرمجيات في مصر", companies, null, "tomba.companies.search.reveal", [
      { key: "name", title_ar: "اسم الشركة" }, { key: "description", title_ar: "الوصف" }, { key: "website", title_ar: "الموقع الإلكتروني" }, { key: "linkedin", title_ar: "حساب لينكدإن" },
    ]),
    stage("people", "المدير من كل شركة", companies, "companies", "aviato.companies.employees", [
      { key: "name", title_ar: "الاسم" }, { key: "title", title_ar: "المسمى الوظيفي" }, { key: "email", title_ar: "الإيميل", kind: "work_email" }, { key: "linkedin", title_ar: "حساب لينكدإن" },
    ], { role_preference: { role: "manager" } } as Partial<PricedStage>),
  ];
  const stages = withContractColumns(raw) as PricedStage[];
  const contact_steps = [{ kind: "email", column_key: "email", stage_key: "people", status_key: "email_status", per_person_usd: 0, finders: [] }] as unknown as PricedPlan["contact_steps"];
  const deliveredRows = stages.reduce((n, s) => n + s.planned_rows, 0);
  return { summary_ar: "شركات البرمجيات في مصر ومديروها", stages, contact_steps, price: {
    deliveredRows, unitPricePoints, reservePoints, maxChargePoints: reservePoints, totalCostUsd: 0, costPerFinalRowUsd: 0, overCap: false,
  } as PricedPlan["price"] };
}

// The real R3c rows (qa-live/rerun2/R3c-result.xlsx): the company's LinkedIn page names «viewcode», the person is «Uk Ambassador».
const FEDORA = { id: "fedoraproject.org", name: "Fedora Project", description: "the fedora project is open and anyone is welcome to join. fedora is a linux-based operating system.", website: "fedoraproject.org", linkedin: "https://linkedin.com/company/viewcode" };
const PAUL = { id: "https://www.linkedin.com/in/paulrjmellors", parent_id: "fedoraproject.org", name: "Paul Mellors", title: "Uk Ambassador", email: "paul.mellors@covertswarm.com", linkedin: "https://www.linkedin.com/in/paulrjmellors" };
const clean = (n: number) => ({ id: `clean${n}.com.eg`, name: `Clean${n} Software`, description: `clean${n} software builds business software.`, website: `clean${n}.com.eg`, linkedin: `https://linkedin.com/company/clean${n}-software` });
const ceo = (n: number, extra: Record<string, unknown> = {}) => ({ id: `https://www.linkedin.com/in/ceo-${n}`, parent_id: `clean${n}.com.eg`, name: `Ceo ${n}`, title: "Chief Executive Officer", email: `ceo@clean${n}.com.eg`, linkedin: `https://www.linkedin.com/in/ceo-${n}`, ...extra });

async function world(plan: PricedPlan) {
  const money = fakeMoneyClient({ balance: 2_000 });
  const store = createMemoryStore();
  const { unitPricePoints, reservePoints, deliveredRows } = plan.price;
  const hash = "b".repeat(64);
  await money.client.rpc("create_quote_atomic", {
    p_quote_id: "np14-quote", p_user_id: USER, p_quote_hash: hash, p_total_points: reservePoints,
    p_items: [{ endpointId: "agent-mission", missionId: MISSION, unitPricePoints, targetVolumeMin: 1, targetVolumeMax: deliveredRows }],
    p_output_formats: ["xlsx", "csv"], p_expires_at: new Date(START + 3600000).toISOString(),
  });
  expect((await money.client.rpc("accept_quote_atomic", { p_quote_id: "np14-quote", p_user_id: USER, p_expected_quote_hash: hash })).data?.success).toBe(true);
  await money.client.rpc("claim_job_chunk", { p_job_id: JOB, p_expected_step: 0, p_lease_seconds: 21600 });
  store.missions.set(MISSION, newMission({
    id: MISSION, user_id: USER, plan, status: "executing", worker_id: "first", job_id: JOB, quote_id: "np14-quote",
    lease_until: new Date(START + 120000).toISOString(), reserved_points: reservePoints, unit_price_points: unitPricePoints,
  }));
  money.bindDeliveryMissions({
    get: (id) => store.missions.get(id),
    park: (id, due) => Object.assign(store.missions.get(id)!, { status: "approved", worker_id: null, lease_until: due }),
  });
  const deps = { store, client: money.client, ownerId: "first", call: vi.fn(), driver: { run: vi.fn() }, models: { execution: "fixture" } } as unknown as RunnerDeps;
  return { money, store, deps, record: () => ({ ...store.missions.get(MISSION)! }) };
}

async function settle(plan: PricedPlan, rows: Record<string, Array<Record<string, unknown>>>) {
  const w = await world(plan);
  const output = await buildMissionFiles(plan, rows);
  const result = await advanceMissionDelivery(w.deps, w.record(), async () => ({ workbook: output, notes: NOTES }));
  if (typeof result === "string") throw new Error(result);
  return { w, output, receipt: result.receipt as typeof result.receipt & { unbilled?: { total: number; kinds: string[]; unconfirmed?: number }; release_reason?: string } };
}

/** What the same file is charged TODAY (before NP-14): the layout without its unconfirmed bindings, read back by the same reader. */
async function todayBillable(plan: PricedPlan, output: Awaited<ReturnType<typeof buildMissionFiles>>): Promise<number> {
  const layout = output.billingLayout.map(({ unconfirmed: _drop, ...sheet }) => sheet);
  const read = await readDeliveredWorkbook(output.xlsx, layout, plan);
  if (!read.ok) throw new Error("today's layout did not read");
  const physical = Object.values(read.counts).reduce((n, c) => n + c, 0);
  return billedUnits({ delivered: physical, unbilledTotal: read.unbilled.total, unbilledInGroup: 0, stageCounts: null }).deliveredUnits;
}


const NOW_DECISION_MAKERS = ["Partner", "Managing Partner", "Founding Partner", "Senior Partner", "Equity Partner", "General Partner", "Co-Partner", "Board Member", "Member of the Board", "شريك", "الشريك", "شريك إداري", "عضو مجلس الإدارة", "عضو مجلس إدارة", "Independent Board Member", "عضو مجلس إدارة مستقل", "Member of the Board of Directors",
  // HoCR G1 P2-1 / P2-2 folds: feminine and «ب»/«في» forms, «Non Executive» without a hyphen, a lone dash between parts
  "شريكة", "شريكة إدارية", "عضوة مجلس إدارة", "عضوة مجلس الإدارة مستقلة", "عضو بمجلس الإدارة", "عضو في مجلس الإدارة", "Non Executive Board Member", "Partner - Managing", "عضو مجلس الإدارة - مستقل", "Managing Partner -",
  // HoCR G1 P2-3: breadth Megz chose (D-0663 option A); pinned so nobody narrows it by mistake
  "عضو مجلس", "Executive Partner"];
const UNCHANGED: Array<[string, number]> = [
  ["", 1], ["HR Business Partner", 2], ["Business Partner", 2], ["Channel Partner", 2], ["Partnerships Specialist", 2], ["Board Secretary", 2], ["Junior Partner", 3], ["Partner (Intern)", 3],
  ["Intern", 3], ["Assistant", 2], ["Coordinator", 2], ["Analyst", 2], ["متدرب", 3], ["منسق", 2], ["مساعد", 2], ["محلل", 2], ["Chief Executive Officer", 0], ["Partner & Founder", 0], ["شريك مؤسس", 0], ["Advisory Board Member", 2], ["Board Member Assistant", 2], ["Assistant to the Board", 2], ["عضو مجلس استشاري", 2], ["عضو", 1], ["Board", 2], ["Member", 1],
  ["Supervisory Board Member", 2], ["Former Board Member", 2], ["Student Board Member", 3], ["Partner Trainee", 3], ["Partner - Intern", 3], ["Managing Partner - Cairo", 2], ["-", 2], ["شريك نجاح", 2], ["عضو مجلس أمناء", 2], ["Managing-Partner", 2],
];

describe("NP-16: how the decision-maker tier reads a title", () => {
  it("an owner-partner title and a board member are tier 0 for the decision makers' role", () => {
    for (const t of NOW_DECISION_MAKERS) expect([t, titleTierOf(t, "manager")]).toEqual([t, 0]);
  });
  it("counter-cases keep today's tier: the same noun in a longer title, a junior or intern partner, the low titles, an empty title", () => {
    for (const [t, tier] of UNCHANGED) expect([t, titleTierOf(t, "manager")]).toEqual([t, tier]);
  });
  it("other roles are not touched: «Partner» stays unclear for an engineer or sales ask", () => {
    expect(titleRoleVerdict("Partner", "engineer")).toBe("unclear");
    expect(titleTierOf("Managing Partner", "sales")).toBe(2);
  });
});

describe("NP-16: the charge before -> after on the R3c shape (1 company + 1 person, 208.5 points a row, 480 hold)", () => {
  const run = (person: Record<string, unknown>) => settle(r3cPlan(1, 208.5, 480), { companies: [clean(1)], people: [person] });

  it("«Managing Partner» with an e-mail: «صانع قرار: نعم», 2 billable, 417 charged, 63 released (was 1 / 209 / 271 with the person unconfirmed)", async () => {
    const { w, output, receipt } = await run(ceo(1, { title: "Managing Partner" }));
    expect(output.billingLayout.find((s) => s.stageKey === "people")?.unconfirmed).toBeUndefined();
    expect(receipt).toMatchObject({ physical_units: 2, billable_units: 2, charged_credits: 417, refunded_credits: 63 });
    expect(receipt.unbilled).toEqual({ total: 0, kinds: ["email"] });
    expect(w.money.balance()).toBe(2000 - 417);
    expect(w.money.ledger.filter((e) => e.job_id === JOB).map((e) => e.id)).toEqual([`res_${JOB}`, `rel_${JOB}`, `chg_${JOB}`]);
  });

  it("each newly read title is charged exactly like a CEO on the same file", async () => {
    const base = (await run(ceo(1))).receipt;
    for (const t of ["Partner", "Founding Partner", "Board Member", "شريك إداري", "عضو مجلس الإدارة", "شريكة", "عضو بمجلس الإدارة", "Non Executive Board Member", "عضو مجلس", "Executive Partner"]) {
      const { receipt } = await run(ceo(1, { title: t }));
      expect([t, receipt.billable_units, receipt.charged_credits]).toEqual([t, base.billable_units, base.charged_credits]);
    }
  });

  it("empty title and no title field: still «لا», not charged (NP-14 unconfirmed note), 1 / 209 / 271", async () => {
    const noField: Record<string, unknown> = ceo(1);
    delete noField.title;
    for (const person of [ceo(1, { title: "" }), noField]) {
      const { output, receipt } = await run(person);
      expect(output.billingLayout.find((s) => s.stageKey === "people")?.unconfirmed?.ids).toEqual([person.id]);
      expect(receipt).toMatchObject({ physical_units: 2, billable_units: 1, charged_credits: 209, refunded_credits: 271 });
      expect(receipt.unbilled).toEqual({ total: 1, kinds: ["email"], unconfirmed: 1 });
      expect(unbilledLinesAr(receipt.unbilled!)).toEqual([unconfirmedLineAr(1)]);
    }
  });

  it("counter-cases stay unconfirmed and not charged: HR Business Partner, Junior Partner, Intern, Assistant, Coordinator, Analyst", async () => {
    for (const t of ["HR Business Partner", "Junior Partner", "Intern", "Assistant", "Coordinator", "Analyst"]) {
      const { receipt } = await run(ceo(1, { title: t }));
      expect([t, receipt.billable_units, receipt.charged_credits, receipt.unbilled?.unconfirmed]).toEqual([t, 1, 209, 1]);
    }
  });

  it("D-0117 unchanged: a «Partner» with none of the asked contacts is delivered but not charged (no NP-14 note: the person is confirmed)", async () => {
    const { receipt } = await run(ceo(1, { title: "Partner", email: "" }));
    expect(receipt).toMatchObject({ physical_units: 2, billable_units: 1, charged_credits: 209, refunded_credits: 271 });
    expect(receipt.unbilled).toEqual({ total: 1, kinds: ["email"] });
  });

  it("the hold is the plan's and never grows: reserve 480 on every case, charge never above it", async () => {
    for (const t of ["Partner", "", "Intern"]) {
      const { w, receipt } = await run(ceo(1, { title: t }));
      expect(w.record().reserved_points).toBe(480);
      expect(receipt.charged_credits + receipt.refunded_credits).toBe(480);
    }
  });
});

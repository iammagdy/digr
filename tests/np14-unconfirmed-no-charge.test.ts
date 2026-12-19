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
import { withContractColumns } from "../src/lib/agentMission/taskContracts";
import type { PricedPlan, PricedStage } from "../src/lib/agentMission/plan";
import { fakeMoneyClient, quoteJobId } from "./helpers/agentMoney";

/**
 * NP-14 (D-0661, DT-20261219-np14-unconfirmed-no-charge). Live R3c (msn_bb509829e243ef37308c) delivered Fedora Project («الهوية غير مؤكدة») and Paul Mellors («صانع قرار: لا») and charged 417 of a 480 hold.
 * A delivered row our own checks mark unconfirmed is not charged: it stays in the file with its note, the billable count drops through readDeliveredWorkbook -> billedUnits, the rest of the hold returns.
 * Fakes only: fakeMoneyClient + createMemoryStore. No price, hold, SQL or e-mail rule is touched.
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

describe("NP-14 must-pass 1: the R3c replay", () => {
  it("Fedora (identity not confirmed) + Paul (not a decision maker): 0 billable, 0 charged, the whole 480 released, both rows stay in the file, honest lines", async () => {
    const plan = r3cPlan(1, 208.5, 480);
    const { w, output, receipt } = await settle(plan, { companies: [FEDORA], people: [PAUL] });
    expect(await todayBillable(plan, output)).toBe(2); // today: 2 billable rows, charge ceil(2 × 208.5) = 417
    expect(output.billingLayout.map((s) => [s.stageKey, s.unconfirmed?.ids])).toEqual([["companies", ["fedoraproject.org"]], ["people", [PAUL.id]]]);
    expect(receipt).toMatchObject({ physical_units: 2, billable_units: 0, charged_credits: 0, refunded_credits: 480 });
    expect(w.money.balance()).toBe(2000);
    expect(w.money.jobs.get(JOB)?.delivered_units).toBe(0);
    expect(w.money.ledger.filter((e) => e.job_id === JOB).map((e) => e.id)).toEqual([`res_${JOB}`, `rel_${JOB}`]);
    expect(receipt.unbilled).toEqual({ total: 2, kinds: ["email"], unconfirmed: 2 });
    expect(w.money.jobs.get(JOB)?.error_message).toBe("لم تؤكد فحوصنا مطابقة ما سُلّم لطلبك (هوية الشركة أو صفة صانع القرار)، فلم يُخصم شيء، ورجع الحجز لمحفظتك كاملًا.");
    expect(unbilledLinesAr(receipt.unbilled!)).toEqual(["لم يُحتسب عليك عنصران لأن فحوصنا لم تؤكد مطابقتهما لطلبك (هوية شركة غير مؤكدة أو شخص ليس صانع قرار)، وهما باقيان في الملف دون مقابل."]);
    expect(await w.store.getFileBytes(MISSION, "result/result.xlsx")).toEqual(output.xlsx);
  });
});

describe("NP-14: the REAL stored R3c plan (tests/fixtures/np14-r3c-plan.json, msn_bb509829e243ef37308c, read-only copy)", () => {
  const REAL = JSON.parse(readFileSync("tests/fixtures/np14-r3c-plan.json", "utf8")) as PricedPlan;
  // the real R3c rows (qa-live/rerun2/R3c-result.xlsx), keyed by the real plan's column keys
  const fedora = { id: "fedoraproject.org", name: "Fedora Project", description: "the fedora project is open and anyone is welcome to join. fedora is a linux-based operating system that showcases the latest in free and open source software.", website: "fedoraproject.org", company_email: "rust-cc-owner@fedoraproject.org", company_email_status: "domain", city: "Cairo", company_size: "5K-10K", linkedin: "https://linkedin.com/company/viewcode" };
  const paul = { id: "https://www.linkedin.com/in/paulrjmellors", parent_id: "fedoraproject.org", full_name: "Paul Mellors", job_title: "Uk Ambassador", email: "paul.mellors@covertswarm.com", email_status: "other_company", linkedin: "https://www.linkedin.com/in/paulrjmellors" };

  it("main charged 417 of the 480 hold; NP-14 charges 0, releases 480, and the file is the same bytes", async () => {
    expect(REAL.price).toMatchObject({ unitPricePoints: 208.379205, reservePoints: 480, deliveredRows: 2 });
    const { w, output, receipt } = await settle(REAL, { companies: [fedora], people: [paul] });
    const today = await todayBillable(REAL, output);
    expect(today).toBe(2);
    expect(Math.ceil(today * REAL.price.unitPricePoints)).toBe(417); // what main charged live
    expect(receipt).toMatchObject({ physical_units: 2, billable_units: 0, charged_credits: 0, refunded_credits: 480 });
    expect(receipt.unbilled).toMatchObject({ total: 2, unconfirmed: 2 });
    expect(w.money.balance()).toBe(2000);
    expect(w.money.jobs.get(JOB)?.error_message).toBe("لم تؤكد فحوصنا مطابقة ما سُلّم لطلبك (هوية الشركة أو صفة صانع القرار)، فلم يُخصم شيء، ورجع الحجز لمحفظتك كاملًا.");
    expect(await w.store.getFileBytes(MISSION, "result/result.xlsx")).toEqual(output.xlsx);
  });
});

describe("NP-14 must-pass 2-4: only the unconfirmed rows leave the count", () => {
  it("2. a clean company with a clean decision maker is charged exactly as today, and its manifest has no new field", async () => {
    const plan = r3cPlan(1, 208.5, 480);
    const { output, receipt } = await settle(plan, { companies: [clean(1)], people: [ceo(1)] });
    expect(output.billingLayout.every((s) => s.unconfirmed === undefined)).toBe(true);
    expect(await todayBillable(plan, output)).toBe(2);
    expect(receipt).toMatchObject({ physical_units: 2, billable_units: 2, charged_credits: 417, refunded_credits: 63 });
    expect(receipt.unbilled).toEqual({ total: 0, kinds: ["email"] });
  });

  it("3. three companies, one uncertain: that company and its person are not charged, the other four rows are", async () => {
    const plan = r3cPlan(3, 100, 700);
    const { w, output, receipt } = await settle(plan, { companies: [clean(1), FEDORA, clean(3)], people: [ceo(1), { ...ceo(2), parent_id: FEDORA.id }, ceo(3)] });
    expect(await todayBillable(plan, output)).toBe(6);
    expect(receipt).toMatchObject({ physical_units: 6, billable_units: 4, charged_credits: 400, refunded_credits: 300 });
    expect(receipt.unbilled).toEqual({ total: 2, kinds: ["email"], unconfirmed: 2 });
    expect(w.money.balance()).toBe(1600);
  });

  it("4. a partial delivery with an unconfirmed row and a person without the asked e-mail: each row counted once, never above today, release = hold − charge", async () => {
    const plan = r3cPlan(4, 100, 920);
    const { w, output, receipt } = await settle(plan, { companies: [clean(1), FEDORA], people: [ceo(1, { email: "" }), PAUL] });
    const today = await todayBillable(plan, output);
    expect(today).toBe(3); // today: 4 rows, only the person without an e-mail is not charged
    expect(receipt).toMatchObject({ physical_units: 4, billable_units: 1, charged_credits: 100, refunded_credits: 820 });
    expect(receipt.billable_units).toBeLessThanOrEqual(today);
    expect(receipt.charged_credits + receipt.refunded_credits).toBe(920);
    expect(receipt.unbilled).toEqual({ total: 3, kinds: ["email"], unconfirmed: 2 });
    expect(unbilledLinesAr(receipt.unbilled!)).toEqual([
      "لم يُحتسب عليك عنصران لأن فحوصنا لم تؤكد مطابقتهما لطلبك (هوية شركة غير مؤكدة أو شخص ليس صانع قرار)، وهما باقيان في الملف دون مقابل.",
      unbilledLineAr(1, ["email"]),
    ]);
    expect(w.money.balance()).toBe(1900);
  });

  it("a company stored as a possible branch (_company_uncertain) is not charged, nor its person", async () => {
    const plan = r3cPlan(2, 100, 460);
    const { receipt } = await settle(plan, { companies: [clean(1), { ...clean(2), _company_uncertain: "yes" }], people: [ceo(1), ceo(2)] });
    expect(receipt).toMatchObject({ physical_units: 4, billable_units: 2, charged_credits: 200, refunded_credits: 260 });
  });

  it("an unconfirmed company with its person next to a clean company whose person has no e-mail: only the clean company is charged", async () => {
    const plan = r3cPlan(2, 100, 460);
    const { w, receipt } = await settle(plan, { companies: [FEDORA, clean(1)], people: [PAUL, ceo(1, { email: "" })] });
    expect(receipt).toMatchObject({ physical_units: 4, billable_units: 1, charged_credits: 100, refunded_credits: 360 });
    expect(receipt.unbilled).toEqual({ total: 3, kinds: ["email"], unconfirmed: 2 });
    expect(w.money.balance()).toBe(1900);
  });

  it("a decision-maker ask: a clean company whose only person is not a decision maker charges the company and not the person", async () => {
    const plan = r3cPlan(1, 208.5, 480);
    const { receipt } = await settle(plan, { companies: [clean(1)], people: [ceo(1, { title: "Uk Ambassador" })] });
    expect(receipt).toMatchObject({ physical_units: 2, billable_units: 1, charged_credits: 209, refunded_credits: 271 });
  });
});

describe("NP-14: a trial sample's proof leaves the unconfirmed rows out (else the proof is null and no continuation is offered)", () => {
  it("companies only, one with a contradicted identity: the proof holds exactly the 2 billable companies", async () => {
    const stages = [stage("companies", "شركات البرمجيات في مصر", 3, null, "fixture.companies.live", [
      { key: "name", title_ar: "اسم الشركة" }, { key: "description", title_ar: "الوصف" }, { key: "website", title_ar: "الموقع الإلكتروني" }, { key: "linkedin", title_ar: "حساب لينكدإن" },
    ])];
    const card = { summary_ar: "شركات", stages, price: priceMissionByCode(stagePriceInputs(stages)) } as unknown as PricedPlan;
    const plan: PricedPlan = { ...card, price_pin: { kind: "sample", full_rows: 20, full_price_points: Math.ceil(20 * card.price.unitPricePoints), unit_points: card.price.unitPricePoints } } as PricedPlan;
    const rows = [clean(1), FEDORA, clean(3)];
    const money = fakeMoneyClient({ balance: 10_000 });
    const approved = await approveMission(money.client, { id: MISSION, user_id: USER, plan: card });
    if (!approved.ok) throw new Error(`not approved: ${approved.code}`);
    const store = createMemoryStore();
    store.missions.set(MISSION, newMission({ id: MISSION, user_id: USER, plan, status: "executing", worker_id: "first", job_id: approved.jobId, quote_id: approved.quoteId,
      lease_until: new Date(START + 120000).toISOString(), reserved_points: approved.reservePoints, unit_price_points: approved.unitPricePoints }));
    money.bindDeliveryMissions({ get: (id) => store.missions.get(id), park: (id, due) => Object.assign(store.missions.get(id)!, { status: "approved", worker_id: null, lease_until: due }) });
    const items = await ItemStore.open(store, MISSION);
    await items.commit(rows.map((row) => ({ t: "item" as const, stage: "companies", id: String(row.id), state: "accepted" as const, by: "rule" as const, row })));
    const output = await buildMissionFiles(plan, { companies: rows });
    const deps = { store, client: money.client, ownerId: "first", call: vi.fn(), driver: { run: vi.fn() }, models: { execution: "fixture" } } as unknown as RunnerDeps;
    const result = await advanceMissionDelivery(deps, { ...store.missions.get(MISSION)! }, async () => ({ workbook: output, notes: NOTES }));
    if (typeof result === "string") throw new Error(result);
    const receipt = result.receipt as Record<string, any>;
    expect(receipt).toMatchObject({ physical_units: 3, billable_units: 2 });
    expect(receipt.sample_keys).toHaveLength(2);
    for (const k of deliveryKeysOf(FEDORA)) expect(receipt.sample_keys.flat()).not.toContain(k);
  });
});

describe("NP-14: the pure rule", () => {
  const stages = [{ key: "c", deliver: true, parent_key: null }, { key: "p", deliver: true, parent_key: "c" }, { key: "x", deliver: false, parent_key: "c" }];
  const rows = { c: [{ id: "a" }, { id: "b" }], p: [{ id: "p1", parent_id: "a" }, { id: "p2", parent_id: "b" }, { id: "p3", parent_id: "b" }], x: [{ id: "x1", parent_id: "a" }] };

  it("an unconfirmed company carries its people; a person signal stands alone; undelivered stages and unknown ids never count; each row once", () => {
    expect(unconfirmedRowIds(stages, rows, { companies: { c: ["a", "zzz"] }, notDecisionMakers: {} })).toEqual({ c: ["a"], p: ["p1"] });
    expect(unconfirmedRowIds(stages, rows, { companies: {}, notDecisionMakers: { p: ["p3"] } })).toEqual({ p: ["p3"] });
    expect(unconfirmedRowIds(stages, rows, { companies: { c: ["a", "a"] }, notDecisionMakers: { p: ["p1"], x: ["x1"] } })).toEqual({ c: ["a"], p: ["p1"] });
    expect(unconfirmedRowIds(stages, rows, { companies: {}, notDecisionMakers: {} })).toEqual({});
  });

  it("with no unconfirmed row the reader's result is today's object, and today's one line", () => {
    const plan = r3cPlan(2, 100, 460);
    const people = [{ email: "a@b.eg" }, { email: "" }];
    expect(unbilledRowsOf(plan, { companies: [{}, {}], people })).toEqual(peopleWithoutRequestedContact(plan, { companies: [{}, {}], people }));
    expect(unbilledLinesAr({ total: 1, kinds: ["email"] })).toEqual([unbilledLineAr(1, ["email"])]);
  });

  it("an unconfirmed person without an e-mail is counted once, as unconfirmed", () => {
    const plan = r3cPlan(2, 100, 460);
    expect(unbilledRowsOf(plan, { companies: [{}, {}], people: [{ email: "", [UNCONFIRMED_ROW_KEY]: true }, { email: "" }] }))
      .toEqual({ byStage: { people: 2 }, total: 2, kinds: ["email"], unconfirmed: 1 });
  });

  it("the new customer sentences pass the customer-text check (1, 2, 3, 11, 100 rows; both release reasons)", () => {
    for (const n of [1, 2, 3, 11, 100]) expect(checkCustomerText(unconfirmedLineAr(n), { maxChars: 300 }).issues, unconfirmedLineAr(n)).toEqual([]);
    for (const mixed of [true, false]) expect(checkCustomerText(noBillableUnconfirmedReasonAr(["email"], mixed), { maxChars: 300 }).issues).toEqual([]);
  });

  it("never charges more than today, never below zero (every subset of 6 rows marked unconfirmed, with and without e-mails)", () => {
    const plan = r3cPlan(3, 100, 700);
    for (let mask = 0; mask < 64; mask++) for (const emails of [0b000, 0b101, 0b111]) {
      const mark = (i: number) => ((mask >> i) & 1 ? { [UNCONFIRMED_ROW_KEY]: true } : {});
      const companies = [0, 1, 2].map((i) => mark(i));
      const people = [0, 1, 2].map((i) => ({ email: (emails >> i) & 1 ? `p${i}@x.eg` : "", ...mark(3 + i) }));
      const today = peopleWithoutRequestedContact(plan, { companies, people });
      const now = unbilledRowsOf(plan, { companies, people });
      const t = billedUnits({ delivered: 6, unbilledTotal: today.total, unbilledInGroup: 0, stageCounts: null }).deliveredUnits;
      const n = billedUnits({ delivered: 6, unbilledTotal: now.total, unbilledInGroup: 0, stageCounts: null }).deliveredUnits;
      expect(n).toBeGreaterThanOrEqual(0);
      expect(n).toBeLessThanOrEqual(t);
    }
  });
});

describe("NP-14: the reader trusts only a well-formed unconfirmed binding", () => {
  it("each malformed binding is a mismatch (the delivery is refused whole, never charged on a guess)", async () => {
    const plan = r3cPlan(1, 208.5, 480);
    const output = await buildMissionFiles(plan, { companies: [FEDORA], people: [PAUL] });
    const good = output.billingLayout;
    const ok = await readDeliveredWorkbook(output.xlsx, good, plan);
    expect(ok).toMatchObject({ ok: true, unbilled: { total: 2, unconfirmed: 2 } });
    const sheet0 = good[0];
    const idColumn = sheet0.unconfirmed!.idColumn;
    expect(sheet0.headers[idColumn - 1]).toBe(WORKBOOK_ID_HEADER_AR);
    const bad: Array<WorkbookBillingSheetPatch> = [
      { unconfirmed: { idColumn: idColumn - 1, ids: ["fedoraproject.org"] } },
      { unconfirmed: { idColumn: 999, ids: ["fedoraproject.org"] } },
      { unconfirmed: { idColumn, ids: [] } },
      { unconfirmed: { idColumn, ids: ["fedoraproject.org", "fedoraproject.org"] } },
      { unconfirmed: { idColumn, ids: [""] } },
      { unconfirmed: null as never },
    ];
    for (const patch of bad) expect(await readDeliveredWorkbook(output.xlsx, [{ ...sheet0, ...patch }, ...good.slice(1)], plan)).toMatchObject({ ok: false });
    // an id that is not in the sheet lowers nothing
    expect(await readDeliveredWorkbook(output.xlsx, [{ ...sheet0, unconfirmed: { idColumn, ids: ["not-in-file"] } }, good[1]], plan)).toMatchObject({ ok: true, unbilled: { unconfirmed: 1 } });
  });
});
type WorkbookBillingSheetPatch = Partial<Awaited<ReturnType<typeof buildMissionFiles>>["billingLayout"][number]>;

describe("NP-14: pins", () => {
  it("the e-mail status alone never makes a row unconfirmed (D-0117): no signal reads the e-mail status column", () => {
    const src = readFileSync("agent/src/workbook.ts", "utf8");
    const block = src.slice(src.indexOf("NP-14 (D-0661)"), src.indexOf("for (const lay of layouts)", src.indexOf("NP-14 (D-0661)")));
    expect(block).not.toMatch(/status|other_company|غير موثّق/);
    expect(block.length).toBeGreaterThan(200);
  });
});

import { describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import { emailStatusKeysOf, withContactColumns, type ContactStep } from "../src/lib/agentMission/contactFinders";
import { customerPlanView, planEditorView, type PricedPlan } from "../src/lib/agentMission/plan";
import { applyPlanEdits } from "../src/lib/agentMission/planEdit";
import { billedUnits, peopleWithoutRequestedContact, unconfirmedRowIds } from "../src/lib/agentMission/billableRows";
import { normalizeMissionPricingSettings } from "../src/lib/missionPricing";
import { CONTACT_EXPECTATION_AR } from "../src/lib/contactExpectation";
import { buildContactStatusAdminCsv, buildExcludedAdminCsv, buildMissionFiles, PERSONAL_EMAIL_EXTRA_TITLE_AR } from "../agent/src/workbook";
import { readDeliveredWorkbook } from "../agent/src/workbookBilling";
import { buildLiveSnapshot } from "../agent/src/stage2/liveSnapshot";

function makePeoplePlan(): PricedPlan {
  const steps: ContactStep[] = [
    {
      kind: "email",
      stage_key: "people",
      column_key: "work_email",
      status_key: "work_email_status",
      per_person_usd: 0.01,
      max_person_usd: 0.02,
      finders: [{ id: "fake.email", usd: 0.01, cost_kind: "unit" }],
    } as unknown as ContactStep,
    {
      kind: "phone",
      stage_key: "people",
      column_key: "office_phone",
      status_key: "office_phone_status",
      type_key: "office_phone_type",
      per_person_usd: 0.01,
      max_person_usd: 0.02,
      finders: [{ id: "fake.phone", usd: 0.01, cost_kind: "unit" }],
    } as unknown as ContactStep,
  ];
  const baseCols = [
    { key: "full_name", title_ar: "الاسم" },
    { key: "job_title", title_ar: "المسمى الوظيفي" },
    { key: "customer_status", title_ar: "حالة العميل" },
  ];
  const columns = withContactColumns("people", baseCols, steps);
  return {
    summary_ar: "خطة تجريبية",
    total_usd: 1,
    contact_steps: steps,
    stages: [
      {
        key: "people",
        title_ar: "الأشخاص",
        endpoint_id: "fake.people",
        expected_rows: 4,
        planned_rows: 4,
        parent_key: null,
        deliver: true,
        measured_by: ["call_1"],
        measured_cost_per_row_usd: 0.01,
        columns,
        sample_rows: [
          {
            id: "p1",
            full_name: "شخص تجريبي ١",
            job_title: "مدير",
            customer_status: "نشط",
            work_email: "p1@example.test",
            work_email_status: "موثّق",
            office_phone: "+201000000001",
            office_phone_status: "موثّق",
            office_phone_type: "مكتبي",
          },
        ],
      } as unknown as PricedPlan["stages"][number],
    ],
    price: {
      unitPricePoints: 10,
      reservePoints: 46,
      maxChargePoints: 46,
      deliveredRows: 4,
      rule: 1,
      settings: normalizeMissionPricingSettings({}),
    },
  } as unknown as PricedPlan;
}

function makePeopleRows(): Record<string, Record<string, unknown>[]> {
  return {
    people: [
      {
        id: "p1",
        full_name: "شخص تجريبي ١",
        job_title: "مدير",
        customer_status: "نشط",
        work_email: "p1@example.test",
        work_email_status: "موثّق",
        office_phone: "+201000000001",
        office_phone_status: "موثّق",
        office_phone_type: "مكتبي",
      },
      {
        id: "p2",
        full_name: "شخص تجريبي ٢",
        job_title: "مدير",
        customer_status: "نشط",
        work_email: "p2@example.test",
        work_email_status: "غير موثّق",
        office_phone: "+201000000002",
        office_phone_status: "غير موثّق",
        office_phone_type: "مكتبي",
      },
      {
        id: "p3",
        full_name: "شخص تجريبي ٣",
        job_title: "مدير",
        customer_status: "نشط",
        work_email: "p3@example.test",
        work_email_status: "غير موثّق لهذه الشركة",
        office_phone: "",
        office_phone_status: "",
        office_phone_type: "",
      },
      {
        id: "p4",
        full_name: "شخص تجريبي ٤",
        job_title: "مدير",
        customer_status: "نشط",
        work_email: "p4@example.test",
        work_email_status: "غير موثّق — إيميل شخصي: \u200Ep4.personal@example.test",
        office_phone: "+201000000004",
        office_phone_status: "موثّق",
        office_phone_type: "مكتبي",
      },
    ],
  };
}

async function readSheetCells(xlsx: Buffer, sheetIndex = 1): Promise<{ headers: string[]; cells: string[] }> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(xlsx as unknown as ArrayBuffer);
  const ws = wb.worksheets[sheetIndex - 1]!;
  const headers: string[] = [];
  ws.getRow(1).eachCell((cell) => headers.push(String(cell.value ?? "")));
  const cells: string[] = [];
  ws.eachRow((row, rn) => {
    if (rn === 1) return;
    row.eachCell((cell) => cells.push(String(cell.value ?? "")));
  });
  return { headers, cells };
}

describe("NP-18: hide e-mail verification status from the customer", () => {
  it("helper: emailStatusKeysOf returns only e-mail status keys, never phone status keys", () => {
    const plan = makePeoplePlan();
    const keys = emailStatusKeysOf(plan.contact_steps, plan.stages[0]!);
    expect(keys.has("work_email_status")).toBe(true);
    expect(keys.has("office_phone_status")).toBe(false);
    expect(keys.has("customer_status")).toBe(false);
  });

  it("M1: xlsx sheet holds all four addresses and hides e-mail status header and status words", async () => {
    const plan = makePeoplePlan();
    const rows = makePeopleRows();
    const built = await buildMissionFiles(plan, rows, undefined, undefined, { completeContract: false });
    const { headers, cells } = await readSheetCells(built.xlsx);
    for (const addr of ["p1@example.test", "p2@example.test", "p3@example.test", "p4@example.test"]) {
      expect(cells).toContain(addr);
    }
    const emailHeaders = headers.filter((h) => h.startsWith("حالة توثيق") && h.includes("الإيميل"));
    expect(emailHeaders).toEqual([]);
    // Only phone status cells may hold verification words; e-mail status cells are absent
    expect(cells.some((c) => c === "غير موثّق لهذه الشركة")).toBe(false);
    expect(cells.some((c) => c.includes("غير موثّق —"))).toBe(false);
  });

  it("M2: customer CSV holds all four addresses and hides e-mail status header and status words", async () => {
    const plan = makePeoplePlan();
    const rows = makePeopleRows();
    const built = await buildMissionFiles(plan, rows, undefined, undefined, { completeContract: false });
    const lines = built.csv.split(/\r?\n/);
    expect(lines[0]).not.toContain("حالة توثيق الإيميل");
    for (const addr of ["p1@example.test", "p2@example.test", "p3@example.test", "p4@example.test"]) {
      expect(built.csv).toContain(addr);
    }
    expect(built.csv).not.toContain("غير موثّق لهذه الشركة");
    expect(built.csv).not.toContain("غير موثّق —");
  });

  it("M3 (P1-2): full buildMissionFiles -> readDeliveredWorkbook -> billedUnits is identical to baseline", async () => {
    const plan = makePeoplePlan();
    const rows = makePeopleRows();
    const built = await buildMissionFiles(plan, rows, undefined, undefined, { completeContract: false });
    const read = await readDeliveredWorkbook(built.xlsx, built.billingLayout, plan);
    expect(read.ok).toBe(true);
    if (!read.ok) throw new Error("read failed");
    const billed = billedUnits({ delivered: 4, unbilledTotal: read.unbilled.total, unbilledInGroup: 0, stageCounts: null });
    const unbilled = peopleWithoutRequestedContact(plan, rows);
    const unconfirmed = unconfirmedRowIds(plan.stages, rows, { companies: {}, notDecisionMakers: {} });

    expect(read.counts).toEqual({ people: 4 });
    expect(billed).toEqual({ deliveredUnits: 4, counts: null, reduced: 0 });
    expect(unbilled).toEqual({ byStage: {}, total: 0, kinds: ["email", "phone"] });
    expect(unconfirmed.people ?? []).toEqual([]);
  });

  it("M4: liveSnapshot (running=true) has no e-mail status column and keeps addresses", () => {
    const plan = makePeoplePlan();
    const rows = makePeopleRows();
    const snap = buildLiveSnapshot({ missionId: "msn_np18_test", plan, snap: { stage: (() => ({ items: [] })) as never, acceptedRows: (k) => rows[k] ?? [], lastSeq: 0 }, status: "running", nowMs: Date.now() });
    const sheet = snap.sheets[0]!;
    expect(sheet.headers.some((h) => h.includes("حالة توثيق") && h.includes("الإيميل"))).toBe(false);
    const flat = JSON.stringify(sheet.rows);
    expect(flat).toContain("p1@example.test");
    expect(flat).toContain("p2@example.test");
  });

  it("M5: buildContactStatusAdminCsv keeps all statuses next to their addresses", () => {
    const plan = makePeoplePlan();
    const rows = makePeopleRows();
    const csv = buildContactStatusAdminCsv(plan, rows);
    expect(csv).not.toBeNull();
    expect(csv).toContain("p1@example.test");
    expect(csv).toContain("موثّق");
    expect(csv).toContain("p2@example.test");
    expect(csv).toContain("غير موثّق");
    expect(csv).toContain("p3@example.test");
    expect(csv).toContain("غير موثّق لهذه الشركة");
    expect(csv).toContain("p4@example.test");
    expect(csv).toContain("غير موثّق — إيميل شخصي");
  });

  it("C1: phone status column and phone type column stay in the sheet with their values", async () => {
    const plan = makePeoplePlan();
    const rows = makePeopleRows();
    const built = await buildMissionFiles(plan, rows, undefined, undefined, { completeContract: false });
    const { headers, cells } = await readSheetCells(built.xlsx);
    expect(headers.some((h) => h.includes("حالة توثيق") && h.includes("التليفون"))).toBe(true);
    expect(headers.some((h) => h.includes("نوع"))).toBe(true);
    expect(cells).toContain("+201000000001");
    expect(cells).toContain("مكتبي");
  });

  it("C2: companies-only plan with company e-mail step hides company e-mail status and keeps company e-mail", async () => {
    const steps: ContactStep[] = [
      {
        kind: "email",
        level: "company",
        own_columns: true,
        stage_key: "companies",
        column_key: "company_email",
        status_key: "company_email_status",
        per_person_usd: 0.01,
        max_person_usd: 0.02,
        finders: [{ id: "fake.mailbox", usd: 0.01, cost_kind: "unit" }],
      } as unknown as ContactStep,
    ];
    const columns = withContactColumns("companies", [{ key: "name", title_ar: "اسم الشركة" }], steps);
    const plan = {
      summary_ar: "شركات",
      total_usd: 1,
      contact_steps: steps,
      stages: [
        {
          key: "companies",
          title_ar: "الشركات",
          endpoint_id: "fake.companies",
          expected_rows: 1,
          planned_rows: 1,
          parent_key: null,
          deliver: true,
          measured_by: ["call_1"],
          columns,
          sample_rows: [{ id: "c1", name: "شركة تجريبية", company_email: "info@example.test", company_email_status: "غير موثّق" }],
        },
      ],
      price: { unitPricePoints: 10, reservePoints: 12, maxChargePoints: 12, deliveredRows: 1, rule: 1, settings: {} },
    } as unknown as PricedPlan;
    const built = await buildMissionFiles(plan, { companies: [{ id: "c1", name: "شركة تجريبية", company_email: "info@example.test", company_email_status: "غير موثّق" }] }, undefined, undefined, { completeContract: false });
    const { headers, cells } = await readSheetCells(built.xlsx);
    expect(headers).toContain("الإيميل العام للشركة");
    expect(headers).not.toContain("حالة توثيق الإيميل العام للشركة");
    expect(cells).toContain("info@example.test");
    expect(cells).not.toContain("غير موثّق");
  });

  it("C4: buildExcludedAdminCsv still lists readable columns including status", () => {
    const plan = makePeoplePlan();
    const rows = makePeopleRows();
    const csv = buildExcludedAdminCsv(plan, {
      people: [{ id: "p1", reason: "other_person", row: rows.people[0]! }],
    });
    expect(csv).not.toBeNull();
    expect(csv).toContain("حالة توثيق الإيميل");
    expect(csv).toContain("موثّق");
  });

  it("C6: D-0117 no-contact row keeps e-mail column in sheet", async () => {
    const plan = makePeoplePlan();
    const rows = {
      people: [
        {
          id: "p_none",
          full_name: "شخص بلا تواصل",
          job_title: "مدير",
          customer_status: "نشط",
          work_email: "",
          work_email_status: "",
          office_phone: "",
          office_phone_status: "",
          office_phone_type: "",
        },
      ],
    };
    const built = await buildMissionFiles(plan, rows, undefined, undefined, { completeContract: false });
    const { headers } = await readSheetCells(built.xlsx);
    expect(headers).toContain("الإيميل");
  });

  it("C7: plan.stages[0].columns still retains work_email_status (plan is not mutated)", async () => {
    const plan = makePeoplePlan();
    const rows = makePeopleRows();
    await buildMissionFiles(plan, rows, undefined, undefined, { completeContract: false });
    expect(plan.stages[0]!.columns.some((c) => c.key === "work_email_status")).toBe(true);
  });

  it("C8 + P1-1: customerPlanView, planEditorView, and editor round trip never expose e-mail status switch and admin CSV keeps all statuses", () => {
    const plan = makePeoplePlan();
    const card = customerPlanView(plan);
    expect(card.stages[0]!.columns.some((c) => c.key === "work_email_status")).toBe(false);
    expect(card.stages[0]!.columns.some((c) => c.key === "office_phone_status")).toBe(true);
    expect(Object.keys(card.stages[0]!.sample_rows[0]!)).not.toContain("work_email_status");

    const editorBefore = planEditorView(plan);
    expect(editorBefore.stages[0]!.columns.some((c) => c.key === "work_email_status")).toBe(false);
    expect(editorBefore.stages[0]!.columns.some((c) => c.key === "office_phone_status")).toBe(true);

    // P1-1: customer toggles off customer_status and saves
    const visibleKeys = editorBefore.stages[0]!.columns.filter((c) => c.key !== "customer_status").map((c) => c.key);
    const edited = applyPlanEdits(plan, { stages: [{ key: "people", columns: visibleKeys }] });
    expect(edited.ok).toBe(true);
    if (!edited.ok) throw new Error("edit failed");

    const editorAfter = planEditorView(edited.plan);
    expect(editorAfter.stages[0]!.columns.some((c) => c.key === "work_email_status")).toBe(false);
    expect((edited.plan.stages[0]!.hidden_columns ?? []).some((c) => c.key === "work_email_status")).toBe(false);

    const adminCsv = buildContactStatusAdminCsv(edited.plan, makePeopleRows());
    expect(adminCsv).not.toBeNull();
    expect(adminCsv).toContain("p3@example.test");
    expect(adminCsv).toContain("غير موثّق لهذه الشركة");
  });

  it("C9 + P2-1: D1 second personal address column shows extra address, keeps blanks empty under markMissingCells, absent when none or running", async () => {
    const plan = makePeoplePlan();
    const rows = makePeopleRows();
    const built = await buildMissionFiles(plan, rows, undefined, undefined, { completeContract: false, markMissingCells: true });
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(built.xlsx as unknown as ArrayBuffer);
    const ws = wb.worksheets[0]!;
    const headers: string[] = [];
    ws.getRow(1).eachCell((cell) => headers.push(String(cell.value ?? "")));
    const extraIdx = headers.indexOf(PERSONAL_EMAIL_EXTRA_TITLE_AR) + 1;
    expect(extraIdx).toBeGreaterThan(0);
    // p1 (row 2) has no extra personal email -> blank, not «غير متوفر»
    expect(String(ws.getRow(2).getCell(extraIdx).value ?? "")).toBe("");
    // p4 (row 5) has p4.personal@example.test
    expect(String(ws.getRow(5).getCell(extraIdx).value ?? "")).toBe("p4.personal@example.test");

    // When no row has a second personal address, no «إيميل شخصي» column
    const noExtraRows = { people: [rows.people[0]!] };
    const builtNoExtra = await buildMissionFiles(plan, noExtraRows, undefined, undefined, { completeContract: false });
    const { headers: h2 } = await readSheetCells(builtNoExtra.xlsx);
    expect(h2).not.toContain(PERSONAL_EMAIL_EXTRA_TITLE_AR);

    // When running (buildLiveSnapshot), no «إيميل شخصي» column
    const live = buildLiveSnapshot({ missionId: "msn_np18_test", plan, snap: { stage: (() => ({ items: [] })) as never, acceptedRows: (k) => rows[k] ?? [], lastSeq: 0 }, status: "running", nowMs: Date.now() });
    expect(live.sheets[0]!.headers).not.toContain(PERSONAL_EMAIL_EXTRA_TITLE_AR);
  });

  it("T1: planner-added status_of or <email>_status is hidden; customer's «حالة العميل» stays", async () => {
    const plan = makePeoplePlan();
    plan.stages[0]!.columns.push({ key: "work_email_extra_status", title_ar: "حالة البريد الإضافي", status_of: "work_email" } as PricedPlan["stages"][number]["columns"][number]);
    const rows = makePeopleRows();
    rows.people[0]!.work_email_extra_status = "موثّق";
    const built = await buildMissionFiles(plan, rows, undefined, undefined, { completeContract: false });
    const { headers } = await readSheetCells(built.xlsx);
    expect(headers).not.toContain("حالة البريد الإضافي");
    expect(headers).toContain("حالة العميل");
  });

  it("T2: CONTACT_EXPECTATION_AR has no e-mail verification clause", () => {
    expect(CONTACT_EXPECTATION_AR).toContain("للبريد المهني");
    expect(CONTACT_EXPECTATION_AR).toContain("الهاتف المكتبي");
    expect(CONTACT_EXPECTATION_AR).not.toMatch(/حالة التحقق|موثّق|توثيق|لم يتوفر تأكيد|حالة[^.،]*للبريد/);
  });

  it("G2 root cause: the e-mail ADDRESS column is never an e-mail status key (status_key === column_key)", () => {
    const people = { key: "people", columns: [{ key: "name" }, { key: "phone", kind: "phone" }, { key: "email", kind: "work_email" }] };
    const steps = (["email", "phone"] as const).map((kind) => ({ kind, column_key: kind, stage_key: "people", status_key: kind, per_person_usd: 0, finders: [] })) as never;
    const keys = emailStatusKeysOf(steps, people);
    expect(keys.has("email")).toBe(false);
  });

  it("G2 root cause: a normal plan (status_key = <col>_status) keeps working", () => {
    const st = [{ kind: "email", column_key: "work_email", stage_key: "people", status_key: "work_email_status", per_person_usd: 0, finders: [] }] as never;
    const keys = emailStatusKeysOf(st, { key: "people", columns: [{ key: "work_email", kind: "work_email" }, { key: "work_email_status", status_of: "work_email" }] });
    expect([...keys].sort()).toContain("work_email_status");
    expect(keys.has("work_email")).toBe(false);
  });
});

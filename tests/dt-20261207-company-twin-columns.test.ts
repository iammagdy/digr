import ExcelJS from "exceljs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { g1 } from "./helpers/g1World";
import { readWorkbook } from "./helpers/agentReplay";
import { buildMissionFiles } from "../agent/src/workbook";
import { countWorkbookItems } from "../agent/src/finalize";
import { readDeliveredWorkbook } from "../agent/src/workbookBilling";
import { firstVersionFromCells } from "../src/lib/agentMission/stage4/versions";
import { MARKS_KEY } from "../src/lib/agentMission/rawMarks";
import { dataSheetsOf } from "../src/lib/agentMission/workbookSheets";
import type { PricedPlan } from "../src/lib/agentMission/plan";

/**
 * DT-20261207-company-twin-columns (Megz D-0485 item 6, «identical columns are always removed»; live finding of QA on main 91e14a69: the sheet «شركات التسويق» had «النطاق» and «المعرّف» identical on all 5 rows). SYNTHETIC FIXTURES ONLY.
 * THE CAUSE: the twin rule compared the plan's columns with each other, but «المعرّف» (and «معرّف الأصل») is a SYSTEM column the writer appends AFTER the layout (workbook.ts `headers = [...columns, ID_HEADER_AR, ...]`), so a data column that holds the row's own id (a company's domain is its id) was never compared with it.
 * THE RULE: the data column that repeats the row key (or the parent key) goes, the key stays (the review and edit tools, the reply threads and the sheet links read it by its header). NOT on the reference's own sheets (companies and their decision makers: the owner's fixed columns), NOT a contact column, NOT a parent-context column.
 */
const stage = (over: Record<string, unknown>) => ({ endpoint_id: "e", expected_rows: 2, planned_rows: 5, parent_key: null, deliver: true, sample_rows: [], measured_by: [], measured_from_calls: [], measured_cost_per_row_usd: 0.0001, ...over });
const plan = (stages: unknown[], extra: Record<string, unknown> = {}): PricedPlan => ({ summary_ar: "ستحصل على شركات. وتفاصيل أخرى.", stages: stages as never, price: { totalCostUsd: 0, deliveredRows: 2, costPerFinalRowUsd: 0.0001, unitPricePoints: 1, reservePoints: 2, maxChargePoints: 2, overCap: false }, ...extra }) as PricedPlan;
const load = async (xlsx: Buffer) => { const wb = new ExcelJS.Workbook(); await wb.xlsx.load(xlsx as unknown as ArrayBuffer); return wb; };
const header = (s: ExcelJS.Worksheet) => (s.getRow(1).values as unknown[]).slice(1).map(String);
/** the company check column is the writer's own (companyQuality.ts); it is not part of what these tests are about */
const planned = (h: string[]) => h.filter((x) => x !== "ملاحظات التحقق");
const column = (s: ExcelJS.Worksheet, title: string) => Array.from({ length: s.rowCount - 1 }, (_, i) => { const v = s.getRow(i + 2).getCell(header(s).indexOf(title) + 1).value; return v && typeof v === "object" && "text" in v ? String((v as { text: unknown }).text) : String(v ?? ""); });
const DOMAINS = ["tar-co.com", "acapitalholding.com", "mnj.global", "te.eg", "theboardconsulting.com"];
const COMPANY_COLUMNS = [{ key: "domain", title_ar: "النطاق" }, { key: "name", title_ar: "النص" }, { key: "country", title_ar: "الدولة" }, { key: "sector", title_ar: "المجال" }];
const companyRows = (n = 5, tweak: (i: number, row: Record<string, unknown>) => void = () => undefined) => DOMAINS.slice(0, n).map((d, i) => { const row: Record<string, unknown> = { id: d, domain: d, name: `شركة ${i + 1}`, country: "مصر", sector: "Marketing Services" }; tweak(i, row); return row; });
const companySheet = async (columns = COMPANY_COLUMNS, rows = companyRows(), extra: Record<string, unknown> = {}, marked = false) => {
  const p = plan([stage({ key: "companies", title_ar: "شركات التسويق", columns })], extra);
  const rowsIn = marked ? rows.map((r) => ({ ...r, [MARKS_KEY]: { reply: false, repost: false, lang: "ar", inPeriod: true, named: null } })) : rows;
  const built = await buildMissionFiles(p, { companies: rowsIn });
  const wb = await load(built.xlsx);
  return { sheet: wb.getWorksheet("شركات التسويق")!, built, wb, p };
};

describe("1. a data column that repeats the row's own id is removed (must-pass: the live finding)", () => {
  for (const marked of [false, true]) {
    it(`${marked ? "raw (marked) sheet" : "plain sheet"}: the company sheet loses «النطاق» (the same text as the id on all 5 rows); the id stays; no other column or row is lost`, async () => {
      const { sheet } = await companySheet(COMPANY_COLUMNS, companyRows(), {}, marked);
      expect(header(sheet)).not.toContain("النطاق");
      expect(header(sheet).filter((h) => h === "المعرّف")).toHaveLength(1);
      expect(header(sheet)).toEqual(expect.arrayContaining(["النص", "الدولة", "المجال", "المعرّف"]));
      expect(column(sheet, "المعرّف")).toEqual(DOMAINS);
      expect(sheet.rowCount).toBe(6);
    });
  }
  it("the order of the kept columns is the plan's, the id last (as in the real files)", async () => {
    const { sheet } = await companySheet();
    expect(planned(header(sheet))).toEqual(["النص", "الدولة", "المجال", "المعرّف"]);
  });
  it("the twin may be any column of the plan, not the first: a column in the middle that repeats the id goes too", async () => {
    const cols = [{ key: "name", title_ar: "النص" }, { key: "website", title_ar: "الرابط" }, { key: "country", title_ar: "الدولة" }];
    const { sheet } = await companySheet(cols, companyRows(5, (_i, r) => { r.website = r.id; }));
    expect(planned(header(sheet))).toEqual(["النص", "الدولة", "المعرّف"]);
  });
  it("a child sheet: a data column that repeats the CHILD'S own id goes too (people whose id is an opaque handle, not a link)", async () => {
    const parent = stage({ key: "companies", title_ar: "الشركات", columns: [{ key: "name", title_ar: "الاسم" }] });
    const child = stage({ key: "people", title_ar: "الموظفون", parent_key: "companies", columns: [{ key: "pname", title_ar: "اسم الموظف" }, { key: "profile", title_ar: "الصفحة" }] });
    const parents = DOMAINS.slice(0, 2).map((d, i) => ({ id: d, name: `شركة ${i + 1}` }));
    const kids = DOMAINS.slice(0, 2).flatMap((d, i) => [0, 1].map((k) => ({ id: `in-${i}-${k}`, parent_id: d, pname: `موظف ${i}-${k}`, profile: `in-${i}-${k}` })));
    const wb = await load((await buildMissionFiles(plan([parent, child]), { companies: parents, people: kids })).xlsx);
    const people = wb.getWorksheet("الموظفون")!;
    expect(header(people)).toEqual(["الاسم", "اسم الموظف", "المعرّف", "معرّف الأصل"]);
    expect(column(people, "المعرّف")).toEqual(kids.map((k) => k.id));
  });
});

describe("1b. what is NOT touched: the reference sheets, contact columns, parent-context columns", () => {
  beforeEach(() => vi.stubEnv("JOB_MAX_POINTS_CAP", ""));
  afterEach(() => vi.unstubAllEnvs());
  it("COUNTER the reference sheets (companies and their decision makers, golden prompt G1): the company's professional page and the person's professional page stay beside the id that repeats them", async () => {
    const wb = await readWorkbook(await g1());
    const [companies, managers] = dataSheetsOf(wb);
    expect(header(companies)).toEqual(expect.arrayContaining(["صفحة الشركة على الشبكة المهنية", "المعرّف"]));
    expect(header(managers)).toEqual(expect.arrayContaining(["الملف المهني للشخص", "المعرّف", "معرّف الأصل"]));
  });
  it("COUNTER a child's own column that repeats the PARENT id (the company's website on a person row) describes the parent and stays", async () => {
    const parent = stage({ key: "companies", title_ar: "الشركات", columns: [{ key: "name", title_ar: "الاسم" }] });
    const child = stage({ key: "people", title_ar: "الموظفون", parent_key: "companies", columns: [{ key: "pname", title_ar: "اسم الموظف" }, { key: "owner", title_ar: "موقع الشركة" }] });
    const parents = DOMAINS.slice(0, 3).map((d, i) => ({ id: d, name: `شركة ${i + 1}` }));
    const kids = parents.flatMap((p, i) => [0, 1].map((k) => ({ id: `${i}-${k}`, parent_id: p.id, pname: `موظف ${i}-${k}`, owner: p.id })));
    const people = (await load((await buildMissionFiles(plan([parent, child]), { companies: parents, people: kids })).xlsx)).getWorksheet("الموظفون")!;
    expect(header(people)).toEqual(expect.arrayContaining(["اسم الموظف", "موقع الشركة", "معرّف الأصل"]));
  });
  it("COUNTER a parent-context column (the parent's link on a child row) stays even when it repeats the parent id", async () => {
    const parent = stage({ key: "companies", title_ar: "الشركات", columns: [{ key: "name", title_ar: "الاسم" }, { key: "site", title_ar: "الموقع" }] });
    const child = stage({ key: "people", title_ar: "الموظفون", parent_key: "companies", columns: [{ key: "pname", title_ar: "اسم الموظف" }] });
    const parents = DOMAINS.slice(0, 3).map((d, i) => ({ id: `https://${d}`, name: `شركة ${i + 1}`, site: `https://${d}` }));
    const kids = parents.flatMap((p, i) => [0, 1].map((k) => ({ id: `${i}-${k}`, parent_id: p.id, pname: `موظف ${i}-${k}` })));
    const people = (await load((await buildMissionFiles(plan([parent, child]), { companies: parents, people: kids })).xlsx)).getWorksheet("الموظفون")!;
    expect(header(people)).toEqual(expect.arrayContaining(["اسم الموظف", "الموقع", "معرّف الأصل"]));
  });
  it("COUNTER a contact column the customer did not ask for but that holds the id on every row (a person whose id is the mailbox) is still a data column", async () => {
    const cols = [{ key: "name", title_ar: "الاسم" }, { key: "email", title_ar: "البريد", kind: "work_email" }];
    const { sheet } = await companySheet(cols, companyRows(5, (_i, r) => { r.email = r.id; }));
    expect(header(sheet)).toContain("البريد");
  });
});

describe("2. the counters: what is not a twin stays", () => {
  it("COUNTER equal on all rows but one: both stay", async () => {
    const { sheet } = await companySheet(COMPANY_COLUMNS, companyRows(5, (i, r) => { if (i === 4) r.domain = "other.example"; }));
    expect(header(sheet)).toEqual(expect.arrayContaining(["النطاق", "المعرّف"]));
  });
  it("COUNTER a one-row file keeps its columns", async () => {
    const { sheet } = await companySheet(COMPANY_COLUMNS, companyRows(1));
    expect(header(sheet)).toEqual(expect.arrayContaining(["النطاق", "النص", "المعرّف"]));
  });
  it("COUNTER a constant column is data, not a copy of the id (all rows read مصر)", async () => {
    const { sheet } = await companySheet();
    expect(header(sheet)).toContain("الدولة");
  });
  it("COUNTER a data column that merely looks like the id on a few rows keeps both (case or spacing of one row differs)", async () => {
    const { sheet } = await companySheet(COMPANY_COLUMNS, companyRows(5, (i, r) => { if (i === 2) r.domain = "MNJ.global"; }));
    expect(header(sheet)).toContain("النطاق");
  });
  it("EXEMPTION a status column equal to the id on every row is never merged (status_of)", async () => {
    const cols = [...COMPANY_COLUMNS.slice(1), { key: "verified", title_ar: "حالة", status_of: "domain" }];
    const { sheet } = await companySheet(cols, companyRows(5, (_i, r) => { r.verified = r.id; }));
    expect(header(sheet)).toContain("حالة");
  });
  it("EXEMPTION a type column equal to the id is never merged (type_of)", async () => {
    const cols = [...COMPANY_COLUMNS.slice(1), { key: "kind", title_ar: "النوع", type_of: "domain" }];
    const { sheet } = await companySheet(cols, companyRows(5, (_i, r) => { r.kind = r.id; }));
    expect(header(sheet)).toContain("النوع");
  });
  it("EXEMPTION a contact column the customer asked for (billing reads it by its header) is kept even when it repeats the id", async () => {
    const cols = [{ key: "name", title_ar: "النص" }, { key: "email", title_ar: "الإيميل", kind: "work_email" }];
    const p = { contact_steps: [{ stage_key: "companies", kind: "email", column_key: "email", per_person_usd: 0.01, finders: [{ id: "x", usd: 0.01 }] }] };
    const { sheet } = await companySheet(cols, companyRows(5, (_i, r) => { r.email = r.id; }), p);
    expect(header(sheet)).toContain("الإيميل");
  });
  it("EXEMPTION a column the contact step is bound to (by its key, no contact kind on the column) is kept even when it repeats the id", async () => {
    const cols = [{ key: "name", title_ar: "النص" }, { key: "email", title_ar: "الإيميل" }];
    const p = { contact_steps: [{ stage_key: "companies", kind: "email", column_key: "email", per_person_usd: 0.01, finders: [{ id: "x", usd: 0.01 }] }] };
    const { sheet } = await companySheet(cols, companyRows(5, (_i, r) => { r.email = r.id; }), p);
    expect(header(sheet)).toContain("الإيميل");
  });
  it("EXEMPTION an availability counter (likes) that equals the id is never merged", async () => {
    const cols = [{ key: "name", title_ar: "النص" }, { key: "likes", title_ar: "الإعجابات" }];
    const rows = [1, 2, 3].map((n) => ({ id: String(n * 10), name: `منشور ${n}`, likes: String(n * 10) }));
    const { sheet } = await companySheet(cols, rows, { compiled: { by: "compiler", fields: [], conditions: [] } });
    expect(header(sheet)).toContain("الإعجابات");
  });
});

describe("3. billing, counts and the file's keys are unchanged", () => {
  it("the delivered count is the rows of the sheet, and the billing layout names exactly the columns of the sheet (the company check column included)", async () => {
    const { built, sheet } = await companySheet();
    expect(await countWorkbookItems(built.xlsx)).toBe(5);
    expect(built.billingLayout[0].headers).toEqual(header(sheet));
    expect(planned(built.billingLayout[0].headers)).toEqual(["النص", "الدولة", "المجال", "المعرّف"]);
  });
  it("the billing binding of a requested contact column follows its column after a twin left before it (the index is the kept column's, in the file)", async () => {
    const cols = [{ key: "domain", title_ar: "النطاق" }, { key: "name", title_ar: "النص" }, { key: "email", title_ar: "الإيميل", kind: "work_email" }];
    const p = { contact_steps: [{ stage_key: "companies", kind: "email", column_key: "email", per_person_usd: 0.01, finders: [{ id: "x", usd: 0.01 }] }] };
    const { built, sheet } = await companySheet(cols, companyRows(5, (i, r) => { r.email = `info${i}@example.com`; }), p);
    expect(header(sheet)).not.toContain("النطاق");
    const at = header(sheet).indexOf("الإيميل") + 1;
    expect(built.billingLayout[0].contacts).toEqual([{ column: at, key: "email" }]);
    expect(built.billingLayout[0].headers).toEqual(header(sheet));
  });
  it("the row keys the review and edit tools read are the same as before: each row's id is read from the «المعرّف» column", async () => {
    const { wb } = await companySheet();
    const sheet = dataSheetsOf(wb)[0];
    const cells = Array.from({ length: sheet.rowCount }, (_, i) => (sheet.getRow(i + 1).values as unknown[]).slice(1).map((v) => String(v && typeof v === "object" && "text" in v ? (v as { text: unknown }).text : v ?? "")));
    const v = firstVersionFromCells({ missionId: "msn_x", createdAt: "2026-12-07T00:00:00Z", cells: { [sheet.name]: cells } });
    expect(v.sheets[0].rows.map((r) => r.id)).toEqual(DOMAINS);
  });
  it("a sheet with no twin is byte-for-byte the same cells as before: headers and values of a plain posts sheet", async () => {
    const p = plan([stage({ key: "posts", title_ar: "المنشورات", columns: [{ key: "text", title_ar: "نص المنشور" }, { key: "a", title_ar: "الإعجابات" }] })]);
    const rows = [1, 2, 3].map((n) => ({ id: `r${n}`, text: `منشور ${n}`, a: String(n + 1) }));
    const sheet = (await load((await buildMissionFiles(p, { posts: rows })).xlsx)).getWorksheet("المنشورات")!;
    expect(header(sheet)).toEqual(["نص المنشور", "الإعجابات", "المعرّف"]);
    expect(column(sheet, "المعرّف")).toEqual(["r1", "r2", "r3"]);
  });
});

/**
 * AMENDMENT 1/1 (D-0508, Code Reviewer Gate 1 r1 note N1): a column that repeats the id is NOT dropped when its values are web links (http/https), because it is the clickable link; the id cell is plain text (Stage 4 reads it) and is not made a link.
 * The guard is the very check the writer uses to turn a column into a link (`isUrl`, workbook.ts), no word or provider list; a mixed column (some rows links, some not) is kept (fail safe).
 */
const cell = (s: ExcelJS.Worksheet, title: string, row: number) => s.getRow(row).getCell(header(s).indexOf(title) + 1).value as unknown;
const PAGES = DOMAINS.map((d) => `https://pages.example/company/${d}`);
const linkRows = (urls = PAGES, tweak: (i: number, row: Record<string, unknown>) => void = () => undefined) => urls.map((u, i) => { const row: Record<string, unknown> = { id: u, page: u, name: `شركة ${i + 1}`, country: "مصر" }; tweak(i, row); return row; });
const LINK_COLUMNS = [{ key: "page", title_ar: "صفحة الشركة" }, { key: "name", title_ar: "النص" }, { key: "country", title_ar: "الدولة" }];

describe("4. AMENDMENT: a column of web links that repeats the id is kept (it is the clickable link)", () => {
  for (const marked of [false, true]) {
    it(`${marked ? "raw (marked) sheet" : "plain sheet"}: the company sheet whose id is a page URL keeps the link column, each cell stays a hyperlink to the same URL, 5 rows`, async () => {
      const { sheet, built } = await companySheet(LINK_COLUMNS, linkRows(), {}, marked);
      expect(header(sheet)).toEqual(expect.arrayContaining(["صفحة الشركة", "المعرّف"]));
      for (let i = 0; i < 5; i += 1) {
        const v = cell(sheet, "صفحة الشركة", i + 2) as { text?: string; hyperlink?: string };
        expect(v.hyperlink).toBe(PAGES[i]);
        expect(v.text).toBe(PAGES[i]);
      }
      expect(sheet.rowCount).toBe(6);
      expect(await countWorkbookItems(built.xlsx)).toBe(5);
      expect(built.billingLayout[0].headers).toEqual(header(sheet));
    });
  }
  it("a people (child) sheet whose id is the profile URL keeps the profile column as a hyperlink; the count and the billing layout are the same", async () => {
    const parent = stage({ key: "companies", title_ar: "الشركات", columns: [{ key: "name", title_ar: "الاسم" }] });
    const child = stage({ key: "people", title_ar: "الموظفون", parent_key: "companies", columns: [{ key: "pname", title_ar: "اسم الموظف" }, { key: "profile", title_ar: "الصفحة" }] });
    const parents = DOMAINS.slice(0, 2).map((d, i) => ({ id: d, name: `شركة ${i + 1}` }));
    const kids = DOMAINS.slice(0, 2).flatMap((d, i) => [0, 1].map((k) => ({ id: `https://x.example/in/${i}-${k}`, parent_id: d, pname: `موظف ${i}-${k}`, profile: `https://x.example/in/${i}-${k}` })));
    const built = await buildMissionFiles(plan([parent, child]), { companies: parents, people: kids });
    const people = (await load(built.xlsx)).getWorksheet("الموظفون")!;
    expect(header(people)).toEqual(["الاسم", "اسم الموظف", "الصفحة", "المعرّف", "معرّف الأصل"]);
    kids.forEach((k, i) => expect((cell(people, "الصفحة", i + 2) as { hyperlink?: string }).hyperlink).toBe(k.id));
    expect(people.rowCount).toBe(5);
    expect(await countWorkbookItems(built.xlsx)).toBe(6);
    expect(built.billingLayout[1].headers).toEqual(header(people));
  });
  it("FAIL SAFE mixed: some rows are links and some are not (a column equal to the id on every row) → kept", async () => {
    const urls = [PAGES[0], PAGES[1], DOMAINS[2], DOMAINS[3], DOMAINS[4]];
    const { sheet } = await companySheet(LINK_COLUMNS, linkRows(urls));
    expect(header(sheet)).toContain("صفحة الشركة");
    expect(column(sheet, "صفحة الشركة")).toEqual(urls);
  });
  it("FAIL SAFE a single link row among bare values is enough to keep the column", async () => {
    const urls = [DOMAINS[0], DOMAINS[1], DOMAINS[2], DOMAINS[3], PAGES[4]];
    const { sheet } = await companySheet(LINK_COLUMNS, linkRows(urls));
    expect(header(sheet)).toContain("صفحة الشركة");
  });
  it("the id cell stays plain text, not a hyperlink (Stage 4 reads it): out of scope, pinned", async () => {
    const { sheet } = await companySheet(LINK_COLUMNS, linkRows());
    const id = cell(sheet, "المعرّف", 2) as unknown;
    expect(typeof id === "object" && id !== null && "hyperlink" in (id as object)).toBe(false);
    expect(column(sheet, "المعرّف")).toEqual(PAGES);
  });
  it("the rows Stage 4 reads are the same: each id is read from the «المعرّف» column when the link column stays", async () => {
    const { wb } = await companySheet(LINK_COLUMNS, linkRows());
    const sheet = dataSheetsOf(wb)[0];
    const cells = Array.from({ length: sheet.rowCount }, (_, i) => (sheet.getRow(i + 1).values as unknown[]).slice(1).map((v) => String(v && typeof v === "object" && "text" in v ? (v as { text: unknown }).text : v ?? "")));
    const v = firstVersionFromCells({ missionId: "msn_x", createdAt: "2026-12-07T00:00:00Z", cells: { [sheet.name]: cells } });
    expect(v.sheets[0].rows.map((r) => r.id)).toEqual(PAGES);
  });
  it("COUNTER (v1 unchanged) the company sheet whose id is a bare domain: «النطاق» = id on all rows is still dropped", async () => {
    const { sheet } = await companySheet();
    expect(header(sheet)).not.toContain("النطاق");
  });
  it("COUNTER a value with no http/https scheme (a «www.» address) is not a link for the writer and is still dropped as a twin", async () => {
    const www = DOMAINS.map((d) => `www.${d}`);
    const { sheet } = await companySheet(LINK_COLUMNS, linkRows(www));
    expect(header(sheet)).not.toContain("صفحة الشركة");
    expect(column(sheet, "المعرّف")).toEqual(www);
  });
  it("COUNTER links equal to the id on all rows but one are kept anyway (both stay, as before)", async () => {
    const { sheet } = await companySheet(LINK_COLUMNS, linkRows(PAGES, (i, r) => { if (i === 4) r.page = "https://pages.example/other"; }));
    expect(header(sheet)).toContain("صفحة الشركة");
  });
  it("COUNTER a one-row file keeps its link column", async () => {
    const { sheet } = await companySheet(LINK_COLUMNS, linkRows(PAGES.slice(0, 1)));
    expect(header(sheet)).toContain("صفحة الشركة");
  });
  it("COUNTER a non-link column that equals the id on a sheet whose OTHER column holds links is still dropped (the guard is per column)", async () => {
    const cols = [{ key: "page", title_ar: "صفحة الشركة" }, { key: "copy", title_ar: "نسخة" }, { key: "name", title_ar: "النص" }];
    const rows = DOMAINS.map((d, i) => ({ id: d, page: `https://pages.example/${d}`, copy: d, name: `شركة ${i + 1}` }));
    const { sheet } = await companySheet(cols, rows);
    expect(header(sheet)).toContain("صفحة الشركة");
    expect(header(sheet)).not.toContain("نسخة");
  });
  it("COUNTER (unchanged since the first PR) two plan columns of links that are equal on every row and are NOT the id: one is still collapsed", async () => {
    const cols = [{ key: "a", title_ar: "رابط أ" }, { key: "b", title_ar: "رابط ب" }, { key: "name", title_ar: "النص" }];
    const rows = DOMAINS.map((d, i) => ({ id: `r${i}`, a: `https://pages.example/${d}`, b: `https://pages.example/${d}`, name: `شركة ${i + 1}` }));
    const { sheet } = await companySheet(cols, rows);
    expect(["رابط أ", "رابط ب"].filter((t) => header(sheet).includes(t))).toHaveLength(1);
  });
});

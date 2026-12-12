import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { buildLiveSnapshot } from "../agent/src/stage2/liveSnapshot";
import { buildMissionFiles, keyTwinMinDistinct, sameValues } from "../agent/src/workbook";
import { LiveSheetGrid } from "../src/components/mission/LiveSheetGrid";
import { pollResponse } from "../src/lib/agentMission/stage2/liveSheet";
import type { PricedPlan } from "../src/lib/agentMission/plan";

/**
 * DT-20261209-grid-twins. (1) The live grid showed a column that repeats the row's own id for the FIRST row and hid it from the second row on (the headers moved while rows landed): the worker lays the sheet out again on every
 * snapshot from the rows saved so far, and the twin rule needs two different values, so one row never counts as a twin (workbook.ts `sameValues`). (2) Y2 (Code Reviewer, PR #791): the reference sheets' exemption from the
 * row-key twin check was pinned only by URL columns. SYNTHETIC FIXTURES ONLY. The grid is drawn by the real component from the real worker snapshot through the route's own contract.
 */
const stage = (over: Record<string, unknown>) => ({ endpoint_id: "e", expected_rows: 2, planned_rows: 5, parent_key: null, deliver: true, sample_rows: [], measured_by: [], measured_from_calls: [], measured_cost_per_row_usd: 0.0001, ...over });
const plan = (stages: unknown[]): PricedPlan => ({ summary_ar: "ستحصل على شركات. وتفاصيل أخرى.", stages: stages as never, price: { totalCostUsd: 0, deliveredRows: 5, costPerFinalRowUsd: 0.0001, unitPricePoints: 1, minChargePoints: 0, reservePoints: 5, maxChargePoints: 5 } as never }) as PricedPlan;
const NAMES = ["الأولى للتسويق", "نجوم المال", "ميديا جلوبال", "تاج للاستشارات", "مجموعة الأفق"];
const DOMAINS = ["tar-co.com", "acapitalholding.com", "mnj.global", "te.eg", "theboardconsulting.com"];
const PAGES = DOMAINS.map((d) => `https://${d}/company`);
const COLUMNS = [{ key: "domain", title_ar: "النطاق" }, { key: "name", title_ar: "النص" }, { key: "country", title_ar: "الدولة" }];
const COMPANIES = (n: number, ids: string[] = DOMAINS) => ids.slice(0, n).map((id, i) => ({ id, domain: id, name: NAMES[i], country: "مصر" }));
const companyPlan = (columns = COLUMNS) => plan([stage({ key: "companies", title_ar: "شركات التسويق", columns })]);
const snapOf = (rows: Array<Record<string, unknown>>) => ({ acceptedRows: (_k: string, limit?: number) => rows.slice(0, limit), stage: () => ({}) as never, lastSeq: rows.length }) as never;
const snapshot = (p: PricedPlan, rows: Array<Record<string, unknown>>, status: "running" | "done" = "running") => buildLiveSnapshot({ missionId: "m", plan: p, snap: snapOf(rows), status, nowMs: 0 });
const SIZES = [1, 2, 3, 5];
const drawn = (p: PricedPlan, rows: Array<Record<string, unknown>>, status: "running" | "done" = "running") => {
  const r = pollResponse(snapshot(p, rows, status), { cursor: null, sheet: null, offset: 0, limit: 50, tail: true });
  if (!r.changed) throw new Error("unchanged");
  const html = renderToStaticMarkup(createElement(LiveSheetGrid, { data: r }));
  const headers = [...html.matchAll(/data-testid="live-grid-header">([^<]*)</g)].map((m) => m[1]);
  const first = html.split('data-testid="live-grid-row"')[1] ?? "";
  const cells = [...first.matchAll(/role="gridcell"([^>]*)>/g)].map((m) => /title="([^"]*)"/.exec(m[1])?.[1] ?? "");
  return { html, headers, firstRowCells: cells, sheet: r.sheets[0] };
};

describe("(1) NO FLICKER: the grid's headers and its first row do not move while rows land", () => {
  it("MUST-PASS: a company sheet whose domain column repeats the id (bare domains): the headers and row 1 are the same with 1, 2, 3 and 5 rows (the column is not shown for row 1 only)", () => {
    const p = companyPlan();
    const all = SIZES.map((n) => drawn(p, COMPANIES(n)));
    for (const g of all) {
      expect(g.headers).toEqual(["النص", "الدولة", "المعرّف"]);
      expect(g.firstRowCells).toEqual([NAMES[0], "مصر", DOMAINS[0]]);
    }
  });
  it("MUST-PASS (D-0524): the identifier is shown ONCE, under «المعرّف», for a non-URL identifier (the twin column is not drawn beside it)", () => {
    for (const n of SIZES) {
      const g = drawn(companyPlan(), COMPANIES(n));
      expect(g.headers.filter((h) => h === "المعرّف")).toHaveLength(1);
      expect(g.headers).not.toContain("النطاق");
      expect(g.firstRowCells.filter((c) => c === DOMAINS[0])).toHaveLength(1);
    }
  });
  it("MUST-PASS (D-0524): a URL identifier keeps its link column (the clickable one, D-0508) and the id stays once under «المعرّف»: stable with 1, 2, 3 and 5 rows", () => {
    const cols = [{ key: "domain", title_ar: "صفحة الشركة" }, { key: "name", title_ar: "النص" }, { key: "country", title_ar: "الدولة" }];
    const all = SIZES.map((n) => drawn(companyPlan(cols), COMPANIES(n, PAGES)));
    for (const g of all) {
      expect(g.headers).toEqual(["صفحة الشركة", "النص", "الدولة", "المعرّف"]);
      expect(g.headers.filter((h) => h === "المعرّف")).toHaveLength(1);
      expect(g.firstRowCells).toEqual([PAGES[0], NAMES[0], "مصر", PAGES[0]]);
    }
  });
  it("the snapshot of the worker itself (not only the drawing): the sheet's headers are the same at every size", () => {
    const sets = SIZES.map((n) => JSON.stringify(snapshot(companyPlan(), COMPANIES(n)).sheets[0].headers));
    expect(new Set(sets).size).toBe(1);
  });
  it("COUNTER (the file is unchanged): a ONE-row file keeps the column (D-0485: a file of one row is data); with five rows it is dropped", async () => {
    const header = async (rows: Array<Record<string, unknown>>) => { const wb = new ExcelJS.Workbook(); await wb.xlsx.load((await buildMissionFiles(companyPlan(), { companies: rows })).xlsx as unknown as ArrayBuffer); return ((wb.getWorksheet("شركات التسويق")!.getRow(1).values as unknown[]).slice(1)).map(String); };
    expect(await header(COMPANIES(1))).toEqual(expect.arrayContaining(["النطاق", "النص", "المعرّف"]));
    expect(await header(COMPANIES(5))).not.toContain("النطاق");
  });
  it("COUNTER (the finished sheet is the file's): a DONE snapshot with one row has the file's headers (the column kept), with five rows the file's too", () => {
    expect(snapshot(companyPlan(), COMPANIES(1), "done").sheets[0].headers).toEqual(["النطاق", "النص", "الدولة", "المعرّف"]);
    expect(snapshot(companyPlan(), COMPANIES(5), "done").sheets[0].headers).toEqual(["النص", "الدولة", "المعرّف"]);
  });
  it("COUNTER (grids without twins are unchanged): a sheet with no twin has the same sheets running and done, at every size", () => {
    const cols = [{ key: "name", title_ar: "النص" }, { key: "country", title_ar: "الدولة" }];
    for (const n of SIZES) {
      const rows = COMPANIES(n);
      expect(JSON.stringify(snapshot(companyPlan(cols), rows, "running").sheets)).toBe(JSON.stringify(snapshot(companyPlan(cols), rows, "done").sheets));
    }
  });
  it("COUNTER: two PLAN columns that are equal on the single row (not the id) both stay at one row, as in the file (only the row key is judged ahead)", () => {
    const cols = [{ key: "name", title_ar: "النص" }, { key: "country", title_ar: "الدولة" }, { key: "land", title_ar: "البلد" }];
    const rows = COMPANIES(1).map((r) => ({ ...r, land: r.country }));
    expect(snapshot(companyPlan(cols), rows).sheets[0].headers).toEqual(["النص", "الدولة", "البلد", "المعرّف"]);
  });
  it("COUNTER: a column that is NOT the id on the single row stays (equal on none)", () => {
    const rows = COMPANIES(1).map((r) => ({ ...r, domain: `www.${r.domain}` }));
    expect(snapshot(companyPlan(), rows).sheets[0].headers).toContain("النطاق");
  });
  it("the rule's own numbers: a live sheet judges one row as the rows that follow will (1), two rows and a file use two different values", () => {
    expect(keyTwinMinDistinct(1, true)).toBe(1);
    expect(keyTwinMinDistinct(1, false)).toBe(2);
    expect(keyTwinMinDistinct(2, true)).toBe(2);
    expect(keyTwinMinDistinct(5, true)).toBe(2);
    expect(sameValues(["a"], ["a"])).toBe(false);
    expect(sameValues(["a"], ["a"], 1)).toBe(true);
    expect(sameValues(["a", "b"], ["a", "b"])).toBe(true);
  });
  it("E1 parent-context twin is NOT judged ahead: a child's own column equal to the parent's context column on ONE row keeps both, as the file does", () => {
    const p = plan([
      stage({ key: "companies", title_ar: "شركات", columns: [{ key: "name", title_ar: "الاسم" }] }),
      stage({ key: "people", title_ar: "الموظفون", parent_key: "companies", columns: [{ key: "pname", title_ar: "اسم الموظف" }] }),
    ]);
    const rows: Record<string, Array<Record<string, unknown>>> = {
      companies: [{ id: "a.com", name: "شركة" }],
      people: [{ id: "p1", parent_id: "a.com", pname: "شركة" }],
    };
    const multiSnap = { acceptedRows: (k: string, limit?: number) => (rows[k] ?? []).slice(0, limit), stage: () => ({}) as never, lastSeq: 9 } as never;
    const run = buildLiveSnapshot({ missionId: "m", plan: p, snap: multiSnap, status: "running", nowMs: 0 }).sheets.map((sh) => sh.headers);
    const done = buildLiveSnapshot({ missionId: "m", plan: p, snap: multiSnap, status: "done", nowMs: 0 }).sheets.map((sh) => sh.headers);
    expect(run).toEqual(done);
  });
});

describe("(2) Y2: the reference sheets keep a NON-URL column that repeats the id (the exemption is pinned on its own, not by a URL)", () => {
  const reference = () => plan([
    stage({ key: "companies", title_ar: "شركات التسويق", columns: [{ key: "domain", title_ar: "النطاق" }, { key: "name", title_ar: "الاسم" }] }),
    stage({ key: "people", title_ar: "الموظفون", parent_key: "companies", role_preference: { role: "manager" }, columns: [{ key: "pname", title_ar: "اسم الموظف" }, { key: "handle", title_ar: "الحساب المهني" }] }),
  ]);
  const people = (n: number) => DOMAINS.slice(0, n).flatMap((d, i) => [0, 1].map((k) => ({ id: `p-${i}-${k}`, parent_id: d, pname: `موظف ${i}-${k}`, handle: `p-${i}-${k}` })));
  const companies = (n: number) => DOMAINS.slice(0, n).map((d, i) => ({ id: d, domain: d, name: NAMES[i] }));
  const headersOf = async (p: PricedPlan, rows: Record<string, Array<Record<string, unknown>>>, name: string) => { const wb = new ExcelJS.Workbook(); await wb.xlsx.load((await buildMissionFiles(p, rows)).xlsx as unknown as ArrayBuffer); return ((wb.getWorksheet(name)!.getRow(1).values as unknown[]).slice(1)).map(String); };
  it("MUST-PASS (kills Y2): on the reference sheets (companies and their decision makers) a data column equal to the id on every row stays: «النطاق» on the companies' sheet and «الحساب المهني» on the people's, both bare, no URL", async () => {
    expect(await headersOf(reference(), { companies: companies(5), people: people(5) }, "شركات التسويق")).toContain("النطاق");
    expect(await headersOf(reference(), { companies: companies(5), people: people(5) }, "الموظفون")).toContain("الحساب المهني");
  });
  it("COUNTER: the same rows on a plan that is NOT a reference delivery (the people stage has no manager role) lose the twin columns, as before", async () => {
    const plain = plan([
      stage({ key: "companies", title_ar: "شركات التسويق", columns: [{ key: "domain", title_ar: "النطاق" }, { key: "name", title_ar: "الاسم" }] }),
      stage({ key: "people", title_ar: "الموظفون", parent_key: "companies", columns: [{ key: "pname", title_ar: "اسم الموظف" }, { key: "handle", title_ar: "الحساب المهني" }] }),
    ]);
    expect(await headersOf(plain, { companies: companies(5), people: people(5) }, "شركات التسويق")).not.toContain("النطاق");
    expect(await headersOf(plain, { companies: companies(5), people: people(5) }, "الموظفون")).not.toContain("الحساب المهني");
  });
  it("the live sheet of a reference delivery equals the file's headers: the same columns at five rows, running or done", () => {
    const rowsByStage: Record<string, Array<Record<string, unknown>>> = { companies: companies(5), people: people(5) };
    const snap = { acceptedRows: (k: string) => rowsByStage[k] ?? [], stage: () => ({}) as never, lastSeq: 10 } as never;
    const run = buildLiveSnapshot({ missionId: "m", plan: reference(), snap, status: "running", nowMs: 0 });
    const done = buildLiveSnapshot({ missionId: "m", plan: reference(), snap, status: "done", nowMs: 0 });
    expect(run.sheets.map((s) => s.headers)).toEqual(done.sheets.map((s) => s.headers));
    expect(run.sheets[0].headers).toContain("النطاق");
  });
});

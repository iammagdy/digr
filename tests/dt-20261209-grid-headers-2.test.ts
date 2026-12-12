import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { buildLiveSnapshot } from "../agent/src/stage2/liveSnapshot";
import { buildMissionFiles } from "../agent/src/workbook";
import { LiveSheetGrid } from "../src/components/mission/LiveSheetGrid";
import { dropStaleLayouts, layoutKeyOf, takeInWindow } from "../src/lib/agentMission/stage2/liveRowCache";
import { pollResponse } from "../src/lib/agentMission/stage2/liveSheet";
import type { PricedPlan } from "../src/lib/agentMission/plan";

/**
 * DT-20261209-grid-headers-2. A live grid's columns must not appear, vanish or move while rows land. (1) «ملاحظات التحقق» was added the first time a company held a note (a duplicate site on row 2, a company the details step had
 * not reached yet) and could vanish again at the end; «دقة التاريخ» was added with the first row that holds a computed date: a running sheet is now laid out without them, the finished sheet and the file keep the rule. (2) The screen
 * kept rows by index and dropped them only when an id changed, so a row received under the old headers was drawn under the new ones: the cache now drops a sheet's rows when its headers change. SYNTHETIC FIXTURES ONLY.
 */
const stage = (over: Record<string, unknown>) => ({ endpoint_id: "e", expected_rows: 2, planned_rows: 5, parent_key: null, deliver: true, sample_rows: [], measured_by: [], measured_from_calls: [], measured_cost_per_row_usd: 0.0001, ...over });
const plan = (stages: unknown[]): PricedPlan => ({ summary_ar: "ستحصل على شركات. وتفاصيل أخرى.", stages: stages as never, price: { totalCostUsd: 0, deliveredRows: 5, costPerFinalRowUsd: 0.0001, unitPricePoints: 1, minChargePoints: 0, reservePoints: 5, maxChargePoints: 5 } as never } as never);
const NOTE = "ملاحظات التحقق";
const PRECISION = "دقة التاريخ";
const COMPANY = stage({ key: "companies", title_ar: "شركات مستحضرات", columns: [{ key: "name", title_ar: "الاسم" }, { key: "website", title_ar: "الموقع الإلكتروني" }, { key: "city", title_ar: "المدينة" }] });
const PEOPLE = stage({ key: "people", title_ar: "الموظفون", parent_key: "companies", columns: [{ key: "pname", title_ar: "اسم الموظف" }, { key: "title", title_ar: "الوظيفة" }] });
const POSTS = stage({ key: "posts", title_ar: "منشورات", columns: [{ key: "text", title_ar: "النص" }, { key: "date", title_ar: "التاريخ" }] });
const NAMES = ["Alpha Cosm", "Beta Labs", "Gamma Care", "Delta Foods", "Omega Trade"];
/** Companies with distinct sites; `dupAt` (0-based) gets the site of the first one: its note appears with that row, as the file's check says. */
const companies = (n: number, dupAt: number | null = null) => NAMES.slice(0, n).map((name, i) => ({ id: `c${i + 1}`, name, website: i === dupAt ? "https://alpha-co.com" : `https://${name.split(" ")[0].toLowerCase()}-co.com`, city: "القاهرة" }));
const peopleOf = (ids: string[]) => ids.map((id, i) => ({ id: `p${i}`, parent_id: id, pname: `موظف ${i}`, title: `وظيفة ${i}` }));
const snapOf = (rows: Record<string, Array<Record<string, unknown>>>, n: Record<string, number>) => ({ acceptedRows: (k: string, limit?: number) => (rows[k] ?? []).slice(0, n[k] ?? 0).slice(0, limit), stage: () => ({}) as never, lastSeq: 1 }) as never;
const snapshot = (p: PricedPlan, rows: Record<string, Array<Record<string, unknown>>>, n: Record<string, number>, status: "running" | "done" = "running") => buildLiveSnapshot({ missionId: "m", plan: p, snap: snapOf(rows, n), status, nowMs: 0 });
const headersOfSheet = (p: PricedPlan, rows: Record<string, Array<Record<string, unknown>>>, n: Record<string, number>, status: "running" | "done", sheet = 0) => snapshot(p, rows, n, status).sheets[sheet].headers;
const fileHeaders = async (p: PricedPlan, rows: Record<string, Array<Record<string, unknown>>>, name: string) => { const wb = new ExcelJS.Workbook(); await wb.xlsx.load((await buildMissionFiles(p, rows)).xlsx as unknown as ArrayBuffer); return (wb.getWorksheet(name)!.getRow(1).values as unknown[]).slice(1).map(String); };
const drawnHeaders = (p: PricedPlan, rows: Record<string, Array<Record<string, unknown>>>, n: Record<string, number>, status: "running" | "done" = "running") => {
  const r = pollResponse(snapshot(p, rows, n, status), { cursor: null, sheet: null, offset: 0, limit: 50, tail: true });
  if (!r.changed) throw new Error("unchanged");
  return [...renderToStaticMarkup(createElement(LiveSheetGrid, { data: r })).matchAll(/data-testid="live-grid-header">([^<]*)</g)].map((m) => m[1]);
};
const SIZES = [1, 2, 3, 5];

describe("(1) the company check column does not appear, vanish or move while rows land", () => {
  it("MUST-PASS: a duplicate site on row 2 (the note appears with row 2): the headers drawn by the grid are the same with 1, 2, 3 and 5 rows, and there is no «ملاحظات التحقق» while running", () => {
    const rows = { companies: companies(5, 1) };
    const all = SIZES.map((n) => drawnHeaders(plan([COMPANY]), rows, { companies: n }));
    for (const h of all) expect(h).toEqual(["الاسم", "الموقع الإلكتروني", "المدينة", "المعرّف"]);
    expect(SIZES.map((n) => headersOfSheet(plan([COMPANY]), rows, { companies: n }, "running")).every((h) => !h.includes(NOTE))).toBe(true);
  });
  it("MUST-PASS (done == file): the finished sheet has the column and the file's own headers; the running sheet differs from it by that one column", async () => {
    const rows = { companies: companies(5, 1) };
    const done = headersOfSheet(plan([COMPANY]), rows, { companies: 5 }, "done");
    expect(done).toEqual(["الاسم", "الموقع الإلكتروني", "المدينة", NOTE, "المعرّف"]);
    expect(done).toEqual(await fileHeaders(plan([COMPANY]), rows, "شركات مستحضرات"));
    expect(headersOfSheet(plan([COMPANY]), rows, { companies: 5 }, "running")).toEqual(done.filter((h) => h !== NOTE));
  });
  it("MUST-PASS: the details step lags behind (a company with no row yet has the note «لا توجد لها بيانات»): the headers do not move, and when every company is served the done sheet has no such column, as the file", async () => {
    const all = { companies: companies(3), people: peopleOf(["c1", "c2", "c3"]) };
    const steps: Array<[number, number]> = [[2, 0], [2, 1], [3, 2], [3, 3]];
    const sets = steps.map(([c, p]) => JSON.stringify(headersOfSheet(plan([COMPANY, PEOPLE]), all, { companies: c, people: p }, "running")));
    expect(new Set(sets).size).toBe(1);
    const done = headersOfSheet(plan([COMPANY, PEOPLE]), all, { companies: 3, people: 3 }, "done");
    expect(done).not.toContain(NOTE);
    expect(done).toEqual(await fileHeaders(plan([COMPANY, PEOPLE]), all, "شركات مستحضرات"));
  });
  it("COUNTER (a grid that never gets the column): clean companies, no note: the running headers equal the done headers and the file's at every size", async () => {
    const rows = { companies: companies(5) };
    for (const n of SIZES) expect(headersOfSheet(plan([COMPANY]), rows, { companies: n }, "running")).toEqual(headersOfSheet(plan([COMPANY]), rows, { companies: n }, "done"));
    expect(await fileHeaders(plan([COMPANY]), rows, "شركات مستحضرات")).not.toContain(NOTE);
  });
  it("COUNTER: only the column is held back: every other cell of the running sheet is the done sheet's cell (a blank unusable address stays blank, the rows are all there)", () => {
    const rows = { companies: companies(5, 1).map((r, i) => (i === 2 ? { ...r, city: "Giza Giza" } : r)) };
    const run = snapshot(plan([COMPANY]), rows, { companies: 5 }, "running").sheets[0];
    const done = snapshot(plan([COMPANY]), rows, { companies: 5 }, "done").sheets[0];
    const at = done.headers.indexOf(NOTE);
    expect(at).toBeGreaterThan(-1);
    expect(run.rows.map((r) => r.cells)).toEqual(done.rows.map((r) => r.cells.filter((_, k) => k !== at)));
    expect(run.rows).toHaveLength(5);
  });
});

describe("(1b) the date-precision column does not appear with the first approximate row", () => {
  const posts = [1, 2, 3].map((i) => ({ id: `p${i}`, text: `منشور ${i}`, date: `2026-01-0${i}`, ...(i === 2 ? { _approx_dates: ["date"] } : {}) }));
  it("MUST-PASS: the headers are the same with 1, 2 and 3 rows while running; the finished sheet has «دقة التاريخ» and the file's headers", async () => {
    const sets = [1, 2, 3].map((n) => JSON.stringify(headersOfSheet(plan([POSTS]), { posts }, { posts: n }, "running")));
    expect(new Set(sets).size).toBe(1);
    expect(JSON.parse(sets[0])).not.toContain(PRECISION);
    const done = headersOfSheet(plan([POSTS]), { posts }, { posts: 3 }, "done");
    expect(done).toContain(PRECISION);
    expect(done).toEqual(await fileHeaders(plan([POSTS]), { posts }, "منشورات"));
  });
  it("COUNTER: no approximate date: running = done = file, at every size", async () => {
    const exact = posts.map(({ _approx_dates, ...r }) => r);
    for (const n of [1, 2, 3]) expect(headersOfSheet(plan([POSTS]), { posts: exact }, { posts: n }, "running")).toEqual(headersOfSheet(plan([POSTS]), { posts: exact }, { posts: n }, "done"));
    expect(await fileHeaders(plan([POSTS]), { posts: exact }, "منشورات")).not.toContain(PRECISION);
  });
});

describe("(2) the screen's row cache: a row received under old headers is never drawn under new ones", () => {
  type Row = { id: string; parentId: string | null; cells: Array<{ k: string; v: string }> };
  /** What the hook does with one answer, in its order: headers first, then the window. */
  const absorb = (state: { cache: Map<string, Map<number, Row>>; laidOutAs: Map<string, string> }, r: ReturnType<typeof pollResponse>) => {
    if (!r.changed) throw new Error("unchanged");
    const emptied = dropStaleLayouts(state.cache, state.laidOutAs, r.sheets);
    let m = state.cache.get(r.window.stageKey);
    if (!m) { m = new Map(); state.cache.set(r.window.stageKey, m); }
    takeInWindow(m, r.window.offset, r.window.rows as Row[]);
    return emptied;
  };
  const poll = (p: PricedPlan, rows: Record<string, Array<Record<string, unknown>>>, n: number, status: "running" | "done") => pollResponse(snapshot(p, rows, { companies: n }, status), { cursor: null, sheet: null, offset: 0, limit: 50, tail: true });
  it("MUST-PASS (snapshot level): 60 companies with a duplicate on row 2; the screen followed the newest 50 rows while running and holds rows 0..54; the done answer adds the check column: every cached row then fits the new headers", () => {
    const big = plan([stage({ ...COMPANY, expected_rows: 100, planned_rows: 100 })]);
    big.price.deliveredRows = 100;
    const many = Array.from({ length: 60 }, (_, i) => ({ id: `c${i}`, name: `Name${i} Unique${i}`, website: i === 1 ? "https://site0-unique0.com" : `https://site${i}-unique${i}.com`, city: "القاهرة" }));
    const state = { cache: new Map<string, Map<number, Row>>(), laidOutAs: new Map<string, string>() };
    absorb(state, poll(big, { companies: many }, 30, "running"));
    absorb(state, poll(big, { companies: many }, 55, "running"));
    const before = [...state.cache.get("companies")!.values()];
    expect(before.length).toBeGreaterThan(50);
    const done = poll(big, { companies: many }, 60, "done");
    if (!done.changed) throw new Error("unchanged");
    expect(done.sheets[0].headers).toContain(NOTE);
    const emptied = absorb(state, done);
    expect(emptied).toEqual(["companies"]);
    const held = [...state.cache.get("companies")!.values()];
    expect(held.length).toBe(50);
    for (const row of held) expect(row.cells.length).toBe(done.sheets[0].headers.length - 1);
  });
  it("MUST-PASS: the rule itself: a layout change of the SAME width (a column swapped) also empties the sheet's rows; another sheet's rows stay", () => {
    const row = (id: string): Row => ({ id, parentId: null, cells: [{ k: "text", v: id }] });
    const caches = new Map([["a", new Map([[0, row("x")], [1, row("y")]])], ["b", new Map([[0, row("z")]])]]);
    const laid = new Map<string, string>();
    expect(dropStaleLayouts(caches, laid, [{ stageKey: "a", headers: ["الاسم", "المعرّف"] }, { stageKey: "b", headers: ["النص", "المعرّف"] }])).toEqual([]);
    expect(dropStaleLayouts(caches, laid, [{ stageKey: "a", headers: ["الاسم", "المعرّف"] }, { stageKey: "b", headers: ["النص", "المعرّف"] }])).toEqual([]);
    expect(dropStaleLayouts(caches, laid, [{ stageKey: "a", headers: ["المدينة", "المعرّف"] }, { stageKey: "b", headers: ["النص", "المعرّف"] }])).toEqual(["a"]);
    expect(caches.get("a")!.size).toBe(0);
    expect(caches.get("b")!.size).toBe(1);
    expect(laid.get("a")).toBe(layoutKeyOf(["المدينة", "المعرّف"]));
    // the new layout is remembered: rows received under it are kept by the next answer with the same headers
    caches.get("a")!.set(0, row("x"));
    expect(dropStaleLayouts(caches, laid, [{ stageKey: "a", headers: ["المدينة", "المعرّف"] }])).toEqual([]);
    expect(caches.get("a")!.size).toBe(1);
  });
  it("COUNTER (same headers: the cache is kept; a sheet with no rows is not reported): the older rows stay when the layout does not change", () => {
    const row = (id: string): Row => ({ id, parentId: null, cells: [] });
    const caches = new Map([["a", new Map([[0, row("x")]])], ["b", new Map<number, Row>()]]);
    const laid = new Map([["a", layoutKeyOf(["h", "المعرّف"])], ["b", layoutKeyOf(["g", "المعرّف"])]]);
    expect(dropStaleLayouts(caches, laid, [{ stageKey: "a", headers: ["h", "المعرّف"] }, { stageKey: "b", headers: ["g2", "المعرّف"] }])).toEqual([]);
    expect(caches.get("a")!.size).toBe(1);
  });
  it("COUNTER (the old rule is kept): a row at a known index with another id empties the sheet's rows; the same ids are overwritten in place", () => {
    const row = (id: string, v = id): Row => ({ id, parentId: null, cells: [{ k: "text", v }] });
    const m = new Map<number, Row>([[3, row("a")], [4, row("b")], [9, row("z")]]);
    takeInWindow(m, 3, [row("a", "new"), row("b", "new")]);
    expect([...m.keys()].sort((x, y) => x - y)).toEqual([3, 4, 9]);
    expect(m.get(3)!.cells[0].v).toBe("new");
    takeInWindow(m, 3, [row("q"), row("b")]);
    expect([...m.keys()].sort((x, y) => x - y)).toEqual([3, 4]);
  });
  it("the hook uses both rules, in this order, and asks its window again after a layout change (source guard: there is no DOM harness in the repo)", () => {
    const src = readFileSync("src/hooks/useLiveRows.ts", "utf8");
    expect(src).toMatch(/import \{ dropStaleLayouts, takeInWindow \} from "@\/lib\/agentMission\/stage2\/liveRowCache";/);
    const drop = src.indexOf("dropStaleLayouts(cache.current, laidOutAs.current, data.sheets)");
    const take = src.indexOf("takeInWindow(m, data.window.offset");
    expect(drop).toBeGreaterThan(-1);
    expect(take).toBeGreaterThan(drop);
    expect(src).toMatch(/for \(const k of emptied\) kindsLocked\.current\.delete\(k\);/);
    expect(src).toMatch(/if \(emptied\.length > 0\) lastAsk\.current = null;/);
  });
});

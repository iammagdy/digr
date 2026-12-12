import { describe, expect, it, vi } from "vitest";

// a tiny hook runner: the real useLiveRows runs against persistent slots; effects (the 420 ms reveal timer) are not run: `animate:false` shows every row at once
const state = vi.hoisted(() => ({ slots: [] as any[], idx: 0 }));
vi.mock("react", async (orig) => {
  const actual: any = await orig();
  const slot = <T,>(init: () => T): T => { const i = state.idx++; if (!(i in state.slots)) state.slots[i] = init(); return state.slots[i]; };
  const same = (a: any[] | undefined, b: any[] | undefined) => !!a && !!b && a.length === b.length && a.every((x, i) => Object.is(x, b[i]));
  return {
    ...actual,
    useRef: (v: any) => slot(() => ({ current: v })),
    useState: (v: any) => { const s = slot(() => ({ v: typeof v === "function" ? v() : v })); return [s.v, (n: any) => { s.v = typeof n === "function" ? n(s.v) : n; }]; },
    useReducer: (r: any, v: any) => { const s = slot(() => ({ v })); return [s.v, (a?: any) => { s.v = r(s.v, a); }]; },
    useMemo: (fn: any, deps: any[]) => { const s = slot(() => ({ deps: undefined as any, val: undefined as any })); if (!same(s.deps, deps)) { s.val = fn(); s.deps = deps; } return s.val; },
    useCallback: (fn: any, deps: any[]) => { const s = slot(() => ({ deps: undefined as any, val: undefined as any })); if (!same(s.deps, deps)) { s.val = fn; s.deps = deps; } return s.val; },
    useEffect: () => { state.idx += 0; },
  };
});

import { buildLiveSnapshot } from "../agent/src/stage2/liveSnapshot";
import { pollResponse } from "../src/lib/agentMission/stage2/liveSheet";
import { useLiveRows } from "../src/hooks/useLiveRows";
import type { PricedPlan } from "../src/lib/agentMission/plan";

const stage = (over: Record<string, unknown>) => ({ endpoint_id: "e", expected_rows: 100, planned_rows: 100, parent_key: null, deliver: true, sample_rows: [], measured_by: [], measured_from_calls: [], measured_cost_per_row_usd: 0.0001, ...over });
const plan = (stages: unknown[]): PricedPlan => ({ summary_ar: "ستحصل على شركات. وتفاصيل أخرى.", stages: stages as never, price: { totalCostUsd: 0, deliveredRows: 5, costPerFinalRowUsd: 0.0001, unitPricePoints: 1, minChargePoints: 0, reservePoints: 5, maxChargePoints: 5 } as never }) as PricedPlan;
const COMPANY = stage({ key: "companies", title_ar: "شركات مستحضرات", columns: [{ key: "name", title_ar: "الاسم" }, { key: "website", title_ar: "الموقع الإلكتروني" }, { key: "city", title_ar: "المدينة" }] });
const rowsOf = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `c${i + 1}`, name: `Company ${i + 1}`, website: i === 1 ? "https://company-1-co.com" : `https://company-${i + 1}-co.com`, city: "القاهرة" }));
const ALL = rowsOf(60);
const snap = (n: number, status: "running" | "done") => buildLiveSnapshot({ missionId: "m", plan: plan([COMPANY]), snap: { acceptedRows: (k: string, limit?: number) => (k === "companies" ? ALL.slice(0, n).slice(0, limit) : []), stage: () => ({}) as never, lastSeq: n } as never, status, nowMs: 0 });
const render = (data: any, calls: any[]) => { state.idx = 0; return useLiveRows(data, (w) => calls.push(w), { animate: false }); };
const ask = (n: number, status: "running" | "done", w: { offset: number; limit: number; tail: boolean }) => { const r = pollResponse(snap(n, status), { cursor: null, sheet: null, ...w } as never); if (!r.changed) throw new Error("unchanged"); return r as any; };
// every cached row must have exactly headers.length - 1 cells (the id sits at index cells.length): the layout it was received under
const misaligned = (h: ReturnType<typeof render>, total: number) => { const bad: number[] = []; let cached = 0; for (let i = 0; i < total; i++) { const r = h.rowAt(i); if (!r) continue; cached++; if (r.cells.length !== (h.active!.headers.length - 1)) bad.push(i); } return { bad, cached }; };

describe("useLiveRows (real hook, hook runner) — header change", () => {
  it("A: following (tail windows 30, 55, then done 60 with a duplicate-site note column): no cached row under the new headers; the id of every cached row is the one drawn", () => {
    state.slots = []; const calls: any[] = [];
    let h = render(ask(30, "running", { offset: 0, limit: 50, tail: true }), calls);
    h = render(ask(55, "running", { offset: 0, limit: 50, tail: true }), calls);
    expect(h.active!.headers).not.toContain("ملاحظات التحقق");
    const before = misaligned(h, 55); expect(before.bad).toEqual([]);
    h = render(ask(60, "done", { offset: 0, limit: 50, tail: true }), calls);
    expect(h.active!.headers).toContain("ملاحظات التحقق");
    const after = misaligned(h, 60);
    console.log("A cached after done:", after.cached, "bad:", after.bad.length, "headers:", h.active!.headers.length);
    expect(after.bad).toEqual([]);
    expect(after.cached).toBeLessThanOrEqual(50);
  });
  it("B: the screen at the top (window 0..59 asked while not following), done adds the column: rows 0..59 are the done window's", () => {
    state.slots = []; const calls: any[] = [];
    let h = render(ask(58, "running", { offset: 0, limit: 60, tail: false }), calls);
    h = render(ask(60, "done", { offset: 0, limit: 60, tail: false }), calls);
    const after = misaligned(h, 60); console.log("B cached", after.cached, "bad", after.bad.length);
    expect(after.bad).toEqual([]); expect(after.cached).toBe(60);
  });
  it("C: no header change (clean companies, no duplicate): rows are kept across answers (nothing dropped)", () => {
    state.slots = []; const calls: any[] = [];
    const clean = (n: number, status: "running" | "done") => pollResponse(buildLiveSnapshot({ missionId: "m", plan: plan([COMPANY]), snap: { acceptedRows: (k: string, limit?: number) => (k === "companies" ? rowsOf(60).map((r, i) => ({ ...r, website: `https://u${i}-co.com` })).slice(0, n).slice(0, limit) : []), stage: () => ({}) as never, lastSeq: n } as never, status, nowMs: 0 }), { cursor: null, sheet: null, offset: 0, limit: 50, tail: true } as never) as any;
    let h = render(clean(30, "running"), calls); h = render(clean(55, "running"), calls); const c1 = misaligned(h, 55).cached;
    h = render(clean(60, "done"), calls); const c2 = misaligned(h, 60).cached;
    console.log("C cached before/after", c1, c2);
    expect(c1).toBe(55); expect(c2).toBe(60);
  });
  it("D: the id rule still clears (a different id at a known index)", () => {
    state.slots = []; const calls: any[] = [];
    let h = render(ask(30, "running", { offset: 0, limit: 50, tail: true }), calls);
    const d = ask(30, "running", { offset: 0, limit: 50, tail: true }); d.window.rows = d.window.rows.map((r: any, i: number) => (i === 0 ? { ...r, id: "other" } : r));
    h = render(d, calls);
    expect(misaligned(h, 30).cached).toBe(30); // cleared then re-filled with this window only
    expect(h.rowAt(0)!.id).toBe("other");
  });
  it("E: the hook itself never asks a window (no refetch loop from the layout rule)", () => {
    state.slots = []; const calls: any[] = [];
    let h = render(ask(30, "running", { offset: 0, limit: 50, tail: true }), calls); h = render(ask(55, "running", { offset: 0, limit: 50, tail: true }), calls); h = render(ask(60, "done", { offset: 0, limit: 50, tail: true }), calls);
    expect(calls).toEqual([]);
  });
  it("F: a layout change lets the SAME window be asked again; with no change the same window is not asked twice (no refetch loop)", () => {
    state.slots = []; const calls: any[] = [];
    let h = render(ask(55, "running", { offset: 0, limit: 50, tail: true }), calls);
    h.follow(); h.follow(); expect(calls.length).toBe(1);
    h = render(ask(56, "running", { offset: 0, limit: 50, tail: true }), calls); // same headers
    h.follow(); expect(calls.length).toBe(1);
    h = render(ask(60, "done", { offset: 0, limit: 50, tail: true }), calls); // headers change (note column)
    h.follow(); expect(calls.length).toBe(2);
    h.follow(); expect(calls.length).toBe(2);
  });
  it("G: a same-width layout change (two columns swapped) recomputes the column kinds: equal to a fresh hook's", () => {
    const base = ask(20, "running", { offset: 0, limit: 50, tail: true });
    const swap = JSON.parse(JSON.stringify(base)); const s0 = swap.sheets[0]; [s0.headers[0], s0.headers[1]] = [s0.headers[1], s0.headers[0]];
    swap.window.rows = swap.window.rows.map((r: any) => { const c = [...r.cells]; [c[0], c[1]] = [c[1], c[0]]; return { ...r, cells: c }; });
    state.slots = []; const calls: any[] = [];
    let h = render(base, calls); const k1 = JSON.stringify(h.kinds);
    h = render(swap, calls); const k2 = JSON.stringify(h.kinds);
    state.slots = []; const fresh = render(swap, []); const k3 = JSON.stringify(fresh.kinds);
    console.log("G kinds", k1, k2, k3);
    expect(k2).toBe(k3);
  });
});

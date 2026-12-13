import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const hookState = vi.hoisted(() => ({ active: false, slots: [] as any[], idx: 0 }));
vi.mock("react", async (orig) => {
  const actual: any = await orig();
  const slot = <T,>(init: () => T): T => { const i = hookState.idx++; if (!(i in hookState.slots)) hookState.slots[i] = init(); return hookState.slots[i]; };
  const same = (a: any[] | undefined, b: any[] | undefined) => !!a && !!b && a.length === b.length && a.every((x, i) => Object.is(x, b[i]));
  return {
    ...actual,
    useRef: (v: any) => (hookState.active ? slot(() => ({ current: v })) : actual.useRef(v)),
    useState: (v: any) => {
      if (!hookState.active) return actual.useState(v);
      const s = slot(() => ({ v: typeof v === "function" ? v() : v }));
      return [s.v, (n: any) => { s.v = typeof n === "function" ? n(s.v) : n; }];
    },
    useReducer: (r: any, v: any) => {
      if (!hookState.active) return actual.useReducer(r, v);
      const s = slot(() => ({ v }));
      return [s.v, (a?: any) => { s.v = r(s.v, a); }];
    },
    useMemo: (fn: any, deps: any[]) => {
      if (!hookState.active) return actual.useMemo(fn, deps);
      const s = slot(() => ({ deps: undefined as any, val: undefined as any }));
      if (!same(s.deps, deps)) { s.val = fn(); s.deps = deps; }
      return s.val;
    },
    useCallback: (fn: any, deps: any[]) => {
      if (!hookState.active) return actual.useCallback(fn, deps);
      const s = slot(() => ({ deps: undefined as any, val: undefined as any }));
      if (!same(s.deps, deps)) { s.val = fn; s.deps = deps; }
      return s.val;
    },
    useEffect: (fn: any, deps?: any[]) => { if (!hookState.active) return actual.useEffect(fn, deps); },
  };
});

import { LiveSheetCards } from "../src/components/mission/LiveSheetCards";
import { useLiveRows } from "../src/hooks/useLiveRows";
import { cardLinesOf, type ColKind } from "../src/lib/agentMission/stage2/liveSheetView";
import type { LiveCell } from "../src/lib/agentMission/stage2/liveSheet";
import { liveAnswer } from "./helpers/stage2Live";

const HEADERS = ["الاسم", "المدينة", "الموقع الإلكتروني", "العنوان", "رقم التليفون", "التقييم", "المعرّف"];
const CELLS: LiveCell[] = [
  { k: "text", v: "مطعم الشرق الأوسط" },
  { k: "text", v: "الرياض" },
  { k: "link", v: "https://example.com" },
  { k: "text", v: "الفرع الرئيسي - حي العليا" },
  { k: "text", v: "+966501234567" },
  { k: "number", v: "4.5" },
  { k: "text", v: "r1" },
];

describe("DT-20261213-sheet-next PR-5: CR G2 P2 pins (tests only)", () => {
  it("1. P-LEAD-HOOK: useLiveRows preserves leadCol on active and sheets[0]; COUNTER: omitted when absent", async () => {
    const base = await liveAnswer({ sheet: "comments", offset: 0, limit: 2 });
    const withLead = {
      ...base,
      sheets: [{ stageKey: "places", nameAr: "الأماكن", headers: HEADERS, total: 1, shown: 1, leadCol: 3 }],
      window: { stageKey: "places", offset: 0, rows: [{ id: "r1", parentId: null, cells: CELLS }] },
    };
    const withoutLead = {
      ...base,
      sheets: [{ stageKey: "places", nameAr: "الأماكن", headers: HEADERS, total: 1, shown: 1 }],
      window: { stageKey: "places", offset: 0, rows: [{ id: "r1", parentId: null, cells: CELLS }] },
    };

    hookState.active = true;
    hookState.slots = [];
    try {
      const renderHook = (d: any) => {
        hookState.idx = 0;
        return useLiveRows(d, () => undefined, { animate: false });
      };
      const hWith = renderHook(withLead);
      expect(hWith.active?.leadCol).toBe(3);
      expect(hWith.sheets[0]?.leadCol).toBe(3);

      hookState.slots = [];
      const hWithout = renderHook(withoutLead);
      expect("leadCol" in hWithout.sheets[0]).toBe(false);
    } finally {
      hookState.active = false;
    }
  });

  it("2. P-LEAD-CARD: LiveSheetCards uses leadCol for live-card-title; COUNTER: without leadCol uses first short cell", async () => {
    const base = await liveAnswer({ sheet: "comments", offset: 0, limit: 2 });
    const mkData = (leadCol?: number) => ({
      ...base,
      sheets: [{ stageKey: "places", nameAr: "الأماكن", headers: HEADERS, total: 1, shown: 1, ...(leadCol !== undefined ? { leadCol } : {}) }],
      window: { stageKey: "places", offset: 0, rows: [{ id: "r1", parentId: null, cells: CELLS }] },
    });

    const htmlWith = renderToStaticMarkup(createElement(LiveSheetCards, { data: mkData(3), reach: "ok", onWindow: () => undefined }));
    const titleWith = /data-testid="live-card-title"[^>]*>([^<]+)</.exec(htmlWith)?.[1];
    expect(titleWith).toBe("الفرع الرئيسي - حي العليا");

    const htmlWithout = renderToStaticMarkup(createElement(LiveSheetCards, { data: mkData(), reach: "ok", onWindow: () => undefined }));
    const titleWithout = /data-testid="live-card-title"[^>]*>([^<]+)</.exec(htmlWithout)?.[1];
    expect(titleWithout).toBe("مطعم الشرق الأوسط");
  });

  it("3. P-CITY-SHORT: cardLinesOf picks short city over earlier latin cell; COUNTER: latin-only gives null", () => {
    const kinds: ColKind[] = ["short", "latin", "short"];
    const cells: LiveCell[] = [
      { k: "text", v: "مطعم" },
      { k: "text", v: "Riyadh" },
      { k: "text", v: "الرياض" },
    ];
    expect(cardLinesOf(cells, ["الاسم", "City", "المدينة"], kinds).city).toBe("الرياض");

    const latinOnly = cardLinesOf(
      [{ k: "text", v: "مطعم" }, { k: "text", v: "Riyadh" }],
      ["الاسم", "City"],
      ["short", "latin"],
    );
    expect(latinOnly.city).toBeNull();
  });

  it("4. P-CATCHUP-WIRING: useLiveSheet refresh cancels prior burst and passes refresh/delivered/live/resetDelay", () => {
    const src = readFileSync("src/hooks/useLiveSheet.ts", "utf8");
    const start = src.indexOf("const refresh = useCallback(");
    const end = src.indexOf("[missionId]);", start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const block = src.slice(start, end);

    const cancelIdx = block.indexOf("catchUp.current?.();");
    const startIdx = block.indexOf("catchUp.current = startCatchUp(");
    expect(cancelIdx).toBeGreaterThan(-1);
    expect(startIdx).toBeGreaterThan(cancelIdx);
    expect(block).toContain("refresh: () => poller.current?.refresh(),");
    expect(block).toContain("delivered: () => lastLiveData.get(missionId)?.delivered ?? 0,");
    expect(block).toContain("live: () => missionLiveRef.current !== false,");
    expect(block).toContain("resetDelay: () => poller.current?.setWindow({}),");
  });
});

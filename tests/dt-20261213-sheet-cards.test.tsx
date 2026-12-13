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
import {
  cardLinesOf,
  colKindOf,
  linkHostOf,
  shownAfterPoll,
  type ColKind,
} from "../src/lib/agentMission/stage2/liveSheetView";
import type { LiveCell } from "../src/lib/agentMission/stage2/liveSheet";
import { liveAnswer } from "./helpers/stage2Live";

const HEADERS_04F = ["الاسم", "المدينة", "الموقع الإلكتروني", "العنوان", "رقم التليفون", "التقييم", "المعرّف"];
const KINDS_04F: ColKind[] = ["short", "short", "link", "long", "latin", "number", "id"];
const CELLS_04F: LiveCell[] = [
  { k: "text", v: "مطعم الشرق الأوسط" },
  { k: "text", v: "الرياض" },
  { k: "link", v: "https://example.com" },
  { k: "text", v: "طريق الملك فهد، حي العليا، الرياض ١٢٣٤٣ المملكة العربية السعودية" },
  { k: "text", v: "+966501234567" },
  { k: "number", v: "4.5" },
  { k: "text", v: "r1" },
];

describe("DT-20261213-sheet-polish PR-2: phone cards name-first + first batch at once", () => {
  it("1. A4 name first (04f sheet) + COUNTER-1 (leadCol wins) + COUNTER-2 (no short/latin) + COUNTER-3 (linkHostOf)", () => {
    expect(cardLinesOf(CELLS_04F, HEADERS_04F, KINDS_04F)).toEqual({
      title: "مطعم الشرق الأوسط",
      address: "طريق الملك فهد، حي العليا، الرياض ١٢٣٤٣ المملكة العربية السعودية",
      city: "الرياض",
      linkHost: "example.com",
    });

    // COUNTER-1: leadCol metadata wins over first short cell
    expect(cardLinesOf(CELLS_04F, HEADERS_04F, KINDS_04F, 3).title).toBe(
      "طريق الملك فهد، حي العليا، الرياض ١٢٣٤٣ المملكة العربية السعودية",
    );

    // COUNTER-2: sheet with no short/latin cell keeps longest text as title and address: null
    expect(cardLinesOf([{ k: "text", v: "نص طويل جدًا للمنشور" }, { k: "number", v: "12" }], ["النص", "الإعجابات"], ["long", "number"])).toEqual({
      title: "نص طويل جدًا للمنشور",
      address: null,
      city: null,
      linkHost: null,
    });

    // COUNTER-3: linkHostOf strips www. and rejects non-http(s)
    expect(linkHostOf("https://www.example.com/a?b=1")).toBe("example.com");
    expect(linkHostOf("javascript:alert(1)")).toBeNull();
    expect(linkHostOf("mailto:a@b.c")).toBeNull();
    expect(linkHostOf("")).toBeNull();
  });

  it("1b (P1-1): all-English-name column (latin) becomes title; city stays short-only", () => {
    const headers = ["الاسم", "المدينة", "الموقع الإلكتروني", "العنوان", "رقم التليفون", "التقييم", "المعرّف"];
    const cells: LiveCell[] = [
      { k: "text", v: "Al Baik" },
      { k: "text", v: "الرياض" },
      { k: "link", v: "https://albaik.com" },
      { k: "text", v: "طريق الملك فهد، حي العليا، الرياض ١٢٣٤٣ المملكة العربية السعودية" },
      { k: "text", v: "+966501234567" },
      { k: "number", v: "4.7" },
      { k: "text", v: "r1" },
    ];
    const kinds = headers.map((h, i) => colKindOf(h, [cells[i]]));
    expect(kinds[0]).toBe("latin");
    expect(kinds[1]).toBe("short");
    expect(cardLinesOf(cells, headers, kinds)).toEqual({
      title: "Al Baik",
      address: "طريق الملك فهد، حي العليا، الرياض ١٢٣٤٣ المملكة العربية السعودية",
      city: "الرياض",
      linkHost: "albaik.com",
    });
  });

  it("1c (P1-2): posts and comments sheets (no leadCol, long-first) keep post/comment text as title, not pushed below user name", () => {
    const postsHeaders = ["النص", "الحساب", "المعرّف"];
    const postsCells: LiveCell[] = [
      { k: "text", v: "إعلان رسمي عن فتح باب التقديم للمنحة الدراسية في الرياض هذا الأسبوع لجميع الطلاب." },
      { k: "text", v: "saudimoh" },
      { k: "text", v: "p1" },
    ];
    const postsKinds = postsHeaders.map((h, i) => colKindOf(h, [postsCells[i]]));
    expect(cardLinesOf(postsCells, postsHeaders, postsKinds)).toEqual({
      title: "إعلان رسمي عن فتح باب التقديم للمنحة الدراسية في الرياض هذا الأسبوع لجميع الطلاب.",
      address: null,
      city: null,
      linkHost: null,
    });

    const commentsHeaders = ["النص", "نص التعليق", "المستخدم", "الإعجابات", "المعرّف"];
    const commentsCells: LiveCell[] = [
      { k: "text", v: "منشور أصلي طويل جدًا يتحدث عن افتتاح الفرع الجديد في جدة خلال الشهر القادم." },
      { k: "text", v: "ممتاز جدًا بالتوفيق للجميع في هذا المشروع الرائع" },
      { k: "text", v: "أحمد" },
      { k: "number", v: "12" },
      { k: "text", v: "c1" },
    ];
    const commentsKinds = commentsHeaders.map((h, i) => colKindOf(h, [commentsCells[i]]));
    expect(cardLinesOf(commentsCells, commentsHeaders, commentsKinds)).toEqual({
      title: "ممتاز جدًا بالتوفيق للجميع في هذا المشروع الرائع",
      address: null,
      city: null,
      linkHost: null,
    });
  });

  it("2. A4 reads no header text: replacing headers with x1..x7 gives the same CardLines", () => {
    expect(cardLinesOf(CELLS_04F, ["x1", "x2", "x3", "x4", "x5", "x6", "x7"], KINDS_04F)).toEqual(
      cardLinesOf(CELLS_04F, HEADERS_04F, KINDS_04F),
    );
  });

  it("3. Item 1-b shownAfterPoll: first batch lands at once, filling sheet stays staggered", () => {
    expect(shownAfterPoll(undefined, 10, true, true)).toBe(10);
    expect(shownAfterPoll(0, 10, true, true)).toBe(10);
    expect(shownAfterPoll(3, 10, true, true)).toBe(3);
    expect(shownAfterPoll(3, 10, true, false)).toBe(10);
    expect(shownAfterPoll(3, 10, false, true)).toBe(10);
    expect(shownAfterPoll(8, 5, true, true)).toBe(5);
  });

  it("3b (P2 hook runner): useLiveRows first render 0 rows -> second render 10 rows shows 10 at once; third render 15 stays 10", async () => {
    const base = await liveAnswer({ sheet: "comments", offset: 0, limit: 10 });
    const makePoll = (n: number) => ({
      ...base,
      sheets: [{ stageKey: "places", nameAr: "الأماكن", headers: HEADERS_04F, total: n, shown: n }],
      window: {
        stageKey: "places",
        offset: 0,
        rows: Array.from({ length: n }, (_, i) => ({ id: `r${i + 1}`, parentId: null, cells: CELLS_04F.slice(0, -1) })),
      },
    });
    hookState.active = true;
    hookState.slots = [];
    try {
      const renderHook = (d: any) => {
        hookState.idx = 0;
        return useLiveRows(d, () => undefined, { animate: true });
      };
      const h0 = renderHook(makePoll(0));
      expect(h0.active!.shown).toBe(0);
      const h1 = renderHook(makePoll(10));
      expect(h1.active!.shown).toBe(10);
      const h2 = renderHook(makePoll(15));
      expect(h2.active!.shown).toBe(10);
    } finally {
      hookState.active = false;
    }
  });

  it("4. SSR wiring: LiveSheetCards renders name before address, city, and host without nested <a>", async () => {
    const base = await liveAnswer({ sheet: "comments", offset: 0, limit: 2 });
    const data = {
      ...base,
      sheets: [{ stageKey: "places", nameAr: "الأماكن", headers: HEADERS_04F, total: 1, shown: 1 }],
      window: {
        stageKey: "places",
        offset: 0,
        rows: [{ id: "r1", parentId: null, cells: CELLS_04F.slice(0, -1) }],
      },
    };
    const html = renderToStaticMarkup(createElement(LiveSheetCards, { data, panelMode: true, fullHeight: true, maxCards: 50 }));
    expect(html).toContain('data-testid="live-card-title">مطعم الشرق الأوسط<');
    expect(html).toContain('data-testid="live-card-city">الرياض<');
    expect(html).toContain('data-testid="live-card-link"');
    expect(html).toContain("example.com");
    // the card's link stays TEXT: no anchor inside a button (the phone dial link, when a card has one, is a SIBLING of the card button, never nested)
    for (const block of html.match(/<button[\s\S]*?<\/button>/g) ?? []) expect(block).not.toContain("<a ");
    const titleIdx = html.indexOf('data-testid="live-card-title"');
    const addrIdx = html.indexOf('data-testid="live-card-address"');
    expect(titleIdx).toBeGreaterThan(-1);
    expect(addrIdx).toBeGreaterThan(titleIdx);
  });
});

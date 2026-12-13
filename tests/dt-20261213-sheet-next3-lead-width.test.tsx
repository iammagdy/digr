import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { LiveCell } from "../src/lib/agentMission/stage2/liveSheet";
import { colFloorWidth } from "../src/lib/agentMission/stage2/liveSheetFit";
import { LiveSheetGrid } from "../src/components/mission/LiveSheetGrid";
import { liveAnswer } from "./helpers/stage2Live";

const mk = async (headers: string[], rows: LiveCell[][]) => {
  const base = await liveAnswer({ sheet: "comments", offset: 0, limit: 2 });
  return {
    ...base,
    sheets: [{ stageKey: "leads", nameAr: "النتائج", total: rows.length, shown: rows.length, headers }],
    window: { stageKey: "leads", offset: 0, rows: rows.map((cells, i) => ({ id: `r${i + 1}`, parentId: null, cells })) },
  };
};
const render = async (headers: string[], rows: LiveCell[][]) =>
  renderToStaticMarkup(createElement(LiveSheetGrid, { data: await mk(headers, rows), panelMode: true, fullHeight: true }));

/** The browser's flex algorithm (CSS Flexbox 9.7, shrink and grow with min-width clamps) over the first data row's cells: widths in px at a grid of `panelPx` (the 44px row-number column is taken off). */
interface Item { basis: number; grow: number; shrink: number; min: number }
const itemOf = (style: string): Item => {
  const min = Number(/min-width:(\d+)px/.exec(style)?.[1] ?? 0);
  const f = /flex:(\d+) (\d+) (\d+)px/.exec(style);
  if (f) return { grow: Number(f[1]), shrink: Number(f[2]), basis: Number(f[3]), min };
  return { grow: 0, shrink: 0, basis: Number(/width:(\d+)px/.exec(style)![1]), min };
};
const resolveFlex = (items: Item[], space: number): number[] => {
  const free0 = space - items.reduce((a, i) => a + i.basis, 0);
  if (free0 >= 0) {
    const g = items.reduce((a, i) => a + i.grow, 0);
    return items.map((i) => i.basis + (g > 0 ? (free0 * i.grow) / g : 0));
  }
  const out = items.map((i) => i.basis);
  const frozen = items.map((i) => i.shrink === 0);
  for (let pass = 0; pass < items.length + 1; pass++) {
    const fixed = items.reduce((a, _i, k) => a + (frozen[k] ? out[k] : 0), 0);
    const flexBasis = items.reduce((a, i, k) => a + (frozen[k] ? 0 : i.basis), 0);
    const scaled = items.reduce((a, i, k) => a + (frozen[k] ? 0 : i.basis * i.shrink), 0);
    const over = flexBasis - (space - fixed);
    let hit = false;
    items.forEach((i, k) => {
      if (frozen[k]) return;
      const t = i.basis - (over * i.basis * i.shrink) / scaled;
      if (t < i.min) { out[k] = i.min; frozen[k] = true; hit = true; } else out[k] = t;
    });
    if (!hit) break;
  }
  return out;
};
const widthsAt = (html: string, panelPx: number) => {
  const row = html.split('data-testid="live-grid-row"')[1];
  const items = [...row.matchAll(/role="gridcell"[^>]*style="([^"]*)"/g)].map((m) => itemOf(m[1]));
  const inner = Number(html.match(/min-width:(\d+)px;width:100%/)![1]);
  const space = Math.max(panelPx, inner) - 44;
  return { w: resolveFlex(items, space), inner, scrolls: inner > panelPx };
};

const headers = ["الاسم", "رقم التليفون", "التقييم", "عدد التقييمات", "العنوان", "الفئة", "الموقع الإلكتروني", "الرابط"];
const placeRow = (n: number, name: string): LiveCell[] => [
  { k: "text", v: name },
  { k: "text", v: `+966 11 202 70${String(n).padStart(2, "0")}` },
  { k: "number", v: "4" },
  { k: "number", v: String(100 + n) },
  { k: "text", v: "طريق الملك فهد، الرياض" },
  { k: "text", v: "مطعم" },
  { k: "link", v: "https://a.example/x" },
  { k: "link", v: "https://maps.example/y" },
];
const typical = [1, 2, 3, 4, 5].map((n) => placeRow(n, `مطعم النخيل ${n}0`)); // 14 characters
const longNames = [1, 2, 3, 4, 5].map((n) => placeRow(n, `مطعم الشرق الأوسط ${n}0 للمأكولات`)); // 25 characters

describe("DT-20261213-sheet-next PR-8: the name column at 1280 (value-driven lead column)", () => {
  it("1. 1280 (grid 900px): a 14-character name is whole (floor >= 14 chars), the phone keeps its 144px, the grid grows by at most 30px", async () => {
    const html = await render(headers, typical);
    const { w } = widthsAt(html, 900);
    expect(w[0]).toBeGreaterThanOrEqual(14 * 8.5 + 16); // 135: the name column
    expect(w[1]).toBe(144); // the phone, whole (#834 rule)
    expect(html).toContain("flex:1 1 143px;min-width:143px");
    expect(widthsAt(html, 900).inner).toBeLessThanOrEqual(930); // the grid scroller may move by about 25px (the last link column); the page never grows
    expect(html).toContain("width:144px;min-width:144px;flex:none");
  });

  it("2. 1280: a 25-character name gets up to LEAD_MAX_WIDTH when the panel has room; the floor never passes LEAD_FLOOR_PX", async () => {
    const html = await render(headers, longNames);
    expect(widthsAt(html, 1200).w[0]).toBeGreaterThanOrEqual(212);
    expect(html).toContain("flex:2 1 212px;min-width:144px");
    expect(widthsAt(html, 900).w[0]).toBeGreaterThanOrEqual(144);
  });

  it("3. 1440 (grid 1000px): everything fits without scrolling and the name is at least its floor", async () => {
    const r = widthsAt(await render(headers, typical), 1000);
    expect(r.scrolls).toBe(false);
    expect(r.w[0]).toBeGreaterThanOrEqual(143);
  });

  it("4. COUNTER: a sheet with NO phone column keeps today's widths (first short column: floor 88, basis 150)", async () => {
    const h = ["المدينة", "العنوان"];
    const html = await render(h, [1, 2].map(() => [{ k: "text" as const, v: "مدينة طويلة جدا جدا جدا جدا جدا جدا" }, { k: "text" as const, v: "ب" }]));
    expect(html).toContain("flex:2 1 150px;min-width:88px");
    expect(html).not.toContain("min-width:144px");
  });

  it("5. COUNTER: a reviews/posts sheet (first column long text) with a phone column keeps today's widths", async () => {
    const text = "تعليق طويل جدا يتكلم عن تجربة الزبون في المكان وعن الخدمة والأكل وكل شيء حصل هناك";
    const html = await render(["النص", "رقم التليفون"], [1, 2, 3].map((n) => [{ k: "text" as const, v: text }, { k: "text" as const, v: `+966 11 202 70${n}0` }]));
    expect(html).toContain("flex:3 1 300px;min-width:120px");
    expect(html).not.toContain("212px");
  });

  it("6. COUNTER: the lead is ONLY the first column; a short column after the phone keeps floor 88; a first PHONE column is not a lead", async () => {
    const html = await render(["رقم التليفون", "الاسم"], [1, 2, 3].map((n) => [{ k: "text" as const, v: `+966 11 202 70${n}0` }, { k: "text" as const, v: "مطعم النخيل" }]));
    expect(html).toContain("min-width:88px");
    expect(html).not.toContain("212px");
  });

  it("7. colFloorWidth: lead floor = min(base, max(LEAD_FLOOR_PX, header floor)); default argument keeps every other call unchanged", () => {
    expect(colFloorWidth("short", "الاسم", 212, false, true)).toBe(144);
    expect(colFloorWidth("short", "الاسم", 120, false, true)).toBe(120);
    expect(colFloorWidth("short", "الاسم", 212)).toBe(88);
  });

  it("8. header words are not read: the same values under header «xyz» get the same lead widths", async () => {
    const h = ["xyz", ...headers.slice(1)];
    const a = await render(headers, typical);
    const b = await render(h, typical);
    expect(widthsAt(b, 900).w).toEqual(widthsAt(a, 900).w);
  });

  it("9. the grid source keeps the lead rule behind a phone column and a first short column", () => {
    const src = readFileSync("src/components/mission/LiveSheetGrid.tsx", "utf8");
    expect(src).toContain('anyPhone && i === 0 && kind === "short" && !phone');
  });
});

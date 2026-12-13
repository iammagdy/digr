import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { LiveCell } from "../src/lib/agentMission/stage2/liveSheet";
import { EDGE_EPS_PX, hiddenEdgesOf, scrollStepOf } from "../src/lib/agentMission/stage2/liveSheetFit";
import { LiveSheetGrid } from "../src/components/mission/LiveSheetGrid";
import { LIVE_COLS_BACK_AR, LIVE_COLS_MORE_AR, LiveSheetColsNav, LiveSheetEdgeFade, NO_EDGES } from "../src/components/mission/LiveSheetParts";
import { liveAnswer } from "./helpers/stage2Live";

/** DT-20261213-grid-1280: a grid wider than its panel (11 places columns, 1119 px of columns at their floors, in a 817 px panel at 1280) says so: a fade at the edge that hides columns, and two footer buttons. Widths do not change. */
const placeHeaders = ["الاسم", "الهاتف", "التقييم", "عدد التقييمات", "العنوان", "التصنيف", "الموقع الإلكتروني", "المدينة", "الرابط", "الدولة", "المعرّف"];
const placeCells: LiveCell[] = [
  { k: "text", v: "مطعم النخيل 10" }, { k: "text", v: "+966920012026" }, { k: "number", v: "4.3" }, { k: "number", v: "32254" },
  { k: "text", v: "طريق الملك عبد العزيز، الرياض" }, { k: "text", v: "مطعم" }, { k: "link", v: "https://example.com" }, { k: "text", v: "الرياض" },
  { k: "link", v: "https://maps.example/1" }, { k: "text", v: "السعودية" }, { k: "text", v: "ChIJ0abcdefghijkl" },
];
const mk = async (headers: string[], cells: LiveCell[]) => {
  const base = await liveAnswer({ sheet: "comments", offset: 0, limit: 2 });
  return { ...base, sheets: [{ stageKey: "leads", nameAr: "المطاعم", total: 1, shown: 1, headers }], window: { stageKey: "leads", offset: 0, rows: [{ id: "r1", parentId: null, cells }] } };
};

describe("DT-20261213-grid-1280: overflow cue", () => {
  it("1. hiddenEdgesOf: RTL scroll box, rest / middle / end / fits / rubber band / sub-pixel", () => {
    expect(hiddenEdgesOf(0, 1163, 817)).toEqual({ left: true, right: false }); // rest: the first column at the right edge, more waits at the left
    expect(hiddenEdgesOf(-100, 1163, 817)).toEqual({ left: true, right: true });
    expect(hiddenEdgesOf(-346, 1163, 817)).toEqual({ left: false, right: true }); // the end
    expect(hiddenEdgesOf(-400, 1163, 817)).toEqual({ left: false, right: true }); // over-scroll is clamped, never a negative gap
    expect(hiddenEdgesOf(0, 817, 817)).toEqual({ left: false, right: false }); // COUNTER: it fits
    expect(hiddenEdgesOf(0, 600, 817)).toEqual({ left: false, right: false }); // COUNTER: narrower content than the box
    expect(hiddenEdgesOf(346, 1163, 817)).toEqual({ left: false, right: true }); // a positive sign (other engines) reads the same distance
    // the sub-pixel tolerance: a gap of EDGE_EPS_PX is no gap, one more pixel is
    expect(EDGE_EPS_PX).toBe(2);
    expect(hiddenEdgesOf(0, 819, 817)).toEqual({ left: false, right: false });
    expect(hiddenEdgesOf(0, 820, 817)).toEqual({ left: true, right: false });
    expect(hiddenEdgesOf(-2, 1163, 817).right).toBe(false);
    expect(hiddenEdgesOf(-3, 1163, 817).right).toBe(true);
    expect(hiddenEdgesOf(-344, 1163, 817).left).toBe(false); // 2 px from the end
    expect(hiddenEdgesOf(-343, 1163, 817).left).toBe(true);
  });

  it("2. scrollStepOf: 60 % of the box, never under 120 px", () => {
    expect(scrollStepOf(817)).toBe(490);
    expect(scrollStepOf(903)).toBe(542);
    expect(scrollStepOf(100)).toBe(120);
    expect(scrollStepOf(0)).toBe(120);
  });

  it("3. the fade: only while columns wait at the left; never takes a click; hidden for the others", () => {
    const html = renderToStaticMarkup(createElement(LiveSheetEdgeFade, { edges: { left: true, right: false, sbw: 8, sbh: 8 } }));
    expect(html).toContain('data-testid="live-cols-fade"');
    expect(html).toContain("pointer-events-none");
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain("left:8px");
    for (const edges of [NO_EDGES, { left: false, right: true, sbw: 0, sbh: 0 }]) expect(renderToStaticMarkup(createElement(LiveSheetEdgeFade, { edges }))).toBe("");
  });

  it("4. the buttons: none when everything fits; the one with nowhere to go is disabled; labels are the customer's words", () => {
    const nav = (e: Partial<typeof NO_EDGES>) => renderToStaticMarkup(createElement(LiveSheetColsNav, { edges: { ...NO_EDGES, ...e }, onMore: () => undefined, onBack: () => undefined }));
    expect(nav({})).toBe("");
    const rest = nav({ left: true });
    expect(rest).toContain(`aria-label="${LIVE_COLS_MORE_AR}"`);
    expect(rest).toContain(`aria-label="${LIVE_COLS_BACK_AR}"`);
    expect(rest).toMatch(/<button[^>]*disabled=""[^>]*data-testid="live-cols-back"|<button[^>]*data-testid="live-cols-back"[^>]*disabled=""/);
    expect(rest).not.toMatch(/<button[^>]*disabled=""[^>]*data-testid="live-cols-more"|<button[^>]*data-testid="live-cols-more"[^>]*disabled=""/);
    const end = nav({ right: true });
    expect(end).toMatch(/<button[^>]*disabled=""[^>]*data-testid="live-cols-more"|<button[^>]*data-testid="live-cols-more"[^>]*disabled=""/);
    expect(end).not.toMatch(/<button[^>]*disabled=""[^>]*data-testid="live-cols-back"|<button[^>]*data-testid="live-cols-back"[^>]*disabled=""/);
    expect(nav({ left: true, right: true })).not.toContain(`disabled=""`);
    expect((rest.match(/<button/g) ?? []).length).toBe(2);
    expect(LIVE_COLS_MORE_AR).toBe("أعمدة أكثر");
    expect(LIVE_COLS_BACK_AR).toBe("الأعمدة السابقة");
    // O-G1280-ARROW: arrows must be isolated from RTL Bidi_Mirrored glyphs (inline SVG chevrons pointing outward)
    expect(rest).not.toContain("‹");
    expect(rest).not.toContain("›");
    expect(rest).toMatch(/data-testid="live-cols-more"[^>]*><svg[^>]*aria-hidden="true"[^>]*><path d="M10 3\.5L5\.5 8L10 12\.5"/);
    expect(rest).toMatch(/data-testid="live-cols-back"[^>]*><svg[^>]*aria-hidden="true"[^>]*><path d="M6 3\.5L10\.5 8L6 12\.5"/);
  });

  it("5. LAYOUT UNCHANGED: the 11-column places sheet keeps its widths (name 144, phone 130) and its inner width; the first draw has no cue", async () => {
    const html = renderToStaticMarkup(createElement(LiveSheetGrid, { data: await mk(placeHeaders, placeCells), panelMode: true, fullHeight: true, missionId: "m" }));
    expect(html).toContain("min-width:1162px;width:100%"); // one sample row: the name floor is 143 here (the browser check, with 10 rows, measures 144)
    expect(html).toMatch(/flex:\d+ 1 \d+px;min-width:143px/);
    expect(html).toContain("width:130px;min-width:130px;flex:none");
    // the cue is measured in the browser: the server draw (and the first client draw) shows none, so nothing flashes and the existing markup pins stay true
    for (const id of ["live-cols-nav", "live-cols-more", "live-cols-back", "live-cols-fade"]) expect(html).not.toContain(id);
  });

  it("6. WIRING (source pin; the browser behaviour is real-chrome/check.mjs): scroll, size and content changes re-read the edges; the fade sits in the grid box and the buttons in its footer", () => {
    const g = readFileSync(new URL("../src/components/mission/LiveSheetGrid.tsx", import.meta.url), "utf8");
    expect(g).toMatch(/const st = el\.scrollTop;\s*syncEdges\(\);/);
    expect(g).toMatch(/new ResizeObserver\(syncEdges\)/);
    expect(g).toMatch(/useIsoLayoutEffect\(\(\) => \{ syncEdges\(\); \}, \[totalW, drawCols\.length, folded, syncEdges\]\)/);
    expect(g).toMatch(/hiddenEdgesOf\(el\.scrollLeft, el\.scrollWidth, el\.clientWidth\)/);
    expect(g).toContain("<LiveSheetEdgeFade edges={edges} />");
    expect(g).toMatch(/<LiveStatusLine line=\{line\} \/><\/div>\s*\{!folded \? <LiveSheetColsNav edges=\{edges\} onMore=\{\(\) => scrollCols\(true\)\} onBack=\{\(\) => scrollCols\(false\)\} \/> : null\}/);
    expect(g).toMatch(/if \(!el\) \{\s*setEdges\(\(p\) => \(p === NO_EDGES \? p : NO_EDGES\)\);\s*return;\s*\}/);
    expect(g).toMatch(/const left = more \? -step : step;/); // RTL: «more» scrolls to the negative side
    expect(g).toContain("el.scrollBy({ left");
    // the buttons must not be .hit (that class sets position: relative outside Tailwind's layers and would beat `absolute`); the fade is not clickable; buttons >= 32x32 and left->right ‹ ›
    const parts = readFileSync(new URL("../src/components/mission/LiveSheetParts.tsx", import.meta.url), "utf8");
    const btnCls = parts.match(/const btn = "([^"]*)"/)![1];
    expect(btnCls).not.toMatch(/\bhit\b/);
    expect(btnCls).toContain("h-8 w-8");
    expect(parts).toContain("flex-row-reverse");
  });
});

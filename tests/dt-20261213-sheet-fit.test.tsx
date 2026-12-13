import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { LiveCell } from "../src/lib/agentMission/stage2/liveSheet";
import { colFloorWidth, headerFloorWidth, isPhoneColumn, isPhoneValue, KIND_FLOOR, nextMaxLens } from "../src/lib/agentMission/stage2/liveSheetFit";
import { LiveSheetGrid } from "../src/components/mission/LiveSheetGrid";
import { liveAnswer } from "./helpers/stage2Live";

const mk = async (headers: string[], cells: LiveCell[]) => {
  const base = await liveAnswer({ sheet: "comments", offset: 0, limit: 2 });
  return {
    ...base,
    sheets: [{ stageKey: "leads", nameAr: "النتائج", total: 1, shown: 1, headers }],
    window: { stageKey: "leads", offset: 0, rows: [{ id: "r1", parentId: null, cells }] },
  };
};

describe("DT-20261213-sheet-fit: grid fits 1280/1440 and never shrinks mid-run", () => {
  it("1. FIT-1280/1440 (04c sheet): inner min-width <= 805 and <= 945, long shrinks first, rating fixed; COUNTER >10 short cols", async () => {
    const headers = ["الاسم", "المدينة", "الموقع الإلكتروني", "العنوان", "رقم التليفون", "التقييم", "المعرّف"];
    const cells: LiveCell[] = [
      { k: "text", v: "مطعم الشرق الأوسط" },
      { k: "text", v: "الرياض" },
      { k: "link", v: "https://example.com" },
      { k: "text", v: "طريق الملك فهد، حي العليا، الرياض ١٢٣٤٣ المملكة العربية السعودية" },
      { k: "text", v: "+966501234567" },
      { k: "number", v: "4.5" },
      { k: "text", v: "r1" },
    ];
    const html = renderToStaticMarkup(createElement(LiveSheetGrid, { data: await mk(headers, cells), panelMode: true, fullHeight: true }));
    expect(html).toContain("min-width:769px;width:100%");
    const minW = Number(html.match(/min-width:(\d+)px;width:100%/)![1]);
    expect(minW).toBeLessThanOrEqual(805);
    expect(minW).toBeLessThanOrEqual(945);
    expect(html).toContain("flex:3 1 300px;min-width:120px");
    expect(html).toContain("width:130px;min-width:130px;flex:none");
    expect(html).toContain("width:84px;min-width:84px;flex:none");

    // COUNTER: 11 columns of kind short with 9-letter headers -> inner min-width > 945, each >= headerFloorWidth(header)
    const manyHeaders = Array.from({ length: 11 }, (_, i) => `عمود_${String(i + 1).padStart(4, "0")}`);
    const manyCells: LiveCell[] = Array.from({ length: 11 }, () => ({ k: "text", v: "قيم" }));
    const manyHtml = renderToStaticMarkup(createElement(LiveSheetGrid, { data: await mk(manyHeaders, manyCells), panelMode: true, fullHeight: true }));
    const manyMinW = Number(manyHtml.match(/min-width:(\d+)px;width:100%/)![1]);
    expect(manyMinW).toBeGreaterThan(945);
    for (const h of manyHeaders) {
      const floor = headerFloorWidth(h);
      const matches = [...manyHtml.matchAll(/min-width:(\d+)px/g)].map((m) => Number(m[1]));
      expect(matches.some((w) => w >= floor)).toBe(true);
    }
  });

  it("2. HEADER-NEVER-CLIPPED: floor >= min(300, headerFloorWidth(h)) for shrinkable kinds; COUNTER: number/emptycol/short", () => {
    const headers = ["الاسم", "المدينة", "الموقع الإلكتروني", "العنوان", "رقم التليفون", "التقييم", "المعرّف"];
    const kinds = (Object.keys(KIND_FLOOR) as Array<keyof typeof KIND_FLOOR>).filter((k) => k !== "number" && k !== "emptycol");
    for (const h of headers) {
      for (const kind of kinds) {
        expect(colFloorWidth(kind, h, 300)).toBeGreaterThanOrEqual(Math.min(300, headerFloorWidth(h)));
      }
    }
    expect(colFloorWidth("number", "التقييم", 84)).toBe(84);
    expect(colFloorWidth("emptycol", "", 72)).toBe(72);
    expect(colFloorWidth("short", "x", 96)).toBe(88);
  });

  it("3. LONG-TEXT-SHRINKS-FIRST: long floor ratio < short floor ratio, full value in title; COUNTER: short-only has no flex:3", async () => {
    expect(KIND_FLOOR.long / 300).toBeLessThan(KIND_FLOOR.short / 150);
    const headers = ["الاسم", "العنوان"];
    const cells: LiveCell[] = [
      { k: "text", v: "مطعم الشرق الأوسط" },
      { k: "text", v: "طريق الملك فهد، حي العليا، الرياض ١٢٣٤٣ المملكة العربية السعودية" },
    ];
    const html = renderToStaticMarkup(createElement(LiveSheetGrid, { data: await mk(headers, cells), panelMode: true, fullHeight: true }));
    expect(html).toContain('title="طريق الملك فهد');

    const shortHtml = renderToStaticMarkup(createElement(LiveSheetGrid, {
      data: await mk(["الاسم", "المدينة"], [{ k: "text", v: "أحمد" }, { k: "text", v: "الرياض" }]),
      panelMode: true,
      fullHeight: true,
    }));
    expect(shortHtml).not.toContain("flex:3");
  });

  it("4. STABLE-WIDTH (A2): nextMaxLens grows, never shrinks; COUNTER: resets on new missionId, stageKey, headers, or column count", () => {
    const first = nextMaxLens(null, "msn_1\u0001leads\u0001أ\u0001ب", [5, 9]);
    expect(first).toEqual({ key: "msn_1\u0001leads\u0001أ\u0001ب", lens: [5, 9] });
    expect(nextMaxLens(first, "msn_1\u0001leads\u0001أ\u0001ب", [12, 3]).lens).toEqual([12, 9]);
    expect(nextMaxLens({ key: "msn_1\u0001leads\u0001أ\u0001ب", lens: [12, 9] }, "msn_1\u0001leads\u0001أ\u0001ب", [1, 1]).lens).toEqual([12, 9]);

    // COUNTER: different missionId starts fresh (narrow)
    expect(nextMaxLens({ key: "msn_1\u0001leads\u0001أ\u0001ب", lens: [12, 9] }, "msn_2\u0001leads\u0001أ\u0001ب", [1, 1]).lens).toEqual([1, 1]);
    // COUNTER: different stageKey or column count starts fresh
    expect(nextMaxLens({ key: "k", lens: [12, 9] }, "j", [1, 1]).lens).toEqual([1, 1]);
    expect(nextMaxLens({ key: "k", lens: [12, 9] }, "k", [1, 1, 1]).lens).toEqual([1, 1, 1]);
  });

  it("5. WIRING: LiveSheetGrid wires nextMaxLens keyed by missionId and colFloor(c)", () => {
    const src = readFileSync("src/components/mission/LiveSheetGrid.tsx", "utf8");
    expect(src).toContain("nextMaxLens(maxLensMemo.current");
    expect(src).toContain("missionId");
    expect(src).toContain("colFloor(c)");
  });

  it("6. PHONE-NEVER-SHRINKS (O-830-FIX): both +966501234501 and +966 11 202 7000 keep floor === base, fit <= 805, and address shrinks first", async () => {
    expect(isPhoneValue("+966501234501")).toBe(true);
    expect(isPhoneValue("+966 11 202 7000")).toBe(true);
    expect(isPhoneValue("(011) 202-7000")).toBe(true);
    expect(isPhoneValue("4.5")).toBe(false);
    expect(isPhoneValue("Software Development")).toBe(false);

    expect(isPhoneColumn(["+966 11 202 7000", "+966501234501"])).toBe(true);
    expect(colFloorWidth("latin", "xyz", 144, true)).toBe(144);
    expect(colFloorWidth("latin", "رقم التليفون", 130, true)).toBe(130);
    // COUNTER: non-phone latin still uses latin floor 104
    expect(colFloorWidth("latin", "رقم التليفون", 130, false)).toBe(104);

    const headers = ["الاسم", "المدينة", "الموقع الإلكتروني", "العنوان", "رقم التليفون", "التقييم", "المعرّف"];
    const cellsSpaced: LiveCell[] = [
      { k: "text", v: "مطعم الشرق الأوسط" },
      { k: "text", v: "الرياض" },
      { k: "link", v: "https://example.com" },
      { k: "text", v: "طريق الملك فهد، حي العليا، الرياض ١٢٣٤٣ المملكة العربية السعودية" },
      { k: "text", v: "+966 11 202 7000" },
      { k: "number", v: "4.5" },
      { k: "text", v: "r1" },
    ];
    const htmlSpaced = renderToStaticMarkup(createElement(LiveSheetGrid, { data: await mk(headers, cellsSpaced), panelMode: true, fullHeight: true }));
    expect(htmlSpaced).toContain("width:144px;min-width:144px;flex:none");
    expect(htmlSpaced).toContain("flex:3 1 300px;min-width:120px");
    const minWSpaced = Number(htmlSpaced.match(/min-width:(\d+)px;width:100%/)![1]);
    expect(minWSpaced).toBeLessThanOrEqual(805);
    expect(minWSpaced).toBeLessThanOrEqual(945);

    // COUNTER: header name has no effect — same phone values under header "xyz" get exact same width & floor
    const xyzHtml = renderToStaticMarkup(createElement(LiveSheetGrid, {
      data: await mk(["xyz", "الاسم"], [{ k: "text", v: "+966 11 202 7000" }, { k: "text", v: "مطعم الشرق" }]),
      panelMode: true,
      fullHeight: true,
    }));
    expect(xyzHtml).toContain("width:144px;min-width:144px;flex:none");
  });
});

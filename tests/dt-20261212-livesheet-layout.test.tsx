import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { liveAnswer } from "./helpers/stage2Live";
import {
  LIVE_DOWNLOAD_EXCEL_AR,
  LIVE_EXIT_FULLSCREEN_AR,
  LIVE_FULLSCREEN_AR,
  LIVE_MOBILE_TAB_CHAT_AR,
  LIVE_MOBILE_TAB_SHEET_AR,
  LIVE_REOPEN_AR,
  LiveSheetMobileBar,
  LiveSheetMobileSwitch,
  LiveSheetReopenBar,
  LiveSheetSplitPanel,
} from "../src/components/mission/LiveSheetHost";
import { LiveSheetCards } from "../src/components/mission/LiveSheetCards";
import { LiveSheetGrid, rowsFitBox } from "../src/components/mission/LiveSheetGrid";
import { LIVE_FINAL_TITLE_AR, LIVE_GRID_TITLE_AR, LIVE_HIDE_AR } from "../src/lib/agentMission/stage2/liveSheetView";
import { checkCustomerText } from "../src/lib/agentMission/text";

describe("DT-20261212-livesheet-layout: customer Arabic copy", () => {
  it("all new layout strings pass checkCustomerText with zero issues", () => {
    const strings = [
      LIVE_GRID_TITLE_AR,
      LIVE_FINAL_TITLE_AR,
      LIVE_HIDE_AR,
      LIVE_REOPEN_AR,
      LIVE_FULLSCREEN_AR,
      LIVE_EXIT_FULLSCREEN_AR,
      LIVE_DOWNLOAD_EXCEL_AR,
      LIVE_MOBILE_TAB_CHAT_AR,
      `${LIVE_MOBILE_TAB_SHEET_AR} (٩ من ٣٠)`,
      `${LIVE_MOBILE_TAB_SHEET_AR}: ٩ من ٣٠ — افتح`,
      `${LIVE_REOPEN_AR}: ٩ من ٣٠`,
    ];
    for (const s of strings) {
      expect(checkCustomerText(s).issues, s).toEqual([]);
    }
  });
});

describe("DT-20261212-livesheet-layout: split panel & mobile controls", () => {
  it("running mission split panel shows collecting title, counter, hide and fullscreen buttons, and no download button", async () => {
    const data = { ...(await liveAnswer({ sheet: "comments", offset: 0, limit: 20 })), status: "running" as const, delivered: 9, promised: 30 };
    const html = renderToStaticMarkup(
      createElement(LiveSheetSplitPanel, {
        data,
        waiting: false,
        missionLive: true,
        reach: "ok",
        setWindow: () => undefined,
        excelName: null,
        onDownload: null,
        fullScreen: false,
        onToggleFullScreen: () => undefined,
        onHide: () => undefined,
        mobileVisible: false,
      }),
    );
    expect(html).toContain(LIVE_GRID_TITLE_AR);
    expect(html).toContain("٩ من ٣٠");
    expect(html).toContain(LIVE_HIDE_AR);
    expect(html).toContain(`aria-label="${LIVE_FULLSCREEN_AR}"`);
    expect(html).not.toContain(LIVE_DOWNLOAD_EXCEL_AR);
    expect(html).not.toContain('data-testid="live-grid-head-line"');
    expect(html).not.toContain("height:350px");
  });

  it("finished mission split panel shows final title and Excel download button when ready", async () => {
    const data = { ...(await liveAnswer({ sheet: "comments", offset: 0, limit: 20 })), status: "done" as const, delivered: 29, promised: 30 };
    const html = renderToStaticMarkup(
      createElement(LiveSheetSplitPanel, {
        data,
        waiting: false,
        missionLive: false,
        reach: "ok",
        setWindow: () => undefined,
        excelName: "results.xlsx",
        onDownload: () => undefined,
        fullScreen: true,
        onToggleFullScreen: () => undefined,
        onHide: () => undefined,
        mobileVisible: true,
      }),
    );
    expect(html).toContain(LIVE_FINAL_TITLE_AR);
    expect(html).toContain("٢٩ من ٣٠");
    expect(html).toContain(LIVE_DOWNLOAD_EXCEL_AR);
    expect(html).toContain(`aria-label="${LIVE_EXIT_FULLSCREEN_AR}"`);
    expect(html).toContain("fixed inset-0 z-50");
  });

  it("mobile switch, sticky composer bar, and desktop reopen pill render exact Arabic copy", async () => {
    const data = { ...(await liveAnswer({ sheet: "comments", offset: 0, limit: 10 })), status: "running" as const, delivered: 9, promised: 30 };
    const sw = renderToStaticMarkup(createElement(LiveSheetMobileSwitch, { tab: "chat", onTab: () => undefined, data }));
    expect(sw).toContain(LIVE_MOBILE_TAB_CHAT_AR);
    expect(sw).toContain(`${LIVE_MOBILE_TAB_SHEET_AR} (٩ من ٣٠)`);

    const bar = renderToStaticMarkup(createElement(LiveSheetMobileBar, { data, onOpen: () => undefined }));
    expect(bar).toContain(`${LIVE_MOBILE_TAB_SHEET_AR}: ٩ من ٣٠ — افتح`);

    const reopen = renderToStaticMarkup(createElement(LiveSheetReopenBar, { data, onReopen: () => undefined }));
    expect(reopen).toContain(`${LIVE_REOPEN_AR}: ٩ من ٣٠`);
    expect(reopen).not.toContain("·");
  });

  it("mobile full-height cards show >= 8 rows when maxCards=50 (instead of PEEK=3)", async () => {
    const data = await liveAnswer({ sheet: "comments", offset: 0, limit: 50, tail: true });
    const html = renderToStaticMarkup(createElement(LiveSheetCards, { data, panelMode: true, fullHeight: true, maxCards: 50 }));
    const cards = html.split('data-testid="live-card"').slice(1);
    expect(cards.length).toBeGreaterThanOrEqual(8);
    expect(html).toContain("overflow-y-auto");
  });

  it("fullHeight LiveSheetGrid flexes to fill panel height without fixed 350px cap", async () => {
    const data = await liveAnswer({ sheet: "comments", offset: 0, limit: 20 });
    const html = renderToStaticMarkup(createElement(LiveSheetGrid, { data, panelMode: true, fullHeight: true }));
    expect(html).toContain("min-h-0 flex-1");
    expect(html).not.toContain("height:350px");
  });

  it("LiveSheetGrid shares extra panel width across short/latin/number columns when no long column exists", async () => {
    const base = await liveAnswer({ sheet: "comments", offset: 0, limit: 2 });
    const data = {
      ...base,
      sheets: [{ stageKey: "leads", nameAr: "النتائج", total: 1, shown: 1, headers: ["الاسم", "الوظيفة", "الشركة", "المدينة", "عدد الموظفين"] }],
      window: {
        stageKey: "leads",
        offset: 0,
        rows: [{
          id: "r1",
          parentId: null,
          cells: [
            { k: "text" as const, v: "أحمد علي" },
            { k: "text" as const, v: "Software Development" },
            { k: "text" as const, v: "شركة علم" },
            { k: "text" as const, v: "الرياض" },
            { k: "number" as const, v: "2500" },
          ],
        }],
      },
    };
    const html = renderToStaticMarkup(createElement(LiveSheetGrid, { data, panelMode: true, fullHeight: true }));
    expect(html).toContain("min-width:576px;width:100%");
    expect(html).toContain("flex:2 0 130px;min-width:130px");
    expect(html).toContain("flex:1 0 96px;min-width:96px");
    expect(html).toContain("width:114px;min-width:114px;flex:none");
  });

  it("LiveSheetGrid keeps long headers like الموقع الإلكتروني unclipped and prioritizes company/industry over country/employees", async () => {
    const base = await liveAnswer({ sheet: "comments", offset: 0, limit: 2 });
    const data = {
      ...base,
      sheets: [{ stageKey: "leads", nameAr: "النتائج", total: 1, shown: 1, headers: ["الشركة", "القطاع", "الدولة", "الموقع الإلكتروني", "عدد الموظفين"] }],
      window: {
        stageKey: "leads",
        offset: 0,
        rows: [{
          id: "r1",
          parentId: null,
          cells: [
            { k: "text" as const, v: "شركة الاتصالات السعودية" },
            { k: "text" as const, v: "Software Development" },
            { k: "text" as const, v: "السعودية" },
            { k: "link" as const, v: "https://example.com" },
            { k: "number" as const, v: "2500" },
          ],
        }],
      },
    };
    const html = renderToStaticMarkup(createElement(LiveSheetGrid, { data, panelMode: true, fullHeight: true }));
    expect(html).toContain("flex:2 0 150px;min-width:150px");
    expect(html).toContain("flex:2 0 130px;min-width:130px");
    expect(html).toContain("flex:1 0 96px;min-width:96px");
    expect(html).toContain("width:152px;min-width:152px;flex:none");
    expect(html).toContain("width:114px;min-width:114px;flex:none");
  });
});

describe("DT-20261212-livesheet-layout: chat page & card wiring", () => {
  it("chat page provides LiveSheetHostContext, split layout widths, and mobile switch while preserving inline requests page", () => {
    const chat = readFileSync("src/app/dashboard/chat/page.tsx", "utf8");
    expect(chat).toContain("LiveSheetHostContext.Provider");
    expect(chat).toContain("LiveSheetMobileSwitch");
    expect(chat).toContain("LiveSheetMobileBar");
    expect(chat).toContain("LiveSheetReopenBar");
    expect(chat).toContain("LiveSheetSplitPanel");
    expect(chat).toContain("min-[1440px]:w-[420px]");
    expect(chat).toContain("canvasOpen || showLiveSplitDesktop");

    const card = readFileSync("src/components/mission/AgentMissionCard.tsx", "utf8");
    expect(card).toContain("useLiveSheetHost");
    expect(card).toContain("LiveSheetHostBridge");
  });
});

describe("DT-20261212-livesheet-layout-b: row 1 never opens under the sticky header", () => {
  it("rowsFitBox: 3 rows in a 720px box fit (open at the top); 30 rows do not (follow the bottom)", () => {
    expect(rowsFitBox(720, 3)).toBe(true);
    expect(rowsFitBox(30 + 3 * 32, 3)).toBe(true);
    expect(rowsFitBox(720, 29)).toBe(false);
  });

  it("every scroll-to-bottom path in LiveSheetGrid checks rowsFit and the header stays sticky", () => {
    const src = readFileSync("src/components/mission/LiveSheetGrid.tsx", "utf8");
    expect(src).toContain("if (rowsFit(el)) { el.scrollTop = 0; return; }");
    expect(src).toContain("if (following && !rowsFit(el))");
    expect(src).toContain("sticky top-0");
  });
});

describe("O-825B-GUARD: short columns size from values, not header names", () => {
  const makeSheet = async (header: string, values: string[]) => {
    const base = await liveAnswer({ sheet: "comments", offset: 0, limit: values.length });
    return {
      ...base,
      sheets: [{ stageKey: "leads", nameAr: "النتائج", total: values.length, shown: values.length, headers: [header] }],
      window: {
        stageKey: "leads",
        offset: 0,
        rows: values.map((v, i) => ({ id: `r${i}`, parentId: null, cells: [{ k: "text" as const, v }] })),
      },
    };
  };

  it("A & B: header «الدولة» and header «xyz» with short values produce the exact same width <= 120 and grow 1", async () => {
    const a = renderToStaticMarkup(createElement(LiveSheetGrid, { data: await makeSheet("الدولة", ["السعودية", "مصر"]), panelMode: true, fullHeight: true }));
    const b = renderToStaticMarkup(createElement(LiveSheetGrid, { data: await makeSheet("xyz", ["السعودية", "مصر"]), panelMode: true, fullHeight: true }));
    const matchA = a.match(/flex:(\d+) 0 (\d+)px;min-width:(\d+)px/);
    const matchB = b.match(/flex:(\d+) 0 (\d+)px;min-width:(\d+)px/);
    expect(matchA).not.toBeNull();
    expect(matchB).not.toBeNull();
    expect(Number(matchA![1])).toBe(1);
    expect(Number(matchA![2])).toBeLessThanOrEqual(120);
    expect(matchA![0]).toBe(matchB![0]);
  });

  it("C: header «المدينة» with long values (~34 chars) uses normal short width (150) and grow 2", async () => {
    const longVal = "المدينة المنورة - المنطقة المركزية";
    const c = renderToStaticMarkup(createElement(LiveSheetGrid, { data: await makeSheet("المدينة", [longVal]), panelMode: true, fullHeight: true }));
    expect(c).toContain("flex:2 0 150px;min-width:150px");
  });
});

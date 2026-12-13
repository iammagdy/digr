import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { LiveCell } from "../src/lib/agentMission/stage2/liveSheet";
import {
  asciiDigitsOf,
  isPhoneColumn,
  isPhoneValue,
  memoKeyOf,
  nextPhoneFlags,
  phoneNowOf,
  PHONE_MAX_WIDTH,
} from "../src/lib/agentMission/stage2/liveSheetFit";
import type { ColKind } from "../src/lib/agentMission/stage2/liveSheetView";
import { LiveSheetGrid } from "../src/components/mission/LiveSheetGrid";
import { liveAnswer } from "./helpers/stage2Live";

const mkRows = async (headers: string[], rowCells: LiveCell[][]) => {
  const base = await liveAnswer({ sheet: "comments", offset: 0, limit: 2 });
  return {
    ...base,
    sheets: [{ stageKey: "leads", nameAr: "النتائج", total: rowCells.length, shown: rowCells.length, headers }],
    window: {
      stageKey: "leads",
      offset: 0,
      rows: rowCells.map((cells, i) => ({ id: `r${i + 1}`, parentId: null, cells })),
    },
  };
};

describe("DT-20261213-sheet-next PR-1: sticky phone flag, >=80% rule, Arabic digits, width cap", () => {
  it("1. BOUNDS: 7..16 digits allowed; 6 or 17 rejected", () => {
    expect(isPhoneValue("123456")).toBe(false);
    expect(isPhoneValue("1234567")).toBe(true);
    expect(isPhoneValue("1234567890123456")).toBe(true);
    expect(isPhoneValue("12345678901234567")).toBe(false);
  });

  it("2. ARABIC: Arabic-Indic and Persian digits fold to ASCII; non-phone Arabic rejected", () => {
    expect(isPhoneValue("٠١٠ ٢٢٢٣ ١٠٩٥")).toBe(true);
    expect(isPhoneValue("۰۱۰۲۲۲۳۱۰۹۵")).toBe(true);
    expect(isPhoneValue("٣٫٥")).toBe(false);
    expect(isPhoneValue("ثلاثة")).toBe(false);
    expect(asciiDigitsOf("٠١٢٣٤٥٦٧٨٩")).toBe("0123456789");
    expect(asciiDigitsOf("۰۱۲۳۴۵۶۷۸۹")).toBe("0123456789");
    expect(asciiDigitsOf("a٣b")).toBe("a3b");
  });

  it("3. SHARE: >=80% phone values required; one odd cell does not flip, <80% rejects", () => {
    expect(isPhoneColumn(["+966 11 202 7000", "+966 11 202 7001", "+966 11 202 7002", "+966 11 202 7003", "+966 11 202 7000 / 8001234"])).toBe(true);
    expect(isPhoneColumn(["+966 11 202 7000", "+966 11 202 7001", "+966 11 202 7002", "Ahmed", "Sara"])).toBe(false);
    expect(isPhoneColumn(["+966501234501", "+966501234502", "+966501234503", "+966501234504", "n/a"])).toBe(true);
    expect(isPhoneColumn(["+966501234501", "+966501234502", "+966501234503", "n/a"])).toBe(false);
    expect(isPhoneColumn([])).toBe(false);
    expect(isPhoneColumn(["", " "])).toBe(false);
  });

  it("4. KIND GATE: only latin and short columns can be phone columns", () => {
    const phones = ["+966501234501", "+966501234502"];
    expect(phoneNowOf("latin", phones)).toBe(true);
    expect(phoneNowOf("short", phones)).toBe(true);
    for (const k of ["long", "number", "date", "id", "link", "emptycol"] as ColKind[]) {
      expect(phoneNowOf(k, phones)).toBe(false);
    }
  });

  it("5. LATCH: nextPhoneFlags latches true within same key and length; resets on key or length change", () => {
    const m1 = nextPhoneFlags(null, "k", [true, false]);
    expect(m1.flags).toEqual([true, false]);
    expect(nextPhoneFlags(m1, "k", [false, false]).flags).toEqual([true, false]);
    expect(nextPhoneFlags(m1, "j", [false, false]).flags).toEqual([false, false]);
    expect(nextPhoneFlags(m1, "k", [false, false, false]).flags).toEqual([false, false, false]);
    expect(nextPhoneFlags(m1, "k", [false, true]).flags).toEqual([true, true]);
  });

  it("6. MEMO KEY: includes missionId, stageKey, and headers", () => {
    const baseKey = memoKeyOf("m1", "s", ["a", "b"]);
    expect(baseKey).toBe("m1\u0001s\u0001a\u0001b");
    expect(memoKeyOf("m2", "s", ["a", "b"])).not.toBe(baseKey);
    expect(memoKeyOf("m1", "s2", ["a", "b"])).not.toBe(baseKey);
    expect(memoKeyOf("m1", "s", ["a", "c"])).not.toBe(baseKey);
    expect(memoKeyOf(undefined, undefined, [])).toBe("\u0001\u0001");
  });

  it("7. SSR + FOLD: 4/5 phones keeps flex:none; 118-char odd cell does not blow up width; phone width capped at 220px", async () => {
    const headers = ["الاسم", "رقم التليفون", "المعرّف"];
    const makeRow = (name: string, phone: string, id: string): LiveCell[] => [
      { k: "text", v: name },
      { k: "text", v: phone },
      { k: "text", v: id },
    ];

    const htmlWithSlash = renderToStaticMarkup(createElement(LiveSheetGrid, {
      data: await mkRows(headers, [
        makeRow("أ", "+966 11 202 7000", "r1"),
        makeRow("ب", "+966 11 202 7001", "r2"),
        makeRow("ج", "+966 11 202 7002", "r3"),
        makeRow("د", "+966 11 202 7003", "r4"),
        makeRow("هـ", "+966 11 202 7000 / 8001234", "r5"),
      ]),
      panelMode: true,
      fullHeight: true,
    }));
    expect(htmlWithSlash).toContain("width:144px;min-width:144px;flex:none");

    // COUNTER: 2 phones + 3 names in a latin column => NOT flex:none
    const htmlMixed = renderToStaticMarkup(createElement(LiveSheetGrid, {
      data: await mkRows(headers, [
        makeRow("أ", "+966 11 202 7000", "r1"),
        makeRow("ب", "+966 11 202 7001", "r2"),
        makeRow("ج", "Ahmed Ali", "r3"),
        makeRow("د", "Sara Hassan", "r4"),
        makeRow("هـ", "Omar Noor", "r5"),
      ]),
      panelMode: true,
      fullHeight: true,
    }));
    expect(htmlMixed).not.toContain("width:144px;min-width:144px;flex:none");

    // FOLD (CR G1 P1): one odd 118-char non-phone cell must NOT make a 909px column
    const htmlOddLong = renderToStaticMarkup(createElement(LiveSheetGrid, {
      data: await mkRows(headers, [
        makeRow("أ", "+966 11 202 7000", "r1"),
        makeRow("ب", "+966 11 202 7001", "r2"),
        makeRow("ج", "+966 11 202 7002", "r3"),
        makeRow("د", "+966 11 202 7003", "r4"),
        makeRow("هـ", "x".repeat(118), "r5"),
      ]),
      panelMode: true,
      fullHeight: true,
    }));
    expect(htmlOddLong).toContain("width:144px;min-width:144px;flex:none");
    expect(htmlOddLong).not.toContain("909px");

    // FOLD cap: long phone-like string (29 chars, 16 digits -> 242px raw) is capped at PHONE_MAX_WIDTH (220px)
    expect(PHONE_MAX_WIDTH).toBe(220);
    const htmlLongPhone = renderToStaticMarkup(createElement(LiveSheetGrid, {
      data: await mkRows(headers, [
        makeRow("أ", "(+966) 11 - 202 - 7000 - 1234", "r1"),
        makeRow("ب", "(+966) 11 - 202 - 7001 - 1234", "r2"),
      ]),
      panelMode: true,
      fullHeight: true,
    }));
    expect(htmlLongPhone).toContain("width:220px;min-width:220px;flex:none");

    // Source pins for M11 (latch wired in LiveSheetGrid)
    const gridSrc = readFileSync("src/components/mission/LiveSheetGrid.tsx", "utf8");
    expect(gridSrc).toContain("nextPhoneFlags(phoneMemo.current");
    expect(gridSrc).toContain("phones.flags[i]");
  });
});

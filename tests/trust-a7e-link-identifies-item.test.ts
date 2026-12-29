import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { buildMissionFiles, layoutOf } from "../agent/src/workbook";
import { NOT_AVAILABLE_AR } from "../src/lib/agentMission/taskContracts";
import * as fields from "../src/lib/agentMission/fields";
import type { PricedPlan, PricedStage } from "../src/lib/agentMission/plan";

const DEAD_LINK = "https://maps.google.com/";
const PLACE_LINK = "https://www.google.com/maps/place/?q=place_id:X";
const WEBSITE = "http://ovio.eu/";
const rows = [
  { id: "place-1", link: DEAD_LINK, website: WEBSITE },
  { id: "place-2", link: PLACE_LINK, website: WEBSITE },
  { id: "place-3", link: "reference 3", website: WEBSITE },
  { id: "place-4", website: WEBSITE },
];

const stage: PricedStage = {
  key: "places", title_ar: "الأماكن", parent_key: null, deliver: true,
  endpoint_id: "fixture.places", expected_rows: rows.length, planned_rows: rows.length,
  columns: [{ key: "link", title_ar: "الرابط" }, { key: "website", title_ar: "الموقع الإلكتروني" }],
  sample_rows: [], measured_by: [], measured_from_calls: [], measured_cost_per_row_usd: 0,
};
const plan: PricedPlan = {
  summary_ar: "قائمة بالأماكن", stages: [stage],
  price: { deliveredRows: rows.length, totalCostUsd: 0, costPerFinalRowUsd: 0, unitPricePoints: 1, reservePoints: 4, maxChargePoints: 4, overCap: false },
};

describe("A7e: a row's link identifies an item", () => {
  it("accepts an item path, query or fragment and rejects bare origins and non-URLs", () => {
    expect(typeof fields.linkIdentifiesItem).toBe("function");
    for (const link of [PLACE_LINK, "https://example.com/a", "https://example.com/?x=1", "https://example.com/#item"]) {
      expect(fields.linkIdentifiesItem(link), link).toBe(true);
    }
    for (const value of [DEAD_LINK, "https://maps.google.com", WEBSITE, "", "not-a-url", null]) {
      expect(fields.linkIdentifiesItem(value), String(value)).toBe(false);
    }
  });

  it("clears the dead row link in the layout and keeps the website and other link values", () => {
    const [sheet] = layoutOf(plan, { places: rows });
    const link = sheet.columns.find((column) => column.key === "link")!;
    const website = sheet.columns.find((column) => column.key === "website")!;
    expect(rows.map((row) => link.get(row, null))).toEqual([null, PLACE_LINK, "reference 3", undefined]);
    expect(rows.map((row) => website.get(row, null))).toEqual(rows.map(() => WEBSITE));
  });

  it("shows the same missing link in XLSX and CSV, with a clickable bare-origin website", async () => {
    const result = await buildMissionFiles(plan, { places: rows }, undefined, undefined, { markMissingCells: true });
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(result.xlsx as never);
    const [sheet] = workbook.worksheets;
    expect.soft(sheet.getCell("A2").text).toBe(NOT_AVAILABLE_AR);
    expect.soft(result.csv).toContain(`"${NOT_AVAILABLE_AR}","${WEBSITE}","place-1"`);
    expect(sheet.getCell("A3").hyperlink).toBe(PLACE_LINK);
    expect(sheet.getCell("A4").text).toBe("reference 3");
    expect(sheet.getCell("A5").text).toBe(NOT_AVAILABLE_AR);
    expect(sheet.getCell("B2").hyperlink).toBe(WEBSITE);
  });
});

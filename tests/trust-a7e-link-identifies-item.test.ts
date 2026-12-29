import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { buildMissionFiles, layoutOf } from "../agent/src/workbook";
import { buildLiveSnapshot } from "../agent/src/stage2/liveSnapshot";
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

type DeliveryRows = Record<string, Record<string, unknown>[]>;
function liveSheets(delivery: PricedPlan, rowsByStage: DeliveryRows) {
  return buildLiveSnapshot({
    plan: delivery, missionId: "msn_a7e", status: "done", nowMs: 0,
    snap: {
      acceptedRows: (key) => rowsByStage[key] ?? [],
      stage: () => { throw new Error("No replies stage in this fixture"); },
      lastSeq: 1,
    },
  }).sheets;
}

async function filesOf(delivery: PricedPlan, rowsByStage: DeliveryRows) {
  const { xlsx, csv } = await buildMissionFiles(delivery, rowsByStage, undefined, undefined, { markMissingCells: true });
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(xlsx as never);
  return { sheets: workbook.worksheets, csv };
}

it.each([
  { reversed: false, mixed: false },
  { reversed: true, mixed: false },
  { reversed: false, mixed: true },
  { reversed: true, mixed: true },
])("F1: preserves requested websites next to item links ($reversed, $mixed)", async ({ reversed, mixed }) => {
  const columns = reversed ? [...stage.columns].reverse() : stage.columns;
  const delivery: PricedPlan = {
    ...plan, stages: [{ ...stage, columns }],
    compiled: { by: "compiler", platform: "google", promises: {} },
  };
  const input = { places: [
    { id: "1", website: "https://clinic1.example/", link: "https://clinic1.example/" },
    { id: "2", website: "https://clinic2.example/", link: mixed ? PLACE_LINK : "https://clinic2.example/" },
  ] };
  const { sheets: [sheet], csv } = await filesOf(delivery, input);
  const [live] = liveSheets(delivery, input);
  const websiteIndex = columns.findIndex((column) => column.key === "website");
  expect.soft(sheet.getRow(1).values).toContain("الموقع الإلكتروني");
  expect.soft(sheet.getRow(2).getCell(websiteIndex + 1).hyperlink).toBe(input.places[0].website);
  expect.soft(live.headers[websiteIndex]).toBe("الموقع الإلكتروني");
  expect.soft(live.rows[0].cells[websiteIndex].v).toBe(input.places[0].website);
  for (const [index, record] of input.places.entries()) {
    const link = mixed && index === 1 ? PLACE_LINK : NOT_AVAILABLE_AR;
    const cells = reversed ? [record.website, link] : [link, record.website];
    expect.soft(live.rows[index].cells.slice(0, 2).map((cell) => cell.v)).toEqual(cells);
    expect.soft(csv).toContain(cells.map((cell) => `"${cell}"`).join(","));
    expect(sheet.getRow(index + 2).getCell(2 - websiteIndex).text).toBe(link);
  }
});

it("F1: identical populated item link columns still appear once", () => {
  const places = ["https://example.test/item/1", "https://example.test/item/2"]
    .map((link, index) => ({ id: String(index), link, website: link }));
  const [layout] = layoutOf(plan, { places });
  expect(layout.columns.map((column) => column.key)).toEqual(["link"]);
});

it("F4: child rows show missing parent origins and retain actual parent item links", async () => {
  const delivery: PricedPlan = {
    ...plan,
    stages: [
      { ...stage, columns: [{ key: "text", title_ar: "الاسم" }, stage.columns[0]] },
      {
        ...stage, key: "reviews", title_ar: "التقييمات", parent_key: "places",
        columns: [{ key: "text", title_ar: "التقييم" }],
      },
    ],
  };
  const input = {
    places: [{ id: "parent1", text: "مكان", link: DEAD_LINK }, { id: "parent2", text: "فرع", link: PLACE_LINK }],
    reviews: [{ id: "review1", parent_id: "parent1", text: "ممتاز" }, { id: "review2", parent_id: "parent2", text: "جيد" }],
  };
  const { sheets, csv } = await filesOf(delivery, input);
  const child = sheets[1];
  expect.soft(child.getCell("B2").text).toBe(NOT_AVAILABLE_AR);
  expect.soft(child.getCell("B2").hyperlink).toBeUndefined();
  expect(child.getCell("B3").hyperlink).toBe(PLACE_LINK);
  expect.soft(csv).toContain(`"مكان","${NOT_AVAILABLE_AR}","ممتاز"`);
  expect(csv).toContain(`"فرع","${PLACE_LINK}","جيد"`);
  const live = liveSheets(delivery, input).find((sheet) => sheet.stageKey === "reviews")!;
  expect(live.rows.map((row) => row.cells[1].v)).toEqual([NOT_AVAILABLE_AR, PLACE_LINK]);
});

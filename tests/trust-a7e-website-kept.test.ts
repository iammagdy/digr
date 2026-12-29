import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { buildMissionFiles } from "../agent/src/workbook";
import { buildLiveSnapshot } from "../agent/src/stage2/liveSnapshot";
import type { PricedPlan, PricedStage } from "../src/lib/agentMission/plan";

const HOMEPAGES = ["https://alpha-company.example/", "https://beta-studio.example/"];
const rows = HOMEPAGES.map((homepage, index) => ({
  id: `company-${index + 1}`,
  text: `شركة ${index + 1}`,
  link: homepage,
  website: homepage,
}));

function makePlan(columns: PricedStage["columns"]): PricedPlan {
  const stage: PricedStage = {
    key: "places",
    title_ar: "الشركات",
    parent_key: null,
    deliver: true,
    endpoint_id: "fixture.places",
    expected_rows: rows.length,
    planned_rows: rows.length,
    columns,
    sample_rows: [],
    measured_by: [],
    measured_from_calls: [],
    measured_cost_per_row_usd: 0,
  };
  return {
    summary_ar: "قائمة بالشركات",
    stages: [stage],
    price: {
      deliveredRows: rows.length,
      totalCostUsd: 0,
      costPerFinalRowUsd: 0,
      unitPricePoints: 1,
      reservePoints: rows.length,
      maxChargePoints: rows.length,
      overCap: false,
    },
  };
}

async function renderOutputs(columns: PricedStage["columns"]) {
  const plan = makePlan(columns);
  const { xlsx, csv } = await buildMissionFiles(plan, { places: rows }, undefined, undefined, { markMissingCells: true });
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(xlsx as never);
  const sheet = workbook.worksheets[0];
  const live = buildLiveSnapshot({
    plan,
    missionId: "msn_a7e_website_kept",
    status: "done",
    nowMs: 0,
    snap: {
      acceptedRows: (key) => (key === "places" ? rows : []),
      stage: () => { throw new Error("No replies stage in this fixture"); },
      lastSeq: 1,
    },
  }).sheets[0];
  return { sheet, csv, live };
}

function expectEveryHomepageInAllThreeOutputs(
  outputs: Awaited<ReturnType<typeof renderOutputs>>,
) {
  const { sheet, csv, live } = outputs;
  for (const [index, homepage] of HOMEPAGES.entries()) {
    const excelRow = sheet.getRow(index + 2);
    const cellValues: string[] = [];
    excelRow.eachCell((cell) => {
      cellValues.push(cell.text);
      if (cell.hyperlink) cellValues.push(cell.hyperlink);
    });
    expect(cellValues, `XLSX row ${index + 1}`).toContain(homepage);
    expect(csv, `CSV row ${index + 1}`).toContain(`"${homepage}"`);
    expect(live.rows[index].cells.map((cell) => cell.v), `live row ${index + 1}`).toContain(homepage);
  }
}

describe("A7e: bare company homepages stay visible across workbook and live outputs", () => {
  it("a: keeps bare company homepages when columns are text and link only", async () => {
    const outputs = await renderOutputs([
      { key: "text", title_ar: "الاسم" },
      { key: "link", title_ar: "الرابط" },
    ]);
    expectEveryHomepageInAllThreeOutputs(outputs);
  });

  it("b: keeps bare company homepages when link and website share the «الرابط» heading", async () => {
    const outputs = await renderOutputs([
      { key: "link", title_ar: "الرابط" },
      { key: "website", title_ar: "الرابط" },
    ]);
    expectEveryHomepageInAllThreeOutputs(outputs);
  });

  it.each([
    { order: "link then website", reversed: false },
    { order: "website then link", reversed: true },
  ])("c: keeps bare company homepages when website is headed «الموقع الإلكتروني» ($order)", async ({ reversed }) => {
    const columns: PricedStage["columns"] = [
      { key: "link", title_ar: "الرابط" },
      { key: "website", title_ar: "الموقع الإلكتروني" },
    ];
    const outputs = await renderOutputs(reversed ? [...columns].reverse() : columns);
    expectEveryHomepageInAllThreeOutputs(outputs);
  });
});

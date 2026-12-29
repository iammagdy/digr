import ExcelJS from "exceljs";
import { expect, it } from "vitest";
import { buildMissionFiles } from "../agent/src/workbook";
import type { PricedStage } from "../src/lib/agentMission/plan";
import { PHONE_MAY_BE_INCOMPLETE_AR } from "../src/lib/phoneDisplay";
import { planOf } from "./helpers/routeCardFixtures";

it("marks only the incomplete phone in the XLSX and preserves the values in XLSX and CSV", async () => {
  const short = "+20 02 5087419";
  const complete = "+20 02 25087419";
  const columns: PricedStage["columns"] = [
    { key: "phone", title_ar: "رقم الهاتف", kind: "phone" },
    { key: "detail", title_ar: "ملاحظة" },
  ];
  const plan = planOf({ columns });
  const result = await buildMissionFiles(plan, { companies: [
    { id: "company-1", phone: short, detail: short },
    { id: "company-2", phone: complete, detail: "بيانات إضافية" },
    { id: "company-3", phone: "", detail: "بدون هاتف" },
  ] });
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(result.xlsx as never);
  const [sheet] = workbook.worksheets;
  expect(sheet.getCell("A2").text).toBe(short);
  expect(sheet.getCell("A3").text).toBe(complete);
  expect(result.csv).toContain(short);
  expect(result.csv).not.toContain(PHONE_MAY_BE_INCOMPLETE_AR);
  expect(sheet.getCell("B2").note).toBeUndefined();
  expect(sheet.getCell("A3").note).toBeUndefined();
  expect(sheet.getCell("A4").note).toBeUndefined();
  expect(sheet.getCell("A2").note).toBe(PHONE_MAY_BE_INCOMPLETE_AR);
});

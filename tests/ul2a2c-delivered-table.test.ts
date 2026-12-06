import { SUMMARY_SHEET_AR } from "../src/lib/modelPlanner/missionWorkbook";
import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { deliveredShapedXlsx, readDeliveredTable } from "../src/lib/agentMission/deliveredTable";

describe("P6 / T6: deliveredShapedXlsx dynamic column width (S7)", () => {
  it("clamps width to [12, 48] from max(headerLength, p90 value length) + 2, and uses 32 for URL-form columns", async () => {
    const wb = new ExcelJS.Workbook();
    wb.addWorksheet(SUMMARY_SHEET_AR);
    const ws = wb.addWorksheet("Data");
    ws.addRow(["قصير", "الموقع", "وصف تفصيلي طويل جدا"]);
    for (let i = 0; i < 10; i++) {
      ws.addRow(["ن", `https://site${i}.example/path`, "ك".repeat(60)]);
    }
    const buf = Buffer.from(await wb.xlsx.writeBuffer());
    const table = await readDeliveredTable(buf);
    if ("error" in table) throw new Error("read failed");

    const shaped = await deliveredShapedXlsx(table, { version: 1, columns: ["col_1", "col_2", "col_3"] });
    const out = new ExcelJS.Workbook();
    await out.xlsx.load(shaped as unknown as ArrayBuffer);
    const sheet = out.worksheets[0];

    expect(sheet.columns[0]!.width).toBe(12); // max(4, 1) + 2 = 6 -> clamped to 12
    expect(sheet.columns[1]!.width).toBe(32); // URL-form column -> 32
    expect(sheet.columns[2]!.width).toBe(48); // max(21, 60) + 2 = 62 -> clamped to 48
  });

  it("sets mid-range width accurately (not hardcoded 18)", async () => {
    const wb = new ExcelJS.Workbook();
    wb.addWorksheet(SUMMARY_SHEET_AR);
    const ws = wb.addWorksheet("Data");
    ws.addRow(["المدينة"]);
    for (let i = 0; i < 10; i++) {
      ws.addRow(["الإسكندرية الجديدة ٢٣"]); // 21 chars -> 21 + 2 = 23
    }
    const buf = Buffer.from(await wb.xlsx.writeBuffer());
    const table = await readDeliveredTable(buf);
    if ("error" in table) throw new Error("read failed");

    const shaped = await deliveredShapedXlsx(table, { version: 1, columns: ["col_1"] });
    const out = new ExcelJS.Workbook();
    await out.xlsx.load(shaped as unknown as ArrayBuffer);
    expect(out.worksheets[0].columns[0]!.width).toBe(23);
  });
});

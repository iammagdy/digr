import type ExcelJS from "exceljs";
import { SUMMARY_SHEET_AR } from "../modelPlanner/missionWorkbook";

/**
 * WHICH SHEETS OF A DELIVERED WORKBOOK ARE DATA (D-0499: the customer's Excel holds data only). A workbook delivered before this change has the summary sheet «ملخص المهمة» FIRST and every data sheet after it; a workbook delivered after it has data sheets only.
 * The data sheets never carry the summary's name (the builder reserves it), so the first sheet's NAME tells the two shapes apart: no word list, no position guess. Every reader of a delivered workbook (the settlement's count, the billing read-back, the CSV export, the table reader)
 * takes its data sheets from here. Pure: no I/O.
 */
export const hasSummarySheet = (wb: Pick<ExcelJS.Workbook, "worksheets">): boolean => wb.worksheets[0]?.name === SUMMARY_SHEET_AR;
export const summarySheetOf = (wb: Pick<ExcelJS.Workbook, "worksheets">): ExcelJS.Worksheet | null => (hasSummarySheet(wb) ? wb.worksheets[0] : null);
export const dataSheetsOf = (wb: Pick<ExcelJS.Workbook, "worksheets">): ExcelJS.Worksheet[] => (hasSummarySheet(wb) ? wb.worksheets.slice(1) : [...wb.worksheets]);

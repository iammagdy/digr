import { buildMissionFiles } from "../../agent/src/workbook";

/**
 * D-0499: the customer's Excel holds DATA ONLY. This is `buildMissionFiles` for the many tests written before it, which read the summary sheet «ملخص المهمة» (the counts, the methodology section, the limits) or count the data sheets after it: it keeps the summary sheet in the workbook
 * (the OLDER shape, the one a delivery before the change still has), so those tests go on checking what they checked. The data sheets are cell for cell the same in both shapes (tests/dt-20261206-excel-data-only.test.ts pins that). Tests of the NEW shape call `buildMissionFiles` itself.
 */
export const buildMissionFilesWithSummary: typeof buildMissionFiles = (plan, rows, facts, mailboxes, options = {}) => buildMissionFiles(plan, rows, facts, mailboxes, { ...options, keepSummarySheet: true });

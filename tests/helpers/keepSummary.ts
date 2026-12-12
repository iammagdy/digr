import type * as Workbook from "../../agent/src/workbook";

/**
 * D-0499: the customer's Excel holds DATA ONLY, so a mission that runs end to end now delivers a workbook with no summary sheet. Many older tests drive a whole mission and then read the SUMMARY sheet (the counts, the notes, the limits) or count the data sheets after it. They test what the builder writes, not the shape of the delivered file: mocking `buildMissionFiles` through this keeps the summary sheet in the delivered workbook (the OLDER shape) so they go on checking exactly what they checked. The data-only shape of a delivered file is pinned by tests/dt-20261206-excel-data-only.test.ts.
 * Use: `vi.mock("../agent/src/workbook", async (orig) => (await import("./helpers/keepSummary")).keepSummaryModule(await orig<typeof import("../agent/src/workbook")>()));`
 */
export function keepSummaryModule(real: typeof Workbook): typeof Workbook {
  return { ...real, buildMissionFiles: ((plan, rows, facts, mailboxes, options = {}) => real.buildMissionFiles(plan, rows, facts, mailboxes, { ...options, keepSummarySheet: true })) as typeof real.buildMissionFiles };
}

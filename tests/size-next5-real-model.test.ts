import fs from "fs";
import path from "path";
import { describe, expect, it } from "vitest";
import { understandRequest } from "../agent/src/llmPlanner/planner";
import { anthropicPlannerModel } from "../agent/src/llmPlanner/model";
import { LLM_PLANNER_MODEL } from "../agent/src/llmPlanner/run";
import { loadTregCatalog } from "../src/lib/treg/catalog";

/**
 * DT-20261203-size-next5 (D-0419): the REAL planning model reads the company count 5/5 (understanding only; no provider call). Skipped without ANTHROPIC_API_KEY.
 * A closed count question is safe (counted «ask»); a proven WRONG count fails the row.
 */
const FIXTURES = path.join(__dirname, "fixtures/size-next5-requests.json");

describe("NEXT5 real-model company count (5/5)", () => {
  const itLive = process.env.ANTHROPIC_API_KEY ? it : it.skip;
  itLive("every row: the proven count is the customer's, never the employee limit", async () => {
    const data = JSON.parse(fs.readFileSync(FIXTURES, "utf8")) as { requests: Array<{ id: string; words: string[]; answers: string[]; sizeConditions: Array<{ key: string; said?: string }>; expect: number | null }> };
    const model = anthropicPlannerModel(process.env.ANTHROPIC_API_KEY!, process.env.LLM_PLANNER_MODEL || LLM_PLANNER_MODEL);
    const catalog = loadTregCatalog();
    const wrong: string[] = [];
    for (const row of data.requests) {
      const tally = { ok: 0, ask: 0, wrong: 0 };
      for (let loop = 1; loop <= 5; loop += 1) {
        const got = await understandRequest(
          { words: row.words, proofWords: row.words, request: row.words[0], answers: row.answers, sizeConditions: row.sizeConditions, ...(row.answers.length ? { answer: row.answers[row.answers.length - 1] } : {}) },
          { model, catalog, access: { isAdmin: false, verifiedBusiness: false }, today: "2026-12-03" },
        );
        const u = got.ok ? got.value : (got as { understanding?: any }).understanding;
        if (!u) { tally.wrong += 1; continue; }
        if (u.company_count_question === true) { tally.ask += 1; continue; }
        const n = u.companies_count ?? null;
        if (row.expect === null ? n === null : n === row.expect) tally.ok += 1;
        else if (row.expect !== null && n === null) tally.ask += 1; // no proven count: the default route, reported
        else tally.wrong += 1;
      }
      console.log(`NEXT5-REPLAY ${row.id} ok=${tally.ok}/5 ask=${tally.ask}/5 wrong=${tally.wrong}/5`);
      if (tally.wrong > 0) wrong.push(row.id);
    }
    expect(wrong).toEqual([]);
  }, 1_800_000);
});

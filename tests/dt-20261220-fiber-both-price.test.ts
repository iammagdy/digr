import { afterEach, describe, expect, it, vi } from "vitest";

import { createGateway, type Gateway } from "../agent/src/gateway";
import { describeForModel } from "../agent/src/llmPlanner/catalogView";
import { createMemoryStore, newMission } from "../agent/src/memoryStore";
import { createJobCallBudget } from "../src/lib/server/callBudget";
import { loadTregCatalog } from "../src/lib/treg/catalog";
import { DECLARED_INPUT_ENUMS, declaredEnumViolation, declaredInputNoteOf, readDeclaredInputEnums } from "../src/lib/treg/inputEnums";
import { executeTregCall, type TregCallOptions } from "../src/functions/shared/tregClient";
import { fakeRecorder, NOT_ADMIN, tregResult, USER_ID } from "./helpers/agentHarness";

/**
 * DT-20261220-fiber-both-price (Tier A). The fiber-ai github→linkedin trigger is priced at ONE rate: 0.10 USD a person (linkedin, 5 credits). TREG bills
 * outputType "both" at 8 credits (0.16 USD) and "email" at 3, so a call with "both" spends more than the endpoint is priced at. The fix narrows the input to
 * the value the price covers (data/treg/endpoint_metadata_overlay.json `input_overrides`) and refuses any other value on every path before any money moves.
 * The id is named ONLY as a test pin of the data (the code reads no name).
 */
const FIBER = "fiber-ai.people.github.to_linkedin.trigger";
const OTHER = "hunter.companies.emails"; // an endpoint with no declared narrowing
const catalog = loadTregCatalog();
const PEOPLE = [{ githubUsername: "octocat" }];

const CLIENT = { from: () => ({ insert: async () => ({ error: null }), update: () => ({ eq: async () => ({}) }), select: () => ({ eq: () => ({ gte: () => ({ lt: async () => ({ data: [], error: null }) }) }) }) }) };
function rig() {
  const store = createMemoryStore();
  store.missions.set("m1", newMission({ id: "m1", user_id: USER_ID, request_text: "x", status: "executing", job_id: "j1" }));
  const rec = fakeRecorder({ dailyCapUsd: 100 });
  const seen: TregCallOptions[] = [];
  const call = vi.fn(async (opts: TregCallOptions) => { seen.push(opts); return tregResult([{ name: "A" }], 0.001); });
  const budget = createJobCallBudget({ ceilingUsd: 5, spentUsd: 0 });
  const budgetReserve = vi.spyOn(budget, "reserve");
  const recorderReserve = vi.spyOn(rec.recorder, "reserve");
  const gateway = createGateway({ store, client: CLIENT, missionId: "m1", userId: USER_ID, jobId: "j1", phase: "execution", access: { ...NOT_ADMIN, verifiedBusiness: true }, catalog, budget, recorder: rec.recorder, commit: rec.commit, call, defaultPurpose: "t", counter: { seq: 0 } });
  return { gateway, seen, call, store, rec, budgetReserve, recorderReserve };
}
const refusedOf = (res: Awaited<ReturnType<Gateway["tregCall"]>>) => ("refused" in res ? res.refused : null);

describe("the data: outputType is narrowed to the value the price covers", () => {
  it("the catalog shows only linkedin, with a note that says why; the price itself is unchanged (0.10 USD a record)", () => {
    const e = catalog.byId.get(FIBER)!;
    // The narrowed enum comes from the overlay's input_overrides
    const narrowedEnum = DECLARED_INPUT_ENUMS[FIBER]?.outputType;
    expect(narrowedEnum).toEqual(["linkedin"]);
    // The top-level overlay note explains why email is excluded
    const fs = require("fs");
    const overlay = JSON.parse(fs.readFileSync("data/treg/endpoint_metadata_overlay.json", "utf-8"));
    const topLevelNote = overlay["fiber-ai.people.github.to_linkedin.trigger"]?.note;
    expect(topLevelNote).toMatch(/Email is not returned/);
    expect(e.cost).toMatchObject({ unit: "record", usd: 0.1 });
    // The raw catalog still has the original enum; overlay narrows it
    expect(DECLARED_INPUT_ENUMS[FIBER]).toEqual({ outputType: ["linkedin"] });
  });
  it("the planning model is shown the narrowed values (catalogView describeForModel)", () => {
    const view = describeForModel(catalog.byId.get(FIBER)!, catalog) as { inputs: Array<{ name: string; enum?: unknown[] }> };
    expect(view.inputs.find((i) => i.name === "outputType")!.enum).toEqual(["linkedin"]);
  });
});

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { runScript, scriptR6, scriptR9, type Recorded } from "./fixtures/dt-20261213-reviews-few/harness";

/**
 * DT-20261213-reviews-few (3.5): the two goldens were recorded on main f01a6146 with NO planner edit (first commit of PR-2). They stay green on the final head:
 * R6 = a top-level search with a topic and no lookup, R9 = a lookup with no condition (item_conditions null). Customer plan parity is compared apart from the call and cost metadata.
 */
const dir = new URL("./fixtures/dt-20261213-reviews-few/", import.meta.url);
const shape = (r: Recorded) => ({ result: r.result, calls: r.calls.filter((c) => c.tool !== "item_conditions") });
/** the plan the customer sees, apart from cost metadata */
const customerPlan = (r: Recorded) => { const { costUsd: _c, ...rest } = r.result as unknown as Record<string, unknown>; return JSON.parse(JSON.stringify(rest)); };
const record = process.env.RECORD_GOLDEN === "1";

describe("goldens recorded on f01a6146", () => {
  for (const [name, file, script] of [["R6 top-level search with a topic", "golden-f.json", scriptR6], ["R9 lookup with no condition", "golden-null.json", scriptR9]] as const) {
    it(`${name}: the whole result and every model call are byte for byte the recording`, async () => {
      const got = await runScript(script());
      const actual = JSON.parse(JSON.stringify({ result: customerPlan(got), calls: shape(got).calls }));
      if (record && !existsSync(new URL(file, dir))) writeFileSync(new URL(file, dir), JSON.stringify(actual, null, 1));
      const golden = JSON.parse(readFileSync(new URL(file, dir), "utf8"));
      expect(["plan", "question"]).toContain(golden.result.kind);
      expect(actual).toEqual(golden);
    });
  }
  it("R6 never calls item_conditions (no lookup child)", async () => {
    expect((await runScript(scriptR6())).calls.some((c) => c.tool === "item_conditions")).toBe(false);
  });
});

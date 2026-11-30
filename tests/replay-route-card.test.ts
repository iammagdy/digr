import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { anthropicPlannerModel } from "../agent/src/llmPlanner/model";
import { LLM_PLANNER_MODEL } from "../agent/src/llmPlanner/run";
import { CAPS, admittedModelFetch, newLedger } from "../scripts/capabilities/replay-funded-planning";
import { ROUTE_CARD_CAPS, runRouteCardCampaign, runRouteCardCli } from "../scripts/capabilities/replay-route-card";

/** THE ROUTE/CARD REPLAY HARNESS ITSELF, offline: a fake model API answers by the schema the production adapter asked for; nothing leaves the process. */
const KEY = "sk-test-NEVER-WRITTEN-0123456789";
function fakeApi(usage = { input_tokens: 900, output_tokens: 100 }) {
  return async (url: string, init: RequestInit) => {
    if (url.endsWith("/count_tokens")) return new Response(JSON.stringify({ input_tokens: 1000 }));
    const body = JSON.parse(String(init.body)) as { messages: Array<{ content: string }>; output_config?: { format?: { schema?: { properties?: Record<string, unknown> } } } };
    const keys = Object.keys(body.output_config?.format?.schema?.properties ?? {});
    const user = JSON.stringify(body.messages);
    const company = /شركة برمجيات/.test(user);
    const answer = keys.includes("kind")
      ? { kind: company ? ["company", "business"] : ["restaurant", "business"], conditions: [{ name: "industry", synonyms: ["sector"] }, { name: "location", synonyms: ["country", "city"] }] }
      : keys.includes("choice")
        ? { choice: company ? "A" : "current", why: "x", understanding_ar: company ? "قائمة بخمس وعشرين شركة برمجيات في مصر." : "", assumptions_ar: [] }
        : { conditions: /ـ٢٠٠ موظف/.test(user) ? [{ quote: "من ٥١ لـ٢٠٠ موظف", column: "employees", kind: "between", min: 51, max: 200 }] : [], claim_lines: [2] };
    return new Response(JSON.stringify({ content: [{ type: "text", text: JSON.stringify(answer) }], stop_reason: "end_turn", usage }), { status: 200 });
  };
}
const modelOf = (ledger = newLedger(), usage?: { input_tokens: number; output_tokens: number }) => anthropicPlannerModel(KEY, LLM_PLANNER_MODEL, { fetchFn: admittedModelFetch(fakeApi(usage) as never, ledger) as never });

describe("the route/card replay harness", () => {
  it("R1 every probe passes against a model that decides as the oracle expects; the results file holds no key; the cheapest-first order puts the must-pass probes first", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "rcr-"));
    const ledger = newLedger();
    const { records, stoppedAt } = await runRouteCardCampaign(dir, modelOf(ledger), ledger);
    expect(stoppedAt).toBeNull();
    expect(records.filter((r) => !r.pass).map((r) => `${r.id}: ${r.detail}`)).toEqual([]);
    expect(records.length).toBe(17);
    expect(records.slice(0, 6).map((r) => r.id).sort()).toEqual(["RA1", "RA2", "RA3", "RA4", "RA5", "RC1"]);
    const file = path.join(dir, "route-card-results.json");
    expect(existsSync(file)).toBe(true);
    expect(readFileSync(file, "utf8")).not.toContain(KEY);
  });

  it("R1b maxPriority 1 runs only the 6 pre-code probes; 2 adds RC2, RD1–2, RJ1, RS1, AA1–3 and AC1", async () => {
    const ledger = newLedger();
    const { records } = await runRouteCardCampaign(mkdtempSync(path.join(os.tmpdir(), "rcr-")), modelOf(ledger), ledger, undefined, 1);
    expect(records.map((r) => r.id).sort()).toEqual(["RA1", "RA2", "RA3", "RA4", "RA5", "RC1"]);
    const l2 = newLedger();
    const two = await runRouteCardCampaign(mkdtempSync(path.join(os.tmpdir(), "rcr-")), modelOf(l2), l2, undefined, 2);
    expect(two.records.map((r) => r.id).sort()).toEqual(["AA1", "AA2", "AA3", "AC1", "RA1", "RA2", "RA3", "RA4", "RA5", "RC1", "RC2", "RD1", "RD2", "RJ1", "RS1"]);
  });

  it("R2 a model that decides wrongly FAILS the probe (the oracle is not vacuous): «offered» for everything fails the map counters; «current» for everything fails the company request", async () => {
    const wrong = (choice: string) => async (url: string, init: RequestInit) => {
      if (url.endsWith("/count_tokens")) return new Response(JSON.stringify({ input_tokens: 1000 }));
      const keys = Object.keys((JSON.parse(String(init.body)) as any).output_config?.format?.schema?.properties ?? {});
      const answer = keys.includes("kind") ? { kind: ["company", "business"], conditions: [{ name: "industry", synonyms: ["sector"] }, { name: "location", synonyms: ["country"] }] } : keys.includes("choice") ? { choice, why: "x", understanding_ar: "قائمة بشركات في مصر.", assumptions_ar: [] } : { conditions: [], claim_lines: [] };
      return new Response(JSON.stringify({ content: [{ type: "text", text: JSON.stringify(answer) }], stop_reason: "end_turn", usage: { input_tokens: 900, output_tokens: 100 } }), { status: 200 });
    };
    for (const [choice, failing] of [["A", ["RC1", "RC2", "RD1", "RD2", "RE1", "RJ1", "RS1"]], ["B", ["RA1", "RA2", "RA3", "RA4", "RA5", "RC1", "RC2", "RD1", "RD2", "RE1", "RJ1", "RS1"]], ["current", ["RA1", "RA2", "RA3", "RA4", "RA5"]]] as const) {
      const ledger = newLedger();
      const model = anthropicPlannerModel(KEY, LLM_PLANNER_MODEL, { fetchFn: admittedModelFetch(wrong(choice) as never, ledger) as never });
      const { records } = await runRouteCardCampaign(mkdtempSync(path.join(os.tmpdir(), "rcr-")), model, ledger);
      expect(records.filter((r) => r.id.startsWith("R") && !r.pass).map((r) => r.id).sort()).toEqual([...failing].sort());
      expect(records.filter((r) => r.id.startsWith("AA") && r.pass)).toEqual([]);
    }
  });

  it("R3 the campaign stops at its own allowance (not the funded replay's): a model that reports a large usage ends the campaign before the cap", async () => {
    Object.assign(CAPS, ROUTE_CARD_CAPS);
    const ledger = newLedger();
    const { records, stoppedAt } = await runRouteCardCampaign(mkdtempSync(path.join(os.tmpdir(), "rcr-")), modelOf(ledger, { input_tokens: 60_000, output_tokens: 3_000 }), ledger);
    expect(stoppedAt).not.toBeNull();
    expect(records.length).toBeLessThan(15);
    expect(ledger.campaignActualUsd).toBeLessThanOrEqual(ROUTE_CARD_CAPS.campaignUsd);
  });

  it("R4 the CLI refuses without the opt-in and the replay-only key, in CI and in a deployed shell; ANTHROPIC_API_KEY is never used", async () => {
    const lines: string[] = [];
    const never = () => { throw new Error("transport captured"); };
    expect(await runRouteCardCli(["node", "x", "/tmp/o"], {}, never as never, (l) => lines.push(l))).toBe(3);
    expect(await runRouteCardCli(["node", "x", "/tmp/o"], { REPLAY_LIVE: "1", ANTHROPIC_API_KEY: "sk-x" }, never as never, (l) => lines.push(l))).toBe(3);
    expect(await runRouteCardCli(["node", "x", "/tmp/o"], { REPLAY_LIVE: "1", REPLAY_ANTHROPIC_API_KEY: KEY, CI: "true" }, never as never, (l) => lines.push(l))).toBe(3);
    expect(lines.join("\n")).not.toContain(KEY);
  });
});

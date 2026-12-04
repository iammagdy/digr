import { describe, expect, it } from "vitest";
import { checkCustomerText } from "../src/lib/agentMission/text";
import type { ToolSpec } from "../agent/src/tools";
import type { MissionEventInput } from "../agent/src/types";
import { SOURCE_TOOL_ROLE, newSourceProgressState, readLineAr, searchLineAr, withSourceProgress } from "../agent/src/discoveryProgress";

/**
 * DT-20261204-mission-progress-2, item 1. The planning run that searches the sources and reads samples with tools (~2 minutes, ~30 model turns) wrote no customer line unless the
 * model happened to call `report_progress` (live msn_c84f5e02b02d9c52484d: nothing for 2 minutes). Now code writes ONE honest line after each source tool call that worked.
 */
const tool = (name: string, result: Record<string, unknown>): ToolSpec => ({ name, description: "", params: {}, phases: ["planning"], handler: async () => result });

describe("the wrapper (unit)", () => {
  const run = async (tools: ToolSpec[], calls: string[], stagesTotal?: number) => {
    const events: MissionEventInput[] = [];
    const wrapped = withSourceProgress(tools, { addEvent: async (e) => { events.push(e); }, state: newSourceProgressState(), ...(stagesTotal ? { stagesTotal } : {}) });
    for (const name of calls) await wrapped.find((t) => t.name === name)!.handler({});
    return events;
  };
  const tools = [tool("catalog_search", { ok: true }), tool("describe_endpoint", { ok: true }), tool("treg_call", { ok: true }), tool("web_scrape", { ok: false, error: "refused" }), tool("run_code", { ok: true }), tool("report_progress", { ok: true }), tool("propose_plan", { ok: true })];

  it("a search that worked writes «الفحص N» with {sources:N}; a read that worked writes «القراءة N» with {samples:N, stages:S}", async () => {
    const events = await run(tools, ["catalog_search", "describe_endpoint", "treg_call", "treg_call"], 3);
    expect(events).toEqual([
      { kind: "progress", message_ar: "نفحص المصادر المتاحة لطلبك · الفحص ١", counts: { sources: 1, live_line: 1 } },
      { kind: "progress", message_ar: "نفحص المصادر المتاحة لطلبك · الفحص ٢", counts: { sources: 2, live_line: 1 } },
      { kind: "progress", message_ar: "نجرّب قراءة عينة من المصدر · القراءة ١", counts: { samples: 1, stages: 3, live_line: 1 } },
      { kind: "progress", message_ar: "نجرّب قراءة عينة من المصدر · القراءة ٢", counts: { samples: 2, stages: 3, live_line: 1 } },
    ]);
  });
  it("COUNTER: a call that failed (ok:false), and every tool that is not a source tool, write nothing", async () => {
    expect(await run(tools, ["web_scrape", "run_code", "report_progress", "propose_plan"])).toEqual([]);
  });
  it("COUNTER: the result of the call is returned unchanged, and a progress write that throws never fails the call", async () => {
    const wrapped = withSourceProgress([tool("treg_call", { ok: true, call_id: "call_0001" })], { addEvent: async () => { throw new Error("db down"); }, state: newSourceProgressState() });
    await expect(wrapped[0].handler({})).resolves.toEqual({ ok: true, call_id: "call_0001" });
  });
  it("COUNTER: without a known stage total the read line carries {samples} only (no stages:0)", async () => {
    const events = await run(tools, ["treg_call"]);
    expect(events[0].counts).toEqual({ samples: 1, live_line: 1 });
  });
  it("the two sentences pass the customer-text check, are Arabic with Arabic-Indic digits, and name no source", () => {
    for (const line of [searchLineAr(12), readLineAr(7)]) {
      expect(checkCustomerText(line).issues).toEqual([]);
      expect(line).not.toMatch(/[A-Za-z0-9]/);
    }
  });
  it("only source tools are in the role table (a new tool writes nothing until it is listed)", () => {
    expect(Object.keys(SOURCE_TOOL_ROLE).sort()).toEqual(["catalog_search", "describe_endpoint", "parse_page", "people_search", "treg_call", "web_scrape", "web_search"]);
  });
});


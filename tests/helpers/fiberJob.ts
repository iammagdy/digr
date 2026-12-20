/**
 * O-GH-LIST: a fake TREG transport that follows the Fiber GitHub -> LinkedIn job contract
 * (data/treg/endpoint_metadata_overlay.json async_config): the trigger answers {output:{githubAgentRunId}}
 * with its charge header; the free poll answers {output:{status:"DONE", data, hasMore:false}} with header 0.
 * Plus a virtual job clock, so a test never waits the real poll interval.
 */
import type { TregCallOptions, TregCallResult } from "../../src/functions/shared/tregClient";
import type { JobClock } from "../../agent/src/tregJob";
import { tregResult } from "./agentHarness";

export const FIBER_TRIGGER = "fiber-ai.people.github.to_linkedin.trigger";
export const FIBER_POLL = "fiber-ai.people.github.to_linkedin.poll";

type Person = { githubUsername?: string };
export interface FiberJobFakeOptions {
  /** rows the DONE poll returns for the people the trigger got (default: one linkedin row per person) */
  rowsOf?: (people: Person[]) => unknown[];
  /** the trigger's charge header in USD for n people (default 0.1 x n) */
  chargeUsdOf?: (n: number) => number;
}

export function fiberJobFake(opts: FiberJobFakeOptions = {}) {
  const rowsOf = opts.rowsOf ?? ((people: Person[]) => people.map((p) => ({ github: p.githubUsername, linkedin: `https://linkedin.com/in/${p.githubUsername}` })));
  const chargeUsdOf = opts.chargeUsdOf ?? ((n: number) => 0.1 * n);
  const runs = new Map<string, Person[]>();
  let t = 1_800_000_000_000;
  const clock: JobClock = { now: () => t, sleep: async (ms) => { t += ms; } };
  const call = async (o: TregCallOptions): Promise<TregCallResult> => {
    const params = (o.params ?? {}) as Record<string, unknown>;
    if (o.endpointId === FIBER_POLL) {
      const people = runs.get(String(params.githubAgentRunId)) ?? [];
      return tregResult({ output: { status: "DONE", data: rowsOf(people), hasMore: false } }, 0);
    }
    const people = Array.isArray(params.people) ? (params.people as Person[]) : [];
    const runId = `run_${runs.size + 1}`;
    runs.set(runId, people);
    return tregResult({ output: { githubAgentRunId: runId } }, chargeUsdOf(people.length));
  };
  return { call, clock, triggers: (calls: Array<[TregCallOptions, ...unknown[]]>) => calls.filter((c) => c[0].endpointId === FIBER_TRIGGER).map((c) => c[0]) };
}

import { afterEach, describe, expect, it, vi } from "vitest";
import { modelRequestBound } from "../src/lib/server/spendGate/modelBound";
import { TRIAL_DAY_DONE_AR } from "../src/lib/trialText";
import { withTrialClients } from "../agent/src/runMission";
import { createWorkerSpendGate } from "../agent/src/spendGateWiring";
import { fakeModelApi, pairedSends, runTrialPlanning, trialWorld, PLANNER_MODEL_NAME } from "./helpers/trialWorker";
import { USER_ID } from "./helpers/agentHarness";

/**
 * DT-20261213 PLAN D-0612 test 5 (worker part, PR-B3): every paid call of a trial mission's planning run is reserved in the database BEFORE it is
 * sent and settled after it; a refused reserve sends nothing; a paying mission is untouched (no trial rpc, the same bytes on the wire).
 */
afterEach(() => vi.unstubAllEnvs());

describe("test 5: a trial planning run reserves before every send and settles after it", () => {
  it("enforce: the run reaches plan_ready through trial_publish_plan_atomic, each model and provider send between its reserve and its settle", async () => {
    const r = await runTrialPlanning();
    expect(r.mission.status, String(r.mission.summary_ar ?? r.mission.error ?? "")).toBe("plan_ready");
    const paired = pairedSends(r.log);
    expect(paired.sends).toBeGreaterThanOrEqual(4); // understand + tool choice + field map + the provider sample
    expect(r.log.filter((l) => l === "send:provider").length).toBeGreaterThanOrEqual(1);
    expect(paired.unreserved).toEqual([]);
    expect(paired.unsettled).toEqual([]);
    expect(r.openCalls()).toEqual([]);
    expect(r.of("trial_admit_atomic").map((c) => c.args.p_phase)).toEqual(["plan"]);
    expect(r.of("trial_publish_plan_atomic")).toHaveLength(1);
    expect((r.of("trial_publish_plan_atomic")[0].args.p_patch as { status: string }).status).toBe("plan_ready");
    expect(r.of("trial_settle_atomic")).toHaveLength(1);
    // the mission's trial settle comes after its last paid call
    expect(r.log.indexOf("trial_settle")).toBeGreaterThan(r.log.map((l) => /^settle:/.test(l)).lastIndexOf(true));
    expect(r.driverRuns).toEqual([]);
  });

  it("each model reserve's bound covers the request it lets out (modelRequestBound of the body sent)", async () => {
    const r = await runTrialPlanning();
    const modelReserves = r.log.filter((l) => l.startsWith("reserve:model|")).map((l) => Number(l.split("|").pop()));
    expect(modelReserves.length).toBe(r.api.bodies.length);
    r.api.bodies.forEach((body, i) => {
      const parsed = JSON.parse(body) as { model: string };
      expect(parsed.model).toBe(PLANNER_MODEL_NAME);
      const bound = modelRequestBound(parsed, Buffer.byteLength(body, "utf8"), { maxOutputTokens: 8192 });
      expect(bound.ok).toBe(true);
      expect(modelReserves[i]).toBeGreaterThanOrEqual((bound as { usd: number }).usd - 1e-9);
    });
  });

  it("a refused reserve (account_day) sends nothing: the mission ends unserved with the day text, no price, no publish, no money call", async () => {
    const r = await runTrialPlanning({ refuseFrom: { n: 1, reason: "account_day" } });
    expect(r.log.filter((l) => l.startsWith("send:"))).toEqual([]);
    expect(r.api.bodies).toEqual([]);
    expect(r.call).not.toHaveBeenCalled();
    expect(r.mission.status).toBe("unserved");
    expect(r.mission.summary_ar).toBe(TRIAL_DAY_DONE_AR);
    expect(r.mission.plan ?? null).toBeNull();
    expect(r.of("trial_publish_plan_atomic")).toEqual([]);
    expect(r.money.calls).toEqual([]);
    expect(r.notices).toContain("unserved");
    expect(r.of("trial_settle_atomic")).toHaveLength(1);
  });

  it("a refusal in the middle of the run (the 3rd call) ends with the day text too; the calls before it were settled", async () => {
    const r = await runTrialPlanning({ refuseFrom: { n: 3, reason: "account_day" } });
    const paired = pairedSends(r.log);
    expect(paired.sends).toBe(2);
    expect(paired.unsettled).toEqual([]);
    expect(r.mission.status).toBe("unserved");
    expect(r.mission.summary_ar).toBe(TRIAL_DAY_DONE_AR);
    expect(r.of("trial_publish_plan_atomic")).toEqual([]);
    expect(r.events.some((e) => e.kind === "plan")).toBe(false);
  });

  it("a refused PROVIDER call (the 4th paid call: the TREG sample) sends nothing to TREG and ends with the day text, one result, one notice", async () => {
    const r = await runTrialPlanning({ refuseFrom: { n: 4, reason: "account_day" } });
    expect(r.log).toContain("refused:provider");
    expect(r.call).not.toHaveBeenCalled();
    expect(r.mission.status).toBe("unserved");
    expect(r.mission.summary_ar).toBe(TRIAL_DAY_DONE_AR);
    expect(r.events.filter((e) => e.kind === "result").map((e) => e.message_ar)).toEqual([TRIAL_DAY_DONE_AR]);
    expect(r.notices).toEqual(["unserved"]);
  });

  it("a paying mission: no trial rpc besides trial_account, and the model bodies are byte-identical to today's worker without any gate", async () => {
    const paying = await runTrialPlanning({ account: false });
    const today = await runTrialPlanning({ account: false, gate: false });
    expect(paying.mission.status).toBe("plan_ready");
    expect(today.mission.status).toBe("plan_ready");
    expect(paying.rpcs.map((c) => c.fn)).toEqual(["trial_account"]);
    expect(today.rpcs).toEqual([]);
    expect(paying.log.filter((l) => /^(reserve|settle|refused|admit|publish|trial_settle)/.test(l))).toEqual([]);
    // the paying run's planner is the ungated one (the same calls as without a gate)
    expect(paying.ungatedPlanner.mock.calls.length).toBe(today.ungatedPlanner.mock.calls.length);
    expect(paying.api.bodies).toEqual(today.api.bodies);
    expect(paying.mission.plan).toEqual(today.mission.plan);
  });

  it("with the env gate on (observe), a paying mission still skips the LLM planner (B2), a trial mission plans through its gated planner", async () => {
    const paying = await runTrialPlanning({ account: false, envMode: "observe" });
    expect(paying.ungatedPlanner).not.toHaveBeenCalled();
    expect(paying.api.bodies).toEqual([]);
    const trial = await runTrialPlanning({ envMode: "observe" });
    expect(trial.mission.status, String(trial.mission.summary_ar ?? "")).toBe("plan_ready");
    expect(trial.ungatedPlanner).not.toHaveBeenCalled();
    expect(pairedSends(trial.log).unreserved).toEqual([]);
  });

  it("trial_account fails: the mission is blocked, every call refused, nothing sent, never plan_ready", async () => {
    const r = await runTrialPlanning({ account: "error" });
    expect(r.log.filter((l) => l.startsWith("send:"))).toEqual([]);
    expect(r.call).not.toHaveBeenCalled();
    expect(r.mission.status).not.toBe("plan_ready");
    expect(r.of("trial_publish_plan_atomic")).toEqual([]);
  });

  it("R12: a trial mission whose deps carry no trial wiring never reaches the ungated planner, and is never priced", async () => {
    const r = await runTrialPlanning({ wiring: false });
    expect(r.ungatedPlanner).not.toHaveBeenCalled();
    expect(r.api.bodies).toEqual([]);
    expect(r.mission.status).not.toBe("plan_ready");
  });

  it("the chat model of a trial mission (withTrialClients) reserves before the send and settles after", async () => {
    const w = trialWorld();
    const api = fakeModelApi(w.log);
    const gate = createWorkerSpendGate({ mode: "off", gate: null, apiKey: "test-key", fetchFn: api.inner, trial: { client: w.trialClient } });
    await gate.admit({ id: "msn_chat", user_id: USER_ID, created_by: USER_ID, status: "planning" });
    const untouched = vi.fn();
    const deps = withTrialClients({ spendGate: gate, chatModel: untouched, log: () => undefined, trial: { client: w.trialClient, models: (f: never) => ({ plannerModel: api.planner(f), chatModel: api.chat(f) }) } } as never, "msn_chat");
    await deps.chatModel!({ system: "s", messages: [{ role: "user", content: "مرحبا" }], maxTokens: 200, timeoutMs: 5000 });
    expect(untouched).not.toHaveBeenCalled();
    const paired = pairedSends(w.log);
    expect(paired.sends).toBe(1);
    expect(paired.unreserved).toEqual([]);
    expect(paired.unsettled).toEqual([]);
  });

  it("a non-trial mission keeps the very same deps object (no wrapper on a paying run)", async () => {
    const w = trialWorld({ account: false });
    const gate = createWorkerSpendGate({ mode: "off", gate: null, apiKey: "test-key", fetchFn: fakeModelApi(w.log).inner, trial: { client: w.trialClient } });
    await gate.admit({ id: "msn_pay", user_id: USER_ID, created_by: USER_ID, status: "planning" });
    const deps = { spendGate: gate, log: () => undefined } as never;
    expect(withTrialClients(deps, "msn_pay")).toBe(deps);
  });
});

describe("CR-G2-B3 P0-1: the trial publish gets well-formed text, like the production store", () => {
  // the fake trial_publish_plan_atomic raises on a lone surrogate or a NUL, as the real jsonb parameter does (CR probe T12)
  for (const mode of ["enforce", "shadow"] as const) {
    it(`${mode}: provider rows with a lone surrogate and a NUL still reach plan_ready, in one publish, with no requeue`, async () => {
      const r = await runTrialPlanning({ mode, rowText: "\ud83d\u0000 tail" });
      expect(r.log).not.toContain("publish_rejected");
      expect(r.mission.status, String(r.mission.summary_ar ?? r.mission.error ?? "")).toBe("plan_ready");
      expect(r.of("trial_publish_plan_atomic")).toHaveLength(1);
      const sent = JSON.stringify(r.of("trial_publish_plan_atomic")[0].args.p_patch);
      expect(sent, "the provider text reached the patch, repaired").toContain("\ufffd tail");
      expect(r.of("trial_settle_atomic")).toHaveLength(1);
    });
  }
});

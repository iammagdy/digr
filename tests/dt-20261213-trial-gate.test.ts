import { afterEach, describe, expect, it, vi } from "vitest";
import { TRIAL_DAY_DONE_AR, TRIAL_PLANS_DONE_AR } from "../src/lib/trialText";
import { runTrialPlanning } from "./helpers/trialWorker";

/**
 * DT-20261213 PLAN D-0612 test 7 (engine part, PR-B3): the trial's plan admission and the plan publish. A refused admission ends the run before any
 * paid call; a `plans` refusal at publish shows no price; the mission's trial settle runs once per run, on every path; a paying mission never sees it.
 */
afterEach(() => vi.unstubAllEnvs());

const sends = (log: string[]) => log.filter((l) => l.startsWith("send:"));

describe("test 7: the plan admission of a trial mission", () => {
  for (const [reason, text] of [["plans", TRIAL_PLANS_DONE_AR], ["account_day", TRIAL_DAY_DONE_AR], ["pool_model", TRIAL_DAY_DONE_AR]] as const) {
    it(`admission refused (${reason}): unserved with the trial text, 0 model sends, 0 provider calls, no money, one result event, one notice`, async () => {
      const r = await runTrialPlanning({ admit: { ok: false, trial: true, reason } });
      expect(r.mission.status).toBe("unserved");
      expect(r.mission.summary_ar).toBe(text);
      expect(r.mission.plan ?? null).toBeNull();
      expect(sends(r.log)).toEqual([]);
      expect(r.of("trial_call_reserve_atomic")).toEqual([]);
      expect(r.call).not.toHaveBeenCalled();
      expect(r.money.calls).toEqual([]);
      expect(r.of("trial_publish_plan_atomic")).toEqual([]);
      expect(r.events.filter((e) => e.kind === "result").map((e) => e.message_ar)).toEqual([text]);
      expect(r.notices).toEqual(["unserved"]);
      expect(r.of("trial_settle_atomic")).toHaveLength(1);
    });
  }

  it("shadow: an admission that would refuse lets the run go on to plan_ready (shadow never refuses)", async () => {
    const r = await runTrialPlanning({ mode: "shadow", admit: { ok: true, trial: true, shadow: true, would_refuse: "plans" } });
    expect(r.mission.status, String(r.mission.summary_ar ?? "")).toBe("plan_ready");
    expect(r.log).toContain("log:trial_shadow_would_refuse");
  });

  it("an admission rpc that fails does not end the run: each paid call still reserves first", async () => {
    const r = await runTrialPlanning({ admit: "error" });
    expect(r.mission.status).toBe("plan_ready");
    expect(r.of("trial_call_reserve_atomic").length).toBe(sends(r.log).length);
  });
});

describe("test 7: the plan publish of a trial mission", () => {
  it("publish refused (plans): unserved with the plans text, no plan, no price, no plan event, one result, one notice", async () => {
    const r = await runTrialPlanning({ publish: { ok: false, trial: true, reason: "plans" } });
    expect(r.of("trial_publish_plan_atomic")).toHaveLength(1);
    expect(r.mission.status).toBe("unserved");
    expect(r.mission.summary_ar).toBe(TRIAL_PLANS_DONE_AR);
    expect(r.mission.plan ?? null).toBeNull();
    expect((r.mission as { unit_price_points?: unknown }).unit_price_points ?? null).toBeNull();
    expect(r.events.some((e) => e.kind === "plan")).toBe(false);
    expect(r.events.filter((e) => e.kind === "result").map((e) => e.message_ar)).toEqual([TRIAL_PLANS_DONE_AR]);
    expect(r.notices).toEqual(["unserved"]);
    expect(r.money.calls).toEqual([]);
  });

  it("publish rpc fails: the card is never written by the plain store (no plan_ready, no price)", async () => {
    const r = await runTrialPlanning({ publish: "error" });
    expect(r.of("trial_publish_plan_atomic").length).toBeGreaterThanOrEqual(1);
    expect(r.mission.status).not.toBe("plan_ready");
    expect(r.mission.plan ?? null).toBeNull();
  });

  it("a paying mission publishes through the plain store, never the trial rpc", async () => {
    const r = await runTrialPlanning({ account: false });
    expect(r.mission.status).toBe("plan_ready");
    expect(r.of("trial_publish_plan_atomic")).toEqual([]);
  });
});

describe("test 7: a trial refusal followed by a crash (recoverFromError)", () => {
  it("is never requeued: unserved with the trial text, one result, one notice, the trial settled once", async () => {
    const r = await runTrialPlanning({ refuseFrom: { n: 1, reason: "account_day" }, failFirstUnservedWrite: true });
    expect(r.log).toContain("store_blip");
    expect(r.mission.error ?? "").toContain("store write failed");
    expect(r.mission.status).toBe("unserved");
    expect(r.mission.summary_ar).toBe(TRIAL_DAY_DONE_AR);
    expect(r.events.filter((e) => e.kind === "result").map((e) => e.message_ar)).toEqual([TRIAL_DAY_DONE_AR]);
    expect(r.notices).toEqual(["unserved"]);
    expect(sends(r.log)).toEqual([]);
    expect(r.of("trial_settle_atomic")).toHaveLength(1);
  });
});

describe("test 7: the mission's trial settle", () => {
  it("runs once after a run that throws (the error path of runMissionSafely)", async () => {
    const r = await runTrialPlanning({ throwInPlanning: true });
    expect(r.of("trial_settle_atomic")).toHaveLength(1);
    expect(r.of("trial_settle_atomic")[0].args).toEqual({ p_mission_id: r.mission.id });
  });

  it("never for a paying mission, on either path", async () => {
    expect((await runTrialPlanning({ account: false })).of("trial_settle_atomic")).toEqual([]);
    expect((await runTrialPlanning({ account: false, throwInPlanning: true })).of("trial_settle_atomic")).toEqual([]);
  });
});

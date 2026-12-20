import { describe, expect, it, vi } from "vitest";
import { LLM_PLANNER_STATE_FILE } from "../agent/src/llmPlanner/run";
import { buildTools } from "../agent/src/tools";
import { makeHarness } from "./helpers/agentHarness";

vi.stubGlobal("fetch", () => {
  throw new Error("a real network call was attempted");
});

const R1_REQUEST = "صناع القرار مع الإيميل المهني في ٥ شركات برمجيات في مصر";

function setupProposePlan(opts: { answerText: string; stateJson?: string }) {
  const h = makeHarness({ phase: "planning" });
  h.mission.request_text = R1_REQUEST;
  h.mission.answer_text = opts.answerText;
  h.store.missions.set(h.mission.id, h.mission);

  // Seed measured calls in store so propose_plan -> makeBuildContext -> makeLookup -> validateAndPricePlan runs end-to-end
  h.store.calls.push(
    {
      id: `${h.mission.id}:call_0001`,
      mission_id: h.mission.id,
      phase: "planning",
      endpoint_id: "aiark.companies.search",
      params_digest: {},
      status: "ok",
      refused_reason: null,
      http_status: 200,
      rows_returned: 10,
      cost_usd: 0.0005,
      estimate_usd: 0.0005,
      provider_cost_id: null,
      storage_path: null,
      duration_ms: 50,
    },
    {
      id: `${h.mission.id}:call_0002`,
      mission_id: h.mission.id,
      phase: "planning",
      endpoint_id: "aiark.people.search",
      params_digest: {},
      status: "ok",
      refused_reason: null,
      http_status: 200,
      rows_returned: 10,
      cost_usd: 0.001,
      estimate_usd: 0.001,
      provider_cost_id: null,
      storage_path: null,
      duration_ms: 50,
    },
  );

  const tools = Object.fromEntries(buildTools(h.ctx).map((t) => [t.name, t]));
  const run = async () => {
    if (opts.stateJson !== undefined) {
      await h.store.putFile(h.mission.id, LLM_PLANNER_STATE_FILE, opts.stateJson, "application/json");
    }
    const res = await tools.propose_plan.handler({
      summary_ar: "ستحصل على شركات برمجيات في مصر وصناع القرار بها.",
      stages: [
        {
          key: "companies",
          title_ar: "الشركات",
          endpoint_id: "aiark.companies.search",
          expected_rows: 5,
          parent_key: null,
          deliver: true,
          columns: [
            { key: "name", title_ar: "اسم الشركة" },
            { key: "country", title_ar: "الدولة" },
          ],
          sample_rows: [{ name: "شركة برمجيات مصر", country: "EG" }],
          measured_by: ["call_0001"],
        },
        {
          key: "people",
          title_ar: "صناع القرار",
          endpoint_id: "aiark.people.search",
          expected_rows: 10,
          parent_key: "companies",
          per_parent_rows: 2,
          deliver: true,
          columns: [
            { key: "name", title_ar: "الاسم" },
            { key: "email", title_ar: "البريد الإلكتروني" },
          ],
          sample_rows: [{ name: "أحمد", email: "a@co.eg" }],
          measured_by: ["call_0002"],
        },
      ],
    });
    return { res, plan: h.ctx.state.proposedPlan };
  };

  return { run };
}

describe("NP-17(b) tools.ts -> plan.ts wiring (kills M14)", () => {
  it("1. State file says current answer IS the confirmed count reply -> lookup carries answerIsCountReply: true -> «موافق» does not leak into sector terms", async () => {
    const stateJson = JSON.stringify({
      asked: [{ question: "يناسبك ٥ شركات، ٢ شخص من كل شركة؟", answer: "موافق", count: { confirmed: { companies: 5, per_company: 2 } } }],
    });
    const { res, plan } = await setupProposePlan({ answerText: "موافق", stateJson }).run();
    expect(res).toMatchObject({ ok: true });
    const rel = plan?.stages[0].relevance;
    expect(rel).toBeDefined();
    expect(rel?.subject_ar).not.toContain("موافق");
    expect(rel?.terms).not.toContain("موافق");
  });

  it("2. No state file -> no answerIsCountReply key -> today's behaviour (answer words flow into sector terms)", async () => {
    const { res, plan } = await setupProposePlan({ answerText: "موافق" }).run();
    expect(res).toMatchObject({ ok: true });
    const rel = plan?.stages[0].relevance;
    expect(rel).toBeDefined();
    expect(rel?.terms).toContain("موافق");
  });

  it("3. State file for an OLDER answer (answer_text differs) -> no answerIsCountReply key", async () => {
    const stateJson = JSON.stringify({
      asked: [{ question: "يناسبك ٥ شركات؟", answer: "تمام", count: { confirmed: { companies: 5 } } }],
    });
    const { res, plan } = await setupProposePlan({ answerText: "موافق", stateJson }).run();
    expect(res).toMatchObject({ ok: true });
    const rel = plan?.stages[0].relevance;
    expect(rel).toBeDefined();
    expect(rel?.terms).toContain("موافق");
  });

  it("4. Counter-case: count reply carries a number («خليهم 30») -> quantity is 30 and sector has no «خليهم» or «30»", async () => {
    const stateJson = JSON.stringify({
      asked: [{ question: "يناسبك ٥ شركات، ٢ شخص من كل شركة؟", answer: "خليهم 30", count: { confirmed: { companies: 30, per_company: 2 } } }],
    });
    const { res, plan } = await setupProposePlan({ answerText: "خليهم 30", stateJson }).run();
    expect(res).toMatchObject({ ok: true });
    expect(plan?.stages[0].expected_rows).toBe(30);
    const rel = plan?.stages[0].relevance;
    expect(rel).toBeDefined();
    expect(rel?.subject_ar).not.toContain("خليهم");
    expect(rel?.subject_ar).not.toContain("30");
    expect(rel?.terms).not.toContain("خليهم");
    expect(rel?.terms).not.toContain("30");
  });
});

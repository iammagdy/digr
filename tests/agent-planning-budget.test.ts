import { describe, expect, it, vi } from "vitest";
import { createFakeDriver } from "../agent/src/fakeDriver";
import { createMemoryStore, newMission } from "../agent/src/memoryStore";
import { runPlanning, type RunnerDeps } from "../agent/src/runMission";
import { loadTregCatalog } from "../src/lib/treg/catalog";
import { NOT_ADMIN, USER_ID, fakeRecorder, tregResult } from "./helpers/agentHarness";
import { fakeMoneyClient } from "./helpers/agentMoney";
import { customerMissionView } from "../src/lib/agentMission/customerView";
import { seedCountConfirmation } from "./helpers/countSeed";

vi.stubGlobal("fetch", () => { throw new Error("a real network call was attempted"); });
const DEAR = "anyapi.facebook.search_posts"; // 0.06606 USD a call: above 0.05, below 0.10

async function planWith(request: string, multi: boolean) {
  const store = createMemoryStore();
  store.missions.set("msn_b1", newMission({ id: "msn_b1", user_id: USER_ID, request_text: request, status: "planning" }));
  // DT-20261205-size-one-pr (D-0468): the planner's companies step needs a confirmed count (not this test's subject)
  await seedCountConfirmation(store, "msn_b1", request, { companies: 20, ...(multi ? { per_company: 2 } : {}) });
  const rec = fakeRecorder();
  const call = vi.fn(async () => tregResult({ output: { data: { items: [{ id: "p1", text: "x", url: "https://f.example/1" }] } } }, 0.06606));
  const driver = createFakeDriver([{ tool: "treg_call", args: { endpoint_id: DEAR, params: { query: "غذاء" }, why: "the only source with the post fields in its description" } }], { stopAfterTerminal: false });
  const deps: RunnerDeps = { store, client: fakeMoneyClient().client, catalog: loadTregCatalog(), driver, recorder: rec.recorder, commit: rec.commit, call: call as any, models: { planning: "claude-haiku-5-5", execution: "claude-haiku-5-5" }, resolveAccess: async () => NOT_ADMIN };
  deps.plannerModel = async () => ({
    input: { decision: "plan", understanding_ar: "جمع البيانات المطلوبة.", steps: [
      { key: "companies", platform: "companies", capability: "companies.search", parent: null },
      ...(multi ? [{ key: "comments", platform: "facebook", capability: "facebook.post.comments", parent: "companies" }] : []),
    ] },
    costUsd: 0,
  });
  await runPlanning(deps, store.missions.get("msn_b1")!);
  return { result: driver.results[0].result, call };
}

describe("the planning exploration budget is raised for a multi-stage request (0.10 USD), not for a single-stage one (0.05 USD)", () => {
  it("a call of 0.066 USD is refused when planning a one-stage request and made when planning posts WITH their comments", async () => {
    // (was «هات منشورات فيسبوك عن غذاء»: since the planning budget scales with the platform's cost (owner decision 2026-10-29) a one-stage Facebook request gets enough for its dear source; the 0.05 budget of a one-stage request is asserted on a cheap platform)
    const single = await planWith("هات تغريدات عن غذاء", false);
    expect(single.result).toMatchObject({ ok: false, refused: "over_budget" });
    expect(single.call).not.toHaveBeenCalled();
    const multi = await planWith("هات منشورات فيسبوك عن غذاء مع تعليقات كل منشور", true);
    expect(multi.result.ok).toBe(true);
    expect(multi.call).toHaveBeenCalledTimes(1);
  });
});

describe("the live panel while a source is being paged through", () => {
  const row = { id: "msn_p0001", status: "executing", question_ar: null, plan_public: { summary_ar: "ستحصل على تغريدات.", stages: [{ key: "t", title_ar: "التغريدات", expected_rows: 300, parent_key: null, deliver: true, columns: [{ key: "text", title_ar: "النص" }], sample_rows: [] }], price: { unit_price_points: 0.2, reserve_points: 72, max_charge_points: 62, delivered_rows: 300 }, expected_minutes: 3 }, reserved_points: 72, unit_price_points: 0.2, delivered_units: null, charged_points: null, summary_ar: null, files: null, created_at: "2026-10-28T10:00:00Z" };
  const at = (s: number) => new Date(Date.parse("2026-10-28T10:00:00Z") + s * 1000).toISOString();

  it("says how many rows were collected so far and the time left from the REAL speed of the paging, before any row is saved", () => {
    const events = [
      { id: 1, kind: "progress", message_ar: "يجمع الوكيل الصفحات من المصدر صفحة بعد صفحة", counts: { pages: 1, rows: 20, planned: 300 }, created_at: at(10) },
      { id: 2, kind: "progress", message_ar: "يجمع الوكيل الصفحات من المصدر صفحة بعد صفحة", counts: { pages: 5, rows: 100, planned: 300 }, created_at: at(50) },
    ];
    const v = customerMissionView({ mission: row, events, now: Date.parse(at(55)) });
    expect(v.steps[0]).toMatchObject({ state: "running" });
    // (was «جُمع ١٠٠ من ٣٠٠ من المصدر حتى الآن», which sat next to «٠ من ٣٠٠» in the bar: two numbers for one thing) one progress number: the rows in the file; the source's pages are counted as pages
    // (the old lines: detail «قُرئت ٥ صفحات من المصدر، ويُحفظ في ملفك ما يطابق طلبك فقط», countAr «٠ من ٣٠٠», and a time left of about two minutes from two samples. Now the live lines are the items found and the pages; the count carries the noun; and the time left is shown only when three estimates agree, so two samples show none)
    expect(v.steps[0].metricsAr).toEqual(["وُجد ١٠٠ تغريدة في ٥ صفحات من المصدر"]);
    expect(v.steps[0].countAr).toBe("٠ من ٣٠٠ تغريدة");
    expect(v.remainingAr).toBeNull();
  });
  it("with one sample only there is no time estimate (never a guess)", () => {
    const v = customerMissionView({ mission: row, events: [{ id: 1, kind: "progress", message_ar: "يجمع الوكيل الصفحات من المصدر صفحة بعد صفحة", counts: { pages: 1, rows: 20, planned: 300 }, created_at: at(10) }], now: Date.parse(at(12)) });
    expect(v.remainingAr).toBeNull();
    expect(v.steps[0].metricsAr).toEqual(["وُجد ٢٠ تغريدة في صفحة واحدة من المصدر"]); // (was detailAr containing «قُرئت صفحة واحدة من المصدر», and before that «جُمع ٢٠ من ٣٠٠»)
  });
});

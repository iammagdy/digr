import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * DT-20261212-iran-split-p0 Bushehr PR-1 (D-0574, plan RCA-bushehr-LA-r2.md §P0-2): a stored card whose sample showed NOTHING on the subject (0 matching, 0 to review) is never quoted, offered smaller,
 * edited or held. The fixture is the base planner's own Bushehr card (one Kuwait tweet judged off-topic, 0/1, yield floor 0.02 → 8,116 / 9,333), synthetic and redacted.
 */
vi.mock("../src/lib/agentMission/overLimit", async (orig) => {
  const real = await orig<typeof import("../src/lib/agentMission/overLimit")>();
  return { ...real, affordableVersionOf: vi.fn(real.affordableVersionOf) };
});

import { affordableVersionOf, publicPlanOf } from "../src/lib/agentMission/overLimit";
import { approveMission, repriceStoredPlan } from "../src/lib/agentMission/lifecycle";
import { approveMissionOnce } from "../src/lib/agentMission/approval";
import { approveForCustomer, editPlanForCustomer, loadCustomerMission, smallerVersionForCustomer } from "../src/lib/agentMission/customerActions";
import { applyPlanEdits, type PlanEditResult } from "../src/lib/agentMission/planEdit";
import { validateAndPricePlan, type PricedPlan } from "../src/lib/agentMission/plan";
import { priceMissionByCode } from "../src/lib/agentMission/price";
import { checkCustomerText } from "../src/lib/agentMission/text";
import { matchVerdictOf, stageMatchVerdict, storedPlanReplanReason, ZERO_MATCH_REPLAN_AR } from "../src/lib/agentMission/zeroMatch";
import { loadTregCatalog } from "../src/lib/treg/catalog";
import { planWithLlm, stageCostPerRawRowUsd, type LlmPlannerDeps } from "../agent/src/llmPlanner/planner";
import { fakeMoneyClient, withAtomicMissionApproval } from "./helpers/agentMoney";
import { USER_ID } from "./helpers/agentHarness";
import { createMemoryDb } from "./helpers/memoryDb";

const X = "anyapi.x.search.posts";
const catalog = loadTregCatalog();
const bushehr = (): PricedPlan => JSON.parse(readFileSync(new URL("./fixtures/bushehr-zero-match-card.json", import.meta.url), "utf8")) as PricedPlan;
/** The same card with ONE on-topic match in its sample (positive evidence): nothing else changes, so it must behave exactly as main. */
const withMatch = (): PricedPlan => { const p = bushehr(); p.stages[0].sample_matching = 1; return p; };
/** The same card whose sample row is waiting for the model's review (0 matching, 1 to review): legitimate uncertainty, priced as main. */
const awaitingReview = (): PricedPlan => { const p = bushehr(); p.stages[0].review_share = 1; p.price = repriceStoredPlan(p); return p; };

function world(plan: PricedPlan, balance = 10_000, status = "plan_ready") {
  const db = createMemoryDb();
  const money = fakeMoneyClient({ balance });
  const atomic = withAtomicMissionApproval(db, money);
  db.seed("missions", [{ id: "msn_bsh0001", user_id: USER_ID, status, request_text: "طلب تجريبي", plan, plan_public: publicPlanOf(plan), unit_price_points: plan.price.unitPricePoints, reserved_points: plan.price.reservePoints, updated_at: "2026-12-12T10:00:00.000Z", created_at: "2026-12-12T09:00:00.000Z" }]);
  const read: string[] = [];
  const client: any = { from: (t: string) => { read.push(t); if (t === "credit_ledger") db.tables.set(t, money.ledger.map((row) => ({ ...row, user_id: USER_ID }))); return db.from(t); }, rpc: atomic.rpc };
  return { db, money, client, read };
}
const loaded = async (client: any): Promise<any> => loadCustomerMission(client, { id: "msn_bsh0001", userId: USER_ID });
const reserves = (money: ReturnType<typeof fakeMoneyClient>) => money.ledger.filter((row) => row.type === "reserve");

beforeEach(() => { vi.stubEnv("JOB_MAX_POINTS_CAP", ""); vi.mocked(affordableVersionOf).mockClear(); });
afterEach(() => { vi.unstubAllEnvs(); });

describe("the shared predicate (zeroMatch.ts)", () => {
  it("separates a completed judge's «no» from rows awaiting review, positive evidence and no evidence", () => {
    expect(matchVerdictOf({ examined: 1, matching: 0 }).kind).toBe("definite_zero");
    expect(matchVerdictOf({ examined: 1, matching: 0, review: 0 }).kind).toBe("definite_zero");
    expect(matchVerdictOf({ examined: 1, matching: 0, review: 1 }).kind).toBe("awaiting_review");
    expect(matchVerdictOf({ examined: 40, matching: 2 }).kind).toBe("has_matches");
    for (const bad of [{}, { examined: 0, matching: 0 }, { examined: 2, matching: 3 }, { examined: 1.5, matching: 0 }, { examined: "1", matching: 0 }, { examined: 10_001, matching: 0 }, { examined: 1, matching: -1 }]) expect(matchVerdictOf(bad).kind).toBe("no_evidence");
    expect(stageMatchVerdict({ sample_examined: 8, sample_matching: 0, review_share: 0.25 }).kind).toBe("awaiting_review");
    expect(storedPlanReplanReason(bushehr())).toEqual({ kind: "zero_match", stageKeys: ["tweets"] });
    expect(storedPlanReplanReason(withMatch())).toBeNull();
    expect(storedPlanReplanReason(awaitingReview())).toBeNull();
    expect(storedPlanReplanReason({ stages: [{ key: "legacy" }] })).toBeNull();
    expect(storedPlanReplanReason(null)).toBeNull();
  });
  it("the refusal line is customer-clean", () => {
    expect(checkCustomerText(ZERO_MATCH_REPLAN_AR).issues).toEqual([]);
  });
});

describe("price controls stay pinned (pure pricing, no lookups)", () => {
  it("Qeshm 110/126, Hormuz-like 88/101, yield-0.12 139/160, and the stored Bushehr reprice itself is unchanged (8,116/9,333)", () => {
    const ep = catalog.byId.get(X)!;
    const price = (rows: number, rpp: number, y: number) => priceMissionByCode([{ rows, deliver: true, costPerRowUsd: stageCostPerRawRowUsd({ option: { endpoint: ep }, rowsPerPage: rpp, sample: { rowsPerPage: rpp, chargedUsd: 0.0004 } } as never, catalog, rows), yield: y, reviewShare: 0 }]);
    expect([price(7, 2, 0.5), price(30, 20, 0.5), price(30, 20, 0.12)].map((p) => [p.maxChargePoints, p.reservePoints])).toEqual([[110, 126], [88, 101], [139, 160]]);
    // repriceStoredPlan stays pure (settlement and admin display use it): the guard sits BEFORE it, never inside
    expect(repriceStoredPlan(bushehr())).toMatchObject({ maxChargePoints: 8116, reservePoints: 9333 });
  });
});

describe("F2-1 / F2-2: the old card's affordability read and smaller offer", () => {
  it("F2-1: mode edit, no reserve, no offer, the smaller-version search never runs (wallet 328 and 10,000)", async () => {
    for (const balance of [328, 10_000]) {
      const w = world(bushehr(), balance);
      const r = await loaded(w.client);
      expect(r).toMatchObject({ ok: true, view: { affordability: { mode: "edit", reservePoints: null } } });
      expect(r.view.affordability.offer).toBeUndefined();
      expect(w.read).not.toContain("credit_ledger");
      expect(vi.mocked(affordableVersionOf)).not.toHaveBeenCalled();
      expect(w.money.calls).toEqual([]);
    }
  });
  it("F2-1 counter: the same card with one match reads the wallet and searches a smaller version as main", async () => {
    const w = world(withMatch(), 328);
    const r = await loaded(w.client);
    expect(w.read).toContain("credit_ledger");
    expect(vi.mocked(affordableVersionOf)).toHaveBeenCalled();
    expect(r.view.affordability).toMatchObject({ reservePoints: 9333, availablePoints: 328, limitedBy: "wallet" });
  });
  it("F2-2: selecting a smaller version is refused, nothing saved", async () => {
    const w = world(bushehr(), 328);
    const v = (await loaded(w.client)).view.approvalVersion;
    const before = JSON.stringify(w.db.rows("missions")[0]);
    const r: any = await smallerVersionForCustomer(w.client, { id: "msn_bsh0001", userId: USER_ID, approvalVersion: v, offer: null });
    expect(r).toMatchObject({ ok: false, status: 400 });
    const offered: any = await smallerVersionForCustomer(w.client, { id: "msn_bsh0001", userId: USER_ID, approvalVersion: v, offer: { kind: "count", count: 1, reservePoints: 95 } });
    expect(offered).toMatchObject({ ok: false, status: 409 });
    expect(JSON.stringify(w.db.rows("missions")[0])).toBe(before);
    expect(w.money.calls).toEqual([]);
  });
});

describe("F2-3 / F2-4: edits never price a definite zero", () => {
  it("F2-3: count edit WITHOUT a yield page → zero_match_replan (base priced 340/391)", () => {
    const r: PlanEditResult = applyPlanEdits(bushehr(), { count: 1 });
    expect(r).toEqual({ ok: false, errorAr: ZERO_MATCH_REPLAN_AR, code: "zero_match_replan" });
  });
  it("F2-4: edit WITH the measured page → refused (base priced 400/460)", () => {
    const plan = bushehr();
    const r = applyPlanEdits(plan, { stages: [{ key: "tweets", columns: plan.stages[0].columns.map((c) => c.key) }] }, { yieldRows: () => plan.stages[0].sample_rows as Array<Record<string, unknown>> });
    expect(r).toMatchObject({ ok: false, code: "zero_match_replan" });
  });
  it("F2-3 customer route: 409 with the refusal line, row unchanged, no event, no money call", async () => {
    const w = world(bushehr());
    const before = JSON.stringify(w.db.rows("missions")[0]);
    const r: any = await editPlanForCustomer(w.client, { id: "msn_bsh0001", userId: USER_ID, edits: { count: 1 } });
    expect(r).toMatchObject({ ok: false, status: 409, error: ZERO_MATCH_REPLAN_AR });
    expect(JSON.stringify(w.db.rows("missions")[0])).toBe(before);
    expect(w.db.rows("mission_events")).toEqual([]);
    expect(w.money.calls).toEqual([]);
  });
  it("an edit whose re-measured page turns a matching stage into a definite zero is refused, never priced at the 0.02 floor", () => {
    const plan = withMatch();
    const rel = { subject_ar: "بوشهر", terms: ["بوشهر"], context_terms: [], exclude_terms: [], text_columns: ["text"], full_name_is_enough: false };
    plan.stages[0].relevance = rel as never;
    const r = applyPlanEdits(plan, { count: 10 }, { yieldRows: () => [{ id: "1", text: "الأحداث في الكويت اليوم" }] });
    expect(r).toMatchObject({ ok: false, errorAr: "هذا الخيار غير متاح لهذه الخطة." });
    const ok = applyPlanEdits(plan, { count: 10 }, { yieldRows: () => [{ id: "1", text: "الأحداث في بوشهر اليوم" }] });
    expect(ok.ok).toBe(true);
  });
  it("F2-6 counter: the same edit on the one-match card prices as main", () => {
    const r = applyPlanEdits(withMatch(), { count: 1 });
    expect(r.ok).toBe(true);
  });
});

describe("F2-5: approval after the balance rises (10,000) — no 9,333 hold on any route", () => {
  it("customer route: 409 refusal line before the wallet; 0 RPC, 0 reserve", async () => {
    const w = world(bushehr(), 10_000);
    const v = (await loaded(w.client)).view.approvalVersion;
    w.read.length = 0;
    const r: any = await approveForCustomer(w.client, { id: "msn_bsh0001", userId: USER_ID, isGuest: false, emailVerified: true, approvalVersion: v });
    expect(r).toMatchObject({ ok: false, status: 409, error: ZERO_MATCH_REPLAN_AR });
    expect(w.read).not.toContain("credit_ledger");
    expect(w.money.calls).toEqual([]);
    expect(reserves(w.money)).toEqual([]);
    expect(w.db.rows("missions")[0].status).toBe("plan_ready");
  });
  it("shared/admin route (approveMissionOnce) and direct lifecycle: plan_changed, 0 RPC, 0 reserve", async () => {
    const w = world(bushehr(), 10_000);
    expect(await approveMissionOnce(w.client, { id: "msn_bsh0001", actorId: "admin_fixture" })).toMatchObject({ ok: false, status: 409, code: "plan_changed", error: ZERO_MATCH_REPLAN_AR });
    const money = fakeMoneyClient({ balance: 10_000 });
    expect(await approveMission(money.client, { id: "msn_bsh0001", user_id: USER_ID, plan: bushehr() })).toEqual({ ok: false, code: "plan_changed", messageAr: ZERO_MATCH_REPLAN_AR });
    expect(w.money.calls).toEqual([]);
    expect(money.calls).toEqual([]);
    expect(reserves(w.money)).toEqual([]);
    expect(reserves(money)).toEqual([]);
  });
});

describe("F2-5: the shared fence answers before the cap reprice", () => {
  it("with a 600-point cap the zero card gets plan_changed from the fence, never the cap's quote_failed (admin route)", async () => {
    vi.stubEnv("JOB_MAX_POINTS_CAP", "600");
    const w = world(bushehr(), 10_000);
    expect(await approveMissionOnce(w.client, { id: "msn_bsh0001", actorId: "admin_fixture" })).toEqual({ ok: false, status: 409, error: ZERO_MATCH_REPLAN_AR, code: "plan_changed" });
    const counter = world(withMatch(), 10_000);
    expect(await approveMissionOnce(counter.client, { id: "msn_bsh0001", actorId: "admin_fixture" })).toMatchObject({ ok: false, code: "quote_failed" });
    expect(w.money.calls).toEqual([]);
  });
});

describe("F2-6 / F2-7: positive evidence and rows awaiting review are unchanged", () => {
  it("F2-6: the one-match card is approved and held exactly as main (9,333)", async () => {
    const money = fakeMoneyClient({ balance: 10_000 });
    expect(await approveMission(money.client, { id: "msn_bsh0002", user_id: USER_ID, plan: withMatch() })).toMatchObject({ ok: true, reservePoints: 9333 });
    const w = world(withMatch(), 10_000);
    const v = (await loaded(w.client)).view.approvalVersion;
    expect(await approveForCustomer(w.client, { id: "msn_bsh0001", userId: USER_ID, isGuest: false, emailVerified: true, approvalVersion: v })).toMatchObject({ ok: true, reservePoints: 9333 });
  });
  it("F2-6: a Qeshm-like card (1 of 2 judged, 7 rows) holds 126", async () => {
    const p = withMatch();
    const ep = catalog.byId.get(X)!;
    Object.assign(p.stages[0], { planned_rows: 7, expected_rows: 7, sample_examined: 2, sample_matching: 1, yield_share: 0.5, measured_cost_per_row_usd: stageCostPerRawRowUsd({ option: { endpoint: ep }, rowsPerPage: 2, sample: { rowsPerPage: 2, chargedUsd: 0.0004 } } as never, catalog, 7) });
    p.price = repriceStoredPlan(p);
    expect([p.price.maxChargePoints, p.price.reservePoints]).toEqual([110, 126]);
    const money = fakeMoneyClient({ balance: 10_000 });
    expect(await approveMission(money.client, { id: "msn_bsh0003", user_id: USER_ID, plan: p })).toMatchObject({ ok: true, reservePoints: 126 });
  });
  it("F2-7: a stored card whose row awaits review is not guarded (approval as main)", async () => {
    const money = fakeMoneyClient({ balance: 10_000 });
    const card = awaitingReview();
    expect(await approveMission(money.client, { id: "msn_bsh0004", user_id: USER_ID, plan: card })).toMatchObject({ ok: true, reservePoints: card.price.reservePoints });
    expect(applyPlanEdits(awaitingReview(), { count: 1 }).ok).toBe(true);
  });
});

describe("F2-8: the model path refuses a definite zero in every mode; review-only stays priced", () => {
  const rel = { subject_ar: "محمد صلاح", terms: ["محمد صلاح"], context_terms: ["هدف", "مباراة"], exclude_terms: [], text_columns: ["text"], full_name_is_enough: false };
  const samples = [{ id: "1", text: "محمد صلاح نشر بيان اليوم" }];
  const absent = [{ id: "1", text: "الأحداث في الكويت اليوم" }];
  const mixed = [{ id: "1", text: "Mohamed Salah scored a goal today" }, { id: "2", text: "الأحداث في الكويت اليوم" }];
  const stage = (rows: unknown[], extra: Record<string, unknown> = {}) => ({ key: "tweets", title_ar: "التغريدات", endpoint_id: X, expected_rows: 30, parent_key: null, deliver: true, columns: [{ key: "text", title_ar: "النص" }], sample_rows: rows, measured_by: ["call_0001", "out_0001"], relevance: rel, yield_from: "out_0001", ...extra });
  const lookup = (rows: unknown[], noRelevance: boolean) => ({ call: (id: string) => (id === "call_0001" ? { id, endpointId: X, ok: true, costUsd: 0.00075, rows: 1, params: { query: "محمد صلاح" } } : null), evidenceText: () => JSON.stringify(rows), endpointAllowed: () => true, ...(noRelevance ? { noRelevance: true } : {}) });
  it("review-only sample (0 match, 1 review) is priced at yield 0.5 as main", () => {
    expect(validateAndPricePlan({ summary_ar: "تغريدات", stages: [stage(samples)] }, lookup(samples, true) as never)).toMatchObject({ ok: true, plan: { stages: [{ sample_matching: 0, yield_share: 0.5 }] } });
  });
  it("absent subject: refused with and without the test-only noRelevance (never 0.02)", () => {
    for (const noRel of [false, true]) expect(validateAndPricePlan({ summary_ar: "تغريدات", stages: [stage(absent)] }, lookup(absent, noRel) as never)).toMatchObject({ ok: false });
  });
  it("after the filters: on-topic rows filtered out, only off-topic rows pass → refused", () => {
    const st = stage(mixed, { relevance: { ...rel, terms: ["Mohamed Salah"], context_terms: ["goal"] }, filters: [{ kind: "language", lang: "ar" }] });
    const r = validateAndPricePlan({ summary_ar: "تغريدات", stages: [st] }, lookup(mixed, true) as never);
    expect(r).toMatchObject({ ok: false });
    if (!r.ok) expect(r.issues.join(" ")).toContain("pass the stage's filters matches your relevance rule");
  });
});

describe("F2-10: a card restored from a 0-match snapshot is refused at every money seam (planner unchanged in PR-1)", () => {
  it("the restored card (base 340/391) is a definite zero: no reserve on approval", async () => {
    const pages = new Map<string, unknown>();
    let n = 0;
    const step = { key: "tweets", title_ar: "التغريدات", platform: "x", capability: "x.search.posts", parent: null, deliver: true, count: { total: 30 }, topic: "بوشهر", search_terms: ["بوشهر"] };
    const deps: LlmPlannerDeps = {
      catalog, access: null, today: "2026-12-12", log: () => {},
      model: async ({ tool }) => {
        const a: Record<string, unknown> = { request_plan: { decision: "plan", understanding_ar: "تغريدات عن بوشهر.", accepts_available: true, steps: [step] }, tool_choice: { options: [{ endpoint_id: X, params: { query: "بوشهر" }, cursor_input: "cursor", more_params: [] }] }, field_map: { fields: { id: ["id"], text: ["text"], link: ["url"] }, extra: [] }, judge_sample: { matching_indices: [] } };
        return tool.name in a ? { input: a[tool.name], costUsd: 0 } : null;
      },
      probe: async () => { const call_id = `call_${++n}`; pages.set(call_id, { data: [] }); const r = { ok: true, http_status: 200, call_id, rows_in_page: 0, has_more: false, next_cursor: null, shape: null, first_rows: [], warnings: [], saved: call_id }; Object.defineProperty(r, "charge_usd", { value: 0.0004 }); return r as never; },
      readPage: async (id) => pages.get(id) ?? null,
    };
    const row = { id: "1", text: "الأحداث في الكويت اليوم", url: "https://x.com/example/status/1" };
    const snapshot = { stepKey: "tweets", platform: "x", sourceValue: null, capability: "x.search.posts", title_ar: "التغريدات", endpointId: X, params: { query: "بوشهر" }, cursor: null, more: [], notCarried: [], columns: [{ key: "text", title_ar: "النص" }], carryKeys: [], found: 1, requested: 30, acceptedIds: ["1"], sampleRows: [row], rowsPerPage: 1, chargedUsd: 0.0004, callIds: ["call_2"], examinedCount: 1, sampleExamined: 1, sampleMatching: 0, relatedAccounts: [], stopReason: "terminal_cursor" };
    const r = await planWithLlm({ words: ["هات ٣٠ تغريدة من إكس عن بوشهر"], request: "هات ٣٠ تغريدة من إكس عن بوشهر", scoutAllowed: false, priorScout: [snapshot] } as never, deps);
    if (r.kind !== "plan") return expect(r.kind).not.toBe("plan"); // PR-2 stops the card at the planner; PR-1 only needs the money seams below when it exists
    expect(storedPlanReplanReason(r.plan)).toEqual({ kind: "zero_match", stageKeys: ["tweets"] });
    const money = fakeMoneyClient({ balance: 10_000 });
    expect(await approveMission(money.client, { id: "msn_bsh0005", user_id: USER_ID, plan: r.plan })).toMatchObject({ ok: false, code: "plan_changed" });
    expect(applyPlanEdits(r.plan, { count: 1 })).toMatchObject({ ok: false, code: "zero_match_replan" });
    expect(reserves(money)).toEqual([]);
  });
});

describe("F2-12: an approved mission is untouched", () => {
  it("approval of an approved zero-evidence mission answers as main (already approved), with no money call; the pure reprice is unchanged", async () => {
    const w = world(bushehr(), 10_000, "approved");
    const r: any = await approveForCustomer(w.client, { id: "msn_bsh0001", userId: USER_ID, isGuest: false, emailVerified: true, approvalVersion: null });
    expect(r.status).toBe(409);
    expect(r.error).not.toBe(ZERO_MATCH_REPLAN_AR);
    expect(w.money.calls).toEqual([]);
    expect(repriceStoredPlan(bushehr()).reservePoints).toBe(9333);
  });
});

import { NextRequest, NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createMemoryDb, type MemoryDb } from "./helpers/memoryDb";
import { loadTregCatalog } from "../src/lib/treg/catalog";
import * as planner from "../agent/src/llmPlanner/planner";
import { customerPlanView, type PricedPlan } from "../src/lib/agentMission/plan";
import { freeRoutePair, sampleParams } from "./helpers/freeRoutePair";

/**
 * DT-20261204-free-route-price C2: the card's price for a paid sources choice comes from the route `preview_paid_sources` (the plan's own dry run, owner scoped, nothing stored); only the numbers the card shows leave it, and the
 * choice is submitted through `edit_plan` with the approval version of that preview. Real catalog, real planner and edits; fake database.
 */
const state = vi.hoisted(() => ({ viewer: { userId: "u-1", isGuest: false, emailVerified: true } as any, client: null as any }));
vi.mock("../src/lib/supabase/server", () => ({ createAdminClient: () => state.client, createServerSideClient: vi.fn() }));
vi.mock("../src/lib/server/missionViewer", async (orig) => {
  const real = await orig<typeof import("../src/lib/server/missionViewer")>();
  return { ...real, resolveMissionViewer: vi.fn(async () => ({ ok: true, viewer: state.viewer })) };
});
vi.mock("../src/lib/server/providerGate", () => ({ getLiveProviderGateStatusFromSettings: vi.fn(async () => ({ isReady: true, messageAr: "" })) }));
vi.mock("../src/lib/server/busyState", () => ({ getBusyState: vi.fn(async () => ({ busy: false, messageAr: "" })) }));
vi.mock("../src/lib/server/missionNotify", () => ({ sendMissionNotice: vi.fn(async () => ({ inApp: true, email: false })) }));
import { POST } from "../src/app/api/missions/[id]/route";

vi.stubGlobal("fetch", () => { throw new Error("no fetch"); });
const catalog = loadTregCatalog();
const ME = "u-1";
const ID = "msn_frpcard01";

// DT-20261219-treg-undercharge-sweep: revision 10 prices tinyfish's web news search (TREG bills it, D-0651); the free / paid pair is now chosen from the catalog's data (tests/helpers/freeRoutePair.ts)
const PAIR = freeRoutePair(catalog);
function splitPlan(): PricedPlan {
  const opt = (e: any) => ({ endpoint: e, params: sampleParams(e, "ذكاء اصطناعي"), cursor: null, parent: null, more: [], notCarried: [] });
  const b: any = {
    step: { key: "items", title_ar: "العناصر", platform: PAIR.free.platform, capability: PAIR.free.capability, parent: null, deliver: true, count: { total: 2, per_parent: null, all: false } },
    option: opt(PAIR.free), mapCode: "return []", columns: [{ key: "id", title_ar: "المعرّف" }], carryKeys: [], sampleRows: [{ id: "1" }], rowsPerPage: 10, callIds: ["call_0001"], hasMore: true,
    sample: { rowsPerPage: 10, chargedUsd: 0, checkedParams: opt(PAIR.free).params },
    alternates: [{ option: opt(PAIR.paid), mapCode: "return []", rowsPerPage: 10, sample: { rowsPerPage: 10, chargedUsd: 0.0009, checkedParams: opt(PAIR.paid).params } }],
  };
  return planner.assemblePlan({ understanding_ar: "طلب", assumptions_ar: [], steps: [b.step] } as any, [b], [], undefined, [], undefined, catalog);
}

let db: MemoryDb;
const seed = (plan: PricedPlan, userId = ME) => {
  db.seed("missions", [{ id: ID, user_id: userId, status: "plan_ready", request_text: "طلب", plan, plan_public: customerPlanView(plan), reserved_points: plan.price.reservePoints, unit_price_points: plan.price.unitPricePoints, created_at: new Date().toISOString(), updated_at: new Date(Date.now() - 60_000).toISOString() }]);
  db.seed("mission_events", []);
};
const req = (body: unknown) => new NextRequest(`http://localhost/api/missions/${ID}`, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } });
const ctx = { params: Promise.resolve({ id: ID }) };
beforeEach(() => {
  db = createMemoryDb();
  state.viewer = { userId: ME, isGuest: false, emailVerified: true };
  state.client = { from: (t: string) => db.from(t), storage: { from: () => ({ download: async () => ({ data: null, error: { message: "none" } }) }) } };
});

describe("C2 route: preview_paid_sources", () => {
  it("returns the stage's numbers only (the dry run's maximum charge, its side and over-cap), never the price object, and stores nothing", async () => {
    const plan = splitPlan();
    seed(plan);
    const before = JSON.stringify(db.rows("missions")[0]);
    const res = await POST(req({ action: "preview_paid_sources", stageKey: "items" }), ctx);
    const json = await res.json();
    expect(res.status).toBe(200);
    expect(Object.keys(json).sort()).toEqual(["approvalVersion", "preview", "success"]);
    expect(Object.keys(json.preview).sort()).toEqual(["asks", "maxChargePoints", "on", "overCap", "pending"]);
    expect(json.preview).toMatchObject({ on: false, pending: false, asks: true, overCap: false });
    expect(Number.isFinite(json.preview.maxChargePoints)).toBe(true);
    expect(json.approvalVersion).toBeTruthy();
    expect(JSON.stringify(json)).not.toMatch(/settings|unitPricePoints|reservePoints/);
    expect(JSON.stringify(db.rows("missions")[0])).toBe(before);
  });
  it("the choice submitted through edit_plan with that preview's version lands at exactly the previewed maximum; a plan saved after the preview is refused as stale", async () => {
    const plan = splitPlan();
    seed(plan);
    const pv = await (await POST(req({ action: "preview_paid_sources", stageKey: "items" }), ctx)).json();
    const stale = await POST(req({ action: "edit_plan", edits: { stages: [{ key: "items", paid_sources: true }] }, approvalVersion: { ...pv.approvalVersion, updatedAt: "2020-01-01T00:00:00.000Z" } }), ctx);
    expect(stale.status).toBeGreaterThanOrEqual(400);
    expect((await stale.json()).code).toBe("stale_plan");
    expect((db.rows("missions")[0].plan as PricedPlan).stages[0].paid_sources?.on).toBe(false);
    const ok = await POST(req({ action: "edit_plan", edits: { stages: [{ key: "items", paid_sources: true }] }, approvalVersion: pv.approvalVersion }), ctx);
    expect(ok.status).toBe(200);
    const stored = db.rows("missions")[0].plan as PricedPlan;
    expect(stored.stages[0].paid_sources?.on).toBe(true);
    expect(stored.stages[0].paid_consent).toBe("given");
    expect(stored.price.maxChargePoints).toBe(pv.preview.maxChargePoints);
  });
  it("another customer's mission is not found; an unknown stage and a missing stage key are refused", async () => {
    seed(splitPlan(), "u-2");
    expect((await POST(req({ action: "preview_paid_sources", stageKey: "items" }), ctx)).status).toBe(404);
    db = createMemoryDb();
    seed(splitPlan());
    expect((await POST(req({ action: "preview_paid_sources", stageKey: "nope" }), ctx)).status).toBe(400);
    expect((await POST(req({ action: "preview_paid_sources" }), ctx)).status).toBe(400);
  });
});

import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { approveMission } from "../src/lib/agentMission/lifecycle";
import { planNeedsRequote, planUsesWithdrawnEndpoint } from "../src/lib/agentMission/catalogPriceGuard";
import type { PricedPlan, PricedStage } from "../src/lib/agentMission/plan";
import { priceMissionByCode } from "../src/lib/agentMission/price";
import { CATALOG_PRICE_REV, isSellable, loadTregCatalog, loadTregPriceBaseline, type TregCatalog } from "../src/lib/treg/catalog";
import { PRICE_SYNC_SHA256 } from "../src/lib/treg/priceRev";
import { usableEndpoint, candidatesFor, capabilityOf } from "../agent/src/llmPlanner/catalogView";
import { fakeMoneyClient } from "./helpers/agentMoney";
import { RETIRED_41 } from "./helpers/retired41";

/**
 * DT-20261214-douyin-collects-withdraw: TREG changed this endpoint to POST + a REQUIRED `cookie` (the list owner's own login session), which a customer cannot
 * give. It is withdrawn through price_sync.json `withdrawn: true` (the D-0427 mechanism, data only). The stale-card guard (D-0428 context) is reused unchanged.
 */
vi.stubGlobal("fetch", () => { throw new Error("a real network call was attempted"); });

const TARGET = "tikhub.x.douyin-web-fetch-user-collects-videos";
const PLAN_CHANGED_AR = "تغيّر سعر الخطة عن المخزّن؛ أعد التخطيط.";
const SYNC = path.join(process.cwd(), "data/treg/price_sync.json");

const now = () => loadTregCatalog({ syncFile: SYNC });
/** the same committed files with every withdrawal EXCEPT the target (what main sells before this change) */
const before = (): TregCatalog => {
  const c = loadTregCatalog({ syncFile: SYNC });
  c.withdrawnIds = new Set([...(c.withdrawnIds ?? [])].filter((id) => id !== TARGET));
  return c;
};
const sellableIds = (c: TregCatalog) => c.endpoints.filter((e) => isSellable(e.id, c)).map((e) => e.id);
const siblingsOf = (c: TregCatalog) => c.endpoints.filter((e) => e.id !== TARGET && e.provider === c.byId.get(TARGET)!.provider && e.platform === c.byId.get(TARGET)!.platform);

const stage = (key: string, endpointId: string, usd: number, parent: string | null = null): PricedStage => ({
  key, title_ar: "فيديوهات", endpoint_id: endpointId, parent_key: parent, expected_rows: 10, planned_rows: 10,
  measured_cost_per_row_usd: usd, measured_from_calls: [], deliver: true, columns: [], sample_rows: [], measured_by: [],
} as unknown as PricedStage);
const card = (stages: PricedStage[], extra: Partial<PricedPlan> = {}): PricedPlan => {
  const price = priceMissionByCode(stages.map((s) => ({ rows: s.planned_rows, costPerRowUsd: s.measured_cost_per_row_usd, deliver: s.deliver })));
  return { summary_ar: "فيديوهات", stages, price: { ...price, pricedUnder: CATALOG_PRICE_REV }, ...extra } as PricedPlan;
};
const mission = (plan: PricedPlan) => ({ plan, id: "msn_dy", user_id: "user_dy" });

describe("DT-20261214-douyin-collects-withdraw (data only)", () => {
  it("D0 the target is in the catalog data, withdrawn, and the file entry is exactly the baseline price (a withdrawal re-prices nothing)", () => {
    const c = now();
    const e = c.byId.get(TARGET)!;
    expect(e).toBeDefined();
    expect(e.method).toBe("GET");
    // DT-20261229-RETIRED-41: TREG also retired 10 tikhub tools (3 of them douyin); they are withdrawn beside the target
    const tikhubRetired = RETIRED_41.filter((id) => id.startsWith("tikhub."));
    expect(tikhubRetired).toHaveLength(10);
    expect([...(c.withdrawnIds ?? [])].filter((id) => id.startsWith("tikhub.")).sort()).toEqual([TARGET, ...tikhubRetired].sort());
    const entries = (JSON.parse(readFileSync(SYNC, "utf8")) as { revision: number; entries: Array<{ id: string; was?: { unit: string; usd: number }; withdrawn?: boolean; since?: string }> });
    const entry = entries.entries.find((x) => x.id === TARGET)!;
    expect(entry).toEqual({ id: TARGET, was: { unit: "call", usd: 0.001 }, withdrawn: true, since: "2026-12-14" });
    expect(entry.was).toEqual({ unit: loadTregPriceBaseline().byId.get(TARGET)!.cost?.unit, usd: loadTregPriceBaseline().byId.get(TARGET)!.cost?.usd });
    expect(entries.entries.map((x) => x.id)).toEqual([...entries.entries.map((x) => x.id)].sort()); // sorted, as the loader demands
    expect(entries.entries.filter((x) => x.id === TARGET)).toHaveLength(1); // DT-20261219-treg-undercharge-sweep: the file now has ids that sort after tikhub (wiza.*), so the entry is found by id, not by position
    expect(entries.revision).toBe(CATALOG_PRICE_REV); // a withdrawal bumps no revision (5 then; 6 since DT-20261216-treg-repricing)
    expect(CATALOG_PRICE_REV).toBe(20); // DT-20270101-PRICE-REV20 CHANGED: revision 20, +15 entries (stamp and count only for this assertion). Earlier: DT-20261230-TREG-DRIFT CHANGED: revision 19, +21 entries (stamp and count only for this assertion); earlier: DT-20261229-PRICE-REV18 CHANGED (D-0982): revision 18, +25 entries (stamp and count only for this assertion); OPS-TREG-price-rev17 (D-0838): revision 17 (stamp only for this assertion); // OPS-TREG-price-rev16 (D-0810): revision 16 (4 price_sync entries sinceRev 16 + 3 limadata declared corrections sinceRev 16; stamp only for this assertion); // OPS-TREG-price-rev15 (D-0796): revision 15 (22 DFS per_result entries rewritten to a per-record price with a call fee, sinceRev 15; stamp only for this assertion); // OPS-TREG-price-rev14 (PART 2, D-0788): revision 14 (Akta cap-only, DFS serp organic 0.004, 3 leadsforge ids priced; DFS + leadsforge sinceRev 14, stamp only for this assertion); OPS-TREG-price-rev13 (A1, D-0781): revision 13 (7 Findymail finder rows, sinceRev 13; the employees price moved by the declared correction, sinceRev 13); OPS-TREG-price-rev12: revision 12 (13 TREG price rises, 2 hold ids, 2 SpyFu row maxima, all sinceRev 12); OPS-TREG-cloro-reprice: revision 11 (5 Cloro prices lose TREG's sync surcharge, sinceRev 11); DT-20261219-treg-undercharge-sweep: revision 10 (D-0651: 113 TREG price rows with sinceRev 10, 622 cap-only rows with no price move); DT-20261219-diffbot-facet-cap: revision 9 (2 diffbot search caps, sinceRev 9); DT-20261218-treg-rev8-holds: revision 8 (3 TREG row bills with sinceRev 8: icypeas x2, leadsforge phone bulk); DT-20261218-treg-price-holds: revision 7 (D-0649: 47 TREG billing entries with sinceRev 7, the crawl minimum per call);
  });

  it("D1 the id is not sellable, not usable (funded or not), not in the sellable set, and not a planner candidate for its own capability", () => {
    const c = now();
    const e = c.byId.get(TARGET)!;
    expect(isSellable(TARGET, c)).toBe(false);
    expect(sellableIds(c)).not.toContain(TARGET);
    expect(usableEndpoint(e, c, null, false)).toBe(false);
    expect(usableEndpoint(e, c, null, true)).toBe(false);
    for (const opts of [{}, { alsoSearch: true, hasSource: true }, { includeFunded: true }]) {
      expect(candidatesFor(c, null, e.platform, capabilityOf(e), 8, opts).map((x) => x.id), JSON.stringify(opts)).not.toContain(TARGET);
    }
  });

  it("D1 COUNTER before this change the same id WAS sellable and usable (the test sees the withdrawal, not an empty catalog)", () => {
    const m = before();
    expect(isSellable(TARGET, m)).toBe(true);
    expect(usableEndpoint(m.byId.get(TARGET)!, m, null, true)).toBe(true);
  });

  it("D2 COUNTER exactly one endpoint left the sellable set; every other tikhub douyin endpoint is sellable, usable and priced as before", () => {
    const c = now();
    const m = before();
    const gone = sellableIds(m).filter((id) => !sellableIds(c).includes(id));
    expect(gone).toEqual([TARGET]);
    expect(sellableIds(m).length - sellableIds(c).length).toBe(1);
    expect(sellableIds(c).filter((id) => !sellableIds(m).includes(id))).toEqual([]); // nothing was added
    const sib = siblingsOf(c);
    expect(sib.length).toBe(283); // the snapshot holds 284 tikhub douyin endpoints; 283 remain
    // DT-20261229-RETIRED-41: the 3 retired Xingtu siblings are not sellable on either side of this comparison; the other 280 are
    const retiredSiblings = ["tikhub.x.douyin-xingtu-search-kol-v1", "tikhub.x.douyin-xingtu-v2-get-author-touch-distribution", "tikhub.x.douyin-xingtu-v2-get-excellent-case-category-list"];
    expect(sib.filter((e) => !isSellable(e.id, c)).map((e) => e.id).sort()).toEqual(retiredSiblings);
    expect(sib.filter((e) => isSellable(e.id, c))).toHaveLength(280);
    for (const e of sib) {
      expect(isSellable(e.id, c), e.id).toBe(!retiredSiblings.includes(e.id));
      expect(e.cost, e.id).toEqual(m.byId.get(e.id)!.cost);
    }
    expect(JSON.stringify(c.endpoints)).toBe(JSON.stringify(m.endpoints)); // the data of every endpoint is byte-identical: only the withdrawn set differs
  });

  it("D3 a stale card that still names the id (a stage, a recipe's next tool, a contact step's finder) is refused at approval with plan_changed before any quote, hold or reserve: 0 points", async () => {
    const live = sibling();
    const viaStage = card([stage("collects", TARGET, 0.001)]);
    const mixed = card([stage("videos", live, 0.001), stage("collects", TARGET, 0.001)]);
    const viaRecipe = card([{ ...stage("videos", live, 0.001), engine: { endpoint_id: live, params: {}, cursor_param: null, map_code: "", map_file_id: "p", parent_binding: null, alternatives: [{ endpoint_id: TARGET, params: {} }] } } as unknown as PricedStage]);
    for (const plan of [viaStage, mixed, viaRecipe]) {
      expect(planUsesWithdrawnEndpoint(plan), JSON.stringify(plan.stages.map((s) => s.endpoint_id))).toBe(true);
      expect(planNeedsRequote(plan)).toBe(true);
      const m = fakeMoneyClient();
      expect(await approveMission(m.client, mission(plan))).toEqual({ ok: false, code: "plan_changed", messageAr: PLAN_CHANGED_AR });
      expect(m.calls).toEqual([]);
      expect(m.ledger.map((r) => [r.type, r.delta])).toEqual([["topup", 100_000]]);
      expect([...m.jobs.values()]).toEqual([]);
    }
  });

  it("D3 COUNTER a card on another tikhub douyin endpoint is not refused by the guard and approves; with no withdrawal in the set the guard is inert", async () => {
    const live = sibling();
    const ok = card([stage("videos", live, 0.001)]);
    expect(planUsesWithdrawnEndpoint(ok)).toBe(false);
    expect(planNeedsRequote(ok)).toBe(false);
    const m = fakeMoneyClient();
    expect(await approveMission(m.client, mission(ok))).toMatchObject({ ok: true });
    expect(planUsesWithdrawnEndpoint(card([stage("collects", TARGET, 0.001)]), new Set())).toBe(false);
  });

  it("D4 the pin and the file agree, and the id is named in data only: not in src/, agent/src/ or scripts/", () => {
    expect(createHash("sha256").update(readFileSync(SYNC)).digest("hex")).toBe(PRICE_SYNC_SHA256);
    for (const dir of ["src", "agent/src", "scripts"]) {
      const hit = spawnHits(dir);
      expect(hit, dir).toEqual([]);
    }
  });
});

function sibling(): string {
  const c = now();
  const t = c.byId.get(TARGET)!;
  const e = c.endpoints.find((x) => x.id !== TARGET && x.provider === t.provider && x.platform === t.platform && isSellable(x.id, c))!;
  return e.id;
}
function spawnHits(dir: string): string[] {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { spawnSync } = require("node:child_process") as typeof import("node:child_process");
  const r = spawnSync("git", ["grep", "-l", "-e", "fetch-user-collects-videos", "-e", "fetch_user_collects_videos", "--", dir], { cwd: process.cwd(), encoding: "utf8" });
  return (r.stdout || "").split("\n").filter(Boolean);
}

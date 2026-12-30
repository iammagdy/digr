import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { assertBoundReplay, replay, type ReplayResult } from "./helpers/agentReplay";
import { dispatcher, planFlow, SECTOR_WORLD } from "./helpers/g1World";
import { g1 } from "./helpers/g1World";
import { planStageWeights } from "../src/lib/agentMission/stageWeights";
import { independentStageCharge } from "./helpers/independentStageCharge";

beforeEach(() => vi.stubEnv("JOB_MAX_POINTS_CAP", ""));
afterEach(() => vi.unstubAllEnvs());

/**
 * DT-20261118-09 FIX1, the proof QA asked for: the two company worlds of the byte-identical tests (g1, g2) and the three of the Stage 3 test (g1, g2, the live words of msn_7539) give the SAME money on this branch as on main
 * cb11ecb1 (the code before DT-09). «The same money» is every NUMBER of what the worlds hand to the money functions and store: the quote's items, prices, holds, reserve, unit price, the settlement, the charge, the release, the
 * rows and points of the mission and of the plan's price; every number, by its path. The text of a summary and the ids and hashes derived from it are strings and are not compared (DT-09 changed a headline, and the quote id and
 * hash hash that headline). The «before» numbers (tests/fixtures/dt09-money-before.json) were written by this very file on `origin/main` cb11ecb1: DT09_WRITE_MONEY_BEFORE=1 npx vitest run tests/dt09-money-unchanged.test.ts
 * A change of any amount, in any of the worlds, fails the test with the paths that moved.
 * LIMITS (Gate 2 r2 P2): the real settlement SQL (settle_job_atomic) is NOT exercised here (the worlds run on the money fake), and a pricing branch these worlds never reach (the legacy price function's reserve margin, the settlement's min()) is not covered by this proof.
 */
// D-0117 CHANGED (DT-20261119-06 PART B, Megz's decision: a delivered person is charged only if a contact the customer asked for reached the file): in the five company worlds the finders find nothing, so the 10 people are delivered but not charged. The fixture was re-written on the PART B branch: the ONLY numbers that moved are `mission.charged` 2,234 -> 745 and `money[3].args.p_new_delivered_units` 15 -> 5 in each of the five worlds (git diff of the fixture shows exactly these 10 lines); every price, hold, reserve, unit and the plan price are unchanged.
// D-0404 CHANGED (DT-20261203-no-minimum, Megz: no minimum): the fixture was re-written on the no-minimum branch. In each of the five worlds the ONLY numbers that moved are `plan.price.minChargePoints` and `plan.price.settings.minChargePoints` 200 -> 0, and the new sealed marker `plan.price.freeSourceUnitPoints` 5.5 was added; no amount, hold, reserve, unit, charge or release moved (these worlds are priced above the old minimum).
// DT-20261212-catalog-cost-drift PR-2 CHANGED (D-0555, revision 5): the companies stage of the five worlds is tomba.companies.search.reveal, now $0.0089 a page (D-0549) instead of the $0.0005 sample: in each world the ONLY numbers re-written are the price stamp (pricedUnder 4 -> 5) and the price chain of one more $0.0084 of provider cost (providerCostUsd 0.380142 -> 0.388542: unit 148.918671 -> 151.998671, max charge 2,234 -> 2,280, hold 2,569 -> 2,622, the quote's unit and total); the D-0429 charge follows from the independent helper (tests/helpers/independentStageCharge.ts restates the declared floor): 349 -> 395.
// DT-20261218-treg-price-holds CHANGED (revision 7, D-0649): in each of the five worlds the ONLY number re-written is the price stamp `plan.price.pricedUnder` 6 -> 7 (5 lines); the companies stage (tomba) is not a revision-7 entry, so no price, hold, reserve, unit, charge or release moved.
// DT-20261218-treg-rev8-holds CHANGED (revision 8): in each of the five worlds the ONLY number re-written is the price stamp `plan.price.pricedUnder` 7 -> 8 (5 lines); no world uses a revision-8 id (icypeas, leadsforge phone bulk), so no price, hold, reserve, unit, charge or release moved.
// DT-20261219-diffbot-facet-cap CHANGED (revision 9): in each of the five worlds the ONLY number re-written is the price stamp `plan.price.pricedUnder` 8 -> 9 (5 lines); no world uses a diffbot search id, so no price, hold, reserve, unit, charge or release moved.
// DT-20261219-treg-undercharge-sweep CHANGED (revision 10, D-0651): the price chain of each of the five worlds moves by one cause only: the blitzapi contact finders the price reads (email.find, phone.find, enrich, email.reverse, phone.reverse are revision-10 rises 0.000495 -> 0.001 a record, TREG's published credit). Proof: with those five blitzapi finder rows set back to 0.000495 (and nothing else), the ONLY moved number is the stamp pricedUnder 9 -> 10. Re-written per world (14 numbers): pricedUnder 9 -> 10, providerCostUsd/totalCostUsd 0.388542 -> 0.390231, unit 151.998671 -> 152.618177, max charge 2,280 -> 2,290, hold/reserve 2,622 -> 2,633 and the quote's unit and total. The charge (395) did not move: the people carry no contact (D-0117).
// OPS-TREG-cloro-reprice CHANGED (revision 11): only the price stamp pricedUnder 10 -> 11 was re-pinned; the run where ONLY the stamps were 11 (no Cloro price moved) gives the same pins byte for byte, so rows, prices, holds and money are unchanged.
// OPS-TREG-price-rev12 CHANGED (revision 12): the five company worlds move 14 numbers each, and only because anyapi.linkedin.email.work.find rose 0.011 -> 0.012 (+1.7%, CTO approval D-0722 ruling 2 under D-0572/D-0719): unit 152.618177 -> 155.236717, reserved 2633 -> 2678, max charge 2290 -> 2329, provider cost 0.39023 -> 0.39737 USD, plus the stamp 11 -> 12. mission.charged keeps main's 745 (the d0429 independent stage charge is compared against it). The other four rises tested one by one (jobs.full, article, tiktok_shop.creator, channel_contact) move the stamp only.
// OPS-TREG-price-rev13 CHANGED (revision 13, D-0719 + D-0781, OWNER APPROVAL as rev 12): in each of the five worlds the ONLY number re-written is the price stamp plan.price.pricedUnder 12 -> 13 (5 lines); the worlds use no Findymail id, so no price, hold, reserve, unit, charge or release moved. Proof: the revert test (CATALOG_PRICE_REV, the sha and the file revision set back to 12, nothing else) gives the stamp-12 fixture byte for byte.
// OPS-TREG-price-rev16 CHANGED (revision 16, D-0810): only the price stamp pricedUnder 15 -> 16 was re-pinned in tests/fixtures/dt09-money-before.json (5 places, one per world); every other number is byte-identical (the test compares every number by its path).
// OPS-TREG-price-rev17 CHANGED (revision 17, D-0838): only the stamp pricedUnder 16 -> 17 (5 lines); the worlds use no revision-17 id, so no price, hold, reserve, unit, charge or release moved.
// DT-20261229-PRICE-REV18 CHANGED (D-0982): only the price stamp pricedUnder 17 -> 18 was re-pinned in tests/fixtures/dt09-money-before.json; every other number is byte-identical.
const FIXTURE = new URL("./fixtures/dt09-money-before.json", import.meta.url);
const LIVE_7539 = "عايز ٥ شركات مصرية في قطاع الكهروميكانيكا، ومعاهم صناع القرار";
beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-05T13:21:11Z"), shouldAdvanceTime: true }); });
afterEach(() => { vi.useRealTimers(); });

const TIME_OR_RANDOM = /(_ms|_at|_hash)$|^(at|ts|created|startedAt|beat_at)$|expires|duration|latency/i;
/** every number (and boolean) of a value, by its path; strings are the text and the ids and are left out; clocks are left out */
export function numbersOf(value: unknown, path = "", out: Record<string, number | boolean> = {}): Record<string, number | boolean> {
  if (typeof value === "number" || typeof value === "boolean") { out[path] = value; return out; }
  if (Array.isArray(value)) { value.forEach((v, i) => numbersOf(v, `${path}[${i}]`, out)); return out; }
  if (value && typeof value === "object") for (const [k, v] of Object.entries(value as Record<string, unknown>)) if (!TIME_OR_RANDOM.test(k)) numbersOf(v, path ? `${path}.${k}` : k, out);
  return out;
}
/** what a world hands to the money and stores about it */
export function moneyOf(r: ReplayResult): Record<string, number | boolean> {
  const m = r.mission as unknown as Record<string, unknown>;
  const plan = (m.plan ?? {}) as { price?: unknown; stages?: unknown[] };
  return {
    ...numbersOf({ delivered: m.delivered_units, charged: m.charged_points, reserved: m.reserved_points, unit: m.unit_price_points }, "mission"),
    ...numbersOf(plan.price, "plan.price"),
    ...numbersOf(plan.stages, "plan.stages"),
    ...numbersOf(r.money.legacyMoneyTrace().map((c: unknown) => { const x = c as { name?: string; args?: unknown }; return { name: x.name, args: x.args }; }), "money"),
    "money.calls": r.money.legacyMoneyTrace().length,
  };
}
export const moved = (before: Record<string, number | boolean>, now: Record<string, number | boolean>): string[] =>
  [...new Set([...Object.keys(before), ...Object.keys(now)])].sort().filter((k) => before[k] !== now[k]).map((k) => `${k}: ${String(before[k])} -> ${String(now[k])}`);

const WORLDS: Record<string, () => Promise<ReplayResult>> = {
  flags_off_g1: () => g1({}),
  flags_off_g2: () => g1({ sector: "petroleum" }),
  stage3_g1: () => replay({ request: SECTOR_WORLD.electromechanical.request, planning: planFlow("electromechanical"), execution: () => [], answers: Array.from({ length: 200 }, () => dispatcher({})) }),
  stage3_g2: () => replay({ request: SECTOR_WORLD.petroleum.request, planning: planFlow("petroleum"), execution: () => [], answers: Array.from({ length: 200 }, () => dispatcher({ sector: "petroleum" })) }),
  stage3_live_7539: () => replay({ request: LIVE_7539, planning: planFlow("electromechanical"), execution: () => [], answers: Array.from({ length: 200 }, () => dispatcher({})) }),
};

/**
 * D-0429 CHANGED (DT-20261203-blended-settle): a mixed card's quote carries its stage weights, and a delivery the weights make cheaper states its split and is charged by weight. In these worlds the 10 people
 * carry no contact (D-0117), so 5 companies + 0 billable people are charged at the companies' own share: 745 → 349. ONLY these paths may move: the new weight and split keys, and the charge, which must be
 * exactly the charge the independent helper (tests/helpers/independentStageCharge.ts) computes from the plan's raw stage fields and the split; any other move still fails.
 */
const D0429_SHAPE = /^money\[\d+\]\.args\.(p_items\[0\]\.stageWeights\.[A-Za-z0-9_]+\.(w|rows)|p_units\.[A-Za-z0-9_]+): undefined -> \d+$/;
function d0429Charge(r: ReplayResult, before: Record<string, number | boolean>): string[] {
  const split = ([...r.money.receipts.values()][0] as { stage_billable?: Record<string, number> } | undefined)?.stage_billable;
  const m = r.mission as unknown as { plan: Parameters<typeof planStageWeights>[0]; unit_price_points: number; reserved_points: number };
  const weights = planStageWeights(m.plan);
  if (!split || !weights) return [];
  const charge = independentStageCharge(m.plan as never, Number(m.unit_price_points), Number(m.reserved_points), split);
  return [`mission.charged: ${String(before["mission.charged"])} -> ${charge}`];
}

describe("every amount, point, hold, charge and release of the company worlds is what main gave", () => {
  const writing = process.env.DT09_WRITE_MONEY_BEFORE === "1";
  const before: Record<string, Record<string, number | boolean>> = !writing && existsSync(FIXTURE) ? JSON.parse(readFileSync(FIXTURE, "utf8")) : {};
  const collected: Record<string, Record<string, number | boolean>> = {};
  for (const [name, make] of Object.entries(WORLDS)) {
    it(name, async () => {
      const result = await make();
      assertBoundReplay(result);
      const now = moneyOf(result);
      collected[name] = now;
      if (writing) { writeFileSync(FIXTURE, `${JSON.stringify({ ...(existsSync(FIXTURE) ? JSON.parse(readFileSync(FIXTURE, "utf8")) : {}), [name]: now }, null, 1)}\n`); return; }
      expect(before[name], `no «before» numbers for ${name}`).toBeDefined();
      expect(Object.keys(now).length, "the world must hand real numbers to the money").toBeGreaterThan(20);
      expect(moved(before[name], now).filter((line) => !D0429_SHAPE.test(line))).toEqual(d0429Charge(result, before[name]));
    }, 60_000);
  }
  it("the comparison itself sees a change of one amount (the mutant of the proof): +1 point on any number fails it, a missing number fails it", () => {
    const a = { "mission.reserved": 2569, "money[0].args.p_items[0].unit": 10.5, "money.calls": 5 };
    expect(moved(a, { ...a })).toEqual([]);
    expect(moved(a, { ...a, "mission.reserved": 2570 })).toEqual(["mission.reserved: 2569 -> 2570"]);
    expect(moved(a, { "mission.reserved": 2569, "money.calls": 5 })).toEqual(["money[0].args.p_items[0].unit: 10.5 -> undefined"]);
  });
});

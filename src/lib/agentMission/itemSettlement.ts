import { AGENT_JOB_POINTS_CAP } from "./constants";
import { isSplitBasket, shapeOf } from "./basketShape";
import type { ContactStep } from "./contactFinders";
import { stagePriceInputs, type PricedStage } from "./plan";
import { carriedRevision, priceMissionByCode, stageWeightsOf, unitMicro, type MissionPriceResult, type StagePriceInput } from "./price";
import { estimatedGroupKeys } from "./stageUnits";

/**
 * DT-20261212-iran-split-p0 A (D-0566/D-0567/D-0570): A CARD OF SEVERAL ITEMS WHERE AN ITEM IS A TREE SETTLES EACH ITEM AT ITS OWN PRICE. The contract is sealed in the accepted quote (`itemSettlement`)
 * together with the mode lock (`stageUnitsPoints` = ITEM_SETTLEMENT_MODE_LOCK, so every older finalizer refuses it before any write). Per item i, with u_i its exact unit in micro-points, D_i its rows sold,
 * n_k the billable rows of each of its stages and w_k their weights (w = 1 for a one-delivered-stage item):
 *
 *   charge_i = min( ceil(u_i x D_i x sum(n_k x w_k) / (1e6 x sum(rows_k x w_k))),  ceil(u_i x n_i / 1e6),  reserve_i,  cap )      (0 when n_i = 0)
 *   charge   = min( sum(charge_i), the hold, cap )
 *
 * which is each item's standalone settlement summed. The database function settle_job_by_items_atomic (20261212010000) does the same integer arithmetic; the tests run both on the same scenarios.
 * Any card that does not prove its contract (null below) stays refused as one basket (basketShape.ts SPLIT_BASKET_END_AR).
 */
export interface ItemSettlementItem { key: string; unit_micro: number; reserve: number; stages: Record<string, { w: number; rows: number }> }
export interface ItemSettlement { v: 1; items: ItemSettlementItem[] }

/** v2 lock 1: written as the quote item's `stageUnitsPoints`; never a number, so no older finalizer can settle an itemized hold. */
export const ITEM_SETTLEMENT_MODE_LOCK = { base: "item_settlement_v1", estimated: "item_settlement_v1" } as const;
/** v3: the capability the worker states on each beat and in each claim call. */
export const ITEM_SETTLEMENT_CAP = "item_settlement_v1";

/** The TS twin of SQL `agent_quote_item_itemized` (20261212020000): the item carries a contract OR the exact mode lock. Used by the test store's claim. */
export function isItemizedQuoteItem(item: unknown): boolean {
  if (!item || typeof item !== "object") return false;
  const o = item as Record<string, unknown>;
  if ("itemSettlement" in o) return true;
  const lock = o.stageUnitsPoints as Record<string, unknown> | null | undefined;
  return !!lock && typeof lock === "object" && !Array.isArray(lock) && Object.keys(lock).length === 2
    && lock.base === ITEM_SETTLEMENT_MODE_LOCK.base && lock.estimated === ITEM_SETTLEMENT_MODE_LOCK.estimated;
}

type PlanLike = { stages?: ReadonlyArray<PricedStage> | null; price?: MissionPriceResult | null; contact_steps?: ReadonlyArray<ContactStep> } | null | undefined;

const equal = (a: unknown, b: unknown): boolean => {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => equal(v, b[i]));
  const fields = (o: object) => Object.entries(o).filter(([, v]) => v !== undefined);
  const left = fields(a);
  const right = new Map(fields(b));
  return left.length === right.size && left.every(([k, v]) => right.has(k) && equal(v, right.get(k)));
};

const sameSet = (a: ReadonlyArray<string>, b: ReadonlyArray<string>): boolean => a.length === b.length && new Set(a).size === a.length && a.every((k) => b.includes(k));

/** The sealed contract of a tree card, or null (the card stays refused) unless every condition of A-PLAN §Step 2 holds. Recomputed from the stages: a forged or stale seal gives null. */
export function itemSettlementOf(plan: PlanLike): ItemSettlement | null {
  try {
    const stages = plan?.stages;
    const price = plan?.price;
    if (!Array.isArray(stages) || !price) return null;
    // 1. only the follow-up shapes carry a contract; root-only cards keep D-0543
    if (!isSplitBasket(stages)) return null;
    // 2. a well-formed graph whose trees cover every stage (no helper root outside the items)
    const shape = shapeOf(stages);
    if (shape.kind !== "ok") return null;
    const covered = shape.items.flatMap((i) => i.stageKeys);
    if (!sameSet(covered, stages.map((s) => s.key))) return null;
    // 3. priced item by item, one priced item per tree
    const items = price.items;
    if (price.rule !== 2 || !Array.isArray(items) || items.length < 2 || items.length !== shape.items.length) return null;
    const trees = items.map((item) => shape.items.find((t) => Array.isArray(item?.stageKeys) && sameSet(item.stageKeys, t.stageKeys)));
    if (trees.some((t) => t === undefined) || new Set(trees.map((t) => t!.rootKey)).size !== trees.length) return null;
    // 4. no estimated people group, no listed item, no execution funding (v1 fence)
    if (estimatedGroupKeys(stages).size !== 0) return null;
    if (items.some((i) => i.listedRate !== undefined) || price.executionFundingApplied) return null;
    // 5. the stored price is the one the code computes again
    const inputs = stagePriceInputs(stages, plan?.contact_steps);
    const again = priceMissionByCode(inputs, { settings: price.settings, freeSourceUnitPoints: carriedRevision(price).freeSourceUnitPoints });
    if (!equal(again.items ?? null, items) || again.unitPricePoints !== price.unitPricePoints || again.reservePoints !== price.reservePoints || again.deliveredRows !== price.deliveredRows) return null;
    // 6. each item's own stages and weights
    const index = new Map(stages.map((s, i) => [s.key, i] as const));
    const seen = new Set<string>();
    const out: ItemSettlementItem[] = [];
    for (const [n, item] of items.entries()) {
      const own = item.stageKeys.map((k) => index.get(k)!);
      const ownInputs: StagePriceInput[] = own.map((i) => { const { itemKey: _item, ...rest } = inputs[i]; return rest; });
      const delivered = own.filter((i) => stages[i].deliver && Math.floor(stages[i].planned_rows) > 0);
      let weights: Record<string, { w: number; rows: number }> | null;
      if (delivered.length === 1) weights = { [stages[delivered[0]].key]: { w: 1, rows: Math.floor(stages[delivered[0]].planned_rows) } };
      else if (delivered.length >= 2) weights = stageWeightsOf(ownInputs, own.map((i) => stages[i].key));
      else weights = null;
      if (weights === null) return null;
      const rows = Object.values(weights).reduce((s, x) => s + x.rows, 0);
      if (rows !== item.deliveredRows) return null;
      const u = unitMicro(item.unitPricePoints);
      if (!Number.isSafeInteger(u) || u <= 0) return null;
      if (!Number.isSafeInteger(item.reservePoints) || item.reservePoints <= 0) return null;
      for (const k of Object.keys(weights)) { if (seen.has(k)) return null; seen.add(k); }
      out.push({ key: trees[n]!.rootKey, unit_micro: u, reserve: item.reservePoints, stages: weights });
    }
    if (out.reduce((s, i) => s + i.reserve, 0) !== price.reservePoints) return null;
    if (out.reduce((s, i) => s + Object.values(i.stages).reduce((r, x) => r + x.rows, 0), 0) !== price.deliveredRows) return null;
    return { v: 1, items: out };
  } catch {
    return null;
  }
}

/** True when the card may not be published, saved or approved: a split basket (basketShape.ts) that does not carry a proven item contract. Every writer and preflight uses this one predicate. */
export function refusesBasket(plan: PlanLike): boolean {
  return isSplitBasket(plan?.stages) && itemSettlementOf(plan) === null;
}

/**
 * The billable rows of EVERY contract stage (zeros stated), by the exact rule of the SQL (20261212010000 §3b): a counted stage outside the contract with a nonzero count, a value below 0 or above
 * min(physical, planned rows), or a sum other than the billed rows gives null (the worker refuses the delivery: it never builds a split the database refuses).
 */
export function itemBillableOf(c: ItemSettlement, counts: Readonly<Record<string, number>>, unbilledByStage: Readonly<Record<string, number>>, billed: number): Record<string, number> | null {
  const rowsOf = new Map<string, number>();
  for (const item of c.items) for (const [k, s] of Object.entries(item.stages)) rowsOf.set(k, s.rows);
  for (const [k, v] of Object.entries(counts)) if (!rowsOf.has(k) && v !== 0) return null;
  const out: Record<string, number> = {};
  let sum = 0;
  for (const [k, rows] of rowsOf) {
    const phys = counts[k] ?? 0;
    const unbilled = unbilledByStage[k] ?? 0;
    if (!Number.isSafeInteger(phys) || !Number.isSafeInteger(unbilled)) return null;
    const n = phys - unbilled;
    if (!Number.isSafeInteger(n) || n < 0 || n > Math.min(phys, rows)) return null;
    out[k] = n;
    sum += n;
  }
  return sum === billed ? out : null;
}

const B0 = BigInt(0);
const B1 = BigInt(1);
const MICRO = BigInt(1_000_000);
const ceilDiv = (a: bigint, b: bigint): bigint => (a + b - B1) / b;
const least = (...v: bigint[]): bigint => v.reduce((a, b) => (b < a ? b : a));

/** What the database charges for an itemized delivery (the same integer arithmetic as settle_job_by_items_atomic); 0 when nothing billable was delivered. */
export function itemSettlementCharge(input: { contract: ItemSettlement; billable: Readonly<Record<string, number>>; reservedPoints: number; capPoints?: number }): number {
  const cap = BigInt(Math.max(0, Math.floor(input.capPoints ?? AGENT_JOB_POINTS_CAP)));
  let total = B0;
  for (const item of input.contract.items) {
    const u = BigInt(item.unit_micro);
    let n = B0, d = B0, num = B0, den = B0;
    for (const [k, { w, rows }] of Object.entries(item.stages)) {
      const nk = BigInt(Math.max(0, Math.floor(input.billable[k] ?? 0)));
      n += nk; d += BigInt(rows); num += nk * BigInt(w); den += BigInt(rows) * BigInt(w);
    }
    if (n === B0 || den === B0) continue;
    total += least(ceilDiv(u * d * num, MICRO * den), ceilDiv(u * n, MICRO), BigInt(item.reserve), cap);
  }
  return Number(least(total, BigInt(Math.max(0, Math.floor(input.reservedPoints))), cap));
}

/** v2: the worker-proved admission (agent_item_settlement_ready, 3c). Only `true` counts; an error, a missing function or any other answer is «not ready». */
export async function itemSettlementReady(client: any): Promise<boolean> {
  try {
    const res = await client.rpc("agent_item_settlement_ready");
    return !res?.error && res?.data === true;
  } catch {
    return false;
  }
}

import type { PricedStage } from "./plan";

/**
 * DT-20261206-split-two-stage-baskets (D-0483, D-0484): A CARD THAT MUST NOT BE SOLD AS ONE BASKET. A card of two or more items where one item has a follow-up stage (a stage that reads its
 * parent's rows) settles that item on the basket's blended unit, which can charge it far above its own card (HoCR main-exposure replay: 10,860 vs 6,371). Until each item settles at its own
 * price, such a card is never published, never saved by an edit and never approved: the customer is told to send each part on its own, nothing held.
 * Read from the stages' own structure only (roots and parent links): no platform, no provider, no words.
 * DT-20261212-iran-split-p0 A: the fences call `refusesBasket` (itemSettlement.ts): such a card is refused only when it carries no proven item settlement contract.
 */
export const SPLIT_BASKET_END_AR = "ما قدرناش نجهّز خطة للأجزاء مع بعض. لم يُخصم منك شيء. ابعت كل جزء في رسالة لوحده.";

type ShapeStage = Pick<PricedStage, "key" | "parent_key" | "deliver" | "planned_rows">;
export interface BasketItem { rootKey: string; stageKeys: string[] }
export type BasketShape = { kind: "malformed" } | { kind: "ok"; items: BasketItem[] };

const delivers = (s: ShapeStage): boolean => s.deliver === true && Math.floor(Number(s.planned_rows) || 0) > 0;

/**
 * The items of a card: the roots whose tree has a stage that delivers rows (an undelivered bridge above delivered reviews counts; a tree that delivers nothing is a helper, not an item, and is
 * ignored). `malformed` (a duplicate key, a parent that is not a stage of the card, a cycle, a stage that is its own parent) at any size: the caller fails closed.
 */
export function shapeOf(stages: ReadonlyArray<ShapeStage>): BasketShape {
  const byKey = new Map<string, ShapeStage>();
  for (const s of stages) {
    const key = String(s?.key ?? "");
    if (key === "" || byKey.has(key)) return { kind: "malformed" };
    byKey.set(key, s);
  }
  const rootOf = new Map<string, string>();
  for (const s of stages) {
    const seen = new Set<string>();
    let at = s;
    while (at.parent_key !== null && at.parent_key !== undefined && at.parent_key !== "") {
      if (seen.has(at.key)) return { kind: "malformed" };
      seen.add(at.key);
      const up = byKey.get(at.parent_key);
      if (!up) return { kind: "malformed" };
      at = up;
    }
    rootOf.set(s.key, at.key);
  }
  const trees = new Map<string, ShapeStage[]>();
  for (const s of stages) { const r = rootOf.get(s.key)!; trees.set(r, [...(trees.get(r) ?? []), s]); }
  const items = [...trees.entries()].filter(([, tree]) => tree.some(delivers)).map(([rootKey, tree]) => ({ rootKey, stageKeys: tree.map((s) => s.key) }));
  return { kind: "ok", items };
}

/** True when the card may not be published, saved or approved: a malformed stage graph, or two or more items with one of them carrying a follow-up stage. */
export function isSplitBasket(stages: ReadonlyArray<ShapeStage> | null | undefined): boolean {
  if (!Array.isArray(stages)) return false;
  const shape = shapeOf(stages);
  if (shape.kind === "malformed") return true;
  return shape.items.length >= 2 && shape.items.some((i) => i.stageKeys.length >= 2);
}

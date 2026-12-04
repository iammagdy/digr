import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { BELOW_MINIMUM_AR, CAPACITY_NOTE_AR, WALLET_REPLIES_SHARE, minimumOrderPoints, walletCapacityOf } from "../src/lib/walletEstimate";
import { priceMissionByCode } from "../src/lib/agentMission/price";
import { checkCustomerText } from "../src/lib/agentMission/text";
import walletCosts from "../data/treg/wallet_estimate_costs.json";

/**
 * ROUND 14, item 6: THE WALLET'S ESTIMATE. Live: with 113 points «رصيدك يكفي تقريبًا لـ ٤١٠ تعليق يوتيوب، ٩٦٤ منشور إكس، ٣٥ شركة». Real orders: 20 X tweets cost 200 points, 101 YouTube items cost 97 of a hold of 242; the minimum order is 200 points (the price rule's own minimum).
 * The estimate now comes from `priceMissionByCode` (the plan card's price function, read only, `price.ts` untouched) with the generated cost-per-row snapshot.
 */

describe("below the minimum order there is no estimate, and the page says so", () => {
  // D-0404 (DT-20261203-no-minimum): no 200-point minimum any more; the smallest order is the real hold of ONE row of the cheapest shape (83 points)
  it("the minimum is the hold of the smallest real order, by the price rule", () => {
    expect(minimumOrderPoints()).toBe(83);
    expect(priceMissionByCode([{ rows: 1, costPerRowUsd: walletCosts.postsUsdPerRow, deliver: true }]).reservePoints).toBeGreaterThanOrEqual(minimumOrderPoints());
  });
  it("113 points (the live balance) is an order now; below 83 there is no chip", () => {
    expect(walletCapacityOf(113).kind).toBe("ok");
    expect(walletCapacityOf(0)).toEqual({ kind: "below_minimum", minimumPoints: 83 });
    expect(walletCapacityOf(82)).toEqual({ kind: "below_minimum", minimumPoints: 83 });
    expect(BELOW_MINIMUM_AR(200)).toContain("رصيدك لا يكفي لأصغر طلب");
    expect(BELOW_MINIMUM_AR(200)).toContain("٢٠٠");
    expect(BELOW_MINIMUM_AR(200)).not.toMatch(/[0-9]/);
  });
  it("83 points is an order", () => { expect(walletCapacityOf(83).kind).toBe("ok"); });
});

describe("what is promised is what the plan card's price rule holds", () => {
  const yt = (n: number) => priceMissionByCode([
    { rows: 2, costPerRowUsd: walletCosts.discoveryUsdPerRow, deliver: true },
    { rows: n, costPerRowUsd: walletCosts.commentsUsdPerRow, deliver: true },
    { rows: Math.ceil(n * WALLET_REPLIES_SHARE), costPerRowUsd: walletCosts.repliesUsdPerRow, deliver: true, codeOnly: true },
  ]).reservePoints;
  const x = (n: number) => priceMissionByCode([{ rows: n, costPerRowUsd: walletCosts.postsUsdPerRow, deliver: true }]).reservePoints;
  it.each([200, 242, 500, 1000, 5000])("with %i points each chip is the LARGEST request whose hold fits, by the same function", (points) => {
    const cap = walletCapacityOf(points);
    if (cap.kind !== "ok") throw new Error("expected an estimate");
    const youtube = cap.chips.find((c) => c.id === "youtube-comments")!.records;
    const xposts = cap.chips.find((c) => c.id === "x-posts")!.records;
    expect(yt(youtube)).toBeLessThanOrEqual(points);
    if (youtube < 5000) expect(yt(youtube + 1)).toBeGreaterThan(points);
    expect(x(xposts)).toBeLessThanOrEqual(points);
    if (xposts < 5000) expect(x(xposts + 1)).toBeGreaterThan(points);
  });
  it("never more than a real plan gave: the live YouTube plan held 242 points for 200 comments and 20 replies; the estimate for 242 points is not above 200 comments", () => {
    const cap = walletCapacityOf(242);
    if (cap.kind !== "ok") throw new Error("expected an estimate");
    expect(cap.chips.find((c) => c.id === "youtube-comments")!.records).toBeLessThanOrEqual(200);
  });
  it("no chip is promised for a kind that has no verified card (companies), and no chip is above one job's limit", () => {
    const cap = walletCapacityOf(25_000);
    if (cap.kind !== "ok") throw new Error("expected an estimate");
    expect(cap.chips.map((c) => c.id).sort()).toEqual(["x-posts", "youtube-comments"]);
    for (const c of cap.chips) expect(c.records).toBeLessThanOrEqual(5000);
  });
});

describe("the wallet page uses it", () => {
  const page = readFileSync(new URL("../src/app/dashboard/topup/page.tsx", import.meta.url), "utf8");
  it("walletCapacityOf drives the chips, the old per-record table does not", () => {
    expect(page).toContain("walletCapacityOf(available, smallestHold)");
    expect(page).not.toContain("capacityForPoints");
    expect(page).toContain("wallet-below-minimum");
  });
  it("the sentences pass checkCustomerText", () => {
    for (const t of [BELOW_MINIMUM_AR(200), CAPACITY_NOTE_AR]) expect(checkCustomerText(t, { maxChars: 400 }).issues, t).toEqual([]);
  });
});

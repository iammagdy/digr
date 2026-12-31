import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";
import { buildLiveServicesCatalog, findClassificationRow, getLiveServicesCatalog, isLiveCatalogEndpoint } from "../src/lib/liveServicesCatalog";
import { getSellableCatalogView } from "../src/lib/servicesCatalogView";
import { loadTregCatalog } from "../src/lib/treg/catalog";
import { listedCapabilities, listedCardUnitOf } from "../src/lib/agentMission/listedRate";
import { smallestOrderHoldPoints } from "../src/lib/server/walletSmallestHold";
import { BELOW_MINIMUM_AR, CAPACITY_HEAD_AR, SMALL_ONLY_AR, minimumOrderPoints, walletCapacityOf } from "../src/lib/walletEstimate";
import { priceMissionByCode } from "../src/lib/agentMission/price";
import { checkCustomerText } from "../src/lib/agentMission/text";
import { formatAr } from "../src/lib/arabicDigits";
import { normalizeMissionPricingSettings } from "../src/lib/missionPricing";
import * as planner from "../agent/src/llmPlanner/planner";
import { fakeSupabase } from "./helpers/fakeSupabase";
import WalletPage from "../src/app/dashboard/topup/page";
import type { CatalogEndpoint, TregCatalog } from "../src/lib/treg/catalog";
import type { PricedPlan } from "../src/lib/agentMission/plan";
import { REV10_NEW_ROWS } from "./helpers/rev10NewRows";
import { catalogWithoutRetired41 } from "./helpers/retired41";
import { catalogWithoutRev19, undoRev19InPlace } from "./helpers/rev19";

/**
 * DT-20261204-no-minimum-2 Part 3 (items 1, 3, 5; D-0437): the /services page shows each listed capability's card unit (the reviewed tariff), the wallet
 * learns the smallest request's hold from ONE server-computed number (/api/wallet/history), and the catalog drops the provider name from the one service name.
 * Catalog pricing stays on the server: no provider metadata, listed rate, capability registry or catalog file may be in the import closure of a "use client" file (W5/W6/W7).
 * Real catalog, real assemblePlan (the listed rate is the reviewed fixture, never the helper under test), fakes only for the wallet route.
 */
const catalog = loadTregCatalog();

// ---------------------------------------------------------------- P1/P2 fixture: the 6 listed capabilities (the same fixture route as listed-probe-44d5f038.json)
const RECIPES = [
  { cap: "youtube.search.videos", unit: 5, primary: "youtube.youtube.search.videos", free: true, platform: "youtube", name: "البحث عن فيديوهات بكلمة مفتاحية", oldUnit: 5.5 },
  { cap: "youtube.channel.videos", unit: 5, primary: "youtube.youtube.channel.videos.uploads", free: true, platform: "youtube", name: "فيديوهات قناة", oldUnit: 5.5 },
  { cap: "youtube.video.comments", unit: 0.275, primary: "youtube.youtube.video.comments", free: true, platform: "youtube", name: "التعليقات على فيديو", oldUnit: 5.5 },
  { cap: "tiktok.video.comments", unit: 0.275, primary: "treg.tiktok.video.comments", free: false, platform: "tiktok", name: "التعليقات على فيديو", oldUnit: 2.75 },
  { cap: "facebook.post.comments", unit: 1.034, primary: "treg.facebook.post.comments", free: false, platform: "facebook", name: "التعليقات على منشور", oldUnit: 8.25 },
  { cap: "facebook.user.posts", unit: 3.4485, primary: "treg.facebook.user.posts", free: false, platform: "facebook", name: "المنشورات العامة لحساب", oldUnit: 7.425 },
] as const;

const LISTED_ROWS = new Set(RECIPES.map((r) => `${r.platform}|${r.name}`));

const ep = (id: string): CatalogEndpoint => {
  const e = catalog.byId.get(id);
  if (!e) throw new Error(`not in the catalog: ${id}`);
  return e;
};

const live = () => getLiveServicesCatalog(catalog);
const rowOf = (platform: string, name: string) => {
  for (const sector of live().sectors) {
    for (const p of sector.platforms) {
      if (p.slug !== platform) continue;
      const s = p.services.find((x) => x.nameAr === name);
      if (s) return { sector: sector.id, service: s };
    }
  }
  return undefined;
};

// P1: a qualifying listed recipe through the REAL assemblePlan (LA's L4 fixture route); the rate is the reviewed tariff of the fixture, so the helper under test is NOT fed into the planner
const stepOf = (primary: CatalogEndpoint, free: boolean, rows = 2): any => ({
  step: { key: "items", title_ar: "العناصر", platform: primary.platform, capability: primary.capability, parent: null, deliver: true, count: { total: rows, per_parent: null, all: false } },
  option: { endpoint: primary, params: { q: "ذكاء اصطناعي" }, cursor: null, parent: null, more: [], notCarried: [] },
  mapCode: "return []", columns: [{ key: "id", title_ar: "المعرّف" }], carryKeys: [], sampleRows: [{ id: "1" }], rowsPerPage: 10, callIds: ["call_0001"], hasMore: true,
  ...(free ? { sample: { rowsPerPage: 10, chargedUsd: 0, checkedParams: { q: "ذكاء اصطناعي" } } } : {}),
});
const assemble = (b: any, rate: { unitPoints: number; nounAr: string }): PricedPlan =>
  planner.assemblePlan({ understanding_ar: "طلب", assumptions_ar: [], steps: [b.step] } as any, [b], [], undefined, [], { stageKey: b.step.key, rate, settings: normalizeMissionPricingSettings(undefined), catalog } as any, catalog);

describe("P1: the page unit is the plan card's unit is the reviewed tariff (the helper is not fed into the planner)", () => {
  it.each(RECIPES.map((r) => [r.cap, r] as const))("%s", (_cap, r) => {
    const rate = { unitPoints: r.unit, nounAr: listedCapabilities()[r.cap]!.nounAr };
    const plan = assemble(stepOf(ep(r.primary), r.free), rate);
    // the card unit, read from the plan
    expect(plan.price.listedRate?.unitPoints).toBe(r.unit);
    expect(plan.price.unitPricePoints).toBe(r.unit);
    expect(plan.price.providerFree).toBeUndefined();
    // the helper under test agrees
    expect(listedCardUnitOf(r.cap)).toBe(r.unit);
    // the /services row of this capability shows the same unit
    const row = rowOf(r.platform, r.name);
    expect(row, `${r.platform}|${r.name} must exist on /services`).toBeDefined();
    expect(row!.service.startingUnitPoints).toBe(r.unit);
  });
});

describe("P2: exactly the 6 rows change, to the reviewed tariff", () => {
  it.each(RECIPES.map((r) => [`${r.platform}|${r.name}`, r] as const))("%s: %s -> %s", (_key, r) => {
    const row = rowOf(r.platform, r.name);
    expect(row).toBeDefined();
    expect(row!.service.startingUnitPoints).not.toBe(r.oldUnit);
    expect(row!.service.startingUnitPoints).toBe(r.unit);
  });
});

describe("P3: every other /services row is identical to 44d5f038 (pinned digests)", () => {
  // The base side was computed on a real 44d5f038 checkout (tests/scratch-base-digest.test.ts there): the same rows,
  // with the one approved name-only rename applied («… جيت هب …» -> «… مطوّر …», COPY.md item 2). The 6 listed rows are excluded (their units are P2's business).
  // DT-20261204-free-route-price C1 (D-0445): a non-listed row shows its page price (`pagePrice`, replayed from the plan card's function) instead of `startingUnitPoints`, so the digest WITH prices moved (cause: C1, named in D-0440).
  // The CONTROL digest leaves the price fields out and is the same on 17053e03 (Part A) and on this change: the 1008 rows' sector, platform, name, explanation, group and core flag are byte-identical.
  // DT-20261220-E3-claims (D-0672): one row moves (the people enrich row: name and explanation), so both digests below are the new ones; no other row changed (proof: docs/diger-team/DT-20261220-E3-claims/proof/)
  const CONTROL_DIGEST = "72f810654864190065f8965bb912a589146a7e6d8ed5733d3caf4d5f20c9c5a1"; // O-RETIRED-HOLD-2 (D-0828): the 3 withdrawn rows leave the non-listed subset (was e6036d0e…)
  // DT-20261216-treg-repricing (revision 6): 26 rows on crawl4ai-only platforms (zillow, indeed, airbnb, wikipedia, …) show their page price at the revision-6 cost (0.11 -> 0.46 to 1.6 USD); the CONTROL digest is unchanged and no other row moved.
  // DT-20261218-treg-price-holds (revision 7, D-0649): only rows that hold a revision-7 endpoint move their page price (the smallest request pays TREG's whole sealed first call; was a41b1b78…); every changed row holds one of the 48 revision-7 ids (checked by cutting those ids out), and the CONTROL digest is unchanged
  // DT-20261219-treg-undercharge-sweep (rev 10, D-0651): 19 rows move their page price, each holding a rev-10 id (getleadsio, seranking, serpstat, exa, influencersclub, tinyfish; checked row by row against main bb6f1e7a); was 8efe4076…; the CONTROL digest is unchanged
  // O-GH-LIST (PLAN r2 F1.3, PLAN.md:42 'the poll becomes poll-only'; liveServicesCatalog.ts:234 a poll is never a service): one row moves its page price only, ea02e17 (bound 6 / 5.5 -> over the cap at this file's 600 cap; 787 / 715 at 25,000); was 14e1f9db…; row-by-row diff against main e7406ac3; the CONTROL digest is unchanged
  // OPS-TREG-price-rev12 (revision 12): 3 rows move their page price only (linkedin job search 276 -> 295 points, reddit profile and account 73 -> 74, tiktok-shop products 111 -> 115), each holding a rev-12 rise (anyapi.linkedin.search.jobs.full, anyapi.reddit.trending_posts, anyapi.tiktok_shop.creator); row-by-row diff against main 0b384a75 in docs/diger-team/OPS-TREG-price-rev12.md; the CONTROL digest is unchanged; was 76ea76a4…
  // OPS-TREG-price-rev14 CHANGED (PART 2, D-0788): ONE row moves its page price only, «شركات مشابهة لشركة أو نطاق نموذجي» (be4e581: bound 6 points / 5.5 a row -> estimate 422 / 35), because leadsforge.companies.lookalike.preview is priced now (D-0785); proven whole-row by tests/dt-20261203-treg-ce-v2-withdraw.test.ts W4b (the other rows are byte-identical on the production-like world; was ed42dc9c…); the control digest below stays as pinned.
  // OPS-TREG-price-rev15 CHANGED (D-0796): 4 rows move their page price only, each holding a revision-15 DFS id (google «استخراج كلمات مفتاحية ونتائج حسب الدولة» 8.7 -> 8.6 a row, web «…بالكلمة المفتاحية» 27.5 -> 21.1, amazon «كلمات يظهر بها منتج برمز المنتج» 11.1 -> 8.6, app-store «كلمات يظهر بها تطبيق بمعرّف التطبيق» 9.4 -> 8.6); proven row by row by tests/ops-treg-price-rev15.test.ts T9 (the other 1012 rows are byte-identical on the production-like world; was ef79d4ba…); the control digest below stays as pinned.
  // OPS-TREG-price-rev16 CHANGED (D-0810): ONE row moves its page price only, «البحث عن موظفين في شركات محددة» (s4 / people: estimate 86 points, 14.3 a row -> 215 points, 13 a row), because it holds limadata.people.employees.search, which carries a minimum of 0.02 USD per call since revision 16 (the plan's /services replay pin n 215, r 13.0); proven by dumping the 1008 priced rows on a control checkout of main (the stamps only at 16, which still gives the pinned digest below: a6b5f3a5…) and on this change and diffing them line by line: exactly that one row differs, the other 1007 are byte-identical; the CONTROL digest is unchanged. Was a6b5f3a5…
  // OPS-TREG-price-rev17 CHANGED (D-0838, re-pin ruled by D-0943): 10 rows move their page price only, all DOWN (web crawl 429 -> 215 points, web list of pages 429 -> 140; six company rows 253 -> 215, 163 -> 143 or 90 -> 86; company technologies and people linked identities 422 -> 358), each holding a revision-17 firecrawl, branddev or Findymail id; every name, explanation, group and order is byte-identical (rows compared with a stamp-only checkout of main) (was 12b38ce9…)
  // DT-20261229-PRICE-REV18 CHANGED (D-0982): the /services rows of the 12 sources whose price moved (tests/ops-treg-price-rev18.test.ts T7 proves no other row differs).
  const DIGEST_WITH_PAGE_PRICE = "0ff48c2aa07d100562a7713cb2d5ce36b0284426a30f097496ceca0da2b98054"; // set by DT-20261229-PRICE-REV18 (line above). Earlier, O-RETIRED-HOLD-2 (D-0828): the 3 withdrawn rows leave the priced subset (was 00b9dedc…)
  // OPS-TREG-price-rev13 CHANGED (A1, D-0781): 2 rows move their page price only (companies «technologies a company uses» and people «email or file to linked identities»: page quote 358 -> 422 points, 28.6 -> 35 a row), each holding a revision-13 Findymail id (technologies.search, reverse-email); row-by-row diff of the live services rows against main 98d3d46a lists exactly these two lines; was 3d6d2b6c…; the CONTROL digest is unchanged.
  const nonListedRows = (c: TregCatalog) => {
    const control: string[] = [];
    const priced: string[] = [];
    for (const sector of getLiveServicesCatalog(c).sectors) {
      for (const platform of sector.platforms) {
        for (const s of platform.services) {
          if (LISTED_ROWS.has(`${platform.slug}|${s.nameAr}`)) continue;
          if (REV10_NEW_ROWS.includes(`${platform.slug}|${s.nameAr}`)) continue; // DT-20261219-treg-undercharge-sweep: the 2 rows rev 10 adds (getleadsio priced) are not "other rows"; the 1008 stay as pinned
          control.push(JSON.stringify([sector.id, platform.slug, s.nameAr, s.explainAr, s.group, s.core ?? 0]));
          priced.push(JSON.stringify([sector.id, platform.slug, s.nameAr, s.explainAr, s.group, s.core ?? 0, s.pagePrice ?? 0, s.startingUnitPoints ?? 0, s.startingRequestPoints ?? 0]));
        }
      }
    }
    return [control.length, createHash("sha256").update(control.join("\n")).digest("hex"), createHash("sha256").update(priced.join("\n")).digest("hex")];
  };
  it("digest of the non-listed rows", () => {
    // DT-20261229-RETIRED-41 CHANGED: with the 41 withdrawals undone both digests are the ones above; as committed, the 2 rows with no tool left are gone.
    const before41 = catalogWithoutRetired41();
    undoRev19InPlace(before41); // DT-20261230-TREG-DRIFT (revision 19): both digests keep their pins with revision 19 undone
    expect(nonListedRows(before41)).toEqual([1005, CONTROL_DIGEST, DIGEST_WITH_PAGE_PRICE]);
    expect(nonListedRows(catalogWithoutRev19())).toEqual([1003, "2fc5056df2a27840c3e4caf3333ba9c0c878df01341ffb6e01f9924becbfece5", "c0346a95a2aedcfd2486a4571e750a80f7f359bff387f01632155d7faaced2eb"]);
  });
  // Earlier count history: O-RETIRED-HOLD-2 (D-0828): the 3 withdrawn rows leave the non-listed subset (1008 -> 1005)
});

describe("P4: no mixed row (a listed capability never shares a row with another capability)", () => {
  it("every row that holds a listed capability holds exactly that one", () => {
    const pollIds = new Set<string>();
    for (const e of catalog.endpoints) {
      const poll = (e.async_config as { poll?: { endpoint?: string } } | undefined)?.poll?.endpoint;
      if (poll) pollIds.add(poll);
    }
    const groups = new Map<string, Set<string>>();
    for (const e of catalog.endpoints) {
      if (!isLiveCatalogEndpoint(e, catalog, pollIds)) continue;
      const row = findClassificationRow(e);
      if (!row) continue; // tier-2 named rows: a listed capability merging into one would change its unit, which P1/P2 fail
      const key = `${e.platform}|${row.nameAr}`;
      const set = groups.get(key) ?? new Set<string>();
      if (e.capability) set.add(e.capability);
      groups.set(key, set);
    }
    const withListed = [...groups.entries()].filter(([, caps]) => [...caps].some((c) => listedCardUnitOf(c) !== null));
    expect(withListed.map(([k]) => k).sort()).toEqual([...LISTED_ROWS].sort());
    for (const [key, caps] of withListed) {
      expect(caps.size, `${key} must hold exactly one capability`).toBe(1);
      expect(listedCardUnitOf([...caps][0]!), key).not.toBeNull();
    }
  });
});

describe("P5: the unit label of the 6 rows is the format the page shows", () => {
  it.each(RECIPES.map((r) => [`${r.platform}|${r.name}`, r] as const))("%s", (_key, r) => {
    const row = rowOf(r.platform, r.name)!;
    const view = getSellableCatalogView(live());
    const item = view.groups.flatMap((g) => g.items).find((i) => i.id === row!.service.slug);
    expect(item, `view item of ${row!.service.slug}`).toBeDefined();
    // DT-20261221-sunzu-ux: + «(≈ … جنيه)» at the default credit value, pinned as literals per unit (display only)
    const egpOfUnit: Record<number, string> = { 0.275: "٠٫٠٣", 1.034: "٠٫١", 3.4485: "٠٫٣٤", 5: "٠٫٥" };
    expect(egpOfUnit[r.unit], `${r.unit} pinned EGP`).toBeDefined();
    expect(item!.pricingUnitLabelAr).toBe(`${formatAr(r.unit)} نقطة (≈\u00A0${egpOfUnit[r.unit]}\u00A0جنيه)`);
  });
});

// ---------------------------------------------------------------- W: the wallet's smallest request (server number, client only receives it)
describe("W1: the smallest hold of any one-row order is 1 point", () => {
  it("smallestOrderHoldPoints() on the real catalog data", () => {
    expect(smallestOrderHoldPoints()).toBe(1);
  });
  it("cross-check: the min of the provider-free 1-row hold and every listed 1-row hold", () => {
    const free = priceMissionByCode([{ rows: 1, costPerRowUsd: 0, deliver: true }]).reservePoints;
    expect(free).toBe(7);
    const holds = RECIPES.map((r) => priceMissionByCode([{ rows: 1, costPerRowUsd: 0.000001, deliver: true, listedRate: { unitPoints: listedCardUnitOf(r.cap)!, nounAr: "عنصر" } }], { freeSourceUnitPoints: null }).reservePoints);
    expect(holds).toEqual([5, 5, 1, 1, 2, 4]);
    expect(Math.min(free, ...holds)).toBe(1);
  });
});

describe("W2: walletCapacityOf with the server number", () => {
  it("W2 a finite number drives below_minimum / small / ok", () => {
    expect(walletCapacityOf(0, 1)).toEqual({ kind: "below_minimum", minimumPoints: 1 });
    expect(walletCapacityOf(1, 1)).toEqual({ kind: "small" });
    expect(walletCapacityOf(82, 1)).toEqual({ kind: "small" });
    expect(walletCapacityOf(83, 1).kind).toBe("ok");
  });
  it("W2b null (the number did not arrive): chips if any, else unknown", () => {
    expect(walletCapacityOf(0, null)).toEqual({ kind: "unknown" });
    expect(walletCapacityOf(83, null).kind).toBe("ok");
  });
  it("W2c no second argument: byte-identical to 44d5f038 (round14 + golden baseline unchanged)", () => {
    expect(walletCapacityOf(0)).toEqual({ kind: "below_minimum", minimumPoints: 83 });
    expect(walletCapacityOf(82)).toEqual({ kind: "below_minimum", minimumPoints: 83 });
    expect(walletCapacityOf(83).kind).toBe("ok");
    expect(walletCapacityOf(113).kind).toBe("ok");
    expect(minimumOrderPoints()).toBe(83);
  });
});

// W3: the route test harness of tests/wallet-and-public-fixes.test.tsx / methodology-wallet-and-offer.test.tsx
const w3state = vi.hoisted(() => ({ user: null as any, admin: null as any }));
vi.mock("../src/lib/supabase/server", () => ({
  createServerSideClient: vi.fn(async () => ({ auth: { getUser: vi.fn(async () => ({ data: { user: w3state.user }, error: null })) } })),
  createAdminClient: vi.fn(() => w3state.admin),
}));

describe("W3: /api/wallet/history adds ONLY the number", () => {
  it("the success body gains exactly one key, smallestHoldPoints = 1 (a number)", async () => {
    w3state.user = { id: "11111111-1111-1111-1111-111111111111", email: "c@x.test", app_metadata: {}, user_metadata: {} };
    w3state.admin = fakeSupabase({ missing: ["credit_ledger_typed"], tables: { credit_ledger: [
      { id: "top_w3", user_id: "11111111-1111-1111-1111-111111111111", delta: 500, type: "topup", note: "شحن رصيد", created_at: "2026-12-01T10:00:00+00:00" },
    ], missions: [], jobs: [] } }) as any;
    const { GET } = await import("../src/app/api/wallet/history/route");
    const body = await (await GET(new NextRequest("http://localhost/api/wallet/history"))).json();
    expect(Object.keys(body).sort()).toEqual(["rows", "smallestHoldPoints", "success"]);
    expect(typeof body.smallestHoldPoints).toBe("number");
    expect(body.smallestHoldPoints).toBe(1);
    expect(body.success).toBe(true);
    for (const row of body.rows as any[]) {
      expect(Object.keys(row).sort()).toEqual(["createdAt", "delta", "id", "jobId", "kind", "labelAr", "missionLineAr", "note", "topupId", "type"]);
    }
  });
});

// W4/W7 mocks: the wallet page renders statically (node env, effects never run), so the hooks are mocked; the smallestHold wiring itself is source-asserted below
const HOOKS = vi.hoisted(() => ({ balance: { status: "ready", value: 5 } as { status: string; value: number | null } }));
vi.mock("../src/hooks/useUser", () => ({ useUser: () => ({ user: { id: "u1", email: "a@b.test", user_metadata: {} }, loading: false }) }));
vi.mock("../src/hooks/useBalance", () => ({ useBalance: () => ({ balance: HOOKS.balance, refresh: vi.fn() }) }));
vi.mock("../src/hooks/useCreditValue", () => ({ useCreditValue: () => 0.1, DEFAULT_CREDIT_VALUE_EGP: 0.1 }));
vi.mock("../src/lib/supabase/client", () => ({ createClient: () => ({ from: () => ({ select: () => ({ eq: () => ({ in: async () => ({ count: 0, data: [] }) }) }) }) }) }));
vi.mock("next/navigation", () => ({ usePathname: () => "/dashboard/topup", useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), useSearchParams: () => new URLSearchParams() }));

describe("W4: the top-up page claims nothing without the server number, and shows the small-balance line with it", () => {
  const pageSrc = fs.readFileSync("src/app/dashboard/topup/page.tsx", "utf8");
  it("the wiring is exactly the designed one (the number arrives from /api/wallet/history, goes to walletCapacityOf, and only the small line is new)", () => {
    expect(pageSrc).toContain("const [smallestHold, setSmallestHold] = useState<number | null>(null);");
    expect(pageSrc).toMatch(/if \(typed\?\.success && Array\.isArray\(typed\.rows\)\) \{\s*\n\s*const s = Number\(typed\.smallestHoldPoints\);\s*\n\s*setSmallestHold\(Number\.isFinite\(s\) && s > 0 \? s : null\);/);
    expect(pageSrc).toContain("walletCapacityOf(available, smallestHold)");
    expect(pageSrc).toContain('data-testid="wallet-small-only">{SMALL_ONLY_AR}');
    expect(pageSrc).toContain('capacity.kind === "unknown" ? null');
    expect(pageSrc).toContain('data-testid="wallet-below-minimum"');
  });
  it("balance 5 without the number: wallet-capacity claims nothing (static render; the effects that fetch the number never run here)", () => {
    HOOKS.balance = { status: "ready", value: 5 };
    const html = renderToStaticMarkup(createElement(WalletPage));
    expect(html).toContain('data-testid="wallet-capacity"');
    expect(html).not.toContain("wallet-small-only");
    expect(html).not.toContain("wallet-below-minimum");
    expect(html).not.toContain(CAPACITY_HEAD_AR);
  });
  it("a normal balance without the number: the chips render as today, still no smallest-request claim", () => {
    HOOKS.balance = { status: "ready", value: 7754 };
    const html = renderToStaticMarkup(createElement(WalletPage));
    expect(html).toContain(CAPACITY_HEAD_AR);
    expect(html).not.toContain("wallet-small-only");
    expect(html).not.toContain("wallet-below-minimum");
  });
  it("with the number: balance 5 is the small line, balance 0 is below_minimum ١ نقطة (the W2 matrix decides the branch)", () => {
    expect(walletCapacityOf(5, 1)).toEqual({ kind: "small" });
    expect(walletCapacityOf(0, 1)).toEqual({ kind: "below_minimum", minimumPoints: 1 });
    expect(BELOW_MINIMUM_AR(1)).toContain("١ نقطة");
    expect(checkCustomerText(SMALL_ONLY_AR, { maxChars: 400 }).issues).toEqual([]);
  });
});

// ---------------------------------------------------------------- W5/W6/W7: the import-closure guards
const ROOT = path.resolve(__dirname, "..");
function extractModuleSpecifiers(filePath: string, code: string): string[] {
  const sf = ts.createSourceFile(filePath, code, ts.ScriptTarget.Latest, false);
  const specs: string[] = [];
  for (const stmt of sf.statements) {
    if (ts.isImportDeclaration(stmt) && stmt.moduleSpecifier && ts.isStringLiteralLike(stmt.moduleSpecifier)) {
      if (stmt.importClause?.isTypeOnly) continue;
      if (stmt.importClause?.namedBindings && ts.isNamedImports(stmt.importClause.namedBindings) && stmt.importClause.namedBindings.elements.every((el) => el.isTypeOnly)) continue;
      specs.push(stmt.moduleSpecifier.text);
    } else if (ts.isExportDeclaration(stmt) && stmt.moduleSpecifier && ts.isStringLiteralLike(stmt.moduleSpecifier)) {
      if (stmt.isTypeOnly) continue;
      if (stmt.exportClause && ts.isNamedExports(stmt.exportClause) && stmt.exportClause.elements.every((el) => el.isTypeOnly)) continue;
      specs.push(stmt.moduleSpecifier.text);
    }
  }
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && node.arguments.length >= 1 && ts.isStringLiteralLike(node.arguments[0])) {
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === "require")) specs.push(node.arguments[0].text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return specs;
}
function resolveImportPath(fromFile: string, specifier: string): string | null {
  let base: string | null = null;
  if (specifier.startsWith("@/")) base = path.join(ROOT, "src", specifier.slice(2));
  else if (specifier.startsWith("./") || specifier.startsWith("../")) base = path.resolve(path.dirname(fromFile), specifier);
  if (!base) return null;
  const candidates = [base, `${base}.ts`, `${base}.tsx`, `${base}.js`, `${base}.jsx`, `${base}.mjs`, `${base}.json`, path.join(base, "index.ts"), path.join(base, "index.tsx"), path.join(base, "index.js")];
  for (const cand of candidates) if (fs.existsSync(cand) && fs.statSync(cand).isFile()) return path.resolve(cand);
  return null;
}
/** The transitive import walk of wallet-estimate-browser.test.ts, with an optional content override for the entry (the W7 mutant runs in memory, never on disk). */
function importClosureViolations(entry: string, forbidden: Set<string>, toolCardsDir: string, entryContent?: string): string[] {
  const violations: string[] = [];
  const seen = new Set<string>([entry]);
  const queue: Array<{ file: string; content?: string }> = [{ file: entry, content: entryContent }];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (!/\.(ts|tsx|js|jsx|mjs)$/.test(cur.file)) continue;
    const code = cur.content ?? fs.readFileSync(cur.file, "utf8");
    for (const spec of extractModuleSpecifiers(cur.file, code)) {
      const resolved = resolveImportPath(cur.file, spec);
      if (!resolved) continue;
      if (forbidden.has(resolved) || resolved.startsWith(toolCardsDir) || resolved.endsWith("/toolCards.ts")) {
        violations.push(`${path.relative(ROOT, cur.file)} -> ${path.relative(ROOT, resolved)}`);
      }
      if (!seen.has(resolved)) {
        seen.add(resolved);
        queue.push({ file: resolved });
      }
    }
  }
  return violations;
}

const PAGE = path.resolve(ROOT, "src/app/dashboard/topup/page.tsx");
const W5_FORBIDDEN = new Set(
  [
    "data/capabilities/provider-metadata.json",
    "data/treg/treg_catalog_sellable.json",
    "src/lib/treg/catalog.ts",
    "src/functions/shared/capabilityRegistry.ts",
    "src/lib/agentMission/listedRate.ts",
    "src/lib/server/walletSmallestHold.ts",
    "src/lib/liveServicesCatalog.ts",
  ].map((f) => path.resolve(ROOT, f)),
);
const TOOL_CARDS = path.resolve(ROOT, "src/lib/agentMission/foundation/toolCards") + path.sep;

describe("W5: the wallet page's import closure stays client-safe", () => {
  it("no provider metadata, sellable catalog, treg catalog, capabilityRegistry, listedRate, walletSmallestHold, liveServicesCatalog or toolCards file", () => {
    expect(importClosureViolations(PAGE, W5_FORBIDDEN, TOOL_CARDS)).toEqual([]);
  });
});

describe("W6: walletEstimate.ts stays browser-safe (no new import)", () => {
  it("no listedRate / walletSmallestHold / provider-metadata import, and its transitive closure is still clean", () => {
    const src = fs.readFileSync(path.resolve(ROOT, "src/lib/walletEstimate.ts"), "utf8");
    expect(src).not.toContain("listedRate");
    expect(src).not.toContain("walletSmallestHold");
    expect(src).not.toContain("provider-metadata");
    const forbidden = new Set([path.resolve(ROOT, "src/lib/treg/catalog.ts"), path.resolve(ROOT, "data/treg/treg_catalog_sellable.json"), path.resolve(ROOT, "data/capabilities/provider-metadata.json")]);
    expect(importClosureViolations(path.resolve(ROOT, "src/lib/walletEstimate.ts"), forbidden, TOOL_CARDS)).toEqual([]);
  });
});

describe("W7: the mutant (listedRate imported by the wallet page) is caught", () => {
  it("adding the import to the page turns the guard red (in memory, reverted immediately)", () => {
    const real = fs.readFileSync(PAGE, "utf8");
    const mutant = `${real}\nimport { listedCardUnitOf } from "@/lib/agentMission/listedRate";\n`;
    const violations = importClosureViolations(PAGE, W5_FORBIDDEN, TOOL_CARDS, mutant);
    expect(violations.length).toBeGreaterThan(0);
    expect(violations[0]).toContain("src/lib/agentMission/listedRate.ts");
    // reverted: the real file is untouched and its walk is clean
    expect(fs.readFileSync(PAGE, "utf8")).toBe(real);
    expect(importClosureViolations(PAGE, W5_FORBIDDEN, TOOL_CARDS)).toEqual([]);
  });
});

// ---------------------------------------------------------------- N: the service name
describe("N1: no service name carries another platform's name", () => {
  const platformsFile = JSON.parse(fs.readFileSync(path.resolve(ROOT, "scripts/catalog/platforms.json"), "utf8")) as { platforms: Record<string, { nameAr: string }> };
  it("every /services nameAr is free of the other platforms' names (the «جيت هب» row was the one violation; the rename fixed it)", () => {
    const names = Object.entries(platformsFile.platforms).map(([slug, p]) => ({ slug, nameAr: p.nameAr }));
    // the old name contained github's name — the reason the designer renamed it
    expect("تحويل اسم مستخدم جيت هب إلى ملف شخصي".includes(platformsFile.platforms["github"]!.nameAr)).toBe(true);
    for (const sector of live().sectors) {
      for (const platform of sector.platforms) {
        for (const s of platform.services) {
          for (const other of names) {
            if (other.slug === platform.slug) continue;
            expect(s.nameAr.includes(other.nameAr), `${platform.slug}|${s.nameAr} contains ${other.slug}'s name «${other.nameAr}»`).toBe(false);
          }
        }
      }
    }
  });
});

describe("N2: the renamed row keeps its identity", () => {
  it("slug, price and group unchanged; the name is the approved one", () => {
    const row = rowOf("people", "تحويل اسم مستخدم مطوّر إلى ملف شخصي");
    expect(row, "the renamed row exists").toBeDefined();
    expect(row!.sector).toBe("s4");
    expect(row!.service.slug).toBe("ea02e17");
    // DT-20261204-free-route-price C1: a provider-free row shows its page price: the smallest request's ceiling 6 and the rate 5.5 (the same sealed unit as before)
    // O-GH-LIST (PLAN r2 F1.3, PLAN.md:42 'the poll becomes poll-only'; liveServicesCatalog.ts:234 a poll is never a service): the row's only free endpoint was the job's poll, so it is no longer a free route; its one route (the paid trigger) is over this file's 600 cap (787 / 715 per item at 25,000)
    expect(row!.service.pagePrice).toEqual({ kind: "over_cap" });
    expect(row!.service.group).toBe("الأشخاص وصناع القرار");
    expect(rowOf("people", "تحويل اسم مستخدم جيت هب إلى ملف شخصي")).toBeUndefined();
  });
});

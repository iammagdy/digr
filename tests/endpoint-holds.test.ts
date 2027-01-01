import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { blockedEndpointReason } from "../src/lib/treg/blockList";
import { categoryOf, isListableOnServices, policyRuleOf, policyVerdict } from "../src/lib/treg/dataPolicy";
import { isSellable, loadTregCatalog } from "../src/lib/treg/catalog";
import { getLiveServicesCatalog, isLiveCatalogEndpoint } from "../src/lib/liveServicesCatalog";
import { candidatesFor, capabilityOf, usableEndpoint } from "../agent/src/llmPlanner/catalogView";
import { buildCapabilityRegistry, discoverCapabilities, researchNeedOf, whyUnsupportedAr, type CapabilityRegistry, type RegistryAvailability } from "../src/lib/agentMission/capabilities";
import { loadRegistryArtifact, minLevelFor, routingFactsOf } from "../src/lib/agentMission/capabilities/routingFacts";
import { catalogWithoutRetired41 } from "./helpers/retired41";
import { LOGIN_HELD_IDS } from "./helpers/catalogInputSchema";

const RELEASED_IDS = [
  "crawl4ai.web.crawl",
  "crawl4ai.ai-search.chatgpt.scrape",
  "crawl4ai.tiktok-shop.product.detail",
] as const;

/**
 * H = the seven retired video ids held by DT-20261221-retired-hold (D-0718). Independent literals, never derived
 * from data/treg/endpoint_holds.json (the file under test may not define its own expectation).
 * The upstream spelling drops the second `x.` segment; the repo spelling keeps it.
 */
const H = [
  "openrouter.x.alibaba-wan-2-6",
  "openrouter.x.alibaba-wan-2-7",
  "openrouter.x.bytedance-seedance-1-5-pro",
  "openrouter.x.kwaivgi-kling-v3-0-pro",
  "openrouter.x.kwaivgi-kling-v3-0-std",
  "openrouter.x.kwaivgi-kling-video-o1",
  "openrouter.x.openai-sora-2-pro",
] as const;

/**
 * A = the 17 ids that the TREG 2026-12-24 13:00 UTC snapshot listed at 07:00 and no longer lists (D-0828).
 * O-RETIRED-HOLD-2 holds them: the upstream contract is gone, so the route is not sold any more.
 */
const A = [
  "dataforseo.x.business-data-social-media-pinterest-live",
  "justoneapi.x.jd-get-item-detail-v2",
  "justoneapi.x.linkedin-get-company-employees-v1",
  "justoneapi.x.linkedin-get-post-comments-v1",
  "justoneapi.x.linkedin-get-post-reactions-v1",
  "justoneapi.x.linkedin-get-user-posts-v1",
  "justoneapi.x.linkedin-search-user-v1",
  "tikhub.x.douyin-xingtu-search-kol-v1",
  "tikhub.x.douyin-xingtu-v2-get-author-touch-distribution",
  "tikhub.x.douyin-xingtu-v2-get-excellent-case-category-list",
  "tikhub.x.instagram-v1-fetch-comment-replies",
  "tikhub.x.instagram-v1-fetch-post-comments-v2",
  "tikhub.x.instagram-v1-fetch-section-posts",
  "tikhub.x.tiktok-web-fetch-general-search",
  "tikhub.x.tiktok-web-fetch-search-user",
  "tikhub.x.tiktok-web-fetch-search-video",
  "valyu.web.answer",
] as const;

/**
 * B = the 11 ids that the TREG 2026-12-21 and 2026-12-24 13:00 UTC snapshots both no longer list (D-0828).
 * Same exact-id hold, a different reason: they were already gone before this order.
 */
const B = [
  "brightdata.x.amazon-best-sellers",
  "brightdata.x.instagram-hashtag-info",
  "brightdata.x.telegram-channels",
  "brightdata.x.tripadvisor-hotels",
  "brightdata.x.xiaohongshu-posts",
  "cloro.ai-search.copilot.scrape",
  "cloro.ai-search.perplexity.answer",
  "diffbot.x.account",
  "exa.web.similar",
  "tikhub.x.instagram-v1-fetch-user-about-info",
  "treg.ai-search.perplexity.answer",
] as const;

/** R = every held id: the original seven plus the 28 of O-RETIRED-HOLD-2 (D-0828). */
const R = [...H, ...A, ...B] as const;

/**
 * DT-20261229-RETIRED-41: 29 of the held ids are also marked `retired` by TREG and are withdrawn. Independent literals, never read from the catalog.
 * The hold has to keep working on its own, so the "never offered" tests also run on a catalog with the withdrawal undone.
 */
const WITHDRAWN_HELD: ReadonlySet<string> = new Set([
  "dataforseo.x.business-data-social-media-pinterest-live",
  "justoneapi.x.jd-get-item-detail-v2",
  "justoneapi.x.linkedin-get-company-employees-v1",
  "justoneapi.x.linkedin-get-post-comments-v1",
  "justoneapi.x.linkedin-get-post-reactions-v1",
  "justoneapi.x.linkedin-get-user-posts-v1",
  "justoneapi.x.linkedin-search-user-v1",
  "tikhub.x.douyin-xingtu-search-kol-v1",
  "tikhub.x.douyin-xingtu-v2-get-author-touch-distribution",
  "tikhub.x.douyin-xingtu-v2-get-excellent-case-category-list",
  "tikhub.x.instagram-v1-fetch-comment-replies",
  "tikhub.x.instagram-v1-fetch-post-comments-v2",
  "tikhub.x.instagram-v1-fetch-section-posts",
  "tikhub.x.tiktok-web-fetch-general-search",
  "tikhub.x.tiktok-web-fetch-search-user",
  "tikhub.x.tiktok-web-fetch-search-video",
  "valyu.web.answer",
  "cloro.ai-search.copilot.scrape",
  "cloro.ai-search.perplexity.answer",
  "diffbot.x.account",
  "exa.web.similar",
  "tikhub.x.instagram-v1-fetch-user-about-info",
  "openrouter.x.alibaba-wan-2-6",
  "openrouter.x.alibaba-wan-2-7",
  "openrouter.x.bytedance-seedance-1-5-pro",
  "openrouter.x.kwaivgi-kling-v3-0-pro",
  "openrouter.x.kwaivgi-kling-v3-0-std",
  "openrouter.x.kwaivgi-kling-video-o1",
  "openrouter.x.openai-sora-2-pro",
]);

/**
 * S = sibling ids that must stay allowed: two share a provider and a tail with an R id, the third is a
 * different provider with a similar tail. A whole-provider or partial-name hold would catch one of them.
 */
const S = [
  "openrouter.x.bytedance-seedance-2-0",
  "openrouter.x.alibaba-wan-3-0-prime",
  "replicate.x.openai-sora-2",
] as const;

/**
 * The 11 verified public controls of O-RETIRED-HOLD-2 (D-0828): live, sellable and planner-usable rows that
 * share a provider or a tail with a held id. A provider-wide, a substring or a platform-wide hold catches one.
 */
const S_LIVE = [
  "treg.linkedin.post.comments",
  "tikhub.x.douyin-xingtu-v2-get-author-content-hot-keywords",
  "tikhub.x.douyin-xingtu-v2-get-author-audience-distribution",
  "tikhub.x.instagram-v2-fetch-comment-replies",
  "valyu.web.search",
  "justoneapi.x.linkedin-get-user-detail-v1",
  "brightdata.x.amazon-products",
  "cloro.ai-search.chatgpt.scrape",
  "exa.web.answer",
  "dataforseo.x.ai-optimization-chat-gpt-llm-responses-live",
  "tikhub.x.tiktok-ads-get-ad-interactive-analysis",
] as const;

/** The upstream spelling of one S id, a provider-collision counterexample: it cannot satisfy openrouter.x.openai-sora-2-pro. */
const UPSTREAM_PROVIDER_COLLISION = "replicate.openai-sora-2-pro";

const catalog = loadTregCatalog();
const withdrawalUndone = catalogWithoutRetired41();
const rawSnapshot = JSON.parse(readFileSync("data/treg/treg_catalog_sellable.json", "utf8")) as { endpoints: Array<{ id: string }> };
const rawIds = new Set(rawSnapshot.endpoints.map((e) => e.id));

/** The id of a real, non-media row used as the carrier of the non-vacuous probe (P01 continued). */
const PROBE_SOURCE_ID = "crawl4ai.amazon.product.reviews";

describe("DT-20261208-crawl4ai-fix: data-driven endpoint holds (F3 hold, released by F1+F2)", () => {
  it.each(RELEASED_IDS)("1) %s is released: it holds no record and the tool is public again", (id) => {
    const holds = JSON.parse(readFileSync("data/treg/endpoint_holds.json", "utf8")) as { holds: Record<string, unknown> };
    expect(Object.prototype.hasOwnProperty.call(holds.holds, id), id).toBe(false);
    expect(categoryOf(id)).toBe("public");
    expect(policyRuleOf(id)).toBeNull();
    expect(blockedEndpointReason(id)).toBeNull();
    expect(isListableOnServices(id)).toBe(true);
  });

  it("2) every id in data/treg/endpoint_holds.json exists in data/treg/treg_catalog_sellable.json", () => {
    const holds = JSON.parse(readFileSync("data/treg/endpoint_holds.json", "utf8")) as { holds: Record<string, unknown> };
    for (const id of Object.keys(holds.holds)) {
      expect(rawIds.has(id), id).toBe(true);
    }
  });

  it("4) every other endpoint keeps its origin/main category (only the 3 released ids and the new status poll differ)", () => {
    const policy = JSON.parse(readFileSync("data/treg/data_policy.json", "utf8")) as { endpoints: Record<string, string> };
    // the 35 held ids are blocked now, so they are projected back to `public` in a COPY of the category map;
    // the digest below is then the same one origin/main produced (only the 3 released ids and the status poll differ)
    const projected: Record<string, string> = { ...policy.endpoints };
    // O-CATALOG-INPUT-SCHEMA: the 38 login holds are projected back too, so the historical digest stays.
    for (const id of [...R, ...LOGIN_HELD_IDS]) projected[id] = "public";
    const changed = new Set<string>([...RELEASED_IDS, "crawl4ai.web.crawl.status"]);
    for (const id of changed) expect(projected[id]).toBe("public");
    const rest = Object.entries(projected)
      .filter(([k]) => !changed.has(k))
      .sort((a, b) => a[0].localeCompare(b[0]));
    const restHash = createHash("sha256").update(JSON.stringify(rest)).digest("hex");
    expect(restHash).toBe("b078113bda29d292afcc0dc538df28cc758f44d99fa488daa58c343a2bc2ca9d");
  });

  it("5) sibling crawl4ai endpoints stay unblocked", () => {
    for (const id of ["crawl4ai.web.search", "crawl4ai.web.scrape", "crawl4ai.x.user.posts", "crawl4ai.google.serp.maps"]) {
      expect(categoryOf(id), id).toBe("public");
      expect(blockedEndpointReason(id), id).toBeNull();
    }
  });

  it("6) the wallet estimates are byte-identical to origin/main; price_sync.json changed only its revision (2 -> 3 -> 4, DT-20261212-r6-oldpath -> 5, DT-20261212-catalog-cost-drift) and, at 6, only added the DT-20261216-treg-repricing entries (at 7 the DT-20261218-treg-price-holds entries)", () => {
    const sha = (p: string) => createHash("sha256").update(readFileSync(p)).digest("hex");
    expect(sha("data/treg/wallet_estimate_costs.json")).toBe("54fe168a3258df5096310e827af53b2fa60a395f74d034d1f983ce70667fea6c");
    const sync = readFileSync("data/treg/price_sync.json", "utf-8");
    // DT-20261212-catalog-cost-drift PR-2 fix 2 (D-0563): the current revision is 5; the same hash proves every entry is byte-identical, only the revision value moved
    expect(sync.match(/"revision": (\d+)/)?.[1]).toBe("20"); // DT-20270101-PRICE-REV20 CHANGED: revision 20, +15 entries (stamp and count only for this assertion). Earlier: DT-20261230-TREG-DRIFT CHANGED: revision 19, +21 entries (stamp and count only for this assertion); earlier: DT-20261229-PRICE-REV18 CHANGED (D-0982): revision 18, +25 entries (stamp and count only for this assertion); OPS-TREG-price-rev17 (D-0838): revision 17 (stamp only for this assertion); // OPS-TREG-price-rev16 (D-0810): revision 16 (4 price_sync entries sinceRev 16 + 3 limadata declared corrections sinceRev 16; stamp only for this assertion); // OPS-TREG-price-rev15 (D-0796): revision 15 (22 DFS per_result entries rewritten to a per-record price with a call fee, sinceRev 15; stamp only for this assertion); // OPS-TREG-price-rev14 (PART 2, D-0788): revision 14 (Akta cap-only, DFS serp organic 0.004, 3 leadsforge ids priced; DFS + leadsforge sinceRev 14, stamp only for this assertion); OPS-TREG-price-rev13 (A1, D-0781): revision 13 (7 Findymail finder rows, sinceRev 13; the employees price moved by the declared correction, sinceRev 13); OPS-TREG-price-rev12: revision 12 (13 TREG price rises, 2 hold ids, 2 SpyFu row maxima, all sinceRev 12); OPS-TREG-cloro-reprice: revision 11 (5 Cloro prices lose TREG's sync surcharge, sinceRev 11); DT-20261219-treg-undercharge-sweep: revision 10 (D-0651: 113 TREG price rows with sinceRev 10, 622 cap-only rows with no price move); DT-20261219-diffbot-facet-cap: revision 9 (2 diffbot search caps, sinceRev 9); DT-20261218-treg-rev8-holds: revision 8 (3 TREG row bills with sinceRev 8: icypeas x2, leadsforge phone bulk); DT-20261218-treg-price-holds: revision 7 (D-0649) adds entries dated 2026-12-18 only; the filter below still drops them
    // DT-20261216-treg-repricing (revision 6) adds entries dated from 2026-12-16; without them the file is byte-for-byte the revision-2 file (same hash)
    // DT-20261219-treg-undercharge-sweep (revision 10): 4 of the older entries changed at revision 10 (3 blitzapi rows re-priced, 1 cap-only bill), so the older entries are read from the revision-9 bytes (tests/fixtures/treg-price-sync-rev9.json, origin/main's file); tests/dt-20261219-treg-undercharge-sweep.test.ts proves the file on disk is those bytes plus the listed revision-10 changes only
    expect(createHash("sha256").update(readFileSync("tests/fixtures/treg-price-sync-rev9.json")).digest("hex")).toBe("a422880f6942be320a8b2ce164249d1dc4d3f1e66e4f1357c9aff3b73c9b3ef3");
    const parsed = JSON.parse(readFileSync("tests/fixtures/treg-price-sync-rev9.json", "utf8")) as { entries: Array<{ since: string }> };
    const older = { revision: 2, entries: parsed.entries.filter((e) => e.since < "2026-12-16") };
    expect(createHash("sha256").update(`${JSON.stringify(older, null, 2)}\n`).digest("hex")).toBe("642d5060f102262d342781ff302ecc2eb5e39c97bf402ff96380ac48e12b83b6");
  });

  it("7) the policy generator holds nothing, and does not stop, when the holds file is missing (#796 review P2)", async () => {
    const mod = (await import("../scripts/treg/build-data-policy.mjs")) as { readHeldIds: (file?: string) => Set<string> };
    expect(mod.readHeldIds("/nonexistent/endpoint_holds.json").size).toBe(0);
  });
});

describe("O-RETIRED-HOLD-2 (D-0828) and DT-20261221-retired-hold (D-0718): the 35 retired ids are held", () => {
  const raw = JSON.parse(readFileSync("data/treg/endpoint_holds.json", "utf8")) as {
    version: number;
    note?: string;
    holds: Record<string, { reason?: string; since?: string; task?: string }>;
  };

  it("the hold file holds the 35 R ids plus the 38 login holds, and the 7 original ones keep the reason, date and task of D-0718", () => {
    expect(raw.version).toBe(1);
    expect(Object.keys(raw.holds).sort()).toEqual([...R, ...LOGIN_HELD_IDS].sort());
    expect(new Set(R).size).toBe(35);
    expect(LOGIN_HELD_IDS).toHaveLength(38);
    for (const id of H) {
      expect(raw.holds[id], id).toBeTruthy();
      expect(raw.holds[id].reason, id).toBe("Retired upstream in TREG 2026-12-21 13:00 snapshot (D-0718)");
      expect(raw.holds[id].since, id).toBe("2026-12-21");
      expect(raw.holds[id].task, id).toBe("DT-20261221-retired-hold");
    }
  });

  /** The exact records P17 writes for the 28 new ids: one parameter table, the reason of each set and the order of both. */
  const NEW_RECORDS: ReadonlyArray<readonly [string, string]> = [
    ...A.map((id) => [id, "Retired upstream in TREG 2026-12-24 13:00 UTC snapshot (D-0828)"] as const),
    ...B.map((id) => [id, "Absent from TREG 2026-12-21 and 2026-12-24 13:00 UTC snapshots (D-0828)"] as const),
  ];

  it.each(NEW_RECORDS)("%s is held with the reason, date and task of O-RETIRED-HOLD-2", (id, reason) => {
    expect(raw.holds[id], id).toBeTruthy();
    expect(raw.holds[id].reason, id).toBe(reason);
    expect(raw.holds[id].since, id).toBe("2026-12-24");
    expect(raw.holds[id].task, id).toBe("O-RETIRED-HOLD-2");
  });

  it("the generator reads exactly the 35 held ids, and a missing file still holds nothing", async () => {
    const mod = (await import("../scripts/treg/build-data-policy.mjs")) as { readHeldIds: (file?: string) => Set<string> };
    expect([...mod.readHeldIds()].sort()).toEqual([...R, ...LOGIN_HELD_IDS].sort());
    expect(mod.readHeldIds("/nonexistent/endpoint_holds.json").size).toBe(0);
  });

  it.each(R)("%s is in the raw catalog and is refused by the policy for every account", (id) => {
    const e = catalog.byId.get(id);
    expect(e, id).toBeTruthy();
    expect(rawIds.has(id), id).toBe(true);
    expect(isSellable(id, catalog), id).toBe(!WITHDRAWN_HELD.has(id)); // DT-20261229-RETIRED-41: the withdrawn ones are refused twice
    expect(isSellable(id, withdrawalUndone), id).toBe(true); // without the withdrawal the policy alone has to refuse
    expect(categoryOf(id), id).toBe("blocked");
    expect(policyRuleOf(id), id).toBe("B6_held_contract");
    expect(blockedEndpointReason(id, e?.scope ?? null), id).toBe("policy_blocked");
    expect(policyVerdict(id, null), id).toEqual({ allowed: false, category: "blocked", reason: "blocked" });
    // the admin is refused too: a hold is not a permission
    expect(policyVerdict(id, { isAdmin: true, verifiedBusiness: true }), id).toEqual({ allowed: false, category: "blocked", reason: "blocked" });
    expect(isListableOnServices(id), id).toBe(false);
    // the customer result: not sellable for sale, because the policy refuses it
    expect(isSellable(id, catalog) && !blockedEndpointReason(id, e?.scope ?? null) && policyVerdict(id, null).allowed, id).toBe(false);
    expect(isSellable(id, withdrawalUndone) && !blockedEndpointReason(id, e?.scope ?? null) && policyVerdict(id, null).allowed, id).toBe(false);
  });

  describe.each([
    ["as committed", catalog],
    ["with the DT-20261229-RETIRED-41 withdrawal undone", withdrawalUndone],
  ] as const)("%s", (_name, c) => {
    it.each(R)("%s is never offered to the planner, the funded planner or the live services", (id) => {
      const e = c.byId.get(id)!;
      expect(usableEndpoint(e, c, null), id).toBe(false);
      expect(usableEndpoint(e, c, null, true), id).toBe(false);
      expect(isLiveCatalogEndpoint(e, c), id).toBe(false);
      const offered = candidatesFor(c, null, e.platform, capabilityOf(e), c.endpoints.length);
      expect(offered.map((x) => x.id), id).not.toContain(id);
      const offeredFunded = candidatesFor(c, null, e.platform, capabilityOf(e), c.endpoints.length, { includeFunded: true });
      expect(offeredFunded.map((x) => x.id), id).not.toContain(id);
    });

    it("no R id appears in the full live eligibility filter", () => {
      const live = c.endpoints.filter((e) => isLiveCatalogEndpoint(e, c)).map((e) => e.id);
      for (const id of R) expect(live, id).not.toContain(id);
    });
  });

  it.each([...S, ...S_LIVE])("%s stays sellable, public and allowed: no hold, no policy rule, no block", (id) => {
    const e = catalog.byId.get(id);
    expect(e, id).toBeTruthy();
    expect(rawIds.has(id), id).toBe(true);
    expect(isSellable(id, catalog), id).toBe(true);
    expect(categoryOf(id), id).toBe("public");
    expect(policyRuleOf(id), id).toBeNull();
    expect(blockedEndpointReason(id, e?.scope ?? null), id).toBeNull();
    expect(policyVerdict(id, null), id).toEqual({ allowed: true, category: "public" });
    expect(isListableOnServices(id), id).toBe(true);
  });

  it.each(S_LIVE)("%s is still offered to the planner and still in the live services", (id) => {
    const e = catalog.byId.get(id)!;
    expect(usableEndpoint(e, catalog, null), id).toBe(true);
    expect(isLiveCatalogEndpoint(e, catalog), id).toBe(true);
  });

  it("the upstream spelling of one S id is a provider collision, not a held id", () => {
    expect(rawIds.has(UPSTREAM_PROVIDER_COLLISION), UPSTREAM_PROVIDER_COLLISION).toBe(false);
    expect(categoryOf(UPSTREAM_PROVIDER_COLLISION), UPSTREAM_PROVIDER_COLLISION).not.toBe("blocked");
    expect(R, "the collision must not be one of the held ids").not.toContain(UPSTREAM_PROVIDER_COLLISION);
  });
});

describe("O-RETIRED-HOLD-2 (D-0828): the grouped live catalog loses exactly three cards and keeps the Xingtu card", () => {
  const live = getLiveServicesCatalog(catalog);
  const platforms = live.sectors.flatMap((s) => s.platforms);
  const keys = platforms.flatMap((p) => p.services.map((s) => `${p.slug}/${s.slug}`));
  const rowOf = (key: string) => {
    for (const p of platforms) for (const s of p.services) if (`${p.slug}/${s.slug}` === key) return s;
    return undefined;
  };

  it("the three withdrawn cards are gone and no card is added", () => {
    expect(keys.filter((k) => ["web/3bd4aa1", "pinterest/c8cc444", "tripadvisor/3dc8969"].includes(k))).toEqual([]);
    expect(keys).toEqual(expect.arrayContaining(["linkedin/099f5dc", "linkedin/a9a4fc8", "web/bd12d27"]));
    expect(live.counts.services).toBe(1011); // DT-20261229-RETIRED-41: 2 rows of retired tools leave (1013 -> 1011)
    expect(getLiveServicesCatalog(catalogWithoutRetired41()).counts.services).toBe(1013);
  });

  it("the Douyin Xingtu card stays, with its 29 services, and the douyin platform keeps its 52", () => {
    expect(platforms.find((p) => p.slug === "douyin-xingtu")?.services).toHaveLength(29);
    expect(platforms.find((p) => p.slug === "douyin")?.services).toHaveLength(52);
  });

  it("the three moved display estimates are the reviewed ones (HoCR Gate 1 P2-1: the digests alone do not explain a wrong row)", () => {
    // the held dearer routes left the row, so the row now shows its cheapest route; at the test cap 600
    // linkedin/a9a4fc8 has no route under the cap and web/bd12d27 shows its highest route left
    expect(rowOf("linkedin/099f5dc")?.pagePrice).toEqual({ kind: "estimate", n: 98, r: 2.6 });
    expect(rowOf("linkedin/a9a4fc8")?.pagePrice).toEqual({ kind: "over_cap" });
    expect(rowOf("web/bd12d27")?.pagePrice).toEqual({ kind: "estimate", n: 358, r: 28.6 });
  });
});

describe("O-RETIRED-HOLD-2 (D-0828) and DT-20261221-retired-hold (D-0718): the hold is a policy decision, not a media exclusion", () => {
  /**
   * The held ids include non-media rows, so the media filter alone would not hide them. This probe takes one real,
   * non-media row and swaps ONLY its `id`, so the row keeps a sellable platform, a capability and a price, and the
   * three filters see only the id. The original id and the sibling ids must pass all three filters; every R id must
   * fail all three.
   */
  it("the non-media control passes and every R substitution fails all three filters", () => {
    const source = catalog.byId.get(PROBE_SOURCE_ID);
    expect(source, PROBE_SOURCE_ID).toBeTruthy();

    const probe = (id: string) => {
      const copy = { ...source!, id };
      const probeCatalog = { ...catalog, endpoints: [copy], byId: new Map(catalog.byId).set(id, copy) };
      const usable = usableEndpoint(copy, probeCatalog, null);
      const inCandidates = candidatesFor(probeCatalog, null, copy.platform, capabilityOf(copy), 8).some((x) => x.id === id);
      const live = isLiveCatalogEndpoint(copy, probeCatalog);
      return { usable, inCandidates, live };
    };

    for (const id of [PROBE_SOURCE_ID, ...S, ...S_LIVE]) {
      const r = probe(id);
      expect(r.usable, id).toBe(true);
      expect(r.inCandidates, id).toBe(true);
      expect(r.live, id).toBe(true);
    }
    for (const id of R) {
      const r = probe(id);
      expect(r.usable, id).toBe(false);
      expect(r.inCandidates, id).toBe(false);
      expect(r.live, id).toBe(false);
    }
  });
});

/**
 * D-0835 (the one plan amendment of O-RETIRED-HOLD-2): a HELD id is a TOOL WE DO NOT SELL RIGHT NOW, not a permission refusal for the customer's account.
 * Its capability reads «not sellable», exactly like a withdrawn tool, so nobody is told that a source is «not permitted for your account» because we stopped selling it. Every other blocked tool keeps «not permitted».
 */
describe("D-0835: a held tool reads as «not sellable», never as «not permitted for your account»", () => {
  /** The held ids, read from the file under test (never hard-coded here: the rule is about whatever is held). */
  const heldIds = Object.keys((JSON.parse(readFileSync("data/treg/endpoint_holds.json", "utf8")) as { holds: Record<string, unknown> }).holds);
  const allowed = (id: string): boolean => !blockedEndpointReason(id) && policyVerdict(id, { isAdmin: false, verifiedBusiness: false }).allowed;
  const registryOf = (extra: Partial<RegistryAvailability> = {}): CapabilityRegistry =>
    buildCapabilityRegistry(catalog, { isAllowed: allowed, webKeys: { firecrawl: true, contextdev: true }, dailyCapUsd: { firecrawl: 1, contextdev: 1 }, handCards: true, extendedFamilies: true, ...extra });
  const facts = routingFactsOf(loadRegistryArtifact(), { minLevel: minLevelFor(false) });
  const REG = registryOf();

  it("1) J14 unchanged: a customer who still has non-held routes and a spent daily cap is told the provider is unavailable, not that his account is not permitted", () => {
    const exhausted = registryOf({ tregDailyCapUsd: 0.8, spentTodayUsd: { treg: 0.9 }, webKeys: { firecrawl: false, contextdev: false } });
    // the comments request has two stages; the parents one is the one the cap spends
    const comments = discoverCapabilities(researchNeedOf({ request: "هات تعليقات تيك توك عن السياحة", extendedFamilies: true }), exhausted, { routing: facts });
    expect(comments.status).toBe("unsupported");
    const parents = comments.unsupported.find((u) => u.stageKey === "tiktok_parents")!;
    expect(parents.reason).toBe("provider_unavailable");
    // the customer still has routes that are not held: they are refused only because the daily cap is spent
    const stage = comments.stages.find((s) => s.stage.key === "tiktok_parents")!;
    expect(stage.rejected.filter((r) => r.reason === "provider_daily_cap_exhausted").length).toBeGreaterThan(0);
    // the one sentence the customer reads is the provider's, not his account's
    const posts = discoverCapabilities(researchNeedOf({ request: "هات بوستات تيك توك عن السعرات", extendedFamilies: true }), exhausted, { routing: facts });
    expect(posts.unsupported.map((u) => u.reason)).toEqual(["provider_unavailable"]);
    expect(whyUnsupportedAr(posts.unsupported.map((u) => u.reason))).toBe("المصدر الذي يقدّمها غير متاح الآن");
    expect(posts.messageAr).toContain("المصدر الذي يقدّمها غير متاح الآن");
    expect(posts.messageAr).not.toContain("غير مسموح بها لحسابك");
  });

  it("2) every held id that has a capability reads «not sellable» (the tool we do not sell right now)", () => {
    const heldCaps = REG.all.filter((c) => heldIds.includes(c.id));
    expect(heldCaps.length, "the held ids that carry a capability").toBeGreaterThan(0);
    for (const c of heldCaps) expect(c.unavailable, c.id).toBe("not_sellable");
    // and none of them reads as a permission refusal
    for (const c of heldCaps) expect(c.unavailable === "not_permitted", c.id).toBe(false);
  });

  it("3) counter-case: a blocked tool that is NOT held still reads «not permitted»", () => {
    // a real blocked id that the policy refuses for a reason other than the hold (found by the code, not named here)
    const blockedNotHeld = catalog.endpoints.filter((e) => categoryOf(e.id) === "blocked" && policyRuleOf(e.id) !== "B6_held_contract" && isSellable(e.id, catalog));
    expect(blockedNotHeld.length, "blocked ids that are not held").toBeGreaterThan(0);
    // the source row keeps its capability, so the registry builds a capability for it
    const source = REG.all.find((c) => c.operation === "social.parents" && c.provider === "treg")!;
    let checked = 0;
    for (const target of blockedNotHeld) {
      const copy = { ...catalog.byId.get(source.id)!, id: target.id };
      const probeCatalog = { ...catalog, endpoints: [copy], byId: new Map(catalog.byId).set(target.id, copy) };
      const probeRegistry = buildCapabilityRegistry(probeCatalog, { isAllowed: allowed, webKeys: { firecrawl: true, contextdev: true }, dailyCapUsd: { firecrawl: 1, contextdev: 1 }, handCards: true, extendedFamilies: true });
      const cap = probeRegistry.all.find((c) => c.id === target.id);
      expect(cap, target.id).toBeTruthy();
      expect(cap!.unavailable, target.id).toBe("not_permitted");
      checked++;
    }
    expect(checked).toBeGreaterThan(0);
  });

  it("4) counter-case: a stage whose only capable routes are held ids says «no capability», never «not permitted»", () => {
    const heldOnly = { ...REG, all: REG.all.filter((c) => heldIds.includes(c.id)), byId: new Map([...REG.byId].filter(([id]) => heldIds.includes(id))) };
    const d = discoverCapabilities(researchNeedOf({ request: "هات بوستات تيك توك عن السعرات", extendedFamilies: true }), heldOnly);
    expect(d.unsupported.length).toBeGreaterThan(0);
    for (const u of d.unsupported) expect(u.reason, u.stageKey).toBe("no_capability");
    expect(d.unsupported.map((u) => u.reason)).not.toContain("not_permitted");
  });

  it("5) the execution gate still refuses a held id before any call", () => {
    for (const id of heldIds) {
      const e = catalog.byId.get(id);
      expect(e, id).toBeTruthy();
      expect(blockedEndpointReason(id, e?.scope ?? null), id).toBe("policy_blocked");
      expect(policyVerdict(id, null).allowed, id).toBe(false);
      expect(usableEndpoint(e!, catalog, null), id).toBe(false);
    }
  });
});

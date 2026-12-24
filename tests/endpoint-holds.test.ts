import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { blockedEndpointReason } from "../src/lib/treg/blockList";
import { categoryOf, isListableOnServices, policyRuleOf, policyVerdict } from "../src/lib/treg/dataPolicy";
import { isSellable, loadTregCatalog } from "../src/lib/treg/catalog";
import { isLiveCatalogEndpoint } from "../src/lib/liveServicesCatalog";
import { candidatesFor, capabilityOf, usableEndpoint } from "../agent/src/llmPlanner/catalogView";

const RELEASED_IDS = [
  "crawl4ai.web.crawl",
  "crawl4ai.ai-search.chatgpt.scrape",
  "crawl4ai.tiktok-shop.product.detail",
] as const;

/**
 * R = the seven retired video ids held by DT-20261221-retired-hold (D-0718). Independent literals, never derived
 * from data/treg/endpoint_holds.json (the file under test may not define its own expectation).
 * The upstream spelling drops the second `x.` segment; the repo spelling keeps it.
 */
const R = [
  "openrouter.x.alibaba-wan-2-6",
  "openrouter.x.alibaba-wan-2-7",
  "openrouter.x.bytedance-seedance-1-5-pro",
  "openrouter.x.kwaivgi-kling-v3-0-pro",
  "openrouter.x.kwaivgi-kling-v3-0-std",
  "openrouter.x.kwaivgi-kling-video-o1",
  "openrouter.x.openai-sora-2-pro",
] as const;

/**
 * S = three sibling ids that must stay allowed: two share a provider and a tail with an R id, the third is a
 * different provider with a similar tail. A whole-provider or partial-name hold would catch one of them.
 */
const S = [
  "openrouter.x.bytedance-seedance-2-0",
  "openrouter.x.alibaba-wan-3-0-prime",
  "replicate.x.openai-sora-2",
] as const;

/** The upstream spelling of one S id, a provider-collision counterexample: it cannot satisfy openrouter.x.openai-sora-2-pro. */
const UPSTREAM_PROVIDER_COLLISION = "replicate.openai-sora-2-pro";

const catalog = loadTregCatalog();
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
    // the seven retired ids are blocked now, so they are projected back to `public` in a COPY of the category map;
    // the digest below is then the same one origin/main produced (only the 3 released ids and the status poll differ)
    const projected: Record<string, string> = { ...policy.endpoints };
    for (const id of R) projected[id] = "public";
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
    expect(sync.match(/"revision": (\d+)/)?.[1]).toBe("16"); // OPS-TREG-price-rev16 (D-0810): revision 16 (4 price_sync entries sinceRev 16 + 3 limadata declared corrections sinceRev 16; stamp only for this assertion); // OPS-TREG-price-rev15 (D-0796): revision 15 (22 DFS per_result entries rewritten to a per-record price with a call fee, sinceRev 15; stamp only for this assertion); // OPS-TREG-price-rev14 (PART 2, D-0788): revision 14 (Akta cap-only, DFS serp organic 0.004, 3 leadsforge ids priced; DFS + leadsforge sinceRev 14, stamp only for this assertion); OPS-TREG-price-rev13 (A1, D-0781): revision 13 (7 Findymail finder rows, sinceRev 13; the employees price moved by the declared correction, sinceRev 13); OPS-TREG-price-rev12: revision 12 (13 TREG price rises, 2 hold ids, 2 SpyFu row maxima, all sinceRev 12); OPS-TREG-cloro-reprice: revision 11 (5 Cloro prices lose TREG's sync surcharge, sinceRev 11); DT-20261219-treg-undercharge-sweep: revision 10 (D-0651: 113 TREG price rows with sinceRev 10, 622 cap-only rows with no price move); DT-20261219-diffbot-facet-cap: revision 9 (2 diffbot search caps, sinceRev 9); DT-20261218-treg-rev8-holds: revision 8 (3 TREG row bills with sinceRev 8: icypeas x2, leadsforge phone bulk); DT-20261218-treg-price-holds: revision 7 (D-0649) adds entries dated 2026-12-18 only; the filter below still drops them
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

describe("DT-20261221-retired-hold (D-0718): the seven retired video ids are held", () => {
  it("the hold file holds exactly the seven R ids, with the reason, date and task of the order", async () => {
    const raw = JSON.parse(readFileSync("data/treg/endpoint_holds.json", "utf8")) as {
      version: number;
      note?: string;
      holds: Record<string, { reason?: string; since?: string; task?: string }>;
    };
    expect(raw.version).toBe(1);
    expect(Object.keys(raw.holds).sort()).toEqual([...R].sort());
    for (const id of R) {
      expect(raw.holds[id], id).toBeTruthy();
      expect(raw.holds[id].reason, id).toBe("Retired upstream in TREG 2026-12-21 13:00 snapshot (D-0718)");
      expect(raw.holds[id].since, id).toBe("2026-12-21");
      expect(raw.holds[id].task, id).toBe("DT-20261221-retired-hold");
    }
  });

  it("the generator reads exactly the seven held ids, and a missing file still holds nothing", async () => {
    const mod = (await import("../scripts/treg/build-data-policy.mjs")) as { readHeldIds: (file?: string) => Set<string> };
    expect([...mod.readHeldIds()].sort()).toEqual([...R].sort());
    expect(mod.readHeldIds("/nonexistent/endpoint_holds.json").size).toBe(0);
  });

  it.each(R)("%s is in the raw catalog and is refused by the policy for every account", (id) => {
    const e = catalog.byId.get(id);
    expect(e, id).toBeTruthy();
    expect(rawIds.has(id), id).toBe(true);
    expect(isSellable(id, catalog), id).toBe(true);
    expect(categoryOf(id), id).toBe("blocked");
    expect(policyRuleOf(id), id).toBe("B6_held_contract");
    expect(blockedEndpointReason(id, e?.scope ?? null), id).toBe("policy_blocked");
    expect(policyVerdict(id, null), id).toEqual({ allowed: false, category: "blocked", reason: "blocked" });
    // the admin is refused too: a hold is not a permission
    expect(policyVerdict(id, { isAdmin: true, verifiedBusiness: true }), id).toEqual({ allowed: false, category: "blocked", reason: "blocked" });
    expect(isListableOnServices(id), id).toBe(false);
  });

  it.each(R)("%s is never offered to the planner, the funded planner or the live services", (id) => {
    const e = catalog.byId.get(id)!;
    expect(usableEndpoint(e, catalog, null), id).toBe(false);
    expect(usableEndpoint(e, catalog, null, true), id).toBe(false);
    expect(isLiveCatalogEndpoint(e, catalog), id).toBe(false);
    const offered = candidatesFor(catalog, null, e.platform, capabilityOf(e), catalog.endpoints.length);
    expect(offered.map((x) => x.id), id).not.toContain(id);
    const offeredFunded = candidatesFor(catalog, null, e.platform, capabilityOf(e), catalog.endpoints.length, { includeFunded: true });
    expect(offeredFunded.map((x) => x.id), id).not.toContain(id);
  });

  it("no R id appears in the full live eligibility filter", () => {
    const live = catalog.endpoints.filter((e) => isLiveCatalogEndpoint(e, catalog)).map((e) => e.id);
    for (const id of R) expect(live, id).not.toContain(id);
  });

  it.each(S)("%s stays sellable, public and allowed: no hold, no policy rule, no block", (id) => {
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

  it("the upstream spelling of one S id is a provider collision, not a held id", () => {
    expect(rawIds.has(UPSTREAM_PROVIDER_COLLISION), UPSTREAM_PROVIDER_COLLISION).toBe(false);
    expect(categoryOf(UPSTREAM_PROVIDER_COLLISION), UPSTREAM_PROVIDER_COLLISION).not.toBe("blocked");
    expect(R, "the collision must not be one of the held ids").not.toContain(UPSTREAM_PROVIDER_COLLISION);
  });
});

describe("DT-20261221-retired-hold (D-0718): the hold is a policy decision, not a media exclusion", () => {
  /**
   * The seven ids are `video-gen`, so the media filter already hid them from the planner and from /services.
   * That would make any assertion about them vacuous. This probe takes one real, non-media row and swaps ONLY
   * its `id`, so the row keeps a sellable platform, a capability and a price, and the three filters see only the id.
   * The original id and the three S ids must pass all three filters; every R id must fail all three.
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

    for (const id of [PROBE_SOURCE_ID, ...S]) {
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

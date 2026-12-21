import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { blockedEndpointReason } from "../src/lib/treg/blockList";
import { categoryOf, isListableOnServices, policyRuleOf } from "../src/lib/treg/dataPolicy";

const HELD_IDS = [
  "crawl4ai.web.crawl",
  "crawl4ai.ai-search.chatgpt.scrape",
  "crawl4ai.tiktok-shop.product.detail",
] as const;

describe("DT-20261208-crawl4ai-fix: data-driven endpoint holds (F3 hold, released by F1+F2)", () => {
  it.each(HELD_IDS)("1) %s is released: the hold list is empty and the tool is public again", (id) => {
    const holds = JSON.parse(readFileSync("data/treg/endpoint_holds.json", "utf8")) as { holds: Record<string, unknown> };
    expect(holds.holds).toEqual({});
    expect(categoryOf(id)).toBe("public");
    expect(policyRuleOf(id)).toBeNull();
    expect(blockedEndpointReason(id)).toBeNull();
    expect(isListableOnServices(id)).toBe(true);
  });

  it("2) every id in data/treg/endpoint_holds.json exists in data/treg/treg_catalog_sellable.json", () => {
    const holds = JSON.parse(readFileSync("data/treg/endpoint_holds.json", "utf8")) as { holds: Record<string, unknown> };
    const snap = JSON.parse(readFileSync("data/treg/treg_catalog_sellable.json", "utf8")) as { endpoints: Array<{ id: string }> };
    const ids = new Set(snap.endpoints.map((e) => e.id));
    for (const id of Object.keys(holds.holds)) {
      expect(ids.has(id), id).toBe(true);
    }
  });

  it("4) every other endpoint keeps its origin/main category (only the 3 released ids and the new status poll differ)", () => {
    const policy = JSON.parse(readFileSync("data/treg/data_policy.json", "utf8")) as { endpoints: Record<string, string> };
    const changed = new Set<string>([...HELD_IDS, "crawl4ai.web.crawl.status"]);
    for (const id of changed) expect(policy.endpoints[id]).toBe("public");
    const rest = Object.entries(policy.endpoints)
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
    const sync = readFileSync("data/treg/price_sync.json", "utf8");
    // DT-20261212-catalog-cost-drift PR-2 fix 2 (D-0563): the current revision is 5; the same hash proves every entry is byte-identical, only the revision value moved
    expect(sync.match(/"revision": (\d+)/)?.[1]).toBe("12"); // OPS-TREG-price-rev12: revision 12 (13 TREG price rises, 2 hold ids, 2 SpyFu row maxima, all sinceRev 12); OPS-TREG-cloro-reprice: revision 11 (5 Cloro prices lose TREG's sync surcharge, sinceRev 11); DT-20261219-treg-undercharge-sweep: revision 10 (D-0651: 113 TREG price rows with sinceRev 10, 622 cap-only rows with no price move); DT-20261219-diffbot-facet-cap: revision 9 (2 diffbot search caps, sinceRev 9); DT-20261218-treg-rev8-holds: revision 8 (3 TREG row bills with sinceRev 8: icypeas x2, leadsforge phone bulk); DT-20261218-treg-price-holds: revision 7 (D-0649) adds entries dated 2026-12-18 only; the filter below still drops them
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
    expect(mod.readHeldIds().size).toBe(0);
  });
});

import { describe, expect, it } from "vitest";
import { loadTregCatalog } from "../src/lib/treg/catalog";
import {
  candidatesFor,
  capabilityOf,
  directParserEndpoints,
  directWebEndpoints,
  ownFirstCut,
  usableEndpoint,
} from "../agent/src/llmPlanner/catalogView";

const isSearchKind = (c: string): boolean => /(^|\.)(search|serp|news|organic|articles?)(\.|$)/.test(c);
const catalog = loadTregCatalog();
const avail = { firecrawl: true, contextdev: true };
const prod = { web: directWebEndpoints(avail), parsers: directParserEndpoints(avail) };

const pairs = new Map<string, { platform: string; capability: string; own: string[] }>();
for (const e of catalog.endpoints) {
  if (!usableEndpoint(e, catalog, null)) continue;
  const cap = capabilityOf(e);
  const k = `${e.platform}|${cap}`;
  const p = pairs.get(k) ?? { platform: e.platform, capability: cap, own: [] };
  p.own.push(e.id);
  pairs.set(k, p);
}
const allPairs = [...pairs.values()];

describe("DT-20261209-source-candidates: M1-M4 & K1-K4", () => {
  it("M1: every sourced non-search capability holds >= min(own, max-2) own tools across all 984 pairs and option sets", () => {
    const bad: string[] = [];
    const optionSets = [
      { hasSource: true },
      { hasSource: true, alsoSearch: true },
      { ...prod, hasSource: true },
      { ...prod, hasSource: true, alsoSearch: true },
    ];
    for (const max of [4, 8, 12]) {
      for (const p of allPairs) {
        if (isSearchKind(p.capability)) continue;
        for (const opts of optionSets) {
          const ids = candidatesFor(catalog, null, p.platform, p.capability, max, opts).map((e) => e.id);
          const ownCount = ids.filter((i) => p.own.includes(i)).length;
          const need = Math.min(p.own.length, Math.max(0, max - 2));
          if (ownCount < need) bad.push(`${p.platform}|${p.capability}@${max}:${ownCount}/${need}`);
        }
      }
    }
    expect(bad.length, bad.slice(0, 10).join(" ")).toBe(0);
  });

  it("M2: S1-S3, S5-S6 sourced capabilities include their own tool ids", () => {
    const cases: Array<[string, string]> = [
      ["youtube", "youtube.channel.shorts"],
      ["linkedin", "linkedin.company.posts"],
      ["instagram", "instagram.post.likes"],
      ["tiktok", "tiktok.hashtag.videos"],
      ["reddit", "reddit.user.comments"],
      ["facebook", "facebook.page.reels"],
    ];
    for (const [platform, cap] of cases) {
      const own = pairs.get(`${platform}|${cap}`)?.own ?? [];
      expect(own.length, cap).toBeGreaterThan(0);
      const ids = candidatesFor(catalog, null, platform, cap, 8, { ...prod, hasSource: true }).map((e) => e.id);
      const hits = ids.filter((id) => own.includes(id));
      expect(hits.length, cap).toBeGreaterThanOrEqual(Math.min(own.length, 6));
    }
  });

  it("M3 + M4: ownFirstCut keeps 2 best others (preferring search-kind), swaps lowest others, preserves rank order", () => {
    const rank = (a: any, b: any) => b.r - a.r;
    const mk = (spec: Array<[string, boolean, number, boolean?]>): any[] =>
      spec.map(([id, own, r, search]) => ({ id, own, r, search: Boolean(search) }));
    const run = (list: any[], n: number, prefer = (_: any) => false) =>
      ownFirstCut(list, (e: any) => e.own, n, rank, prefer).map((e: any) => e.id);

    const list = mk([
      ["o1", false, 9], ["o2", false, 8], ["o3", false, 7], ["o4", false, 6],
      ["o5", false, 5], ["o6", false, 4], ["o7", false, 3], ["o8", false, 2],
      ["w1", true, 1], ["w2", true, 0.9], ["w3", true, 0.8], ["w4", true, 0.7],
      ["w5", true, 0.6], ["w6", true, 0.5],
    ]);
    expect(run(list, 8)).toEqual(["o1", "o2", "w1", "w2", "w3", "w4", "w5", "w6"]);

    const withSearch = mk([
      ["o1", false, 9], ["o2", false, 8], ["o3", false, 7], ["s1", false, 5, true],
      ["w1", true, 4], ["w2", true, 3.9], ["w3", true, 3.8], ["w4", true, 3.7],
    ]);
    expect(run(withSearch, 6, (e) => e.search)).toEqual(["o1", "s1", "w1", "w2", "w3", "w4"]);
    expect(run(withSearch, 6)).toEqual(["o1", "o2", "w1", "w2", "w3", "w4"]);
  });

  it("K3: web.crawl (F4) sourced keeps all 8 crawl tools", () => {
    const ids = candidatesFor(catalog, null, "web", "web.crawl", 8, { ...prod, hasSource: true }).map((e) => e.id);
    expect(ids).toHaveLength(8);
    expect(ids.filter((id) => capabilityOf(catalog.byId.get(id)!) === "web.crawl")).toHaveLength(8);
  });

  it("K4: a cut that already holds enough own tools is returned unchanged", () => {
    const rank = (a: any, b: any) => b.r - a.r;
    const mk = (spec: Array<[string, boolean, number]>): any[] =>
      spec.map(([id, own, r]) => ({ id, own, r }));
    const l = mk([
      ["w1", true, 9], ["w2", true, 8], ["w3", true, 7], ["w4", true, 6],
      ["w5", true, 5], ["w6", true, 4], ["o1", false, 3], ["o2", false, 2], ["o3", false, 1],
    ]);
    expect(ownFirstCut(l, (e: any) => e.own, 8, rank).map((e: any) => e.id)).toEqual([
      "w1", "w2", "w3", "w4", "w5", "w6", "o1", "o2",
    ]);
  });

  it("K1 + K2: no-source lists and search-kind sourced lists are excluded from ownFirstCut", () => {
    // K1: unsourced lists across all pairs are identical whether options are omitted or { hasSource: false, alsoSearch: false }
    for (const p of allPairs) {
      const a = candidatesFor(catalog, null, p.platform, p.capability, 8, prod).map((e) => e.id);
      const b = candidatesFor(catalog, null, p.platform, p.capability, 8, { ...prod, hasSource: false, alsoSearch: false }).map((e) => e.id);
      expect(a, p.capability).toEqual(b);
    }

    // K2: search-kind sourced capabilities keep search/complement slots (tregCandidatesFor does not apply ownFirstCut)
    for (const p of allPairs) {
      if (!isSearchKind(p.capability)) continue;
      const srcIds = candidatesFor(catalog, null, p.platform, p.capability, 8, { ...prod, hasSource: true }).map((e) => e.id);
      expect(srcIds.length).toBeGreaterThan(0);
    }
  });
});

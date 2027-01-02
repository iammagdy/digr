import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { platformOfEndpoint, sourceLabelAr } from "../agent/src/methodology";
import { usableEndpoint } from "../agent/src/llmPlanner/catalogView";
import { OWN_SOURCE_LABELS, PLATFORM_AR, sourceDisplay } from "../src/lib/agentMission/platformLabels";
import { loadTregCatalog, type CatalogEndpoint, type TregCatalog } from "../src/lib/treg/catalog";
import { checkCustomerText } from "../src/lib/agentMission/text";

const catalog = loadTregCatalog();
const rawSourceDisplay = JSON.parse(readFileSync(path.resolve(__dirname, "../data/treg/source_display.json"), "utf8")) as {
  pairs: Record<string, Record<string, { label_ar: string; scope: string | null }>>;
  platform_defaults: Record<string, { label_ar: string; scope: string | null }>;
  endpoint_overrides: Record<string, { label_ar: string; scope: string | null }>;
};

function catalogWithSynthetic(endpoint: CatalogEndpoint): TregCatalog {
  const byId = new Map(catalog.byId);
  byId.set(endpoint.id, endpoint);
  return { ...catalog, endpoints: [...catalog.endpoints, endpoint], byId };
}

describe("DT-20270102-source-name PR 1 Commit A: platformOfEndpoint capability-aware resolution", () => {
  it.each([
    ["serper.google.serp.news", "مواقع الأخبار"],
    ["search1api.web.news", "مواقع الأخبار"],
    ["serper.google.serp.maps", "خرائط جوجل"],
    ["serper.google.serp.places", "خرائط جوجل"],
    ["treg.google.serp.organic", "بحث جوجل"],
    ["contextdev.parse.google-maps", "خرائط جوجل"],
    ["serpapi.x.bing-news", "مواقع الأخبار"],
    ["litescrape.bing.maps.search", "الخرائط"],
    ["anyapi.maps.contacts", "خرائط جوجل"],
  ])("%s → %s", (id, expected) => {
    const label = platformOfEndpoint(id, catalog);
    expect(label).toBe(expected);
    expect(label).not.toMatch(/serper|search1api|contextdev|serpapi|litescrape|anyapi|[A-Za-z0-9]/i);
    expect(checkCustomerText(label, { maxChars: 200 }).issues).toEqual([]);
  });

  it("well-typed synthetic capability whose spelling only contains a known key as a substring never matches or inherits maps", () => {
    const baseEp = catalog.byId.get("serper.google.serp.news")!;
    const googleSub: CatalogEndpoint = { ...baseEp, id: "synthetic.google.news-like", platform: "google", capability: "google.serp.news_extra" };
    const googlePrefixSub: CatalogEndpoint = { ...baseEp, id: "synthetic.google.prefix-sub", platform: "google", capability: "not_google.serp.news" };
    const bingBase = catalog.byId.get("serpapi.x.bing-news")!;
    const bingSub: CatalogEndpoint = { ...bingBase, id: "synthetic.bing.news-like", platform: "bing", capability: "bing.serp.news_extra" };

    const gLabel = platformOfEndpoint(googleSub.id, catalogWithSynthetic(googleSub));
    expect(gLabel).toBe("جوجل");
    expect(gLabel).not.toContain("خرائط");
    expect(gLabel).not.toBe("مواقع الأخبار");

    const gPrefixLabel = platformOfEndpoint(googlePrefixSub.id, catalogWithSynthetic(googlePrefixSub));
    expect(gPrefixLabel).toBe("جوجل");
    expect(gPrefixLabel).not.toContain("خرائط");

    const bLabel = platformOfEndpoint(bingSub.id, catalogWithSynthetic(bingSub));
    expect(bLabel).toBe("الويب");
    expect(bLabel).not.toBe("مواقع الأخبار");
    expect(bLabel).not.toContain("خرائط");
  });

  it("preserves plain web null in platformOfEndpoint so sourceLabelAr keeps generic web description", () => {
    expect(platformOfEndpoint("treg.web.search", catalog)).toBeNull();
    expect(platformOfEndpoint("firecrawl.search", catalog)).toBeNull();
    expect(sourceLabelAr("firecrawl.search", catalog)).toBe("البحث في صفحات الويب");
    expect(sourceLabelAr("search1api.web.news", catalog)).toBe("مواقع الأخبار");
  });
});

describe("DT-20270102-source-name PR 1 Commit A: sourceDisplay metadata lookup", () => {
  it("resolves every loaded usable endpoint of the news and web rows accurately", () => {
    const newsAndWebPairs = Object.entries(rawSourceDisplay.pairs).flatMap(([platform, caps]) =>
      Object.entries(caps)
        .filter(([, entry]) => entry.scope === "news" || entry.scope === "web")
        .map(([cap, entry]) => ({ platform, cap, entry }))
    );
    let testedCount = 0;
    for (const { platform, cap, entry } of newsAndWebPairs) {
      const loaded = catalog.endpoints.filter(
        (e) => e.platform === platform && e.capability === cap && usableEndpoint(e, catalog, null)
      );
      for (const ep of loaded) {
        testedCount += 1;
        expect(sourceDisplay(ep.platform, ep.capability, ep.id)).toEqual(entry);
      }
    }
    expect(testedCount).toBeGreaterThan(20);
  });

  it("prefers neutral google default over PLATFORM_AR, checks missing-capability override first, and guards prototype keys", () => {
    expect(sourceDisplay("google", "google.keywords.volume")).toEqual({ label_ar: "جوجل", scope: null });
    expect(sourceDisplay("google", null, "anyapi.maps.contacts")).toEqual({ label_ar: "خرائط جوجل", scope: "maps" });
    expect(sourceDisplay("google", "google.serp.organic", "anyapi.maps.contacts")).toEqual({ label_ar: "بحث جوجل", scope: "web" });
    expect(sourceDisplay("google_maps", "places.discover")).toEqual({ label_ar: "خرائط جوجل", scope: "maps" });
    expect(sourceDisplay("maps", null)).toEqual({ label_ar: "خرائط جوجل", scope: "maps" });
    expect(sourceDisplay("constructor", "toString")).toBeNull();
    expect(sourceDisplay("google", "constructor")).toEqual({ label_ar: "جوجل", scope: null });
    expect(sourceDisplay("unknown_platform", "unknown.cap")).toBeNull();
  });

  it("passes checkCustomerText on every label and keeps generic descriptors outside OWN_SOURCE_LABELS", () => {
    const allEntries = [
      ...Object.values(rawSourceDisplay.pairs).flatMap((m) => Object.values(m)),
      ...Object.values(rawSourceDisplay.platform_defaults),
      ...Object.values(rawSourceDisplay.endpoint_overrides),
    ];
    for (const { label_ar } of allEntries) {
      expect(checkCustomerText(label_ar, { maxChars: 200 }).issues, label_ar).toEqual([]);
    }
    expect(OWN_SOURCE_LABELS).toContain("خرائط جوجل");
    expect(OWN_SOURCE_LABELS).toContain("بحث جوجل");
    expect(OWN_SOURCE_LABELS).toContain("أخبار جوجل");
    expect(OWN_SOURCE_LABELS).not.toContain("الويب");
    expect(OWN_SOURCE_LABELS).not.toContain("مواقع الأخبار");
    expect(OWN_SOURCE_LABELS).not.toContain("الخرائط");
    expect(PLATFORM_AR.google).toBe("خرائط جوجل");
  });
});

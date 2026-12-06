import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CAPABILITIES, MULTI_PROVIDER_CONTRACTS, capabilitiesOfProvider, capabilityById, sellableCapabilities } from "../src/lib/multiProvider/catalog";
import { ROUTE_DEFS } from "../src/lib/multiProvider/routes";

/**
 * DT-20261206-launch-safety-1 part B (D-0485): Firecrawl's /extract is shut down upstream on 2026-12-10, so it is in no catalog the planner or the services page can read. Synthetic: reads the repo's own files only.
 */
const REMOVED = "firecrawl.extract";
const registryText = readFileSync(new URL("../data/capabilities/registry.json", import.meta.url), "utf8");

describe("firecrawl.extract is gone from every catalog and registry", () => {
  it("must-pass: not in the capability catalog, its Firecrawl list, the sellable list, the contracts or any route", () => {
    expect(capabilityById(REMOVED)).toBeUndefined();
    expect(CAPABILITIES.map((c) => c.id)).not.toContain(REMOVED);
    expect(capabilitiesOfProvider("firecrawl").map((c) => c.id)).not.toContain(REMOVED);
    expect(sellableCapabilities().map((c) => c.id)).not.toContain(REMOVED);
    expect(MULTI_PROVIDER_CONTRACTS.map((c) => c.endpoint_id)).not.toContain(REMOVED);
    expect(ROUTE_DEFS.flatMap((r) => r.stages.flatMap((s) => s.capabilityIds))).not.toContain(REMOVED);
  });
  it("must-pass: not in the generated registry file (capabilities or advertised-only)", () => {
    expect(registryText).not.toContain(`"${REMOVED}"`);
    expect(registryText).not.toContain(`"${REMOVED}#`);
  });
  it("counter: the Firecrawl backup stays: search, scrape, map and the structured scrape are still there, priced as before", () => {
    const ids = capabilitiesOfProvider("firecrawl").map((c) => c.id).sort();
    expect(ids).toEqual(["firecrawl.agent", "firecrawl.map", "firecrawl.scrape", "firecrawl.scrape_json", "firecrawl.search"]);
    expect(capabilityById("firecrawl.search")!.costPerCallUsd).toBe(0.01);
    expect(capabilityById("firecrawl.scrape")!.costPerCallUsd).toBe(0.005);
    expect(capabilityById("firecrawl.map")!.costPerCallUsd).toBe(0.005);
    expect(capabilityById("firecrawl.scrape_json")!.costPerCallUsd).toBe(0.025);
    expect(CAPABILITIES.length).toBe(12);
  });
  it("counter: the registry keeps its 491 capabilities (main after #785, minus firecrawl.extract) and the 2 Firecrawl entries (search, scrape)", () => {
    const a = JSON.parse(registryText) as { counts: { capabilities: number }; capabilities: Array<{ id: string; provider: string }> };
    // PR #785 added 3 companies.news* rows (488 -> 491) after firecrawl.extract was removed
    expect(a.counts.capabilities).toBe(491);
    expect(a.capabilities.filter((c) => c.provider === "firecrawl").map((c) => c.id).sort()).toEqual(["firecrawl.scrape", "firecrawl.search"]);
  });
});

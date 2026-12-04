import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { loadTregCatalog } from "../src/lib/treg/catalog";
import { findClassificationRow, getLiveServicesCatalog } from "../src/lib/liveServicesCatalog";
import { blockedEndpointReason } from "../src/lib/treg/blockList";
import { categoryOf, endpointIdsOf, policyRuleOf } from "../src/lib/treg/dataPolicy";
import { usableEndpoint, candidatesFor } from "../agent/src/llmPlanner/catalogView";
import { RULES, classificationLookup } from "../scripts/treg/build-data-policy.mjs";
import { makeHarness } from "./helpers/agentHarness";

vi.stubGlobal("fetch", () => { throw new Error("a real network call was attempted"); });

const catalog = loadTregCatalog();
/** The classes the reviewed catalog marks as acting on the caller's own account or writing (the same two words the generator reads). */
const CLASS_BLOCKED = ["own", "write"];
/** Every endpoint of the snapshot that the reviewed classification marks own-account or write. DERIVED from the data (never a typed list), so this test reads nothing outside the repo. */
const classBlocked = catalog.endpoints.filter((e) => categoryOf(e.id) !== "unclassified" && CLASS_BLOCKED.includes(findClassificationRow(e)?.cls as string));

describe("DT-20261203 batch 1b: own-account and write rows of the reviewed classification are never offered, sampled or run", () => {
  it("T1 every such endpoint is blocked by policy and unusable by the planner (funded or not); the set is not empty", () => {
    expect(classBlocked.length).toBeGreaterThanOrEqual(32);
    for (const e of classBlocked) {
      expect(categoryOf(e.id), e.id).toBe("blocked");
      expect(usableEndpoint(e, catalog, null, false), `${e.id} usable`).toBe(false);
      expect(usableEndpoint(e, catalog, null, true), `${e.id} usable (funded)`).toBe(false);
    }
    // the ones that only the new rule catches carry its id and the gateway's policy reason
    const onlyB5 = classBlocked.filter((e) => policyRuleOf(e.id) === "B5_catalog_class");
    expect(onlyB5.length).toBeGreaterThanOrEqual(30);
    for (const e of onlyB5) expect(blockedEndpointReason(e.id, e.scope ?? null), e.id).toBe("policy_blocked");
  });

  it("T2 the model cannot be offered one: no candidate list of any platform/capability that holds a blocked row contains it", () => {
    const blockedIds = new Set(classBlocked.map((e) => e.id));
    const seen = new Set<string>();
    for (const e of classBlocked) {
      const key = `${e.platform}|${e.capability}`;
      if (seen.has(key)) continue;
      seen.add(key);
      for (const c of candidatesFor(catalog, null, e.platform, e.capability ?? `${e.platform}.other`, 50)) expect(blockedIds.has(c.id), `${c.id} offered for ${key}`).toBe(false);
    }
  });

  it("T3 the gateway refuses one named by the model and sends nothing", async () => {
    const sample = classBlocked.filter((e) => policyRuleOf(e.id) === "B5_catalog_class").slice(0, 3);
    expect(sample.length).toBe(3);
    const h = makeHarness();
    for (const e of sample) expect(await h.gateway.tregCall({ endpoint_id: e.id, params: {} }), e.id).toMatchObject({ ok: false, refused: "blocked" });
    expect(h.call).not.toHaveBeenCalled();
    expect(h.providerCosts).toHaveLength(0);
  });

  it("T4 COUNTERS: read-class public rows and the private-by-owner-decision rows stay usable", () => {
    const readPublic = catalog.endpoints.filter((e) => findClassificationRow(e)?.cls === "read" && categoryOf(e.id) === "public" && usableEndpoint(e, catalog, null, false));
    expect(readPublic.length).toBeGreaterThan(100);
    const privateRows = catalog.endpoints.filter((e) => findClassificationRow(e)?.cls === "private" && usableEndpoint(e, catalog, null, false));
    expect(privateRows.length).toBeGreaterThanOrEqual(30);
  });

  it("T5 no hand list: the rule reads the classification, and the generator names no endpoint id of the blocked set", () => {
    const rule = RULES.find((r: { id: string }) => r.id === "B5_catalog_class");
    expect(rule).toBeDefined();
    const src = readFileSync(new URL("../scripts/treg/build-data-policy.mjs", import.meta.url), "utf-8");
    expect(src).toContain("classification.json");
    expect(src).toContain("classBlockedIds");
    for (const e of classBlocked) expect(src.includes(`"${e.id}"`), e.id).toBe(false);
  });

  it("T6 the listed services are unchanged by the rule: none of them is blocked and the list is not emptied", () => {
    const listed = getLiveServicesCatalog(catalog).sectors.flatMap((s) => s.platforms.flatMap((p) => p.services));
    expect(listed.length).toBeGreaterThanOrEqual(1000);
    const blockedIds = new Set(endpointIdsOf("blocked"));
    for (const e of catalog.endpoints) {
      const row = findClassificationRow(e);
      if (row && !CLASS_BLOCKED.includes(row.cls as string) && categoryOf(e.id) === "public") expect(blockedIds.has(e.id), e.id).toBe(false);
    }
  });

  it("T7 the generator's lookup has the SAME priority as /services: the capability first (with or without its platform prefix), then the name", () => {
    const rows = [
      { platform: "p", key: "alpha.list", en: "Beta list", cls: "own" },
      { platform: "p", key: "beta.list", en: "Gamma", cls: "read" },
    ];
    const lookup = classificationLookup(rows);
    // the endpoint's capability names row 1; its NAME is row 1's English name, but the capability must win
    expect(lookup({ platform: "p", capability: "p.beta.list", name: "Beta list" })?.cls).toBe("read");
    expect(lookup({ platform: "p", capability: "p.alpha.list", name: "Gamma" })?.cls).toBe("own");
    // no capability match: the name decides, case-insensitively
    expect(lookup({ platform: "p", capability: "p.unknown", name: "beta LIST" })?.cls).toBe("own");
    expect(lookup({ platform: "other", capability: "other.alpha.list", name: "Beta list" })).toBeUndefined();
  });
});

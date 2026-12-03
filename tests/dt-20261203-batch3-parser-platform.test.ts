import { describe, expect, it } from "vitest";
import { candidatesFor, capabilitiesOf, directParserEndpoints } from "../agent/src/llmPlanner/catalogView";
import { platformAr } from "../agent/src/llmPlanner/planner";
import { PARSERS } from "../src/lib/agentMission/sources";
import { loadTregCatalog } from "../src/lib/treg/catalog";
import { readFileSync } from "node:fs";

const catalog = loadTregCatalog();
const KEYED = { contextdev: true, firecrawl: true };
const flagged = () => Object.values(PARSERS).filter((p) => p.plannable === true);
const tregPlatforms = () => new Set(catalog.endpoints.map((e) => e.platform));

describe("DT-20261203 batch 3: a plannable page parser is the SOLE candidate of its own platform/capability (QA r1: 3/5 picked the page-fetch route)", () => {
  it("B3-1 data invariant: no plannable parser sits on a platform the TREG catalog serves (so no padding tool can outrank it)", () => {
    expect(flagged().length).toBeGreaterThanOrEqual(4);
    for (const p of flagged()) expect(tregPlatforms().has(p.platform), `${p.id} platform ${p.platform}`).toBe(false);
  });

  it("B3-2 with a URL in the request (hasSource) and without one, the candidates of a parser's platform/capability are exactly the parsers of that platform/capability", () => {
    const parsers = directParserEndpoints(KEYED);
    for (const p of flagged()) {
      const cap = `${p.platform}.${p.capability}`;
      const same = flagged().filter((x) => x.platform === p.platform && x.capability === p.capability).map((x) => x.id).sort();
      for (const hasSource of [true, false]) {
        const ids = candidatesFor(catalog, null, p.platform, cap, 8, { parsers, hasSource }).map((e) => e.id).sort();
        expect(ids, `${cap} hasSource=${hasSource}`).toEqual(same);
      }
    }
  });

  it("B3-3 counter: the platforms the TREG catalog serves carry NO parser as a candidate in any of their capabilities (the page-fetch route is unchanged)", () => {
    const parsers = directParserEndpoints(KEYED);
    const parserIds = new Set(flagged().map((p) => p.id));
    for (const platform of ["web"]) {
      for (const cap of capabilitiesOf(catalog, null, platform, false, parsers)) {
        for (const hasSource of [true, false]) {
          const ids = candidatesFor(catalog, null, platform, cap, 8, { parsers, hasSource }).map((e) => e.id);
          for (const id of ids) expect(parserIds.has(id), `${cap} hasSource=${hasSource} offers ${id}`).toBe(false);
        }
      }
    }
  });

  it("B3-4 counter: the registry still serves the parsers to the company->contacts route (operation from PARSER_CAPABILITIES, platform of that route is null)", () => {
    const reg = JSON.parse(readFileSync("data/capabilities/registry.json", "utf8")) as { capabilities?: Array<{ key: string; operation: string }>; endpoints?: Array<{ key: string; operation: string }> };
    const rows = (reg.capabilities ?? reg.endpoints ?? []) as Array<{ key: string; operation: string }>;
    for (const key of ["contextdev.parse.emails#company.contacts", "contextdev.parse.phone-numbers#company.contacts"]) {
      expect(rows.some((r) => r.key === key && r.operation === "company.contacts"), key).toBe(true);
    }
  });

  it("B3-5 platformAr('webpage') returns 'صفحات الويب' and not 'المنصة'", () => {
    expect(platformAr("webpage")).toBe("صفحات الويب");
    expect(platformAr("webpage")).not.toBe("المنصة");
  });
});

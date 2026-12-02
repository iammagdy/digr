import { describe, expect, it } from "vitest";
import { DISCOVERY_VERSION, plannerCapabilitySection, type CapabilityDiscovery, type RankedCandidate } from "../src/lib/agentMission/capabilities";

function makeCandidate(rank: number, id = `treg.source-${rank}`): RankedCandidate {
  return {
    id,
    provider: "treg",
    rank,
    outputsVerified: true,
    feedsChild: true,
    reachesVolume: true,
    filtersCovered: ["country"],
    preferredOutputs: 1,
    usdPerRow: 0.001 * rank,
    pagination: true,
    maxRowsPerCall: 50,
    outputs: ["company_name"],
    takes: ["query"],
    summary: `source ${rank}`,
    limits: null,
  };
}

function makeDiscovery(candidates: RankedCandidate[]): CapabilityDiscovery {
  return {
    v: DISCOVERY_VERSION,
    status: "supported",
    need: {
      kind: "companies",
      platforms: [],
      comments: false,
      replies: false,
      reviews: false,
      websites: false,
      contacts: { email: false, phone: false },
      people: false,
      count: 10,
      conditions: { period: false, country: true, language: false },
      privacy: "ok",
      unsupportedPlatform: null,
      topic: "software companies",
      source: "objectives",
    },
    stages: [{
      stage: {
        key: "companies",
        operation: "companies.discover",
        platform: null,
        parentKey: null,
        requires: ["company_name"],
        prefers: [],
        accepts: ["query"],
        volume: 10,
        deliver: true,
      },
      eligible: candidates,
      rejected: [],
      selected: candidates[0]?.id ?? null,
      link: null,
    }],
    unsupported: [],
    limitations: [],
    messageAr: null,
    alternativeAr: null,
  };
}

const EXPECTED_SIZE_LINE =
  "SIZE: the customer asked for 51–200 employees. A source marked «size … exact» applies it together with the customer's place and industry; for the companies stage sample one of them first, before the sampling order above. A source without the mark cannot apply the size: the card then tells the customer the size is not guaranteed. Never drop another condition to get the size.";

describe("DT-20261202-size-next P14: plannerCapabilitySection size markers, F-N1 partition, F-N6 SIZE line", () => {
  it("(a) no size → byte-identical to the call without the third argument", () => {
    const discovery = makeDiscovery([makeCandidate(1), makeCandidate(2)]);
    const base = plannerCapabilitySection(discovery);
    const explicitUndefined = plannerCapabilitySection(discovery, undefined, undefined);

    expect(explicitUndefined).toBe(base);
    expect(base).not.toContain("SIZE:");
    expect(base).not.toContain(": exact");
  });

  it("(b) with size → capable id's line ends with `; size 51–200: exact` and the SIZE line is present once as the last line", () => {
    const discovery = makeDiscovery([makeCandidate(1, "treg.plain"), makeCandidate(2, "treg.capable")]);
    const out = plannerCapabilitySection(discovery, 8, {
      min: 51,
      max: 200,
      capable: (id) => id === "treg.capable",
    });
    const lines = out.split("\n");
    const capableLine = lines.find((line) => line.includes("treg.capable"))!;
    const sizeLines = lines.filter((line) => line.startsWith("SIZE:"));

    expect(capableLine.endsWith("; size 51–200: exact")).toBe(true);
    expect(sizeLines).toEqual([EXPECTED_SIZE_LINE]);
    expect(lines[lines.length - 1]).toBe(EXPECTED_SIZE_LINE);
  });

  it("(c) non-capable line has no size tag (kills mutant that tags every line)", () => {
    const discovery = makeDiscovery([makeCandidate(1, "treg.capable"), makeCandidate(2, "treg.plain")]);
    const out = plannerCapabilitySection(discovery, 8, {
      min: 51,
      max: 200,
      capable: (id) => id === "treg.capable",
    });
    const plainLine = out.split("\n").find((line) => line.includes("treg.plain"))!;

    expect(plainLine).not.toContain("; size");
    expect(plainLine).not.toContain(": exact");
  });

  it("(d, F-N1) 12 eligible with the only capable one at rank 12 → partitioned before slice(0, 8), shown first, still numbered `12.`", () => {
    const candidates = Array.from({ length: 12 }, (_, idx) => makeCandidate(idx + 1));
    const discovery = makeDiscovery(candidates);
    const out = plannerCapabilitySection(discovery, 8, {
      min: 51,
      max: 200,
      capable: (id) => id === "treg.source-12",
    });
    const candidateLines = out.split("\n").filter((line) => /^    \d+\. /.test(line));

    expect(candidateLines).toHaveLength(8);
    expect(candidateLines[0]).toContain("12. treg.source-12 ");
    expect(candidateLines[0].endsWith("; size 51–200: exact")).toBe(true);
    expect(candidateLines[1]).toContain("1. treg.source-1 ");
    expect(candidateLines[1]).not.toContain("; size");
  });

  it("(e, F-N6) size given but no shown id is capable → no SIZE line", () => {
    const discovery = makeDiscovery([makeCandidate(1, "treg.plain-a"), makeCandidate(2, "treg.plain-b")]);
    const out = plannerCapabilitySection(discovery, 8, {
      min: 51,
      max: 200,
      capable: () => false,
    });

    expect(out).not.toContain("SIZE:");
    expect(out).not.toContain(": exact");
  });
});

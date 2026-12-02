import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadSystemPrompt } from "../agent/src/prompt";
import { conditionNotSureLineAr, FALLBACK_HEADLINE_AR, FALLBACK_STAGE_TITLE_AR, NOT_SURE_AR, notSureLineAr, OUTAGE_LINE_AR, withCardAudit } from "../agent/src/cardAudit";
import { DISCOVERY_VERSION, plannerCapabilitySection, type CapabilityDiscovery, type RankedCandidate } from "../src/lib/agentMission/capabilities";
import { checkCustomerText } from "../src/lib/agentMission/text";
import { declaredInputsText, wireIssueText, wireNoteText } from "../src/lib/agentMission/wireText";
import { toolDescribeEndpoint } from "../src/lib/modelPlanner/tools";
import { declaredConditionInputsOf, declaredSizeInputOf, loadTregCatalog } from "../src/lib/treg/catalog";
import { sizeWireFor } from "../src/lib/agentMission/sizeWire";
import { NOT_ADMIN } from "./helpers/agentHarness";
import { OP1_SUMMARY, planOf, SIZE_QUOTE, SIZE_REQUEST } from "./helpers/routeCardFixtures";
import type { PlannerModel } from "../agent/src/llmPlanner/planner";

const catalog = loadTregCatalog();

function makeCandidate(rank: number, id: string): RankedCandidate {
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
    outputs: ["name"],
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
        requires: ["name"],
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

/** Frozen baseline output of e924fa77 plannerCapabilitySection for a source without declared inputs (`tomba.companies.search.reveal`). */
const FROZEN_NO_INPUTS_OUTPUT = [
  "VALIDATED CAPABILITIES (computed by code from the catalog, the web sources, the account's policy, the providers' keys and caps; ranked by ability to serve the request first, then price):",
  "- stage companies (companies.discover; must give: name)",
  "    1. tomba.companies.search.reveal [treg] gives name; takes query; pages; 0.001000 USD/row",
  "Ids marked «call with …» are web providers: call them with that tool, never with treg_call; every other id is a catalog source (treg_call / collect_pages). One plan may combine sources of different providers, stage by stage (e.g. places from the catalog and their reviews from a parser): pick per stage what serves it best.",
  "Plan stages ONLY with these ids (a stage reading any other id is refused by code). Sample them in this order unless one cannot give the fields; never call an id that is not listed for a stage you plan.",
].join("\n");

const EXPECTED_AIARK_INPUTS =
  "location → account.location.any.include (list of strings); industry → account.industries.any.include.content (list of strings); city → account.location.any.include (list of strings)";

describe("DT-20261202-size-next2 SD-1: wireText, capability prompt, describe_endpoint, and cardAudit", () => {
  it("WT-1 & WT-2: wireIssueText names declared paths, sentNear, instructions, optional size issue, and null when clean", () => {
    const miss = {
      stage: "companies",
      endpoint: "aiark.companies.search",
      via: "primary",
      kind: "industry" as const,
      path: ["account", "industries", "any", "include", "content"],
      value_type: "string_list" as const,
      reason: "missing" as const,
      sentNear: ["account.industry.any.include"],
    };

    const condOnly = wireIssueText(null, [miss]);
    expect(condOnly).not.toBeNull();
    expect(condOnly!).toContain("industry → account.industries.any.include.content (a list of strings) is missing (sent instead: account.industry.any.include)");
    expect(condOnly!).toContain("Set each declared path with the customer's own values");

    const combined = wireIssueText("Size wire missing.", [miss]);
    expect(combined).toContain("Size wire missing. Also: ");
    expect(combined).toContain("industry → account.industries.any.include.content");
    expect(wireIssueText(null, [])).toBeNull();
    expect(wireIssueText("Size only.", [])).toBe("Size only.");
  });

  it("WT-3 & WT-4: wireNoteText names declared paths (null when empty); declaredInputsText formats aiark and returns null for tomba", () => {
    const miss = {
      stage: "companies",
      endpoint: "aiark.companies.search",
      via: "planning",
      kind: "industry" as const,
      path: ["account", "industries", "any", "include", "content"],
      value_type: "string_list" as const,
      reason: "missing" as const,
      sentNear: ["account.industry.any.include"],
    };

    const note = wireNoteText([miss]);
    expect(note).not.toBeNull();
    expect(note!).toContain("account.industries.any.include.content");
    expect(wireNoteText([])).toBeNull();

    expect(declaredInputsText("aiark.companies.search")).toBe(EXPECTED_AIARK_INPUTS);
    expect(declaredInputsText("tomba.companies.search.reveal")).toBeNull();
  });

  it("P-1: plannerCapabilitySection with aiark eligible appends declared inputs and INPUT PATHS guidance line", () => {
    const discovery = makeDiscovery([makeCandidate(1, "aiark.companies.search")]);
    const out = plannerCapabilitySection(discovery);
    const lines = out.split("\n");
    const aiarkLine = lines.find((line) => line.includes("aiark.companies.search"))!;

    expect(aiarkLine.endsWith(`; send conditions at: ${EXPECTED_AIARK_INPUTS}`)).toBe(true);
    expect(lines.some((line) => line.startsWith("INPUT PATHS:"))).toBe(true);
  });

  it("P-2: size asked + capable puts exact size wire first before condition paths, while SIZE line stays last", () => {
    const discovery = makeDiscovery([makeCandidate(1, "aiark.companies.search")]);
    const out = plannerCapabilitySection(discovery, 8, {
      min: 51,
      max: 200,
      capable: (id) => Boolean(sizeWireFor(declaredSizeInputOf(id)!, { min: 51, max: 200 }) && declaredConditionInputsOf(id)),
    });
    const lines = out.split("\n");
    const aiarkLine = lines.find((line) => line.includes("aiark.companies.search"))!;
    const idxSend = aiarkLine.indexOf("; send conditions at: ");
    const afterSend = aiarkLine.slice(idxSend + "; send conditions at: ".length);

    expect(idxSend).toBeGreaterThan(-1);
    expect(afterSend.startsWith('size → account.employeeSize.range = [{"start":51,"end":200}], account.employeeSize.type = "RANGE"; location → ')).toBe(true);
    expect(lines.some((line) => line.startsWith("INPUT PATHS:"))).toBe(true);
    expect(lines[lines.length - 1].startsWith("SIZE:")).toBe(true);
  });

  it("P-3 (N6): only ids without declared inputs equals the frozen e924fa77 baseline string byte-identically", () => {
    const discovery = makeDiscovery([makeCandidate(1, "tomba.companies.search.reveal")]);
    const out = plannerCapabilitySection(discovery);

    expect(out).toBe(FROZEN_NO_INPUTS_OUTPUT);
    expect(out).not.toContain("INPUT PATHS:");
  });

  it("P-4: toolDescribeEndpoint returns declaredInputs for aiark and omits it for tomba", () => {
    const aiark = toolDescribeEndpoint({ id: "aiark.companies.search" }, NOT_ADMIN, catalog);
    expect(aiark.ok).toBe(true);
    if (aiark.ok) {
      expect((aiark.endpoint as any).declaredInputs).toEqual({
        location: { path: "account.location.any.include", value_type: "string_list" },
        industry: { path: "account.industries.any.include.content", value_type: "string_list" },
        city: { path: "account.location.any.include", value_type: "string_list" },
      });
    }

    const tomba = toolDescribeEndpoint({ id: "tomba.companies.search.reveal" }, NOT_ADMIN, catalog);
    expect(tomba.ok).toBe(true);
    if (tomba.ok) {
      expect((tomba.endpoint as any).declaredInputs).toBeUndefined();
      expect("declaredInputs" in tomba.endpoint).toBe(false);
    }
  });

  it("CA-1..CA-4 & G2/G4: cardAudit emits honest condition lines (each checked), gates size line on sizeOpen, and keeps no-cursor proven control clean", async () => {
    for (const k of ["location", "industry", "city"] as const) {
      const line = conditionNotSureLineAr(k);
      expect(checkCustomerText(line, { maxChars: 200 }).issues).toEqual([]);
      expect(line.endsWith(`${NOT_SURE_AR}.`)).toBe(true);
    }

    const basePlan = planOf({ employees: [60, 120] });
    const ask = { quote: SIZE_QUOTE, min: 51, max: 200 };

    // CA-1: size proven, openConditions: ["industry"], no model -> unconfirmed_ar has industry only, no size line, fails closed
    const ca1 = await withCardAudit({
      plan: basePlan,
      said: [SIZE_REQUEST],
      model: undefined,
      catalog,
      size: { strict: true, ask, proofOf: () => true, openConditions: ["industry"] } as any,
    });
    expect(ca1.outcome).toBe("fixed");
    expect(ca1.plan.summary_ar).toBe(FALLBACK_HEADLINE_AR);
    expect(ca1.plan.stages[0].title_ar).toBe(FALLBACK_STAGE_TITLE_AR);
    expect(ca1.plan.unconfirmed_ar).toEqual(["مجال العمل: مش متأكدين منه ولا نقدر نضمنه."]);
    expect(ca1.plan.notes_ar).toContain("مجال العمل: مش متأكدين منه ولا نقدر نضمنه.");
    expect(ca1.plan.unconfirmed_ar!.some((l) => l.includes(SIZE_QUOTE))).toBe(false);
    expect(ca1.plan.notes_ar!.some((l) => l.includes(SIZE_QUOTE))).toBe(false);

    // CA-2: size open + openConditions: ["location"] -> both size line and البلد line on face
    const ca2 = await withCardAudit({
      plan: basePlan,
      said: [SIZE_REQUEST],
      model: undefined,
      catalog,
      size: { strict: true, ask, proofOf: () => false, openConditions: ["location"] } as any,
    });
    expect(ca2.outcome).toBe("fixed");
    expect(ca2.plan.unconfirmed_ar).toEqual([
      "البلد: مش متأكدين منه ولا نقدر نضمنه.",
      notSureLineAr(SIZE_QUOTE),
    ]);

    // CA-3: proven + openConditions: [] -> control unchanged, no unconfirmed_ar field
    const ca3 = await withCardAudit({
      plan: basePlan,
      said: [SIZE_REQUEST],
      model: undefined,
      catalog,
      size: { strict: true, ask, proofOf: () => true, openConditions: [] } as any,
    });
    expect(ca3.outcome).toBe("skipped");
    expect(ca3.plan).toBe(basePlan);
    expect(ca3.plan.summary_ar).toBe(OP1_SUMMARY);
    expect("unconfirmed_ar" in ca3.plan).toBe(false);

    // CA-4 & G2: outage path + openConditions: ["city"] (and G2 all conditions on seeded cursor across skipped/applied/outage)
    const outageModel: PlannerModel = async () => null;
    const ca4 = await withCardAudit({
      plan: basePlan,
      said: [SIZE_REQUEST],
      model: outageModel,
      catalog,
      size: { strict: true, ask, proofOf: () => true, openConditions: ["city"] } as any,
    });
    expect(ca4.outcome).toBe("unverified");
    expect(ca4.plan.summary_ar).toBe(FALLBACK_HEADLINE_AR);
    expect(ca4.plan.unconfirmed_ar).toEqual([OUTAGE_LINE_AR, "المدينة: مش متأكدين منه ولا نقدر نضمنه."]);
    expect(ca4.plan.unconfirmed_ar!.some((l) => l.includes(SIZE_QUOTE))).toBe(false);
    expect(ca4.plan.notes_ar!.some((l) => l.includes(SIZE_QUOTE))).toBe(false);

    // G2 applied path (model returns no extra unbacked conditions, size proven, all 3 conditions unconfirmed due to seeded cursor)
    const cleanModel: PlannerModel = async () => ({ input: { conditions: [], claim_lines: [] }, costUsd: 0.002 });
    const g2Applied = await withCardAudit({
      plan: basePlan,
      said: [SIZE_REQUEST],
      model: cleanModel,
      catalog,
      size: { strict: true, ask, proofOf: () => true, openConditions: ["location", "industry", "city"] } as any,
    });
    expect(g2Applied.outcome).toBe("fixed");
    expect(g2Applied.plan.unconfirmed_ar).toEqual([
      "البلد: مش متأكدين منه ولا نقدر نضمنه.",
      "مجال العمل: مش متأكدين منه ولا نقدر نضمنه.",
      "المدينة: مش متأكدين منه ولا نقدر نضمنه.",
    ]);
  });
});

describe("EXC-1 b2: a number the items must have is a condition, not a stage (agent/prompts/system.md)", () => {
  const text = readFileSync(path.join(__dirname, "..", "agent", "prompts", "system.md"), "utf8");
  it("the rule is in the planning prompt the old path loads", () => {
    expect(text).toContain("A NUMBER THE ITEMS MUST HAVE IS A CONDITION, NOT A STAGE");
    expect(loadSystemPrompt("planning")).toContain("A NUMBER THE ITEMS MUST HAVE IS A CONDITION, NOT A STAGE");
  });
  it("counter: a request to GET those things stays a stage (the rule says so)", () => {
    expect(text).toContain("A request to GET those things themselves");
  });
});

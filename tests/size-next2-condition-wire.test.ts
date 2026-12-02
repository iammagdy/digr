import { describe, expect, it } from "vitest";
import { conditionWireMisses, type SizeStage } from "../src/lib/agentMission/sizeWire";
import { declaredConditionInputsOf, declaredSizeInputOf } from "../src/lib/treg/catalog";
import { conditionProofsOf, sizeCardOf } from "../agent/src/sizeEnforce";
import type { RequestedCondition } from "../agent/src/companyPeopleRecovery";

const ARK_ID = "aiark.companies.search";
const ARK_OK_SIZE = { account: { employeeSize: [{ start: 51, end: 200 }], location: { any: { include: ["Egypt"] } }, industries: { any: { include: { content: ["software development"] } } } } };

const stage = (over: Partial<SizeStage> & { key: string; endpoint_id: string }): SizeStage => ({ deliver: true, parent_key: null, ...over });
const cond = (key: string, values: string[], said?: string): RequestedCondition => ({ key, label_ar: key, values, ...(said ? { said } : {}) });

describe("DT-20261202-size-next2 RC1: conditionWireMisses (W-1..W-5, W-8)", () => {
  it("W-1: aiark primary with account.industry.any.include instead of declared path -> 1 miss with sentNear", () => {
    const stages = [stage({
      key: "companies",
      endpoint_id: ARK_ID,
      engine: { params: { account: { location: { any: { include: ["Egypt"] } }, industry: { any: { include: ["software development"] } } } } },
    })];
    const misses = conditionWireMisses(stages, ["location", "industry"], declaredConditionInputsOf);
    expect(misses).toHaveLength(1);
    expect(misses[0]).toMatchObject({
      stageKey: "companies",
      endpointId: ARK_ID,
      via: "primary",
      kind: "industry",
      path: ["account", "industries", "any", "include", "content"],
      reason: "missing",
    });
    expect(misses[0].sentNear).toContain("account.industry.any.include");
  });

  it("W-2: aiark primary with declared paths -> 0 misses", () => {
    const stages = [stage({ key: "companies", endpoint_id: ARK_ID, engine: { params: ARK_OK_SIZE } })];
    expect(conditionWireMisses(stages, ["location", "industry"], declaredConditionInputsOf)).toEqual([]);
  });

  it("W-3: declared string_list given a string -> reason wrong_type", () => {
    const stages = [stage({
      key: "companies",
      endpoint_id: ARK_ID,
      engine: { params: { account: { location: { any: { include: "Egypt" } }, industries: { any: { include: { content: ["software development"] } } } } } },
    })];
    const misses = conditionWireMisses(stages, ["location", "industry"], declaredConditionInputsOf);
    expect(misses).toHaveLength(1);
    expect(misses[0]).toMatchObject({ kind: "location", reason: "wrong_type" });
  });

  it("W-4: endpoint with no condition_inputs (tomba) -> 0 misses", () => {
    const stages = [stage({ key: "companies", endpoint_id: "tomba.companies.search.reveal", engine: { params: { query: "software" } } })];
    expect(conditionWireMisses(stages, ["location", "industry", "city"], declaredConditionInputsOf)).toEqual([]);
  });

  it("W-5: kind not declared by endpoint (predictleads has no city) -> 0 misses", () => {
    const stages = [stage({ key: "companies", endpoint_id: "predictleads.companies.discover", engine: { params: { sizes: ["51-200"] } } })];
    expect(conditionWireMisses(stages, ["city"], declaredConditionInputsOf)).toEqual([]);
  });

  it("W-8: alternative recipe missing location path -> miss via alternative 0", () => {
    const stages = [stage({
      key: "companies",
      endpoint_id: ARK_ID,
      engine: {
        params: ARK_OK_SIZE,
        alternatives: [{ endpoint_id: ARK_ID, params: { account: { industries: { any: { include: { content: ["software development"] } } } } } }],
      },
    })];
    const misses = conditionWireMisses(stages, ["location", "industry"], declaredConditionInputsOf);
    expect(misses).toHaveLength(1);
    expect(misses[0]).toMatchObject({ via: "alternative 0", kind: "location", reason: "missing" });
  });
});

describe("DT-20261202-size-next2 RC1-proof: conditionProofsOf + sizeCardOf (CP-0..CP-13, SC-1)", () => {
  it("CP-0: conditionProofsOf is exported", () => {
    expect(typeof conditionProofsOf).toBe("function");
  });

  it("CP-1: aiark location ['Egypt'] vs customer Egypt -> location confirmed", () => {
    const stages = [stage({ key: "c", endpoint_id: ARK_ID, engine: { params: { account: { location: { any: { include: ["Egypt"] } } } } } })];
    const proofs = conditionProofsOf([cond("headquarters_countries", ["Egypt"])], stages, declaredConditionInputsOf, declaredSizeInputOf);
    expect(proofs).toEqual([{ kind: "location", confirmed: true, why: "confirmed" }]);
  });

  it("CP-2: industry ['software development'] vs 'Software Development' -> confirmed", () => {
    const stages = [stage({ key: "c", endpoint_id: ARK_ID, engine: { params: { account: { industries: { any: { include: { content: ["software development"] } } } } } } })];
    const proofs = conditionProofsOf([cond("industries", ["Software Development"])], stages, declaredConditionInputsOf, declaredSizeInputOf);
    expect(proofs).toEqual([{ kind: "industry", confirmed: true, why: "confirmed" }]);
  });

  it("CP-3: industry missing at declared path -> why: missing", () => {
    const stages = [stage({ key: "c", endpoint_id: ARK_ID, engine: { params: { account: { industry: { any: { include: ["Software Development"] } } } } } })];
    const proofs = conditionProofsOf([cond("industries", ["Software Development"])], stages, declaredConditionInputsOf, declaredSizeInputOf);
    expect(proofs).toEqual([{ kind: "industry", confirmed: false, why: "missing" }]);
  });

  it("CP-4: shared path location ['Egypt'] vs customer city Riyadh + country Saudi Arabia -> both value_mismatch", () => {
    const stages = [stage({ key: "c", endpoint_id: ARK_ID, engine: { params: { account: { location: { any: { include: ["Egypt"] } } } } } })];
    const proofs = conditionProofsOf([cond("headquarters_cities", ["Riyadh"]), cond("headquarters_countries", ["Saudi Arabia"])], stages, declaredConditionInputsOf, declaredSizeInputOf);
    expect(proofs).toEqual([
      { kind: "city", confirmed: false, why: "value_mismatch" },
      { kind: "location", confirmed: false, why: "value_mismatch" },
    ]);
  });

  it("CP-5: shared path location ['Riyadh'] vs customer city Riyadh + country Saudi Arabia -> both confirmed", () => {
    const stages = [stage({ key: "c", endpoint_id: ARK_ID, engine: { params: { account: { location: { any: { include: ["Riyadh"] } } } } } })];
    const proofs = conditionProofsOf([cond("headquarters_cities", ["Riyadh"]), cond("headquarters_countries", ["Saudi Arabia"])], stages, declaredConditionInputsOf, declaredSizeInputOf);
    expect(proofs).toEqual([
      { kind: "city", confirmed: true, why: "confirmed" },
      { kind: "location", confirmed: true, why: "confirmed" },
    ]);
  });

  it("CP-6: shared path location ['Saudi Arabia'] vs customer city Riyadh + country Saudi Arabia -> location confirmed, city value_mismatch", () => {
    const stages = [stage({ key: "c", endpoint_id: ARK_ID, engine: { params: { account: { location: { any: { include: ["Saudi Arabia"] } } } } } })];
    const proofs = conditionProofsOf([cond("headquarters_cities", ["Riyadh"]), cond("headquarters_countries", ["Saudi Arabia"])], stages, declaredConditionInputsOf, declaredSizeInputOf);
    expect(proofs).toEqual([
      { kind: "city", confirmed: false, why: "value_mismatch" },
      { kind: "location", confirmed: true, why: "confirmed" },
    ]);
  });

  it("CP-7: predictleads with city asked -> undeclared", () => {
    const stages = [stage({ key: "c", endpoint_id: "predictleads.companies.discover", engine: { params: { sizes: ["51-200"] } } })];
    const proofs = conditionProofsOf([cond("headquarters_cities", ["Riyadh"])], stages, declaredConditionInputsOf, declaredSizeInputOf);
    expect(proofs).toEqual([{ kind: "city", confirmed: false, why: "undeclared" }]);
  });

  it("CP-8: superset location ['Egypt', 'Jordan'] vs customer Egypt -> value_mismatch", () => {
    const stages = [stage({ key: "c", endpoint_id: ARK_ID, engine: { params: { account: { location: { any: { include: ["Egypt", "Jordan"] } } } } } })];
    const proofs = conditionProofsOf([cond("headquarters_countries", ["Egypt"])], stages, declaredConditionInputsOf, declaredSizeInputOf);
    expect(proofs).toEqual([{ kind: "location", confirmed: false, why: "value_mismatch" }]);
  });

  it("CP-9: stored condition without values -> no_customer_value", () => {
    const stages = [stage({ key: "c", endpoint_id: ARK_ID, engine: { params: ARK_OK_SIZE } })];
    const proofs = conditionProofsOf([cond("headquarters_countries", [])], stages, declaredConditionInputsOf, declaredSizeInputOf);
    expect(proofs).toEqual([{ kind: "location", confirmed: false, why: "no_customer_value" }]);
  });

  it("CP-10: alternative recipe without path while primary has it -> not confirmed", () => {
    const stages = [stage({
      key: "c",
      endpoint_id: ARK_ID,
      engine: {
        params: ARK_OK_SIZE,
        alternatives: [{ endpoint_id: ARK_ID, params: { account: { employeeSize: [{ start: 51, end: 200 }] } } }],
      },
    })];
    const proofs = conditionProofsOf([cond("headquarters_countries", ["Egypt"])], stages, declaredConditionInputsOf, declaredSizeInputOf);
    expect(proofs).toEqual([{ kind: "location", confirmed: false, why: "missing" }]);
  });

  it("CP-11 (G2): enrichlayer with seeded next_token unconfirms all asked kinds with query_override", () => {
    const stages = [stage({
      key: "c",
      endpoint_id: "enrichlayer.companies.search",
      engine: { params: { country: "EG", city: "Cairo", industry: "Software Development", employee_count_min: "51", employee_count_max: "200", next_token: "seed" } },
    })];
    const proofs = conditionProofsOf(
      [cond("headquarters_countries", ["Egypt"]), cond("headquarters_cities", ["Cairo"]), cond("industries", ["Software Development"])],
      stages,
      declaredConditionInputsOf,
      declaredSizeInputOf,
    );
    expect(proofs).toEqual([
      { kind: "location", confirmed: false, why: "query_override" },
      { kind: "city", confirmed: false, why: "query_override" },
      { kind: "industry", confirmed: false, why: "query_override" },
    ]);
  });

  it("CP-12 (G2 control): enrichlayer without next_token confirms matching conditions", () => {
    const stages = [stage({
      key: "c",
      endpoint_id: "enrichlayer.companies.search",
      engine: { params: { country: "EG", city: "Cairo", industry: "Software Development", employee_count_min: "51", employee_count_max: "200" } },
    })];
    const proofs = conditionProofsOf(
      [cond("headquarters_countries", ["Egypt"]), cond("headquarters_cities", ["Cairo"]), cond("industries", ["Software Development"])],
      stages,
      declaredConditionInputsOf,
      declaredSizeInputOf,
    );
    expect(proofs).toEqual([
      { kind: "location", confirmed: true, why: "confirmed" },
      { kind: "city", confirmed: true, why: "confirmed" },
      { kind: "industry", confirmed: true, why: "confirmed" },
    ]);
  });

  it("CP-13 (G2): seeded next_token only in engine.sources[0] -> all kinds query_override", () => {
    const stages = [stage({
      key: "c",
      endpoint_id: "enrichlayer.companies.search",
      engine: {
        params: { country: "EG", employee_count_min: "51", employee_count_max: "200" },
        sources: [{ params: { country: "EG", employee_count_min: "51", employee_count_max: "200", next_token: "seed" } }],
      },
    })];
    const proofs = conditionProofsOf([cond("headquarters_countries", ["Egypt"])], stages, declaredConditionInputsOf, declaredSizeInputOf);
    expect(proofs).toEqual([{ kind: "location", confirmed: false, why: "query_override" }]);
  });

  it("SC-1: sizeCardOf(..., declaredConditionInputsOf) populates openConditions; omitted without arg", () => {
    const stages = [stage({ key: "c", endpoint_id: ARK_ID, engine: { params: { account: { employeeSize: [{ start: 51, end: 200 }], location: { any: { include: ["Egypt"] } } } } } })];
    const conditions = [
      cond("company_size", ["51-200"], "من ٥١ لـ٢٠٠ موظف"),
      cond("headquarters_countries", ["Egypt"]),
      cond("industries", ["Software Development"]),
    ];
    const withoutInputs = sizeCardOf(conditions, ["من ٥١ لـ٢٠٠ موظف"], stages, declaredSizeInputOf);
    expect(withoutInputs).not.toBeNull();
    expect("openConditions" in withoutInputs!).toBe(false);

    const withInputs = sizeCardOf(conditions, ["من ٥١ لـ٢٠٠ موظف"], stages, declaredSizeInputOf, () => undefined, () => undefined, declaredConditionInputsOf);
    expect(withInputs?.openConditions).toEqual(["industry"]);
  });
});

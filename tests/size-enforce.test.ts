import { describe, expect, it } from "vitest";
import { blankQuoteSpans, quotesLocated, sizeUnitOf } from "../src/lib/agentMission/quoteSpan";
import { readFileSync } from "node:fs";
import { headcountSpanOf } from "../src/lib/agentMission/sizeWire";
import { bucketRangeOf, customerPlanView, deliveryRecipesOf, exactBucketsFor, sizeCapableFor, sizeCarried, sizeChoiceIssue, sizeProofOf, sizeRangeIssue, sizeWireFor, validateAndPricePlan, validateSizeInput, type PlanLookup, type SizeInput, type SizeStage } from "../src/lib/agentMission/plan";
import { sampleContradicts } from "../src/lib/agentMission/sizeWire";
import { approveMission } from "../src/lib/agentMission/lifecycle";
import { settlementCharge } from "../src/lib/agentMission/price";
import { fakeMoneyClient } from "./helpers/agentMoney";
import { DECLARED_CONDITION_INPUTS, DECLARED_SIZE_INPUTS, declaredConditionInputsOf, declaredSizeInputOf, validateConditionInput } from "../src/lib/treg/catalog";
import { MISSION_ANSWERS_MAX, MISSION_ANSWERS_PATH, maskedSizeTurns, recordMissionAnswer, sizeAskOf, sizeCardOf, sizeCountOf, valuesFormRange } from "../agent/src/sizeEnforce";
import overlay from "../data/treg/endpoint_metadata_overlay.json";
import { markedSizeRangeOf, syntheticTreg } from "../evals/live-intelligence/synthetic";

/**
 * D-0371 size enforcement (DT-20261130-size-enforce), the pure units: provenance (A2), the closed-integer buckets and the exact typed wire (A4), the proof over every recipe (A1/G2), the one issue (A3), and the reviewed markers.
 */

/** FIX-1 F3: the conditions call's values for the quoted size condition travel with it (reviewed spelling) */
const SIZE_KEY = { key: "company_size", names: ["company_size", "employee_count_range"], said_values: ["51 to 200"] };
const REQ = "عايز ١٠ شركات برمجيات في مصر من ٥١ لـ٢٠٠ موظف";

describe("D-0371 A2: the range comes only from the located quote of the one stated size condition", () => {
  it("51–200 positive (either order); the numbers are read from the quote only", () => {
    expect(sizeAskOf([{ ...SIZE_KEY, values: [], unverified: true, said: "من ٥١ لـ٢٠٠ موظف" }], [REQ])).toEqual({ quote: "من ٥١ لـ٢٠٠ موظف", min: 51, max: 200 });
    expect(sizeAskOf([{ ...SIZE_KEY, said: "من ٢٠٠ لـ٥١ موظف" }], ["عايز ١٠ شركات من ٢٠٠ لـ٥١ موظف"])).toEqual({ quote: "من ٢٠٠ لـ٥١ موظف", min: 51, max: 200 });
  });
  it("counters: the D-0327 placeholder (no quote), a quote not in the customer's words, one number, three numbers, equal numbers, two different size quotes → nothing", () => {
    expect(sizeAskOf([{ ...SIZE_KEY, values: [], unverified: true }], ["عايز ٢٥ شركة برمجيات في مصر اتأسست بين ٢٠١٠ و٢٠٢٠"])).toBeNull();
    expect(sizeAskOf([{ ...SIZE_KEY, values: [], unverified: true }], ["شركات اتأسست من ٢٠١٠ لـ٢٠٢٠"])).toBeNull();
    expect(sizeAskOf([{ ...SIZE_KEY, said: "من ٥١ لـ٢٠٠ موظف" }], ["عايز ١٠ شركات برمجيات في مصر"])).toBeNull();
    expect(sizeAskOf([{ ...SIZE_KEY, said: "أكتر من ٥٠ موظف" }], ["عايز ١٠ شركات أكتر من ٥٠ موظف اتأسست بعد ٢٠١٠"])).toBeNull();
    expect(sizeAskOf([{ ...SIZE_KEY, said: "١٠ شركات من ٥١ لـ٢٠٠ موظف" }], ["عايز ١٠ شركات من ٥١ لـ٢٠٠ موظف"])).toBeNull();
    expect(sizeAskOf([{ ...SIZE_KEY, said: "من ٥١ لـ٥١ موظف" }], ["عايز شركات من ٥١ لـ٥١ موظف"])).toBeNull();
    expect(sizeAskOf([{ ...SIZE_KEY, said: "من ٥١ لـ٢٠٠ موظف" }, { ...SIZE_KEY, said: "من ٣٠٠ لـ٥٠٠ موظف" }], ["من ٥١ لـ٢٠٠ موظف أو من ٣٠٠ لـ٥٠٠ موظف"])).toBeNull();
    // a quote on another kind of condition never counts
    expect(sizeAskOf([{ key: "industries", names: ["industries"], said: "من ٥١ لـ٢٠٠ موظف" }], [REQ])).toBeNull();
  });
  it("sizeCardOf: no size identity → null (the audit stays as on main); the placeholder → strict with no range", () => {
    expect(sizeCardOf([{ key: "industries", names: ["industries"], values: ["Software Development"] }], [REQ], [], declaredSizeInputOf)).toBeNull();
    const card = sizeCardOf([{ ...SIZE_KEY, values: [], unverified: true }], [REQ], [], declaredSizeInputOf);
    expect(card).toMatchObject({ strict: true, ask: null });
  });
});

describe("D-0371 A4: bucket labels are closed integer ranges", () => {
  it("every label form of the marked lists", () => {
    expect(bucketRangeOf("51-200")).toEqual({ lo: 51, hi: 200 });
    expect(bucketRangeOf("251-1K")).toEqual({ lo: 251, hi: 1000 });
    expect(bucketRangeOf("10K-50K")).toEqual({ lo: 10000, hi: 50000 });
    expect(bucketRangeOf("< 5")).toEqual({ lo: 0, hi: 4 });
    expect(bucketRangeOf("5 - 19")).toEqual({ lo: 5, hi: 19 });
    expect(bucketRangeOf(">10000")).toEqual({ lo: 10001, hi: null });
    expect(bucketRangeOf("10001+")).toEqual({ lo: 10001, hi: null });
    expect(bucketRangeOf("1")).toEqual({ lo: 1, hi: 1 });
    expect(bucketRangeOf("Not Available")).toBeNull();
    expect(bucketRangeOf("200-51")).toBeNull();
    expect(bucketRangeOf("abc")).toBeNull();
  });
  it("exact unions only: no hole, an open bucket never completes a finite range, overlaps allowed", () => {
    const pl = ["1", "2-10", "11-50", "51-200", "201-500", "501-1000", "1001-5000", "5001-10000", "10001+"];
    expect(exactBucketsFor(pl, { min: 51, max: 200 })).toEqual(["51-200"]);
    expect(exactBucketsFor(pl, { min: 51, max: 500 })).toEqual(["51-200", "201-500"]);
    expect(exactBucketsFor(pl, { min: 60, max: 150 })).toBeNull();
    expect(exactBucketsFor(pl, { min: 10001, max: 20000 })).toBeNull();
    const tomba = ["1-10", "11-50", "51-250", "251-1K", "1K-5K", "5K-10K", "10K-50K"];
    expect(exactBucketsFor(tomba, { min: 51, max: 200 })).toBeNull();
    expect(exactBucketsFor(tomba, { min: 251, max: 5000 })).toEqual(["251-1K", "1K-5K"]);
    expect(exactBucketsFor(["1-10", "12-50"], { min: 1, max: 50 })).toBeNull();
    expect(exactBucketsFor(["1-50", "11-200"], { min: 1, max: 200 })).toEqual(["1-50", "11-200"]);
    const quick = ["< 5", "5 - 19", "20 - 99", "100 - 249", "250 - 499", "500 - 999", "1000 - 4999", "5000 - 9999", ">10000", "Not Available"];
    expect(exactBucketsFor(quick, { min: 20, max: 249 })).toEqual(["20 - 99", "100 - 249"]);
    expect(exactBucketsFor(quick, { min: 51, max: 200 })).toBeNull();
  });
});

describe("D-0371 A4: the exact typed wire and its proof", () => {
  const marker = (id: string) => declaredSizeInputOf(id)!;
  it("min_max (number, string, operator-key paths), range_objects with its fixed value, buckets array/csv/single", () => {
    expect(sizeWireFor(marker("enrichlayer.companies.search"), { min: 51, max: 200 })).toEqual([{ path: ["employee_count_min"], value: "51" }, { path: ["employee_count_max"], value: "200" }]);
    expect(sizeWireFor(marker("icypeas.companies.search"), { min: 51, max: 200 })).toEqual([{ path: ["query", "headcount", ">="], value: 51 }, { path: ["query", "headcount", "<="], value: 200 }]);
    expect(sizeWireFor(marker("aiark.companies.search"), { min: 51, max: 200 })).toEqual([{ path: ["account", "employeeSize", "range"], value: [{ start: 51, end: 200 }] }, { path: ["account", "employeeSize", "type"], value: "RANGE" }]);
    expect(sizeWireFor(marker("predictleads.companies.discover"), { min: 51, max: 500 })).toEqual([{ path: ["sizes"], value: ["51-200", "201-500"], encoding: "array" }]);
    expect(sizeWireFor(marker("harvestapi.linkedin.company.search"), { min: 51, max: 500 })).toEqual([{ path: ["companySize"], value: "51-200,201-500", encoding: "csv" }]);
    const single: SizeInput = { form: "buckets", path: ["employee_range"], encoding: "single", buckets: ["21-50", "51-200", "201-500"] };
    expect(sizeWireFor(single, { min: 51, max: 200 })).toEqual([{ path: ["employee_range"], value: "51-200", encoding: "single" }]);
    expect(sizeWireFor(single, { min: 51, max: 500 })).toBeNull();
  });
  it("sizeCarried: every path, type included; a bucket list as a set with no extra or duplicate; other params ignored; a wrong path never counts", () => {
    const icy = sizeWireFor(marker("icypeas.companies.search"), { min: 51, max: 200 })!;
    expect(sizeCarried({ query: { headcount: { ">=": 51, "<=": 200 }, industry: { include: ["x"] } } }, icy)).toBe(true);
    expect(sizeCarried({ query: { headcount: { ">": 51, "<": 200 } } }, icy)).toBe(false);
    expect(sizeCarried({ query: { headcount: { ">=": "51", "<=": "200" } } }, icy)).toBe(false);
    const ark = sizeWireFor(marker("aiark.companies.search"), { min: 51, max: 200 })!;
    expect(sizeCarried({ account: { employeeSize: { type: "RANGE", range: [{ start: 51, end: 200 }] } }, page: 0, size: 1 }, ark)).toBe(true);
    expect(sizeCarried({ account: { employeeSize: { range: [{ start: 51, end: 200 }] } } }, ark)).toBe(false);
    expect(sizeCarried({ account: { employee_count: { min: 51, max: 200 } } }, ark)).toBe(false);
    const pl = sizeWireFor(marker("predictleads.companies.discover"), { min: 51, max: 500 })!;
    expect(sizeCarried({ sizes: ["201-500", "51-200"] }, pl)).toBe(true);
    expect(sizeCarried({ sizes: ["51-200", "201-500", "501-1000"] }, pl)).toBe(false);
    expect(sizeCarried({ sizes: ["51-200", "51-200"] }, pl)).toBe(false);
    const hv = sizeWireFor(marker("harvestapi.linkedin.company.search"), { min: 51, max: 500 })!;
    expect(sizeCarried({ companySize: "201-500, 51-200" }, hv)).toBe(true);
  });
});

const stage = (over: Partial<SizeStage> & { key: string; endpoint_id: string }): SizeStage => ({ deliver: true, parent_key: null, ...over });
const ARK_OK = { account: { employeeSize: { type: "RANGE", range: [{ start: 51, end: 200 }] } }, page: 0, size: 1 };
const ARK_WRONG = { account: { employee_count: { min: 51, max: 200 } }, page: 0, size: 1 };

describe("D-0371 A1/G2: the proof covers every params-carrying recipe (primary, engine.sources, engine.alternatives)", () => {
  it("recipes: a delivered root, its sources and alternatives, and a root that feeds a delivered people stage", () => {
    const stages: SizeStage[] = [
      stage({ key: "companies", endpoint_id: "aiark.companies.search", deliver: false, engine: { params: ARK_OK, sources: [{ params: ARK_OK }], alternatives: [{ endpoint_id: "predictleads.companies.discover", params: { sizes: ["51-200"] } }] } }),
      stage({ key: "people", endpoint_id: "icypeas.people.search", parent_key: "companies", engine: { params: {} } }),
    ];
    expect(deliveryRecipesOf(stages).map((r) => `${r.stageKey}|${r.endpointId}|${r.via}`)).toEqual(["companies|aiark.companies.search|primary", "companies|aiark.companies.search|source 0", "companies|predictleads.companies.discover|alternative 0"]);
    expect(sizeProofOf(stages, { min: 51, max: 200 }, declaredSizeInputOf).proven).toBe(true);
  });
  it("an unmarked alternative → not proven, nothing to fix; a marked alternative without the wire → not proven, it is the one to fix", () => {
    const unmarkedAlt = [stage({ key: "c", endpoint_id: "aiark.companies.search", engine: { params: ARK_OK, alternatives: [{ endpoint_id: "companyenrich.companies.search", params: { query: "x" } }] } })];
    expect(sizeProofOf(unmarkedAlt, { min: 51, max: 200 }, declaredSizeInputOf)).toEqual({ proven: false, missing: [] });
    const markedAlt = [stage({ key: "c", endpoint_id: "aiark.companies.search", engine: { params: ARK_OK, alternatives: [{ endpoint_id: "aiark.companies.search", params: ARK_WRONG }] } })];
    const proof = sizeProofOf(markedAlt, { min: 51, max: 200 }, declaredSizeInputOf);
    expect(proof.proven).toBe(false);
    expect(proof.missing.map((m) => m.via)).toEqual(["alternative 0"]);
  });
  it("G2 pin: a marked endpoint with an extra unproven engine.sources[] path → unproven", () => {
    const stages = [stage({ key: "c", endpoint_id: "aiark.companies.search", engine: { params: ARK_OK, sources: [{ params: ARK_OK }, { params: ARK_WRONG }] } })];
    expect(sizeProofOf(stages, { min: 51, max: 200 }, declaredSizeInputOf)).toMatchObject({ proven: false, missing: [{ via: "source 1" }] });
  });
  it("G2 pin: tomba carries NO marker (its query mode overrides filters) → never proven, even with query + an exact-looking filters.size", () => {
    expect(declaredSizeInputOf("tomba.companies.search.reveal")).toBeNull();
    const stages = [stage({ key: "c", endpoint_id: "tomba.companies.search.reveal", engine: { params: { query: "software companies in Egypt", filters: { size: { include: ["51-250"] } } } } })];
    expect(sizeProofOf(stages, { min: 51, max: 250 }, declaredSizeInputOf)).toEqual({ proven: false, missing: [] });
  });
  it("A3: ONE issue naming every failing recipe (two stages), English, with the exact wire", () => {
    const stages = [stage({ key: "a", endpoint_id: "aiark.companies.search", engine: { params: ARK_WRONG } }), stage({ key: "b", endpoint_id: "icypeas.companies.search", engine: { params: { query: {} } } })];
    const issue = sizeRangeIssue(stages, { min: 51, max: 200 }, declaredSizeInputOf)!;
    expect(issue).toContain("stage «a» aiark.companies.search (primary): set account.employeeSize.range = [{\"start\":51,\"end\":200}], account.employeeSize.type = \"RANGE\"");
    expect(issue).toContain("stage «b» icypeas.companies.search (primary): set query.headcount.>= = 51, query.headcount.<= = 200");
    expect(sizeRangeIssue([stage({ key: "a", endpoint_id: "aiark.companies.search", engine: { params: ARK_OK } })], { min: 51, max: 200 }, declaredSizeInputOf)).toBeNull();
  });
});

describe("D-0371 C1: the reviewed markers", () => {
  it("exactly the marked endpoints of the C9 doc; tomba, leadmagic and moltsets are NOT marked (documented or undocumented modes that override the size input); no funded delivery endpoint is marked", () => {
    expect(Object.keys(DECLARED_SIZE_INPUTS).sort()).toEqual(["aiark.companies.search", "enrichlayer.companies.search", "harvestapi.linkedin.company.search", "icypeas.companies.search", "predictleads.companies.discover", "quickenrich.companies.search"]);
    for (const id of ["tomba.companies.search.reveal", "leadmagic.x.companies-search-v3", "moltsets.companies.search", "getleadsio.companies.search"]) expect(declaredSizeInputOf(id)).toBeNull();
    // every marker in the data file is valid (an invalid one would be dropped and never enforced)
    for (const [id, meta] of Object.entries(overlay as Record<string, { size_input?: unknown }>)) if (meta.size_input !== undefined) expect(validateSizeInput(meta.size_input), id).not.toBeNull();
  });
  it("an invalid marker is dropped (not enforced)", () => {
    expect(validateSizeInput({ form: "buckets", path: ["x"], encoding: "array", buckets: ["Not Available"] })).toBeNull();
    expect(validateSizeInput({ form: "min_max", min_path: [], max_path: ["b"], value_type: "number" })).toBeNull();
    expect(validateSizeInput({ form: "range_objects", list_path: ["a"], start_key: "s", end_key: "s" })).toBeNull();
    expect(validateSizeInput({ form: "min_max", min_path: ["a"], max_path: ["b"], value_type: "number", fixed: [{ path: ["t"], value: { x: 1 } }] })).toBeNull();
  });
});

describe("D-0371 C7/C8: the campaign harness", () => {
  it("C7: a marked source honours ONLY its exact wire; a wrong path gives broad rows and the old key heuristic is not consulted", () => {
    const employees = (params: Record<string, unknown>) => ((syntheticTreg("aiark.companies.search", params) as { items: Array<{ employees: number }> }).items).map((r) => r.employees);
    const exact = employees(ARK_OK);
    expect(exact.every((e) => e >= 51 && e <= 200)).toBe(true);
    const wrong = employees(ARK_WRONG);
    expect(wrong.some((e) => e < 51 || e > 200)).toBe(true);
    expect(markedSizeRangeOf(ARK_WRONG, declaredSizeInputOf("aiark.companies.search")!)).toBeNull();
    expect(markedSizeRangeOf({ query: { headcount: { ">=": 51, "<=": 200 } } }, declaredSizeInputOf("icypeas.companies.search")!)).toEqual([51, 200]);
    expect(markedSizeRangeOf({ sizes: ["51-200", "201-500"] }, declaredSizeInputOf("predictleads.companies.discover")!)).toEqual([51, 500]);
    expect(markedSizeRangeOf({ sizes: ["51-200", "Not Available"] }, declaredSizeInputOf("predictleads.companies.discover")!)).toBeNull();
  });

  it("C8: run.eval.ts wires the customer's words to planSafely", () => {
    const src = readFileSync(new URL("../evals/live-intelligence/run.eval.ts", import.meta.url), "utf8");
    expect(src).toContain("newestCustomerWords(");
    expect(src).not.toMatch(/current:\s*\[request\]/);
    expect(src).toContain("eval_customer_words_missing");
  });
});

describe("D-0371 FIX-1 F2: a size quote is located only as a WHOLE numeric span (never inside a longer digit run)", () => {
  it("F2-1 a clipped lower bound inside a longer customer number → null (Arabic-Indic, Persian, ASCII)", () => {
    expect(sizeAskOf([{ ...SIZE_KEY, said: "٥١ لـ٢٠٠ موظف" }], ["عايز ١٠ شركات من ١٥١ لـ٢٠٠ موظف"])).toBeNull();
    expect(sizeAskOf([{ ...SIZE_KEY, said: "۵۱ لـ۲۰۰ موظف" }], ["عايز ١٠ شركات من ۱۵۱ لـ۲۰۰ موظف"])).toBeNull();
    expect(sizeAskOf([{ ...SIZE_KEY, said: "51 to 200 employees" }], ["10 companies with 151 to 200 employees"])).toBeNull();
  });
  it("F2-2 a clipped upper bound → null", () => {
    expect(sizeAskOf([{ ...SIZE_KEY, said: "من ٥١ لـ٢٠٠" }], ["عايز شركات من ٥١ لـ٢٠٠٠ موظف"])).toBeNull();
    expect(sizeAskOf([{ ...SIZE_KEY, said: "51 to 200" }], ["companies with 51 to 2000 employees"])).toBeNull();
  });
  it("F2-3 the exact full quote → enforced (Arabic-Indic, Persian, ASCII, mixed digits)", () => {
    expect(sizeAskOf([{ ...SIZE_KEY, said: "من ٥١ لـ٢٠٠ موظف" }], [REQ])).toEqual({ quote: "من ٥١ لـ٢٠٠ موظف", min: 51, max: 200 });
    expect(sizeAskOf([{ ...SIZE_KEY, said: "از ۵۱ تا ۲۰۰ کارمند" }], ["۱۰ شرکت از ۵۱ تا ۲۰۰ کارمند"])).toEqual({ quote: "از ۵۱ تا ۲۰۰ کارمند", min: 51, max: 200 });
    expect(sizeAskOf([{ ...SIZE_KEY, said: "51 to 200 employees" }], ["10 companies with 51 to 200 employees"])).toEqual({ quote: "51 to 200 employees", min: 51, max: 200 });
    expect(sizeAskOf([{ ...SIZE_KEY, said: "من 51 لـ٢٠٠ موظف" }], ["عايز ١٠ شركات من ٥١ لـ200 موظف"])).toEqual({ quote: "من 51 لـ٢٠٠ موظف", min: 51, max: 200 });
  });
  it("F2-4 a whole-token match elsewhere in the customer's text is accepted (the cut occurrence is skipped, not the quote)", () => {
    expect(sizeAskOf([{ ...SIZE_KEY, said: "٥١ لـ٢٠٠ موظف" }], ["عندهم من ١٥١ لـ٢٠٠ موظف فرع، وعايز شركات ٥١ لـ٢٠٠ موظف"])).toEqual({ quote: "٥١ لـ٢٠٠ موظف", min: 51, max: 200 });
  });
});

describe("D-0371 FIX-1 F1: the headcount cell and its declared place", () => {
  it("headcountSpanOf: a positive whole number or a bucket label; zero, text and other types give nothing", () => {
    expect(headcountSpanOf(57)).toEqual({ lo: 57, hi: 57 });
    expect(headcountSpanOf("51-200")).toEqual({ lo: 51, hi: 200 });
    expect(headcountSpanOf("1,001-5,000")).toEqual({ lo: 1001, hi: 5000 });
    expect(headcountSpanOf(">10000")).toEqual({ lo: 10001, hi: null });
    for (const v of [0, -3, 1.5, "unknown", "", null, undefined, {}]) expect(headcountSpanOf(v)).toBeNull();
  });
  it("the reviewed markers declare the headcount cell only where the catalog documents it (aiark, icypeas, quickenrich); a bad declaration drops the marker", () => {
    const withCell = Object.entries(DECLARED_SIZE_INPUTS).filter(([, m]) => m.headcount).map(([id, m]) => `${id}|${m.headcount!.list_path.join(".")}|${m.headcount!.path.join(".")}`).sort();
    expect(withCell).toEqual(["aiark.companies.search|content|employee_count", "icypeas.companies.search|leads|numberOfEmployees", "quickenrich.companies.search|data|employee_count"]);
    expect(validateSizeInput({ form: "min_max", min_path: ["a"], max_path: ["b"], value_type: "number", headcount: { list_path: [], path: ["x"] } })).toBeNull();
  });
});

describe("D-0371 FIX-1 F3: the range is enforced only when the conditions call's own values for that condition form exactly it", () => {
  const SZ = { key: "company_size", names: ["company_size", "employee_count_range"] };
  const INVERTED = "أقل من ٥٠ أو أكتر من ٢٠٠ موظف";
  it("F3-1 «من ٥١ لـ٢٠٠» + [\"51 to 200\"] → 51–200 enforced; a contiguous union of vocabulary values also agrees", () => {
    expect(sizeAskOf([{ ...SZ, said: "من ٥١ لـ٢٠٠ موظف", said_values: ["51 to 200"] }], [REQ])).toEqual({ quote: "من ٥١ لـ٢٠٠ موظف", min: 51, max: 200 });
    expect(sizeAskOf([{ ...SZ, said: "من ١١ لـ٢٠٠ موظف", said_values: ["51 to 200", "11 to 50"] }], ["عايز ١٠ شركات من ١١ لـ٢٠٠ موظف"])).toEqual({ quote: "من ١١ لـ٢٠٠ موظف", min: 11, max: 200 });
  });
  it("F3-2 the inverted ask («less than 50 or more than 200») with its disjoint values → null (never 50–200)", () => {
    expect(sizeAskOf([{ ...SZ, said: INVERTED, said_values: ["1 to 10", "11 to 50", "201 to 500"] }], [`عايز ١٠ شركات ${INVERTED}`])).toBeNull();
    expect(sizeAskOf([{ ...SZ, said: INVERTED, said_values: ["1-10", "11-50", "201-500"] }], [`عايز ١٠ شركات ${INVERTED}`])).toBeNull();
  });
  it("F3-3 quote 51–200 with values [\"201 to 500\"] (mismatch) → null; an open value → null", () => {
    expect(sizeAskOf([{ ...SZ, said: "من ٥١ لـ٢٠٠ موظف", said_values: ["201 to 500"] }], [REQ])).toBeNull();
    expect(sizeAskOf([{ ...SZ, said: "من ٥١ لـ٢٠٠ موظف", said_values: ["51 to 200", "10001+"] }], [REQ])).toBeNull();
  });
  it("F3-4 values absent or empty → null", () => {
    expect(sizeAskOf([{ ...SZ, said: "من ٥١ لـ٢٠٠ موظف" }], [REQ])).toBeNull();
    expect(sizeAskOf([{ ...SZ, said: "من ٥١ لـ٢٠٠ موظف", said_values: [] }], [REQ])).toBeNull();
  });
  it("valuesFormRange: holes, wrong ends and non-range labels fail", () => {
    expect(valuesFormRange(["51 to 200", "201 to 500"], 51, 500)).toBe(true);
    expect(valuesFormRange(["11 to 50", "201 to 500"], 11, 500)).toBe(false);
    expect(valuesFormRange(["51 to 200"], 50, 200)).toBe(false);
    expect(valuesFormRange(["Not Available"], 51, 200)).toBe(false);
  });
});

/* ───────────────────────── DT-20261202-size-next (P08) ───────────────────────── */

describe("DT-20261202-size-next C: the reviewed condition inputs (S2)", () => {
  it("C-1 the overlay's condition_inputs: exactly the §1.4 endpoints and kinds; harvestapi declares location (no geoId); predictleads has no city", () => {
    const kinds = Object.entries(DECLARED_CONDITION_INPUTS).map(([id, ci]) => `${id}|${Object.keys(ci).sort().join(",")}`).sort();
    expect(kinds).toEqual([
      "aiark.companies.search|city,industry,location",
      "enrichlayer.companies.search|city,industry,location",
      "harvestapi.linkedin.company.search|city,industry,location",
      "icypeas.companies.search|city,industry,location",
      "predictleads.companies.discover|industry,location",
      "quickenrich.companies.search|city,industry,location",
    ]);
    expect(declaredConditionInputsOf("harvestapi.linkedin.company.search")!.location!.path).toEqual(["location"]);
    expect(JSON.stringify(DECLARED_CONDITION_INPUTS)).not.toContain("geoId");
    expect(declaredConditionInputsOf("tomba.companies.search.reveal")).toBeNull();
    // every kind in the data file is valid (an invalid one would be dropped)
    for (const [id, meta] of Object.entries(overlay as Record<string, { condition_inputs?: Record<string, unknown> }>)) {
      for (const [k, v] of Object.entries(meta.condition_inputs ?? {})) if (k !== "reviewed") expect(validateConditionInput(v), `${id} ${k}`).not.toBeNull();
    }
  });
  it("C-2 an invalid kind is dropped (empty path, non-string segment, unknown value_type or evidence, missing or non-https source)", () => {
    const ok = { path: ["a", "b"], value_type: "string_list", evidence: "explicit", source: "https://docs.example/x" };
    expect(validateConditionInput(ok)).toEqual({ path: ["a", "b"], value_type: "string_list", evidence: "explicit" });
    for (const bad of [{ ...ok, path: [] }, { ...ok, path: ["a", 1] }, { ...ok, value_type: "number" }, { ...ok, evidence: "guess" }, { ...ok, source: undefined }, { ...ok, source: "http://docs.example/x" }, null, [ok], "x"]) expect(validateConditionInput(bad)).toBeNull();
  });
});

describe("DT-20261202-size-next S: size-capable sources and the one choice send-back", () => {
  const R = { min: 51, max: 200 };
  const ARK_ID = "aiark.companies.search";
  it("S-1 aiark (exact wire) with location + industry inputs and kinds [location, industry] → capable", () => {
    expect(sizeCapableFor(ARK_ID, R, ["location", "industry"], declaredSizeInputOf, declaredConditionInputsOf)).toBe(true);
  });
  it("S-2 the same with the industry input missing → not capable", () => {
    const noIndustry = (id: string) => { const ci = declaredConditionInputsOf(id); if (!ci) return null; const { industry: _drop, ...rest } = ci; return rest; };
    expect(sizeCapableFor(ARK_ID, R, ["location", "industry"], declaredSizeInputOf, noIndustry)).toBe(false);
    expect(sizeCapableFor(ARK_ID, R, ["location"], declaredSizeInputOf, noIndustry)).toBe(true);
    expect(sizeCapableFor(ARK_ID, R, ["location"], declaredSizeInputOf, () => null)).toBe(false);
  });
  it("S-3 quickenrich (no exact bucket union for 51–200) and an unmarked source → not capable", () => {
    expect(sizeCapableFor("quickenrich.companies.search", R, ["location"], declaredSizeInputOf, declaredConditionInputsOf)).toBe(false);
    expect(sizeCapableFor("tomba.companies.search.reveal", R, [], declaredSizeInputOf, declaredConditionInputsOf)).toBe(false);
  });
  it("S-4 sizeChoiceIssue names each id, its exact wire and input paths, at most 3; none → null", () => {
    const cand = (id: string) => ({ id, wire: sizeWireFor(declaredSizeInputOf(id)!, R)!, inputs: declaredConditionInputsOf(id)! });
    const ids = [ARK_ID, "icypeas.companies.search", "enrichlayer.companies.search", "predictleads.companies.discover"];
    const text = sizeChoiceIssue(R, ids.map(cand))!;
    expect(text).toContain("the customer asked for 51–200 employees and the sources of this plan cannot apply it.");
    expect(text).toContain('aiark.companies.search (size: account.employeeSize.range = [{"start":51,"end":200}], account.employeeSize.type = "RANGE"; location: account.location.any.include; industry: account.industries.any.include.content');
    expect(text).toContain("icypeas.companies.search (size: query.headcount.>= = 51, query.headcount.<= = 200; location: query.location.include");
    expect(text).toContain("enrichlayer.companies.search (size:");
    expect(text).not.toContain("predictleads.companies.discover");
    expect(text).toContain("propose this same plan again (it is kept)");
    expect(sizeChoiceIssue(R, [])).toBeNull();
  });
  it("V-1 (item 4) an open bucket in the values (201+) → they do not form the closed range; sizeAskOf → null", () => {
    expect(valuesFormRange(["51 to 200", "201+"], 51, 200)).toBe(false);
    expect(sizeAskOf([{ ...SIZE_KEY, said: "من ٥١ لـ٢٠٠ موظف", said_values: ["51 to 200", "201+"] }], [REQ])).toBeNull();
  });
  it("V-2 (item 4) values reaching 500 for a quote ending at 200 → false; sizeAskOf → null", () => {
    expect(valuesFormRange(["51 to 200", "201 to 500"], 51, 200)).toBe(false);
    expect(sizeAskOf([{ ...SIZE_KEY, said: "من ٥١ لـ٢٠٠ موظف", said_values: ["51 to 200", "201 to 500"] }], [REQ])).toBeNull();
  });
  const arkStage = (measured: string[]): SizeStage => ({ ...stage({ key: "c", endpoint_id: ARK_ID, engine: { params: ARK_OK } }), measured_by: measured } as SizeStage);
  const icyParams = { query: { headcount: { ">=": 51, "<=": 200 } } };
  it("P-1 (item 5a) a cited page from a source that is not one of the stage's recipes never counts (even marked, exact, ok, out of range)", () => {
    const pageOf = () => ({ leads: [{ numberOfEmployees: 900 }], content: [{ employee_count: 900 }] });
    expect(sampleContradicts([arkStage(["call_0009"])], R, declaredSizeInputOf, pageOf, () => ({ endpointId: "icypeas.companies.search", ok: true, params: icyParams }))).toBe(false);
    // control: the same page cited from the stage's own source with its exact wire contradicts
    expect(sampleContradicts([arkStage(["call_0009"])], R, declaredSizeInputOf, pageOf, () => ({ endpointId: ARK_ID, ok: true, params: ARK_OK }))).toBe(true);
  });
  it("P-2 (item 5b) a cited call with no record → false, no throw", () => {
    const pageOf = () => ({ content: [{ employee_count: 900 }] });
    expect(() => sampleContradicts([arkStage(["call_0007"])], R, declaredSizeInputOf, pageOf, () => undefined)).not.toThrow();
    expect(sampleContradicts([arkStage(["call_0007"])], R, declaredSizeInputOf, pageOf, () => undefined)).toBe(false);
  });
  const ENRICH = "enrichlayer.companies.search";
  const enrichStage = (params: Record<string, unknown>) => [stage({ key: "c", endpoint_id: ENRICH, engine: { params, cursor_param: "next_token" } as SizeStage["engine"] })];
  const EXACT_ENRICH = { employee_count_min: "51", employee_count_max: "200" };
  it("S-5 (PA overrides) enrichlayer min/max 51/200 + employee_count_category «medium» → NOT proven; «custom» or absent → proven", () => {
    expect(sizeProofOf(enrichStage({ ...EXACT_ENRICH, employee_count_category: "medium" }), R, declaredSizeInputOf).proven).toBe(false);
    expect(sizeProofOf(enrichStage({ ...EXACT_ENRICH, employee_count_category: "custom" }), R, declaredSizeInputOf).proven).toBe(true);
    expect(sizeProofOf(enrichStage(EXACT_ENRICH), R, declaredSizeInputOf).proven).toBe(true);
  });
  it("S-5b (H2) a seeded pagination token with the exact min/max → NOT proven (allowed [] = must be absent)", () => {
    expect(sizeProofOf(enrichStage({ ...EXACT_ENRICH, next_token: "opaque-token-from-unfiltered-search" }), R, declaredSizeInputOf).proven).toBe(false);
    expect(validateSizeInput({ form: "min_max", min_path: ["a"], max_path: ["b"], value_type: "number", overrides: [{ path: ["t"], allowed: [] }] })).not.toBeNull();
    expect(validateSizeInput({ form: "min_max", min_path: ["a"], max_path: ["b"], value_type: "number", overrides: [{ path: [], allowed: [] }] })).toBeNull();
    expect(validateSizeInput({ form: "min_max", min_path: ["a"], max_path: ["b"], value_type: "number", overrides: [] })).toBeNull();
  });
  it("S-6 (control, no mutant: no code reads cursor_param) a token-free recipe whose engine pages by next_token → proven (engine pages keep the recipe params, run.ts:826)", () => {
    expect(sizeProofOf(enrichStage(EXACT_ENRICH), R, declaredSizeInputOf).proven).toBe(true);
  });
});

describe("DT-20261202-size-next K: the typed turns with the size quote blanked (E1 mask)", () => {
  const Q = "من ٥١ لـ٢٠٠ موظف";
  it("K-1 the quote is replaced by spaces of the same length; the rest is kept", () => {
    const [m] = maskedSizeTurns([REQ], [Q]);
    expect(m.length).toBe(REQ.length);
    expect(m.startsWith("عايز ١٠ شركات برمجيات في مصر ")).toBe(true);
    expect(m.trim()).toBe("عايز ١٠ شركات برمجيات في مصر");
  });
  it("K-2 diacritics and tatweel inside the turn are masked through the fold (raw offsets mapped back)", () => {
    const turn = "عايز ١٠ شركات من ٥١ لــ٢٠٠ موظَّف";
    const [m] = maskedSizeTurns([turn], [Q]);
    expect(m.trim()).toBe("عايز ١٠ شركات");
    expect(m.length).toBe(turn.length);
  });
  it("K-3 a «٢٠٠» inside «٢٠٠٠» is not masked (digit boundary)", () => {
    const turn = "عايز شركات من ٥١ لـ٢٠٠٠ موظف";
    expect(maskedSizeTurns([turn], [Q])).toEqual([turn]);
    expect(maskedSizeTurns([turn], ["من ٥١ لـ٢٠٠"])).toEqual([turn]);
    const control = maskedSizeTurns(["عايز شركات من ٥١ لـ٢٠٠ موظف"], ["من ٥١ لـ٢٠٠"])[0];
    expect(control.startsWith("عايز شركات ")).toBe(true);
    expect(control.endsWith(" موظف")).toBe(true);
    expect(control).not.toContain("٢٠٠");
  });
  it("K-5 size-next3: the shared locator (src/lib quoteSpan) is the masking the agent used: blankQuoteSpans = maskedSizeTurns per turn; quotesLocated keeps the digit boundary", () => {
    const turns = ["عايز شركات من ٥١ لـ٢٠٠ موظف", "عايز شركات من ٥١ لـ٢٠٠٠ موظف", "ويكون عندهم ٢٠٠ تقييم", "من ٥١ لـ٢٠٠ موظف ومقرها من ٢٠١٠ لـ٢٠١٥"];
    const quotes = [Q, "من ٢٠١٠ لـ٢٠١٥"];
    expect(turns.map((t) => blankQuoteSpans(t, quotes))).toEqual(maskedSizeTurns(turns, quotes));
    expect(quotesLocated("عايز شركات من ٥١ لـ٢٠٠ موظف", [Q])).toBe(true);
    expect(quotesLocated("عايز شركات من ١٥١ لـ٢٠٠ موظف", ["٥١ لـ٢٠٠ موظف"])).toBe(false);
    expect(quotesLocated("عايز شركات من ٥١ لـ٢٠٠ موظف", [Q, "من ٢٠١٠ لـ٢٠١٥"])).toBe(false);
    expect(quotesLocated("أي نص", [])).toBe(true);
  });
  it("K-6 size-next3 A1: sizeUnitOf reads the word after the quote's LAST number and its last two numbers, from the quote alone", () => {
    expect(sizeUnitOf("من ٣ إلى ٢٠ موظف")).toEqual({ unit: "موظف", numbers: [3, 20] });
    expect(sizeUnitOf("حجم كل شركة لا يتجاوز ٢٠٠ موظف")).toEqual({ unit: "موظف", numbers: [200] });
    expect(sizeUnitOf("١٠ شركات من ٥١ لـ٢٠٠ موظف")).toEqual({ unit: "موظف", numbers: [51, 200] });
    expect(sizeUnitOf("بحد أقصى ٢٠٠ موظف للشركة")).toEqual({ unit: "موظف", numbers: [200] });
    expect(sizeUnitOf("من ٥١ إلى ٢٠٠")).toEqual({ unit: null, numbers: [51, 200] });
  });
  it("K-4 a turn without the quote is unchanged; two quotes are both masked; order kept", () => {
    const other = "ويكون عندهم ٢٠٠ تقييم";
    const two = "من ٥١ لـ٢٠٠ موظف ومقرها من ٢٠١٠ لـ٢٠١٥";
    const out = maskedSizeTurns([other, two], [Q, "من ٢٠١٠ لـ٢٠١٥"]);
    expect(out[0]).toBe(other);
    expect(out[1].trim()).toBe("ومقرها");
  });
  it("M3 sizeCountOf: only quotes with exactly two different positive numbers; a quote that swallowed the count masks nothing; no turns → null", () => {
    const SZ = { key: "company_size", names: ["company_size"] };
    expect(sizeCountOf([{ ...SZ, said: Q }], [REQ])).toEqual({ numbers: [51, 200], quotes: [Q], perParentWords: maskedSizeTurns([REQ], [Q]), maskedWords: maskedSizeTurns([REQ], [Q]), defaultRows: 20 });
    // size-next3: `quotes` = the stored quotes; `perParentWords` = [] when a quote is located in no typed turn (the swallowed quote is not in REQ). FIX-1 K1: a sole swallowed quote never masks, but the count context stays: its digits + the structured bounds trigger, the typed turns are read as they are, the bounds are refused as a count
    expect(sizeCountOf([{ ...SZ, said: "١٠ شركات من ٥١ لـ٢٠٠ موظف", said_values: ["51 to 200"] }], [REQ])).toEqual({ numbers: [10, 51, 200], quotes: ["١٠ شركات من ٥١ لـ٢٠٠ موظف"], perParentWords: [], maskedWords: [REQ], defaultRows: 20, refuse: [51, 200] });
    expect(sizeCountOf([{ ...SZ, said: "١٠ شركات من ٥١ لـ٢٠٠ موظف", values: ["201 to 500"] }], [REQ])).toEqual({ numbers: [10, 51, 200, 201, 500], quotes: ["١٠ شركات من ٥١ لـ٢٠٠ موظف"], perParentWords: [], maskedWords: [REQ], defaultRows: 20, refuse: [201, 500] });
    // a valid quote next to it: only the valid one masks, no refusal
    expect(sizeCountOf([{ ...SZ, said: "١٠ شركات من ٥١ لـ٢٠٠ موظف" }, { ...SZ, said: Q }], [REQ])).toEqual({ numbers: [10, 51, 200], quotes: ["١٠ شركات من ٥١ لـ٢٠٠ موظف", Q], perParentWords: [], maskedWords: maskedSizeTurns([REQ], [Q]), defaultRows: 20 });
    expect(sizeCountOf([{ ...SZ, said: Q }], [])).toBeNull();
    expect(sizeCountOf([{ ...SZ, said: Q }], null)).toBeNull();
    expect(sizeCountOf([{ key: "industries", names: ["industries"], said: Q }], [REQ])).toBeNull();
  });
  it("NEXT4 (D-0408) sizeCountOf: a quote located ONLY in the same-mission answer counts as located; the answer comes back with its spans blanked; no answer → no `answerWords` (byte-identical)", () => {
    const SZ = { key: "company_size", names: ["company_size"] };
    const typed = "عايز ١٠ شركات برمجيات في مصر، و٣ مديرين من كل شركة";
    const small = sizeCountOf([{ ...SZ, said: "شركات صغيرة", values: ["1 to 10", "11 to 50"] }], [typed], 20, "شركات صغيرة")!;
    expect(small.perParentWords).toEqual([typed]);
    expect(small.answerWords!.trim()).toBe("");
    const range = sizeCountOf([{ ...SZ, said: "من ٣ إلى ٢٠ موظف" }], [typed], 20, "الحجم من ٣ إلى ٢٠ موظف")!;
    expect(range.perParentWords).toEqual([typed]);
    expect(range.answerWords!.trim()).toBe("الحجم");
    // not located in the typed turns nor in the answer → still no word evidence; an empty answer is no answer
    expect(sizeCountOf([{ ...SZ, said: "شركات صغيرة" }], [typed], 20, "شركات كبيرة")!.perParentWords).toEqual([]);
    expect(sizeCountOf([{ ...SZ, said: Q }], [REQ], 20, "  ")).toEqual(sizeCountOf([{ ...SZ, said: Q }], [REQ]));
    expect("answerWords" in sizeCountOf([{ ...SZ, said: Q }], [REQ])!).toBe(false);
  });
  it("NEXT4 N4-S (D-0412, M3) sizeCountOf: a quote that swallowed the count («٢٠ شركة من ٣ لـ٢٠ موظف») is never blanked in the answer; a valid range, a one-number and a word quote are", () => {
    const SZ = { key: "company_size", names: ["company_size"] };
    const typed = "عايز شركات برمجيات في مصر";
    const swallowed = "٢٠ شركة من ٣ لـ٢٠ موظف";
    expect(sizeCountOf([{ ...SZ, said: swallowed }], [typed], 20, swallowed)!.answerWords).toBe(swallowed);
    expect(sizeCountOf([{ ...SZ, said: "من ٣ لـ٢٠ موظف" }], [typed], 20, "٢٠ شركة من ٣ لـ٢٠ موظف")!.answerWords!.trim()).toBe("٢٠ شركة");
    expect(sizeCountOf([{ ...SZ, said: "الحد الأقصى ٢٠٠ موظف" }], [typed], 20, "٢٠ شركة والحد الأقصى ٢٠٠ موظف")!.answerWords!.trim()).toBe("٢٠ شركة و");
  });
  it("D-0415 sizeCountOf: EVERY same-mission answer, oldest first, spans blanked, for the per-parent read; a quote in an EARLIER answer counts as located; the count read keeps the current answer", () => {
    const SZ = { key: "company_size", names: ["company_size"] };
    const typed = "عايز ١٠ شركات برمجيات في مصر، و٣ مديرين من كل شركة";
    const two = sizeCountOf([{ ...SZ, said: "من ٣ إلى ٢٠ موظف" }], [typed], 20, ["الحجم من ٣ إلى ٢٠ موظف", "في مصر"])!;
    expect(two.perParentWords).toEqual([typed]);
    expect(two.answerPerParentWords!.map((a) => a.trim())).toEqual(["الحجم", "في مصر"]);
    expect(two.answerWords).toBe("في مصر");
    // a single string is the one-answer list (d8b55703 callers unchanged)
    expect(sizeCountOf([{ ...SZ, said: "من ٣ إلى ٢٠ موظف" }], [typed], 20, "في مصر")).toEqual(sizeCountOf([{ ...SZ, said: "من ٣ إلى ٢٠ موظف" }], [typed], 20, ["في مصر"]));
  });
  it("D-0415 recordMissionAnswer: appends each new current answer in order, never twice in a row, keeps the newest MAX; a failed read or write still returns the current answer", async () => {
    const files = new Map<string, string>();
    const store = { getFile: async (_m: string, p: string) => files.get(p) ?? null, putFile: async (_m: string, p: string, c: string | Buffer) => { files.set(p, String(c)); } };
    expect(await recordMissionAnswer(store, "msn_a", null)).toEqual([]);
    expect(await recordMissionAnswer(store, "msn_a", " ٢ مدير  من كل شركة ")).toEqual(["٢ مدير من كل شركة"]);
    expect(await recordMissionAnswer(store, "msn_a", "٢ مدير من كل شركة")).toEqual(["٢ مدير من كل شركة"]);
    expect(await recordMissionAnswer(store, "msn_a", "في مصر")).toEqual(["٢ مدير من كل شركة", "في مصر"]);
    expect(await recordMissionAnswer(store, "msn_a", null)).toEqual(["٢ مدير من كل شركة", "في مصر"]);
    expect(JSON.parse(files.get(MISSION_ANSWERS_PATH)!)).toEqual({ answers: ["٢ مدير من كل شركة", "في مصر"] });
    for (let i = 0; i < MISSION_ANSWERS_MAX + 2; i += 1) await recordMissionAnswer(store, "msn_a", `إجابة ${i}`);
    expect((await recordMissionAnswer(store, "msn_a", null)).length).toBe(MISSION_ANSWERS_MAX);
    const logs: string[] = [];
    const broken = { getFile: async () => { throw new Error("down"); }, putFile: async () => { throw new Error("down"); } };
    expect(await recordMissionAnswer(broken, "msn_b", "في مصر", (l) => logs.push(l))).toEqual(["في مصر"]);
    // EX1 P0-1: a failed read never writes (no write was tried, so no «unsaved» line)
    expect(logs).toEqual(["mission_answers_unread msn_b"]);
  });
  it("EX1 P0-1 (D-0417) recordMissionAnswer: a failed or untrusted read uses the current answer read-only and NEVER writes; a failed write keeps the stored history", async () => {
    const saved = JSON.stringify({ answers: ["٢ مدير من كل شركة"] });
    const files = new Map<string, string>([[MISSION_ANSWERS_PATH, saved]]);
    let failReads = 1;
    const writes: string[] = [];
    const flaky = {
      getFile: async (_m: string, p: string) => { if (failReads > 0) { failReads -= 1; throw new Error("download: 503"); } return files.get(p) ?? null; },
      putFile: async (_m: string, p: string, c: string | Buffer) => { writes.push(String(c)); files.set(p, String(c)); },
    };
    // run 1: the read fails once → this run plans with the current answer alone; the stored file is untouched
    expect(await recordMissionAnswer(flaky, "msn_c", "في مصر")).toEqual(["في مصر"]);
    expect(writes).toEqual([]);
    expect(files.get(MISSION_ANSWERS_PATH)).toBe(saved);
    // run 2: healthy → the saved correction is still there and the current answer is appended
    expect(await recordMissionAnswer(flaky, "msn_c", "في مصر")).toEqual(["٢ مدير من كل شركة", "في مصر"]);
    expect(JSON.parse(files.get(MISSION_ANSWERS_PATH)!)).toEqual({ answers: ["٢ مدير من كل شركة", "في مصر"] });
    // an object the store returned that is not {answers: string[]} (corrupt, other shape) is not trusted either: no write over it
    for (const bad of ["{not json", JSON.stringify({ other: 1 }), JSON.stringify({ answers: "x" }), JSON.stringify({ answers: [1, 2] }), "null"]) {
      const f = new Map<string, string>([[MISSION_ANSWERS_PATH, bad]]);
      const w: string[] = [];
      const s = { getFile: async (_m: string, p: string) => f.get(p) ?? null, putFile: async (_m: string, _p: string, c: string | Buffer) => { w.push(String(c)); } };
      expect(await recordMissionAnswer(s, "msn_d", "في مصر")).toEqual(["في مصر"]);
      expect(w).toEqual([]);
    }
    // write-failure control: the read was healthy, the write fails → the stored history survives and this run still sees both answers
    const f2 = new Map<string, string>([[MISSION_ANSWERS_PATH, saved]]);
    const s2 = { getFile: async (_m: string, p: string) => f2.get(p) ?? null, putFile: async () => { throw new Error("upload: 503"); } };
    expect(await recordMissionAnswer(s2, "msn_e", "في مصر")).toEqual(["٢ مدير من كل شركة", "في مصر"]);
    expect(f2.get(MISSION_ANSWERS_PATH)).toBe(saved);
  });
});

/**
 * E1/E2 money pins (HoCR gate1 r2 fixture): the real validator → public card → fake approval. One aiark stage, sample cost 0.0005 for 5 rows.
 * T1/T2: a stage title that does not / does name «موظف». MT: the mission rewrite with «٢٠٠ موظف» and «عددها ١٠».
 */
describe("DT-20261202-size-next Q: E1/E2 money pins on the real validator, card and fake approval", () => {
  const QUOTE = "من ٥١ لـ٢٠٠ موظف";
  const T1 = "شركات البرمجيات في مصر", T2 = "شركات برمجيات بحجم الموظفين المطلوب";
  const MT = "شركات برمجيات في مصر بحجم من ٥١ إلى ٢٠٠ موظف، عددها ١٠";
  const TYPED10 = "عايز ١٠ شركات برمجيات في مصر من ٥١ لـ٢٠٠ موظف";
  const NOCOUNT = "عايز شركات برمجيات في مصر من ٥١ لـ٢٠٠ موظف";
  const TYPED200 = "عايز ٢٠٠ شركة برمجيات في مصر من ٥١ لـ٢٠٠ موظف";
  const LATER = "ويكون عندهم ٢٠٠ تقييم";
  interface Run { requested: number | null; rows: number; cardRows: number; cardHold: number; hold: number; unit: number; maxCharge: number | undefined }
  async function run(o: { title: string; requestText?: string; typed?: string[] | null; quotes?: string[]; answerText?: string; answerFlag?: boolean; expected?: number; child?: boolean; noPeople?: boolean }): Promise<Run> {
    const quotes = o.quotes ?? [QUOTE];
    const lookup: PlanLookup = {
      call: (id) => ({ id, endpointId: "aiark.companies.search", ok: true, costUsd: 0.0005, rows: 5, params: {} }) as never,
      evidenceText: () => "شركة مثال https://example.com", endpointAllowed: () => true,
      requestText: o.requestText ?? MT,
      ...(o.answerText ? { answerText: o.answerText, ...(o.answerFlag ? { answerForQuantityQuestion: true } : {}) } : {}),
      ...(o.typed ? { sizeCount: sizeCountOf(quotes.map((said) => ({ key: "company_size", names: ["company_size"], said })), o.typed)! } : {}),
      ...(o.noPeople ? { plannerDecidedNoPeople: true } : {}),
    };
    const root = { key: "companies", title_ar: o.title, endpoint_id: "aiark.companies.search", expected_rows: o.expected ?? 10, parent_key: null, deliver: true, columns: [{ key: "name", title_ar: "اسم الشركة" }, { key: "country", title_ar: "الدولة" }], sample_rows: [{ id: "c", name: "شركة مثال", country: "EG" }], measured_by: ["call_0001"] };
    const child = { key: "people", title_ar: "مدير من كل شركة", endpoint_id: "aiark.companies.search", expected_rows: 1, per_parent_rows: 1, parent_key: "companies", deliver: true, columns: [{ key: "name", title_ar: "الاسم" }], sample_rows: [{ id: "p", name: "شخص مثال" }], measured_by: ["call_0001"] };
    const r = validateAndPricePlan({ summary_ar: "شركات برمجيات مصرية.", stages: o.child ? [root, child] : [root] }, lookup);
    if (!r.ok) throw new Error(JSON.stringify(r.issues));
    const pub = customerPlanView(r.plan);
    const money = fakeMoneyClient({ balance: 5000 });
    const ap = await approveMission(money.client, { id: "msn_test", user_id: "user_test", plan: r.plan });
    if (!ap.ok) throw new Error(JSON.stringify(ap));
    expect(ap.reservePoints).toBe(pub.price.reserve_points);
    return { requested: r.plan.quantity?.requested ?? null, rows: r.plan.stages[0].planned_rows, cardRows: pub.price.delivered_rows, cardHold: pub.price.reserve_points, hold: ap.reservePoints, unit: ap.unitPricePoints, maxCharge: r.plan.price.maxChargePoints };
  }
  const NS = (expected: number) => run({ title: T1, requestText: "عايز شركات برمجيات في مصر", typed: null, expected });
  const same = (a: Run, b: Run) => { expect(a.requested).toBeNull(); expect([a.rows, a.cardRows, a.hold]).toEqual([b.rows, b.cardRows, b.hold]); };
  const tenAt200 = (r: Run) => expect([r.requested, r.rows, r.cardRows, r.cardHold, r.hold]).toEqual([10, 10, 10, 200, 200]);

  it("Q-1 E1 T1 typed 10 → 10 rows, hold 200 = approved", async () => tenAt200(await run({ title: T1, typed: [TYPED10] })));
  it("Q-2 E1 T2 (title names «الموظفين») typed 10 → 10 rows, hold 200 (main: 200/209)", async () => tenAt200(await run({ title: T2, typed: [TYPED10] })));
  // DT-20261202-size-next2 (A1 scope, residual R7 in docs/diger-team/DT-20261202-size-next2.md): with NO size context the read is main's, byte-identical; the assertion is unchanged by design
  it("Q-3 control (no size context: main, A1 scope) T1 → 200 rows / 209, pinned as is", async () => {
    const r = await run({ title: T1, typed: null });
    expect([r.requested, r.rows, r.hold]).toEqual([200, 200, 209]);
  });
  it("Q-4 E1 T1 no typed count → no quantity; rows/hold == NS(10)", async () => same(await run({ title: T1, typed: [NOCOUNT] }), await NS(10)));
  it("Q-5 E1 T2 no typed count → no quantity; == NS(10)", async () => same(await run({ title: T2, typed: [NOCOUNT] }), await NS(10)));
  it("Q-4b/Q-5b (M1) typed «… من ٥١ إلى ٢٠٠ موظف» with its matching quote → no quantity == NS(10), both titles", async () => {
    const typed = ["عايز شركات برمجيات في مصر من ٥١ إلى ٢٠٠ موظف"];
    for (const title of [T1, T2]) same(await run({ title, typed, quotes: ["من ٥١ إلى ٢٠٠ موظف"] }), await NS(10));
  });
  it("Q-6/Q-7 a real typed 200 companies → 200 rows / 209, both titles", async () => {
    for (const title of [T1, T2]) { const r = await run({ title, typed: [TYPED200] }); expect([r.requested, r.rows, r.hold]).toEqual([200, 200, 209]); }
  });
  it("Q-8 typed 10 + a bare «١٥» answer to the quantity question → 15 (the answer wins)", async () => {
    expect((await run({ title: T1, typed: [TYPED10], answerText: "١٥", answerFlag: true })).requested).toBe(15);
  });
  it("Q-9 T2 typed 10 + the explicit answer «خليهم ١٥ شركة» (no flag) → 15", async () => {
    expect((await run({ title: T2, typed: [TYPED10], answerText: "خليهم ١٥ شركة" })).requested).toBe(15);
  });
  it("Q-10 a typed count outside the quote equal to a size number survives the mask → 51 (no-people context, HoCR note)", async () => {
    const same51 = "عايز ٥١ شركة من ٥١ لـ٢٠٠ موظف";
    const r = await run({ title: T1, requestText: same51, typed: [same51], noPeople: true });
    expect([r.requested, r.rows]).toEqual([51, 51]);
  });
  it("Q-11/Q-12 E2 no typed count + proposal 200 → never a 200-row card: rows 20 == NS(20), both titles", async () => {
    const ns = await NS(20);
    for (const title of [T1, T2]) { const r = await run({ title, typed: [NOCOUNT], expected: 200 }); same(r, ns); expect(r.rows).toBe(20); }
  });
  it("Q-13 E2 no typed count + proposal 51 → rows 20 == NS(20)", async () => same(await run({ title: T1, typed: [NOCOUNT], expected: 51 }), await NS(20)));
  it("Q-14 (M2) E2 counter: typed 200 companies + proposal 200 with a child stage → the bound wins, 200 rows priced, child volume from 200", async () => {
    const r = await run({ title: T1, typed: [TYPED200], expected: 200, child: true });
    const ctl = await run({ title: T1, typed: null, requestText: "عايز ٢٠٠ شركة برمجيات في مصر", expected: 200, child: true });
    expect([r.requested, r.rows]).toEqual([200, 200]);
    expect([r.cardRows, r.hold]).toEqual([ctl.cardRows, ctl.hold]);
  });
  it("Q-15 E3 the settled charge never passes the approved hold or the card maximum (Q-1, Q-6, Q-11)", async () => {
    for (const r of [await run({ title: T1, typed: [TYPED10] }), await run({ title: T1, typed: [TYPED200] }), await run({ title: T1, typed: [NOCOUNT], expected: 200 })]) {
      const charged = settlementCharge({ deliveredUnits: r.rows, unitPricePoints: r.unit, reservedPoints: r.hold, maxChargePoints: r.maxCharge }).chargedPoints;
      expect(charged).toBeLessThanOrEqual(r.hold);
      if (r.maxCharge !== undefined) expect(charged).toBeLessThanOrEqual(r.maxCharge);
    }
  });
  it("H1 a later unnamed «ويكون عندهم ٢٠٠ تقييم» never displaces the typed 10 → 10 / 200, both titles", async () => {
    for (const title of [T1, T2]) tenAt200(await run({ title, typed: [TYPED10, LATER] }));
  });
  it("H1 the same later turn with no typed count → no count (E2 path): == NS(10), both titles", async () => {
    for (const title of [T1, T2]) same(await run({ title, typed: [NOCOUNT, LATER] }), await NS(10));
  });
  it("H1 a later NAMED correction «خليهم ١٥ شركة» wins → 15, both titles", async () => {
    for (const title of [T1, T2]) expect((await run({ title, typed: [TYPED10, "خليهم ١٥ شركة"] })).requested).toBe(15);
  });
  it("EX1 X1 two delivery roots: an unrelated non-size root listed FIRST never takes the re-read; the company-size root does → 10 companies", async () => {
    const PLACES = "litescrape.apple_maps.places";
    const lookup: PlanLookup = {
      call: (id) => ({ id, endpointId: id === "call_0002" ? PLACES : "aiark.companies.search", ok: true, costUsd: 0.0005, rows: 5, params: {} }) as never,
      evidenceText: () => "شركة مثال https://example.com", endpointAllowed: () => true, requestText: MT,
      sizeCount: sizeCountOf([{ key: "company_size", names: ["company_size"], said: QUOTE }], [TYPED10])!,
    };
    const places = { key: "places", title_ar: "أماكن في مصر", endpoint_id: PLACES, expected_rows: 5, parent_key: null, deliver: true, columns: [{ key: "name", title_ar: "الاسم" }, { key: "country", title_ar: "الدولة" }], sample_rows: [{ id: "p", name: "مكان مثال", country: "EG" }], measured_by: ["call_0002"] };
    const companies = { key: "companies", title_ar: T2, endpoint_id: "aiark.companies.search", expected_rows: 10, parent_key: null, deliver: true, columns: [{ key: "name", title_ar: "اسم الشركة" }, { key: "country", title_ar: "الدولة" }], sample_rows: [{ id: "c", name: "شركة مثال", country: "EG" }], measured_by: ["call_0001"] };
    const r = validateAndPricePlan({ summary_ar: "شركات برمجيات مصرية.", stages: [places, companies] }, lookup);
    if (!r.ok) throw new Error(JSON.stringify(r.issues));
    expect([r.plan.quantity?.requested, r.plan.quantity?.stage_key, ...r.plan.stages.map((st) => st.planned_rows)]).toEqual([10, "companies", 5, 10]);
  });
  // DT-20261202-size-next2 K-keep (A5(a)/G1a): an answer count is always trusted; the widened re-read never drops it
  it("K-keep a bare «١٥» answer after «ويكون عندهم ٣٠٠ تقييم» (an untrusted read on the company stage, no typed company count) → 15, never dropped by the re-read", async () => {
    const later = "ويكون عندهم ٣٠٠ تقييم";
    const r = await run({ title: T1, requestText: `${NOCOUNT} ${later}`, typed: [NOCOUNT, later], answerText: "١٥", answerFlag: true });
    expect([r.requested, r.rows, r.cardHold, r.hold]).toEqual([15, 15, r.hold, r.cardHold]);
  });
  it("M3 a quote that swallowed the count («١٠ شركات من ٥١ لـ٢٠٠ موظف») never masks the typed 10 → 10 / 200", async () => {
    // the typed turn holds the swallowed quote word for word, so a mask built from it would blank the count too
    const r = await run({ title: T1, typed: ["عايز ١٠ شركات من ٥١ لـ٢٠٠ موظف برمجيات في مصر"], quotes: ["١٠ شركات من ٥١ لـ٢٠٠ موظف", QUOTE] });
    tenAt200(r);
  });
});

import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { headcountSpanOf } from "../src/lib/agentMission/sizeWire";
import { bucketRangeOf, deliveryRecipesOf, exactBucketsFor, sizeCarried, sizeProofOf, sizeRangeIssue, sizeWireFor, validateSizeInput, type SizeInput, type SizeStage } from "../src/lib/agentMission/plan";
import { DECLARED_SIZE_INPUTS, declaredSizeInputOf } from "../src/lib/treg/catalog";
import { sizeAskOf, sizeCardOf, valuesFormRange } from "../agent/src/sizeEnforce";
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
    expect(src).toMatch(/readMissionWords/);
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

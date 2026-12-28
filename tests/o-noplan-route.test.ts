/**
 * O-NOPLAN-ROUTE r2 (PLAN-AMENDMENT-RCA2) + O-GH-LIST PLAN r2 §1: a ROOT people step whose capability is a customer-list lookup stays with the LLM planner (it is not handed over to the B2B path).
 * The rule is catalog structure only (run.ts `isListLookupCapability`): not a people-of-company tool (3a set, 3b registry operation), and EVERY usable endpoint (at least one) is billed per record (4a),
 * takes one required list input (4b) and answers its items by structure (4c: a list path, or an async config whose poll is usable).
 * On the LOADED catalog the overlay gives the GitHub → LinkedIn trigger a job-only async_config, so the derived set is exactly ["people.github.to_linkedin"].
 * Fixture catalogs are COPIES (the loadTregCatalog() singleton is never mutated); the model is scripted; no network, no provider, no key, $0.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadTregCatalog, type CatalogEndpoint, type TregCatalog } from "../src/lib/treg/catalog";
import type { AccountAccess } from "../src/lib/treg/dataPolicy";
import { acceptOf, handsOverToB2B, isB2BStep, isListLookupCapability, plannerProbeOf, runLlmPlanning } from "../agent/src/llmPlanner/run";
import { planWithLlm, type LlmPlannerDeps, type PlannerModel } from "../agent/src/llmPlanner/planner";
import { capabilityOf, hasSupportedAsync, usableEndpoint } from "../agent/src/llmPlanner/catalogView";
import { listInputShapeOf } from "../src/lib/agentMission/listInputs";
import { PLANNING_LIST_SAMPLE_ITEMS } from "../src/lib/agentMission/constants";
import { routeOffersFor } from "../agent/src/llmPlanner/routeCheck";
import { AUDIT_TOOL, OUTAGE_LINE_AR, withCardAudit } from "../agent/src/cardAudit";
import { RAW_PATH } from "../agent/src/gateway";
import { NOT_ADMIN } from "./helpers/agentHarness";

vi.stubGlobal("fetch", () => { throw new Error("a real network call was attempted"); });

/**
 * M3 isolation. (4a) per record is ALSO required inside `listInputShapeOf` (4b), so on any catalog dropping (4a) alone changes nothing (an equivalent mutant). To prove (4a) is checked by
 * `isListLookupCapability` itself, R2-M3 switches this toggle on: the shape is then read as if the unit were per record, so (4a) is the only per-record check left. Off (the default) = the real function.
 */
const shapeMode = vi.hoisted(() => ({ ignoreUnit: false, calls: 0 }));
vi.mock("../src/lib/agentMission/listInputs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/lib/agentMission/listInputs")>();
  return {
    ...actual,
    listInputShapeOf: (e: Parameters<typeof actual.listInputShapeOf>[0]) => {
      shapeMode.calls += 1;
      return shapeMode.ignoreUnit && e ? actual.listInputShapeOf({ ...e, cost: { ...(e.cost ?? {}), unit: "record" } as never }) : actual.listInputShapeOf(e);
    },
  };
});
afterEach(() => { shapeMode.ignoreUnit = false; });

const catalog = loadTregCatalog();
const TRIGGER = "fiber-ai.people.github.to_linkedin.trigger";
const POLL = "fiber-ai.people.github.to_linkedin.poll";
const GH = "people.github.to_linkedin";
const BULK = "icypeas.profile.url.bulk";
const ACCESSES: Array<[string, AccountAccess | null]> = [["access null", null], ["non-admin", NOT_ADMIN]];
/** The async_config of the plan (r2 "P0-1 (2)/(4)"), used only on fixture copies. */
const CFG = {
  id_from: "output.githubAgentRunId",
  poll: { endpoint: POLL, param: { in: "body", name: "githubAgentRunId" } },
  status: { path: "output.status", progress: ["NOT_STARTED", "STARTED"], success: ["DONE"], failure: ["FAILED"] },
  result: { path: "output.data" },
};

/** A COPY of a catalog with some endpoints replaced, removed (null) or added (an array); every index of endpoints (byId, count) is rebuilt; the id sets (writeIds, withdrawnIds) are id-only and shared. */
function copyOf(base: TregCatalog, edit: (e: CatalogEndpoint) => CatalogEndpoint | CatalogEndpoint[] | null): TregCatalog {
  const endpoints = base.endpoints.flatMap((e) => { const r = edit(e); return r === null ? [] : Array.isArray(r) ? r : [r]; });
  return { ...base, count: endpoints.length, endpoints, byId: new Map(endpoints.map((e) => [e.id, e])) };
}
/** `withGithubAsync` (O-GH-LIST PLAN §1): the trigger's real async_config REMOVED, then the test CFG set when asked, plus the structural edits a killer needs. */
function withGithubAsync(base: TregCatalog, over: { cfg?: boolean; unit?: string; list_path?: string; dropPoll?: boolean } = {}): TregCatalog {
  return copyOf(base, (e) => {
    if (e.id === POLL && over.dropPoll) return null;
    if (e.id !== TRIGGER) return e;
    return {
      ...e,
      async_config: (over.cfg ? CFG : null) as never,
      ...(over.unit ? { cost: { ...e.cost, unit: over.unit } as never } : {}),
      ...(over.list_path !== undefined ? { list_path: over.list_path } : {}),
    };
  });
}
/** The derived list-lookup set over every people capability of a catalog. */
const lookupSet = (cat: TregCatalog, access: AccountAccess | null): string[] =>
  [...new Set(cat.endpoints.filter((e) => e.platform === "people").map(capabilityOf))].filter((c) => isListLookupCapability(c, cat, access)).sort();

type Step = { platform: string; capability: string | null; parent: string | null; key?: string };
const root = (platform: string, capability: string | null, key = "s1"): Step => ({ key, platform, capability, parent: null });
const child = (platform: string, capability: string | null, parent: string, key = "s2"): Step => ({ key, platform, capability, parent });
const u = (steps: Step[], asked = false) => ({ steps, people_of_companies: { asked } }) as never;

describe("R1 / R1-real: the hand-over on the loaded catalog", () => {
  for (const [name, access] of ACCESSES) {
    it(`R1 (${name}): a root people step on the list lookup is accepted; acceptOf does not throw`, () => { // kills M1
      let accept: ((x: never) => boolean) | null = null;
      expect(() => { accept = acceptOf(catalog, access); }).not.toThrow();
      expect(accept!(u([root("people", GH)]))).toBe(true);
      expect(handsOverToB2B(u([root("people", GH)]), true)).toBe(true); // the same step without the lookup (no catalog): today's rule hands it over
    });
    it(`R1-real (${name}): GitHub is accepted; people.job.start, people.profile.url, people.signals still hand over`, () => {
      const accept = acceptOf(catalog, access);
      expect(accept(u([root("people", GH)]))).toBe(true);
      expect(accept(u([root("people", "people.job.start")]))).toBe(false); // kills M6, M7 (per record, list shape, list_path "NOT FOUND", no async_config)
      expect(accept(u([root("people", "people.profile.url")]))).toBe(false); // kills M2 (the bulk endpoint passes every clause, the per-call finder does not)
      expect(accept(u([root("people", "people.signals")]))).toBe(false);
    });
  }
});

describe("R2: the derived set (catalog structure only)", () => {
  for (const [name, access] of ACCESSES) {
    it(`R2 shape snapshot (${name}): exactly ["people.github.to_linkedin"] on the loaded catalog`, () => { // kills M2 (people.enrich, people.identity.resolve, people.profile.url would join)
      expect(lookupSet(catalog, access)).toEqual([GH]);
    });
  }

  it("R2 fixtures never touch the loaded singleton", () => {
    const before = catalog.byId.get(TRIGGER)!;
    const fx = withGithubAsync(catalog, { cfg: true, unit: "call", list_path: "x", dropPoll: true });
    expect(fx.byId.get(TRIGGER)).not.toBe(before);
    expect(loadTregCatalog()).toBe(catalog);
    expect(catalog.byId.get(TRIGGER)).toBe(before);
    expect(before.cost?.unit).toBe("record");
    expect(before.async_config).toMatchObject({ poll: { endpoint: POLL } });
    expect(catalog.byId.has(POLL)).toBe(true);
    // the fixture with the plan's CFG gives the same set as the loaded catalog (the overlay's config is the same contract)
    expect(lookupSet(withGithubAsync(catalog, { cfg: true }), null)).toEqual([GH]);
  });

  it("R2-M3: the trigger billed per CALL (same fixture, with CFG) gives []; (4a) is checked by the rule itself, not only through the list shape", () => { // kills M3
    expect(lookupSet(withGithubAsync(catalog, { cfg: true, unit: "call" }), null)).toEqual([]);
    // isolate (4a): the list shape now ignores the unit (see `shapeMode`), so (4b) and (4c) pass and only (4a) can keep the set empty
    shapeMode.ignoreUnit = true;
    const callsBefore = shapeMode.calls;
    const fx = withGithubAsync(catalog, { cfg: true, unit: "call" });
    const trig = fx.byId.get(TRIGGER)!;
    expect([usableEndpoint(trig, fx, null), listInputShapeOf(trig), hasSupportedAsync(trig, fx), usableEndpoint(fx.byId.get(POLL)!, fx, null)]).toEqual([true, "people", true, false]);
    const viaTest = shapeMode.calls;
    expect(lookupSet(fx, null)).toEqual([]);
    expect(shapeMode.calls).toBeGreaterThan(viaTest); // run.ts reads the toggled shape (the mock reaches the rule, not only this file)
    expect(viaTest).toBeGreaterThan(callsBefore);
    expect(lookupSet(withGithubAsync(catalog, { cfg: true }), null)).toEqual([GH]); // the toggle alone frees nothing that was not free
  });

  it("R2-4c: the trigger's async_config removed and list_path kept \"NOT FOUND\" gives []", () => {
    expect(lookupSet(withGithubAsync(catalog), null)).toEqual([]);
    expect(lookupSet(withGithubAsync(catalog), NOT_ADMIN)).toEqual([]);
    // without an async_config the poll is no longer poll-only (it is usable, per call): drop it from the copy so (4c) on the trigger is the ONLY clause that decides
    const alone = withGithubAsync(catalog, { dropPoll: true });
    const trig = alone.byId.get(TRIGGER)!;
    expect([usableEndpoint(trig, alone, null), listInputShapeOf(trig), trig.list_path, hasSupportedAsync(trig, alone)]).toEqual([true, "people", "NOT FOUND", true]);
    expect(lookupSet(alone, null)).toEqual([]); // kills M6 (no 4c) and M7 (4c without `async_config != null`: hasSupportedAsync is true without one)
    expect(lookupSet(withGithubAsync(catalog, { dropPoll: true, list_path: "output.data" }), null)).toEqual([GH]); // a real list path answers the items by structure
  });
});

describe("R3 counters: still handed over", () => {
  const accept = acceptOf(catalog, null);
  it("R3 people search, decision makers and the finders (\"any-match\": a bulk endpoint passes, a usable per-call one does not)", () => {
    for (const cap of ["people.search", "people.decision_makers", "people.email.find", "people.phone.find", "people.identity.resolve"]) expect(accept(u([root("people", cap)])), cap).toBe(false);
    expect(accept(u([root("people", "people.enrich")]))).toBe(false); // kills M2 (aviato.people.enrich.bulk passes every clause)
    expect(accept(u([root("people", "people.identity.resolve")]))).toBe(false); // kills M2 (icypeas.people.identity.resolve.bulk passes every clause)
  });

  it("R3 decision makers whose only endpoint answers by a list path: the registry operation (3b) still hands it over", () => { // kills M4a
    const fx = copyOf(catalog, (e) => (e.id === "lusha.x.buying-group" ? { ...e, list_path: "results" } : e));
    const only = fx.endpoints.filter((e) => capabilityOf(e) === "people.decision_makers" && usableEndpoint(e, fx, null));
    expect(only.map((e) => [e.id, e.cost?.unit, listInputShapeOf(e), e.list_path])).toEqual([["lusha.x.buying-group", "result", "companies", "results"]]);
    expect(isListLookupCapability("people.decision_makers", fx, null)).toBe(false);
    expect(acceptOf(fx, null)(u([root("people", "people.decision_makers")]))).toBe(false);
  });

  it("R3 M4b counter: people.organization_contacts served only by a relabelled copy of the GitHub trigger (with CFG) still hands over (3a)", () => { // kills M4b
    const ORG = "fixture.people.organization_contacts.trigger";
    const fx = copyOf(catalog, (e) => {
      if (capabilityOf(e) === "people.organization_contacts") return null;
      if (e.id !== TRIGGER) return e;
      return [e, { ...e, id: ORG, capability: "people.organization_contacts", async_config: CFG as never }];
    });
    const only = fx.endpoints.filter((e) => capabilityOf(e) === "people.organization_contacts" && usableEndpoint(e, fx, null));
    expect(only.map((e) => [e.id, e.cost?.unit, listInputShapeOf(e), hasSupportedAsync(e, fx)])).toEqual([[ORG, "record", "people", true]]);
    expect(isListLookupCapability("people.organization_contacts", fx, null)).toBe(false);
    expect(acceptOf(fx, null)(u([root("people", "people.organization_contacts")]))).toBe(false);
  });

  it("R3 a list-lookup step as a CHILD: of a companies step, and of a step on a non-B2B platform", () => {
    expect(accept(u([root("companies", "companies.search", "c"), child("people", GH, "c")]))).toBe(false);
    // the companies root alone would hand over; a non-B2B parent leaves the child as the only reason
    expect(accept(u([root("web", "web.search.news", "w"), child("people", GH, "w")]))).toBe(false); // kills M5
    expect(isB2BStep(child("people", GH, "w"), (c) => c === GH)).toBe(true); // kills M5
    expect(isB2BStep(root("people", GH), (c) => c === GH)).toBe(false);
  });

  it("R3 a companies parent with a people child; asked=true; an invented or null capability; a mix in both orders; no catalog", () => {
    expect(accept(u([root("companies", "companies.search", "c"), child("people", "people.decision_makers", "c")]))).toBe(false);
    expect(accept(u([root("people", GH)], true))).toBe(false); // the people of the companies were asked and the catalog gives them (DT-20261118-08)
    expect(accept(u([root("people", "people.invented.capability")]))).toBe(false);
    expect(accept(u([root("people", null)]))).toBe(false);
    expect(accept(u([root("people", GH, "a"), root("companies", "companies.search", "b")]))).toBe(false);
    expect(accept(u([root("companies", "companies.search", "b"), root("people", GH, "a")]))).toBe(false);
    expect(handsOverToB2B(u([root("people", GH)]))).toBe(true); // no catalog: no lookup, today's rule
  });
});

describe("R4: unchanged", () => {
  it("R4 news filed on the companies platform stays accepted (and a news step beside the list lookup too)", () => {
    for (const [, access] of ACCESSES) {
      const accept = acceptOf(catalog, access);
      expect(accept(u([root("companies", "companies.news")]))).toBe(true);
      expect(accept(u([root("companies", "companies.news", "n"), root("people", GH, "g")]))).toBe(true);
    }
  });
});

// ---------------------------------------------------------------- planWithLlm scaffolding (tests/news-on-company-platform.test.ts)
const ghStep = (over: Record<string, unknown> = {}) => ({ key: "gh", title_ar: "حسابات لينكدإن", platform: "people", capability: GH, parent: null, deliver: true, count: { total: 5, per_parent: null, all: false }, source: null, topic: "حسابات لينكدإن لمطوري جيت هب", search_terms: [], period: null, country: null, language: null, ...over });
const understood = (steps: unknown[], over: Record<string, unknown> = {}) => ({
  decision: "plan", understanding_ar: "تحويل قائمة حسابات جيت هب إلى حسابات لينكدإن.", assumptions_ar: [], missing: [], accepts_available: false, company_count: null,
  people_of_companies: { asked: false, title_ar: "", per_company: null, per_company_text: "", companies_text: "", contact_kinds: [] }, steps, ...over,
});
const ghUsers = (n: number) => Array.from({ length: n }, (_, i) => ({ githubUsername: `dev${i + 1}` }));
const ghRows = (n: number) => Array.from({ length: n }, (_, i) => ({ githubUsername: `dev${i + 1}`, linkedinUrl: `https://www.linkedin.com/in/dev${i + 1}`, name: `Dev ${i + 1}` }));
const GH_MAP = { fields: { id: ["githubUsername"], title: ["name"], link: ["linkedinUrl"] } };
const SAID = ["حوّل حسابات جيت هب دي إلى لينكدإن"];

function scripted(answers: Record<string, unknown[]>) {
  const asked: string[] = [];
  const model: PlannerModel = async ({ tool }) => { asked.push(tool.name); const next = (answers[tool.name] ?? []).shift(); return next === undefined ? null : { input: next as never, costUsd: 0.001 }; };
  return { model, asked };
}

describe("RC1 / RD1: the route check, the card audit and the model's «cannot» on a freed step (planWithLlm, loaded catalog, scripted model)", () => {
  const terms = { kind: ["company", "business"], conditions: [{ name: "industry", synonyms: ["sector", "vertical"] }, { name: "country", synonyms: ["location"] }] };
  const run = async (routeAnswer: Record<string, unknown>, countConfirmed: { companies: number; per_company: null } | null = null) => {
    const { model, asked } = scripted({
      request_plan: [understood([ghStep()])],
      route_terms: [terms],
      route_check: [routeAnswer],
      tool_choice: [{ options: [{ endpoint_id: TRIGGER, params: { people: ghUsers(5), outputType: "linkedin" }, cursor_input: null, parent_input: null, more_params: [] }] }],
      field_map: [GH_MAP],
    });
    const logs: string[] = [];
    const deps = {
      model, catalog, access: null, today: "2026-12-20", accept: acceptOf(catalog, null), log: (l: string) => logs.push(l),
      probe: async () => ({ ok: true, call_id: "call_0001", http_status: 200, rows_in_page: 5, has_more: false, next_cursor: null, shape: null, first_rows: [], warnings: [], saved: "call_0001" }),
      readPage: async () => ({ output: { data: ghRows(5) } }),
    } as unknown as LlmPlannerDeps;
    const r = await planWithLlm({ words: SAID, request: "", countConfirmed }, deps);
    return { r, logs, asked };
  };

  it("RC1 the freed step reaches the route check once, keeps its capability on «current», moves (and is handed over) on an offered company route; the card audit runs once and an unusable answer strips only the model's lines", async () => {
    const offers = routeOffersFor(catalog, null, { platform: "people", capability: GH }, terms);
    const toCompanies = ["A", "B", "C"][offers.findIndex((o) => o.capability === "companies.search")];
    expect(toCompanies).toBeDefined();

    const kept = await run({ choice: "current", why: "the list is the customer's", understanding_ar: "", assumptions_ar: [] });
    expect(kept.logs.filter((l) => l.startsWith("llm_planner_route"))).toEqual([`llm_planner_route step=gh from=${GH} offers=${offers.length} choice=current`]);
    expect(kept.r.kind).toBe("plan");
    if (kept.r.kind !== "plan") return;
    expect(kept.r.plan.stages.map((s) => `${s.key}:${s.endpoint_id}`)).toEqual([`gh:${TRIGGER}`]);
    expect(kept.r.understanding?.steps.map((s) => s.capability)).toEqual([GH]);

    // the moved step is a company list: the count gate (after the route check) is satisfied by a confirmed count, so the hand-over is what is left
    const moved = await run({ choice: toCompanies, why: "industry filter", understanding_ar: "شركات في القطاع المطلوب.", assumptions_ar: [] }, { companies: 5, per_company: null });
    expect(moved.logs.filter((l) => l.startsWith("llm_planner_route"))).toEqual([`llm_planner_route step=gh from=${GH} offers=${offers.length} choice=offered to=companies.search`]);
    expect(moved.r).toMatchObject({ kind: "cannot", detail: "handed_over" });
    expect(moved.asked).not.toContain("tool_choice");

    // the card audit on the delivered people stage (a B2B platform, no other operation): a usable answer = exactly one audit call
    const plan = { ...kept.r.plan, assumptions_ar: ["سطر كتبه النموذج", "سطر كتبه الكود"], model_assumptions_ar: ["سطر كتبه النموذج"] };
    let calls = 0;
    const clean = await withCardAudit({ plan, said: SAID, catalog, model: (async ({ tool }) => { calls += 1; expect(tool.name).toBe(AUDIT_TOOL); return { input: { conditions: [], claim_lines: [] } as never, costUsd: 0.001 }; }) as PlannerModel });
    expect([calls, clean.outcome]).toEqual([1, "clean"]);
    calls = 0;
    const logs: string[] = [];
    const unverified = await withCardAudit({ plan, said: SAID, catalog, log: (l) => logs.push(l), model: (async () => { calls += 1; return { input: { nonsense: true } as never, costUsd: 0.001 }; }) as PlannerModel });
    expect(unverified.outcome).toBe("unverified");
    expect(calls).toBe(2); // one retry on an unusable answer (cardAudit.ts), then the fail-closed copy
    expect(unverified.plan.assumptions_ar).toEqual(["سطر كتبه الكود"]);
    expect(unverified.plan.notes_ar).toContain(OUTAGE_LINE_AR);
    expect(logs).toEqual(["card_audit unverified"]);
  });

  it("RD1 the model's «cannot» on a freed root step is the model's own customer-safe answer (no hand-over, no funded skip); the people-of-companies answer still hands over", async () => {
    const cannot = (asked: boolean) => {
      const { model } = scripted({ request_plan: [understood([ghStep()], { decision: "cannot", cannot_ar: "لا نستطيع تحويل هذه الحسابات الآن.", ...(asked ? { people_of_companies: { asked: true, title_ar: "المسؤولون", per_company: 2, per_company_text: "٢", companies_text: "الشركات", contact_kinds: [] } } : {}) })] });
      const fundedProbe = async () => { throw new Error("no funded probe expected"); };
      return planWithLlm({ words: SAID, request: "" }, { model, catalog, access: null, today: "2026-12-20", accept: acceptOf(catalog, null), fundedProbe } as unknown as LlmPlannerDeps);
    };
    const freed = await cannot(false);
    expect(freed).toMatchObject({ kind: "cannot", detail: "model_cannot", reason_ar: "لا نستطيع تحويل هذه الحسابات الآن." });
    expect(freed).not.toHaveProperty("fundedSkip");
    // NOTE: checkUnderstanding (planner.ts) empties `steps` on a «cannot», so only the people-of-companies answer can hand a «cannot» over (DT-20261118-08), never a step
    expect(freed.kind === "cannot" ? freed.understanding?.steps : null).toEqual([]);
    expect(await cannot(true)).toMatchObject({ kind: "cannot", detail: "handed_over", reason_ar: "", fundedSkip: "model_cannot" });
  });
});

// ---------------------------------------------------------------- B-B count lines (planner, accept: () => true, the bulk endpoint answers by list_path "data")
describe("MP-N / CC-N1: the size of a root step that reads the customer's list", () => {
  const NOT_GIVEN = "لم تحدد عدد";
  const contacts = (n: number) => Array.from({ length: n }, (_, i) => ({ firstname: `First${i + 1}`, lastname: `Last${i + 1}`, companyOrDomain: `c${i + 1}.example` }));
  const bulkRows = (n: number) => Array.from({ length: n }, (_, i) => ({ searchId: `s${i + 1}`, status: "FOUND", result: { profileUrl: `https://www.linkedin.com/in/p${i + 1}`, fullname: `First${i + 1} Last${i + 1}` } }));
  const bulkStep = (total: number | null) => ({ key: "p", title_ar: "روابط ملفات", platform: "people", capability: "people.profile.url", parent: null, deliver: true, count: { total, per_parent: null, all: false }, source: null, topic: "روابط ملفات لينكدإن", search_terms: [], period: null, country: null, language: null });
  async function plan(items: number, total: number | null) {
    const { model } = scripted({
      request_plan: [understood([bulkStep(total)], { understanding_ar: "إيجاد روابط ملفات الأشخاص في القائمة." })],
      tool_choice: [{ options: [{ endpoint_id: BULK, params: { type: "profile", data: contacts(items) }, cursor_input: null, parent_input: null, more_params: [] }] }],
      field_map: [{ fields: { id: ["searchId"], title: ["result.fullname"], link: ["result.profileUrl"] } }],
    });
    const sent: Array<Record<string, unknown>> = [];
    const files = new Map<string, string>();
    const store = { getFile: async (_m: string, p: string) => files.get(p) ?? null, putFile: async (_m: string, p: string, t: string) => { files.set(p, t); }, addEvent: async () => undefined } as never;
    const gateway = {
      tregCall: async ({ endpoint_id, params }: { endpoint_id: string; params: Record<string, unknown> }) => {
        if (endpoint_id !== BULK) throw new Error(`unexpected call ${endpoint_id}`);
        sent.push(params);
        const n = (params.data as unknown[]).length;
        const call_id = `call_000${sent.length}`;
        files.set(RAW_PATH(call_id), JSON.stringify({ data: bulkRows(n) }));
        return { ok: true, call_id, http_status: 200, rows_in_page: n, has_more: false, next_cursor: null, shape: null, first_rows: [], warnings: [], saved: call_id };
      },
    } as never;
    const probe = plannerProbeOf({ catalog, store, mission: { id: "msn_bb" } as never, gateway }, () => undefined);
    const r = await planWithLlm({ words: ["هات روابط لينكدإن للأشخاص في القائمة"], request: "" }, {
      model, catalog, access: null, today: "2026-12-20", accept: () => true, probe,
      readPage: async (callId: string) => { const raw = files.get(RAW_PATH(callId)); return raw ? JSON.parse(raw) : null; },
    } as unknown as LlmPlannerDeps);
    return { r, sent };
  }
  const notGivenLines = (r: Awaited<ReturnType<typeof plan>>["r"]) => (r.kind === "plan" ? (r.plan.assumptions_ar ?? []).filter((l) => l.includes(NOT_GIVEN)) : ["<no plan>"]);

  it("MP-N1 count.total null, 300 items: planned 300, list_input 300 with 300 items, the first send carries exactly items 1-3", async () => {
    const { r, sent } = await plan(300, null);
    expect(r.kind).toBe("plan");
    if (r.kind !== "plan") return;
    const st = r.plan.stages.find((s) => s.key === "p")!;
    expect(st.planned_rows).toBe(300);
    const li = (st.engine as unknown as { list_input?: { total: number; items: unknown[] } }).list_input;
    expect(li?.total).toBe(300);
    expect(li?.items).toHaveLength(300);
    expect(sent[0].data).toEqual(contacts(300).slice(0, PLANNING_LIST_SAMPLE_ITEMS));
    expect(PLANNING_LIST_SAMPLE_ITEMS).toBe(3);
  });

  it("MP-N2 the same plan says no «لم تحدد عدد» line", async () => {
    expect(notGivenLines((await plan(300, null)).r)).toEqual([]);
  });

  it("MP-N3 count.total 2 with 300 items: planned 2, list_input keeps all 300", async () => {
    const { r } = await plan(300, 2);
    expect(r.kind).toBe("plan");
    if (r.kind !== "plan") return;
    const st = r.plan.stages.find((s) => s.key === "p")!;
    expect(st.planned_rows).toBe(2);
    const li = (st.engine as unknown as { list_input?: { total: number; items: unknown[] } }).list_input;
    expect([li?.total, li?.items.length]).toEqual([300, 300]);
  });

  for (const n of [3, 2]) {
    it(`MP-N4 count.total null, ${n} items (no list_input): planned ${n}, no «لم تحدد عدد» line`, async () => { // kills M8
      const { r } = await plan(n, null);
      expect(r.kind).toBe("plan");
      if (r.kind !== "plan") return;
      const st = r.plan.stages.find((s) => s.key === "p")!;
      expect((st.engine as unknown as { list_input?: unknown }).list_input).toBeUndefined();
      expect(st.planned_rows).toBe(n);
      expect(notGivenLines(r)).toEqual([]);
    });
  }

  it("CC-N1 a non-list root step with a null total asks, then the stored pick plans at that value", async () => {
    const news = { key: "news", title_ar: "أخبار", platform: "companies", capability: "companies.news", parent: null, deliver: true, count: { total: null, per_parent: null, all: false }, source: null, topic: "العقارات في مصر", search_terms: ["العقارات"], period: { from: "2026-12-01", to: "2026-12-20" }, country: "EG", language: null };
    const ask = understood([news], {
      decision: "ask",
      missing: ["count"],
      understanding_ar: "جمع أخبار حديثة عن قطاع العقارات في مصر.",
      question_ar: "تحب نجمع كام خبر؟",
      options_ar: [
        { stepKey: "news", kind: "count", value: 4, label: "أربعة", target: "total" },
        { stepKey: "news", kind: "count", value: 6, label: "ستة", target: "total" },
        { stepKey: "news", kind: "count", value: 8, label: "ثمانية", target: "total" },
      ],
    });
    const { model } = scripted({
      request_plan: [ask, ask],
      tool_choice: [{ options: [{ endpoint_id: "akta.companies.news", params: { industry: "real estate", countries: "EG", start_date: "2026-12-01", end_date: "2026-12-20", limit: 20 }, cursor_input: null, parent_input: null, more_params: [] }] }],
      field_map: [{ fields: { id: ["id"], title: ["title"], link: ["url"], source: ["publisher"], posted_at: ["published_date"] } }],
    });
    const deps = {
      model, catalog, access: null, today: "2026-12-20", accept: () => true,
      probe: async () => ({ ok: true, call_id: "call_0001", http_status: 200, rows_in_page: 8, has_more: false, next_cursor: null, shape: null, first_rows: [], warnings: [], saved: "call_0001" }),
      readPage: async () => ({ output: { data: { items: Array.from({ length: 8 }, (_, i) => ({ id: `n${i}`, title: `خبر ${i}`, url: `https://example.test/${i}`, publisher: "ناشر", published_date: "2026-12-10" })), nextCursor: null } } }),
    } as unknown as LlmPlannerDeps;
    const r = await planWithLlm({ words: ["اجمع لي أخبار عن قطاع العقارات في مصر"], request: "" }, deps);
    expect(r.kind).toBe("question");
    if (r.kind !== "question") return;
    expect(r.options_ar.length).toBeGreaterThanOrEqual(2);
    expect(r.options_ar.length).toBeLessThanOrEqual(4);
    expect(r).not.toHaveProperty("plan");
    const picked = await planWithLlm({ words: ["اجمع لي أخبار عن قطاع العقارات في مصر"], request: "", closedPick: { stepKey: "news", kind: "count", value: 8, target: "total" } }, deps);
    expect(picked.kind).toBe("plan");
    if (picked.kind !== "plan") return;
    expect(picked.plan.stages.find((s) => s.key === "news")?.planned_rows).toBe(8);
  });
});

describe("L1: the hand-over log line (runLlmPlanning)", () => {
  it("L1 a handed-over run logs exactly one llm_planner_handed_over line with the steps' shape only (no word of the request or the step title)", async () => {
    const REQUEST = "حوّل قائمة الملفات دي لنتائج بحث";
    const TITLE = "نتائج البحث المجمعة";
    const files = new Map<string, string>();
    const store = { getFile: async (_m: string, p: string) => files.get(p) ?? null, putFile: async (_m: string, p: string, t: string) => { files.set(p, t); }, addEvent: async () => undefined } as never;
    const { model } = scripted({ request_plan: [understood([ghStep({ key: "jobs", capability: "people.job.start", title_ar: TITLE })], { understanding_ar: REQUEST })] });
    const logs: string[] = [];
    const result = await runLlmPlanning({
      mission: { id: "msn_l1", request_text: REQUEST, answer_text: null } as never, store,
      gateway: { tregCall: async () => { throw new Error("no catalog call expected"); } } as never,
      catalog, access: NOT_ADMIN, words: { current: [REQUEST], earlier: [] } as never, now: Date.parse("2026-12-20T12:00:00Z"), model, log: (l) => logs.push(l),
    });
    expect(result).toMatchObject({ kind: "cannot", detail: "handed_over" });
    const lines = logs.filter((l) => l.startsWith("llm_planner_handed_over"));
    expect(lines).toEqual(["llm_planner_handed_over msn_l1 steps=root:people:people.job.start asked=0"]);
    for (const w of [...REQUEST.split(/\s+/), ...TITLE.split(/\s+/)]) expect(lines[0]).not.toContain(w);
  });

  it("L1 counter: the freed GitHub step is planned here (route check, tool choice), so the run logs no such line", async () => { // kills M1 (through runLlmPlanning)
    const files = new Map<string, string>();
    const store = { getFile: async (_m: string, p: string) => files.get(p) ?? null, putFile: async (_m: string, p: string, t: string) => { files.set(p, t); }, addEvent: async () => undefined } as never;
    // the model answers the understanding only: no route terms, no tool choice, so the run ends inside this planner (never handed over)
    const { model, asked } = scripted({ request_plan: [understood([ghStep()])] });
    const logs: string[] = [];
    const result = await runLlmPlanning({
      mission: { id: "msn_l1b", request_text: SAID[0], answer_text: null } as never, store,
      gateway: { tregCall: async () => { throw new Error("no catalog call expected"); } } as never,
      catalog, access: NOT_ADMIN, words: { current: SAID, earlier: [] } as never, now: Date.parse("2026-12-20T12:00:00Z"), model, log: (l) => logs.push(l),
    });
    expect(asked).toContain("tool_choice");
    expect(result.kind === "cannot" ? result.detail : result.kind).not.toBe("handed_over");
    expect(logs.filter((l) => l.startsWith("llm_planner_handed_over"))).toEqual([]);
    expect(logs).toContain(`llm_planner_route step=gh from=${GH} terms=none`);
  });
});

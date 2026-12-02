import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { loadTregCatalog } from "../src/lib/treg/catalog";
import { acceptOf } from "../agent/src/llmPlanner/run";
import { assemblePlan, planWithLlm, type LlmPlannerDeps, type PlannerModel } from "../agent/src/llmPlanner/planner";
import { routeOffersFor, wordsOf } from "../agent/src/llmPlanner/routeCheck";
import { NOT_ADMIN } from "./helpers/agentHarness";

vi.stubGlobal("fetch", () => { throw new Error("a real network call was attempted"); });

const catalog = loadTregCatalog();
/** The REAL understanding answer of the live run that picked the map search for a plain company request (campaign 2, R1; verbatim). */
const MAPS_UNDERSTANDING = JSON.parse(readFileSync(new URL("./fixtures/route-card/r1-understanding-maps.json", import.meta.url), "utf8")) as Record<string, any>;
const REQUEST = "عايز ٢٥ شركة برمجيات في مصر";

/** What a model writes for the kind and the conditions of the live request (English terms; the model's output, not code's). */
const TERMS_COMPANIES = { kind: ["company", "business", "organization"], conditions: [{ name: "industry", synonyms: ["sector", "category", "keyword"] }, { name: "country", synonyms: ["location", "region", "nation"] }] };
const TERMS_PLACES = { kind: ["restaurant", "cafe", "dining"], conditions: [{ name: "location", synonyms: ["city", "neighborhood", "area"] }] };

interface Seen { tool: string; user: string }
type Opt = { understanding?: Record<string, any>; terms?: unknown | "none"; route?: unknown | "none" | ((user: string) => unknown) };
function world(opts: Opt) {
  const seen: Seen[] = [];
  const logs: string[] = [];
  const model: PlannerModel = async ({ tool, user }) => {
    seen.push({ tool: tool.name, user });
    if (tool.name === "request_plan") return { input: JSON.parse(JSON.stringify(opts.understanding ?? MAPS_UNDERSTANDING)), costUsd: 0.01 };
    if (tool.name === "route_terms") return opts.terms === "none" || opts.terms === undefined ? null : { input: opts.terms, costUsd: 0.002 };
    if (tool.name === "route_check") {
      if (opts.route === "none" || opts.route === undefined) return null;
      return { input: typeof opts.route === "function" ? opts.route(user) : opts.route, costUsd: 0.004 };
    }
    return null;
  };
  const deps: LlmPlannerDeps = { model, catalog, access: NOT_ADMIN, today: "2026-11-29", probe: async () => { throw new Error("no paid call"); }, readPage: async () => null, accept: acceptOf(catalog, NOT_ADMIN), log: (l) => logs.push(l) };
  return { seen, logs, deps };
}
const OFFERED = { choice: "A", why: "industry and country can be filtered", understanding_ar: "قائمة بخمس وعشرين شركة برمجيات في مصر.", assumptions_ar: [] };
const CURRENT = { choice: "current", why: "places on a map", understanding_ar: "", assumptions_ar: [] };
const routeLines = (logs: string[]) => logs.filter((l) => l.startsWith("llm_planner_route"));

describe("ROUTE CHECK v2 — the offer is DERIVED from the catalog and the model's terms; the model decides; the choice is logged", () => {
  it("A1 (the live failure, verbatim real understanding): terms → the catalog offers routes → the model chooses the first → the step is on the offered route and the request is handed to the company path", async () => {
    const w = world({ terms: TERMS_COMPANIES, route: OFFERED });
    const r = await planWithLlm({ words: [REQUEST], request: REQUEST }, w.deps);
    expect(r).toMatchObject({ kind: "cannot", detail: "handed_over" });
    const step = (r as any).understanding.steps[0];
    expect([step.platform, step.capability]).not.toEqual(["google", "google.serp.maps"]);
    expect(routeLines(w.logs)).toEqual([`llm_planner_route step=companies from=google.serp.maps offers=3 choice=offered to=${step.capability}`]);
    expect((r as any).understanding.understanding_ar).toBe(OFFERED.understanding_ar);
    expect(w.seen.map((s) => s.tool)).toEqual(["request_plan", "route_terms", "route_check"]);
  });

  it("A1b the offer for the real request reaches a structured COMPANY search (derived, not named): the first offered route carries industry, country and size inputs and its own tools speak of companies", () => {
    const offers = routeOffersFor(catalog, NOT_ADMIN, { platform: "google", capability: "google.serp.maps" }, TERMS_COMPANIES);
    expect(offers.length).toBe(3);
    const first = catalog.endpoints.filter((e) => e.platform === offers[0].platform && e.capability === offers[0].capability);
    expect(first.length).toBeGreaterThan(3);
    const inputs = new Set(first.flatMap((e) => e.inputs.map((i) => i.name.toLowerCase())));
    expect([...inputs].some((n) => n.includes("industry"))).toBe(true);
    expect([...inputs].some((n) => n.includes("employee") || n.includes("size"))).toBe(true);
    expect(offers[0].capability).toMatch(/search/);
    expect(offers.every((o) => !o.capability.endsWith(".other"))).toBe(true); // a tool with no capability in the catalog is not a route
    const noCapCat = {
      ...catalog,
      endpoints: catalog.endpoints.map((e) => (e.capability === "companies.search" ? { ...e, platform: "widgets", capability: undefined } : e)),
    } as typeof catalog;
    expect(routeOffersFor(noCapCat, NOT_ADMIN, { platform: "google", capability: "google.serp.maps" }, TERMS_COMPANIES).every((o) => !o.capability.endsWith(".other"))).toBe(true);
  });

  it("A4b2 a condition NO route can carry (and a kind some routes speak of) offers nothing: a route must cover at least one stated condition", () => {
    const terms = { kind: ["company", "business"], conditions: [{ name: "flibbertigibbet", synonyms: ["zorp"] }] };
    expect(routeOffersFor(catalog, NOT_ADMIN, { platform: "google", capability: "google.serp.maps" }, terms)).toEqual([]);
  });

  it("A2 counter: the model keeps the current route → the map path goes on exactly as on main (its tool choice is asked next), nothing is handed over, the log says so", async () => {
    const w = world({ terms: TERMS_COMPANIES, route: CURRENT });
    const r = await planWithLlm({ words: [REQUEST], request: REQUEST }, w.deps);
    expect(r.kind === "cannot" && r.detail === "handed_over").toBe(false);
    expect(w.seen.map((s) => s.tool).slice(0, 4)).toEqual(["request_plan", "route_terms", "route_check", "tool_choice"]);
    expect(routeLines(w.logs)).toEqual(["llm_planner_route step=companies from=google.serp.maps offers=3 choice=current"]);
  });

  it("A3 no usable answer → the step stays as it was, never an exception: no terms (null, wrong shape, no conditions, non-English) → `terms=none`; an unusable route answer (null, unknown label, a label that was not offered) → `choice=none`", async () => {
    for (const terms of ["none", "x", {}, { kind: ["company"], conditions: [] }, { kind: ["شركة"], conditions: [{ name: "industry", synonyms: [] }] }] as const) {
      const w = world({ terms: terms as never, route: OFFERED });
      const r = await planWithLlm({ words: [REQUEST], request: REQUEST }, w.deps);
      expect(r.kind === "cannot" && r.detail === "handed_over").toBe(false);
      expect(routeLines(w.logs)).toEqual(["llm_planner_route step=companies from=google.serp.maps terms=none"]);
      expect(w.seen.some((s) => s.tool === "route_check")).toBe(false);
    }
    for (const route of ["none", { choice: "Z" }, "x", {}, { ...OFFERED, choice: "D" }] as const) {
      const w = world({ terms: TERMS_COMPANIES, route: route as never });
      const r = await planWithLlm({ words: [REQUEST], request: REQUEST }, w.deps);
      expect(r.kind === "cannot" && r.detail === "handed_over").toBe(false);
      expect(routeLines(w.logs)).toEqual(["llm_planner_route step=companies from=google.serp.maps offers=3 choice=none"]);
    }
  });

  it("A4 the model sees the current route and the offered routes by what each can filter on and carry, from the catalog, as «current / A / B / C»: no tool id, no catalog key, no provider field", async () => {
    const w = world({ terms: TERMS_COMPANIES, route: CURRENT });
    await planWithLlm({ words: [REQUEST], request: REQUEST }, w.deps);
    const user = w.seen.find((s) => s.tool === "route_check")!.user;
    expect(user).toContain("current_route:");
    expect(user).toContain("route A:");
    expect(user).toContain("route C:");
    expect(user).toContain(REQUEST);
    expect(user).not.toMatch(/"id"\s*:/);
    expect(user).not.toMatch(/"(?:platform|capability|provider)"\s*:/);
    expect(user).not.toMatch(/google\.serp|companies\.search|[a-z]+\.[a-z]+\.search/);
    const providers = new Set(catalog.endpoints.map((e) => e.provider).filter((p) => p.length >= 6));
    for (const p of providers) expect(user.toLowerCase().includes(`${p.toLowerCase()}.`)).toBe(false);
    const a = JSON.parse(user.split("route A:\n")[1].split("\n\nroute B:")[0]);
    expect(a.filter_inputs.length).toBeGreaterThan(3);
  });

  it("A4b nothing qualifies → nothing is offered, no second call, the step is untouched (= main): terms naming a kind no route speaks of", async () => {
    const w = world({ terms: { kind: ["xyzzy"], conditions: [{ name: "industry", synonyms: [] }] }, route: OFFERED });
    const r = await planWithLlm({ words: [REQUEST], request: REQUEST }, w.deps);
    expect(r.kind === "cannot" && r.detail === "handed_over").toBe(false);
    expect(routeLines(w.logs)).toEqual(["llm_planner_route step=companies from=google.serp.maps offers=0"]);
    expect(w.seen.map((s) => s.tool).slice(0, 3)).toEqual(["request_plan", "route_terms", "tool_choice"]);
  });

  it("A4c THE DERIVATION ITSELF (D-0348): a catalog whose route and input keys are RENAMED still yields the offer — nothing in the code names a platform, a capability or an input", () => {
    const renamed = { ...catalog, endpoints: catalog.endpoints.map((e) => e.capability === "companies.search"
      ? { ...e, platform: "firms", capability: "firms.lookup", inputs: e.inputs.map((i) => (i.name.toLowerCase() === "industry" ? { ...i, name: "sector" } : i)) }
      : e) } as typeof catalog;
    const offers = routeOffersFor(renamed, NOT_ADMIN, { platform: "google", capability: "google.serp.maps" }, TERMS_COMPANIES);
    expect(offers[0]).toEqual({ platform: "firms", capability: "firms.lookup" });
    expect(routeOffersFor(catalog, NOT_ADMIN, { platform: "google", capability: "google.serp.maps" }, TERMS_COMPANIES)[0].platform).toBe("companies");
  });

  it("A4d the route code names no platform, capability or provider (a scan of the file without its comments)", () => {
    const src = readFileSync(new URL("../agent/src/llmPlanner/routeCheck.ts", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "").replace(/^import .*$/gm, "");
    const names = new Set([...catalog.endpoints.flatMap((e) => [e.platform, String(e.capability ?? "")]), ...catalog.endpoints.map((e) => e.provider)].filter((n) => n.length >= 4 && n !== "other"));
    const literals = [...src.matchAll(/["'`]([^"'`\n]{3,60})["'`]/g)].map((m) => m[1].toLowerCase());
    for (const lit of literals) for (const n of names) expect(lit.split(/[^a-z0-9]+/).includes(n.toLowerCase()), `literal «${lit}» names «${n}»`).toBe(false);
    expect(wordsOf("employeeCount_range")).toEqual(["employee", "count", "range"]);
  });

  it("A4e counter-cases + FX1 tie rule (D-0356): tied coverage (industry + location == type + location + country on r1-understanding-maps) offers companies.search; places with no company kind give 0 offers; jobs/social-posts never offer companies or people unless kind matches", async () => {
    // FX1 tie pin using real r1-understanding-maps.json fixture: map inputs include type/location/country, so industry+location ties 2==2 and companies route MUST still be offered
    const tiedTerms = { kind: ["company", "business"], conditions: [{ name: "industry", synonyms: ["type", "sector"] }, { name: "location", synonyms: ["country", "city"] }] };
    const tiedOffers = routeOffersFor(catalog, NOT_ADMIN, { platform: "google", capability: "google.serp.maps" }, tiedTerms);
    expect(tiedOffers[0]).toEqual({ platform: "companies", capability: "companies.search" });
    const wTie = world({ understanding: MAPS_UNDERSTANDING, terms: tiedTerms, route: OFFERED });
    const rTie = await planWithLlm({ words: [REQUEST], request: REQUEST }, wTie.deps);
    expect(rTie).toMatchObject({ kind: "cannot", detail: "handed_over" });
    expect((rTie as any).understanding.steps[0].capability).toBe("companies.search");

    const places = { ...MAPS_UNDERSTANDING, steps: [{ ...MAPS_UNDERSTANDING.steps[0], title_ar: "المطاعم", topic: "مطاعم في المعادي", search_terms: ["مطاعم المعادي"] }] };
    const w = world({ understanding: places, terms: TERMS_PLACES, route: OFFERED });
    const r = await planWithLlm({ words: ["مطاعم في المعادي"], request: "مطاعم في المعادي" }, w.deps);
    expect(r.kind === "cannot" && r.detail === "handed_over").toBe(false);
    const placeOffers = routeOffersFor(catalog, NOT_ADMIN, { platform: "google", capability: "google.serp.maps" }, TERMS_PLACES);
    expect(placeOffers).toEqual([]);
    expect(routeLines(w.logs)[0]).toBe("llm_planner_route step=companies from=google.serp.maps offers=0");
    expect(w.seen.some((s) => s.tool === "route_check")).toBe(false);

    // Jobs counter (S-2): «عايز ١٠ وظائف مطورين في القاهرة» on linkedin.search.jobs — never offers companies.search; a vacancy-only kind never matches people either
    const jobsStep = { ...MAPS_UNDERSTANDING, steps: [{ ...MAPS_UNDERSTANDING.steps[0], key: "jobs", platform: "linkedin", capability: "linkedin.search.jobs", title_ar: "وظائف مطورين", topic: "وظائف مطورين في القاهرة", search_terms: ["وظائف مطور"] }] };
    const jobsTerms = { kind: ["job", "vacancy"], conditions: [{ name: "location", synonyms: ["city"] }] };
    const jobsOffers = routeOffersFor(catalog, NOT_ADMIN, { platform: "linkedin", capability: "linkedin.search.jobs" }, jobsTerms);
    expect(jobsOffers.every((o) => o.capability !== "companies.search")).toBe(true);
    expect(routeOffersFor(catalog, NOT_ADMIN, { platform: "linkedin", capability: "linkedin.search.jobs" }, { kind: ["position", "hiring"], conditions: [{ name: "location", synonyms: ["city"] }] }).every((o) => o.platform !== "companies" && o.platform !== "people")).toBe(true);
    const wJobs = world({ understanding: jobsStep, terms: jobsTerms, route: CURRENT });
    const rJobs = await planWithLlm({ words: ["عايز ١٠ وظائف مطورين في القاهرة"], request: "عايز ١٠ وظائف مطورين في القاهرة" }, wJobs.deps);
    expect(rJobs.kind === "cannot" && rJobs.detail === "handed_over").toBe(false);
    expect((rJobs as any).understanding?.steps?.[0]?.platform ?? "linkedin").not.toBe("companies");

    // Social-posts counter (S-2): «عايز آخر ١٠ منشورات عن الطاقة الشمسية» on facebook.search.posts
    const socialStep = { ...MAPS_UNDERSTANDING, steps: [{ ...MAPS_UNDERSTANDING.steps[0], key: "posts", platform: "facebook", capability: "facebook.search.posts", title_ar: "منشورات الطاقة الشمسية", topic: "الطاقة الشمسية", search_terms: ["الطاقة الشمسية"], country: null }] };
    const socialTerms = { kind: ["post", "update"], conditions: [{ name: "topic", synonyms: ["keyword"] }] };
    const socialOffers = routeOffersFor(catalog, NOT_ADMIN, { platform: "facebook", capability: "facebook.search.posts" }, socialTerms);
    expect(socialOffers.every((o) => o.platform !== "companies" && !o.capability.includes("people"))).toBe(true);
    const wSocial = world({ understanding: socialStep, terms: socialTerms, route: CURRENT });
    const rSocial = await planWithLlm({ words: ["عايز آخر ١٠ منشورات عن الطاقة الشمسية"], request: "عايز آخر ١٠ منشورات عن الطاقة الشمسية" }, wSocial.deps);
    expect(rSocial.kind === "cannot" && rSocial.detail === "handed_over").toBe(false);
  });

  it("A5 gate: the route is NOT asked when the step has a named source, when the request has several steps, when the people of the companies are asked, or when the step is already on the company platform", async () => {
    const base = JSON.parse(JSON.stringify(MAPS_UNDERSTANDING));
    const withSource = { ...base, steps: [{ ...base.steps[0], source: { kind: "account", value: "alnokhba" } }] };
    const two = { ...base, steps: [base.steps[0], { ...base.steps[0], key: "second", title_ar: "ثاني" }] };
    const people = { ...base, people_of_companies: { ...base.people_of_companies, asked: true, title_ar: "المديرين", per_company: 1, per_company_text: "مدير من كل شركة", contact_kinds: [] } };
    const companies = { ...base, steps: [{ ...base.steps[0], platform: "companies", capability: "companies.search" }] };
    for (const understanding of [withSource, two, people, companies]) {
      const w = world({ understanding, terms: TERMS_COMPANIES, route: OFFERED });
      await planWithLlm({ words: [REQUEST], request: REQUEST }, w.deps).catch(() => undefined);
      expect(w.seen.some((s) => s.tool === "route_terms" || s.tool === "route_check")).toBe(false);
    }
  });

  it("A5b the people-of-companies gate stands on its own (a caller whose `accept` would plan it): people asked → the route is not asked", async () => {
    const base = JSON.parse(JSON.stringify(MAPS_UNDERSTANDING));
    const people = { ...base, people_of_companies: { ...base.people_of_companies, asked: true, title_ar: "المديرين", per_company: 1, per_company_text: "مدير من كل شركة", contact_kinds: [] } };
    const w = world({ understanding: people, terms: TERMS_COMPANIES, route: OFFERED });
    w.deps.accept = () => true;
    await planWithLlm({ words: [REQUEST], request: REQUEST }, w.deps).catch(() => undefined);
    expect(w.seen.some((s) => s.tool === "route_terms")).toBe(false);
  });

  it("A9 an answer to a question about what the search found (accepts_available) is never re-routed (the first turn's route stands)", async () => {
    const w = world({ understanding: { ...JSON.parse(JSON.stringify(MAPS_UNDERSTANDING)), accepts_available: true }, terms: TERMS_COMPANIES, route: OFFERED });
    await planWithLlm({ words: [REQUEST], request: REQUEST }, w.deps).catch(() => undefined);
    expect(w.seen.some((s) => s.tool === "route_terms")).toBe(false);
  });

  it("A6: planner deps without `accept` (the caller has no company path) never ask the route", async () => {
    const w = world({ terms: TERMS_COMPANIES, route: OFFERED });
    delete (w.deps as { accept?: unknown }).accept;
    await planWithLlm({ words: [REQUEST], request: REQUEST }, w.deps).catch(() => undefined);
    expect(w.seen.some((s) => s.tool === "route_terms")).toBe(false);
  });

  it("A7: the model's rewritten sentence is used only when it is customer-safe; a rewrite that is not drops the old assumption lines (they may name the map) and the audit's «model lines» count follows", async () => {
    const bad = { ...OFFERED, understanding_ar: "نجمع من Google Maps", assumptions_ar: ["نستخدم Google Maps"] };
    const w = world({ terms: TERMS_COMPANIES, route: bad });
    const r = await planWithLlm({ words: [REQUEST], request: REQUEST }, w.deps);
    const u = (r as any).understanding;
    expect(u.understanding_ar).toBe(MAPS_UNDERSTANDING.understanding_ar);
    expect(u.assumptions_ar).toEqual([]);
    expect(u.modelAssumptionsN).toBe(0);
  });

  it("A8: both route calls are paid inside the planning cost (0.01 + 0.002 + 0.004)", async () => {
    const w = world({ terms: TERMS_COMPANIES, route: OFFERED });
    const r = await planWithLlm({ words: [REQUEST], request: REQUEST }, w.deps);
    expect(r.costUsd).toBeCloseTo(0.016, 6);
  });
});

// ───────────────────────────────────────────────────────────── CARD AUDIT ─────────────────────────────────────────────────────────────
import { applyAudit, backingOf, checkAudit, FALLBACK_HEADLINE_AR, FALLBACK_STAGE_TITLE_AR, hasNumberToken, NOT_SURE_AR, notSureLineAr, OUTAGE_LINE_AR, saidOfMission, withCardAudit, withoutModelClaims, writesAllLimits, type Checked, type RangeCondition } from "../agent/src/cardAudit";
import { checkCustomerText } from "../src/lib/agentMission/text";
import type { PricedPlan } from "../src/lib/agentMission/plan";

import { COLS, OP1_ASSUMPTIONS, OP1_PARAMS, OP1_SUMMARY, SIZE, SIZE_QUOTE, SIZE_REQUEST, planOf } from "./helpers/routeCardFixtures";
const SAID = [SIZE_REQUEST];
const answerOf = (conditions: unknown[], claim_lines: number[]) => ({ conditions, claim_lines });
const raw = (c: RangeCondition) => ({ quote: c.quote, column: c.column, kind: c.kind, min: c.min ?? 0, max: c.max ?? 0 });
const checkedOf = (conditions: RangeCondition[], claimLines: number[]): Checked => ({ conditions, claimLines });

describe("CARD AUDIT — a numeric condition is stated as applied only when the plan backs it", () => {
  it("B1 (the live failure, real card): the source ignored the headcount filter (sample 15, 22, 29) → the claim line leaves the card, the honest line is added, the other assumption stays", () => {
    const plan = planOf();
    expect(backingOf(SIZE, plan.stages)).toEqual({ backed: false, why: "sample_violates" });
    const out = applyAudit(plan, checkedOf([SIZE], [2]));
    expect(out.plan.assumptions_ar).toEqual([OP1_ASSUMPTIONS[0]]);
    expect(out.plan.notes_ar).toEqual(["شرط «من ٥١ لـ٢٠٠ موظف»: مش متأكدين منه ولا نقدر نضمنه."]);
    expect(checkCustomerText(out.plan.notes_ar![0], { maxChars: 200 }).issues).toEqual([]);
    expect(out.dropped).toBe(1);
  });

  it("B2 a SENT filter the source honoured (sample rows inside the range) → backed, the card is unchanged", () => {
    const plan = planOf({ employees: [57, 64, 120] });
    expect(backingOf(SIZE, plan.stages)).toEqual({ backed: true, how: "sent" });
    expect(applyAudit(plan, checkedOf([SIZE], [2])).plan).toBe(plan);
  });

  it("B3 a CODE filter on the column, proven on the sample → backed; the same code with a sample outside the range → not backed", () => {
    const code = "return inputs.call_0001.items.filter(r => r.employees >= 51 && r.employees <= 200).map(r => ({ id: String(r.company_id), employees: r.employees }));";
    const params = { account: { location: { include: ["Egypt"] } } };
    expect(backingOf(SIZE, planOf({ params, mapCode: code, employees: [57, 64] }).stages)).toEqual({ backed: true, how: "code" });
    expect(backingOf(SIZE, planOf({ params, mapCode: code, employees: [57, 22] }).stages)).toEqual({ backed: false, why: "sample_violates" });
    expect(backingOf(SIZE, planOf({ params, mapCode: code, employees: ["n/a", null] }).stages)).toEqual({ backed: false, why: "unproven_code" });
  });

  it("B4 counters: nothing sends or filters the numbers → not backed even when the sample happens to be inside; a sent filter on a column the sample does not carry is backed (nothing contradicts it)", () => {
    const noMechanism = planOf({ params: { account: { location: { include: ["Egypt"] } }, page: 0, size: 1 }, employees: [57, 64] });
    expect(backingOf(SIZE, noMechanism.stages)).toEqual({ backed: false, why: "no_mechanism" });
    const noColumn = planOf({ columns: COLS.filter((c) => c.key !== "employees"), employees: [undefined, undefined] });
    expect(backingOf({ ...SIZE, column: "" }, noColumn.stages)).toEqual({ backed: true, how: "sent" });
  });

  it("B5 a range written as text («51-200», «11-50», «10-100»): inside backs, outside contradicts, an overlap says nothing", () => {
    expect(backingOf(SIZE, planOf({ employees: ["51-200", "100-150"] }).stages)).toEqual({ backed: true, how: "sent" });
    expect(backingOf(SIZE, planOf({ employees: ["51-200", "11-50"] }).stages)).toEqual({ backed: false, why: "sample_violates" });
    expect(backingOf(SIZE, planOf({ employees: ["10-100", "51-200"] }).stages)).toEqual({ backed: true, how: "sent" });
  });

  it("B6 one-sided conditions: «at_least» needs its number sent; the other limit is ignored", () => {
    const atLeast: RangeCondition = { quote: "أكتر من ٥٠ موظف", column: "employees", kind: "at_least", min: 50, max: null };
    const sent = planOf({ params: { employee_count: { min: 50 } }, employees: [80, 400] });
    expect(backingOf(atLeast, sent.stages)).toEqual({ backed: true, how: "sent" });
    expect(backingOf(atLeast, planOf({ params: { employee_count: { min: 50 } }, employees: [80, 12] }).stages)).toEqual({ backed: false, why: "sample_violates" });
  });

  it("B7 the answer is checked: a quote that is not the customer's words, a limit the quote does not write, a bad kind, an unknown column, an unreal line number", () => {
    const cols = new Set(["employees"]);
    const ok = checkAudit(answerOf([raw(SIZE)], [2]), SAID, 4, cols)!;
    expect(ok.conditions).toEqual([SIZE]);
    expect(checkAudit(answerOf([{ ...raw(SIZE), quote: "من عشرة لمية موظف" }], []), SAID, 4, cols)!.conditions).toEqual([]);
    expect(checkAudit(answerOf([{ ...raw(SIZE), quote: "بين ٥١ و٢٠٠ موظف" }], []), SAID, 4, cols)!.conditions).toEqual([{ ...SIZE, quote: "", matched: false }]); // FX3: valid limits kept as unmatched (not discarded silently)
    expect(checkAudit(answerOf([{ ...raw(SIZE), max: 300 }], []), SAID, 4, cols)!.conditions).toEqual([]);
    expect(checkAudit(answerOf([{ ...raw(SIZE), kind: "around" }], []), SAID, 4, cols)!.conditions).toEqual([]);
    expect(checkAudit(answerOf([{ ...raw(SIZE), column: "revenue" }], [9, -1, 1.5, 2, 2]), SAID, 4, cols)).toEqual({ conditions: [{ ...SIZE, column: "" }], claimLines: [2] });
    expect(checkAudit("x", SAID, 4, cols)).toBeNull();
    expect(checkAudit({ conditions: "x", claim_lines: [] }, SAID, 4, cols)).toBeNull();
  });

  it("B8 the number tokens are whole numbers: 51 is not found in 151 or 5.1", () => {
    expect(hasNumberToken('{"min":51}', 51)).toBe(true);
    expect(hasNumberToken('{"size":"51-200"}', 200)).toBe(true);
    expect(hasNumberToken('{"min":151}', 51)).toBe(false);
    expect(hasNumberToken('{"v":5.1}', 51)).toBe(false);
    expect(hasNumberToken("٥١", 51)).toBe(true);
  });

  it("B9 a headline that claims is replaced by the stage titles; a plan with no unbacked condition is never touched", () => {
    const plan = planOf({ summary: "قائمة بالشركات خارج النطاق مستبعدة" });
    expect(applyAudit(plan, checkedOf([SIZE], [0])).plan.summary_ar).toBe("قائمة شركات البرمجيات في مصر.");
    const fine = planOf({ employees: [57] });
    expect(applyAudit(fine, checkedOf([SIZE], [0, 1, 2])).plan).toBe(fine);
    expect(applyAudit(plan, checkedOf([], [0, 1, 2])).plan).toBe(plan);
  });

  const modelOf = (answers: unknown[], seen: string[] = []): PlannerModel => { let i = 0; return async ({ user }) => { seen.push(user); const a = answers[Math.min(i, answers.length - 1)]; i += 1; return a === "throw" ? (() => { throw new Error("x"); })() : a === null ? null : { input: a, costUsd: 0.004 }; }; };

  it("B10 the whole audit: one model call (the card lines are numbered for it), the live card is fixed, its cost is returned", async () => {
    const seen: string[] = [];
    const run = await withCardAudit({ plan: planOf(), said: SAID, catalog, model: modelOf([answerOf([raw(SIZE)], [2])], seen) });
    expect(run).toMatchObject({ outcome: "fixed", unbacked: 1, costUsd: 0.004 });
    expect(run.plan.assumptions_ar).toEqual([OP1_ASSUMPTIONS[0]]);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toContain(`2: ${OP1_ASSUMPTIONS[1]}`);
    expect(seen[0]).toContain(SIZE_REQUEST);
  });

  it("B11 the plain request (no condition): nothing changes", async () => {
    const plan = planOf({ params: { account: { location: { include: ["Egypt"] } } } });
    const run = await withCardAudit({ plan, said: ["عايز ٢٥ شركة برمجيات في مصر"], catalog, model: modelOf([answerOf([], [])]) });
    expect(run).toMatchObject({ outcome: "clean", unbacked: 0 });
    expect(run.plan).toBe(plan);
  });

  it("B12 one retry on an unusable answer; two unusable answers (or a throw) = OUTAGE: NEVER fail open (D-0348 R5) — the model's assumption lines leave, code's own lines stay, the generic honest line is added, both calls paid", async () => {
    const retry = await withCardAudit({ plan: planOf(), said: SAID, catalog, model: modelOf([null, answerOf([raw(SIZE)], [2])]) });
    expect(retry).toMatchObject({ outcome: "fixed", costUsd: 0.004 });
    const CODE_LINE = "هذه الأرقام تقديرية قبل الفحص، وتدفع فقط مقابل ما يُسلَّم فعلًا.";
    for (const answers of [[null, null], ["x", "x"], ["throw", "throw"]]) {
      const seen: string[] = [];
      const run = await withCardAudit({ plan: planOf({ code: [CODE_LINE], notes: ["ملاحظة"] }), said: SAID, catalog, model: modelOf(answers, seen) });
      expect(run.outcome).toBe("unverified");
      expect(run.plan.assumptions_ar).toEqual([CODE_LINE]);
      expect((run.plan.assumptions_ar ?? []).some((l) => l.includes("تُستبعد"))).toBe(false);
      expect(run.plan.notes_ar).toEqual(["ملاحظة", OUTAGE_LINE_AR]);
      expect(run.plan.summary_ar).toBe(OP1_SUMMARY);
      expect(seen).toHaveLength(2);
      expect(run.costUsd).toBe(answers[0] === "x" ? 0.008 : 0);
    }
  });

  it("B12b the outage line passes the customer-text check; a plan with no model lines tagged loses nothing; the line is added once; exact approved outage wording (L1)", async () => {
    expect(OUTAGE_LINE_AR).toBe("شروط الأرقام في طلبك: مش متأكدين منها ولا نقدر نضمنها.");
    expect(checkCustomerText(OUTAGE_LINE_AR, { maxChars: 200 }).issues).toEqual([]);
    const untagged = { ...planOf(), model_assumptions_ar: undefined } as PricedPlan;
    const run = await withCardAudit({ plan: untagged, said: SAID, catalog, model: modelOf([null, null]) });
    expect(run.plan.assumptions_ar).toEqual(untagged.assumptions_ar);
    expect(run.plan.notes_ar).toEqual(["شروط الأرقام في طلبك: مش متأكدين منها ولا نقدر نضمنها."]);
  });

  it("B14 THE APPROVED HONEST LINE, exact text (Designer, Approach A): one line per unconfirmed numeric condition; two conditions = two separate lines", () => {
    const REV: RangeCondition = { quote: "إيراداتها بين ١٠ و٥٠ مليون", column: "revenue", kind: "between", min: 10, max: 50 };
    const plan = planOf({ code: [], notes: [] });
    const one = applyAudit(plan, checkedOf([SIZE], [2])).plan;
    expect(NOT_SURE_AR).toBe("مش متأكدين منه ولا نقدر نضمنه");
    expect(one.notes_ar).toEqual(["شرط «من ٥١ لـ٢٠٠ موظف»: مش متأكدين منه ولا نقدر نضمنه."]);
    const two = applyAudit(plan, checkedOf([SIZE, REV], [2])).plan;
    expect(two.notes_ar).toEqual(["شرط «من ٥١ لـ٢٠٠ موظف»: مش متأكدين منه ولا نقدر نضمنه.", "شرط «إيراداتها بين ١٠ و٥٠ مليون»: مش متأكدين منه ولا نقدر نضمنه."]);
    for (const l of two.notes_ar!) expect(checkCustomerText(l, { maxChars: 200 }).issues).toEqual([]);
  });

  it("B13 scope: a plan without a delivered company stage, or no model wired → skipped, the model is never called", async () => {
    const seen: string[] = [];
    const maps = planOf({ endpoint: [...catalog.endpoints].find((e) => e.platform === "google")!.id });
    expect((await withCardAudit({ plan: maps, said: SAID, catalog, model: modelOf([answerOf([], [])], seen) })).outcome).toBe("skipped");
    expect((await withCardAudit({ plan: planOf(), said: SAID, catalog, model: undefined })).outcome).toBe("skipped");
    expect(seen).toHaveLength(0);
  });

  it("B15 (D-0351 S-5 + S5c): pagination size/offset/limit and catalog-specific paging inputs NEVER count as backing a claim (including through applyAudit)", () => {
    const atLeast10: RangeCondition = { quote: "أكثر من ١٠ موظفين", column: "", kind: "at_least", min: 10, max: null };
    expect(backingOf(atLeast10, planOf({ params: { account: { industry: { include: ["x"] } }, page: 0, size: 10 } }).stages, catalog)).toEqual({ backed: false, why: "no_mechanism" });
    const between5_25: RangeCondition = { quote: "من ٥ لـ٢٥ موظف", column: "employees", kind: "between", min: 5, max: 25 };
    expect(backingOf(between5_25, planOf({ employees: [10, 12, 14], params: { size: 25, page: 5, limit: 25, offset: 5 } }).stages, catalog)).toEqual({ backed: false, why: "no_mechanism" });
    // S5c: wiza.companies.search has catalog pagination key «page_token» (not in DEFAULT_PAGINATION_KEYS) — applyAudit must pass catalog to backingOf
    const atLeast25: RangeCondition = { quote: "أكثر من ٢٥ موظف", column: "employees", kind: "at_least", min: 25, max: null };
    const wizaPlan = planOf({ endpoint: "wiza.companies.search", employees: [30, 40, 50], params: { page_token: 25 } });
    const outWiza = applyAudit(wizaPlan, checkedOf([atLeast25], [2]), catalog);
    expect(outWiza.unbacked).toHaveLength(1);
    expect(outWiza.dropped).toBe(1);
    expect(outWiza.plan.notes_ar).toContain("شرط «أكثر من ٢٥ موظف»: مش متأكدين منه ولا نقدر نضمنه.");
  });

  it("B16 (D-0351 S-6/S6a/S4c & S-7 N4/N5/N8): only model-tagged lines can be dropped; code assumptions & notes stay intact; honest & outage lines deduplicate; claim index 0 neutralizes headline; assemblePlan tags only modelAssumptionsN", () => {
    // S-6 / S6a: PA2 code-written note in notes_ar AND code-written assumption in assumptions_ar are NEVER dropped even when claim_lines names them
    const codeNote = "العدد المتاح أقل من المطلوب.";
    const codeAssump = "هذه الأرقام تقديرية قبل الفحص، وتدفع فقط مقابل ما يُسلَّم فعلًا.";
    const pCode = planOf({ code: [codeAssump], notes: ["الأسعار تقديرية وقد تتغير حسب العدد الفعلي.", codeNote] });
    const linesCode = [pCode.summary_ar, ...pCode.assumptions_ar!, ...pCode.notes_ar!];
    const outCode = applyAudit(pCode, checkedOf([SIZE], [linesCode.indexOf(codeAssump), linesCode.indexOf(codeNote), 2]), catalog);
    expect(outCode.plan.notes_ar).toContain(codeNote);
    expect(outCode.plan.assumptions_ar).toEqual([OP1_ASSUMPTIONS[0], codeAssump]);

    // S-7 N4: duplicate honest line prevented when notes_ar already has it
    const honest = notSureLineAr(SIZE.quote);
    const pDupHonest = planOf({ notes: [honest] });
    const outDupHonest = applyAudit(pDupHonest, checkedOf([SIZE], [2]), catalog);
    expect((outDupHonest.plan.notes_ar ?? []).filter((l) => l === honest)).toHaveLength(1);

    // S-7 N5: duplicate OUTAGE_LINE_AR prevented on repeated withoutModelClaims
    const once = withoutModelClaims(planOf());
    const twice = withoutModelClaims(once);
    expect((twice.notes_ar ?? []).filter((l) => l === OUTAGE_LINE_AR)).toHaveLength(1);

    // S-7 N8: claim index 0 replaces headline via neutralSummaryAr, and a model-tagged line in notes_ar at 1 + nA + i IS dropped
    const pHeadAndModelNote = planOf({ summary: "قائمة بالشركات خارج النطاق مستبعدة", notes: [OP1_ASSUMPTIONS[1], codeNote] });
    const nIdx = 1 + pHeadAndModelNote.assumptions_ar!.length;
    const outN8 = applyAudit(pHeadAndModelNote, checkedOf([SIZE], [0, nIdx]), catalog);
    expect(outN8.plan.summary_ar).toBe("قائمة شركات البرمجيات في مصر.");
    expect(outN8.plan.notes_ar).toContain(codeNote);
    expect(outN8.plan.notes_ar).not.toContain(OP1_ASSUMPTIONS[1]);

    // S4c: assemblePlan tags only first modelAssumptionsN lines as model_assumptions_ar; code-appended lines survive outage
    const step = { key: "companies", title_ar: "شركات البرمجيات", platform: "companies", capability: "companies.search", parent: "", deliver: true, count: { total: 2, all: false }, search_terms: ["برمجيات"] };
    const built = [{ step: { ...step, parent: null, source: null }, option: { endpoint: { id: "anyapi.dummy", inputs: [], pagination: [] } as any, params: {}, cursor: "cursor", parent: null, more: [], notCarried: [] }, mapCode: "return []", columns: [{ key: "id", title_ar: "ID" }], carryKeys: [], sampleRows: [], rowsPerPage: 2, callIds: [], hasMore: true }];
    const assembled = assemblePlan({ decision: "plan", understanding_ar: "شركات برمجيات في مصر", assumptions_ar: ["الهدف في مصر", codeAssump], modelAssumptionsN: 1, steps: [{ ...step, parent: null, source: null }] } as any, built as any, []);
    expect(assembled.assumptions_ar).toEqual(["الهدف في مصر", codeAssump]);
    expect(assembled.model_assumptions_ar).toEqual(["الهدف في مصر"]);
    expect(withoutModelClaims(assembled).assumptions_ar).toEqual([codeAssump]);
  });

  it("B17 (D-0356 FX2): verbatim Designer fallback constants + limit-writing backstop drops model headline/assumptions/deliver-titles when claim_lines omits them, never touches code or count lines or backed conditions (pins a–e)", () => {
    // Verbatim Designer strings (D-0356)
    expect(FALLBACK_HEADLINE_AR).toBe("قائمة بالشركات المطلوبة وبياناتها المتاحة.");
    expect(FALLBACK_STAGE_TITLE_AR).toBe("شركات وبياناتها المتاحة");
    expect(checkCustomerText(FALLBACK_HEADLINE_AR, { maxChars: 200 }).issues).toEqual([]);
    expect(checkCustomerText(FALLBACK_STAGE_TITLE_AR, { maxChars: 200 }).issues).toEqual([]);

    // Pin (a): summary writes 51 & 200, claim_lines=[], clean stage title -> neutralSummaryAr from stage title
    const pA = planOf({ summary: "قائمة شركات البرمجيات المصرية من ٥١ لـ٢٠٠ موظف." });
    const outA = applyAudit(pA, checkedOf([SIZE], []), catalog);
    expect(outA.plan.summary_ar).toBe("قائمة شركات البرمجيات في مصر.");
    expect(outA.plan.stages[0].title_ar).toBe("شركات البرمجيات في مصر");

    // Pin (b) & CTO unapplied size condition test: deliver stage title ALSO writes 51 & 200 -> Designer headline + stage title verbatim, no digits and no condition text
    const pBBase = planOf({ summary: "قائمة شركات البرمجيات المصرية من ٥١ لـ٢٠٠ موظف." });
    const pB = { ...pBBase, stages: pBBase.stages.map((s) => ({ ...s, title_ar: "شركات برمجيات من ٥١ لـ٢٠٠ موظف" })) };
    const outB = applyAudit(pB, checkedOf([SIZE], []), catalog);
    expect(outB.plan.summary_ar).toBe("قائمة بالشركات المطلوبة وبياناتها المتاحة.");
    expect(outB.plan.stages[0].title_ar).toBe("شركات وبياناتها المتاحة");
    expect(outB.plan.summary_ar).not.toMatch(/[0-9٠-٩]|51|200|٥١|٢٠٠|موظف/);
    expect(outB.plan.stages[0].title_ar).not.toMatch(/[0-9٠-٩]|51|200|٥١|٢٠٠|موظف/);

    // Pin (c): model assumption line writes limits (and Arabic number-word condition), claim_lines=[] -> dropped by FX2 backstop
    const pC = { ...planOf({ assumptions: ["الهدف في مصر", "نجمع الشركات من ٥١ لـ٢٠٠ موظف فقط."] }), model_assumptions_ar: ["الهدف في مصر", "نجمع الشركات من ٥١ لـ٢٠٠ موظف فقط."] };
    const outC = applyAudit(pC, checkedOf([SIZE], []), catalog);
    expect(outC.plan.assumptions_ar).toEqual(["الهدف في مصر"]);
    const wordCond: RangeCondition = { quote: "أكثر من عشرة موظفين", column: "employees", kind: "at_least", min: 10, max: null };
    expect(writesAllLimits("الشركات أكبر من عشر موظفين", { ...wordCond, quote: "عشر موظفين" })).toBe(true);
    const pCWords = { ...planOf({ assumptions: ["نجمع شركات أكثر من عشرة موظفين فقط."] }), model_assumptions_ar: ["نجمع شركات أكثر من عشرة موظفين فقط."] };
    expect(applyAudit(pCWords, checkedOf([wordCond], []), catalog).plan.assumptions_ar).toBeUndefined();

    // Pin (d): code-written line writing 51 & 200, count line «هنجيب ٢٥ شركة», and partial-limit model line (writes only 200, not 51 & 200) are NEVER dropped
    const codeWithLimits = "هذه الخطة تعرض الطلب من ٥١ لـ٢٠٠ بدون خصم إضافي.";
    const countLine = "هنجيب ٢٥ شركة من المصدر.";
    const partialLine = "الحد الأعلى ٢٠٠ موظف فقط.";
    const pD = { ...planOf({ assumptions: [countLine, partialLine, codeWithLimits] }), model_assumptions_ar: [countLine, partialLine] };
    const outD = applyAudit(pD, checkedOf([SIZE], []), catalog);
    expect(outD.plan.assumptions_ar).toEqual([countLine, partialLine, codeWithLimits]);

    // Pin (e): backed condition -> headline, title, assumptions completely untouched
    const pBackedBase = planOf({ summary: "قائمة شركات البرمجيات المصرية من ٥١ لـ٢٠٠ موظف.", employees: [57, 64] });
    const pBacked = { ...pBackedBase, stages: pBackedBase.stages.map((s) => ({ ...s, title_ar: "شركات برمجيات من ٥١ لـ٢٠٠ موظف" })) };
    expect(applyAudit(pBacked, checkedOf([SIZE], [0, 2]), catalog).plan).toBe(pBacked);
  });

  it("B18 (D-0356 FX3): said uses customer messages only (never mission.request_text brief rewrite); unmatched valid condition quote is never silently discarded (pins f–h)", async () => {
    // Pin (f): saidOfMission ignores mission.request_text (brief summary) and uses stored customerWords (+ answer_text) only; empty when none exist
    expect(saidOfMission({ request_text: "شركات برمجيات عدد موظفيها من ٥١ إلى ٢٠٠ موظف", answer_text: null }, null)).toEqual([]);
    expect(saidOfMission({ request_text: "brief rewrite", answer_text: "  " }, { current: [] })).toEqual([]);
    expect(saidOfMission({ request_text: "brief rewrite", answer_text: "في مصر" }, { current: ["عايز شركات من ٥١ لـ٢٠٠ موظف"] })).toEqual(["عايز شركات من ٥١ لـ٢٠٠ موظف", "في مصر"]);

    // Pin (g): paraphrased quote not in said (and also said=[]) -> NOT discarded; model claims & limit-writing headline/title/assumptions dropped + OUTAGE_LINE_AR once (no paraphrase leaked)
    const paraphrase = "عدد موظفيها من ٥١ إلى ٢٠٠ موظف";
    const pBase = planOf({ summary: "قائمة شركات البرمجيات من ٥١ لـ٢٠٠ موظف.", assumptions: [OP1_ASSUMPTIONS[0], "نستبعد الشركات خارج ٥١ إلى ٢٠٠ موظف"] });
    const pTitle = { ...pBase, stages: pBase.stages.map((s) => ({ ...s, title_ar: "شركات برمجيات من ٥١ لـ٢٠٠ موظف" })) };
    const modelParaphrase = modelOf([{ conditions: [{ quote: paraphrase, column: "employees", kind: "between", min: 51, max: 200 }], claim_lines: [] }]);
    for (const saidInput of [[SIZE_REQUEST], []]) {
      const run = await withCardAudit({ plan: pTitle, said: saidInput, catalog, model: modelParaphrase });
      expect(run.outcome).toBe("fixed");
      expect(run.unbacked).toBe(1);
      expect(run.plan.summary_ar).toBe(FALLBACK_HEADLINE_AR);
      expect(run.plan.stages[0].title_ar).toBe(FALLBACK_STAGE_TITLE_AR);
      expect(run.plan.assumptions_ar).toEqual([OP1_ASSUMPTIONS[0]]);
      expect(run.plan.notes_ar).toEqual([OUTAGE_LINE_AR]);
      expect(run.plan.notes_ar!.join(" ")).not.toContain(paraphrase);
    }

    // Pin (h): backed condition with unmatched quote -> clean untouched; matched quote when unbacked -> emits notSureLineAr(quote)
    const backedRun = await withCardAudit({ plan: planOf({ employees: [57, 64] }), said: [], catalog, model: modelParaphrase });
    expect(backedRun).toMatchObject({ outcome: "clean", unbacked: 0 });
    const matchedRun = await withCardAudit({ plan: planOf(), said: [SIZE_REQUEST], catalog, model: modelOf([answerOf([raw(SIZE)], [2])]) });
    expect(matchedRun.plan.notes_ar).toEqual([notSureLineAr(SIZE.quote)]);
  });
});

// ───────────────────────────────────────────────────────── SYNTHETIC PROVIDER (evaluation only) ─────────────────────────────────────────────────────────
import { sizeRangeOf, syntheticTreg } from "../evals/live-intelligence/synthetic";

describe("the evaluation's synthetic company rows honour a size filter, or visibly ignore it", () => {
  // D-0371 C7: aiark now carries a reviewed size marker, so it honours ONLY its exact wire; the old key reading is pinned on an unmarked company source
  const employeesOf = (params: Record<string, unknown>, endpoint = "companyenrich.companies.search") => (syntheticTreg(endpoint, params) as { data: Array<{ employees: number }> }).data.map((r) => r.employees);
  it("Y1 a {range:{min,max}} the planner sent (the live shape) → every row inside it; a text range → inside; no size filter → the old spread", () => {
    expect(employeesOf(OP1_PARAMS).every((e) => e >= 51 && e <= 200)).toBe(true);
    expect(employeesOf({ filters: { company_size: { include: ["51-200"] } } }).every((e) => e >= 51 && e <= 200)).toBe(true);
    expect(employeesOf({ account: { location: { include: ["Egypt"] } } })).toEqual([15, 22, 29, 36, 43, 50, 57, 64, 71, 78]);
    // D-0371 C7 contract change: on the MARKED aiark the live wrong path is ignored (the old spread), its exact wire is honoured
    expect(employeesOf(OP1_PARAMS, "aiark.companies.search")).toEqual([15, 22, 29, 36, 43, 50, 57, 64, 71, 78]);
    expect(employeesOf({ account: { employeeSize: { type: "RANGE", range: [{ start: 51, end: 200 }] } }, page: 0, size: 1 }, "aiark.companies.search").every((e) => e >= 51 && e <= 200)).toBe(true);
  });
  it("Y2 LIVE_EVAL_SYNTHETIC_FILTERS=ignore → the rows ignore the filter, visibly (some outside the range)", () => {
    vi.stubEnv("LIVE_EVAL_SYNTHETIC_FILTERS", "ignore");
    try { expect(employeesOf(OP1_PARAMS).some((e) => e < 51)).toBe(true); } finally { vi.unstubAllEnvs(); }
  });
  it("Y3 the reader: nested shapes, a bare number is not a range, a page size named size is not a headcount", () => {
    expect(sizeRangeOf({ a: { employee_count: { range: { min: 11, max: 50 } } } })).toEqual([11, 50]);
    expect(sizeRangeOf({ size: 20, page: 0 })).toBeNull();
    expect(sizeRangeOf({ size: 1, page: 0, account: { employee_count: { range: { min: 51, max: 200 } } } })).toEqual([51, 200]);
  });
  it("Y4 (D-0351 S-8): an unrecognised size key logs visibly", () => {
    const seenKeys: string[] = [];
    expect(sizeRangeOf({ company_size_band: "mid" }, (k) => seenKeys.push(k))).toBeNull();
    expect(seenKeys).toEqual(["company_size_band"]);
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      sizeRangeOf({ min_employee_band: 50 });
      expect(warnSpy).toHaveBeenCalledWith("[syntheticTreg] unrecognised_size_key:min_employee_band");
    } finally {
      warnSpy.mockRestore();
    }
  });
});

// ─────────────────────────── D-0371 (DT-20261130-size-enforce): strict size mode — proof only by the exact marked wire (A1), the copy fails closed (G1) ───────────────────────────
import { sizeCardOf, type SizeCard } from "../agent/src/sizeEnforce";
import { declaredSizeInputOf } from "../src/lib/treg/catalog";

describe("D-0371 card proof: in strict size mode the size counts only with its exact marked wire on every recipe, and an unproven size fails the card copy closed", () => {
  const STORED = [{ key: "company_size", names: ["company_size", "employee_count_range"], values: [], unverified: true, said: SIZE_QUOTE, said_values: ["51 to 200"] }];
  const ARK_OK = { account: { location: { include: ["Egypt"] }, employeeSize: { type: "RANGE", range: [{ start: 51, end: 200 }] } }, page: 0, size: 1 };
  const cardFor = (plan: ReturnType<typeof planOf>, stored: unknown[] = STORED): SizeCard => sizeCardOf(stored as never, SAID, plan.stages, declaredSizeInputOf)!;
  const modelOf = (answers: unknown[]): PlannerModel => { let i = 0; return async () => { const a = answers[Math.min(i, answers.length - 1)]; i += 1; return a === null ? null : { input: a, costUsd: 0.004 }; }; };
  const HONEST = notSureLineAr(SIZE_QUOTE);
  const expectClosed = (plan: ReturnType<typeof planOf>) => {
    expect(plan.summary_ar).toBe(FALLBACK_HEADLINE_AR);
    expect(plan.summary_ar).not.toBe(OP1_SUMMARY);
    for (const line of OP1_ASSUMPTIONS) expect(plan.assumptions_ar ?? []).not.toContain(line);
    expect(plan.stages[0].title_ar).toBe(FALLBACK_STAGE_TITLE_AR);
    expect(plan.notes_ar).toContain(HONEST);
  };

  it("A1-1 the round-one probe: wrong path {account.employee_count 51–200} + in-range sample (57, 64, 120) → size_unproven; without the strict card the old reading is unchanged", () => {
    const plan = planOf({ employees: [57, 64, 120] });
    expect(backingOf(SIZE, plan.stages, catalog, cardFor(plan))).toEqual({ backed: false, why: "size_unproven" });
    expect(backingOf(SIZE, plan.stages, catalog)).toEqual({ backed: true, how: "sent" });
  });

  it("A1-2 strict mode switches the code mechanism off: numbers in the mapping code + an in-range sample → size_unproven", () => {
    const plan = planOf({ params: { account: {}, page: 0, size: 1 }, mapCode: "return rows.filter(r => r.employees >= 51 && r.employees <= 200)", employees: [57, 64] });
    expect(backingOf(SIZE, plan.stages)).toEqual({ backed: true, how: "code" });
    expect(backingOf(SIZE, plan.stages, catalog, cardFor(plan))).toEqual({ backed: false, why: "size_unproven" });
  });

  it("A1-3 proven wire: an in-range sample → sent; a sample row of 900 → sample_violates; a one-sided condition is never proven", () => {
    const ok = planOf({ params: ARK_OK, employees: [57, 64, 120] });
    expect(backingOf(SIZE, ok.stages, catalog, cardFor(ok))).toEqual({ backed: true, how: "sent" });
    const bad = planOf({ params: ARK_OK, employees: [57, 900] });
    expect(backingOf(SIZE, bad.stages, catalog, cardFor(bad))).toEqual({ backed: false, why: "sample_violates" });
    expect(backingOf({ ...SIZE, kind: "at_least", max: null }, ok.stages, catalog, cardFor(ok))).toEqual({ backed: false, why: "size_unproven" });
  });

  it("G1 valid-EMPTY audit (no condition, no claim line) on the number-free OP1 card → neutral headline and stage title, the model's OP1 lines gone, the honest line", async () => {
    const plan = planOf({ employees: [57, 64, 120] });
    const run = await withCardAudit({ plan, said: SAID, catalog, model: modelOf([answerOf([], [])]), size: cardFor(plan) });
    expect(run.outcome).toBe("fixed");
    expectClosed(run.plan);
  });

  it("G1 SKIPPED audit (no model) on the OP1 card → the same fail-closed copy", async () => {
    const plan = planOf({ employees: [57, 64, 120] });
    const run = await withCardAudit({ plan, said: SAID, catalog, model: undefined, size: cardFor(plan) });
    expectClosed(run.plan);
    // counter: no strict card → skipped, the card untouched (main)
    expect((await withCardAudit({ plan, said: SAID, catalog, model: undefined })).plan).toBe(plan);
  });

  it("G1 OUTAGE (the audit model fails twice) on the OP1 card → the same fail-closed copy, with the outage line too", async () => {
    const plan = planOf({ employees: [57, 64, 120] });
    const run = await withCardAudit({ plan, said: SAID, catalog, model: modelOf([null, null]), size: cardFor(plan) });
    expect(run.outcome).toBe("unverified");
    expectClosed(run.plan);
    expect(run.plan.notes_ar).toContain(OUTAGE_LINE_AR);
  });

  it("G1 the audit lists the size but names NO claim line → still fails closed (independent of claim-line indexes)", async () => {
    const plan = planOf({ employees: [57, 64, 120] });
    const run = await withCardAudit({ plan, said: SAID, catalog, model: modelOf([answerOf([raw(SIZE)], [])]), size: cardFor(plan) });
    expectClosed(run.plan);
  });

  it("A1-4 placeholder only (strict, no range) + skipped audit → fail closed with the generic honest line", async () => {
    const plan = planOf({ employees: [57, 64, 120] });
    const card = cardFor(plan, [{ key: "company_size", names: ["company_size"], values: [], unverified: true }]);
    expect(card.ask).toBeNull();
    const run = await withCardAudit({ plan, said: SAID, catalog, model: undefined, size: card });
    expect(run.plan.summary_ar).toBe(FALLBACK_HEADLINE_AR);
    expect(run.plan.notes_ar).toContain(OUTAGE_LINE_AR);
  });

  it("positive control: the exact wire on the recipe (proven) → today's copy in the valid-empty, the size-listed and the outage branches", async () => {
    const plan = planOf({ params: ARK_OK, employees: [57, 64, 120] });
    const card = cardFor(plan);
    expect(card.proofOf(51, 200)).toBe(true);
    expect((await withCardAudit({ plan, said: SAID, catalog, model: modelOf([answerOf([], [])]), size: card })).plan).toBe(plan);
    const listed = await withCardAudit({ plan, said: SAID, catalog, model: modelOf([answerOf([raw(SIZE)], [2])]), size: card });
    expect(listed.outcome).toBe("clean");
    expect(listed.plan.summary_ar).toBe(OP1_SUMMARY);
    expect(listed.plan.assumptions_ar).toEqual(OP1_ASSUMPTIONS);
    const outage = await withCardAudit({ plan, said: SAID, catalog, model: modelOf([null, null]), size: card });
    expect(outage.plan).toEqual(withoutModelClaims(plan));
  });

  // ── D-0371 FIX-1 F1 (Gate 2 r1 P0-1): the measured page, read at the headcount cell the marker declares (catalog metadata), can contradict a proven wire, on every audit outcome ──
  const pageOf = (cells: unknown[]) => ({ content: cells.map((e, i) => ({ id: `c${i}`, name: `n${i}`, ...(e === undefined ? {} : { employee_count: e }) })) });
  const pagedCard = (plan: ReturnType<typeof planOf>, cells: unknown[], stored: unknown[] = STORED, markerOf = declaredSizeInputOf) => sizeCardOf(stored as never, SAID, plan.stages, markerOf, (id) => (id === "call_0001" ? pageOf(cells) : undefined));

  it("FIX-1 F1-1/F1-5 exact wire + measured page [900, 57, 64] → unproven; the copy fails closed on the valid-empty, the skipped and the outage audit", async () => {
    const plan = planOf({ params: ARK_OK, employees: [900, 57, 64] });
    const card = pagedCard(plan, [900, 57, 64])!;
    expect(card.proofOf(51, 200)).toBe(false);
    for (const model of [modelOf([answerOf([], [])]), undefined, modelOf([null, null])]) expectClosed((await withCardAudit({ plan, said: SAID, catalog, model, size: card })).plan);
  });

  it("FIX-1 F1-2 in-range control: exact wire + measured page [57, 64, 120] → proven, today's copy kept on a valid-empty audit", async () => {
    const plan = planOf({ params: ARK_OK, employees: [57, 64, 120] });
    const card = pagedCard(plan, [57, 64, 120])!;
    expect(card.proofOf(51, 200)).toBe(true);
    expect((await withCardAudit({ plan, said: SAID, catalog, model: modelOf([answerOf([], [])]), size: card })).plan).toBe(plan);
  });

  it("FIX-1 F1-3 a missing, zero or unreadable headcount cell gives no contradiction", () => {
    const plan = planOf({ params: ARK_OK, employees: [57, 64] });
    expect(pagedCard(plan, [57, undefined, null, 0, "unknown", 120])!.proofOf(51, 200)).toBe(true);
  });

  it("FIX-1 F1-4 bucket labels: fully inside → ok; no overlap, partial overlap or an open bucket → contradiction", () => {
    const plan = planOf({ params: ARK_OK, employees: [57] });
    expect(pagedCard(plan, ["51-200", "51 - 200", 120])!.proofOf(51, 200)).toBe(true);
    expect(pagedCard(plan, ["201-500"])!.proofOf(51, 200)).toBe(false);
    expect(pagedCard(plan, ["11-200"])!.proofOf(51, 200)).toBe(false);
    expect(pagedCard(plan, [">10000"])!.proofOf(51, 200)).toBe(false);
    expect(pagedCard(plan, ["1,001-5,000"])!.proofOf(51, 200)).toBe(false);
  });

  it("FIX-1 F1 a marker WITHOUT a declared headcount cell → no sample check (the wire proof alone decides)", () => {
    const plan = planOf({ params: ARK_OK, employees: [900] });
    const noCell = (id: string) => { const m = declaredSizeInputOf(id); if (!m) return null; const { headcount: _h, ...rest } = m; return rest as typeof m; };
    expect(pagedCard(plan, [900], STORED, noCell)!.proofOf(51, 200)).toBe(true);
  });

  it("FIX-1 F1-6 size not asked → no strict card even with a contradicting page; the card is untouched", async () => {
    const plan = planOf({ params: ARK_OK, employees: [900] });
    expect(pagedCard(plan, [900], [])).toBeNull();
    expect((await withCardAudit({ plan, said: SAID, catalog, model: undefined })).plan).toBe(plan);
  });

  it("P0-FIX (4): a contradiction on an ALTERNATIVE's cited exact-wire page → unproven, the copy fails closed; the same page from a call without the wire, or failed, counts for nothing", async () => {
    const base = planOf({ params: ARK_OK, employees: [57, 64, 120] });
    const ALT = "icypeas.companies.search";
    const ALT_WIRE = { query: { headcount: { ">=": 51, "<=": 200 } } };
    const plan = { ...base, stages: [{ ...base.stages[0], measured_by: ["call_0001", "call_0002", "call_0003"], engine: { ...base.stages[0].engine!, alternatives: [{ endpoint_id: ALT, params: ALT_WIRE, cursor_param: null, map_code: "return []", map_file_id: "call_0002" }] } }] } as typeof base;
    const pages: Record<string, unknown> = { call_0001: pageOf([57, 64, 120]), call_0002: { leads: [{ numberOfEmployees: 80 }] }, call_0003: { leads: [{ numberOfEmployees: 900 }] } };
    const cardWith = (call3: { endpointId: string; ok: boolean; params: unknown }) => sizeCardOf(STORED as never, SAID, plan.stages, declaredSizeInputOf, (id) => pages[id], (id) => (id === "call_0003" ? call3 : undefined))!;
    const contradicting = cardWith({ endpointId: ALT, ok: true, params: ALT_WIRE });
    expect(contradicting.proofOf(51, 200)).toBe(false);
    for (const model of [modelOf([answerOf([], [])]), undefined, modelOf([null, null])]) expectClosed((await withCardAudit({ plan, said: SAID, catalog, model, size: contradicting })).plan);
    expect(cardWith({ endpointId: ALT, ok: true, params: { query: {} } }).proofOf(51, 200)).toBe(true);
    expect(cardWith({ endpointId: ALT, ok: false, params: ALT_WIRE }).proofOf(51, 200)).toBe(true);
    expect(cardWith({ endpointId: "predictleads.companies.discover", ok: true, params: { sizes: ["51-200"] } }).proofOf(51, 200)).toBe(true);
  });
});

// ─────────────────────────── DT-20261202-size-next (P10): the unproven size on the card's FACE (S6), set only in strict size mode while the size is not proven ───────────────────────────
import { customerPlanView, validateAndPricePlan, type PlanLookup } from "../src/lib/agentMission/plan";

describe("DT-20261202-size-next F: unconfirmed_ar (the honest lines on the card's face)", () => {
  const STORED = [{ key: "company_size", names: ["company_size", "employee_count_range"], values: [], unverified: true, said: SIZE_QUOTE, said_values: ["51 to 200"] }];
  const ARK_OK = { account: { location: { include: ["Egypt"] }, employeeSize: { type: "RANGE", range: [{ start: 51, end: 200 }] } }, page: 0, size: 1 };
  const HONEST = notSureLineAr(SIZE_QUOTE);
  const modelOf = (answers: unknown[]): PlannerModel => { let i = 0; return async () => { const a = answers[Math.min(i, answers.length - 1)]; i += 1; return a === null ? null : { input: a, costUsd: 0.004 }; }; };
  const cardFor = (plan: ReturnType<typeof planOf>, said: string[] = SAID) => sizeCardOf(STORED as never, said, plan.stages, declaredSizeInputOf)!;

  it("F-1 strict + unproven, valid-EMPTY audit → unconfirmed_ar = [the size line], also in notes_ar", async () => {
    const plan = planOf({ employees: [57, 64, 120] });
    const run = await withCardAudit({ plan, said: SAID, catalog, model: modelOf([answerOf([], [])]), size: cardFor(plan) });
    expect(run.plan.unconfirmed_ar).toEqual([HONEST]);
    expect(run.plan.notes_ar).toContain(HONEST);
  });
  it("F-2 skipped audit → the same", async () => {
    const plan = planOf({ employees: [57, 64, 120] });
    const run = await withCardAudit({ plan, said: SAID, catalog, model: undefined, size: cardFor(plan) });
    expect(run.plan.unconfirmed_ar).toEqual([HONEST]);
    expect(run.plan.notes_ar).toContain(HONEST);
  });
  it("F-3 outage audit → the outage line and the size line, both also in notes_ar", async () => {
    const plan = planOf({ employees: [57, 64, 120] });
    const run = await withCardAudit({ plan, said: SAID, catalog, model: modelOf([null, null]), size: cardFor(plan) });
    expect(run.plan.unconfirmed_ar).toEqual([OUTAGE_LINE_AR, HONEST]);
    for (const l of [OUTAGE_LINE_AR, HONEST]) expect(run.plan.notes_ar).toContain(l);
  });
  it("F-4 (C6) size PROVEN → unconfirmed_ar absent on the valid-empty, the size-listed, the skipped and the outage audit", async () => {
    const plan = planOf({ params: ARK_OK, employees: [57, 64, 120] });
    for (const model of [modelOf([answerOf([], [])]), modelOf([answerOf([raw(SIZE)], [2])]), undefined, modelOf([null, null])]) {
      const run = await withCardAudit({ plan, said: SAID, catalog, model, size: cardFor(plan) });
      expect("unconfirmed_ar" in run.plan).toBe(false);
    }
  });
  it("F-5 customerPlanView passes unconfirmed_ar; absent or empty → the key is absent", () => {
    const lookup: PlanLookup = { call: (id) => ({ id, endpointId: "aiark.companies.search", ok: true, costUsd: 0.0005, rows: 5, params: {} }) as never, evidenceText: () => "شركة مثال https://example.com", endpointAllowed: () => true, requestText: "عايز ١٠ شركات برمجيات في مصر" };
    const r = validateAndPricePlan({ summary_ar: "شركات برمجيات مصرية.", stages: [{ key: "companies", title_ar: "شركات البرمجيات في مصر", endpoint_id: "aiark.companies.search", expected_rows: 10, parent_key: null, deliver: true, columns: [{ key: "name", title_ar: "اسم الشركة" }, { key: "country", title_ar: "الدولة" }], sample_rows: [{ id: "c", name: "شركة مثال", country: "EG" }], measured_by: ["call_0001"] }] }, lookup);
    if (!r.ok) throw new Error(JSON.stringify(r.issues));
    expect("unconfirmed_ar" in customerPlanView(r.plan)).toBe(false);
    expect("unconfirmed_ar" in customerPlanView({ ...r.plan, unconfirmed_ar: [] })).toBe(false);
    const view = customerPlanView({ ...r.plan, unconfirmed_ar: [HONEST] });
    expect(view.unconfirmed_ar).toEqual([HONEST]);
  });
  it("F-6 (C1) no size identity, outage → unconfirmed_ar absent; notes_ar as main (the outage line only)", async () => {
    const plan = planOf({ employees: [57, 64, 120] });
    const run = await withCardAudit({ plan, said: SAID, catalog, model: modelOf([null, null]) });
    expect("unconfirmed_ar" in run.plan).toBe(false);
    expect(run.plan).toEqual(withoutModelClaims(plan));
  });
  it("F-7 (F-N5) size PROVEN + another numeric condition unbacked → unconfirmed_ar absent; that condition's honest line stays in notes_ar", async () => {
    const FOUNDED = "تأسست من ٢٠١٠ لـ٢٠١٥";
    const said = [`${SIZE_REQUEST} ${FOUNDED}`];
    const plan = planOf({ params: ARK_OK, employees: [57, 64, 120] });
    const run = await withCardAudit({ plan, said, catalog, model: modelOf([answerOf([raw(SIZE), { quote: FOUNDED, column: "", kind: "between", min: 2010, max: 2015 }], [])]), size: cardFor(plan, said) });
    expect(run.outcome).toBe("fixed");
    expect("unconfirmed_ar" in run.plan).toBe(false);
    expect(run.plan.notes_ar).toContain(notSureLineAr(FOUNDED));
  });
  it("H2 a seeded pagination token on the size source → unproven: the skipped audit drops the model's size claim and shows the honest line; token-free → proven, the card untouched", async () => {
    const ID = "enrichlayer.companies.search";
    const CLAIM = OP1_ASSUMPTIONS[1];
    const exact = { employee_count_min: "51", employee_count_max: "200" };
    const cardOf = (params: Record<string, unknown>) => {
      const base = planOf({ endpoint: ID, params, employees: [57, 64, 120] });
      const plan = { ...base, stages: [{ ...base.stages[0], engine: { ...base.stages[0].engine!, cursor_param: "next_token" } }] } as typeof base;
      return { plan, size: sizeCardOf(STORED as never, SAID, plan.stages, declaredSizeInputOf)! };
    };
    const seeded = cardOf({ ...exact, next_token: "opaque-token-from-unfiltered-search" });
    const run = await withCardAudit({ plan: seeded.plan, said: SAID, catalog, model: undefined, size: seeded.size });
    expect(run.plan.assumptions_ar ?? []).not.toContain(CLAIM);
    expect(run.plan.unconfirmed_ar).toEqual([HONEST]);
    const clean = cardOf(exact);
    expect((await withCardAudit({ plan: clean.plan, said: SAID, catalog, model: undefined, size: clean.size })).plan).toBe(clean.plan);
  });
});

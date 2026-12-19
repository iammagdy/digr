import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createGateway } from "../agent/src/gateway";
import { createMemoryStore, newMission } from "../agent/src/memoryStore";
import { createJobCallBudget } from "../src/lib/server/callBudget";
import { isSellable, loadTregCatalog } from "../src/lib/treg/catalog";
import { blockedEndpointReason } from "../src/lib/treg/blockList";
import { policyVerdict } from "../src/lib/treg/dataPolicy";
import { EMAIL_FINDER_CAPABILITIES, contactSampleCapUsd } from "../src/lib/agentMission/contactSampling";
import { PHONE_CAPABILITIES } from "../src/lib/agentMission/peopleCheck";
import { allRankedHelpers, finderRankKey, finderTakesFacts, personFactsOfCall, rankedHelpers } from "../src/lib/agentMission/contactFinders";
import { rankEndpoints } from "../src/lib/agentMission/sourceRanking";
import { oneCallUsd } from "../src/lib/agentMission/planningBudget";
import { fakeRecorder, NOT_ADMIN, tregResult, USER_ID } from "./helpers/agentHarness";

beforeEach(() => vi.stubEnv("JOB_MAX_POINTS_CAP", ""));
afterEach(() => vi.unstubAllEnvs());
vi.stubGlobal("fetch", () => { throw new Error("a real network call was attempted"); });

/**
 * NP-4 (D-0656 / D-0657): THE CONTACT SAMPLE TAKES THE FINDER THAT CAN TAKE WHAT THE CALL CARRIES. The planning samples one e-mail and one phone finder, the cheapest first (gateway step 4c, contactSampling.ts).
 * Before NP-4 the «cheapest» was the general source ranking over every finder: at rev 10 it named the article-page finder for a call that only had a LinkedIn profile, and the person-list e-mail stage could not be measured
 * (plan.ts: «no measured call with rows»). Now a call that carries person facts (profile, name, e-mail, company, read from its parameter NAMES by the finder step's own reader) competes only among the finders that take those facts,
 * in the finder step's order (price of a call over its measured hit rate). A call with no person fact keeps the old rule exactly. Catalog data only; no network, no money.
 */
const catalog: any = loadTregCatalog();
const PLANNING_USD = 0.05; // the replayed missions' planning budget: a quarter of it (0.0125) is the contact-sample cap
const CAP = contactSampleCapUsd(PLANNING_USD)!;

function gatewayOf(options: { budgetUsd?: number; catalog?: any } = {}) {
  const store = createMemoryStore();
  const mission = newMission({ id: "msn_np4", user_id: USER_ID, request_text: "موظفين الشركات بإيميلاتهم", status: "planning" });
  store.missions.set(mission.id, mission);
  const { recorder, commit } = fakeRecorder({});
  const call = vi.fn(async () => tregResult({ results: [{ email: "karim@company1.example", phone: "+201001234567" }] }, 0.001));
  const budgetUsd = options.budgetUsd ?? PLANNING_USD;
  const budget = createJobCallBudget({ ceilingUsd: budgetUsd, spentUsd: 0 });
  const client: any = { from: () => ({ insert: async () => ({ error: null }), update: () => ({ eq: async () => ({}) }), select: () => ({ eq: () => ({ gte: () => ({ lt: async () => ({ data: [], error: null }) }) }) }) }) };
  const gateway = createGateway({
    store, client, missionId: mission.id, userId: USER_ID, jobId: null, phase: "planning", access: NOT_ADMIN, catalog: options.catalog ?? catalog, budget, recorder, commit, call: call as any,
    defaultPurpose: "موظفين الشركات بإيميلاتهم", counter: { seq: 0 }, stageBudget: { stages: 1, budgetUsd }, priorCalls: [],
  } as any);
  return { gateway, call };
}
const ask = (g: ReturnType<typeof gatewayOf>, id: string, params: Record<string, unknown>): Promise<any> => g.gateway.tregCall({ endpoint_id: id, params, why: "the NP-4 contact sample under test" });
const namedFirst = (r: any): string | null => String(r?.message ?? "").match(/sample the cheapest ranked one first: (\S+)/)?.[1] ?? null;

type Kind = "email" | "phone";
const capsOf = (kind: Kind) => (kind === "email" ? EMAIL_FINDER_CAPABILITIES : PHONE_CAPABILITIES);
/** The finders the gateway may name (its own filter at gateway.ts cheapestFinder). */
const groupOf = (kind: Kind, cat: any = catalog) => cat.endpoints.filter((e: any) => e.capability && capsOf(kind).has(e.capability) && isSellable(e.id, cat) && !blockedEndpointReason(e.id, e.scope ?? null) && policyVerdict(e.id, NOT_ADMIN).allowed);
const fitsCap = (id: string, cap: number = CAP) => oneCallUsd(catalog.byId.get(id), catalog) <= cap + 1e-9;
/** TODAY'S RULE (before NP-4), copied: the general ranking over the whole group, the first finder whose one call fits the cap. */
const oldFirst = (kind: Kind, cat: any = catalog, cap: number = CAP): string | null => rankEndpoints(groupOf(kind, cat), cat, new Map(), Date.now()).ranked.map((r: any) => r.id).find((id: string) => fitsCap(id, cap)) ?? null;

const PROFILE = "https://www.linkedin.com/in/karim-hassan";

describe("U: the person facts of a call and the finders that take them (catalog input metadata only)", () => {
  it("U1 a call carries person facts only through parameter names the finder step reads; an article page, a domain alone, a `_` key or an empty value carry none", () => {
    expect([...personFactsOfCall({ person_linkedin_url: PROFILE })]).toEqual(["linkedin"]);
    expect([...personFactsOfCall({ first_name: "Karim", last_name: "Hassan", company_domain: "company1.example" })].sort()).toEqual(["domain", "first", "last"]);
    expect(personFactsOfCall({ url: "https://news.example/a" }).size).toBe(0);
    expect(personFactsOfCall({ domain: "company1.example" }).size).toBe(0); // a company is not a person
    expect(personFactsOfCall({ _linkedin_url: PROFILE, full_name: "", email: null }).size).toBe(0);
  });

  it("U2 a finder takes the facts only when every input it requires is one of them and it takes at least one person fact among them", () => {
    const facts = personFactsOfCall({ linkedin_url: PROFILE, domain: "company1.example" });
    expect(finderTakesFacts({ inputs: [{ name: "person_linkedin_url", required: true }] }, facts)).toBe(true);
    expect(finderTakesFacts({ inputs: [{ name: "url", required: true }] }, facts)).toBe(false); // an untyped input is never assumed
    expect(finderTakesFacts({ inputs: [{ name: "domain", required: true }] }, facts)).toBe(false); // takes no person fact
    expect(finderTakesFacts({ inputs: [{ name: "first_name", required: true }, { name: "linkedin_url", required: false }] }, facts)).toBe(false); // a required fact is missing
    expect(finderTakesFacts({ inputs: [{ name: "linkedin_url", required: true }] }, new Set())).toBe(false);
    // over the whole catalog: a taker of a profile never requires an untyped input, so the article-page finders are never named for it
    let takers = 0;
    for (const kind of ["email", "phone"] as const) for (const e of groupOf(kind)) {
      if (!finderTakesFacts(e, personFactsOfCall({ linkedin_url: PROFILE }))) continue;
      takers += 1;
      for (const i of e.inputs.filter((x: any) => x.required)) expect(personFactsOfCall({ linkedin_url: PROFILE, [i.name]: "x" }).size, `${e.id} requires ${i.name}`).toBeGreaterThan(0);
    }
    expect(takers).toBeGreaterThan(10);
  });

  it("U3 the finder step's ranking is unchanged: rankedHelpers is the first three (and the next three) of allRankedHelpers", () => {
    for (const kind of ["email", "phone"] as const) {
      const group = groupOf(kind);
      const options = { rank: (id: string, usd: number) => finderRankKey({ id, usd }, kind) };
      const all = allRankedHelpers(group, catalog, new Map(), Date.now(), options).map((f) => f.id);
      expect(all.length).toBeGreaterThan(6);
      expect(rankedHelpers(group, catalog, new Map(), Date.now(), options).map((f) => f.id)).toEqual(all.slice(0, 3));
      expect(rankedHelpers(group, catalog, new Map(), Date.now(), { ...options, offset: 3 }).map((f) => f.id)).toEqual(all.slice(3, 6));
    }
  });
});

describe("G1 (must-pass 1): a person-list call samples the cheapest finder that takes its facts, named exactly", () => {
  it("a profile call of a dearer profile finder is refused and the answer names blitz; the blitz profile call is then made (one call, no stats)", async () => {
    const g = gatewayOf();
    const refused = await ask(g, "anyapi.linkedin.email.work.find", { profileUrl: PROFILE });
    expect(refused).toMatchObject({ ok: false, refused: "contact_sample" });
    expect(namedFirst(refused)).toBe("blitzapi.people.email.find");
    expect(g.call).not.toHaveBeenCalled();
    expect(await ask(g, "blitzapi.people.email.find", { person_linkedin_url: PROFILE })).toMatchObject({ ok: true });
    expect(g.call).toHaveBeenCalledTimes(1);
  });

  it("a name + company-domain call is never pointed at a profile finder: a dearer name finder is refused naming the first NAME taker, and that one is made", async () => {
    const g = gatewayOf();
    const facts = { first_name: "Karim", last_name: "Hassan", company_domain: "company1.example" };
    const refused = await ask(g, "dropleads.people.email.find", facts); // 0.018 a call: above the cap, refused too_dear before the order
    expect(refused).toMatchObject({ ok: false, refused: "contact_sample" });
    // a name taker that fits the cap but ranks after the first name taker (finder step order: price of a call over its hit rate)
    const ordered = await ask(g, "quickenrich.people.email.find", { first_name: "Karim", last_name: "Hassan", company_url: "company1.example" });
    expect(namedFirst(ordered)).toBe("tomba.people.email.find");
    expect(g.call).not.toHaveBeenCalled();
    expect(await ask(g, "tomba.people.email.find", { first_name: "Karim", last_name: "Hassan", domain: "company1.example" })).toMatchObject({ ok: true });
    expect(g.call).toHaveBeenCalledTimes(1);
  });

  it("the phone kind: a dearer profile phone finder is refused naming the blitz phone finder, never a finder that needs a phone number", async () => {
    const g = gatewayOf();
    const refused = await ask(g, "quickenrich.people.phone.find", { linkedin_url: PROFILE });
    expect(namedFirst(refused)).toBe("blitzapi.people.phone.find");
    expect(await ask(g, "blitzapi.people.phone.find", { person_linkedin_url: PROFILE })).toMatchObject({ ok: true });
    expect(g.call).toHaveBeenCalledTimes(1);
  });
});

describe("G2 (counter-case 2): an article page carries no person fact, so it keeps today's rule", () => {
  it("the article-page finder is allowed exactly when today's rule ranks it first, and otherwise names today's first", async () => {
    const g = gatewayOf();
    const article = { url: "https://news.example/2026/12/interview" };
    expect(personFactsOfCall(article).size).toBe(0);
    const r = await ask(g, "tomba.people.email.find.author", article);
    const today = oldFirst("email");
    if (today === "tomba.people.email.find.author" || today === null) expect(r).toMatchObject({ ok: true });
    else expect(namedFirst(r)).toBe(today);
  });
});

describe("G3 (counter-case 3): no new refusal and no extra call", () => {
  it("every finder called with no person fact gets today's verdict and today's named finder (sweep over the catalog)", async () => {
    let swept = 0;
    let namedToday = 0;
    for (const kind of ["email", "phone"] as const) {
      const today = oldFirst(kind);
      for (const e of groupOf(kind)) {
        const params = Object.fromEntries(e.inputs.filter((i: any) => i.required).map((i: any) => [i.name, i.type === "number" || i.type === "integer" ? 5 : i.type === "boolean" ? true : "company1.example"]));
        if (personFactsOfCall(params).size > 0) continue;
        swept += 1;
        const g = gatewayOf();
        const r = await ask(g, e.id, params);
        const named = namedFirst(r);
        if (named !== null) { namedToday += 1; expect(named, e.id).toBe(today); }
        if (r.ok === true) expect([e.id, null], e.id).toContain(today); // allowed today too
        expect(g.call.mock.calls.length, e.id).toBeLessThanOrEqual(1);
      }
    }
    expect(swept).toBeGreaterThan(10);
    expect(namedToday).toBeGreaterThan(0); // the old rule still refuses (not vacuous)
  });

  it("facts present but only the called finder takes them: it is allowed when its call fits the cap (never a new refusal), with exactly its own call", async () => {
    const facts = personFactsOfCall({ profileUrl: PROFILE });
    // a catalog view where no OTHER e-mail finder takes a profile (the inputs of every endpoint stay as they are)
    const view = { ...catalog, endpoints: catalog.endpoints.filter((e: any) => e.id === "anyapi.linkedin.email.work.find" || !(e.capability && EMAIL_FINDER_CAPABILITIES.has(e.capability) && finderTakesFacts(e, facts))) };
    expect(groupOf("email", view).filter((e: any) => finderTakesFacts(e, facts)).map((e: any) => e.id)).toEqual(["anyapi.linkedin.email.work.find"]);
    expect(fitsCap("anyapi.linkedin.email.work.find")).toBe(true);
    const g = gatewayOf({ catalog: view });
    expect(await ask(g, "anyapi.linkedin.email.work.find", { profileUrl: PROFILE })).toMatchObject({ ok: true });
    expect(g.call).toHaveBeenCalledTimes(1);
  });
});

describe("G4 (counter-case 4): the cap and one sample per kind still come before the order", () => {
  it("too dear: a taker whose one call costs more than the quarter is refused as too dear, not pointed elsewhere", async () => {
    const g = gatewayOf({ budgetUsd: 0.02 }); // cap 0.005
    const r = await ask(g, "anyapi.linkedin.email.work.find", { profileUrl: PROFILE });
    expect(r).toMatchObject({ ok: false, refused: "contact_sample" });
    expect(String(r.message)).toMatch(/more than a quarter of the planning budget/);
    expect(g.call).not.toHaveBeenCalled();
  });

  it("one per kind: after the blitz e-mail sample, the next e-mail taker is refused as already sampled", async () => {
    const g = gatewayOf();
    expect(await ask(g, "blitzapi.people.email.find", { person_linkedin_url: PROFILE })).toMatchObject({ ok: true });
    const r = await ask(g, "tomba.people.email.find", { first_name: "Karim", last_name: "Hassan", domain: "company1.example" });
    expect(r).toMatchObject({ ok: false, refused: "contact_sample" });
    expect(String(r.message)).toMatch(/already sampled/);
    expect(g.call).toHaveBeenCalledTimes(1);
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { needFromPlannerUnderstanding } from "../agent/src/runMission";
import { researchNeedOf } from "../src/lib/agentMission/capabilities/need";
import { carriesOtherItems, carriesSeveralItems, itemStepsOf, objectivesOfUnderstanding } from "../agent/src/understoodItems";
import { COUNTER, bothPlan, companiesOnlyPlan, fingerprint, newsSample, runCase, sample, step, understood } from "./helpers/childItemWorld";

/**
 * DT-20261205-mixed-items child-item fix (D-0550): THE COUNTER-CASES, BYTE-IDENTICAL. Written and run green on the base 2ec34625 FIRST: that run writes the snapshot file. The fix branch carries the snapshot
 * unchanged and runs this file with `CI=1` (vitest then writes no snapshot) (a snapshot that differs or is missing fails). Synthetic requests and rows; the model and the driver are fakes; no provider, no money.
 * - companies → people children: not a separate item
 * - companies → contacts children: not a separate item
 * - a companies-only request answered with its count: today's «companies only» guidance
 * - live case 3 («٣ شركات تقنية في الإمارات، اسم الشركة وموقعها», one places item, card 72/83): the same need, the same prompt, the same kept items (the price path gets the same inputs)
 * - the live request with the news as a ROOT step: today's result (two items, a per-item price)
 * - social comments under posts and reviews under places stay inside their chain (own data of the parent by the registry's chain table)
 */
vi.stubGlobal("fetch", () => { throw new Error("a real network call was attempted"); });
beforeEach(() => vi.stubEnv("JOB_MAX_POINTS_CAP", ""));
afterEach(() => vi.unstubAllEnvs());

// DT-20261229-PRICE-REV18 CHANGED (D-0982): only the price stamp pricedUnder 17 -> 18 was re-pinned in the snapshot; every other number is byte-identical.
describe("D-0550 counter-cases: the understanding helpers say what they say today", () => {
  it("people and contacts children are not items; a companies-only and a places-only request carry one item", () => {
    for (const c of [COUNTER.people, COUNTER.contacts, COUNTER.companiesOnly, COUNTER.case3]) {
      expect(carriesSeveralItems({ steps: [...c.steps] })).toBe(false);
    }
    expect(carriesOtherItems({ steps: [...COUNTER.people.steps] })).toBe(false);
    expect(carriesOtherItems({ steps: [...COUNTER.contacts.steps] })).toBe(false);
    expect(carriesOtherItems({ steps: [...COUNTER.companiesOnly.steps] })).toBe(false);
  });
  it("comments under posts and reviews under places stay one item (own data of the parent)", () => {
    const posts = { steps: [step("posts", "x", "x.search.posts", 10), step("comments", "x", "x.post.comments", null, "posts", 5)] };
    const places = { steps: [step("places", "google", "google.serp.maps", 10), step("reviews", "google", "google.maps.reviews", null, "places", 5)] };
    expect(carriesSeveralItems(posts)).toBe(false);
    expect(carriesSeveralItems(places)).toBe(false);
    expect(objectivesOfUnderstanding(posts)).toMatchSnapshot("posts-comments objectives");
    expect(objectivesOfUnderstanding(places)).toMatchSnapshot("places-reviews objectives");
  });
});

describe("D-0550 counter-cases: the need each counter request gives discovery is byte-identical", () => {
  it("people, contacts, companies-only and case 3, with and without the companies-only switch", () => {
    for (const [name, c] of Object.entries(COUNTER)) {
      const u = understood([...c.steps], 3, c.peopleAsked) as never;
      const base = researchNeedOf({ request: c.words, answer: c.answer });
      for (const force of [false, true]) {
        expect(needFromPlannerUnderstanding(base, u, { understoodPeople: null as never, forceCompaniesOnly: force, isRecoveryRetry: false })).toMatchSnapshot(`${name} force=${force}`);
      }
    }
  });
});

describe("D-0550 counter-cases: the whole planning run is byte-identical to the base", () => {
  it("companies → people children", async () => {
    // D-0828 (O-RETIRED-HOLD-2): the snapshot moved only because the HELD id justoneapi.x.linkedin-search-user-v1 left the people menu (16 -> 15 validated sources; the 8th shown is now leadmagic.x.role-finder)
    expect(fingerprint(await runCase(COUNTER.people, [...sample, companiesOnlyPlan]))).toMatchSnapshot();
  });
  it("companies → contacts children", async () => {
    expect(fingerprint(await runCase(COUNTER.contacts, [...sample, companiesOnlyPlan]))).toMatchSnapshot();
  });
  it("companies-only request answered with its count → today's companies-only guidance", async () => {
    const r = await runCase(COUNTER.companiesOnly, [...sample, companiesOnlyPlan]);
    expect(r.seen[0]?.userPrompt ?? "").toContain("The customer chose to continue with companies only.");
    expect(fingerprint(r)).toMatchSnapshot();
  });
  it("the live request with the news as a ROOT step → today's result", async () => {
    expect(fingerprint(await runCase(COUNTER.rootNews, [...sample, ...newsSample, bothPlan]))).toMatchSnapshot();
  });
  it("live case 3 (one places item): same prompt, same kept items, same outcome", async () => {
    expect(fingerprint(await runCase(COUNTER.case3, []))).toMatchSnapshot();
  });
  it("the same four with capability discovery OFF", async () => {
    for (const c of [COUNTER.people, COUNTER.contacts, COUNTER.companiesOnly]) expect(fingerprint(await runCase(c, [...sample, companiesOnlyPlan], { flag: false }))).toMatchSnapshot();
    expect(fingerprint(await runCase(COUNTER.case3, [], { flag: false }))).toMatchSnapshot();
  });
  it("deliver:false helper intermediate (with and without mails below it) stays one item and matches base discovery", async () => {
    const helperSiteOnly = { words: "عايز ٣ شركات برمجيات في السعودية", answer: "٣ شركات", peopleAsked: false, steps: [step("companies", "companies", "companies.search", 3), { ...step("site", "web", "web.extract", null, "companies"), deliver: false }] };
    const helperSiteThenMails = { words: "عايز ٣ شركات برمجيات في السعودية وإيميلاتها", answer: "٣ شركات", peopleAsked: false, steps: [step("companies", "companies", "companies.search", 3), { ...step("site", "web", "web.extract", null, "companies"), deliver: false }, step("mails", "companies", "companies.emails.list", null, "site")] };
    for (const c of [helperSiteOnly, helperSiteThenMails]) {
      expect(itemStepsOf({ steps: c.steps }).map((s) => s.key)).toEqual(["companies"]);
      expect(carriesSeveralItems({ steps: c.steps })).toBe(false);
      expect(carriesOtherItems({ steps: c.steps })).toBe(false);
    }
    const baseOnly = fingerprint(await runCase(COUNTER.companiesOnly, [...sample, companiesOnlyPlan]));
    const fpOnly = fingerprint(await runCase(helperSiteOnly, [...sample, companiesOnlyPlan]));
    expect(fpOnly.discovery).toEqual(baseOnly.discovery);
    expect(fpOnly.items).toEqual(baseOnly.items);
    expect(fpOnly.status).toBe(baseOnly.status);

    const baseContacts = fingerprint(await runCase(COUNTER.contacts, [...sample, companiesOnlyPlan]));
    const fpMails = fingerprint(await runCase(helperSiteThenMails, [...sample, companiesOnlyPlan]));
    expect(fpMails.discovery).toEqual(baseContacts.discovery);
    expect(fpMails.items).toEqual(baseContacts.items);
    expect(fpMails.status).toBe(baseContacts.status);
  });
});

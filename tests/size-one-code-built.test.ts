import { describe, expect, it } from "vitest";
import { loadTregCatalog } from "../src/lib/treg/catalog";
import { companyPhoneSourcesOf, validatorSourcesOf, verifierSourcesOf, type FinderKind } from "../src/lib/agentMission/contactFinders";
import { countPublicationIssue, isCompanyListEntry } from "../src/lib/agentMission/countEvidence";
import { isPeopleStage } from "../src/lib/agentMission/people";
import { planB2BByCode, type B2BPlanInput } from "../src/lib/agentMission/stage3/b2bPlan";

/**
 * DT-20261205-size-one-pr (D-0468 4): the code-built companies + people plan is priced from the PROVEN pair only; the words are never read again for a count, and the publication check refuses a
 * plan whose priced counts differ from the proof. Synthetic words; no provider, no model.
 */
const catalog = loadTregCatalog();
const allowed = () => true;
const aids = (kind: FinderKind) => (kind === "email" ? { verifiers: verifierSourcesOf(catalog, allowed) } : { validators: validatorSourcesOf(catalog, allowed), company_phone: companyPhoneSourcesOf(catalog, allowed) });
const input = (requestText: string, over: Partial<B2BPlanInput> = {}): B2BPlanInput => ({ requestText, catalog, isAllowed: allowed, aids, ...over });
// the words say 5 companies (a stale count); the customer confirmed 10 × 3
const STALE = "عايز ٥ شركات مصرية في قطاع الكهروميكانيكا، ومعاهم صناع القرار";
const issueOf = (stages: Parameters<typeof countPublicationIssue>[0], proof: Parameters<typeof countPublicationIssue>[1]) =>
  countPublicationIssue(stages, proof, (id) => isCompanyListEntry(catalog.byId.get(id)), (s) => isPeopleStage({ parent_key: s.parent_key, title_ar: (s as { title_ar?: string }).title_ar ?? "", capability: s.endpoint_id ? catalog.byId.get(s.endpoint_id)?.capability ?? null : null }));

describe("the b2b builder prices the proven pair", () => {
  it("proof 10×3 over words that say 5 → companies 10, people 30 (3 per company), and the publication check passes", () => {
    const r = planB2BByCode(input(STALE, { counts: { companies: 10, per_company: 3 } }));
    if (!r.ok) throw new Error(r.reason);
    const [companies, people] = r.plan.stages;
    expect(companies.planned_rows).toBe(10);
    expect(people.per_parent_rows).toBe(3);
    expect(people.planned_rows).toBe(30);
    expect(issueOf(r.plan.stages, { companies: 10, per_company: 3 })).toBeNull();
  });
  it("the stale 5×3 plan (no proof given) is refused against the 10×3 proof", () => {
    const r = planB2BByCode(input(STALE.replace("ومعاهم", "ومعاهم ٣ من")));
    if (!r.ok) throw new Error(r.reason);
    expect(r.plan.stages[0].planned_rows).toBe(5);
    expect(issueOf(r.plan.stages, { companies: 10, per_company: 3 })).toBe("companies_differ");
  });
  it("a company-only proof with the people stage present → no plan (the combined question)", () => {
    expect(planB2BByCode(input(STALE, { counts: { companies: 10 } }))).toEqual({ ok: false, reason: "no_count" });
    expect(planB2BByCode(input(STALE, { counts: null }))).toEqual({ ok: false, reason: "no_count" });
  });
});

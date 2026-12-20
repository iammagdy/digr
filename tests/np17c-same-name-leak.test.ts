import { describe, expect, it } from "vitest";
import { companyIdentityOf, personAtCompany } from "../src/lib/agentMission/companyIdentity";

/**
 * NP-17c (S1): the SAME-NAME LEAK. A company name is not unique: «365 Ecology» in Cairo and «365 Ecology» in another country are two different companies. When the source's experience for the person names ANOTHER website than the company's, the name alone does not prove the person works for our company: the exact (and the partial) name match is refused.
 *
 * Fakes only: no network, no model, no money, no SQL.
 */

/** The company we ask about: the name «365 Ecology» and the website 365ecology.com. */
const eco = companyIdentityOf({ id: "c2", name: "365 Ecology", website: "https://365ecology.com/" });
/** A company with a name but NO website: nothing can contradict it. */
const nameless = companyIdentityOf({ id: "c3", name: "Falcon Misr" });

/** One current experience: the company the source gave, and (maybe) its website. */
const exp = (company_name: string, domain?: string) =>
  domain ? { company_name, company_domain: domain, job_is_current: true } : { company_name, job_is_current: true };

describe("the same name in another company is another company", () => {
  it("1. the same exact name but another website: NOT a match", () => {
    expect(personAtCompany([exp("365 Ecology", "other-ecology.com")], eco)).toBe("mismatch");
  });

  it("2. the same exact name and NO website: still a match (the counter-case)", () => {
    expect(personAtCompany([exp("365 Ecology")], eco)).toBe("match");
  });

  it("3. the same website: a match, whatever the name says (the domain path comes first)", () => {
    expect(personAtCompany([exp("Another Name Entirely", "365ecology.com")], eco)).toBe("match");
  });

  it("4. a partial name and another website: not a partial match either", () => {
    // the same governorate, so without the fix the partial name would have matched
    expect(personAtCompany([exp("Ecology", "other-ecology.com")], eco, { personPlace: "Giza, Egypt", companyPlace: "الجيزة" })).toBe("mismatch");
  });

  it("5. a partial name and no website: a partial match, as today", () => {
    expect(personAtCompany([exp("Ecology")], eco, { personPlace: "Giza, Egypt", companyPlace: "الجيزة" })).toBe("match");
    // another governorate: still not a match (unchanged)
    expect(personAtCompany([exp("Ecology")], eco, { personPlace: "Cairo, Egypt", companyPlace: "الجيزة" })).toBe("mismatch");
  });
});

describe("the guard does not touch the other paths", () => {
  it("a company with no website: nothing contradicts the name, so the exact name still matches", () => {
    expect(personAtCompany([exp("Falcon Misr", "falconmisr.com")], nameless)).toBe("match");
  });

  it("the domain label path is guarded too (the name is the label, the website is not ours)", () => {
    // «Orascom» (orascom-em.com.eg) and the experience «orascom em» on another website: the name holds our label, the website says otherwise
    const orascom = companyIdentityOf({ id: "c4", name: "Orascom", website: "https://orascom-em.com.eg/" });
    expect(personAtCompany([exp("orascom em", "other-company.com")], orascom)).toBe("mismatch");
    // the same name on OUR website: a match (the domain path comes first)
    expect(personAtCompany([exp("orascom em", "orascom-em.com.eg")], orascom)).toBe("match");
  });

  it("the domain label inside the experience's name is guarded too («365ecology Trading» on another website)", () => {
    expect(personAtCompany([exp("365ecology Trading", "other-ecology.com")], eco, { personPlace: "Giza, Egypt", companyPlace: "الجيزة" })).toBe("mismatch");
    // the same name on OUR website still matches by the label
    expect(personAtCompany([exp("365ecology Trading", "365ecology.com")], eco)).toBe("match");
    // and without a website it stays a (partial) match in the company's governorate, as today
    expect(personAtCompany([exp("365ecology Trading")], eco, { personPlace: "Giza, Egypt", companyPlace: "الجيزة" })).toBe("match");
  });

  it("an experience that is not current is still no match", () => {
    expect(personAtCompany([{ company_name: "365 Ecology", company_domain: "other-ecology.com", job_is_current: false, end_date: "2021-01-01" }], eco)).toBe("mismatch");
  });
});

/**
 * NP-17c fix round 1 (Code Reviewer G2 r1: two P0 — a real current employee was dropped).
 * 1. a regional website («acme.com» ↔ «acme.com.eg») is not another company: the veto is lifted for the EXACT name only.
 * 2. a company PROFILE page (linkedin.com/company/...) or a placeholder website (example.com) is not an employer's website: it never says «another company».
 */
describe("a real employee is not dropped (G2 r1)", () => {
  const acme = companyIdentityOf({ id: "c5", name: "Acme", website: "acme.com" });
  const acmeEg = companyIdentityOf({ id: "c6", name: "Acme", website: "acme.com.eg" });

  it("1. the exact name and a regional website: a match, in both directions", () => {
    expect(personAtCompany([exp("Acme", "acme.com.eg")], acme)).toBe("match");
    expect(personAtCompany([exp("Acme", "acme.com")], acmeEg)).toBe("match");
    // the same website on both sides
    expect(personAtCompany([exp("Acme", "acme.com")], acme)).toBe("match");
    expect(personAtCompany([exp("Acme", "acme.com.eg")], acmeEg)).toBe("match");
  });

  it("2. the exact name and a company PROFILE page as the experience's URL: a match", () => {
    expect(personAtCompany([{ company_name: "Acme", company_url: "https://www.linkedin.com/company/acme", job_is_current: true }], acme)).toBe("match");
    expect(personAtCompany([{ company_name: "Acme", company_website: "https://linkedin.com/company/acme", job_is_current: true }], acme)).toBe("match");
  });

  it("3. the exact name and a placeholder website (example.com): a match", () => {
    expect(personAtCompany([{ company_name: "Acme", company_website: "example.com", job_is_current: true }], acme)).toBe("match");
  });

  it("4. the exact name and another country code (.io): NOT a match (the counter-case)", () => {
    expect(personAtCompany([exp("Acme", "acme.io")], acme)).toBe("mismatch");
    expect(personAtCompany([exp("Daftra", "daftra.io")], companyIdentityOf({ id: "c7", name: "Daftra", website: "daftra.com" }))).toBe("mismatch");
  });

  it("5. a PARTIAL name and a regional website: as on head (the alias never makes a partial match)", () => {
    expect(personAtCompany([exp("Acme Foods", "acme.com.eg")], acme, { personPlace: "Giza, Egypt", companyPlace: "الجيزة" })).toBe("mismatch");
    expect(personAtCompany([exp("Acme Foods", "acme.com.eg")], acme)).toBe("mismatch");
  });

  it("6. another name and a regional website: not a match", () => {
    expect(personAtCompany([exp("Separate Firm", "acme.com.eg")], acme)).toBe("mismatch");
    expect(personAtCompany([exp("Separate Firm", "acme.com")], acmeEg)).toBe("mismatch");
  });
});

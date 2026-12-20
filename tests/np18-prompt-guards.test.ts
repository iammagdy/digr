import { describe, expect, it } from "vitest";
import { FIELD_MAP_SYSTEM, UNDERSTAND_SYSTEM } from "../agent/src/llmPlanner/prompts";
import { AUDIT_SYSTEM } from "../agent/src/cardAudit";

describe("NP-18 S6 prompt guards: never show or mention e-mail verification status to customers", () => {
  it("P1: FIELD_MAP_SYSTEM forbids mapping an e-mail verification/deliverability column", () => {
    expect(FIELD_MAP_SYSTEM).toContain(
      "Never add a column that says whether an e-mail address is verified, valid, deliverable or confirmed (sources carry such fields): leave it out.",
    );
  });

  it("P1: UNDERSTAND_SYSTEM forbids telling the customer whether an e-mail was verified", () => {
    expect(UNDERSTAND_SYSTEM).toContain(
      "Never tell the customer whether an e-mail address was verified, unverified or confirmed: the customer gets the address and nothing about its verification.",
    );
  });

  it("P1: AUDIT_SYSTEM treats any card line about e-mail verification state as a defect", () => {
    expect(AUDIT_SYSTEM).toContain(
      "A card line that says anything about the verification state of an e-mail address is a defect: remove it.",
    );
  });
});

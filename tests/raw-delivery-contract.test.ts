import { describe, expect, it } from "vitest";
import { REASON_TEXT_AR } from "../agent/src/finalize";
import { ALLOWED_REMOVALS_RAW, EXISTING_REMOVAL_REASONS, isAllowedRemovalRaw, rawForbiddenReasons } from "../src/lib/agentMission/rawDelivery";

/**
 * S1 item 0.3: THE RAW-DELIVERY CONTRACT (docs/REDESIGN.md section 5, owner decisions D5, D6). Today an item can leave the file for 23 recorded reasons (agent/src/finalize.ts REASON_TEXT_AR). In raw mode only five structural removals exist:
 * the same record id twice (`id_duplicate`: counted as a duplicate, never stored), an item whose parent is unknown (`unknown_parent`), an item whose required cell is empty (`missing_core`), an item beyond the volume bought (`target_reached`, the count cap) and the share of a named source
 * (`named_source_share`: stored as `target_reached`). Everything else becomes a MARK column, except the customer's own conditions, which are filters. The behaviour under raw mode is asserted in tests/raw-ingest-social.test.ts (item 1.1); this file pins the inventory and the allowed set.
 */
// CHANGED (Phase 5.3, docs/intelligence/PHASE-5-3-AND-6.md): the 24th reason `customer_exclusion` (a company in the customer's own approved exclusion list) is added on purpose, and it is an allowed raw removal:
// the customer's explicit criterion, never a content rule. The inventory stays pinned exactly.
// CHANGED (P0, 15 Nov 2026, msn_8824508f840f703dee69): the 25th reason `already_delivered` (an item an earlier mission of the same conversation delivered, when the customer asked «من دون تكرار») is added on purpose and is an allowed raw
// removal for the same reason as `customer_exclusion`: the customer's own explicit criterion, enforced from a snapshot pinned on the approved plan.
// CHANGED (LEFTOVERS-1, D-0921): the customer's own place condition is a filter at the raw root (agent/src/items/ingest.ts:411-413), so `filter_place` is an allowed raw removal and the forbidden list is 16.
const PINNED_24 = [
  "no_text", "no_term", "mention_only", "other_person", "name_extended", "other_meaning", "uncertain", "not_reviewed", "review_no", "review_failed",
  "filter_reply", "filter_repost", "filter_language", "filter_period", "filter_account", "filter_place", "filter_government", "filter_media",
  "unknown_parent", "missing_core", "no_verified_contact", "not_a_person", "target_reached", "not_at_company", "customer_exclusion", "already_delivered",
];

describe("the removal reasons that exist today are pinned", () => {
  it("finalize.ts knows exactly these 26 codes, and the contract constant lists the same", () => {
    expect(Object.keys(REASON_TEXT_AR).sort()).toEqual([...PINNED_24].sort());
    expect([...EXISTING_REMOVAL_REASONS].sort()).toEqual([...PINNED_24].sort());
    expect(PINNED_24).toHaveLength(26);
  });
});

describe("only twelve removals are allowed when raw mode is on (the five structural ones, the customer's own exclusion list, what was delivered before, and the five condition filters)", () => {
  it("the allowed set is fixed", () => {
    expect([...ALLOWED_REMOVALS_RAW].sort()).toEqual(["already_delivered", "customer_exclusion", "filter_language", "filter_period", "filter_place", "filter_reply", "filter_repost", "id_duplicate", "missing_core", "named_source_share", "target_reached", "unknown_parent"]); // CHANGED (D-0485 item 4): the customer's reply, repost, language and period conditions are filters; CHANGED (LEFTOVERS-1, D-0921): the customer's own place condition is a filter at the raw root too. The five structural entries are id_duplicate, unknown_parent, missing_core, target_reached and named_source_share
  });
  it("of the 26 stored reasons only the structural ones, the customer's exclusion list, what was delivered before and the five condition filters stay; the other 16 must become marks", () => {
    expect(isAllowedRemovalRaw("unknown_parent")).toBe(true);
    expect(isAllowedRemovalRaw("target_reached")).toBe(true);
    expect(isAllowedRemovalRaw("id_duplicate")).toBe(true);
    expect(isAllowedRemovalRaw("missing_core")).toBe(true);
    expect(isAllowedRemovalRaw("named_source_share")).toBe(true);
    for (const r of ["filter_language", "filter_reply", "filter_repost", "filter_period", "filter_place"]) expect(isAllowedRemovalRaw(r)).toBe(true);
    for (const r of ["no_term", "review_no", "uncertain", "not_a_person", "filter_account"]) expect(isAllowedRemovalRaw(r)).toBe(false);
    const forbidden = rawForbiddenReasons();
    expect(forbidden).toHaveLength(16);
    expect(forbidden).not.toContain("unknown_parent");
    expect(forbidden).not.toContain("target_reached");
  });
});

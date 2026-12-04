import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createMemoryStore, newMission } from "../agent/src/memoryStore";

/**
 * DT-20261204-mission-progress-3, item 6. The early memory recycle asks `hasWaitingMission()`; it must never say «a mission waits» for a mission that `claimMission()` would NOT hand out
 * (the reviewer's worry: it counted a queued mission the database would not give this worker). Pinned here on the in-memory store (which mirrors the claim) over every status × lease case, and
 * against the text of the claim function in docs/proposals (what the live function was made from). The live function itself is hand-applied: its real definition is NOT checked here.
 */
const PAST = new Date(Date.now() - 60_000).toISOString();
const FUTURE = new Date(Date.now() + 60_000).toISOString();
const STATUSES = ["queued", "approved", "planning", "executing", "plan_ready", "needs_input", "completed", "failed", "cancelled", "unserved"];
const LEASES: Array<[string, string | null]> = [["no lease", null], ["live lease", FUTURE], ["expired lease", PAST]];

describe("hasWaitingMission never says true when claimMission would give nothing (no over-count)", () => {
  it("every status × lease case: waiting=true implies claimable; stored with no live lease counts; a live lease or a status the claim never takes does not", async () => {
    const wrong: string[] = [];
    for (const status of STATUSES) for (const [leaseName, lease] of LEASES) {
      const store = createMemoryStore();
      store.missions.set("msn_w", newMission({ id: "msn_w", user_id: "u1", request_text: "x", status: status as never, lease_until: lease } as never));
      const waiting = (await store.hasWaitingMission!()) === true;
      const claimed = (await store.claimMission("w1", 120)) !== null;
      const mustCount = (status === "queued" || status === "approved") && lease !== FUTURE;
      const mustNot = lease === FUTURE || !["queued", "approved", "planning", "executing"].includes(status);
      if ((waiting && !claimed) || (mustCount && !waiting) || (mustNot && waiting)) wrong.push(`${status}/${leaseName}: waiting=${waiting} claimed=${claimed}`);
    }
    expect(wrong).toEqual([]);
  });
  it("COUNTER (known, stated): a planning/executing mission whose worker died (expired lease) is claimable but is not counted as waiting: an under-count, which only delays the early recycle to the usual 120 s", async () => {
    const store = createMemoryStore();
    store.missions.set("msn_d", newMission({ id: "msn_d", user_id: "u1", request_text: "x", status: "planning", lease_until: PAST } as never));
    expect(await store.hasWaitingMission!()).toBe(false);
    expect(await store.claimMission("w1", 120)).not.toBeNull();
  });
});

describe("the statuses the store's check uses are the ones the claim function takes (text of the proposal SQL)", () => {
  const sql = readFileSync("docs/proposals/agent-worker/02_agent_claim_function.sql", "utf8");
  it("the claim takes queued/approved with no live lease; the store's check reads exactly those two statuses with a null or expired lease", () => {
    expect(sql).toMatch(/m\.status IN \('queued', 'approved'\) AND \(m\.lease_until IS NULL OR m\.lease_until < now\(\)\)/);
    const src = readFileSync("agent/src/supabaseStore.ts", "utf8");
    expect(src).toMatch(/\.in\("status", \["queued", "approved"\]\)\.or\(`lease_until\.is\.null,lease_until\.lt\./);
  });
});

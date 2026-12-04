import { describe, expect, it, vi } from "vitest";
import { AGENT_MEMORY_ADMIT_LIMIT_MB, AGENT_MEMORY_BLOCKED_RECYCLE_MS, AGENT_MEMORY_RECYCLE_AFTER_MS, AGENT_MEMORY_RECYCLE_MIN_UPTIME_MS } from "../src/lib/agentMission/constants";
import { customerMissionView } from "../src/lib/agentMission/customerView";
import { isInternalEvent } from "../src/lib/agentMission/eventText";
import { createMemoryStore, newMission } from "../agent/src/memoryStore";
import { createWorker } from "../agent/src/worker";

/**
 * DT-20261204-mission-progress-2, item 4 (option B, D-0257 amendment). Live FD-3 waited 59 s: the idle worker was held by memory (tree at or above 300 MB) and sat out the whole 120 s recycle wait
 * with a mission queued. Now, with a mission WAITING, the same in-place restart is asked after AGENT_MEMORY_BLOCKED_RECYCLE_MS (15 s); nothing else about the gate changes.
 */
const U = "00000000-0000-0000-0000-0000000000aa";
const T0 = Date.parse("2026-12-04T14:21:01.000Z");
const reading = (treeMb: number) => ({ rssMb: 150, treeRssMb: treeMb });
const HIGH = AGENT_MEMORY_ADMIT_LIMIT_MB + 40;

/** A worker that has been up long enough to be allowed to recycle (the clock starts at its birth). */
function setup(over: { missions?: Parameters<typeof createMemoryStore>[0]; mem?: () => number; run?: () => Promise<void>; concurrency?: number } = {}) {
  let clock = T0;
  const store = createMemoryStore(over.missions ?? [newMission({ id: "msn_w", user_id: U, status: "queued", created_at: new Date(T0 - 60_000).toISOString() } as any)]);
  const recycle = vi.fn();
  const logs: string[] = [];
  let tree = HIGH;
  const worker = createWorker({ store, workerId: "w1", ...(over.concurrency ? { concurrency: over.concurrency } : {}), version: "t", modelLabel: () => "m", readMemory: () => reading(over.mem ? over.mem() : tree), onRecycle: recycle, now: () => new Date(clock), log: (l) => logs.push(l), runMission: over.run ?? (async () => undefined) });
  return { store, worker, recycle, logs, advance: (ms: number) => { clock += ms; }, setTree: (n: number) => { tree = n; }, clock: () => clock };
}
const OLD = AGENT_MEMORY_RECYCLE_MIN_UPTIME_MS + 1_000; // past the uptime rule

describe("early recycle", () => {
  it("the constant is 15 s and shorter than the usual wait", () => {
    expect(AGENT_MEMORY_BLOCKED_RECYCLE_MS).toBe(15_000);
    expect(AGENT_MEMORY_BLOCKED_RECYCLE_MS).toBeLessThan(AGENT_MEMORY_RECYCLE_AFTER_MS);
  });
  it("MUST PASS: held by memory + idle + a mission queued -> recycle at 15 s (not before), once, nothing leased", async () => {
    const t = setup();
    t.advance(OLD);
    expect(await t.worker.tick()).toBe(0);                       // the hold starts now
    t.advance(AGENT_MEMORY_BLOCKED_RECYCLE_MS - 1_000);
    await t.worker.tick();
    expect(t.recycle).not.toHaveBeenCalled();                    // 14 s: too early
    t.advance(1_000);
    await t.worker.tick();
    expect(t.recycle).toHaveBeenCalledTimes(1);                  // 15 s
    await t.worker.tick(); await t.worker.tick();
    expect(t.recycle).toHaveBeenCalledTimes(1);                  // once
    expect(t.store.missions.get("msn_w")).toMatchObject({ status: "queued", worker_id: null, lease_until: null });
    expect(t.logs.some((l) => l.startsWith("memory_recycle") && l.includes("a mission is waiting"))).toBe(true);
  });
  it("an approved mission waiting counts the same", async () => {
    const t = setup({ missions: [newMission({ id: "msn_a", user_id: U, status: "approved", job_id: "job_a" })] });
    t.advance(OLD); await t.worker.tick(); t.advance(15_000); await t.worker.tick();
    expect(t.recycle).toHaveBeenCalledTimes(1);
  });
  it("COUNTER: held + idle + NOTHING queued -> no early recycle; the usual 120 s applies as today", async () => {
    const t = setup({ missions: [] });
    t.advance(OLD); await t.worker.tick();
    t.advance(AGENT_MEMORY_BLOCKED_RECYCLE_MS + 5_000); await t.worker.tick();
    expect(t.recycle).not.toHaveBeenCalled();
    t.advance(AGENT_MEMORY_RECYCLE_AFTER_MS); await t.worker.tick();
    expect(t.recycle).toHaveBeenCalledTimes(1);
  });
  it("COUNTER: a mission that is running (or whose lease is still held by another worker) is no waiting mission", async () => {
    const leased = newMission({ id: "msn_l", user_id: U, status: "queued", worker_id: "w2", lease_until: new Date(Date.now() + 600_000).toISOString() }); // (the in-memory store reads the real clock)
    const t = setup({ missions: [leased] });
    t.advance(OLD); await t.worker.tick(); t.advance(20_000); await t.worker.tick();
    expect(t.recycle).not.toHaveBeenCalled();
  });
  it("COUNTER: an ACTIVE mission of this worker is never recycled, however long memory stays high", async () => {
    let mem = 200; let finish!: () => void;
    const running = new Promise<void>((r) => { finish = r; });
    const t = setup({ mem: () => mem, concurrency: 2, run: async () => { mem = HIGH; await running; } }); // 2 slots: the loop really reaches the memory gate while one mission runs
    t.store.missions.set("msn_2", newMission({ id: "msn_2", user_id: U, status: "queued" }));
    t.advance(OLD);
    expect(await t.worker.tick()).toBe(1);                        // one mission running, memory now high, the other waits
    t.advance(AGENT_MEMORY_RECYCLE_AFTER_MS * 2); await t.worker.tick(); await t.worker.tick();
    expect(t.recycle).not.toHaveBeenCalled();
    finish(); await t.worker.idle();
  });
  it("COUNTER: tree below the limit -> no recycle, the mission is taken", async () => {
    const t = setup({ mem: () => AGENT_MEMORY_ADMIT_LIMIT_MB - 10 });
    t.advance(OLD);
    expect(await t.worker.tick()).toBe(1);
    t.advance(60_000); await t.worker.tick();
    expect(t.recycle).not.toHaveBeenCalled();
  });
  it("COUNTER: memory that falls before the check -> no recycle", async () => {
    const t = setup();
    t.advance(OLD); await t.worker.tick();
    t.advance(20_000); t.setTree(AGENT_MEMORY_ADMIT_LIMIT_MB - 20);
    expect(await t.worker.tick()).toBe(1);
    expect(t.recycle).not.toHaveBeenCalled();
  });
  it("COUNTER: memory that falls WHILE the waiting check runs -> no recycle (the limit is read again after it)", async () => {
    const t = setup();
    t.advance(OLD); await t.worker.tick(); t.advance(20_000);
    (t.store as any).hasWaitingMission = async () => { t.setTree(AGENT_MEMORY_ADMIT_LIMIT_MB - 30); return true; };
    await t.worker.tick();
    expect(t.recycle).not.toHaveBeenCalled();
  });
  it("COUNTER: a young worker (fresh boot, no finished mission) never recycles early: the no-restart-loop rule stands", async () => {
    const t = setup();
    await t.worker.tick(); t.advance(AGENT_MEMORY_BLOCKED_RECYCLE_MS + 30_000); await t.worker.tick();
    expect(t.recycle).not.toHaveBeenCalled();
  });
  it("COUNTER: a store that cannot say (no hasWaitingMission) or that fails -> no early recycle, no throw", async () => {
    const t = setup();
    (t.store as any).hasWaitingMission = undefined;
    t.advance(OLD); await t.worker.tick(); t.advance(20_000); await t.worker.tick();
    expect(t.recycle).not.toHaveBeenCalled();
    (t.store as any).hasWaitingMission = async () => { throw new Error("db down"); };
    await expect(t.worker.tick()).resolves.toBe(0);
    expect(t.recycle).not.toHaveBeenCalled();
    expect(t.logs.some((l) => l.startsWith("waiting_check_failed"))).toBe(true);
  });
});

describe("the cause is visible to the admin on the mission that waited", () => {
  it("claimed after a hold: ONE internal «call» note with the seconds in the sentence and the highest tree in an existing internal key; the customer view does not show it", async () => {
    const t = setup();
    t.advance(OLD); await t.worker.tick();                       // held from here
    t.advance(30_000); await t.worker.tick();
    t.advance(1_000); t.setTree(AGENT_MEMORY_ADMIT_LIMIT_MB - 20);
    expect(await t.worker.tick()).toBe(1);
    const notes = t.store.events.filter((e) => e.mission_id === "msn_w" && e.kind === "call");
    expect(notes).toHaveLength(1);
    expect(notes[0].message_ar).toBe("قياس داخلي: انتظر الطلب ٣١ ثانية قبل أن يأخذه العامل لأن الذاكرة كانت مرتفعة.");
    expect(notes[0].counts).toEqual({ mem_phase: 0, mem_peak_tree_mb: HIGH });
    expect(isInternalEvent(notes[0])).toBe(true);
    const row = { id: "msn_w", status: "planning", question_ar: null, plan_public: null, reserved_points: null, unit_price_points: null, delivered_units: null, charged_points: null, summary_ar: null, files: null, created_at: new Date(T0).toISOString() } as any;
    const v = customerMissionView({ mission: row, events: notes.map((e, i) => ({ id: i + 1, kind: e.kind, message_ar: e.message_ar, counts: e.counts ?? null, created_at: new Date(T0).toISOString() })), callsMade: 0, now: T0 + 60_000 });
    expect(JSON.stringify(v)).not.toContain("الذاكرة كانت مرتفعة");
  });
  it("COUNTER: claimed with no hold -> no note (nothing extra on the normal path)", async () => {
    const t = setup({ mem: () => 200 });
    t.advance(OLD);
    expect(await t.worker.tick()).toBe(1);
    expect(t.store.events.filter((e) => e.kind === "call")).toEqual([]);
  });
  it("COUNTER: a hold that ended BEFORE the mission was created is not blamed for its wait", async () => {
    const t = setup({ missions: [] });
    t.advance(OLD); await t.worker.tick(); t.advance(10_000); t.setTree(200); await t.worker.tick(); // hold over
    t.advance(60_000);
    t.store.missions.set("msn_late", newMission({ id: "msn_late", user_id: U, status: "queued", created_at: new Date(t.clock() - 1_000).toISOString() } as any));
    expect(await t.worker.tick()).toBe(1);
    expect(t.store.events.filter((e) => e.kind === "call")).toEqual([]);
  });
  it("COUNTER: a mission taken for EXECUTION (approved) after a hold gets no note (its wait cannot be told from the stored row)", async () => {
    const t = setup({ missions: [newMission({ id: "msn_a", user_id: U, status: "approved", job_id: "job_a", created_at: new Date(T0 - 60_000).toISOString() } as any)] });
    t.advance(OLD); await t.worker.tick(); t.advance(30_000); t.setTree(200);
    expect(await t.worker.tick()).toBe(1);
    expect(t.store.events.filter((e) => e.kind === "call")).toEqual([]);
  });
  it("COUNTER: a note that cannot be written never stops the mission", async () => {
    const t = setup();
    t.advance(OLD); await t.worker.tick(); t.advance(10_000); t.setTree(200);
    t.store.addEvent = async () => { throw new Error("events table down"); };
    await expect(t.worker.tick()).resolves.toBe(1);
  });
});

import { createSupabaseStore } from "../agent/src/supabaseStore";
describe("the real store's waiting-mission check is one read of queued/approved rows without a live lease", () => {
  const storeOver = (result: { data: unknown; error: unknown }) => {
    const seen: Record<string, unknown[]> = {};
    const q: any = {
      select: (...a: unknown[]) => { seen.select = a; return q; },
      in: (...a: unknown[]) => { seen.in = a; return q; },
      or: (...a: unknown[]) => { seen.or = a; return q; },
      limit: async (...a: unknown[]) => { seen.limit = a; return result; },
    };
    return { store: createSupabaseStore({ from: (t: string) => { seen.table = [t]; return q; } } as any), seen };
  };
  it("rows -> true; no rows -> false; one id, limit 1, statuses queued and approved only, lease null or expired", async () => {
    const yes = storeOver({ data: [{ id: "msn_1" }], error: null });
    expect(await yes.store.hasWaitingMission!()).toBe(true);
    expect(yes.seen.select).toEqual(["id"]);
    expect(yes.seen.in).toEqual(["status", ["queued", "approved"]]);
    expect(String(yes.seen.or![0])).toMatch(/^lease_until\.is\.null,lease_until\.lt\.\d{4}-\d{2}-\d{2}T/);
    expect(yes.seen.limit).toEqual([1]);
    expect(await storeOver({ data: [], error: null }).store.hasWaitingMission!()).toBe(false);
  });
  it("COUNTER: a database error is thrown (the worker logs it and does not recycle early)", async () => {
    await expect(storeOver({ data: null, error: { message: "boom" } }).store.hasWaitingMission!()).rejects.toThrow("waiting: boom");
  });
});

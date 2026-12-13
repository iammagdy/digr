import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CATCH_UP_GAP_MS, CATCH_UP_MAX_TRIES, startCatchUp } from "../src/lib/agentMission/stage2/catchUp";

function makeScheduler() {
  const queue: Array<{ fn: () => void; ms: number; cancelled: boolean }> = [];
  const schedule = (fn: () => void, ms: number) => {
    const entry = { fn, ms, cancelled: false };
    queue.push(entry);
    return () => { entry.cancelled = true; };
  };
  const runNext = () => {
    while (queue.length > 0) {
      const next = queue.shift()!;
      if (!next.cancelled) {
        next.fn();
        return next.ms;
      }
    }
    return null;
  };
  return { schedule, runNext };
}

describe("DT-20261213-live-catchup: bounded catch-up poll", () => {
  it("1. retries on no news up to CATCH_UP_MAX_TRIES (8) at 2000ms and resets poller delay", () => {
    const { schedule, runNext } = makeScheduler();
    let refreshes = 0;
    let resets = 0;
    startCatchUp({
      refresh: () => { refreshes += 1; },
      delivered: () => 0,
      live: () => true,
      schedule,
      resetDelay: () => { resets += 1; },
    });
    const gaps: number[] = [];
    for (let i = 0; i < CATCH_UP_MAX_TRIES; i += 1) {
      const ms = runNext();
      if (ms !== null) gaps.push(ms);
    }
    expect(refreshes).toBe(8);
    expect(gaps).toEqual(Array(8).fill(CATCH_UP_GAP_MS));
    expect(resets).toBe(1);
    expect(runNext()).toBeNull();
  });

  it("2. stops on news (delivered changes) without extra refresh or reset", () => {
    const { schedule, runNext } = makeScheduler();
    let refreshes = 0;
    let resets = 0;
    let count = 0;
    startCatchUp({
      refresh: () => {
        refreshes += 1;
        if (refreshes === 2) count = 3;
      },
      delivered: () => count,
      live: () => true,
      schedule,
      resetDelay: () => { resets += 1; },
    });
    runNext();
    runNext();
    expect(runNext()).toBeNull();
    expect(refreshes).toBe(2);
    expect(resets).toBe(0);
  });

  it("3. stops when the mission ended (live() becomes false)", () => {
    const { schedule, runNext } = makeScheduler();
    let refreshes = 0;
    let isLive = true;
    startCatchUp({
      refresh: () => {
        refreshes += 1;
        if (refreshes === 2) isLive = false;
      },
      delivered: () => 0,
      live: () => isLive,
      schedule,
    });
    runNext();
    runNext();
    expect(runNext()).toBeNull();
    expect(refreshes).toBe(2);
  });

  it("4. cancel before any run clears the timer and makes 0 calls", () => {
    const { schedule, runNext } = makeScheduler();
    let refreshes = 0;
    const cancel = startCatchUp({
      refresh: () => { refreshes += 1; },
      delivered: () => 0,
      live: () => true,
      schedule,
    });
    cancel();
    expect(runNext()).toBeNull();
    expect(refreshes).toBe(0);
  });

  it("COUNTER (bounded): total calls never exceed CATCH_UP_MAX_TRIES over 100 runs", () => {
    const { schedule, runNext } = makeScheduler();
    let refreshes = 0;
    startCatchUp({
      refresh: () => { refreshes += 1; },
      delivered: () => 0,
      live: () => true,
      schedule,
    });
    for (let i = 0; i < 100; i += 1) runNext();
    expect(refreshes).toBe(CATCH_UP_MAX_TRIES);
  });

  it("5. wiring pin: useLiveSheet wires startCatchUp, cleanup cancel, and resetDelay", () => {
    const src = readFileSync("src/hooks/useLiveSheet.ts", "utf8");
    expect(src).toContain("startCatchUp(");
    expect(src).toContain("catchUp.current?.();\n      catchUp.current = null;");
    expect(src).toContain("resetDelay:");
    expect(src).toContain("poller.current?.setWindow({})");
  });
});

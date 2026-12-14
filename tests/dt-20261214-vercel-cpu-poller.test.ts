import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startMissionPolling } from "../src/lib/missionPoller";

/** DT-20261214-vercel-cpu, part B1: the polling loop can PAUSE (hidden tab: no timer, no read), WAKE with one read, and REARM its pace (the customer's tap). Without `paused` it is the loop it always was. */
describe("startMissionPolling with `paused` (the loop the card uses)", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });
  const make = (opts: { hidden: { v: boolean }; delay?: () => number }) => {
    const reads = vi.fn(async () => undefined);
    const loop = startMissionPolling({ read: reads, paused: () => opts.hidden.v, nextDelayMs: opts.delay ?? (() => 2500) });
    return { reads, loop };
  };

  it("3. visible and live: a read at once and then every 2.5 s, exactly like main", async () => {
    const hidden = { v: false };
    const { reads, loop } = make({ hidden });
    await vi.advanceTimersByTimeAsync(0); expect(reads).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2499); expect(reads).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1); expect(reads).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(25_000); expect(reads).toHaveBeenCalledTimes(12);
    loop();
  });

  it("4. hidden for 24 hours = 0 further reads; becoming visible = exactly 1", async () => {
    const hidden = { v: false };
    const { reads, loop } = make({ hidden });
    await vi.advanceTimersByTimeAsync(0);
    const before = reads.mock.calls.length;
    hidden.v = true;
    await vi.advanceTimersByTimeAsync(24 * 3_600_000);
    expect(reads.mock.calls.length).toBe(before);
    expect(vi.getTimerCount()).toBe(0);
    hidden.v = false;
    expect(loop.wake()).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(reads.mock.calls.length).toBe(before + 1);
    expect(loop.wake()).toBe(false); // not parked any more: a second visibilitychange does not read twice through the loop
    await vi.advanceTimersByTimeAsync(2500); expect(reads.mock.calls.length).toBe(before + 2);
    loop();
  });

  it("4. a read in flight when the tab hides finishes, then the loop parks (no timer)", async () => {
    const hidden = { v: false };
    let finish: () => void = () => undefined;
    const reads = vi.fn(() => new Promise<void>((r) => { finish = r; }));
    const loop = startMissionPolling({ read: reads, paused: () => hidden.v, nextDelayMs: () => 2500 });
    await vi.advanceTimersByTimeAsync(0);
    hidden.v = true; finish();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(reads).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    loop();
  });

  it("4. a card MOUNTED in a hidden tab makes no first read; it reads when shown", async () => {
    const hidden = { v: true };
    const { reads, loop } = make({ hidden });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(reads).not.toHaveBeenCalled();
    hidden.v = false; expect(loop.wake()).toBe(true);
    await vi.advanceTimersByTimeAsync(0); expect(reads).toHaveBeenCalledTimes(1);
    loop();
  });

  it("5. rearm(): the customer's tap drops the old 30 s wait and arms the new pace (2.5 s) at once; it leaves a parked or stopped loop alone", async () => {
    const hidden = { v: false };
    let delay = 30_000;
    const { reads, loop } = make({ hidden, delay: () => delay });
    await vi.advanceTimersByTimeAsync(0); expect(reads).toHaveBeenCalledTimes(1);
    delay = 2500; loop.rearm();
    await vi.advanceTimersByTimeAsync(2500); expect(reads).toHaveBeenCalledTimes(2);
    hidden.v = true; await vi.advanceTimersByTimeAsync(10_000); loop.rearm();
    expect(vi.getTimerCount()).toBe(0);
    loop(); loop.rearm(); expect(vi.getTimerCount()).toBe(0);
  });

  it("a panel that gives no `paused` behaves as before (the type is unchanged for useMissionPanel)", async () => {
    const reads = vi.fn(async () => undefined);
    const stop = startMissionPolling({ read: reads, nextDelayMs: () => 1000 });
    await vi.advanceTimersByTimeAsync(3000); expect(reads.mock.calls.length).toBe(4);
    expect(stop.wake()).toBe(false);
    stop();
  });
});

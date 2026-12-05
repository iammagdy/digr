import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { RAW_STORE, rawStoreOf } from "../agent/src/rawStore";
import { observeVisibleLines } from "../agent/src/discoveryProgress";
import type { MissionEventInput } from "../agent/src/types";

/**
 * DT-20261205-launch-polish item 6: `RAW_STORE` and the unwrap helper live in their own neutral module (agent/src/rawStore.ts), so runState.ts (identity-keyed copies) no longer imports the progress code.
 * The behaviour is the one #777 pinned (tests/mission-progress-3-thinking.test.ts B1: one key for every proxy of one store); these tests pin the move.
 */
const store = () => ({ addEvent: async (_id: string, _e: MissionEventInput): Promise<void> => undefined });

describe("rawStoreOf (agent/src/rawStore.ts)", () => {
  it("MUST PASS: a plain store is its own raw store; a proxy and a proxy of a proxy unwrap to the SAME base store", () => {
    const base = store();
    expect(rawStoreOf(base)).toBe(base);
    const p1 = observeVisibleLines(base, () => {});
    const p2 = observeVisibleLines(p1, () => {});
    expect(p1).not.toBe(base);
    expect(rawStoreOf(p1)).toBe(base);
    expect(rawStoreOf(p2)).toBe(base);
    expect((p1 as unknown as Record<symbol, unknown>)[RAW_STORE]).toBe(base);
  });
  it("COUNTER: two different stores keep different raw stores, and an object that only carries another symbol is its own raw store", () => {
    const a = store(); const b = store();
    expect(rawStoreOf(observeVisibleLines(a, () => {}))).toBe(a);
    expect(rawStoreOf(observeVisibleLines(b, () => {}))).toBe(b);
    const odd = Object.assign(store(), { [Symbol("other")]: 1 });
    expect(rawStoreOf(odd)).toBe(odd);
  });
  it("MUST PASS (the move): runState.ts takes the helper from rawStore.ts and no longer imports discoveryProgress.ts; discoveryProgress.ts takes RAW_STORE from rawStore.ts and declares no symbol of its own", () => {
    const runState = readFileSync("agent/src/runState.ts", "utf8");
    const progress = readFileSync("agent/src/discoveryProgress.ts", "utf8");
    expect(runState).toMatch(/from "\.\/rawStore"/);
    expect(runState).not.toMatch(/from "\.\/discoveryProgress"/);
    expect(progress).toMatch(/from "\.\/rawStore"/);
    expect(progress).not.toMatch(/Symbol\(/);
  });
});

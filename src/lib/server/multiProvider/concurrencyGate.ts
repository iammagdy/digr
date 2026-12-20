import { PROVIDER_FACTS } from "../../multiProvider/catalog";
import type { DataProviderId } from "../../multiProvider/types";

/**
 * NP-15: the per-process concurrency gate of a provider (Context.dev first).
 *
 * Megz: only 2 requests of Context.dev at the same moment; the 3rd waits its turn. The gate is a FIFO: at most `limit` holders at once, nothing is dropped, and a release wakes the OLDEST waiter (nobody jumps the line).
 * The gate is PROCESS-WIDE (one registry per process, on `globalThis`), so every mission and every adapter of this process shares it.
 * IT IS NOT A CROSS-PROCESS GATE: two dynos are two gates. To hold 2 in total, keep the processes × the per-process value ≤ 2 (see the runbook line in the PR).
 */

export interface GateSlot { waitMs: number; release: () => void }
export interface FifoGate { acquire(opts?: { holdMaxMs?: number }): Promise<GateSlot>; inFlight(): number; waiting(): number }

/** Extra time after a call's own timeout before a slot that was never released is taken back (a hung socket must not starve the queue). */
export const GATE_HOLD_GRACE_MS = 5_000;

/** The clock of the gate: high resolution (a queue that is freed in the same millisecond still waited a little). */
const highResNow = (): number => (globalThis.performance && typeof globalThis.performance.now === "function" ? globalThis.performance.now() : Date.now());

/** First come, first served: at most `limit` holders at once; nothing is ever dropped; a release (even twice) frees one slot and wakes the oldest waiter. */
export function createFifoGate(limit: number, clock: () => number = highResNow): FifoGate {
  const max = Number.isInteger(limit) && limit >= 1 ? limit : 1;
  let active = 0;
  const queue: Array<() => void> = [];
  const grant = (queuedAt: number, holdMaxMs: number | undefined, waited: boolean): GateSlot => {
    active += 1;
    let done = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const release = () => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      active -= 1;
      const next = queue.shift();
      if (next) next();
    };
    if (holdMaxMs !== undefined && holdMaxMs > 0) { timer = setTimeout(release, holdMaxMs); (timer as { unref?: () => void }).unref?.(); }
    // the wait is only real for a call that had to QUEUE: a call that got a slot at once did not wait (0, not a rounded millisecond)
    return { waitMs: waited ? Math.max(0, clock() - queuedAt) : 0, release };
  };
  return {
    inFlight: () => active,
    waiting: () => queue.length,
    acquire(opts = {}) {
      const queuedAt = clock();
      if (active < max && queue.length === 0) return Promise.resolve(grant(queuedAt, opts.holdMaxMs, false));
      return new Promise<GateSlot>((resolve) => { queue.push(() => resolve(grant(queuedAt, opts.holdMaxMs, true))); });
    },
  };
}

const REGISTRY = Symbol.for("diger.providerGates");
type Registry = Map<string, { limit: number; gate: FifoGate }>;
const registry = (): Registry => { const g = globalThis as unknown as Record<symbol, Registry | undefined>; return (g[REGISTRY] ??= new Map()); };

/** ONE gate per provider per process. `limit` undefined or < 1: no gate (null). A changed limit builds a new gate (tests only). */
export function providerGateFor(provider: DataProviderId, limit: number | undefined): FifoGate | null {
  if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1) return null;
  const have = registry().get(provider);
  if (have && have.limit === limit) return have.gate;
  const gate = createFifoGate(limit);
  registry().set(provider, { limit, gate });
  return gate;
}

/** Test-only: the gate registry of this process is emptied (it lives on `globalThis`, so it survives between test files). */
export function __resetProviderGatesForTests(): void { registry().clear(); }

/**
 * The env var that LOWERS a provider's per-process cap. The provider name appears HERE only, next to its own env name, so a Context.dev value can never lower another provider's cap.
 */
const ENV_LIMIT_BY_PROVIDER: Partial<Record<DataProviderId, string>> = { contextdev: "CONTEXTDEV_MAX_IN_FLIGHT" };

/** The raw env value of the provider's own cap variable (undefined when the provider has none, or the var is unset). */
export function envLimitFor(provider: DataProviderId, env: Record<string, string | undefined> = process.env): string | undefined {
  const name = ENV_LIMIT_BY_PROVIDER[provider];
  if (!name) return undefined;
  return env[name];
}

/**
 * The cap in force: the catalog's own value, LOWERED (never raised) by the env value when it is a whole number ≥ 1. A missing, empty or unreadable env value keeps the catalog value; no catalog cap means no gate at all.
 */
export function effectiveGateLimit(cap: number | undefined, envValue: string | undefined): number | undefined {
  if (typeof cap !== "number" || !Number.isInteger(cap) || cap < 1) return undefined;
  const raw = typeof envValue === "string" ? envValue.trim() : "";
  if (raw === "") return cap;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) return cap;
  return Math.min(cap, n);
}

/** The per-process cap of a provider as this process sees it (the catalog value, lowered by its own env var). Used by the boot log. */
export function processCapOf(provider: DataProviderId, env: Record<string, string | undefined> = process.env): number | undefined {
  const facts = PROVIDER_FACTS[provider];
  return effectiveGateLimit(facts.processConcurrencyCap, envLimitFor(provider, env));
}

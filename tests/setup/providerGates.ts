import { beforeEach } from "vitest";
import { __resetProviderGatesForTests } from "../../src/lib/server/multiProvider/concurrencyGate";

/**
 * NP-15: the gate registry lives on `globalThis` (one gate per provider per PROCESS), so it survives between the test files of the same vitest worker.
 * A suite that leaves a gate full (a fetch that never answers, fake timers) would hang the next file: every test starts with an empty registry.
 */
beforeEach(() => { __resetProviderGatesForTests(); });

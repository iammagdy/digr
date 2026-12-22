import { describe, expect, it } from "vitest";
import { runRecordedCall } from "../src/lib/server/multiProvider/httpCall";
import { CAPABILITIES } from "../src/lib/multiProvider/catalog";
import type { AdapterContext } from "../src/lib/server/multiProvider/adapterTypes";
import { createMemoryRecorder } from "./helpers/multiProviderFakes";

/**
 * S4 C3: a call that TIMED OUT may still have been served and billed by the provider, so it is written down at its estimate, never at 0.
 * A plain network failure (nothing reached the provider) keeps its old rule: 0 outside the strict chain mode.
 */
const priced = CAPABILITIES.find((c) => typeof c.costPerCallUsd === "number" && c.costPerCallUsd > 0 && c.provider !== "treg")!;
const unpriced = { ...priced, costPerCallUsd: null } as typeof priced;
const EST = Math.round((priced.costPerCallUsd as number) * 1e6) / 1e6;

const failing = (name: string) => async () => { throw Object.assign(new Error("x"), { name }); };
const okFetch = async () => ({ status: 200, headers: new Headers(), json: async () => ({ success: true }) }) as any;

function run(cap: typeof priced, fetchFn: any, recorder: any, extra: Partial<AdapterContext> = {}, reserveUsd?: number) {
  const ctx: AdapterContext = { apiKey: "KEY-FOR-TEST-ONLY", fetchFn, recorder, jobId: "job_1", ...extra };
  return runRecordedCall({
    ctx, capability: cap, reserveUsd,
    request: { url: "https://provider.invalid/x", method: "GET", headers: {} },
    interpret: () => ({ status: "success", data: {}, units: 1, credits: null } as any),
  });
}

describe("S4 C3: a timeout is recorded at its estimate", () => {
  it("the fixture capability really has a positive estimate", () => {
    expect(EST).toBeGreaterThan(0);
  });

  it("a TimeoutError gives costUsd = the estimate, and the finished ledger row carries the same amount", async () => {
    const { recorder, rows } = createMemoryRecorder({ [priced.provider]: 5 } as any);
    const res = await run(priced, failing("TimeoutError"), recorder);
    expect(res).toMatchObject({ ok: false, errorCode: "timeout", retryable: true, costUsd: EST });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ estimate: false, status: "failed", costUsd: EST });
  });

  it("an AbortError (the signal fired) counts as a timeout too", async () => {
    const { recorder, rows } = createMemoryRecorder({ [priced.provider]: 5 } as any);
    const res = await run(priced, failing("AbortError"), recorder);
    expect(res).toMatchObject({ errorCode: "timeout", costUsd: EST });
    expect(rows[0].costUsd).toBe(EST);
  });

  it("a timeout in the strict chain mode is recorded at what was reserved", async () => {
    const { recorder, rows } = createMemoryRecorder({ [priced.provider]: 5 } as any);
    const res = await run(priced, failing("TimeoutError"), recorder, { chainStrict: true }, 0.123456);
    expect(res).toMatchObject({ errorCode: "timeout", costUsd: 0.123456 });
    expect(rows[0].costUsd).toBe(0.123456);
  });

  it("a plain network failure outside the strict mode still records 0 (nothing reached the provider)", async () => {
    const { recorder, rows } = createMemoryRecorder({ [priced.provider]: 5 } as any);
    const res = await run(priced, failing("TypeError"), recorder);
    expect(res).toMatchObject({ ok: false, errorCode: "network", costUsd: 0 });
    expect(rows[0]).toMatchObject({ estimate: false, status: "failed", costUsd: 0 });
  });

  it("a network failure in the strict mode keeps its old rule (the reserved amount)", async () => {
    const { recorder } = createMemoryRecorder({ [priced.provider]: 5 } as any);
    const res = await run(priced, failing("TypeError"), recorder, { chainStrict: true }, 0.05);
    expect(res).toMatchObject({ errorCode: "network", costUsd: 0.05 });
  });

  it("a normal answer still books what the call really cost, not the estimate rule of a timeout", async () => {
    const { recorder, rows } = createMemoryRecorder({ [priced.provider]: 5 } as any);
    const res = await run(priced, okFetch, recorder);
    expect(res.ok).toBe(true);
    expect(res.errorCode).toBeUndefined();
    expect(rows[0].status).toBe("success");
    expect(rows[0].costUsd).toBe(res.costUsd);
  });

  it("timeouts count toward the day: the next reserve sees them, a network failure does not use up room", async () => {
    // room for exactly one and a half calls
    const cap = EST * 1.5;
    const a = createMemoryRecorder({ [priced.provider]: cap } as any);
    await run(priced, failing("TimeoutError"), a.recorder);
    expect(a.spent(priced.provider)).toBe(EST);
    const second = await run(priced, failing("TimeoutError"), a.recorder);
    expect(second).toMatchObject({ ok: false, errorCode: "cap_reached", costUsd: 0 });
    expect(a.rows).toHaveLength(1);

    const b = createMemoryRecorder({ [priced.provider]: cap } as any);
    await run(priced, failing("TypeError"), b.recorder);
    const again = await run(priced, failing("TypeError"), b.recorder);
    expect(again.errorCode).toBe("network");
    expect(b.rows).toHaveLength(2);
  });

  it("a capability with no verified price records 0 on a timeout (there is no estimate to book)", async () => {
    const { recorder, rows } = createMemoryRecorder({ [unpriced.provider]: 5 } as any);
    const res = await run(unpriced, failing("TimeoutError"), recorder);
    expect(res).toMatchObject({ errorCode: "timeout", costUsd: 0 });
    expect(rows[0].costUsd).toBe(0);
  });
});

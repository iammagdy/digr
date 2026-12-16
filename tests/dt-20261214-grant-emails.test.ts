import { afterEach, describe, expect, it, vi } from "vitest";
import {
  GRANT_EMAIL_BUDGET_MS,
  GRANT_EMAIL_CONCURRENCY,
  flushGrantEmails,
  grantGreetingName,
  grantOutcomeOf,
  lookupGrantRecipient,
  runSignupBonusCron,
  type GrantEmailClaimRow,
  type GrantRecipient,
} from "../src/lib/server/signupBonus";
import { sendPlatformEmail, type EmailFailureReason, type EmailSendResult } from "../src/lib/server/sendPlatformEmail";

/**
 * DT-20261214-welcome-grant-admin W4b (T4.10, sender part): the grant e-mail SENDER (claim → send → finish). The two templates are tested in dt-20261214-grant-email-templates.test.ts.
 * Everything is a fake: no real send, no real database, no real address (the addresses below are reserved test names).
 */

const ADDRESS = "someone@example.test";
const OTHER_ADDRESS = "another.person@example.test";
const found = (over: Partial<Extract<GrantRecipient, { state: "found" }>> = {}): GrantRecipient => ({ state: "found", email: ADDRESS, name: "أحمد", confirmed: true, ...over });
const row = (n: number, over: Partial<GrantEmailClaimRow> = {}): GrantEmailClaimRow => ({ outbox_id: n, grant_ref: `ref${n}`, user_id: `user-${n}`, kind: "personal", points: 300, idempotency_key: `grant-ref${n}-0`, ...over });

interface Finish { p_outbox_id: number | string; p_outcome: string; p_provider_id: string | null }
function fakeClient(rows: GrantEmailClaimRow[] | null, opts: { claimError?: boolean; claimThrows?: boolean; finishThrows?: boolean } = {}) {
  const claims: unknown[] = [];
  const finishes: Finish[] = [];
  const client = {
    rpc: async (name: string, args: any) => {
      if (name === "grant_email_outbox_claim") {
        claims.push(args);
        if (opts.claimThrows) throw new Error("boom");
        return opts.claimError ? { data: null, error: { message: "db down" } } : { data: rows, error: null };
      }
      if (name === "grant_email_outbox_finish") {
        if (opts.finishThrows) throw new Error("boom");
        finishes.push(args);
        return { data: { ok: true }, error: null };
      }
      return { data: null, error: null };
    },
  };
  return { client, claims, finishes };
}
const quiet = () => undefined;
const sendOk = (id?: string) => vi.fn(async (..._a: any[]): Promise<EmailSendResult> => (id ? { ok: true, id } : { ok: true }));
const run = (client: any, over: Record<string, unknown> = {}) => flushGrantEmails({ client, log: quiet, recipient: async () => found(), balance: async () => 651, ...over } as any);

describe("flushGrantEmails: claim → send → finish", () => {
  it("claims 20, sends ONE e-mail per row with the claim's own key, then finishes it as sent with the provider id", async () => {
    const { client, claims, finishes } = fakeClient([row(1), row(2, { kind: "welcome_gift", idempotency_key: "grant-ref2-1" })]);
    const send = sendOk("re_abc123");
    const counts = await run(client, { send });
    expect(claims).toEqual([{ p_limit: 20 }]);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls.map((c) => [c[0], c[1], c[3]]).sort()).toEqual([
      ["grant-personal", ADDRESS, "grant-ref1-0"],
      ["grant-welcome-gift", ADDRESS, "grant-ref2-1"],
    ]);
    expect(finishes.map((f) => f.p_outcome)).toEqual(["sent", "sent"]);
    expect(finishes.every((f) => f.p_provider_id === "re_abc123")).toBe(true);
    expect(counts).toEqual({ claimed: 2, sent: 2, failed: 0 });
  });

  it("the variables: the points and the balance in Arabic-Indic digits (٣٠٠ / ٦٥١), the profile name, the site", async () => {
    const { client } = fakeClient([row(1)]);
    const send = sendOk();
    await run(client, { send });
    const vars = send.mock.calls[0][2];
    expect(vars).toEqual({ Name: "أحمد", Points: "٣٠٠", Balance: "٦٥١", SiteURL: "https://diger.tech" });
  });

  it("a finish without a provider id sends null (never undefined)", async () => {
    const { client, finishes } = fakeClient([row(1)]);
    await run(client, { send: sendOk() });
    expect(finishes[0].p_provider_id).toBeNull();
  });

  it("nothing claimed (mode off, allow-list empty, nothing pending) → no send, no finish, zero counts", async () => {
    for (const data of [[], null]) {
      const { client, finishes } = fakeClient(data as any);
      const send = sendOk();
      expect(await run(client, { send })).toEqual({ claimed: 0, sent: 0, failed: 0 });
      expect(send).not.toHaveBeenCalled();
      expect(finishes).toEqual([]);
    }
  });

  it("the claim fails or throws → counts say rpc_error, nothing is sent, nothing throws", async () => {
    for (const opts of [{ claimError: true }, { claimThrows: true }]) {
      const { client, finishes } = fakeClient([row(1)], opts);
      const send = sendOk();
      expect(await run(client, { send })).toEqual({ claimed: 0, sent: 0, failed: 0, error: "rpc_error" });
      expect(send).not.toHaveBeenCalled();
      expect(finishes).toEqual([]);
    }
  });
});

describe("the outcome of a send → the queue's outcome (the contract of grant_email_outbox_finish)", () => {
  const CASES: Array<[EmailFailureReason, "rejected" | "unknown"]> = [
    ["invalid_recipient", "rejected"],
    ["invalid_request", "rejected"],
    ["resend_rejected", "rejected"],
    ["resend_not_configured", "rejected"],
    ["missing_config", "rejected"],
    ["unauthorized", "rejected"],
    ["timeout", "unknown"],
    ["network_error", "unknown"],
    ["function_unavailable", "unknown"],
    ["resend_unreachable", "unknown"],
  ];
  it.each(CASES)("%s → %s", async (reason, outcome) => {
    expect(grantOutcomeOf({ ok: false, reason })).toBe(outcome);
    const { client, finishes } = fakeClient([row(1)]);
    const counts = await run(client, { send: vi.fn(async () => ({ ok: false, reason })) });
    expect(finishes.map((f) => f.p_outcome)).toEqual([outcome]);
    expect(counts).toEqual({ claimed: 1, sent: 0, failed: 1 });
  });
  it("covers every failure reason the sender can return (a new reason must be decided here)", () => {
    const all: EmailFailureReason[] = ["invalid_recipient", "missing_config", "unauthorized", "invalid_request", "resend_not_configured", "resend_unreachable", "resend_rejected", "function_unavailable", "timeout", "network_error"];
    expect(CASES.map(([r]) => r).sort()).toEqual([...all].sort());
  });
  it("an answer with no ok at all is never `sent`", () => {
    expect(grantOutcomeOf(undefined)).toBe("unknown");
    expect(grantOutcomeOf(null)).toBe("unknown");
    expect(grantOutcomeOf({} as any)).toBe("unknown");
    expect(grantOutcomeOf({ ok: "true" } as any)).toBe("unknown");
    expect(grantOutcomeOf({ ok: true })).toBe("sent");
  });
  it("the send throws → unknown (the mail may have gone out), the run goes on to the next row", async () => {
    const { client, finishes } = fakeClient([row(1), row(2)]);
    let n = 0;
    const send = vi.fn(async () => { if (n++ === 0) throw new Error("boom"); return { ok: true } as EmailSendResult; });
    const counts = await run(client, { send, });
    expect(finishes.map((f) => [f.p_outbox_id, f.p_outcome]).sort()).toEqual([[1, "unknown"], [2, "sent"]].sort());
    expect(counts).toEqual({ claimed: 2, sent: 1, failed: 1 });
  });
});

describe("rows that must NOT be sent", () => {
  it("a missing recipient (the user is gone, or has no address) → rejected, and NOTHING is sent", async () => {
    const { client, finishes } = fakeClient([row(1)]);
    const send = sendOk();
    const counts = await run(client, { send, recipient: async () => ({ state: "missing" }) });
    expect(send).not.toHaveBeenCalled();
    expect(finishes.map((f) => f.p_outcome)).toEqual(["rejected"]);
    expect(counts).toEqual({ claimed: 1, sent: 0, failed: 1 });
  });

  it("P2-4b: a `personal` letter to an account whose address is NOT confirmed → rejected, NOTHING is sent", async () => {
    const { client, finishes } = fakeClient([row(1)]);
    const send = sendOk();
    await run(client, { send, recipient: async () => found({ confirmed: false }) });
    expect(send).not.toHaveBeenCalled();
    expect(finishes.map((f) => f.p_outcome)).toEqual(["rejected"]);
  });
  it("counter-case: the same personal letter to a CONFIRMED account is sent; an unconfirmed `welcome_gift` is not held back by this rule", async () => {
    const { client, finishes } = fakeClient([row(1), row(2, { kind: "welcome_gift" })]);
    const send = sendOk();
    await run(client, { send, recipient: async (id: string) => found({ confirmed: id === "user-1" }) });
    expect(send).toHaveBeenCalledTimes(2);
    expect(finishes.map((f) => f.p_outcome)).toEqual(["sent", "sent"]);
  });

  it.each([
    ["no points (the ledger row is gone)", { points: null }],
    ["zero points", { points: 0 }],
    ["negative points", { points: -5 }],
    ["points that are not a number", { points: "abc" }],
    ["an unknown kind", { kind: "newsletter" }],
    ["a key the Edge Function would refuse", { idempotency_key: "bad key with spaces" }],
    ["an empty key", { idempotency_key: "" }],
  ] as Array<[string, Partial<GrantEmailClaimRow>]>)("%s → rejected, nothing sent", async (_label, over) => {
    const { client, finishes } = fakeClient([row(1, over)]);
    const send = sendOk();
    await run(client, { send });
    expect(send).not.toHaveBeenCalled();
    expect(finishes.map((f) => f.p_outcome)).toEqual(["rejected"]);
  });

  it("points that arrive as a numeric string (numeric over the wire) are sent as digits", async () => {
    const { client } = fakeClient([row(1, { points: "300.00" })]);
    const send = sendOk();
    await run(client, { send });
    expect(send.mock.calls[0][2].Points).toBe("٣٠٠");
  });

  it("the recipient cannot be asked now, or the balance cannot be read → unknown (claimed again later), nothing sent", async () => {
    for (const over of [{ recipient: async () => ({ state: "error" }) }, { balance: async () => { throw new Error("db"); } }, { balance: async () => NaN }]) {
      const { client, finishes } = fakeClient([row(1)]);
      const send = sendOk();
      const counts = await run(client, { send, ...over });
      expect(send).not.toHaveBeenCalled();
      expect(finishes.map((f) => f.p_outcome)).toEqual(["unknown"]);
      expect(counts).toEqual({ claimed: 1, sent: 0, failed: 1 });
    }
  });

  it("a finish call that fails never throws out of the run and never turns a sent row into a send again", async () => {
    const { client } = fakeClient([row(1)], { finishThrows: true });
    const send = sendOk();
    await expect(run(client, { send })).resolves.toEqual({ claimed: 1, sent: 1, failed: 0 });
    expect(send).toHaveBeenCalledTimes(1);
  });
});

describe("the run is bounded (the route allows 60 s; one send may wait 7 s)", () => {
  it(`at most ${GRANT_EMAIL_CONCURRENCY} sends are in flight at once, and all 20 rows are sent`, async () => {
    const rows = Array.from({ length: 20 }, (_, i) => row(i + 1));
    const { client, finishes } = fakeClient(rows);
    let inFlight = 0;
    let peak = 0;
    const send = vi.fn(async () => { inFlight++; peak = Math.max(peak, inFlight); await new Promise((r) => setTimeout(r, 2)); inFlight--; return { ok: true } as EmailSendResult; });
    const counts = await run(client, { send });
    expect(peak).toBeLessThanOrEqual(GRANT_EMAIL_CONCURRENCY);
    expect(peak).toBeGreaterThan(1);
    expect(counts).toEqual({ claimed: 20, sent: 20, failed: 0 });
    expect(finishes).toHaveLength(20);
  });

  it("after the time budget no NEW row is started: the rest are not finished (they stay `sending`) and count as not sent", async () => {
    const rows = Array.from({ length: 12 }, (_, i) => row(i + 1));
    const { client, finishes } = fakeClient(rows);
    let t = 0;
    const send = vi.fn(async () => { t += GRANT_EMAIL_BUDGET_MS; return { ok: true } as EmailSendResult; });
    const counts = await run(client, { send, now: () => t });
    expect(send.mock.calls.length).toBeLessThan(12);
    expect(send.mock.calls.length).toBeGreaterThan(0);
    expect(finishes).toHaveLength(send.mock.calls.length);
    expect(counts.claimed).toBe(12);
    expect(counts.sent).toBe(send.mock.calls.length);
    expect(counts.failed).toBe(12 - send.mock.calls.length);
  });
});

describe("the greeting name is the profile's, never the address", () => {
  it("takes full_name, else name; strips control and direction characters; collapses spaces", () => {
    expect(grantGreetingName({ full_name: "  أحمد   علي " }, ADDRESS)).toBe("أحمد علي");
    expect(grantGreetingName({ name: "منى" }, ADDRESS)).toBe("منى");
    expect(grantGreetingName({ full_name: "", name: "منى" }, ADDRESS)).toBe("منى");
    expect(grantGreetingName({ full_name: "‮أحمد‬؜‏\u0000" }, ADDRESS)).toBe("أحمد");
  });
  it("is empty (the greeting becomes «أهلًا،») when there is no profile name, or it looks like an address, a link or markup, or repeats the address's local part", () => {
    expect(grantGreetingName(undefined, ADDRESS)).toBe("");
    expect(grantGreetingName({}, ADDRESS)).toBe("");
    expect(grantGreetingName({ full_name: 42 as any }, ADDRESS)).toBe("");
    expect(grantGreetingName({ full_name: OTHER_ADDRESS }, ADDRESS)).toBe("");
    expect(grantGreetingName({ full_name: "visit https://spam.example.test" }, ADDRESS)).toBe("");
    expect(grantGreetingName({ full_name: "www.spam.example.test" }, ADDRESS)).toBe("");
    expect(grantGreetingName({ full_name: "<b>x</b>" }, ADDRESS)).toBe("");
    expect(grantGreetingName({ full_name: "Someone" }, ADDRESS)).toBe("");
  });
  it("is capped at 60 characters", () => {
    expect(Array.from(grantGreetingName({ full_name: "ن".repeat(200) }, ADDRESS))).toHaveLength(60);
  });

  const authClient = (answer: any) => ({ auth: { admin: { getUserById: async () => answer } } });
  it("the default lookup: found (confirmed by the service's own timestamp), unconfirmed, missing (404 / no user / no address), error (anything else)", async () => {
    const user = { email: ADDRESS, email_confirmed_at: "2026-12-01T00:00:00Z", user_metadata: { full_name: "أحمد" } };
    expect(await lookupGrantRecipient(authClient({ data: { user }, error: null }), "u")).toEqual({ state: "found", email: ADDRESS, name: "أحمد", confirmed: true });
    expect(await lookupGrantRecipient(authClient({ data: { user: { ...user, email_confirmed_at: null } }, error: null }), "u")).toMatchObject({ state: "found", confirmed: false });
    // a "confirmed" flag in the profile is not a confirmation
    expect(await lookupGrantRecipient(authClient({ data: { user: { ...user, email_confirmed_at: null, user_metadata: { email_verified: true } } }, error: null }), "u")).toMatchObject({ confirmed: false });
    expect(await lookupGrantRecipient(authClient({ data: { user: null }, error: { status: 404 } }), "u")).toEqual({ state: "missing" });
    expect(await lookupGrantRecipient(authClient({ data: { user: null }, error: { code: "user_not_found" } }), "u")).toEqual({ state: "missing" });
    expect(await lookupGrantRecipient(authClient({ data: { user: null }, error: null }), "u")).toEqual({ state: "missing" });
    expect(await lookupGrantRecipient(authClient({ data: { user: { ...user, email: "" } }, error: null }), "u")).toEqual({ state: "missing" });
    expect(await lookupGrantRecipient(authClient({ data: null, error: { status: 500 } }), "u")).toEqual({ state: "error" });
    expect(await lookupGrantRecipient({ auth: { admin: { getUserById: async () => { throw new Error("x"); } } } }, "u")).toEqual({ state: "error" });
    expect(await lookupGrantRecipient({}, "u")).toEqual({ state: "error" });
  });

  it("end to end with the default lookup: the sender gets the profile name only, never the address's local part", async () => {
    const claim = fakeClient([row(1), row(2)]);
    const client = {
      ...claim.client,
      auth: { admin: { getUserById: async (id: string) => ({ data: { user: { email: id === "user-1" ? ADDRESS : OTHER_ADDRESS, email_confirmed_at: "2026-12-01T00:00:00Z", user_metadata: id === "user-1" ? { full_name: "أحمد" } : {} } }, error: null }) } },
    };
    const send = sendOk();
    await flushGrantEmails({ client, log: quiet, send, balance: async () => 651 } as any);
    const byAddress = Object.fromEntries(send.mock.calls.map((c) => [c[1], c[2]]));
    expect(byAddress[ADDRESS].Name).toBe("أحمد");
    expect(byAddress[OTHER_ADDRESS].Name).toBe("");
    expect(JSON.stringify(send.mock.calls.map((c) => c[2]))).not.toMatch(/another|someone|example/i);
  });
});

describe("runSignupBonusCron: counts only", () => {
  // every table read answers "nothing"; the sweep answers a counts object
  const emptyChain: any = new Proxy(function () {}, { get: (_t, p) => (p === "then" ? (res: any) => res({ data: [], error: null }) : emptyChain), apply: () => emptyChain });
  function cronClient(rows: GrantEmailClaimRow[]) {
    const claim = fakeClient(rows);
    return { client: { rpc: (name: string, args: any) => (name === "signup_bonus_sweep" ? Promise.resolve({ data: { granted: 0 }, error: null }) : claim.client.rpc(name, args)), from: () => emptyChain }, finishes: claim.finishes };
  }
  it("returns { sweep, alerts, emails: {claimed, sent, failed} } and nothing else in emails: no address, no name, no key", async () => {
    const { client } = cronClient([row(1), row(2, { kind: "welcome_gift" })]);
    const out = await runSignupBonusCron(client, { log: quiet, send: sendOk("re_1"), recipient: async () => found(), balance: async () => 651 } as any);
    expect(Object.keys(out).sort()).toEqual(["alerts", "emails", "sweep"]);
    expect(out.emails).toEqual({ claimed: 2, sent: 2, failed: 0 });
    const text = JSON.stringify(out);
    expect(text).not.toMatch(/example\.test|أحمد|grant-ref|user-1|re_1|@/);
  });
  it("a failing e-mail step never breaks the cron answer", async () => {
    const client = { rpc: (name: string) => (name === "grant_email_outbox_claim" ? Promise.reject(new Error("down")) : Promise.resolve({ data: null, error: null })), from: () => emptyChain };
    const out = await runSignupBonusCron(client, { log: quiet, send: sendOk() });
    expect(out.emails).toEqual({ claimed: 0, sent: 0, failed: 0, error: "rpc_error" });
  });
});

describe("sendPlatformEmail passes the provider id on, and nothing else changes", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = realFetch; vi.unstubAllEnvs(); });
  const stub = (body: unknown, ok = true) => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://project.example.test");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service-key-for-test");
    globalThis.fetch = vi.fn(async () => ({ ok, status: ok ? 200 : 502, json: async () => body })) as any;
  };
  it("{ok:true,id} → {ok:true,id}; no id, a null id, an odd id or an unreadable body → {ok:true} (the key is absent, not undefined)", async () => {
    stub({ ok: true, id: "re_123" });
    expect(await sendPlatformEmail("grant-personal", ADDRESS, {}, "grant-x-0")).toEqual({ ok: true, id: "re_123" });
    for (const body of [{ ok: true, id: null }, { ok: true }, { ok: true, id: "has space" }, { ok: true, id: 5 }]) {
      stub(body);
      const r = await sendPlatformEmail("grant-personal", ADDRESS, {});
      expect(r).toEqual({ ok: true });
      expect("id" in r).toBe(false);
    }
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://project.example.test");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service-key-for-test");
    globalThis.fetch = vi.fn(async () => ({ ok: true, status: 200, json: async () => { throw new Error("no body"); } })) as any;
    expect(await sendPlatformEmail("grant-personal", ADDRESS, {})).toEqual({ ok: true });
  });
  it("a refusal is still the same fixed reason", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://project.example.test");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service-key-for-test");
    globalThis.fetch = vi.fn(async () => ({ ok: false, status: 502, json: async () => ({ ok: false, error: "resend_rejected" }) })) as any;
    const quietErr = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(await sendPlatformEmail("grant-personal", ADDRESS, {})).toEqual({ ok: false, reason: "resend_rejected" });
    quietErr.mockRestore();
  });
});

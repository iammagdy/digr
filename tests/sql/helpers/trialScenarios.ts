import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { Client } from "pg";
import { scratchPgTarget } from "../localPg";

/**
 * DT-20261213-trial-points PR-B1: the trial-cap scenarios (PLAN v2.1 §4 tests 3-4, D-0612 G3/G4/G6), written once
 * and run twice: by `trial-gate.local-pg.test.ts` on a scratch database and by the mutant harness
 * (`trial-mutants.local-pg.test.ts`) on `mut_<n>` copies. Every failed check throws an `Invariant` with a fixed
 * `field`, so a mutant only counts when it breaks exactly the invariant it targets.
 */
export class Invariant extends Error {
  readonly kind = "invariant" as const;
  constructor(readonly field: string, message: string) {
    super(`invariant ${field}: ${message}`);
  }
}

export function inv(field: string, ok: boolean, message: string): void {
  if (!ok) throw new Invariant(field, message);
}

export async function connectTo(database: string): Promise<Client> {
  const t = scratchPgTarget();
  if (!t) throw new Error("no scratch PostgreSQL target (DIGR_TEST_PG)");
  const c = new Client({ host: t.host, port: Number(t.port), user: "postgres", database });
  c.on("error", () => undefined); // a copy dropped WITH (FORCE) ends its sessions; that is not a scenario failure
  await c.connect();
  // A blocked statement must fail the scenario, never hang the run.
  await c.query("SET statement_timeout = '20s'");
  return c;
}

export interface Ctx {
  database: string;
  a: Client;
  b: Client;
  open: () => Promise<Client>;
}

export type Scenario = (ctx: Ctx) => Promise<void>;

export const DEFAULT_LIMITS = {
  mode: "shadow", enabled: true, planSlots: 3, accountDayUsd: 0.4, poolModelUsd: 2, poolProviderUsd: 1,
  planEstModelUsd: 0.15, planEstProviderUsd: 0.02, runEstModelUsd: 0.05, runEstProviderUsd: 0.05, maxCallUsd: 0.4,
  maxOutputTokens: 8192, exemptUserIds: [] as string[],
};

type Json = Record<string, unknown>;

async function q<T = Json>(c: Client, sql: string, params: unknown[] = []): Promise<T[]> {
  return (await c.query(sql, params)).rows as T[];
}

async function val<T = unknown>(c: Client, sql: string, params: unknown[] = []): Promise<T> {
  const rows = await c.query({ text: sql, values: params, rowMode: "array" });
  return rows.rows[0]?.[0] as T;
}

const num = async (c: Client, sql: string, params: unknown[] = []) => Number(await val(c, sql, params));

async function rpc(c: Client, fn: string, ...args: unknown[]): Promise<Json> {
  const ph = args.map((_, i) => `$${i + 1}`).join(", ");
  return (await val<Json>(c, `SELECT public.${fn}(${ph})`, args)) ?? {};
}

const admit = (c: Client, mission: string, phase: "plan" | "run", attempt: string | null = null) =>
  rpc(c, "trial_admit_atomic", mission, phase, attempt);
const reserve = (c: Client, key: string, user: string, mission: string | null, phase: string | null, kind: string, bound: number) =>
  rpc(c, "trial_call_reserve_atomic", key, user, mission, phase, kind, bound);
const settle = (c: Client, key: string, actual: number | null) => rpc(c, "trial_call_settle_atomic", key, actual);
const publish = (c: Client, mission: string, patch: Json) => rpc(c, "trial_publish_plan_atomic", mission, JSON.stringify(patch));

const hex = (n: number) => randomUUID().replace(/-/g, "").slice(0, n);
const key = () => `call_${hex(16)}`;

/** Clean trial state, limits = defaults + mode enforce + overrides, grant switch off. */
export async function reset(c: Client, overrides: Partial<typeof DEFAULT_LIMITS> = {}): Promise<void> {
  await c.query(`TRUNCATE public.trial_calls, public.trial_admissions, public.trial_pool_trips, public.trial_alerts, public.trial_plan_slots`);
  await setLimits(c, { ...DEFAULT_LIMITS, mode: "enforce", ...overrides });
  await c.query(`UPDATE public.settings_private SET value = 'false'::jsonb WHERE key = 'signup_bonus_enabled'`);
}

async function setLimits(c: Client, value: Json): Promise<void> {
  await c.query(`INSERT INTO public.settings_private (key, value) VALUES ('trial_limits', $1::jsonb)
    ON CONFLICT (key) DO UPDATE SET value = excluded.value`, [JSON.stringify(value)]);
}

async function patchLimits(c: Client, patch: Json): Promise<void> {
  await c.query(`UPDATE public.settings_private SET value = value || $1::jsonb WHERE key = 'trial_limits'`, [JSON.stringify(patch)]);
}

interface UserOpts { email?: string; confirmed?: boolean; createdAt?: string }
async function newUser(c: Client, o: UserOpts = {}): Promise<string> {
  const id = randomUUID();
  await c.query(`INSERT INTO auth.users (id, email, email_confirmed_at, created_at) VALUES ($1, $2, $3, coalesce($4::timestamptz, now()))`,
    [id, o.email ?? `u${hex(10)}@example.com`, o.confirmed === false ? null : new Date().toISOString(), o.createdAt ?? null]);
  return id;
}

interface MissionOpts { status?: string; plan?: Json | null; createdBy?: string | null; jobId?: string | null; quoteId?: string | null; reserved?: number | null }
async function newMission(c: Client, user: string, o: MissionOpts = {}): Promise<string> {
  const id = `msn_${hex(20)}`;
  await c.query(`INSERT INTO public.missions (id, user_id, created_by, request_text, status, plan, job_id, quote_id, reserved_points)
    VALUES ($1, $2, $3, 'synthetic request', $4, $5::jsonb, $6, $7, $8)`,
    [id, user, o.createdBy === undefined ? user : o.createdBy, o.status ?? "planning", o.plan === undefined ? null : JSON.stringify(o.plan),
      o.jobId ?? null, o.quoteId ?? null, o.reserved ?? null]);
  return id;
}

async function approvedTopup(c: Client, user: string, withLedger = true, status = "approved"): Promise<void> {
  const id = `top_${hex(12)}`;
  await c.query(`INSERT INTO public.topups (id, user_id, amount_egp, reference, sender_name, sender_phone, receipt_file_id, status)
    VALUES ($1, $2, 100, $3, 'synthetic', '0100', 'file', $4)`, [id, user, `ref_${hex(12)}`, status]);
  if (withLedger) await c.query(`INSERT INTO public.credit_ledger (id, user_id, delta, type, note) VALUES ($1, $2, 1000, 'topup', 'seed')`, [id, user]);
}

/** A settled call of `usd` today (pool and, for a real user, account usage). */
async function spent(c: Client, user: string, kind: "model" | "provider", usd: number): Promise<void> {
  await c.query(`INSERT INTO public.trial_calls (id, user_id, kind, day, bound_usd, actual_usd, state, settled_at)
    VALUES ($1, $2, $3, (now() AT TIME ZONE 'utc')::date, $4, $4, 'settled', now())`, [key(), user, kind, usd]);
}
const filler = () => randomUUID();

interface Used { account_model: number; account_provider: number; pool_model: number; pool_provider: number }
async function used(c: Client, user: string): Promise<Used> {
  const [r] = await q<Record<keyof Used, string>>(c, `SELECT * FROM public.trial_used($1, (now() AT TIME ZONE 'utc')::date)`, [user]);
  return { account_model: Number(r.account_model), account_provider: Number(r.account_provider), pool_model: Number(r.pool_model), pool_provider: Number(r.pool_provider) };
}
const close = (x: number, y: number) => Math.abs(x - y) < 1e-9;
/** Key-order-free JSON (jsonb stores keys sorted by length, then bytes). */
const canon = (v: unknown): string => JSON.stringify(v, (_k, x) => (x && typeof x === "object" && !Array.isArray(x)
  ? Object.fromEntries(Object.entries(x as Json).sort(([p], [q2]) => (p < q2 ? -1 : p > q2 ? 1 : 0))) : x));
const counts = (c: Client) => q(c, `SELECT (SELECT count(*) FROM public.trial_calls) calls, (SELECT count(*) FROM public.trial_admissions) adms,
  (SELECT count(*) FROM public.trial_plan_slots) slots, (SELECT count(*) FROM public.trial_pool_trips) trips, (SELECT count(*) FROM public.trial_alerts) alerts`);
const slotsOf = (c: Client, user: string) => num(c, `SELECT count(*) FROM public.trial_plan_slots WHERE user_id = $1 AND state = 'priced'`, [user]);
const statusOf = (c: Client, m: string) => val<string>(c, `SELECT status FROM public.missions WHERE id = $1`, [m]);

const priced = (n = 1): Json => ({
  worker_id: null, lease_until: null, status: "plan_ready", plan: { price: { unitPricePoints: 4.1, reservePoints: 41 * n } },
  plan_public: { rows: n }, unit_price_points: 4.1, reserved_points: 41 * n,
});

/** Plan, then price: one planning admission, one publish, then the settle (the worker's happy path). */
async function pricePlan(c: Client, user: string): Promise<{ mission: string; adm: Json; pub: Json }> {
  const mission = await newMission(c, user);
  const adm = await admit(c, mission, "plan");
  const pub = adm.ok ? await publish(c, mission, priced()) : {};
  await rpc(c, "trial_settle_atomic", mission); // the worker's finally (runMissionSafely) closes the plan admission
  return { mission, adm, pub };
}

// ---------------------------------------------------------------- test 3: T0 scope
export const t0Scope: Scenario = async ({ a }) => {
  await reset(a);
  const guest = await newUser(a, { email: `guest_${hex(32)}@diger.tech`, confirmed: false });
  const unconfirmed = await newUser(a, { confirmed: false });
  const pending = await newUser(a);
  const granted = await newUser(a);
  await a.query(`INSERT INTO public.credit_ledger (id, user_id, delta, type, note) VALUES ($1, $2, 300, 'grant', 'signup')`, [`signup_${granted}`, granted]);
  const promo = await newUser(a);
  await a.query(`INSERT INTO public.credit_ledger (id, user_id, delta, type, note) VALUES ($1, $2, 50, 'grant', 'promo')`, [`promo_${hex(8)}`, promo]);
  const paying = await newUser(a);
  await approvedTopup(a, paying);
  const halfApproved = await newUser(a);
  await approvedTopup(a, halfApproved, false);
  const ledgerOnly = await newUser(a);
  await a.query(`INSERT INTO public.credit_ledger (id, user_id, delta, type, note) VALUES ($1, $2, 100, 'topup', 'seed')`, [`top_${hex(8)}`, ledgerOnly]);
  const pendingTopup = await newUser(a);
  await approvedTopup(a, pendingTopup, false, "pending");
  const rejected = await newUser(a);
  await approvedTopup(a, rejected, false, "rejected");
  const exempt = await newUser(a);
  await patchLimits(a, { exemptUserIds: [exempt] });
  const isTrial = (u: string) => val<boolean>(a, `SELECT public.trial_account($1)`, [u]);
  for (const [name, u] of Object.entries({ guest, unconfirmed, pending, granted, promo, pendingTopup, rejected })) {
    inv("trial_scope", (await isTrial(u)) === true, `${name} must be trial`);
  }
  for (const [name, u] of Object.entries({ paying, halfApproved, ledgerOnly, exempt })) {
    inv("trial_scope", (await isTrial(u)) === false, `${name} must not be trial`);
  }
  await patchLimits(a, { enabled: false });
  inv("trial_scope", (await isTrial(guest)) === false, "trial_limits.enabled=false turns the trial off");
};

// ---------------------------------------------------------------- test 3: slots (CTO rule)
export const needsInputTakesNoSlot: Scenario = async ({ a }) => {
  await reset(a);
  const u = await newUser(a);
  const m = await newMission(a, u);
  inv("needs_input_admit", (await admit(a, m, "plan")).ok === true, "planning admission");
  for (const k of [key(), key()]) {
    inv("needs_input_call", (await reserve(a, k, u, m, "plan", "model", 0.1)).ok === true, "model call admitted");
    await settle(a, k, 0.1);
  }
  await a.query(`UPDATE public.missions SET status = 'needs_input' WHERE id = $1`, [m]);
  await rpc(a, "trial_settle_atomic", m);
  inv("slot_count", (await num(a, `SELECT count(*) FROM public.trial_plan_slots`)) === 0, "a needs_input turn takes no slot");
  const us = await used(a, u);
  // 0.20 of calls is past the 0.15 model estimate, so the used model figure is the two calls themselves.
  inv("needs_input_used", close(us.account_model, 0.2) && close(us.account_provider, 0.02), `two settled calls counted: ${JSON.stringify(us)}`);
};

export const slotsThreePlans: Scenario = async ({ a }) => {
  await reset(a);
  const u = await newUser(a);
  const first = await pricePlan(a, u);
  for (let i = 0; i < 2; i += 1) await pricePlan(a, u);
  inv("priced_slots", (await slotsOf(a, u)) === 3, "prices 1-3 claim slots");
  const fourth = await newMission(a, u);
  const adm4 = await admit(a, fourth, "plan");
  inv("plan_admission_refused", adm4.ok === false && adm4.reason === "plans", `4th planning admission: ${JSON.stringify(adm4)}`);
  const pub4 = await publish(a, fourth, priced());
  inv("priced_slots", pub4.ok === false && pub4.reason === "plans", `4th publish: ${JSON.stringify(pub4)}`);
  inv("priced_slots", (await slotsOf(a, u)) === 3 && (await statusOf(a, fourth)) === "planning", "4th price not published, no 4th slot");
  const again = await publish(a, first.mission, priced(2));
  inv("reprice_slot", again.ok === true && (await slotsOf(a, u)) === 3, "a re-price keeps its one slot");
  inv("reprice_slot", Number(await val(a, `SELECT reserved_points FROM public.missions WHERE id = $1`, [first.mission])) === 82, "re-price stored");
};

// ---------------------------------------------------------------- test 3: over-estimate work
export const overEstimate: Scenario = async ({ a }) => {
  // PLAN §4: used 0.23, plan est 0.17, calls 0.10 + 0.07. Est is per kind (B2 est_model/est_provider), so the
  // 0.17 is set on the model side for this case.
  await reset(a, { planEstModelUsd: 0.17, planEstProviderUsd: 0 });
  const u = await newUser(a);
  await spent(a, u, "model", 0.23);
  const m = await newMission(a, u);
  inv("over_estimate", (await admit(a, m, "plan")).ok === true, "0.23 + 0.17 = 0.40 admits");
  // The open admission's unspent estimate (0.17) counts as used: a second plan of the same user does not fit.
  const second = await admit(a, await newMission(a, u), "plan");
  inv("over_estimate", second.ok === false && second.reason === "account_day", `second plan while 0.17 is held: ${JSON.stringify(second)}`);
  inv("over_estimate", (await reserve(a, key(), u, m, "plan", "model", 0.1)).ok === true, "call 0.10 inside the estimate");
  inv("over_estimate", (await reserve(a, key(), u, m, "plan", "model", 0.07)).ok === true, "call 0.07 inside the estimate");
  const next = await reserve(a, key(), u, m, "plan", "model", 0.05);
  inv("over_estimate", next.ok === false && next.reason === "account_day", `0.05 past the estimate: ${JSON.stringify(next)}`);
  const us = await used(a, u);
  inv("over_estimate", us.account_model + us.account_provider <= 0.4 + 1e-9, `final used ${JSON.stringify(us)}`);
};

// ---------------------------------------------------------------- test 3: cross-midnight + B1 resume
export const crossMidnight: Scenario = async ({ a }) => {
  await reset(a);
  const u = await newUser(a);
  const m = await newMission(a, u, { status: "executing", jobId: `job_quote_${hex(32)}` });
  await a.query(`INSERT INTO public.trial_admissions (mission_id, user_id, phase, day, est_model, est_provider, attempt_id)
    VALUES ($1, $2, 'run', (now() AT TIME ZONE 'utc')::date - 1, 0.30, 0.30, 'att_y')`, [m, u]);
  await spent(a, filler(), "model", 2);
  const k1 = key();
  const refused = await reserve(a, k1, u, m, "run", "model", 0.1);
  inv("stale_admission_admitted", refused.ok === false && refused.reason === "pool_model", `yesterday's admission must not admit: ${JSON.stringify(refused)}`);
  inv("stale_admission_admitted", (await num(a, `SELECT count(*) FROM public.trial_calls WHERE id = $1`, [k1])) === 0, "refused: no call row");
  await a.query(`DELETE FROM public.trial_calls WHERE user_id <> $1`, [u]);
  const k2 = key();
  const ok = await reserve(a, k2, u, m, "run", "model", 0.1);
  inv("resume_admission", ok.ok === true, `with room today: ${JSON.stringify(ok)}`);
  const [row] = await q<{ day_ok: boolean; resume: boolean; n: string }>(a, `SELECT a.day = (now() AT TIME ZONE 'utc')::date AS day_ok, a.resume,
      (SELECT count(*) FROM public.trial_admissions x WHERE x.mission_id = $1 AND x.day = (now() AT TIME ZONE 'utc')::date) AS n
    FROM public.trial_calls c JOIN public.trial_admissions a ON a.id = c.admission_id WHERE c.id = $2`, [m, k2]);
  inv("resume_admission", !!row && row.day_ok && row.resume === true && Number(row.n) === 1, `a NEW resume admission dated today: ${JSON.stringify(row)}`);
};

// ---------------------------------------------------------------- test 3: model pool full / provider free
export const poolSplit: Scenario = async ({ a }) => {
  await reset(a);
  const u = await newUser(a);
  await spent(a, filler(), "model", 2);
  const m1 = await reserve(a, key(), u, null, null, "model", 0.01);
  const p1 = await reserve(a, key(), u, null, null, "provider", 0.01);
  inv("pool_split", m1.ok === false && m1.reason === "pool_model", `model pool full: ${JSON.stringify(m1)}`);
  inv("pool_split", p1.ok === true, `provider pool free: ${JSON.stringify(p1)}`);
  await reset(a);
  const v = await newUser(a);
  await spent(a, filler(), "provider", 1);
  const p2 = await reserve(a, key(), v, null, null, "provider", 0.01);
  const m2 = await reserve(a, key(), v, null, null, "model", 0.01);
  inv("pool_split", p2.ok === false && p2.reason === "pool_provider", `provider pool full: ${JSON.stringify(p2)}`);
  inv("pool_split", m2.ok === true, `model pool free: ${JSON.stringify(m2)}`);
};

// ---------------------------------------------------------------- test 3: edge
export const edge: Scenario = async ({ a }) => {
  await reset(a);
  const u = await newUser(a);
  await spent(a, u, "model", 0.3);
  const exact = await reserve(a, key(), u, null, null, "model", 0.1);
  inv("edge_fit", exact.ok === true, `used + bound = cap exactly admits: ${JSON.stringify(exact)}`);
  const v = await newUser(a);
  await spent(a, v, "model", 0.300001);
  const over = await reserve(a, key(), v, null, null, "model", 0.1);
  inv("edge_fit", over.ok === false && over.reason === "account_day", `cap + 0.000001 refuses: ${JSON.stringify(over)}`);
  const big = await reserve(a, key(), await newUser(a), null, null, "model", 0.400001);
  inv("edge_fit", big.ok === false && big.reason === "bound_invalid", "a bound over maxCallUsd is refused");
};

// ---------------------------------------------------------------- test 3: settle
export const settleRules: Scenario = async ({ a }) => {
  await reset(a);
  const u = await newUser(a);
  const k1 = key();
  await reserve(a, k1, u, null, null, "model", 0.1);
  await settle(a, k1, 0.04);
  inv("settle_actual", close((await used(a, u)).account_model, 0.04), "actual < bound: used drops to actual");
  const k2 = key();
  await reserve(a, k2, u, null, null, "model", 0.1);
  await settle(a, k2, null);
  inv("unknown_actual", close((await used(a, u)).account_model, 0.14), "null actual: the bound counts");
  inv("settle_replay", (await settle(a, k2, 0.01)).replay === true && close((await used(a, u)).account_model, 0.14), "second settle replays");
  const payer = await newUser(a);
  await approvedTopup(a, payer);
  const k3 = key();
  await reserve(a, k3, u, null, null, "model", 0.1);
  await settle(a, k3, 0.2);
  inv("overrun_trip", (await num(a, `SELECT count(*) FROM public.trial_pool_trips WHERE call_id = $1`, [k3])) === 1, "overrun writes a trip");
  inv("overrun_trip", (await num(a, `SELECT count(*) FROM public.trial_alerts WHERE reason = 'overrun' AND call_id = $1`, [k3])) === 1, "and an alert");
  const later = await reserve(a, key(), await newUser(a), null, null, "provider", 0.01);
  inv("overrun_trip", later.ok === false && later.reason === "pool_tripped", `later trial call: ${JSON.stringify(later)}`);
  const pay = await reserve(a, key(), payer, null, null, "model", 0.1);
  inv("overrun_trip", pay.ok === true && pay.trial === false, "a paying call is unaffected");
};

// ---------------------------------------------------------------- test 3: run estimate from DB
export const runEstimate: Scenario = async ({ a }) => {
  // PLAN §4 expects est exactly 0.12 / 0.03; with the default floor runEstProviderUsd 0.05 the B4.1 rule
  // greatest(stored, setting) gives 0.05, so the floors are lowered here and the floor itself is checked below.
  await reset(a, { runEstModelUsd: 0.01, runEstProviderUsd: 0.01 });
  await a.query(`INSERT INTO public.agent_settings (key, value) VALUES ('mission_pricing', '{"markup": 25}'::jsonb)
    ON CONFLICT (key) DO UPDATE SET value = excluded.value`);
  const u = await newUser(a);
  const m = await newMission(a, u, { status: "plan_ready", plan: { price: { modelCostUsd: 0.12, providerCostUsd: 0.03 } }, reserved: 5500 });
  inv("run_est", (await admit(a, m, "run", "att1")).ok === true, "run admitted");
  const [e] = await q<{ est_model: string; est_provider: string }>(a, `SELECT est_model, est_provider FROM public.trial_admissions WHERE mission_id = $1`, [m]);
  inv("run_est", Number(e.est_model) === 0.12 && Number(e.est_provider) === 0.03, `est from the plan: ${JSON.stringify(e)}`);
  await patchLimits(a, { runEstModelUsd: 0.05, runEstProviderUsd: 0.05 });
  const low = await newMission(a, u, { status: "plan_ready", plan: { price: { modelCostUsd: 0.01 } } });
  await admit(a, low, "run", "att2");
  const [f] = await q<{ est_model: string; est_provider: string }>(a, `SELECT est_model, est_provider FROM public.trial_admissions WHERE mission_id = $1`, [low]);
  inv("run_est", Number(f.est_model) === 0.05 && Number(f.est_provider) === 0.05, `floored at the settings: ${JSON.stringify(f)}`);
};

// ---------------------------------------------------------------- test 3: trial scope v2.1 (slots carry over)
export const scopeV21: Scenario = async ({ a }) => {
  await reset(a);
  const guest = await newUser(a, { email: `guest_${hex(32)}@diger.tech`, confirmed: false });
  for (let i = 0; i < 3; i += 1) inv("guest_slots", (await pricePlan(a, guest)).pub.ok === true, `guest plan ${i + 1}`);
  const g4 = await pricePlan(a, guest);
  inv("guest_slots", g4.adm.ok === false && g4.adm.reason === "plans", "guest 4th planning admission refused");
  inv("guest_slots", (await publish(a, g4.mission, priced())).reason === "plans", "guest 4th publish refused");
  // The guest converts: same user id, real address, confirmed. Its count carries over.
  await a.query(`UPDATE auth.users SET email = $2, email_confirmed_at = now() WHERE id = $1`, [guest, `real${hex(8)}@example.com`]);
  inv("guest_slots", (await pricePlan(a, guest)).adm.reason === "plans", "a converted guest keeps its count");
  const real = await newUser(a, { confirmed: false });
  for (let i = 0; i < 2; i += 1) await pricePlan(a, real);
  await a.query(`UPDATE auth.users SET email_confirmed_at = now() WHERE id = $1`, [real]);
  await a.query(`INSERT INTO public.credit_ledger (id, user_id, delta, type, note) VALUES ($1, $2, 300, 'grant', 'signup')`, [`signup_${real}`, real]);
  inv("confirm_no_reset", (await pricePlan(a, real)).pub.ok === true, "one more after confirming");
  inv("confirm_no_reset", (await pricePlan(a, real)).adm.reason === "plans", "then refused (no reset)");
};

// ---------------------------------------------------------------- test 3: paying account (Checked item)
export const payingAccount: Scenario = async ({ a, b }) => {
  await reset(a);
  await spent(a, filler(), "model", 2);
  await a.query(`INSERT INTO public.trial_pool_trips (day, reason) VALUES ((now() AT TIME ZONE 'utc')::date, 'overrun')`);
  const payer = await newUser(a);
  await approvedTopup(a, payer);
  const plimits = await val<string>(a, `SELECT value::text FROM public.settings_private WHERE key = 'provider_limits'`);
  const before = JSON.stringify(await counts(a));
  const m = await newMission(a, payer);
  await b.query("BEGIN");
  try {
    const r1 = await rpc(b, "trial_call_reserve_atomic", key(), payer, m, "plan", "model", 0.1);
    const r2 = await rpc(b, "trial_admit_atomic", m, "plan", null);
    const locks = await num(b, `SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' AND pid = pg_backend_pid()`);
    inv("paying_lock", locks === 0, `a paying account takes no trial_pool lock (${locks} advisory locks held)`);
    inv("paying_rows", r1.trial === false && r1.ok === true && r2.trial === false && r2.ok === true, `trial:false ${JSON.stringify([r1, r2])}`);
    const r3 = await rpc(b, "trial_publish_plan_atomic", m, JSON.stringify(priced()));
    inv("paying_rows", r3.ok === true && r3.trial === false, `publish: ${JSON.stringify(r3)}`);
    await b.query("COMMIT");
  } catch (e) {
    await b.query("ROLLBACK");
    throw e;
  }
  inv("paying_rows", JSON.stringify(await counts(a)) === before, "trial tables unchanged");
  inv("paying_rows", (await val<string>(a, `SELECT value::text FROM public.settings_private WHERE key = 'provider_limits'`)) === plimits, "provider_limits byte-identical");
  inv("paying_rows", (await statusOf(a, m)) === "plan_ready", "the paying publish still updates the mission");
};

// ---------------------------------------------------------------- test 4: race (two backends, one headroom)
export const raceOneHeadroom: Scenario = async ({ a, b }) => {
  await reset(a, { poolModelUsd: 0.15 });
  const u1 = await newUser(a);
  const u2 = await newUser(a);
  const pa = await num(a, "SELECT pg_backend_pid()");
  const pb = await num(b, "SELECT pg_backend_pid()");
  inv("race_setup", pa !== pb, "two different backends");
  await a.query("BEGIN");
  let ra: Json = {};
  let rbPromise: Promise<Json> | null = null;
  try {
    ra = await rpc(a, "trial_call_reserve_atomic", key(), u1, null, null, "model", 0.1);
    rbPromise = rpc(b, "trial_call_reserve_atomic", key(), u2, null, null, "model", 0.1);
    let blocked = false;
    const until = Date.now() + 6000;
    while (Date.now() < until && !blocked) {
      blocked = (await val<boolean>(await sideConn(a), `SELECT $1::int = ANY (pg_blocking_pids($2::int))`, [pa, pb])) === true;
      if (!blocked) await new Promise((r) => setTimeout(r, 50));
    }
    const settledEarly = await Promise.race([rbPromise.then(() => true), new Promise((r) => setTimeout(() => r(false), 10))]);
    inv("pool_day_used", blocked && settledEarly === false, `B must wait on A's pool lock (blocked=${blocked})`);
    await a.query("COMMIT");
  } catch (e) {
    await a.query("ROLLBACK").catch(() => undefined);
    if (rbPromise) await rbPromise.catch(() => undefined);
    throw e;
  }
  const rb = await rbPromise!;
  const okCount = [ra, rb].filter((r) => r.ok === true).length;
  const pool = (await used(a, u1)).pool_model;
  inv("pool_day_used", okCount === 1 && pool <= 0.15 + 1e-9, `exactly one admitted (${JSON.stringify([ra, rb])}), pool ${pool}`);
};

let side: { owner: Client; c: Client } | null = null;
/** A third connection for pg_blocking_pids polling (it must not be A or B). */
async function sideConn(a: Client): Promise<Client> {
  if (side && side.owner === a) return side.c;
  if (side) await side.c.end().catch(() => undefined);
  const database = await val<string>(a, "SELECT current_database()");
  side = { owner: a, c: await connectTo(database) };
  return side.c;
}
export async function closeSide(): Promise<void> {
  if (side) await side.c.end().catch(() => undefined);
  side = null;
}

// ---------------------------------------------------------------- test 4: 10 parallel, headroom 3
export const parallelTen: Scenario = async ({ a, open }) => {
  await reset(a, { poolModelUsd: 0.3 });
  const users = await Promise.all(Array.from({ length: 10 }, () => newUser(a)));
  const conns = await Promise.all(users.map(() => open()));
  try {
    const results = await Promise.all(users.map((u, i) => rpc(conns[i], "trial_call_reserve_atomic", key(), u, null, null, "model", 0.1)));
    const admitted = results.filter((r) => r.ok === true).length;
    const open3 = await num(a, `SELECT count(*) FROM public.trial_calls WHERE state = 'open'`);
    const sum = await num(a, `SELECT coalesce(sum(bound_usd), 0) FROM public.trial_calls`);
    inv("pool_model_used", admitted === 3 && open3 === 3 && sum <= 0.3 + 1e-9, `admitted ${admitted}, open ${open3}, sum ${sum}`);
  } finally {
    await Promise.all(conns.map((c) => c.end().catch(() => undefined)));
  }
};

// ---------------------------------------------------------------- D-0612 G3: publish allow-list per call site
/** The exact field set of each publish site in agent/src/runMission.ts (as of 96436948), plus the store's updated_at. */
export const PUBLISH_SITES: Record<string, Json> = {
  "runMission.ts:637": { worker_id: null, lease_until: null, status: "plan_ready", plan: { price: { unitPricePoints: 3.3, reservePoints: 66 }, v: 637 }, plan_public: { v: 637 }, unit_price_points: 3.3, reserved_points: 66, updated_at: "2026-12-13T10:00:00.000Z" },
  "runMission.ts:1454": { worker_id: null, lease_until: null, status: "plan_ready", plan: { price: { unitPricePoints: 2.5, reservePoints: 50 }, v: 1454 }, plan_public: { v: 1454 }, unit_price_points: 2.5, reserved_points: 50, updated_at: "2026-12-13T10:00:01.000Z" },
  "runMission.ts:1568": { worker_id: null, lease_until: null, status: "plan_ready", plan: { price: { unitPricePoints: 1.75, reservePoints: 35 }, v: 1568 }, plan_public: { v: 1568 }, unit_price_points: 1.75, reserved_points: 35, planning_llm_usd: 0.012345, updated_at: "2026-12-13T10:00:02.000Z" },
  "runMission.ts:2073": { planning_llm_usd: 0.054321, worker_id: null, lease_until: null, status: "plan_ready", plan: { price: { unitPricePoints: 4.1, reservePoints: 82 }, v: 2073 }, plan_public: { v: 2073 }, unit_price_points: 4.1, reserved_points: 82, updated_at: "2026-12-13T10:00:03.000Z" },
};

export const publishAllowList: Scenario = async ({ a }) => {
  await reset(a, { planSlots: 10 });
  const u = await newUser(a);
  for (const [site, patch] of Object.entries(PUBLISH_SITES)) {
    const m = await newMission(a, u);
    await a.query(`UPDATE public.missions SET worker_id = 'w1', lease_until = now() + interval '1 minute', planning_llm_usd = 0.5 WHERE id = $1`, [m]);
    const r = await publish(a, m, patch);
    inv("publish_row", r.ok === true && r.trial === true, `${site}: ${JSON.stringify(r)}`);
    const [row] = await q<Json>(a, `SELECT status, plan, plan_public, unit_price_points::float8 u, reserved_points::float8 r, planning_llm_usd::float8 l,
      worker_id, lease_until, updated_at = $2::timestamptz AS at_ok FROM public.missions WHERE id = $1`, [m, patch.updated_at]);
    const expectLlm = typeof patch.planning_llm_usd === "number" ? patch.planning_llm_usd : 0.5;
    inv("publish_row", row.status === "plan_ready" && canon(row.plan) === canon(patch.plan)
      && canon(row.plan_public) === canon(patch.plan_public) && row.u === patch.unit_price_points
      && row.r === patch.reserved_points && close(Number(row.l), expectLlm) && row.worker_id === null && row.lease_until === null
      && row.at_ok === true, `${site} stored row: ${JSON.stringify(row)}`);
  }
  const m = await newMission(a, u);
  const before = JSON.stringify(await counts(a));
  for (const bad of [
    { ...PUBLISH_SITES["runMission.ts:637"], summary_ar: "x" },
    { ...PUBLISH_SITES["runMission.ts:637"], user_id: u },
    { ...PUBLISH_SITES["runMission.ts:637"], unit_price_points: "abc" },
    { ...PUBLISH_SITES["runMission.ts:637"], status: "approved" },
  ]) {
    let raised = false;
    try { await publish(a, m, bad); } catch { raised = true; }
    inv("publish_unknown_key", raised, `must raise: ${Object.keys(bad).join(",")}`);
  }
  inv("publish_unknown_key", JSON.stringify(await counts(a)) === before && (await statusOf(a, m)) === "planning", "nothing written");
};

// ---------------------------------------------------------------- B3: fault after the slot insert rolls back
export const publishFault: Scenario = async ({ a }) => {
  await reset(a);
  const u = await newUser(a);
  const m = await newMission(a, u);
  await a.query(`CREATE OR REPLACE FUNCTION public.trial_scratch_fault() RETURNS trigger LANGUAGE plpgsql AS $f$
    BEGIN IF NEW.status = 'plan_ready' AND NEW.request_text = 'synthetic request' AND current_setting('trial.fault', true) = 'on' THEN
      RAISE EXCEPTION 'scratch fault'; END IF; RETURN NEW; END $f$`);
  await a.query(`DROP TRIGGER IF EXISTS trial_scratch_fault ON public.missions; CREATE TRIGGER trial_scratch_fault BEFORE UPDATE ON public.missions
    FOR EACH ROW EXECUTE FUNCTION public.trial_scratch_fault()`);
  await a.query(`SET trial.fault = 'on'`);
  let raised = false;
  try { await publish(a, m, priced()); } catch { raised = true; } finally {
    await a.query(`RESET trial.fault`);
    await a.query(`DROP TRIGGER IF EXISTS trial_scratch_fault ON public.missions`);
  }
  inv("publish_rollback", raised && (await slotsOf(a, u)) === 0 && (await statusOf(a, m)) === "planning", "0 slots, not plan_ready");
};

// ---------------------------------------------------------------- B3: two backends, last slot
export const publishRace: Scenario = async ({ a, b }) => {
  await reset(a);
  const u = await newUser(a);
  await pricePlan(a, u);
  await pricePlan(a, u);
  const m1 = await newMission(a, u);
  const m2 = await newMission(a, u);
  const [r1, r2] = await Promise.all([publish(a, m1, priced()), publish(b, m2, priced())]);
  const ready = [await statusOf(a, m1), await statusOf(a, m2)].filter((s) => s === "plan_ready").length;
  const refused = [r1, r2].filter((r) => r.ok === false && r.reason === "plans").length;
  inv("publish_race", ready === 1 && refused === 1 && (await slotsOf(a, u)) === 3, `one wins: ${JSON.stringify([r1, r2])}`);
};

// ---------------------------------------------------------------- B6: release only on proof
export const releaseProof: Scenario = async ({ a }) => {
  await reset(a);
  const u = await newUser(a);
  const plan = { price: { modelCostUsd: 0.05 } };
  const m = await newMission(a, u, { status: "plan_ready", plan });
  await admit(a, m, "run", "att_A");
  inv("release_proof", (await rpc(a, "trial_release_admission_atomic", m, "att_B")).released === false, "another attempt: not_proved");
  inv("release_proof", (await rpc(a, "trial_release_admission_atomic", m, "att_A")).released === true, "the owner, clean: released");
  const withJob = await newMission(a, u, { status: "plan_ready", plan });
  await admit(a, withJob, "run", "att_C");
  await a.query(`UPDATE public.missions SET job_id = 'job_x' WHERE id = $1`, [withJob]);
  inv("release_proof", (await rpc(a, "trial_release_admission_atomic", withJob, "att_C")).released === false, "job set: not_proved");
  const quote = `quote_${hex(24)}`;
  const withHold = await newMission(a, u, { status: "plan_ready", plan, quoteId: quote });
  await admit(a, withHold, "run", "att_D");
  await a.query(`INSERT INTO public.credit_ledger (id, user_id, delta, type, note) VALUES ('res_job_quote_' || md5($1), $2, -10, 'reserve', 'hold')`, [quote, u]);
  inv("release_proof", (await rpc(a, "trial_release_admission_atomic", withHold, "att_D")).released === false, "a res_ hold exists: not_proved");
  const approved = await newMission(a, u, { status: "plan_ready", plan });
  await admit(a, approved, "run", "att_E");
  await a.query(`UPDATE public.missions SET status = 'approved' WHERE id = $1`, [approved]);
  inv("release_proof", (await rpc(a, "trial_release_admission_atomic", approved, "att_E")).released === false, "approved: not_proved");
  inv("release_proof", (await num(a, `SELECT count(*) FROM public.trial_admissions WHERE state = 'open'`)) === 3, "the unproved ones stay counted");
};

// ---------------------------------------------------------------- B4.4 settle closes ended phases only
export const settleAdmissions: Scenario = async ({ a }) => {
  await reset(a);
  const u = await newUser(a);
  const m = await newMission(a, u);
  await admit(a, m, "plan");
  inv("settle_close", Number((await rpc(a, "trial_settle_atomic", m)).closed) === 0, "planning: plan admission stays open");
  await publish(a, m, priced());
  inv("settle_close", Number((await rpc(a, "trial_settle_atomic", m)).closed) === 1, "plan_ready: plan admission closes");
  await admit(a, m, "run", "att1");
  await a.query(`UPDATE public.missions SET status = 'executing' WHERE id = $1`, [m]);
  inv("settle_close", Number((await rpc(a, "trial_settle_atomic", m)).closed) === 0, "executing: run admission stays open");
  await a.query(`UPDATE public.missions SET status = 'completed' WHERE id = $1`, [m]);
  inv("settle_close", Number((await rpc(a, "trial_settle_atomic", m)).closed) === 1, "completed: run admission closes");
};

// ---------------------------------------------------------------- D-0612 G4: shadow twins (one per refusal)
const shadowAlert = (c: Client, reason: string) => num(c, `SELECT count(*) FROM public.trial_alerts WHERE reason = $1`, [`shadow:${reason}`]);

export const shadowTwins: Scenario = async ({ a }) => {
  // trip → call admitted, recorded with would_refuse
  await reset(a, { mode: "shadow" });
  const u = await newUser(a);
  await a.query(`INSERT INTO public.trial_pool_trips (day, reason) VALUES ((now() AT TIME ZONE 'utc')::date, 'overrun')`);
  const k = key();
  const t = await reserve(a, k, u, null, null, "model", 0.1);
  inv("shadow_admits", t.ok === true && t.would_refuse === "pool_tripped", `trip: ${JSON.stringify(t)}`);
  inv("shadow_admits", (await val<string>(a, `SELECT would_refuse FROM public.trial_calls WHERE id = $1`, [k])) === "pool_tripped", "trip recorded");
  // account day on a call
  await reset(a, { mode: "shadow" });
  const v = await newUser(a);
  await spent(a, v, "model", 0.35);
  const ad = await reserve(a, key(), v, null, null, "model", 0.1);
  inv("shadow_admits", ad.ok === true && ad.would_refuse === "account_day", `account_day: ${JSON.stringify(ad)}`);
  // plan slot at publish and at planning admission
  await reset(a, { mode: "shadow" });
  const w = await newUser(a);
  for (let i = 0; i < 3; i += 1) await pricePlan(a, w);
  const fourth = await pricePlan(a, w);
  inv("shadow_admits", fourth.adm.ok === true && fourth.adm.would_refuse === "plans", `4th planning admission: ${JSON.stringify(fourth.adm)}`);
  inv("shadow_admits", fourth.pub.ok === true && fourth.pub.would_refuse === "plans", `4th publish: ${JSON.stringify(fourth.pub)}`);
  inv("shadow_admits", (await statusOf(a, fourth.mission)) === "plan_ready" && (await slotsOf(a, w)) === 4 && (await shadowAlert(a, "plans")) === 2,
    "published, 4 slots, two shadow:plans rows");
  // the approval 429 (run admission over the account day)
  await reset(a, { mode: "shadow" });
  const x = await newUser(a);
  await spent(a, x, "model", 0.38);
  const ap = await newMission(a, x, { status: "plan_ready", plan: { price: { modelCostUsd: 0.05 } } });
  const run = await admit(a, ap, "run", "att1");
  inv("shadow_admits", run.ok === true && run.would_refuse === "account_day" && (await shadowAlert(a, "account_day")) === 1, `approval: ${JSON.stringify(run)}`);
  // and the same cases in enforce refuse (the twins' counterpart)
  await reset(a);
  const y = await newUser(a);
  await spent(a, y, "model", 0.38);
  const ap2 = await newMission(a, y, { status: "plan_ready", plan: { price: { modelCostUsd: 0.05 } } });
  const run2 = await admit(a, ap2, "run", "att1");
  inv("shadow_admits", run2.ok === false && run2.reason === "account_day" && (await num(a, `SELECT count(*) FROM public.trial_alerts`)) === 0, `enforce refuses: ${JSON.stringify(run2)}`);
};

// ---------------------------------------------------------------- D-0612 G6: grant and backfill stay off until enforce
async function grantUser(c: Client, createdAt?: string): Promise<string> {
  return newUser(c, { email: `g${hex(10)}@example.com`, createdAt });
}
const signupRows = (c: Client, u: string) => num(c, `SELECT count(*) FROM public.credit_ledger WHERE id = $1`, [`signup_${u}`]);

export const grantModeGate: Scenario = async ({ a }) => {
  await reset(a, { mode: "shadow" });
  await a.query(`UPDATE public.settings_private SET value = 'true'::jsonb WHERE key = 'signup_bonus_enabled'`);
  await a.query(`UPDATE public.settings_private SET value = '100000'::jsonb WHERE key = 'signup_bonus_daily_cap'`);
  const u = await grantUser(a);
  const r = await rpc(a, "grant_signup_bonus_atomic", u, "dashboard");
  inv("grant_mode_gate", r.granted === false && r.reason === "disabled" && (await signupRows(a, u)) === 0, `shadow: ${JSON.stringify(r)}`);
  await patchLimits(a, { mode: "enforce" });
  const r2 = await rpc(a, "grant_signup_bonus_atomic", u, "dashboard");
  inv("grant_mode_gate", r2.granted === true && (await signupRows(a, u)) === 1, `enforce: ${JSON.stringify(r2)}`);
  await a.query(`DELETE FROM public.settings_private WHERE key = 'trial_limits'`);
  const v = await grantUser(a);
  const r3 = await rpc(a, "grant_signup_bonus_atomic", v, "dashboard");
  await reset(a);
  inv("grant_mode_gate", r3.granted === false && r3.reason === "disabled", `no trial_limits row: ${JSON.stringify(r3)}`);
};

export const backfillModeGate: Scenario = async ({ a }) => {
  await reset(a, { mode: "shadow" });
  await a.query(`UPDATE public.settings_private SET value = 'true'::jsonb WHERE key = 'signup_bonus_enabled'`);
  await a.query(`UPDATE public.settings_private SET value = '100000'::jsonb WHERE key = 'signup_bonus_daily_cap'`);
  const u = await grantUser(a, "2020-01-01T00:00:00Z");
  const events = () => num(a, `SELECT count(*) FROM public.signup_bonus_events WHERE user_id = $1`, [u]);
  const claims = () => num(a, `SELECT count(*) FROM public.signup_bonus_claims WHERE user_id = $1`, [u]);
  const [e0, c0] = [await events(), await claims()]; // the confirm trigger may log its own 'disabled' event
  const real = await rpc(a, "signup_bonus_backfill", 1000, false);
  inv("backfill_mode_gate", real.disabled === true && real.granted === 0 && (await events()) === e0 && (await claims()) === c0 && (await signupRows(a, u)) === 0,
    `shadow real run: ${JSON.stringify(real)}`);
  const dry = await rpc(a, "signup_bonus_backfill", 1000, true);
  inv("backfill_mode_gate", dry.dry_run === true && Number(dry.candidates) >= 1, `dry run still counts: ${JSON.stringify(dry)}`);
  await patchLimits(a, { mode: "enforce" });
  const real2 = await rpc(a, "signup_bonus_backfill", 1000, false);
  await reset(a);
  inv("backfill_mode_gate", real2.disabled !== true && (await signupRows(a, u)) === 1, `enforce real run grants: ${JSON.stringify(real2)}`);
};

// ---------------------------------------------------------------- CR-G2-B1 D-1: only an ADMIN-created mission is exempt; NULL created_by is gated
export const createdByScope: Scenario = async ({ a }) => {
  await reset(a, { planSlots: 10 });
  const u = await newUser(a);
  const admin = randomUUID();
  const mNull = await newMission(a, u, { createdBy: null });
  const mAdmin = await newMission(a, u, { createdBy: admin });
  const mOwn = await newMission(a, u);
  for (const [name, m, want] of [["null", mNull, true], ["admin", mAdmin, false], ["own", mOwn, true]] as const) {
    const r1 = await admit(a, m, "plan");
    const r2 = await reserve(a, key(), u, m, "plan", "model", 0.01);
    const r3 = await publish(a, m, priced());
    inv("created_by_scope", r1.trial === want && r2.trial === want && r3.trial === want, `created_by ${name}: admit/reserve/publish trial must be ${want}: ${JSON.stringify([r1.trial, r2.trial, r3.trial])}`);
  }
  inv("created_by_scope", (await slotsOf(a, u)) === 2, "a NULL-created mission takes a plan slot, an admin one does not");
  const m2 = await newMission(a, u, { createdBy: null, status: "plan_ready", plan: { price: { modelCostUsd: 0.05 } } });
  let refused = 0;
  for (let i = 0; i < 5; i += 1) if ((await reserve(a, key(), u, m2, "run", "model", 0.2)).ok === false) refused += 1;
  inv("created_by_scope", refused > 0, "a NULL-created mission cannot spend past the 0.40 account cap");
};

// ---------------------------------------------------------------- PR-B4 (CTO 0e70e3fe): the website reserves at ACCOUNT level
/** paidCaller.ts reserves with p_mission_id NULL, phase 'run': on a plan_ready mission that opens 0 admissions; the same call WITH the mission id would open one. */
export const websiteAccountLevel: Scenario = async ({ a }) => {
  await reset(a);
  const u = await newUser(a);
  const m = await newMission(a, u, { status: "plan_ready", plan: { price: { modelCostUsd: 0.05 } } });
  const k = key();
  const r = await reserve(a, k, u, null, "run", "model", 0.05);
  inv("website_account_level", r.ok === true && r.trial === true, `website reserve: ${JSON.stringify(r)}`);
  inv("website_account_level", (await num(a, `SELECT count(*) FROM public.trial_admissions WHERE user_id = $1`, [u])) === 0, "a website call opens 0 admissions");
  inv("website_account_level", (await val(a, `SELECT mission_id FROM public.trial_calls WHERE id = $1`, [k])) === null, "the call row names no mission");
  inv("website_account_level", (await used(a, u)).account_model > 0, "the call counts against the account");
  const withMission = await reserve(a, key(), u, m, "run", "model", 0.05);
  inv("website_account_level", withMission.ok === true && (await num(a, `SELECT count(*) FROM public.trial_admissions WHERE mission_id = $1 AND phase = 'run'`, [m])) === 1,
    `counter-case: the same call WITH the mission id opens the run admission: ${JSON.stringify(withMission)}`);
};

export const ALL: Record<string, Scenario> = {
  t0Scope, needsInputTakesNoSlot, slotsThreePlans, overEstimate, crossMidnight, poolSplit, edge, settleRules, runEstimate,
  scopeV21, payingAccount, raceOneHeadroom, parallelTen, publishAllowList, publishFault, publishRace, releaseProof,
  settleAdmissions, shadowTwins, grantModeGate, backfillModeGate, createdByScope,
};

// ---------------------------------------------------------------- PR-C1: the sample continuation (PLAN v2.1 test 9, §C3/§C5/§C6; CTO D-0622)
// Run by `trial-continue.local-pg.test.ts` on a scratch database and by the mutant harness on copies of the sample template.
// The schema they need on top of every migration and the docs missions tables (the delivery tables reference missions, so
// in a scratch run they are applied again once missions exists, like the B7 suite does for 20261121010000).
const ROOT = path.resolve(__dirname, "../../..");
export const SAMPLE_MIGRATION = "supabase/migrations/20261213120000_trial_sample.sql";
const SAMPLE_SCHEMA = [
  "docs/proposals/agent-worker/02_agent_claim_function.sql", // the claim fixture (CTO D-0622 (7): identical to the live body)
  "supabase/migrations/20261122010000_finalize_agent_delivery_atomic.sql",
  "supabase/migrations/20261204010000_settle_job_by_weights_atomic.sql",
  SAMPLE_MIGRATION,
  // PR-D (D-0623 + the C4b P2-1 re-arm): LAST, so it redefines sample_terms and continue_sample_atomic over C1 as the CTO applies it.
  "supabase/migrations/20261214100000_trial_sample_hardening.sql",
  // PR-E (D-0624 sample_after_topup): LAST, so accept_mission_quote_atomic is the live body (the missions tables exist by now).
  "supabase/migrations/20261214110000_trial_sample_after_topup.sql",
];
export const SAMPLE_HARDENING_MIGRATION = "supabase/migrations/20261214100000_trial_sample_hardening.sql";
export const SAMPLE_TOPUP_MIGRATION = SAMPLE_SCHEMA[SAMPLE_SCHEMA.length - 1];
export async function loadSampleSchema(c: Client): Promise<void> {
  for (const file of SAMPLE_SCHEMA) await c.query(readFileSync(path.join(ROOT, file), "utf8"));
  await c.query("GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role; GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO service_role");
}

const SAMPLE_WORKER = "worker-c1";
/** HoCR's numbers: u = 4.1, F = 5 rows, P = ceil(5 x 4.1) = 21; the sample is N = 2 rows (hold ceil(2 x 4.1) = 9). */
const PIN = { kind: "sample", full_rows: 5, full_price_points: 21, unit_points: 4.1 };
const sampleKeys = (n: number) => Array.from({ length: n }, (_, i) => [`key_${i}`, `alt_${i}`]);

async function sampleUser(c: Client): Promise<string> {
  const u = await newUser(c);
  await c.query(`INSERT INTO public.profiles (id, email) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [u, `p${hex(10)}@example.com`]);
  await c.query(`INSERT INTO public.credit_ledger (id, user_id, delta, type, note) VALUES ($1, $2, 1000, 'grant', 'seed')`, [`grant_${hex(12)}`, u]);
  return u;
}
const topupLedger = (c: Client, user: string) =>
  c.query(`INSERT INTO public.credit_ledger (id, user_id, delta, type, note) VALUES ($1, $2, 1000, 'topup', 'seed')`, [`top_${hex(12)}`, user]);

/** quote -> accept_quote_atomic (res_) -> claim_job_chunk, then the mission linked and leased as the worker holds it at delivery (no plan write). */
async function fundMission(c: Client, user: string, mission: string, o: { unit: number; max: number; reserve: number }): Promise<string> {
  const quote = `quote_${hex(24)}`;
  const item = { missionId: mission, endpointId: "agent-mission", capabilitySlug: "agent-mission", unitPricePoints: o.unit, targetVolumeMin: 1, targetVolumeMax: o.max };
  await c.query(`INSERT INTO public.plans_quotes (id, user_id, quote_hash, status, items, total_reserved_credits, expires_at)
    VALUES ($1, $2, $3, 'quoted', $4::jsonb, $5, now() + interval '1 hour')`, [quote, user, "a".repeat(64), JSON.stringify([item]), o.reserve]);
  const acc = await rpc(c, "accept_quote_atomic", quote, user, "a".repeat(64));
  if (acc.success !== true) throw new Error(`fixture: accept_quote_atomic ${JSON.stringify(acc)}`);
  const job = String(acc.job_id);
  await c.query(`SELECT public.claim_job_chunk($1, 0, 21600)`, [job]);
  await c.query(`UPDATE public.missions SET status = 'executing', job_id = $2, quote_id = $3, reserved_points = $4, unit_price_points = $5,
    approved_at = now(), worker_id = $6, lease_until = now() + interval '120 seconds' WHERE id = $1`, [mission, job, quote, o.reserve, o.unit, SAMPLE_WORKER]);
  return job;
}

/** The worker's delivery journal and finalize (fx-m1 flow) for `billable` rows; `extra` goes into the bound manifest. */
async function deliverRows(c: Client, mission: string, job: string, user: string, billable: number, extra: Json = {}): Promise<Json> {
  const x = "e".repeat(64);
  const prefix = `${user}/${job}/sealed/${x}`;
  const value: Json = { version: 1, job_id: job, snapshot_sha: "c".repeat(64), xlsx_sha: x, csv_sha: "f".repeat(64),
    xlsx_path: `${prefix}/result.xlsx`, csv_path: `${prefix}/result.csv`, physical_units: billable, billable_units: billable,
    counts: { rows: billable }, stage_units: null, cost_usd: 0.005, release_reason: null, ...extra };
  for (const k of Object.keys(value)) if (value[k] === undefined) delete value[k];
  const journal = (op: string, trial: string | null, v: unknown) =>
    rpc(c, "claim_agent_delivery_attempt_atomic", mission, SAMPLE_WORKER, op, trial, v === null ? null : JSON.stringify(v));
  await journal("begin", null, null);
  const trial = randomUUID();
  const steps = [await journal("claim", trial, null), await journal("bind_candidate", trial, { path: "settlement/candidate-c1.xlsx", xlsx_sha: x }),
    await journal("bind_snapshot", trial, value)];
  if (steps[0].kind !== "attempt" || steps[1].kind !== "bound" || steps[2].kind !== "bound") throw new Error(`fixture: journal ${JSON.stringify(steps)}`);
  return rpc(c, "finalize_agent_delivery_atomic", mission, SAMPLE_WORKER, JSON.stringify(value), "deliver", trial);
}

interface SampleRun { user: string; source: string; job: string; charged: number }
/** A trial sample of N = 2 rows at u = 4.1 delivered with `delivered` rows and its proof (`binding` overrides it), then completed. */
async function sampleRun(c: Client, o: { user?: string; delivered?: number; binding?: Json; pin?: Json } = {}): Promise<SampleRun> {
  const user = o.user ?? await sampleUser(c);
  const delivered = o.delivered ?? 2;
  const source = await newMission(c, user, { plan: { price_pin: o.pin ?? PIN } });
  const job = await fundMission(c, user, source, { unit: 4.1, max: 2, reserve: 9 });
  const done = await deliverRows(c, source, job, user, delivered, { sample_keys: sampleKeys(delivered), sample_keys_sha: "d".repeat(64), ...o.binding });
  if (done.success !== true) throw new Error(`fixture: sample finalize ${JSON.stringify(done)}`);
  await c.query(`UPDATE public.missions SET status = 'completed', worker_id = NULL, lease_until = NULL WHERE id = $1`, [source]);
  return { user, source, job, charged: Number(done.charged_credits) };
}

const continueSample = (c: Client, source: string, user: string) => rpc(c, "continue_sample_atomic", source, user);
const continuations = (c: Client, source: string) =>
  num(c, `SELECT count(*) FROM public.missions WHERE plan -> 'sampleContinuation' ->> 'of' = $1`, [source]);
const markerOf = async (c: Client, id: string) => (await val<Json>(c, `SELECT plan -> 'sampleContinuation' FROM public.missions WHERE id = $1`, [id])) ?? null;

/** Fund the continuation at its own unit with its exact remainder as the hold, deliver d rows; returns the charge. */
async function continuationCharge(c: Client, user: string, id: string, d: number, reserve?: number): Promise<number> {
  const m = (await markerOf(c, id)) as Json;
  const job = await fundMission(c, user, id, { unit: Number(m.unit_points), max: Number(m.rows), reserve: reserve ?? Number(m.remainder_points) });
  const done = await deliverRows(c, id, job, user, d);
  if (done.success !== true) throw new Error(`fixture: continuation finalize ${JSON.stringify(done)}`);
  return Number(done.charged_credits);
}

/** test 9 claim: while the creation is open nothing is claimable; after the commit the claimed row carries the full marker. */
export const sampleClaim: Scenario = async ({ a, b }) => {
  await a.query(`UPDATE public.missions SET status = 'cancelled' WHERE status IN ('queued', 'approved', 'planning', 'executing')`);
  const s = await sampleRun(a);
  await topupLedger(a, s.user);
  await a.query("BEGIN");
  let made: Json;
  try { made = await continueSample(a, s.source, s.user); } catch (e) {
    await a.query("ROLLBACK");
    throw new Invariant("queued_without_marker", `the creation failed: ${(e as Error).message}`);
  }
  const during = await b.query(`SELECT id, plan FROM public.agent_claim_mission('worker-claim', 60)`);
  const seen = await b.query(`SELECT id FROM public.missions WHERE id = $1`, [made.id]);
  await a.query("COMMIT");
  inv("queued_without_marker", made.ok === true && during.rowCount === 0 && seen.rowCount === 0, `claimable while the creation was open: ${JSON.stringify(during.rows)}`);
  const after = await b.query(`SELECT id, plan FROM public.agent_claim_mission('worker-claim', 60)`);
  const m = after.rows[0]?.plan?.sampleContinuation;
  inv("queued_without_marker", after.rowCount === 1 && after.rows[0].id === made.id && m?.of === s.source && m?.rows === 3
    && m?.remainder_points === 12 && m?.prior_rows === 2 && m?.prior_charged === 9 && m?.unit_points === 4.1 && m?.full_price_points === 21
    && m?.proof_sha === "d".repeat(64), `the claimed row lacks the full marker: ${JSON.stringify(after.rows)}`);
};

/** test 9 retry: a failed insert leaves nothing; the retry makes exactly one; a replay returns the same id. */
export const sampleRetry: Scenario = async ({ a }) => {
  const s = await sampleRun(a);
  await topupLedger(a, s.user);
  await a.query(`DROP SEQUENCE IF EXISTS public.c1_fault_seq; CREATE SEQUENCE public.c1_fault_seq;
    CREATE OR REPLACE FUNCTION public.c1_fault() RETURNS trigger LANGUAGE plpgsql AS $f$
    BEGIN IF NEW.plan ? 'sampleContinuation' AND nextval('public.c1_fault_seq') = 1 THEN RAISE EXCEPTION 'c1 fault once'; END IF; RETURN NEW; END $f$;
    DROP TRIGGER IF EXISTS c1_fault ON public.missions;
    CREATE TRIGGER c1_fault BEFORE INSERT ON public.missions FOR EACH ROW EXECUTE FUNCTION public.c1_fault();`);
  let failed = false;
  try { await continueSample(a, s.source, s.user); } catch { failed = true; }
  inv("continuation_missions", failed && (await continuations(a, s.source)) === 0, "the failed insert must leave no mission");
  const first = await continueSample(a, s.source, s.user);
  const again = await continueSample(a, s.source, s.user);
  await a.query(`DROP TRIGGER IF EXISTS c1_fault ON public.missions`);
  inv("continuation_missions", first.ok === true && first.replayed === false && again.ok === true && again.replayed === true && again.id === first.id
    && (await continuations(a, s.source)) === 1, `one mission, the same id on a replay: ${JSON.stringify([first, again])}`);
};

/** test 9 top-up: none after the sample (or one only before it) refuses; one after it creates the continuation; the account is then not trial. */
export const sampleTopup: Scenario = async ({ a }) => {
  const s = await sampleRun(a);
  const none = await continueSample(a, s.source, s.user);
  inv("no_topup_refused", none.ok === false && none.reason === "no_topup" && (await continuations(a, s.source)) === 0, `no top-up: ${JSON.stringify(none)}`);
  const early = await sampleUser(a);
  await topupLedger(a, early);
  const e = await sampleRun(a, { user: early });
  const before = await continueSample(a, e.source, early);
  inv("no_topup_refused", before.ok === false && before.reason === "no_topup" && (await continuations(a, e.source)) === 0, `top-up before the sample: ${JSON.stringify(before)}`);
  inv("topup_continuation", (await val(a, `SELECT public.trial_account($1)`, [s.user])) === true, "the sample account is trial before its top-up");
  await topupLedger(a, s.user);
  const made = await continueSample(a, s.source, s.user);
  inv("topup_continuation", made.ok === true && (await markerOf(a, String(made.id)))?.of === s.source, `top-up after the sample: ${JSON.stringify(made)}`);
  inv("topup_continuation", (await val(a, `SELECT public.trial_account($1)`, [s.user])) === false, "trial_account is false at the continuation");
};

/** test 9 pricing (P0-6): u = 4.1, F = 5, P = 21. Full: 9 + 12 = 21. Short sample: 5 + 16 = 21. Short remainder: 9 + 4 = 13 (not 14). */
export const samplePricing: Scenario = async ({ a }) => {
  const cases = [
    { name: "sample 2, remainder 3", delivered: 2, rows: 3, remainder: 12, d: 3, sample: 9, rest: 12 },
    { name: "short sample 1, remainder 4", delivered: 1, rows: 4, remainder: 16, d: 4, sample: 5, rest: 16 },
    { name: "short remainder 1 after 2", delivered: 2, rows: 3, remainder: 12, d: 1, sample: 9, rest: 4 },
  ];
  for (const k of cases) {
    const s = await sampleRun(a, { delivered: k.delivered });
    const st = await rpc(a, "sample_continuation_status", s.source);
    inv("continuation_rows", st.complete === true && st.rows === k.rows && st.remainder_points === k.remainder && st.topped_up === false,
      `${k.name}: status ${JSON.stringify(st)}`);
    await topupLedger(a, s.user);
    const made = await continueSample(a, s.source, s.user);
    const m = await markerOf(a, String(made.id));
    inv("continuation_rows", m?.rows === k.rows && m?.remainder_points === k.remainder, `${k.name}: marker ${JSON.stringify(m)}`);
    const rest = await continuationCharge(a, s.user, String(made.id), k.d);
    inv("sum_charged", s.charged === k.sample && rest === k.rest, `${k.name}: charged ${s.charged} + ${rest}, expected ${k.sample} + ${k.rest}`);
  }
};

/** A job without the marker settles exactly as base (5 for 1 row at 4.1; 12 for 3 rows under a hold of 12). A marker that is not well formed refuses before any write. */
export const sampleBase: Scenario = async ({ a }) => {
  for (const [d, base] of [[1, 5], [3, 12]] as const) {
    const user = await sampleUser(a);
    const mission = await newMission(a, user, { plan: { price: { unitPricePoints: 4.1 } } });
    const job = await fundMission(a, user, mission, { unit: 4.1, max: 3, reserve: 12 });
    const done = await deliverRows(a, mission, job, user, d);
    inv("base_unchanged", done.success === true && Number(done.charged_credits) === base, `normal job, ${d} rows: ${JSON.stringify(done)}`);
  }
  const user = await sampleUser(a);
  const bad = `msn_${hex(20)}`;
  await a.query(`INSERT INTO public.missions (id, user_id, created_by, request_text, status, plan) VALUES ($1, $2, $2, 'synthetic request', 'queued', $3::jsonb)`,
    [bad, user, JSON.stringify({ sampleContinuation: { of: "msn_x", rows: 3, unit_points: "4.1", prior_rows: 2, prior_charged: 9, remainder_points: 12 } })]);
  const job = await fundMission(a, user, bad, { unit: 4.1, max: 3, reserve: 12 });
  const refused = await deliverRows(a, bad, job, user, 1);
  const chg = await num(a, `SELECT count(*) FROM public.credit_ledger WHERE id = 'chg_' || $1`, [job]);
  inv("marker_fail_closed", refused.success === false && refused.error === "invalid_sample_continuation" && chg === 0,
    `a malformed marker: ${JSON.stringify(refused)}`);
};

/** A plan update may never drop, change or add the marker (service role included); other updates pass. */
export const sampleMarkerKept: Scenario = async ({ a }) => {
  const user = await sampleUser(a);
  const id = `msn_${hex(20)}`;
  const marker = { of: "msn_source", rows: 3, unit_points: 4.1, full_price_points: 21, prior_rows: 2, prior_charged: 9, remainder_points: 12, proof_sha: "d".repeat(64) };
  await a.query(`INSERT INTO public.missions (id, user_id, created_by, request_text, status, plan) VALUES ($1, $2, $2, 'synthetic request', 'queued', $3::jsonb)`,
    [id, user, JSON.stringify({ sampleContinuation: marker })]);
  const other = await newMission(a, user, { plan: { price: { unitPricePoints: 4.1 } } });
  const refused = async (sql: string, params: unknown[]) => {
    await a.query("BEGIN; SET LOCAL ROLE service_role");
    try { await a.query(sql, params); await a.query("ROLLBACK"); return false; } catch { await a.query("ROLLBACK"); return true; }
  };
  inv("marker_kept", await refused(`UPDATE public.missions SET plan = plan - 'sampleContinuation' WHERE id = $1`, [id]), "dropping the marker was allowed");
  inv("marker_kept", await refused(`UPDATE public.missions SET plan = jsonb_set(plan, '{sampleContinuation,rows}', '5') WHERE id = $1`, [id]), "changing the marker was allowed");
  inv("marker_kept", await refused(`UPDATE public.missions SET plan = NULL WHERE id = $1`, [id]), "clearing the plan was allowed");
  inv("marker_kept", await refused(`UPDATE public.missions SET plan = plan || $2::jsonb WHERE id = $1`, [other, JSON.stringify({ sampleContinuation: marker })]), "adding a marker was allowed");
  await a.query(`UPDATE public.missions SET plan = plan || '{"price": {"unitPricePoints": 4.1}}'::jsonb, status = 'planning' WHERE id = $1`, [id]);
  inv("marker_kept", canon(await markerOf(a, id)) === canon(marker), "an update that keeps the marker passes and keeps it");
};

/** test 10's SQL half (P0-5): every incomplete proof refuses with sample_proof_missing, no mission, and the status says so. */
export const sampleProof: Scenario = async ({ a }) => {
  const refusedWith = async (field: string, name: string, s: SampleRun) => {
    await topupLedger(a, s.user);
    const st = await rpc(a, "sample_continuation_status", s.source);
    const r = await continueSample(a, s.source, s.user);
    inv(field, st.complete === false && st.reason === "sample_proof_missing" && r.ok === false && r.reason === "sample_proof_missing"
      && (await continuations(a, s.source)) === 0, `${name}: status ${JSON.stringify(st)}, continue ${JSON.stringify(r)}`);
  };
  await refusedWith("missing_proof_refused", "no sample_keys", await sampleRun(a, { binding: { sample_keys: undefined } }));
  await refusedWith("partial_proof_refused", "1 key row for 2 billable", await sampleRun(a, { binding: { sample_keys: [["key_0"]] } }));
  await refusedWith("proof_shape_refused", "an empty row", await sampleRun(a, { binding: { sample_keys: [["key_0"], []] } }));
  await refusedWith("proof_shape_refused", "an empty key", await sampleRun(a, { binding: { sample_keys: [["key_0"], [""]] } }));
  await refusedWith("proof_shape_refused", "a key that is not text", await sampleRun(a, { binding: { sample_keys: [["key_0"], [7]] } }));
  await refusedWith("proof_duplicate_refused", "one key in two rows", await sampleRun(a, { binding: { sample_keys: [["key_0", "x"], ["key_1", "x"]] } }));
  await refusedWith("proof_sha_refused", "no sha", await sampleRun(a, { binding: { sample_keys_sha: undefined } }));
  const big = await sampleRun(a);
  await a.query(`UPDATE public.agent_delivery_receipts SET physical_units = 5001, billable_units = 5001,
    binding = jsonb_set(binding, '{sample_keys}', (SELECT jsonb_agg(jsonb_build_array('k' || g)) FROM generate_series(1, 5001) g)) WHERE job_id = $1`, [big.job]);
  await refusedWith("large_proof_refused", "more than 5,000 rows", big);
  const off = await sampleRun(a);
  await a.query(`UPDATE public.agent_delivery_receipts SET charged_credits = 8 WHERE job_id = $1`, [off.job]);
  await refusedWith("proof_amount_refused", "a receipt charge the ledger does not hold", off);
  const ok = await sampleRun(a);
  await topupLedger(a, ok.user);
  const st = await rpc(a, "sample_continuation_status", ok.source);
  inv("partial_proof_refused", st.complete === true && st.topped_up === true, `the complete proof is accepted: ${JSON.stringify(st)}`);
};

/** Grants: service_role only; anon and authenticated get no EXECUTE on any C1 function. */
export const sampleGrants: Scenario = async ({ a }) => {
  for (const fn of ["public.continue_sample_atomic(text,uuid)", "public.sample_continuation_status(text)", "public.sample_terms(jsonb,text)",
    "public.finalize_agent_delivery_atomic(text,text,jsonb,text,uuid)"]) {
    const g = await q<{ anon: boolean; auth: boolean; svc: boolean }>(a, `SELECT has_function_privilege('anon', $1, 'EXECUTE') anon,
      has_function_privilege('authenticated', $1, 'EXECUTE') auth, has_function_privilege('service_role', $1, 'EXECUTE') svc`, [fn]);
    inv("grants", g[0].anon === false && g[0].auth === false && g[0].svc === true, `${fn}: ${JSON.stringify(g[0])}`);
  }
  for (const role of ["anon", "authenticated", "service_role"]) {
    const g = await val<boolean>(a, `SELECT has_function_privilege($1, 'public.missions_keep_sample_continuation()', 'EXECUTE')`, [role]);
    inv("grants", g === false, `${role} may execute the trigger function`);
  }
};

export const SAMPLE: Record<string, Scenario> = {
  sampleClaim, sampleRetry, sampleTopup, samplePricing, sampleBase, sampleMarkerKept, sampleProof, sampleGrants,
};

/**
 * DT-20261213-trial-points PR-C3 (CTO pins on the C1 SQL; each has a SQL mutant in tests/dt-20261213-sample-proof.test.ts).
 * H2: the continuation charge is capped at the remainder (C6), even when the hold and the job's unit allow more.
 */
export const sampleRemainderCap: Scenario = async ({ a }) => {
  // P = 19 below ceil(5 x 4.1) = 21: the sample charges 9, the remainder is 10; 3 more rows would be ceil(5 x 4.1) - 9 = 12
  const s = await sampleRun(a, { pin: { ...PIN, full_price_points: 19 } });
  await topupLedger(a, s.user);
  const made = await continueSample(a, s.source, s.user);
  const m = await markerOf(a, String(made.id));
  inv("remainder_cap", made.ok === true && m?.remainder_points === 10 && m?.rows === 3, `the continuation: ${JSON.stringify([made, m])}`);
  const rest = await continuationCharge(a, s.user, String(made.id), 3, 13); // the hold of 3 rows at the unit (13): not what caps it
  inv("remainder_cap", s.charged === 9 && rest === 10, `charged ${s.charged} + ${rest}, expected 9 + 10 (the remainder, never 12)`);
};

/** H5: only a COMPLETED source continues; any other status refuses before any write, and the status says not_eligible. */
export const sampleSourceCompleted: Scenario = async ({ a }) => {
  for (const status of ["executing", "failed", "cancelled"]) {
    const s = await sampleRun(a);
    await topupLedger(a, s.user);
    await a.query(`UPDATE public.missions SET status = $2 WHERE id = $1`, [s.source, status]);
    const st = await rpc(a, "sample_continuation_status", s.source);
    const r = await continueSample(a, s.source, s.user);
    inv("source_completed", st.complete === false && st.reason === "not_eligible", `${status}: status ${JSON.stringify(st)}`);
    inv("source_completed", r.ok === false && r.reason === "not_eligible" && (await continuations(a, s.source)) === 0, `${status}: continue ${JSON.stringify(r)}`);
  }
};

/** H7: billable = F (nothing left) and billable = F + 1 (more than the full card): nothing_left from both, no mission. */
export const sampleNothingLeft: Scenario = async ({ a }) => {
  for (const [name, full] of [["billable = F", 2], ["billable = F + 1", 1]] as const) {
    const s = await sampleRun(a, { pin: { ...PIN, full_rows: full } });
    await topupLedger(a, s.user);
    const st = await rpc(a, "sample_continuation_status", s.source);
    inv("nothing_left_status", st.complete === false && st.reason === "nothing_left", `${name}: status ${JSON.stringify(st)}`);
    const r = await continueSample(a, s.source, s.user);
    inv("nothing_left", r.ok === false && r.reason === "nothing_left" && (await continuations(a, s.source)) === 0, `${name}: continue ${JSON.stringify(r)}`);
  }
};

/** H10: a top-up after the sample by ANOTHER user is not this user's top-up: no_topup, no mission; the status says not topped up. */
export const sampleTopupOtherUser: Scenario = async ({ a }) => {
  const s = await sampleRun(a);
  const other = await sampleUser(a);
  await topupLedger(a, other);
  const st = await rpc(a, "sample_continuation_status", s.source);
  const r = await continueSample(a, s.source, s.user);
  inv("topup_same_user", st.complete === true && st.topped_up === false, `status ${JSON.stringify(st)}`);
  inv("topup_same_user", r.ok === false && r.reason === "no_topup" && (await continuations(a, s.source)) === 0, `continue ${JSON.stringify(r)}`);
  const foreign = await continueSample(a, s.source, other);
  inv("topup_same_user", foreign.ok === false && foreign.reason === "not_eligible" && (await continuations(a, s.source)) === 0, `another user's call: ${JSON.stringify(foreign)}`);
};

export const SAMPLE_PINS: Record<string, Scenario> = { sampleRemainderCap, sampleSourceCompleted, sampleNothingLeft, sampleTopupOtherUser };

/** The worker's own proof (the TS binding) through the real finalize: the receipt holds it, the status is complete, the marker carries its sha. */
export const sampleProofRoundTrip = (proof: { sample_keys: string[][]; sample_keys_sha: string }, check: (keys: unknown, source: string) => void): Scenario => async ({ a }) => {
  const s = await sampleRun(a, { delivered: proof.sample_keys.length, binding: proof });
  const stored = await val<Json>(a, `SELECT binding FROM public.agent_delivery_receipts WHERE job_id = $1`, [s.job]);
  inv("sql_round_trip", canon(stored.sample_keys) === canon(proof.sample_keys) && stored.sample_keys_sha === proof.sample_keys_sha, `the receipt: ${JSON.stringify(stored)}`);
  const st = await rpc(a, "sample_continuation_status", s.source);
  inv("sql_round_trip", st.complete === true && st.prior_rows === proof.sample_keys.length, `status ${JSON.stringify(st)}`);
  await topupLedger(a, s.user);
  const made = await continueSample(a, s.source, s.user);
  inv("sql_round_trip", made.ok === true && (await markerOf(a, String(made.id)))?.proof_sha === proof.sample_keys_sha, `continue ${JSON.stringify(made)}`);
  check(stored.sample_keys, s.source);
};

/**
 * DT-20261213-trial-points PR-D (O-TRIAL-PRE-ENFORCE; PLAN-D, HoCR Gate 1 P2 1-6) on 20261214100000_trial_sample_hardening.sql.
 * D-0623: sample_terms refuses billable >= F (nothing_left / too_many_rows). The re-arm: a continuation at the fixed id that never
 * moved money, belongs to the caller, ended (unserved / cancelled / failed) and holds no live lease is queued again with the SAME
 * marker after the SAME checks; anything else replays unchanged. Each "must replay" case is called twice: with the source proof
 * intact, then broken (a row that may not be re-armed never reaches the checks, so it still replays, never refuses).
 */
const continuationId = (source: string) => `msn_${createHash("sha256").update(`sample-continue:${source}`, "utf8").digest("hex").slice(0, 20)}`;
const rowOf = async (c: Client, id: string) => canon(await val<Json>(c, `SELECT to_jsonb(m) FROM public.missions m WHERE id = $1`, [id]));
const isReplay = (r: Json, id: string) => r.ok === true && r.id === id && r.replayed === true && r.rearmed === undefined;
const breakProof = (c: Client, job: string) =>
  c.query(`UPDATE public.agent_delivery_receipts SET binding = jsonb_set(binding, '{sample_keys}', '[["key_0"]]') WHERE job_id = $1`, [job]);
const releaseOthers = (c: Client, keep: string) =>
  c.query(`UPDATE public.missions SET status = 'cancelled' WHERE status IN ('queued', 'approved', 'planning', 'executing') AND id <> $1`, [keep]);
const callSafely = async (c: Client, field: string, source: string, user: string): Promise<Json> => {
  try { return await continueSample(c, source, user); } catch (e) { throw new Invariant(field, `continue raised: ${(e as Error).message}`); }
};
/** A sample, its top-up and its continuation (queued with the marker). */
async function sampleContinued(c: Client, o: { user?: string } = {}): Promise<SampleRun & { id: string; marker: Json }> {
  const s = await sampleRun(c, o);
  await topupLedger(c, s.user);
  const made = await continueSample(c, s.source, s.user);
  if (made.ok !== true || made.replayed !== false) throw new Error(`fixture: continue ${JSON.stringify(made)}`);
  return { ...s, id: String(made.id), marker: (await markerOf(c, String(made.id))) as Json };
}
/** A row that may not be re-armed: the call replays, the row is byte-identical; again after the source proof is broken. */
async function keptTwice(c: Client, field: string, name: string, s: SampleRun & { id: string }, caller = s.user): Promise<void> {
  for (const phase of ["proof intact", "proof broken"]) {
    if (phase === "proof broken") await breakProof(c, s.job);
    const before = await rowOf(c, s.id);
    const r = await callSafely(c, field, s.source, caller);
    inv(field, isReplay(r, s.id) && (await rowOf(c, s.id)) === before && (await continuations(c, s.source)) === 1,
      `${name}, ${phase}: ${JSON.stringify(r)}`);
  }
}

/** D-0623: billable = F and F + 1 are not complete in sample_terms itself; F - 1 is complete with 1 row. Continue says nothing_left, with or without a top-up. */
export const sampleTooManyRows: Scenario = async ({ a }) => {
  for (const [name, full] of [["billable = F", 2], ["billable = F + 1", 1]] as const) {
    const pin = { ...PIN, full_rows: full };
    const s = await sampleRun(a, { pin });
    const t = await rpc(a, "sample_terms", JSON.stringify(pin), s.job);
    inv("terms_too_many_rows", canon(t) === canon({ complete: false, reason: "nothing_left", detail: "too_many_rows" }), `${name}: terms ${JSON.stringify(t)}`);
    const st = await rpc(a, "sample_continuation_status", s.source);
    inv("nothing_left_status", canon(st) === canon({ complete: false, reason: "nothing_left" }), `${name}: status ${JSON.stringify(st)}`);
    const none = await continueSample(a, s.source, s.user);
    inv("nothing_left", none.ok === false && none.reason === "nothing_left" && (await continuations(a, s.source)) === 0, `${name}, no top-up: ${JSON.stringify(none)}`);
    await topupLedger(a, s.user);
    const r = await continueSample(a, s.source, s.user);
    inv("nothing_left", r.ok === false && r.reason === "nothing_left" && (await continuations(a, s.source)) === 0, `${name}, topped up: ${JSON.stringify(r)}`);
  }
  const pin = { ...PIN, full_rows: 3 };
  const s = await sampleRun(a, { pin });
  const t = await rpc(a, "sample_terms", JSON.stringify(pin), s.job);
  inv("terms_too_many_rows", t.complete === true && t.rows === 1 && t.prior_rows === 2, `billable = F - 1: terms ${JSON.stringify(t)}`);
};

/** P2-1: a never-approved continuation that ended unserved / cancelled / failed is queued again by the next click: same id, marker-only plan,
 * run columns cleared, claimable with the full marker, still one row; its old events and planning cost stay (HoCR P2-5). */
export const sampleRearm: Scenario = async ({ a, b }) => {
  for (const status of ["unserved", "cancelled", "failed"]) {
    const s = await sampleContinued(a);
    await a.query(`UPDATE public.missions SET status = 'planning', worker_id = 'worker-old', lease_until = now() + interval '60 seconds',
      plan = plan || '{"price": {"unitPricePoints": 4.1}}'::jsonb, plan_public = '{"title": "x"}'::jsonb, question_ar = 'سؤال', error = 'e',
      planning_llm_usd = 0.01 WHERE id = $1`, [s.id]);
    await a.query(`UPDATE public.missions SET status = $2, worker_id = NULL, lease_until = NULL, summary_ar = 'انتهت' WHERE id = $1`, [s.id, status]);
    await a.query(`INSERT INTO public.mission_events (mission_id, kind, message_ar) VALUES ($1, 'result', 'انتهت')`, [s.id]);
    const r = await callSafely(a, "rearm_terminal", s.source, s.user);
    const row = (await q(a, `SELECT status, plan, plan_public, question_ar, summary_ar, error, worker_id, lease_until, reserved_points, unit_price_points,
      job_id, quote_id, planning_llm_usd::text AS usd, (SELECT count(*)::int FROM public.mission_events e WHERE e.mission_id = m.id) AS events
      FROM public.missions m WHERE id = $1`, [s.id]))[0];
    inv("rearm_terminal", r.ok === true && r.id === s.id && r.replayed === true && r.rearmed === true, `${status}: ${JSON.stringify(r)}`);
    inv("rearm_terminal", row.status === "queued" && canon(row.plan) === canon({ sampleContinuation: s.marker })
      && [row.plan_public, row.question_ar, row.summary_ar, row.error, row.worker_id, row.lease_until, row.reserved_points, row.unit_price_points,
        row.job_id, row.quote_id].every((v) => v === null) && (await continuations(a, s.source)) === 1, `${status}: row ${JSON.stringify(row)}`);
    inv("rearm_terminal", row.usd === "0.010000" && row.events === 1, `${status}: the old events and cost must stay: ${JSON.stringify(row)}`);
    await releaseOthers(a, s.id);
    const claimed = await b.query(`SELECT id, plan FROM public.agent_claim_mission('worker-rearm', 60)`);
    const m = claimed.rows[0]?.plan?.sampleContinuation;
    inv("rearm_terminal", claimed.rowCount === 1 && claimed.rows[0].id === s.id && canon(m) === canon(s.marker) && m?.rows === 3 && m?.remainder_points === 12,
      `${status}: the claim ${JSON.stringify(claimed.rows)}`);
    const again = await callSafely(a, "rearm_terminal", s.source, s.user);
    inv("rearm_terminal", isReplay(again, s.id) && (await continuations(a, s.source)) === 1, `${status}: the click after the re-arm replays: ${JSON.stringify(again)}`);
  }
};

/** A live continuation (queued / planning / needs_input / plan_ready) is never reset, even with an expired lease. */
export const sampleRearmOpenKept: Scenario = async ({ a }) => {
  for (const status of ["queued", "planning", "needs_input", "plan_ready"]) {
    const s = await sampleContinued(a);
    if (status !== "queued") {
      await a.query(`UPDATE public.missions SET status = $2, worker_id = 'worker-old', lease_until = now() - interval '60 seconds',
        plan = plan || '{"price": {"unitPricePoints": 4.1}}'::jsonb WHERE id = $1`, [s.id, status]);
    }
    await keptTwice(a, "rearm_open_kept", status, s);
  }
};

/** A continuation that ever moved money (job / quote set, or an accepted quote names it) is never re-armed: same row, no new ledger line, no new mission. */
export const sampleRearmNoMoney: Scenario = async ({ a }) => {
  for (const status of ["unserved", "failed", "completed"]) {
    const s = await sampleContinued(a);
    const job = await fundMission(a, s.user, s.id, { unit: 4.1, max: 3, reserve: 12 });
    await a.query(`UPDATE public.missions SET status = $2, worker_id = NULL, lease_until = NULL WHERE id = $1`, [s.id, status]);
    const ledger = async () => canon(await q(a, `SELECT id, delta::text FROM public.credit_ledger WHERE job_id = $1 ORDER BY id`, [job]));
    const before = await ledger();
    await keptTwice(a, "rearm_no_money", `funded, ${status}`, s);
    inv("rearm_no_money", (await ledger()) === before, `funded, ${status}: the job's ledger changed`);
  }
  // job / quote set without an accepted quote row (the link alone holds it)
  const linked = await sampleContinued(a);
  await a.query(`UPDATE public.missions SET status = 'unserved', job_id = 'job_linked', quote_id = 'quote_linked' WHERE id = $1`, [linked.id]);
  await keptTwice(a, "rearm_no_money", "job and quote linked", linked);
  // no job / quote on the row, but an accepted quote names it (the non-atomic approval branch; HoCR P2-3)
  const named = await sampleContinued(a);
  await a.query(`INSERT INTO public.plans_quotes (id, user_id, quote_hash, status, items, total_reserved_credits, expires_at)
    VALUES ($1, $2, $3, 'accepted', $4::jsonb, 12, now() + interval '1 hour')`, [`quote_${hex(24)}`, named.user, "a".repeat(64),
    JSON.stringify([{ missionId: named.id, endpointId: "agent-mission", capabilitySlug: "agent-mission", unitPricePoints: 4.1, targetVolumeMin: 1, targetVolumeMax: 3 }])]);
  await a.query(`UPDATE public.missions SET status = 'unserved' WHERE id = $1`, [named.id]);
  await keptTwice(a, "rearm_no_money", "an accepted quote names it", named);
};

/** A re-arm re-runs the creation checks: a broken source proof refuses with sample_proof_missing and the row stays as it is. */
export const sampleRearmRechecks: Scenario = async ({ a }) => {
  const s = await sampleContinued(a);
  await a.query(`UPDATE public.missions SET status = 'unserved' WHERE id = $1`, [s.id]);
  await breakProof(a, s.job);
  const before = await rowOf(a, s.id);
  const r = await callSafely(a, "rearm_rechecks", s.source, s.user);
  inv("rearm_rechecks", r.ok === false && r.reason === "sample_proof_missing" && (await rowOf(a, s.id)) === before, `${JSON.stringify(r)}`);
};

/** A stored marker that differs from the terms (only by tampering: receipt and ledger are immutable) is not re-armed: replay, row unchanged. */
export const sampleRearmMarker: Scenario = async ({ a }) => {
  const s = await sampleRun(a);
  await topupLedger(a, s.user);
  const id = continuationId(s.source);
  const marker = { of: s.source, rows: 2, unit_points: 4.1, full_price_points: 21, prior_rows: 2, prior_charged: 9, remainder_points: 12, proof_sha: "d".repeat(64) };
  await a.query(`INSERT INTO public.missions (id, user_id, created_by, request_text, status, plan) VALUES ($1, $2, $2, 'synthetic request', 'unserved', $3::jsonb)`,
    [id, s.user, JSON.stringify({ sampleContinuation: marker })]);
  const before = await rowOf(a, id);
  const r = await callSafely(a, "rearm_marker_equal", s.source, s.user);
  inv("rearm_marker_equal", isReplay(r, id) && (await rowOf(a, id)) === before, `${JSON.stringify(r)}`);
};

/** HoCR P2-1: an ended row that still holds a live lease is not re-armed (a worker may still own it). */
export const sampleRearmLease: Scenario = async ({ a }) => {
  const s = await sampleContinued(a);
  await a.query(`UPDATE public.missions SET status = 'unserved', worker_id = 'worker-old', lease_until = now() + interval '600 seconds' WHERE id = $1`, [s.id]);
  await keptTwice(a, "rearm_lease", "unserved with a live lease", s);
};

/** HoCR P2-4: another user's call on the source is not_eligible; a row at the fixed id owned by another user is never re-armed by the owner. */
export const sampleRearmOtherUser: Scenario = async ({ a }) => {
  const s = await sampleContinued(a);
  await a.query(`UPDATE public.missions SET status = 'unserved' WHERE id = $1`, [s.id]);
  const other = await sampleUser(a);
  await topupLedger(a, other);
  const before = await rowOf(a, s.id);
  const foreign = await callSafely(a, "rearm_same_user", s.source, other);
  inv("rearm_same_user", foreign.ok === false && foreign.reason === "not_eligible" && (await rowOf(a, s.id)) === before, `another user's call: ${JSON.stringify(foreign)}`);
  const t = await sampleRun(a);
  await topupLedger(a, t.user);
  const id = continuationId(t.source);
  const marker = { of: t.source, rows: 3, unit_points: 4.1, full_price_points: 21, prior_rows: 2, prior_charged: 9, remainder_points: 12, proof_sha: "d".repeat(64) };
  await a.query(`INSERT INTO public.missions (id, user_id, created_by, request_text, status, plan) VALUES ($1, $2, $2, 'synthetic request', 'unserved', $3::jsonb)`,
    [id, other, JSON.stringify({ sampleContinuation: marker })]);
  await keptTwice(a, "rearm_same_user", "a row at the fixed id owned by another user", { ...t, id });
};

export const SAMPLE_HARDENING: Record<string, Scenario> = {
  sampleTooManyRows, sampleRearm, sampleRearmOpenKept, sampleRearmNoMoney, sampleRearmRechecks, sampleRearmMarker, sampleRearmLease, sampleRearmOtherUser,
};

// ---------------------------------------------------------------- PR-E (D-0624): sample_after_topup in accept_mission_quote_atomic
// Each call is the REAL approval with the lifecycle.ts:175 argument shape (quote_ + 24 hex, lease 21600, one agent-mission item), the
// expected plan and updated_at read in the same statement (exact to the microsecond).
const SAMPLE_HOLD = 9;
interface Approvable { user: string; mission: string; quote: string }
async function planReady(c: Client, o: { user?: string; plan?: Json } = {}): Promise<Approvable> {
  const user = o.user ?? await sampleUser(c);
  const mission = await newMission(c, user, { status: "plan_ready", plan: o.plan ?? { price_pin: PIN, price: { unitPricePoints: 4.1, reservePoints: SAMPLE_HOLD } } });
  return { user, mission, quote: `quote_${hex(24)}` };
}
const approveCall = (c: Client, x: Approvable) => val<Json>(c, `SELECT public.accept_mission_quote_atomic(m.id, m.user_id, m.user_id, m.plan, m.updated_at,
  $2, $3, $4::jsonb, $5, ARRAY['xlsx'], now() + interval '1 hour', 21600) FROM public.missions m WHERE m.id = $1`,
  [x.mission, x.quote, "a".repeat(64), JSON.stringify([{ missionId: x.mission, endpointId: "agent-mission", capabilitySlug: "agent-mission",
    unitPricePoints: 4.1, targetVolumeMin: 1, targetVolumeMax: 2 }]), SAMPLE_HOLD]);
/** Everything a hold or a refusal could touch, key-order free: the user's ledger, quotes and jobs, and the mission row itself. */
const moneyState = async (c: Client, x: Approvable) => canon({
  ledger: await q(c, `SELECT id, delta::text, type FROM public.credit_ledger WHERE user_id = $1 ORDER BY id`, [x.user]),
  quotes: await q(c, `SELECT id, status FROM public.plans_quotes WHERE user_id = $1 ORDER BY id`, [x.user]),
  jobs: await num(c, `SELECT count(*) FROM public.jobs WHERE user_id = $1`, [x.user]),
  mission: await val(c, `SELECT to_jsonb(m) FROM public.missions m WHERE m.id = $1`, [x.mission]),
});
const REFUSED = canon({ success: false, error: "stale_plan", reason: "sample_after_topup" });
const isHeld = async (c: Client, x: Approvable, r: Json) => r.success === true && r.quote_id === x.quote && Number(r.reserved_credits) === SAMPLE_HOLD
  && (await val(c, `SELECT status FROM public.missions WHERE id = $1`, [x.mission])) === "approved"
  && (await num(c, `SELECT count(*) FROM public.credit_ledger WHERE user_id = $1 AND type = 'reserve'`, [x.user])) === 1;
/** Is the backend `pid` waiting on an advisory lock? Polled for up to 5 s, or until `done` says the call returned. */
async function waitsOnAdvisory(watch: Client, pid: number, done: () => boolean): Promise<boolean> {
  for (let i = 0; i < 50 && !done(); i += 1) {
    if ((await num(watch, `SELECT count(*) FROM pg_stat_activity WHERE pid = $1 AND wait_event_type = 'Lock' AND wait_event = 'advisory'`, [pid])) === 1) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
}
const pidOf = (c: Client) => num(c, `SELECT pg_backend_pid()`);

/** A trial user (a signup grant only) still gets the sample held: one res_ hold, the mission approved. */
export const sampleTrialApproves: Scenario = async ({ a }) => {
  const x = await planReady(a);
  const r = await approveCall(a, x);
  inv("sample_trial_approves", await isHeld(a, x, r), `a grant-only user's sample: ${JSON.stringify(r)}`);
};

/** A ledger top-up: the sample is refused with stale_plan / sample_after_topup, and nothing at all changed. */
export const sampleAfterTopup: Scenario = async ({ a }) => {
  const x = await planReady(a);
  await topupLedger(a, x.user);
  const before = await moneyState(a, x);
  const r = await approveCall(a, x);
  inv("sample_after_topup", canon(r) === REFUSED, `a topped-up user's sample: ${JSON.stringify(r)}`);
  inv("no_money_moved", (await moneyState(a, x)) === before, "the refusal changed the ledger, a quote, a job or the mission");
};

/** CTO O-TRIAL-BUILD-E (2), HoCR G1 P2-1: an approved topups row without a ledger row is "paying" as in trial_account: refused, nothing moved. */
export const sampleAfterApprovedTopup: Scenario = async ({ a }) => {
  const x = await planReady(a);
  await approvedTopup(a, x.user, false);
  const before = await moneyState(a, x);
  const r = await approveCall(a, x);
  inv("topup_parity", canon(r) === REFUSED && (await moneyState(a, x)) === before, `an approved topups row, no ledger row: ${JSON.stringify(r)}`);
};

/** Another user's top-up (ledger row and approved topups row) does not touch this user's sample. */
export const sampleAfterTopupOtherUser: Scenario = async ({ a }) => {
  const other = await sampleUser(a);
  await approvedTopup(a, other);
  const x = await planReady(a);
  const r = await approveCall(a, x);
  inv("approve_same_user", await isHeld(a, x, r), `another user's top-up refused this sample: ${JSON.stringify(r)}`);
};

/** A paying user's plan without a price pin is approved as before (no new lock, no new read). */
export const sampleUnpinnedPaying: Scenario = async ({ a }) => {
  const x = await planReady(a, { plan: { price: { unitPricePoints: 4.1, reservePoints: SAMPLE_HOLD } } });
  await topupLedger(a, x.user);
  const r = await approveCall(a, x);
  inv("unpinned_untouched", await isHeld(a, x, r), `an unpinned plan of a paying user: ${JSON.stringify(r)}`);
};

/** A paying user's continuation (price_pin.kind = 'continuation') needs the top-up by design: approved. */
export const sampleContinuationPaying: Scenario = async ({ a }) => {
  const x = await planReady(a, { plan: { price_pin: { kind: "continuation" }, price: { unitPricePoints: 4.1, reservePoints: SAMPLE_HOLD } } });
  await topupLedger(a, x.user);
  const r = await approveCall(a, x);
  inv("continuation_untouched", await isHeld(a, x, r), `a continuation of a paying user: ${JSON.stringify(r)}`);
};

/** A sample approved while trial keeps its hold: after a top-up the same call replays already_approved, nothing changes. */
export const sampleApprovedThenTopup: Scenario = async ({ a }) => {
  const x = await planReady(a);
  const first = await approveCall(a, x);
  inv("approved_kept", await isHeld(a, x, first), `the trial approval: ${JSON.stringify(first)}`);
  await topupLedger(a, x.user);
  const before = await moneyState(a, x);
  const again = await approveCall(a, x);
  inv("approved_kept", again.success === false && again.error === "already_approved" && (await moneyState(a, x)) === before,
    `the replay after the top-up: ${JSON.stringify(again)}`);
};

/** HoCR G1 P2-4: a top-up approval in flight (B holds signup_<uid>) makes the sample approval WAIT on that advisory lock (pg_stat_activity,
 * not timing); after B commits the sample is refused and nothing moved. */
export const sampleTopupRace: Scenario = async ({ a, b, open }) => {
  const x = await planReady(a);
  const topup = `top_${hex(12)}`;
  await a.query(`INSERT INTO public.topups (id, user_id, amount_egp, reference, sender_name, sender_phone, receipt_file_id, status)
    VALUES ($1, $2, 100, $3, 'synthetic', '0100', 'file', 'pending')`, [topup, x.user, `ref_${hex(12)}`]);
  const before = await moneyState(a, x);
  const watch = await open();
  await b.query("BEGIN");
  let committed = false;
  try {
    const t = await val<Json>(b, `SELECT public.approve_topup_atomic($1, NULL)`, [topup]);
    if (t.success !== true) throw new Error(`fixture: approve_topup_atomic ${JSON.stringify(t)}`);
    const pid = await pidOf(a);
    let done = false;
    const call = approveCall(a, x).finally(() => { done = true; });
    call.catch(() => undefined);
    const waited = await waitsOnAdvisory(watch, pid, () => done);
    await b.query("COMMIT");
    committed = true;
    const r = await call;
    inv("topup_race", waited, `the sample approval did not wait on the signup_ lock while a top-up was being approved: ${JSON.stringify(r)}`);
    const after = JSON.parse(await moneyState(a, x)) as Json;
    const ledgerBefore = (JSON.parse(before) as Json).ledger as Json[];
    inv("topup_race", canon(r) === REFUSED && canon(after.mission) === canon((JSON.parse(before) as Json).mission) && after.jobs === 0
      && (after.quotes as Json[]).length === 0 && (after.ledger as Json[]).length === ledgerBefore.length + 1
      && (after.ledger as Json[]).every((l) => l.type !== "reserve"), `after the top-up committed: ${JSON.stringify(r)} ${JSON.stringify(after)}`);
  } finally {
    if (!committed) await b.query("ROLLBACK").catch(() => undefined);
  }
};

/** The other order: the sample approval holds signup_<uid> first (open transaction), the top-up approval waits; then both succeed and the sample
 * keeps its hold (it was approved while the user was still trial). */
export const sampleTopupRaceReverse: Scenario = async ({ a, b, open }) => {
  const x = await planReady(a);
  const topup = `top_${hex(12)}`;
  await a.query(`INSERT INTO public.topups (id, user_id, amount_egp, reference, sender_name, sender_phone, receipt_file_id, status)
    VALUES ($1, $2, 100, $3, 'synthetic', '0100', 'file', 'pending')`, [topup, x.user, `ref_${hex(12)}`]);
  const watch = await open();
  await a.query("BEGIN");
  let committed = false;
  try {
    const r = await approveCall(a, x);
    const pid = await pidOf(b);
    let done = false;
    const t = val<Json>(b, `SELECT public.approve_topup_atomic($1, NULL)`, [topup]).finally(() => { done = true; });
    t.catch(() => undefined);
    const waited = await waitsOnAdvisory(watch, pid, () => done);
    await a.query("COMMIT");
    committed = true;
    const tr = await t;
    inv("race_reverse_order", waited && tr.success === true, `the top-up did not wait for the open sample approval: ${JSON.stringify(tr)}`);
    inv("race_reverse_order", await isHeld(a, x, r), `the sample approved first must keep its hold: ${JSON.stringify(r)}`);
  } finally {
    if (!committed) await a.query("ROLLBACK").catch(() => undefined);
  }
};

/** The merge re-applies the file after the CTO's manual apply: the body (md5 of prosrc) and the grants stay the same. */
export const sampleTopupApplyTwice: Scenario = async ({ a }) => {
  const state = () => val<string>(a, `SELECT md5(p.prosrc) || ' ' || has_function_privilege('anon', p.oid, 'EXECUTE') || ' '
    || has_function_privilege('authenticated', p.oid, 'EXECUTE') || ' ' || has_function_privilege('service_role', p.oid, 'EXECUTE')
    || ' ' || p.prosecdef FROM pg_proc p WHERE p.oid = 'public.accept_mission_quote_atomic(text,uuid,uuid,jsonb,timestamptz,text,text,jsonb,numeric,text[],timestamptz,integer)'::regprocedure`);
  const before = await state();
  await a.query(readFileSync(path.join(ROOT, SAMPLE_TOPUP_MIGRATION), "utf8"));
  const after = await state();
  inv("idempotent", before === after && / false false true false$/.test(after), `before ${before}, after ${after}`);
};

export const SAMPLE_AFTER_TOPUP: Record<string, Scenario> = {
  sampleTrialApproves, sampleAfterTopup, sampleAfterApprovedTopup, sampleAfterTopupOtherUser, sampleUnpinnedPaying, sampleContinuationPaying,
  sampleApprovedThenTopup, sampleTopupRace, sampleTopupRaceReverse, sampleTopupApplyTwice,
};

// ---------------------------------------------------------------- PR-F (D-0626): the 300 gift for NEW accounts only (PLAN-F §3 + HoCR G1-F P2-2/3/6)
// Every scenario runs on its own copy of the template (the mutant harness), because several assert whole-table counts (P2-6).
export const NEW_ONLY_MIGRATION = "supabase/migrations/20261214120000_signup_bonus_new_accounts_only.sql";
/** DT-20261214-welcome-grant-admin W2a: the PR-F grant body now lives in signup_bonus_grant_core (byte copy + 6 marked blocks). */
export const W2A_MIGRATION = "supabase/migrations/20261215100000_welcome_grant_admin.sql";
export const CORE_FN = "public.signup_bonus_grant_core(uuid,text,boolean,uuid)";
/** md5 of the core body as written in the W2a file (what prosrc must hold when the live core is the file's). */
export function w2aCoreBodyMd5(): string {
  const text = readFileSync(path.join(ROOT, W2A_MIGRATION), "utf8");
  const head = "CREATE OR REPLACE FUNCTION public.signup_bonus_grant_core(";
  const at = text.indexOf(head);
  if (at < 0 || text.indexOf(head, at + 1) >= 0) throw new Error("the core is not in the W2a file exactly once");
  const open = text.indexOf("AS $$", at) + "AS $$".length;
  const close = text.indexOf("\n$$;\n", open) + 1;
  return createHash("md5").update(text.slice(open, close)).digest("hex");
}
const OLD = "2020-01-01T00:00:00Z";
async function bonusOn(c: Client, cap = 100000): Promise<void> {
  await patchLimits(c, { mode: "enforce" });
  await c.query(`UPDATE public.settings_private SET value = 'true'::jsonb WHERE key = 'signup_bonus_enabled'`);
  await c.query(`UPDATE public.settings_private SET value = $1::jsonb WHERE key = 'signup_bonus_daily_cap'`, [String(cap)]);
}
const grantRpc = (c: Client, u: string, source: string) => rpc(c, "grant_signup_bonus_atomic", u, source);
const sweepRpc = (c: Client) => rpc(c, "signup_bonus_sweep", 200);
/** Whole-table money and bonus state (P2-6: only on an isolated copy). */
const bonusTables = (c: Client) => val<string>(c, `SELECT concat_ws(' ',
  (SELECT count(*) FROM public.credit_ledger), (SELECT coalesce(sum(delta), 0) FROM public.credit_ledger),
  (SELECT count(*) FROM public.credit_ledger_kinds), (SELECT count(*) FROM public.signup_bonus_claims),
  (SELECT count(*) FROM public.signup_bonus_events),
  (SELECT count(*) FROM public.signup_bonus_events WHERE alerted_at IS NULL AND reason IN ('grant_error', 'daily_cap', 'daily_cap_warn')))`);
const eventsOf = (c: Client, u: string, reason?: string) => num(c, `SELECT count(*) FROM public.signup_bonus_events WHERE user_id = $1
  AND ($2::text IS NULL OR reason = $2)`, [u, reason ?? null]);
const claimsOf = (c: Client, u: string) => q<{ granted: boolean; source: string }>(c, `SELECT granted, source FROM public.signup_bonus_claims WHERE user_id = $1`, [u]);
const fromValue = (c: Client) => val<string | null>(c, `SELECT value::text FROM public.settings_private WHERE key = 'signup_bonus_from'`);
async function restoreFrom(c: Client, saved: string | null): Promise<void> {
  if (saved === null) await c.query(`DELETE FROM public.settings_private WHERE key = 'signup_bonus_from'`);
  else await c.query(`INSERT INTO public.settings_private (key, value) VALUES ('signup_bonus_from', $1::jsonb)
    ON CONFLICT (key) DO UPDATE SET value = excluded.value`, [saved]);
}
/** Drain the sweep (anything a scenario left over) so `tried` counts only what this scenario adds. */
async function drainSweep(c: Client): Promise<void> {
  for (let i = 0; i < 3; i += 1) if (Number((await sweepRpc(c)).tried) === 0) return;
  throw new Error("the sweep did not drain");
}

/** The applied bodies are the W2a core (PR-F's body + B1-B6) behind the wrapper, and PR-F's sweep (a migration that failed to apply is
 * swallowed by the template build). PLAN-W-v2 P1-2: md5(live core) = md5(core as written in the W2a file). */
export const newOnlyLiveBody: Scenario = async ({ a }) => {
  const core = await val<string>(a, `SELECT md5(prosrc) FROM pg_proc WHERE oid = '${CORE_FN}'::regprocedure`);
  const grant = await val<string>(a, `SELECT prosrc FROM pg_proc WHERE oid = 'public.grant_signup_bonus_atomic(uuid,text)'::regprocedure`);
  const sweep = await val<string>(a, `SELECT prosrc FROM pg_proc WHERE oid = 'public.signup_bonus_sweep(integer)'::regprocedure`);
  inv("live_body", core === w2aCoreBodyMd5() && grant.includes("public.signup_bonus_grant_core(p_user_id, p_source, false, NULL)")
    && !grant.includes("'old_account'") && sweep.includes("AND u.created_at >= v_from"), "the W2a core, its wrapper and the PR-F sweep are not the live ones");
};

/** An old free confirmed account: trigger, dashboard, verify and sweep (as a source) all answer old_account and write nothing at all. */
export const newOnlyOldAllSources: Scenario = async ({ a }) => {
  await reset(a);
  await bonusOn(a);
  const o = await newUser(a, { createdAt: OLD, confirmed: false });
  const before = await bonusTables(a);
  await a.query(`UPDATE auth.users SET email_confirmed_at = now() WHERE id = $1`, [o]); // the confirm trigger (source trigger)
  for (const source of ["dashboard", "verify", "sweep"]) {
    const r = await grantRpc(a, o, source);
    inv("old_account", r.granted === false && r.reason === "old_account", `${source}: ${JSON.stringify(r)}`);
  }
  inv("old_account", (await bonusTables(a)) === before, `tables changed: ${before} -> ${await bonusTables(a)}`);
  const s = await sweepRpc(a);
  inv("old_account", Number(s.tried) === 0 && (await bonusTables(a)) === before, `the next sweep picked it: ${JSON.stringify(s)}`);
  await reset(a);
};

/** Old accounts the sweep would select today (an old retry event of each kind, or confirmed after the start date) are never candidates. */
export const newOnlyOldNotSwept: Scenario = async ({ a }) => {
  await reset(a);
  await bonusOn(a);
  await drainSweep(a);
  const confirmedNow = await newUser(a, { createdAt: OLD });
  const seeded: string[] = [];
  for (const reason of ["disabled", "daily_cap", "grant_error"]) {
    const u = await newUser(a, { createdAt: OLD });
    await a.query(`INSERT INTO public.signup_bonus_events (user_id, reason, source, detail, alerted_at) VALUES ($1, $2, 'dashboard', NULL, now())`, [u, reason]);
    seeded.push(u);
  }
  const before = await bonusTables(a);
  for (const run of [1, 2]) {
    const s = await sweepRpc(a);
    inv("sweep_skips_old", Number(s.tried) === 0 && Number(s.granted) === 0, `run ${run}: ${JSON.stringify(s)}`);
  }
  for (const u of [confirmedNow, ...seeded]) inv("sweep_skips_old", (await signupRows(a, u)) === 0 && (await claimsOf(a, u)).length === 0, `granted or claimed ${u}`);
  inv("sweep_skips_old", (await bonusTables(a)) === before, "the sweep wrote something for an old account");
  await reset(a);
};

/** A new confirmed account gets 300 once (as today); a second call answers already. */
export const newOnlyNewGrant: Scenario = async ({ a }) => {
  await reset(a);
  await bonusOn(a);
  const n = await newUser(a, { confirmed: false });
  await a.query(`UPDATE auth.users SET email_confirmed_at = now() WHERE id = $1`, [n]);
  const delta = await num(a, `SELECT coalesce(sum(delta), 0) FROM public.credit_ledger WHERE id = $1`, [`signup_${n}`]);
  const kind = await val<string>(a, `SELECT kind FROM public.credit_ledger_kinds WHERE ledger_id = $1`, [`signup_${n}`]);
  const claims = await claimsOf(a, n);
  inv("new_grant", delta === 300 && kind === "signup_bonus" && claims.length === 1 && claims[0].granted === true && claims[0].source === "trigger",
    `trigger grant: ${delta} ${kind} ${JSON.stringify(claims)}`);
  const again = await grantRpc(a, n, "dashboard");
  inv("new_grant", again.granted === false && again.already === true && (await signupRows(a, n)) === 1, `second call: ${JSON.stringify(again)}`);
  await reset(a);
};

/** created_at = the start date is new (grant and sweep); one microsecond before is old. */
export const newOnlyAgeBoundary: Scenario = async ({ a }) => {
  const saved = await fromValue(a);
  try {
    await reset(a); // switch off while the users are created: the trigger logs 'disabled' for new ones only
    const T = "2026-06-01T00:00:00Z";
    await a.query(`UPDATE public.settings_private SET value = to_jsonb($1::timestamptz) WHERE key = 'signup_bonus_from'`, [T]);
    const atT = await newUser(a, { createdAt: T });
    const justBefore = await newUser(a, { createdAt: "2026-05-31T23:59:59.999999Z" });
    const sweptAtT = await newUser(a, { createdAt: T });
    await a.query(`INSERT INTO public.signup_bonus_events (user_id, reason, source, detail, alerted_at) VALUES ($1, 'daily_cap', 'dashboard', NULL, now())`, [sweptAtT]);
    await bonusOn(a);
    const r = await grantRpc(a, atT, "dashboard");
    inv("age_boundary", r.granted === true && (await signupRows(a, atT)) === 1, `created at the start date: ${JSON.stringify(r)}`);
    const before = await bonusTables(a);
    const r2 = await grantRpc(a, justBefore, "dashboard");
    inv("age_boundary", r2.granted === false && r2.reason === "old_account" && (await bonusTables(a)) === before, `1 µs before: ${JSON.stringify(r2)}`);
    const s = await sweepRpc(a);
    inv("age_boundary", (await signupRows(a, sweptAtT)) === 1 && (await signupRows(a, justBefore)) === 0, `sweep at the start date: ${JSON.stringify(s)}`);
  } finally {
    await restoreFrom(a, saved);
    await reset(a);
  }
};

/** A new paying account: paid_account, one granted=false claim, no signup row (as today). */
export const newOnlyPaying: Scenario = async ({ a }) => {
  await reset(a);
  const p = await newUser(a);
  await approvedTopup(a, p);
  await bonusOn(a);
  const r = await grantRpc(a, p, "dashboard");
  const claims = await claimsOf(a, p);
  inv("paid_account", r.granted === false && r.reason === "paid_account" && claims.length === 1 && claims[0].granted === false
    && (await signupRows(a, p)) === 0 && (await eventsOf(a, p, "paid_account")) === 1, `${JSON.stringify(r)} ${JSON.stringify(claims)}`);
  await reset(a);
};

/** The backfill is unchanged: the dry run counts old free + old paying and writes nothing; the real run grants the free one, seals the paying one, and is not capped or counted. */
export const newOnlyBackfill: Scenario = async ({ a }) => {
  await reset(a);
  const f = await newUser(a, { createdAt: OLD });
  const p = await newUser(a, { createdAt: OLD });
  await approvedTopup(a, p);
  await newUser(a); // a new account is not a backfill candidate
  await bonusOn(a, 1);
  const before = await bonusTables(a);
  const dry = await rpc(a, "signup_bonus_backfill", 1000, true);
  inv("backfill_unchanged", canon(dry) === canon({ dry_run: true, candidates: 2, paying: 1, free: 1 }) && (await bonusTables(a)) === before,
    `dry run: ${JSON.stringify(dry)}`);
  const real = await rpc(a, "signup_bonus_backfill", 1000, false);
  inv("backfill_unchanged", real.granted === 1 && real.paid_account === 1 && real.other === 0 && real.skipped === 0, `real run: ${JSON.stringify(real)}`);
  const [cf, cp] = [await claimsOf(a, f), await claimsOf(a, p)];
  inv("backfill_unchanged", (await signupRows(a, f)) === 1 && cf.length === 1 && cf[0].granted === true && cf[0].source === "backfill"
    && (await signupRows(a, p)) === 0 && cp.length === 1 && cp[0].granted === false && cp[0].source === "backfill", `${JSON.stringify(cf)} ${JSON.stringify(cp)}`);
  inv("backfill_unchanged", (await num(a, `SELECT count(*) FROM public.signup_bonus_events WHERE reason IN ('daily_cap', 'daily_cap_warn')`)) === 0,
    "the backfill was capped or counted");
  await reset(a);
};

/** Cap 1: an old account does not use the slot; the first new grant writes ONE daily_cap_warn; the second new account gets daily_cap. */
export const newOnlyCapWarn: Scenario = async ({ a }) => {
  await reset(a);
  const o = await newUser(a, { createdAt: OLD });
  const n1 = await newUser(a);
  const n2 = await newUser(a);
  await bonusOn(a, 1);
  const warns = () => q<{ detail: string }>(a, `SELECT detail FROM public.signup_bonus_events WHERE reason = 'daily_cap_warn'`);
  inv("cap_warn", (await grantRpc(a, o, "dashboard")).reason === "old_account", "old account");
  const r1 = await grantRpc(a, n1, "dashboard");
  const w1 = await warns();
  inv("cap_warn", r1.granted === true && w1.length === 1 && w1[0].detail === "1/1", `first new: ${JSON.stringify(r1)} ${JSON.stringify(w1)}`);
  const r2 = await grantRpc(a, n2, "dashboard");
  inv("cap_warn", r2.granted === false && r2.reason === "daily_cap" && (await eventsOf(a, n2, "daily_cap")) === 1 && (await warns()).length === 1
    && (await signupRows(a, n2)) === 0, `second new: ${JSON.stringify(r2)}`);
  await reset(a);
};

/** Switch OFF: an old account leaves no event (so the sweep can never pre-select it); a new one still logs 'disabled' (the retry design). */
export const newOnlyOldSwitchOff: Scenario = async ({ a }) => {
  await reset(a);
  const o = await newUser(a, { createdAt: OLD });
  const n = await newUser(a);
  const r = await grantRpc(a, o, "dashboard");
  inv("old_no_event_off", r.reason === "old_account" && (await eventsOf(a, o)) === 0, `old: ${JSON.stringify(r)}, events ${await eventsOf(a, o)}`);
  const r2 = await grantRpc(a, n, "dashboard");
  inv("old_no_event_off", r2.reason === "disabled" && (await eventsOf(a, n, "disabled")) === 1, `new: ${JSON.stringify(r2)}`);
  await reset(a);
};

/** No start date: fail closed for every non-backfill source, ONE alerted grant_error per user per day. JSON null and a deleted row apart (P2-2). */
export const newOnlyFromNull: Scenario = async ({ a }) => {
  const saved = await fromValue(a);
  try {
    for (const state of ["json_null", "row_deleted"] as const) {
      await reset(a);
      const n = await newUser(a);
      if (state === "json_null") await a.query(`UPDATE public.settings_private SET value = 'null'::jsonb WHERE key = 'signup_bonus_from'`);
      else await a.query(`DELETE FROM public.settings_private WHERE key = 'signup_bonus_from'`);
      await bonusOn(a);
      for (const i of [1, 2]) {
        const r = await grantRpc(a, n, "dashboard");
        inv("from_null_closed", r.granted === false && r.reason === "grant_error", `${state} call ${i}: ${JSON.stringify(r)}`);
      }
      const ev = await q<{ detail: string }>(a, `SELECT detail FROM public.signup_bonus_events WHERE user_id = $1 AND reason = 'grant_error'`, [n]);
      inv("from_null_closed", ev.length === 1 && ev[0].detail === "no_start_date" && (await signupRows(a, n)) === 0 && (await claimsOf(a, n)).length === 0,
        `${state}: ${JSON.stringify(ev)}`);
      const s = await sweepRpc(a);
      inv("from_null_closed", Number(s.tried) === 0, `${state} sweep: ${JSON.stringify(s)}`);
      const b = await rpc(a, "signup_bonus_backfill", 1000, false);
      inv("from_null_closed", b.error === "no_start_date", `${state} backfill: ${JSON.stringify(b)}`);
      await restoreFrom(a, saved);
    }
  } finally {
    await restoreFrom(a, saved);
    await reset(a);
  }
};

/** created_at NULL (not possible in Supabase auth; the column has a default) fails closed as old. */
export const newOnlyCreatedNull: Scenario = async ({ a }) => {
  await reset(a);
  const u = randomUUID();
  await a.query(`INSERT INTO auth.users (id, email, email_confirmed_at, created_at) VALUES ($1, $2, now(), NULL)`, [u, `n${hex(10)}@example.com`]);
  await bonusOn(a);
  const r = await grantRpc(a, u, "dashboard");
  inv("created_null_closed", r.granted === false && r.reason === "old_account" && (await signupRows(a, u)) === 0, JSON.stringify(r));
  await reset(a);
};

/** P2-3: a guest created before the start date that converts later keeps its creation time: old_account. A guest created after it converts and gets 300. */
export const newOnlyGuestConverted: Scenario = async ({ a }) => {
  await reset(a);
  await bonusOn(a);
  const oldGuest = await newUser(a, { createdAt: OLD, confirmed: false, email: `guest_${hex(32)}@diger.tech` });
  const newGuest = await newUser(a, { confirmed: false, email: `guest_${hex(32)}@diger.tech` });
  for (const g of [oldGuest, newGuest]) {
    await a.query(`UPDATE auth.users SET email = $2, email_confirmed_at = now() WHERE id = $1`, [g, `c${hex(10)}@example.com`]);
  }
  const r = await grantRpc(a, oldGuest, "dashboard");
  inv("guest_creation_time", r.reason === "old_account" && (await signupRows(a, oldGuest)) === 0 && (await eventsOf(a, oldGuest)) === 0
    && (await claimsOf(a, oldGuest)).length === 0, `old guest: ${JSON.stringify(r)}`);
  inv("guest_creation_time", (await signupRows(a, newGuest)) === 1, "a guest created after the start date gets the gift on conversion");
  await reset(a);
};

/** The merge re-applies the W2a file after the CTO's manual apply (PLAN-W-v2 P1-2): the wrapper, the core and the sweep and their grants stay the same. */
export const newOnlyApplyTwice: Scenario = async ({ a }) => {
  const state = () => val<string>(a, `SELECT string_agg(md5(p.prosrc) || ' ' || has_function_privilege('anon', p.oid, 'EXECUTE') || ' '
    || has_function_privilege('authenticated', p.oid, 'EXECUTE') || ' ' || has_function_privilege('service_role', p.oid, 'EXECUTE')
    || ' ' || p.prosecdef, ' | ' ORDER BY p.proname) FROM pg_proc p
    WHERE p.oid IN ('public.grant_signup_bonus_atomic(uuid,text)'::regprocedure, '${CORE_FN}'::regprocedure, 'public.signup_bonus_sweep(integer)'::regprocedure)`);
  const before = await state();
  await a.query(readFileSync(path.join(ROOT, W2A_MIGRATION), "utf8"));
  const after = await state();
  inv("idempotent", before === after && /^\S+ false false true true \| \S+ false false false true \| \S+ false false true true$/.test(after), `before ${before}, after ${after}`);
};

export const NEW_ONLY: Record<string, Scenario> = {
  newOnlyLiveBody, newOnlyOldAllSources, newOnlyOldNotSwept, newOnlyNewGrant, newOnlyAgeBoundary, newOnlyPaying, newOnlyBackfill,
  newOnlyCapWarn, newOnlyOldSwitchOff, newOnlyFromNull, newOnlyCreatedNull, newOnlyGuestConverted, newOnlyApplyTwice,
};

// ---------------------------------------------------------------- DT-20261214-welcome-grant-admin W2a (PLAN-W-v1 T2.1-T2.15, T2.20 + PLAN-W-v2 P2-1/P2-8/P2-9)
// Run by `welcome-grant-admin.local-pg.test.ts` and by the mutant harness, each on its own copy of the template. Counts are per user,
// except the daily cap, which is read from the claims table and set relative to it.
async function newAdmin(c: Client): Promise<string> {
  const id = randomUUID();
  await c.query(`INSERT INTO auth.users (id, email, raw_app_meta_data) VALUES ($1, $2, '{"role":"admin"}'::jsonb)`, [id, `a${hex(10)}@example.com`]);
  return id;
}
const rid = () => `wg_${hex(20)}`;
/** A call that raises comes back as {error}: a mutant that makes a call fail is a red, never a harness error. */
async function tryRpc(c: Client, fn: string, ...args: unknown[]): Promise<Json> {
  try { return await rpc(c, fn, ...args); } catch (e) { return { error: e instanceof Error ? e.message : String(e) }; }
}
interface GrantOpts { reason?: string; note?: string | null; override?: boolean | null; overrideReason?: string | null; ack?: string[] | null; requestId?: string }
const adminGrant = (c: Client, admin: string, user: string, o: GrantOpts = {}) => tryRpc(c, "admin_grant_signup_bonus", admin, user,
  o.reason ?? "eligible_old_account", o.note ?? null, o.requestId ?? rid(), o.override ?? false, o.overrideReason ?? null, o.ack ?? null);
const manualAdd = (c: Client, admin: string, user: string, points: number, requestId = rid(), typed: number | null = null, reason = "order_compensation") =>
  tryRpc(c, "admin_manual_add_atomic", admin, user, points, reason, "تعويض طلب متأخر", requestId, typed);
const usedToday = (c: Client) => num(c, `SELECT count(*) FROM public.signup_bonus_claims WHERE granted AND source <> 'backfill'
  AND created_at >= (date_trunc('day', now() AT TIME ZONE 'utc') AT TIME ZONE 'utc')`);
const setCap = (c: Client, cap: number) => c.query(`UPDATE public.settings_private SET value = $1::jsonb WHERE key = 'signup_bonus_daily_cap'`, [String(cap)]);
const ledgerOf = (c: Client, u: string) => num(c, `SELECT count(*) FROM public.credit_ledger WHERE user_id = $1 AND type = 'grant'`, [u]);
const auditOf = (c: Client, u: string) => num(c, `SELECT count(*) FROM public.admin_grant_audit WHERE user_id = $1`, [u]);
const outboxOf = (c: Client, u: string, kind: string) => num(c, `SELECT count(*) FROM public.grant_email_outbox WHERE user_id = $1 AND kind = $2`, [u, kind]);
const actorOf = (c: Client, ledgerId: string) => val<string | null>(c, `SELECT actor_id::text FROM public.credit_ledger_kinds WHERE ledger_id = $1`, [ledgerId]);
const oldUser = (c: Client) => newUser(c, { createdAt: OLD });

/** T2.1 switch OFF: the admin grant is refused and writes nothing of its own; the manual add still works and queues one personal e-mail. */
export const wgSwitchOff: Scenario = async ({ a }) => {
  await reset(a);
  const admin = await newAdmin(a);
  const u = await oldUser(a);
  const r = await adminGrant(a, admin, u);
  inv("switch_off", r.granted === false && r.reason === "disabled" && (await ledgerOf(a, u)) === 0 && (await auditOf(a, u)) === 0
    && (await outboxOf(a, u, "personal")) === 0, `admin grant: ${JSON.stringify(r)}`);
  const m = await manualAdd(a, admin, u, 300);
  inv("switch_off", m.success === true && (await ledgerOf(a, u)) === 1 && (await auditOf(a, u)) === 1 && (await outboxOf(a, u, "personal")) === 1,
    `manual add: ${JSON.stringify(m)}`);
};

/** T2.2 paying: refused with and without the override, no signup row; the manual add of 300 works, with one audit and one personal e-mail. */
export const wgPaying: Scenario = async ({ a }) => {
  await reset(a);
  const admin = await newAdmin(a);
  const [p1, p2] = [await oldUser(a), await oldUser(a)];
  await approvedTopup(a, p1);
  await approvedTopup(a, p2);
  await bonusOn(a);
  const r1 = await adminGrant(a, admin, p1);
  const r2 = await adminGrant(a, admin, p2, { override: true, overrideReason: "طلب خاص من الإدارة" });
  for (const [p, r] of [[p1, r1], [p2, r2]] as const) {
    inv("paid_refused", r.granted === false && r.reason === "paid_account" && (await signupRows(a, p)) === 0 && (await auditOf(a, p)) === 0,
      `paying: ${JSON.stringify(r)}`);
  }
  const id = rid();
  const m = await manualAdd(a, admin, p1, 300, id);
  inv("paid_refused", m.success === true && (await auditOf(a, p1)) === 1 && (await outboxOf(a, p1, "personal")) === 1
    && (await actorOf(a, `adm_${id}`)) === admin, `manual add to a paying account: ${JSON.stringify(m)}`);
};

/** T2.3 the same request id twice (in a row, then from two connections at once): one ledger row, one audit row, one e-mail. */
export const wgReplay: Scenario = async ({ a, b }) => {
  await reset(a);
  await bonusOn(a);
  const admin = await newAdmin(a);
  const u = await oldUser(a);
  const id = rid();
  const r1 = await adminGrant(a, admin, u, { requestId: id });
  const r2 = await adminGrant(a, admin, u, { requestId: id });
  inv("replay_once", r1.granted === true && r2.granted === true && r2.replay === true, `in a row: ${JSON.stringify([r1, r2])}`);
  const v = await oldUser(a);
  const id2 = rid();
  const both = await Promise.all([adminGrant(a, admin, v, { requestId: id2 }), adminGrant(b, admin, v, { requestId: id2 })]);
  inv("replay_once", both.every((r) => r.granted === true) && both.filter((r) => r.replay === true).length === 1, `parallel: ${JSON.stringify(both)}`);
  const w = await oldUser(a);
  const id3 = rid();
  const m = await Promise.all([manualAdd(a, admin, w, 300, id3), manualAdd(b, admin, w, 300, id3)]);
  inv("replay_once", m.every((r) => r.success === true) && m.filter((r) => r.replay === true).length === 1, `manual parallel: ${JSON.stringify(m)}`);
  for (const [x, kind] of [[u, "personal"], [v, "personal"], [w, "personal"]] as const) {
    inv("replay_once", (await ledgerOf(a, x)) === 1 && (await auditOf(a, x)) === 1 && (await outboxOf(a, x, kind)) === 1, `rows for ${x}`);
  }
};

/** T2.4 the account already has signup_<uid>: 'already_granted', nothing written. */
export const wgAlready: Scenario = async ({ a }) => {
  await reset(a);
  await bonusOn(a);
  const admin = await newAdmin(a);
  const n = await newUser(a); // confirmed new account: the trigger grants it
  inv("already_granted", (await signupRows(a, n)) === 1, "the trigger granted the new account");
  const r = await adminGrant(a, admin, n);
  inv("already_granted", r.granted === false && r.reason === "already_granted" && (await ledgerOf(a, n)) === 1 && (await auditOf(a, n)) === 0
    && (await outboxOf(a, n, "personal")) === 0, JSON.stringify(r));
};

/** T2.5 a full day: refused without the override; the override needs a reason; with one it grants, and the audit says the override was used
 * (P2-9: over_cap from the engine) and the actor is the admin (P2-8). Ticked but not needed: audit false. The manual add ignores the cap. */
export const wgCap: Scenario = async ({ a }) => {
  await reset(a);
  await bonusOn(a);
  const admin = await newAdmin(a);
  await newUser(a); // one auto grant, so the day has at least one counted claim
  const full = await usedToday(a);
  await setCap(a, full);
  const [u1, u2, u3, u4] = [await oldUser(a), await oldUser(a), await oldUser(a), await oldUser(a)];
  const r1 = await adminGrant(a, admin, u1);
  inv("cap_override", r1.granted === false && r1.reason === "daily_cap" && (await ledgerOf(a, u1)) === 0 && (await auditOf(a, u1)) === 0, `no override: ${JSON.stringify(r1)}`);
  const r2 = await adminGrant(a, admin, u1, { override: true, overrideReason: " " });
  inv("cap_override", r2.granted === false && r2.reason === "override_reason_required" && (await ledgerOf(a, u1)) === 0, `override, no reason: ${JSON.stringify(r2)}`);
  const r3 = await adminGrant(a, admin, u1, { override: true, overrideReason: "حملة خاصة" });
  const [audit] = await q<{ override_cap: boolean; override_reason: string | null }>(a, `SELECT override_cap, override_reason FROM public.admin_grant_audit WHERE user_id = $1`, [u1]);
  inv("cap_override", r3.granted === true && r3.over_cap === true && audit?.override_cap === true && audit.override_reason === "حملة خاصة"
    && (await actorOf(a, `signup_${u1}`)) === admin, `override + reason: ${JSON.stringify(r3)} ${JSON.stringify(audit)}`);
  await setCap(a, 100000);
  const r4 = await adminGrant(a, admin, u2, { override: true, overrideReason: "حملة خاصة" });
  const [audit2] = await q<{ override_cap: boolean; override_reason: string | null }>(a, `SELECT override_cap, override_reason FROM public.admin_grant_audit WHERE user_id = $1`, [u2]);
  inv("cap_override", r4.granted === true && r4.over_cap === false && audit2?.override_cap === false && audit2.override_reason === null,
    `ticked, not needed: ${JSON.stringify(r4)} ${JSON.stringify(audit2)}`);
  const usedNow = await usedToday(a);
  await setCap(a, usedNow);
  const claims = await num(a, `SELECT count(*) FROM public.signup_bonus_claims`);
  const m = await manualAdd(a, admin, u3, 300);
  inv("cap_override", m.success === true && (await num(a, `SELECT count(*) FROM public.signup_bonus_claims`)) === claims && (await usedToday(a)) === usedNow,
    `manual add at a full day: ${JSON.stringify(m)}`);
  const r5 = await adminGrant(a, admin, u4);
  inv("cap_override", r5.reason === "daily_cap", `the manual add left the day full: ${JSON.stringify(r5)}`);
};

/** T2.6 above 1000 the typed number must match (server side); exactly 1000 needs none. */
export const wgTyped: Scenario = async ({ a }) => {
  await reset(a);
  const admin = await newAdmin(a);
  const u = await oldUser(a);
  for (const typed of [null, 1000]) {
    const r = await manualAdd(a, admin, u, 1001, rid(), typed);
    inv("typed_check", r.success === false && r.error === "typed_mismatch", `1001 typed ${typed}: ${JSON.stringify(r)}`);
  }
  inv("typed_check", (await ledgerOf(a, u)) === 0 && (await auditOf(a, u)) === 0, "a refused amount wrote a row");
  const ok = await manualAdd(a, admin, u, 1001, rid(), 1001);
  const ok2 = await manualAdd(a, admin, u, 1000, rid(), null);
  inv("typed_check", ok.success === true && ok2.success === true && (await ledgerOf(a, u)) === 2, `typed match / 1000: ${JSON.stringify([ok, ok2])}`);
};

/** T2.7 the admin grant serves OLD accounts; the auto sources still answer old_account for the same kind of account (PR-F intact). */
export const wgOldAccount: Scenario = async ({ a }) => {
  await reset(a);
  await bonusOn(a);
  const admin = await newAdmin(a);
  const [o1, o2] = [await oldUser(a), await oldUser(a)];
  const r = await adminGrant(a, admin, o1);
  inv("admin_old", r.granted === true && (await signupRows(a, o1)) === 1, `admin grant to an old account: ${JSON.stringify(r)}`);
  for (const source of ["dashboard", "verify", "sweep", "trigger"]) {
    const x = await grantRpc(a, o2, source);
    inv("admin_old", x.granted === false && x.reason === "old_account", `${source}: ${JSON.stringify(x)}`);
  }
  inv("admin_old", (await signupRows(a, o2)) === 0, "an auto source granted an old account");
};

const W2A_FUNCTIONS = [
  "public.signup_bonus_grant_core(uuid,text,boolean,uuid)",
  "public.admin_welcome_grant_internal(uuid,uuid,text,text,text,boolean,text,text[],text)",
  "public.admin_grant_signup_bonus(uuid,uuid,text,text,text,boolean,text,text[])",
  "public.admin_manual_add_atomic(uuid,uuid,numeric,text,text,text,numeric)",
  "public.block_admin_grant_audit_mutation()",
  "public.block_grant_email_outbox_delete()",
];
/** T2.8 the auto path refuses 'admin'; the engine refuses an actor or an override outside 'admin'; nobody but the owner runs core/internal. */
export const wgPrivileges: Scenario = async ({ a }) => {
  await reset(a);
  await bonusOn(a);
  const admin = await newAdmin(a);
  const o = await oldUser(a);
  const r = await grantRpc(a, o, "admin");
  inv("privileges", r.granted === false && r.reason === "bad_source" && (await signupRows(a, o)) === 0, `auto path with 'admin': ${JSON.stringify(r)}`);
  for (const [source, override, actor] of [["sweep", true, null], ["admin", false, null], ["trigger", false, admin], ["backfill", true, null]] as const) {
    const x = await tryRpc(a, "signup_bonus_grant_core", o, source, override, actor);
    inv("privileges", x.granted === false && x.reason === "bad_source", `core(${source}, ${override}, ${actor ? "actor" : "null"}): ${JSON.stringify(x)}`);
  }
  inv("privileges", (await signupRows(a, o)) === 0, "a refused source granted");
  const priv = await q<{ f: string; anon: boolean; auth: boolean; svc: boolean }>(a, `SELECT f, has_function_privilege('anon', f::regprocedure, 'EXECUTE') anon,
    has_function_privilege('authenticated', f::regprocedure, 'EXECUTE') auth, has_function_privilege('service_role', f::regprocedure, 'EXECUTE') svc
    FROM unnest($1::text[]) f`, [W2A_FUNCTIONS]);
  const svcAllowed = new Set(["public.admin_grant_signup_bonus(uuid,uuid,text,text,text,boolean,text,text[])", "public.admin_manual_add_atomic(uuid,uuid,numeric,text,text,text,numeric)"]);
  for (const p of priv) inv("privileges", !p.anon && !p.auth && p.svc === svcAllowed.has(p.f), `privileges of ${p.f}: ${JSON.stringify(p)}`);
  const wrapper = await q<{ anon: boolean; auth: boolean; svc: boolean }>(a, `SELECT has_function_privilege('anon', 'public.grant_signup_bonus_atomic(uuid,text)', 'EXECUTE') anon,
    has_function_privilege('authenticated', 'public.grant_signup_bonus_atomic(uuid,text)', 'EXECUTE') auth,
    has_function_privilege('service_role', 'public.grant_signup_bonus_atomic(uuid,text)', 'EXECUTE') svc`);
  inv("privileges", priv.length === W2A_FUNCTIONS.length && !wrapper[0].anon && !wrapper[0].auth && wrapper[0].svc, `wrapper: ${JSON.stringify(wrapper)}`);
};

/** T2.9 + P2-1 a non-admin caller is refused first, even with a request id that would replay; nothing is written. */
export const wgNotAdmin: Scenario = async ({ a }) => {
  await reset(a);
  await bonusOn(a);
  const admin = await newAdmin(a);
  const notAdmin = await newUser(a, { confirmed: false });
  await a.query(`UPDATE auth.users SET raw_user_meta_data = '{"role":"admin"}'::jsonb WHERE id = $1`, [notAdmin]); // user metadata is not a role
  const u = await oldUser(a);
  const r = await adminGrant(a, notAdmin, u);
  const m = await manualAdd(a, notAdmin, u, 300);
  const internal = await tryRpc(a, "admin_welcome_grant_internal", notAdmin, u, "eligible_old_account", null, rid(), false, null, null, null);
  const nul = await adminGrant(a, null as unknown as string, u);
  inv("not_admin", r.reason === "not_admin" && m.error === "not_admin" && internal.reason === "not_admin" && nul.reason === "not_admin",
    `non-admin: ${JSON.stringify([r, m, internal, nul])}`);
  const id = rid();
  const v = await oldUser(a);
  const ok = await manualAdd(a, admin, v, 300, id);
  const again = await manualAdd(a, notAdmin, v, 300, id);
  inv("not_admin", ok.success === true && again.success === false && again.error === "not_admin", `replayable id: ${JSON.stringify(again)}`);
  inv("not_admin", (await ledgerOf(a, u)) === 0 && (await auditOf(a, u)) === 0 && (await outboxOf(a, u, "personal")) === 0 && (await auditOf(a, v)) === 1,
    "a non-admin call wrote a row");
};

/** T2.10 an excluded account needs the acknowledgement; with it the grant goes through and the audit keeps it. */
export const wgExclusions: Scenario = async ({ a }) => {
  await reset(a);
  await bonusOn(a);
  const admin = await newAdmin(a);
  const u = await oldUser(a);
  await a.query(`INSERT INTO public.signup_bonus_exclusions (user_id, kind, reason, created_by) VALUES ($1, 'excluded', 'synthetic exclusion', 'test')`, [u]);
  const r = await adminGrant(a, admin, u);
  const r2 = await adminGrant(a, admin, u, { ack: ["test"] });
  inv("exclusions", r.granted === false && r.reason === "needs_ack" && r.warning === "excluded" && r2.reason === "needs_ack"
    && (await ledgerOf(a, u)) === 0 && (await auditOf(a, u)) === 0, `no ack: ${JSON.stringify([r, r2])}`);
  const ok = await adminGrant(a, admin, u, { ack: ["excluded"] });
  const ack = await val<string[]>(a, `SELECT ack_warnings FROM public.admin_grant_audit WHERE user_id = $1`, [u]);
  inv("exclusions", ok.granted === true && JSON.stringify(ack) === JSON.stringify(["excluded"]), `ack: ${JSON.stringify(ok)} ${JSON.stringify(ack)}`);
};

/** T2.11 the audit is append-only (UPDATE, DELETE, TRUNCATE raise); an outbox row is never removed (DELETE, TRUNCATE raise). */
export const wgAppendOnly: Scenario = async ({ a }) => {
  await reset(a);
  const admin = await newAdmin(a);
  const u = await oldUser(a);
  inv("append_only", (await manualAdd(a, admin, u, 300)).success === true, "seed");
  const raises = async (sql: string) => { try { await a.query(sql); return false; } catch { return true; } };
  const checks: Array<[string, string]> = [
    ["audit UPDATE", `UPDATE public.admin_grant_audit SET note = 'x'`],
    ["audit DELETE", `DELETE FROM public.admin_grant_audit`],
    ["audit TRUNCATE", `TRUNCATE public.admin_grant_audit`],
    ["outbox DELETE", `DELETE FROM public.grant_email_outbox`],
    ["outbox TRUNCATE", `TRUNCATE public.grant_email_outbox`],
  ];
  for (const [name, sql] of checks) inv("append_only", await raises(sql), `${name} did not raise`);
  inv("append_only", (await auditOf(a, u)) === 1 && (await outboxOf(a, u, "personal")) === 1, "a row was removed");
};

/** T2.12 + P2-1/P2-9 a request id belongs to one action, one user, one admin and one amount: anything else is a conflict and writes nothing. */
export const wgConflict: Scenario = async ({ a }) => {
  await reset(a);
  await bonusOn(a);
  const [admin, admin2] = [await newAdmin(a), await newAdmin(a)];
  const [u1, u2, u3, u4] = [await oldUser(a), await oldUser(a), await oldUser(a), await oldUser(a)];
  const id = rid();
  inv("request_id_conflict", (await adminGrant(a, admin, u1, { requestId: id })).granted === true, "first grant");
  const c1 = await adminGrant(a, admin, u2, { requestId: id });
  const c2 = await manualAdd(a, admin, u1, 300, id);
  const c3 = await adminGrant(a, admin2, u1, { requestId: id });
  inv("request_id_conflict", c1.reason === "request_id_conflict" && c2.error === "request_id_conflict" && c3.reason === "request_id_conflict",
    `grant id reused: ${JSON.stringify([c1, c2, c3])}`);
  const id2 = rid();
  inv("request_id_conflict", (await manualAdd(a, admin, u3, 300, id2)).success === true, "first manual add");
  const d1 = await manualAdd(a, admin, u4, 300, id2);
  const d2 = await manualAdd(a, admin, u3, 400, id2);
  const d3 = await manualAdd(a, admin2, u3, 300, id2);
  const d4 = await adminGrant(a, admin, u3, { requestId: id2 });
  inv("request_id_conflict", d1.error === "request_id_conflict" && d2.error === "request_id_conflict" && d3.error === "request_id_conflict"
    && d4.reason === "request_id_conflict", `manual id reused: ${JSON.stringify([d1, d2, d3, d4])}`);
  inv("request_id_conflict", (await ledgerOf(a, u2)) === 0 && (await ledgerOf(a, u4)) === 0 && (await ledgerOf(a, u1)) === 1 && (await ledgerOf(a, u3)) === 1
    && (await num(a, `SELECT count(*) FROM public.admin_grant_audit`)) === 2, "a conflict wrote a row");
};

/** T2.13 an admin claim and an override claim both count in the next auto grant's cap; daily_cap_warn stays one per day. */
export const wgCapCounts: Scenario = async ({ a }) => {
  await reset(a);
  await bonusOn(a);
  const admin = await newAdmin(a);
  const before = await usedToday(a);
  await setCap(a, before + 1);
  const r1 = await adminGrant(a, admin, await oldUser(a));
  const r2 = await adminGrant(a, admin, await oldUser(a), { override: true, overrideReason: "حملة خاصة" });
  inv("admin_counts", r1.granted === true && r2.granted === true && r2.over_cap === true && (await usedToday(a)) === before + 2, `admin claims: ${JSON.stringify([r1, r2])}`);
  await setCap(a, before + 2);
  const n = await newUser(a, { confirmed: false });
  await a.query(`UPDATE auth.users SET email_confirmed_at = now() WHERE id = $1`, [n]);
  inv("admin_counts", (await signupRows(a, n)) === 0 && (await eventsOf(a, n, "daily_cap")) === 1, "the auto grant did not see the admin claims");
  const warns = await num(a, `SELECT count(*) FROM public.signup_bonus_events WHERE reason = 'daily_cap_warn'
    AND created_at >= (date_trunc('day', now() AT TIME ZONE 'utc') AT TIME ZONE 'utc')`);
  inv("admin_counts", warns === 1, `daily_cap_warn rows today: ${warns}`);
};

/** T2.14 the auto paths return exactly PR-F's jsonb, record no actor, and queue one welcome_gift row; refusals are unchanged. */
export const wgAutoParity: Scenario = async ({ a }) => {
  await reset(a);
  await bonusOn(a);
  const n = await newUser(a, { confirmed: false });
  await a.query(`UPDATE auth.users SET email_confirmed_at = now() WHERE id = $1`, [n]);
  const d = await newUser(a, { confirmed: false });
  const off = await grantRpc(a, d, "verify");
  await a.query(`UPDATE auth.users SET email_confirmed_at = now() WHERE id = $1`, [d]);
  inv("auto_parity", canon(off) === canon({ granted: false, reason: "unconfirmed" }), `unconfirmed: ${JSON.stringify(off)}`);
  const x = await newUser(a, { confirmed: false });
  await a.query(`UPDATE public.settings_private SET value = 'false'::jsonb WHERE key = 'signup_bonus_enabled'`);
  await a.query(`UPDATE auth.users SET email_confirmed_at = now() WHERE id = $1`, [x]);
  await bonusOn(a);
  const r = await grantRpc(a, x, "dashboard");
  const again = await grantRpc(a, x, "verify");
  inv("auto_parity", canon(r) === canon({ granted: true, points: 300 }) && canon(again) === canon({ granted: false, already: true }),
    `dashboard: ${JSON.stringify(r)} again: ${JSON.stringify(again)}`);
  for (const u of [n, d, x]) {
    inv("auto_parity", (await signupRows(a, u)) === 1 && (await actorOf(a, `signup_${u}`)) === null && (await outboxOf(a, u, "welcome_gift")) === 1
      && (await outboxOf(a, u, "personal")) === 0, `auto grant rows for ${u}`);
  }
  const g = await val<string>(a, `SELECT grant_ref || ' ' || status || ' ' || attempts FROM public.grant_email_outbox WHERE user_id = $1`, [x]);
  inv("auto_parity", g === `signup_${x} pending 0`, `outbox row: ${g}`);
};

/** T2.15 the audit and outbox rows are in the grant's transaction: a failing outbox insert rolls back the ledger, kinds and claim rows. */
export const wgAtomic: Scenario = async ({ a }) => {
  await reset(a);
  await bonusOn(a);
  const admin = await newAdmin(a);
  const o = await oldUser(a);
  await a.query(`INSERT INTO public.grant_email_outbox (grant_ref, user_id, kind) VALUES ($1, $2, 'personal')`, [`signup_${o}`, o]);
  const r = await adminGrant(a, admin, o);
  inv("atomic", typeof r.error === "string" && (await signupRows(a, o)) === 0 && (await claimsOf(a, o)).length === 0 && (await auditOf(a, o)) === 0
    && (await num(a, `SELECT count(*) FROM public.credit_ledger_kinds WHERE ledger_id = $1`, [`signup_${o}`])) === 0, `admin grant: ${JSON.stringify(r)}`);
  const u = await oldUser(a);
  const id = rid();
  await a.query(`INSERT INTO public.grant_email_outbox (grant_ref, user_id, kind) VALUES ($1, $2, 'personal')`, [`adm_${id}`, u]);
  const m = await manualAdd(a, admin, u, 300, id);
  inv("atomic", typeof m.error === "string" && m.success === undefined && (await ledgerOf(a, u)) === 0 && (await auditOf(a, u)) === 0, `manual add: ${JSON.stringify(m)}`);
};

/** T2.20 no new ledger writer: only the core (the PR-F byte copy) inserts into credit_ledger; the manual add goes through admin_grant_credit_atomic. */
export const wgNoLedgerInsert: Scenario = async ({ a }) => {
  const src = await q<{ f: string; s: string }>(a, `SELECT f, prosrc s FROM unnest($1::text[]) f JOIN pg_proc p ON p.oid = f::regprocedure`,
    [[...W2A_FUNCTIONS, "public.grant_signup_bonus_atomic(uuid,text)"]]);
  const writer = /INSERT\s+INTO\s+public\.credit_ledger\s*\(/gi;
  for (const { f, s } of src) {
    const n = (s.match(writer) ?? []).length;
    inv("no_ledger_insert", n === (f === CORE_FN ? 1 : 0), `${f} has ${n} credit_ledger inserts`);
  }
  inv("no_ledger_insert", src.length === W2A_FUNCTIONS.length + 1
    && src.find((x) => x.f.startsWith("public.admin_manual_add_atomic"))!.s.includes("public.admin_grant_credit_atomic(p_admin_id, p_user_id, p_points, p_note, p_request_id)"),
    "the manual add does not call admin_grant_credit_atomic");
};

/** HoCR G2 P2-1: never two gift e-mails for one user. The unique index refuses a second welcome_gift row (here grant_ref adm_…) for a user
 * who already has one; a personal row for the same user is still accepted (the index is only on welcome_gift). */
export const wgOneGift: Scenario = async ({ a }) => {
  await reset(a);
  await bonusOn(a);
  const n = await newUser(a); // confirmed new account: the trigger grants it and queues one welcome_gift row
  inv("one_welcome_gift", (await signupRows(a, n)) === 1 && (await outboxOf(a, n, "welcome_gift")) === 1, "the auto grant queued no welcome_gift row");
  let err = "";
  try {
    await a.query(`INSERT INTO public.grant_email_outbox (grant_ref, user_id, kind) VALUES ($1, $2, 'welcome_gift')`, [`adm_${rid()}`, n]);
  } catch (e) { err = e instanceof Error ? e.message : String(e); }
  inv("one_welcome_gift", err.includes("grant_email_outbox_one_welcome_gift") && (await outboxOf(a, n, "welcome_gift")) === 1,
    `second welcome_gift row: ${err || "accepted"}`);
  await a.query(`INSERT INTO public.grant_email_outbox (grant_ref, user_id, kind) VALUES ($1, $2, 'personal')`, [`adm_${rid()}`, n]);
  inv("one_welcome_gift", (await outboxOf(a, n, "personal")) === 1, "a personal row was refused");
};

/** HoCR G2 P2-2: the old credit route (admin_grant_credit_atomic) already used request id X; the manual add with the same X gets
 * already_granted from the reused writer and must answer request_id_conflict with no audit and no e-mail (it granted no points). */
export const wgOldRouteConflict: Scenario = async ({ a }) => {
  await reset(a);
  const admin = await newAdmin(a);
  const u = await oldUser(a);
  const id = rid();
  const old = await tryRpc(a, "admin_grant_credit_atomic", admin, u, 300, "تعويض من الصفحة القديمة", id);
  inv("old_route_conflict", old.success === true && old.already_granted === false && (await ledgerOf(a, u)) === 1, `old route: ${JSON.stringify(old)}`);
  const m = await manualAdd(a, admin, u, 300, id);
  inv("old_route_conflict", m.success === false && m.error === "request_id_conflict" && (await ledgerOf(a, u)) === 1 && (await auditOf(a, u)) === 0
    && (await outboxOf(a, u, "personal")) === 0 && (await num(a, `SELECT count(*) FROM public.admin_grant_audit WHERE request_id = $1`, [id])) === 0,
    `manual add with the old route's id: ${JSON.stringify(m)}`);
};

/** HoCR G2 P2-3: a reason code outside the list, or reason 'other' with a note under 3 characters (after trim), is refused before any
 * write; nothing lands in the append-only audit. Welcome grant (internal L346-352) and manual add (L451-453; its note rule is the reused
 * admin_grant_credit_atomic's). Positive control: 'other' with a 3-character note grants and the audit keeps the code. */
export const wgReasonNote: Scenario = async ({ a }) => {
  await reset(a);
  await bonusOn(a);
  const admin = await newAdmin(a);
  const grantCases: Array<[string, string | null, string]> = [
    ["not_a_reason", "ملاحظة كافية", "bad_reason"],
    ["other", "ab", "bad_note"],
    ["other", "  ab  ", "bad_note"],
    ["other", null, "bad_note"],
    ["signup_glitch", "x".repeat(201), "bad_note"],
  ];
  for (const [reason, note, want] of grantCases) {
    const u = await oldUser(a);
    const r = await adminGrant(a, admin, u, { reason, note });
    inv("reason_note", r.granted === false && r.reason === want && (await ledgerOf(a, u)) === 0 && (await auditOf(a, u)) === 0
      && (await outboxOf(a, u, "personal")) === 0 && (await claimsOf(a, u)).length === 0, `welcome grant ${reason}/${JSON.stringify(note)}: ${JSON.stringify(r)}`);
  }
  const manualCases: Array<[string, string, string]> = [
    ["not_a_reason", "تعويض طلب متأخر", "bad_reason"],
    ["other", "ab", "invalid_note"],
  ];
  for (const [reason, note, want] of manualCases) {
    const u = await oldUser(a);
    const m = await tryRpc(a, "admin_manual_add_atomic", admin, u, 300, reason, note, rid(), null);
    inv("reason_note", m.success === false && m.error === want && (await ledgerOf(a, u)) === 0 && (await auditOf(a, u)) === 0
      && (await outboxOf(a, u, "personal")) === 0, `manual add ${reason}/${note}: ${JSON.stringify(m)}`);
  }
  const ok = await oldUser(a);
  const r = await adminGrant(a, admin, ok, { reason: "other", note: "abc" });
  const code = await val<string>(a, `SELECT reason_code || ' ' || note FROM public.admin_grant_audit WHERE user_id = $1`, [ok]);
  inv("reason_note", r.granted === true && code === "other abc", `control: ${JSON.stringify(r)} ${code}`);
};

/** HoCR G2 P2-4: the auto gift's welcome_gift row is in the grant's transaction. A row already holding grant_ref signup_<uid> makes the
 * B5 insert fail; the core's handler then returns grant_error and rolls back the ledger, kinds and claim rows (behaviour, not bytes). */
export const wgAutoAtomic: Scenario = async ({ a }) => {
  await reset(a);
  await bonusOn(a);
  const kindsOf = (u: string) => num(a, `SELECT count(*) FROM public.credit_ledger_kinds WHERE ledger_id = $1`, [`signup_${u}`]);
  const n = await newUser(a, { confirmed: false });
  await a.query(`INSERT INTO public.grant_email_outbox (grant_ref, user_id, kind) VALUES ($1, $2, 'personal')`, [`signup_${n}`, n]);
  await a.query(`UPDATE auth.users SET email_confirmed_at = now() WHERE id = $1`, [n]);
  const confirmed = await val<boolean>(a, `SELECT email_confirmed_at IS NOT NULL FROM auth.users WHERE id = $1`, [n]);
  inv("auto_atomic", confirmed === true && (await signupRows(a, n)) === 0 && (await kindsOf(n)) === 0 && (await claimsOf(a, n)).length === 0
    && (await outboxOf(a, n, "welcome_gift")) === 0 && (await eventsOf(a, n, "grant_error")) === 1, "confirm with a taken grant_ref");
  const r = await grantRpc(a, n, "dashboard");
  inv("auto_atomic", canon(r) === canon({ granted: false, reason: "grant_error" }) && (await signupRows(a, n)) === 0 && (await kindsOf(n)) === 0
    && (await claimsOf(a, n)).length === 0 && (await outboxOf(a, n, "welcome_gift")) === 0, `dashboard: ${JSON.stringify(r)}`);
};

export const WELCOME_ADMIN: Record<string, Scenario> = {
  wgSwitchOff, wgPaying, wgReplay, wgAlready, wgCap, wgTyped, wgOldAccount, wgPrivileges, wgNotAdmin, wgExclusions, wgAppendOnly, wgConflict,
  wgCapCounts, wgAutoParity, wgAtomic, wgNoLedgerInsert, wgOneGift, wgOldRouteConflict, wgReasonNote, wgAutoAtomic,
};

// ---------------------------------------------------------------- DT-20261214-welcome-grant-admin W3a (PLAN-W-v1 T3.1-T3.5 + PLAN-W-v2 P2-6, P2-7)
// Run by `welcome-grant-bulk.local-pg.test.ts` and by its mutants, each on its own copy of the template. The bulk tool serves OLD accounts
// (created before signup_bonus_from), so every scenario sets the start date first. Counts are per user.
export const W3A_MIGRATION = "supabase/migrations/20261215110000_welcome_grant_bulk.sql";
export const W3A_FUNCTIONS = [
  "public.signup_bonus_list_hash(uuid[])",
  "public.admin_bulk_preview(uuid,uuid[])",
  "public.admin_bulk_start(uuid,text,uuid[])",
  "public.admin_bulk_grant_one(uuid,text,uuid[],uuid,text,text,boolean,text)",
  "public.block_bulk_preview_mutation()",
  "public.block_bulk_confirmation_mutation()",
];
const FROM_DATE = "2025-01-01T00:00:00Z";
const setFrom = (c: Client) => restoreFrom(c, JSON.stringify(FROM_DATE));
const sortIds = (ids: string[]) => [...new Set(ids)].sort();
/** The plan's hash, computed outside the database: sha256 of the distinct ids, sorted as text, joined by ','. */
export const jsListHash = (ids: string[]) => createHash("sha256").update(sortIds(ids).join(",")).digest("hex");
const bkPreview = (c: Client, admin: string | null, ids: string[] | null) => tryRpc(c, "admin_bulk_preview", admin, ids);
const bkStart = (c: Client, admin: string, hash: string, ids: string[]) => tryRpc(c, "admin_bulk_start", admin, hash, ids);
interface BulkOpts { reason?: string; note?: string | null; override?: boolean; overrideReason?: string | null }
const bkOne = (c: Client, admin: string, hash: string, ids: string[], u: string, o: BulkOpts = {}) => tryRpc(c, "admin_bulk_grant_one", admin, hash, ids, u,
  o.reason ?? "eligible_old_account", o.note ?? null, o.override ?? false, o.overrideReason ?? null);
const confirmList = (c: Client, hash: string, n: number) => c.query(`INSERT INTO public.signup_bonus_bulk_confirmations (list_hash, user_count, decision_ref, confirmed_by)
  VALUES ($1, $2, 'D-0999', 'scratch-test')`, [hash, n]);
const previewRows = (c: Client) => num(c, `SELECT count(*) FROM public.signup_bonus_bulk_previews`);
const auditAll = (c: Client) => num(c, `SELECT count(*) FROM public.admin_grant_audit`);
const outboxAll = (c: Client) => num(c, `SELECT count(*) FROM public.grant_email_outbox`);
const ledgerSum = (c: Client) => num(c, `SELECT coalesce(sum(delta), 0) FROM public.credit_ledger`);
/** Test-only clock moves on a preview row (the table refuses every other change, so the trigger is off for this one statement). */
async function movePreviews(c: Client, set: string, hash: string): Promise<void> {
  await c.query(`ALTER TABLE public.signup_bonus_bulk_previews DISABLE TRIGGER trg_block_bulk_preview_mutation`);
  try { await c.query(`UPDATE public.signup_bonus_bulk_previews SET ${set} WHERE list_hash = $1`, [hash]); }
  finally { await c.query(`ALTER TABLE public.signup_bonus_bulk_previews ENABLE TRIGGER trg_block_bulk_preview_mutation`); }
}
/** Preview → confirm → start of exactly these ids (all must be eligible); every failed step is a red on `field`. */
async function startedList(c: Client, admin: string, ids: string[], field: string): Promise<{ hash: string; ids: string[] }> {
  const p = await bkPreview(c, admin, ids);
  inv(field, p.ok === true && p.count === sortIds(ids).length, `preview: ${JSON.stringify(p)}`);
  await confirmList(c, String(p.list_hash), Number(p.count));
  const s = await bkStart(c, admin, String(p.list_hash), p.user_ids as string[]);
  inv(field, s.ok === true, `start: ${JSON.stringify(s)}`);
  return { hash: String(p.list_hash), ids: p.user_ids as string[] };
}
const skippedOf = (p: Json) => Object.fromEntries(((p.skipped ?? []) as Array<{ user_id: string; reason: string }>).map((s) => [s.user_id, s.reason]));

/** T3.1 the preview lists exactly the eligible OLD accounts (sorted, the plan's hash), never grants; the run grants exactly count × points. */
export const bkPreviewExact: Scenario = async ({ a }) => {
  await reset(a);
  await setFrom(a);
  const admin = await newAdmin(a);
  const fresh = await newUser(a); // a new account while the switch is off: no grant, and not an old account
  await bonusOn(a);
  const ok = [await oldUser(a), await oldUser(a), await oldUser(a)];
  const paying = await oldUser(a);
  await approvedTopup(a, paying);
  const excluded = await oldUser(a);
  await a.query(`INSERT INTO public.signup_bonus_exclusions (user_id, kind, reason, created_by) VALUES ($1, 'excluded', 'synthetic exclusion', 'test')`, [excluded]);
  const single = await oldUser(a);
  inv("preview_exact", (await adminGrant(a, admin, single)).granted === true, "seed: the single admin grant");
  const ids = [...ok, paying, excluded, single, fresh].reverse();
  const before = [await bonusTables(a), await auditAll(a), await outboxAll(a)].join("|");
  const p = await bkPreview(a, admin, ids);
  const after = [await bonusTables(a), await auditAll(a), await outboxAll(a)].join("|");
  inv("preview_no_grant", p.ok === true && before === after && (await previewRows(a)) === 1, `the preview wrote money rows: ${before} → ${after}`);
  for (const u of ok) inv("preview_no_grant", (await signupRows(a, u)) === 0 && (await auditOf(a, u)) === 0, "the preview granted");
  const want = sortIds(ok);
  inv("preview_exact", JSON.stringify(p.user_ids) === JSON.stringify(want) && p.count === 3 && Number(p.points_each) === 300
    && Number(p.total_points) === 900 && p.confirmed === false && p.list_hash === jsListHash(want), `preview: ${JSON.stringify(p)}`);
  const sk = skippedOf(p);
  inv("preview_exact", sk[paying] === "paid_account" && sk[excluded] === "excluded" && sk[single] === "already_granted" && sk[fresh] === "new_account"
    && Object.keys(sk).length === 4, `skipped: ${JSON.stringify(p.skipped)}`);
  await confirmList(a, String(p.list_hash), 3);
  const p2 = await bkPreview(a, admin, [...ok].reverse());
  inv("preview_exact", p2.confirmed === true && p2.list_hash === p.list_hash, `confirmed preview: ${JSON.stringify(p2)}`);
  const s = await bkStart(a, admin, String(p.list_hash), want);
  const sum0 = await ledgerSum(a);
  const rs = [];
  for (const u of want) rs.push(await bkOne(a, admin, String(p.list_hash), want, u));
  inv("preview_exact", s.ok === true && rs.every((r) => r.granted === true) && (await ledgerSum(a)) - sum0 === Number(p.total_points),
    `run: ${JSON.stringify([s, rs])}`);
  for (const u of want) {
    const hash = await val<string>(a, `SELECT list_hash FROM public.admin_grant_audit WHERE user_id = $1`, [u]);
    inv("preview_exact", (await signupRows(a, u)) === 1 && hash === p.list_hash && (await outboxOf(a, u, "personal")) === 1
      && (await actorOf(a, `signup_${u}`)) === admin, `rows of ${u}`);
  }
};

/** Paid, internal and guest accounts are refused WITH a reason: left out of the preview, and refused again at grant time if a list holds them. */
export const bkSkipReasons: Scenario = async ({ a }) => {
  await reset(a);
  await setFrom(a);
  await bonusOn(a);
  const admin = await newAdmin(a);
  const paid = await oldUser(a);
  await approvedTopup(a, paid);
  const paidLedger = await oldUser(a);
  await a.query(`INSERT INTO public.credit_ledger (id, user_id, delta, type, note) VALUES ($1, $2, 1000, 'topup', 'seed')`, [`top_${hex(12)}`, paidLedger]);
  const guest = await newUser(a, { email: `guest_${hex(32)}@diger.tech`, createdAt: OLD });
  const internal = await newUser(a, { email: `staff${hex(6)}@diger.tech`, createdAt: OLD });
  const unconfirmed = await newUser(a, { confirmed: false, createdAt: OLD });
  const suspended = await oldUser(a);
  await a.query(`UPDATE auth.users SET banned_until = now() + interval '1 day' WHERE id = $1`, [suspended]);
  const good = await oldUser(a);
  const later = await oldUser(a);
  const p = await bkPreview(a, admin, [paid, paidLedger, guest, internal, unconfirmed, suspended, good, later]);
  const sk = skippedOf(p);
  inv("skip_reasons", p.ok === true && JSON.stringify(p.user_ids) === JSON.stringify(sortIds([good, later])) && sk[paid] === "paid_account"
    && sk[paidLedger] === "paid_account" && sk[guest] === "guest_or_internal" && sk[internal] === "guest_or_internal" && sk[unconfirmed] === "unconfirmed"
    && sk[suspended] === "suspended", `preview: ${JSON.stringify(p)}`);
  // `later` tops up between the preview and the run: the grant itself refuses it with the reason.
  await confirmList(a, String(p.list_hash), 2);
  inv("skip_reasons", (await bkStart(a, admin, String(p.list_hash), p.user_ids as string[])).ok === true, "start");
  await approvedTopup(a, later);
  const r = await bkOne(a, admin, String(p.list_hash), p.user_ids as string[], later);
  inv("skip_reasons", r.granted === false && r.reason === "paid_account" && (await signupRows(a, later)) === 0 && (await auditOf(a, later)) === 0,
    `paid at run time: ${JSON.stringify(r)}`);
  // A confirmed, started list that holds a guest and an internal account (the preview was bypassed): the grant refuses both.
  const odd = [guest, internal];
  const h = jsListHash(odd);
  await a.query(`INSERT INTO public.signup_bonus_bulk_previews (list_hash, user_ids, admin_id, expires_at, started_at)
    VALUES ($1, $2::uuid[], $3, now() + interval '10 minutes', now())`, [h, sortIds(odd), admin]);
  await confirmList(a, h, 2);
  for (const u of odd) {
    const x = await bkOne(a, admin, h, sortIds(odd), u);
    inv("skip_reasons", x.granted === false && x.reason === "guest_or_internal" && (await signupRows(a, u)) === 0, `bypassed preview: ${JSON.stringify(x)}`);
  }
};

/** P2-6 made deterministic: `first` runs inside an open transaction on `a`, `second` starts on `b` and must be seen waiting on a lock
 * (its statement snapshot still shows the row open) before `a` commits; the answer of `second` is then the EvalPlanQual re-check. */
async function racedStarts(a: Client, b: Client, first: () => Promise<Json>, second: () => Promise<Json>): Promise<[Json, Json]> {
  const bPid = await num(b, `SELECT pg_backend_pid()`);
  await a.query("BEGIN");
  let r1: Json;
  let pending: Promise<Json> | null = null;
  try {
    r1 = await first();
    pending = second();
    let waiting = false;
    for (let i = 0; i < 200 && !waiting; i += 1) {
      waiting = (await num(a, `SELECT count(*) FROM pg_stat_activity WHERE pid = $1 AND wait_event_type = 'Lock'`, [bPid])) === 1;
      if (!waiting) await new Promise((r) => setTimeout(r, 25));
    }
    if (!waiting) throw new Error("the second start never waited on the first one's row lock");
  } finally {
    await a.query("COMMIT");
  }
  return [r1, await pending];
}

/** T3.2 + P2-6 a token is the hash of exactly these ids (in any order), lives 10 minutes, starts ONE run (two parallel starts: one ok), and a
 * started run grants for 15 minutes only. */
export const bkToken: Scenario = async ({ a, b }) => {
  await reset(a);
  await setFrom(a);
  await bonusOn(a);
  const admin = await newAdmin(a);
  const list = [await oldUser(a), await oldUser(a)];
  const other = [await oldUser(a), await oldUser(a)];
  const p = await bkPreview(a, admin, list);
  const h = String(p.list_hash);
  await confirmList(a, h, 2);
  const m1 = await bkStart(a, admin, h, other);
  const m2 = await bkStart(a, admin, h, [list[0]]);
  inv("token", m1.reason === "token_mismatch" && m2.reason === "token_mismatch", `another set: ${JSON.stringify([m1, m2])}`);
  await movePreviews(a, "expires_at = now() - interval '1 second'", h);
  const ex = await bkStart(a, admin, h, list);
  inv("token", ex.reason === "token_expired", `expired: ${JSON.stringify(ex)}`);
  inv("token", (await bkPreview(a, admin, list)).list_hash === h, "second preview");
  const rev = await bkStart(a, admin, h, [...list].reverse());
  const again = await bkStart(a, admin, h, list);
  inv("token", rev.ok === true && again.reason === "token_expired", `same set in another order, then the same token again: ${JSON.stringify([rev, again])}`);
  inv("token", (await bkPreview(a, admin, list)).list_hash === h, "third preview");
  const both = await racedStarts(a, b, () => bkStart(a, admin, h, list), () => bkStart(b, admin, h, list));
  inv("token", both[0].ok === true && both[1].reason === "token_expired", `two parallel starts: ${JSON.stringify(both)}`);
  inv("token", (await bkPreview(a, admin, list)).list_hash === h, "fourth preview");
  const free = await Promise.all([bkStart(a, admin, h, list), bkStart(b, admin, h, list)]);
  inv("token", free.filter((r) => r.ok === true).length === 1 && free.filter((r) => r.reason === "token_expired").length === 1,
    `two free-running starts: ${JSON.stringify(free)}`);
  // The grant re-checks the hash of the ids it is given.
  const x = await bkOne(a, admin, h, other, other[0]);
  inv("token", x.granted === false && x.reason === "token_mismatch" && (await signupRows(a, other[0])) === 0, `grant with another set: ${JSON.stringify(x)}`);
  const ok = await bkOne(a, admin, h, list, list[0]);
  inv("token", ok.granted === true, `grant in the window: ${JSON.stringify(ok)}`);
  await movePreviews(a, "started_at = started_at - interval '16 minutes'", h);
  const late = await bkOne(a, admin, h, list, list[1]);
  inv("token", late.granted === false && late.reason === "token_expired" && (await signupRows(a, list[1])) === 0, `after 15 minutes: ${JSON.stringify(late)}`);
};

/** T3.3 no confirmation (or one for another count) refuses the start AND every grant; an account outside the list is refused; max 50. */
export const bkConfirm: Scenario = async ({ a }) => {
  await reset(a);
  await setFrom(a);
  await bonusOn(a);
  const admin = await newAdmin(a);
  const list = [await oldUser(a), await oldUser(a)];
  const p = await bkPreview(a, admin, list);
  const h = String(p.list_hash);
  const s = await bkStart(a, admin, h, list);
  inv("confirm", s.reason === "list_not_confirmed" && (await num(a, `SELECT count(*) FROM public.signup_bonus_bulk_previews WHERE started_at IS NOT NULL`)) === 0,
    `start without a confirmation: ${JSON.stringify(s)}`);
  // A started preview without a confirmation (as if the start were skipped): every grant still refuses.
  await a.query(`UPDATE public.signup_bonus_bulk_previews SET started_at = now() WHERE list_hash = $1`, [h]);
  for (const u of list) {
    const r = await bkOne(a, admin, h, list, u);
    inv("confirm", r.granted === false && r.reason === "list_not_confirmed" && (await signupRows(a, u)) === 0, `grant without a confirmation: ${JSON.stringify(r)}`);
  }
  const three = [await oldUser(a), await oldUser(a), await oldUser(a)];
  const p3 = await bkPreview(a, admin, three);
  await confirmList(a, String(p3.list_hash), 2);
  const s3 = await bkStart(a, admin, String(p3.list_hash), three);
  inv("confirm", s3.reason === "list_not_confirmed", `a confirmation for another count: ${JSON.stringify(s3)}`);
};

export const bkNotInList: Scenario = async ({ a }) => {
  await reset(a);
  await setFrom(a);
  await bonusOn(a);
  const admin = await newAdmin(a);
  const run = await startedList(a, admin, [await oldUser(a), await oldUser(a)], "not_in_list");
  const outside = await oldUser(a);
  const r = await bkOne(a, admin, run.hash, run.ids, outside);
  inv("not_in_list", r.granted === false && r.reason === "not_in_list" && (await signupRows(a, outside)) === 0 && (await auditOf(a, outside)) === 0,
    `outside the list: ${JSON.stringify(r)}`);
};

export const bkMax50: Scenario = async ({ a }) => {
  await reset(a);
  await setFrom(a);
  const admin = await newAdmin(a);
  const ids51 = Array.from({ length: 51 }, () => randomUUID());
  const r51 = await bkPreview(a, admin, ids51);
  const r50 = await bkPreview(a, admin, ids51.slice(0, 50));
  const dup = await bkPreview(a, admin, [...ids51.slice(0, 50), ids51[0]]);
  const empty = await bkPreview(a, admin, []);
  inv("max50", r51.ok === false && r51.reason === "too_many" && r50.reason === "none_eligible" && (r50.skipped as unknown[]).length === 50
    && dup.reason === "none_eligible" && empty.reason === "empty" && (await previewRows(a)) === 0, `sizes: ${JSON.stringify([r51, r50.reason, dup.reason, empty])}`);
};

/** T3.4 per P2-7, and the crash: a run stops half way; the SAME token and ids inside the 15-minute window replay the granted accounts
 * (0 new ledger rows) and grant the rest; a new preview after the crash leaves the granted out, so its hash changes and is not confirmed. */
export const bkRerun: Scenario = async ({ a }) => {
  await reset(a);
  await setFrom(a);
  await bonusOn(a);
  const admin = await newAdmin(a);
  const run = await startedList(a, admin, [await oldUser(a), await oldUser(a), await oldUser(a), await oldUser(a)], "rerun");
  const [u1, u2] = run.ids;
  for (const u of [u1, u2]) inv("rerun", (await bkOne(a, admin, run.hash, run.ids, u)).granted === true, "first half"); // … the run crashes here
  const fresh = await bkPreview(a, admin, run.ids);
  const fs = await bkStart(a, admin, String(fresh.list_hash), fresh.user_ids as string[]);
  inv("rerun", fresh.ok === true && fresh.count === 2 && fresh.list_hash !== run.hash && fs.reason === "list_not_confirmed",
    `new preview after the crash: ${JSON.stringify([fresh, fs])}`);
  const ledger0 = await num(a, `SELECT count(*) FROM public.credit_ledger`);
  const re = [];
  for (const u of run.ids) re.push(await bkOne(a, admin, run.hash, run.ids, u));
  inv("rerun", re[0].replay === true && re[1].replay === true && re[2].granted === true && re[2].replay === undefined && re[3].granted === true
    && (await num(a, `SELECT count(*) FROM public.credit_ledger`)) === ledger0 + 2, `re-run: ${JSON.stringify(re)}`);
  const ledger1 = await num(a, `SELECT count(*) FROM public.credit_ledger`);
  const third = [];
  for (const u of run.ids) third.push(await bkOne(a, admin, run.hash, run.ids, u));
  inv("rerun", third.every((r) => r.granted === true && r.replay === true) && (await num(a, `SELECT count(*) FROM public.credit_ledger`)) === ledger1,
    `a third run: ${JSON.stringify(third)}`);
  for (const u of run.ids) {
    inv("rerun", (await signupRows(a, u)) === 1 && (await auditOf(a, u)) === 1 && (await outboxOf(a, u, "personal")) === 1, `rows of ${u}`);
  }
};

/** A failure inside one account's grant leaves nothing of that account (no ledger, kinds, claim, audit); the next account still runs. */
export const bkCrashAtomic: Scenario = async ({ a }) => {
  await reset(a);
  await setFrom(a);
  await bonusOn(a);
  const admin = await newAdmin(a);
  const run = await startedList(a, admin, [await oldUser(a), await oldUser(a)], "atomic_one");
  const [bad, good] = run.ids;
  await a.query(`INSERT INTO public.grant_email_outbox (grant_ref, user_id, kind) VALUES ($1, $2, 'personal')`, [`signup_${bad}`, bad]);
  const r = await bkOne(a, admin, run.hash, run.ids, bad);
  inv("atomic_one", typeof r.error === "string" && (await signupRows(a, bad)) === 0 && (await claimsOf(a, bad)).length === 0 && (await auditOf(a, bad)) === 0
    && (await num(a, `SELECT count(*) FROM public.credit_ledger_kinds WHERE ledger_id = $1`, [`signup_${bad}`])) === 0, `failed grant: ${JSON.stringify(r)}`);
  const g = await bkOne(a, admin, run.hash, run.ids, good);
  inv("atomic_one", g.granted === true && (await signupRows(a, good)) === 1, `next account: ${JSON.stringify(g)}`);
};

/** One user never gets two welcome gifts, whatever the order of bulk, single and manual (and bulk + single at the same moment). */
export const bkOneGift: Scenario = async ({ a, b }) => {
  await reset(a);
  await setFrom(a);
  await bonusOn(a);
  const admin = await newAdmin(a);
  const [s1, b1, m1, par] = [await oldUser(a), await oldUser(a), await oldUser(a), await oldUser(a)];
  inv("one_gift", (await adminGrant(a, admin, s1)).granted === true, "single first");
  inv("one_gift", (await manualAdd(a, admin, m1, 300)).success === true, "manual add first");
  const p = await bkPreview(a, admin, [s1, b1, m1, par]);
  inv("one_gift", skippedOf(p)[s1] === "already_granted" && JSON.stringify(p.user_ids) === JSON.stringify(sortIds([b1, m1, par])),
    `preview after a single grant: ${JSON.stringify(p)}`);
  const h = String(p.list_hash);
  const ids = p.user_ids as string[];
  await confirmList(a, h, 3);
  inv("one_gift", (await bkStart(a, admin, h, ids)).ok === true, "start");
  inv("one_gift", (await bkOne(a, admin, h, ids, b1)).granted === true && (await bkOne(a, admin, h, ids, m1)).granted === true, "bulk grants");
  const single = await adminGrant(a, admin, b1);
  inv("one_gift", single.granted === false && single.reason === "already_granted", `single after bulk: ${JSON.stringify(single)}`);
  const both = await Promise.all([bkOne(a, admin, h, ids, par), adminGrant(b, admin, par)]);
  inv("one_gift", both.filter((r) => r.granted === true).length === 1, `bulk and single at once: ${JSON.stringify(both)}`);
  // A bulk-only list of an account the single grant already served (a confirmation made before that grant).
  const late = [s1];
  const lh = jsListHash(late);
  await a.query(`INSERT INTO public.signup_bonus_bulk_previews (list_hash, user_ids, admin_id, expires_at, started_at)
    VALUES ($1, $2::uuid[], $3, now() + interval '10 minutes', now())`, [lh, late, admin]);
  await confirmList(a, lh, 1);
  const r = await bkOne(a, admin, lh, late, s1);
  inv("one_gift", r.granted === false && r.reason === "already_granted", `bulk after single: ${JSON.stringify(r)}`);
  for (const u of [s1, b1, m1, par]) {
    inv("one_gift", (await signupRows(a, u)) === 1 && (await num(a, `SELECT count(*) FROM public.signup_bonus_claims WHERE user_id = $1 AND granted`, [u])) === 1,
      `welcome gifts of ${u}`);
  }
};

/** The daily cap: the preview shows the room left; without the override the grant stops at the cap; the override needs its reason. */
export const bkCap: Scenario = async ({ a }) => {
  await reset(a);
  await setFrom(a);
  await bonusOn(a);
  const admin = await newAdmin(a);
  inv("cap", (await adminGrant(a, admin, await oldUser(a))).granted === true, "seed grant (the day is never empty here)");
  const used = await usedToday(a);
  await setCap(a, used + 1);
  const list = [await oldUser(a), await oldUser(a), await oldUser(a)];
  const p = await bkPreview(a, admin, list);
  inv("cap", p.remaining_today === 1, `remaining: ${JSON.stringify(p)}`);
  await setCap(a, used - 1);
  const full = await bkPreview(a, admin, list);
  inv("cap", full.remaining_today === 0, `a day over its cap shows 0, never a negative number: ${JSON.stringify(full)}`);
  await setCap(a, used + 1);
  await confirmList(a, String(p.list_hash), 3);
  inv("cap", (await bkStart(a, admin, String(p.list_hash), p.user_ids as string[])).ok === true, "start");
  const ids = p.user_ids as string[];
  const r = [];
  for (const u of ids) r.push(await bkOne(a, admin, String(p.list_hash), ids, u));
  inv("cap", r[0].granted === true && r[1].reason === "daily_cap" && r[2].reason === "daily_cap" && (await usedToday(a)) === used + 1,
    `no override: ${JSON.stringify(r)}`);
  const nr = await bkOne(a, admin, String(p.list_hash), ids, ids[1], { override: true, overrideReason: " " });
  const ov = await bkOne(a, admin, String(p.list_hash), ids, ids[1], { override: true, overrideReason: "حملة خاصة" });
  inv("cap", nr.reason === "override_reason_required" && ov.granted === true && ov.over_cap === true && (await usedToday(a)) === used + 2,
    `override: ${JSON.stringify([nr, ov])}`);
};

/** Only an admin: preview, start and grant refuse anyone else first, and write nothing (no preview row). */
export const bkNotAdmin: Scenario = async ({ a }) => {
  await reset(a);
  await setFrom(a);
  await bonusOn(a);
  const admin = await newAdmin(a);
  const notAdmin = await newUser(a);
  await a.query(`UPDATE auth.users SET raw_user_meta_data = '{"role":"admin"}'::jsonb WHERE id = $1`, [notAdmin]);
  const list = [await oldUser(a), await oldUser(a)];
  const pv = await bkPreview(a, notAdmin, list);
  const pn = await bkPreview(a, null, list);
  inv("not_admin", pv.reason === "not_admin" && pn.reason === "not_admin" && (await previewRows(a)) === 0, `preview: ${JSON.stringify([pv, pn])}`);
  const run = await startedList(a, admin, list, "not_admin");
  const st = await bkStart(a, notAdmin, run.hash, run.ids);
  const g = await bkOne(a, notAdmin, run.hash, run.ids, run.ids[0]);
  inv("not_admin", st.reason === "not_admin" && g.reason === "not_admin" && (await signupRows(a, run.ids[0])) === 0, `start/grant: ${JSON.stringify([st, g])}`);
  const other = await newAdmin(a);
  const g2 = await bkOne(a, other, run.hash, run.ids, run.ids[0]);
  inv("not_admin", g2.reason === "token_expired" && (await signupRows(a, run.ids[0])) === 0, `another admin on this admin's run: ${JSON.stringify(g2)}`);
  inv("not_admin", (await bkPreview(a, admin, list)).list_hash === run.hash, "a fresh preview of the same list");
  const s2 = await bkStart(a, other, run.hash, run.ids);
  inv("not_admin", s2.reason === "token_expired", `another admin starts this admin's preview: ${JSON.stringify(s2)}`);
};

/** T3.5 privileges: the app runs preview/start/grant only; the hash helper and the trigger functions nobody; the app can never write a
 * confirmation (or even read one), and the previews are read-only to it. */
export const bkPrivileges: Scenario = async ({ a }) => {
  const priv = await q<{ f: string; anon: boolean; auth: boolean; svc: boolean; pub: boolean }>(a, `SELECT f, has_function_privilege('anon', f::regprocedure, 'EXECUTE') anon,
    has_function_privilege('authenticated', f::regprocedure, 'EXECUTE') auth, has_function_privilege('service_role', f::regprocedure, 'EXECUTE') svc,
    has_function_privilege('public', f::regprocedure, 'EXECUTE') pub FROM unnest($1::text[]) f`, [W3A_FUNCTIONS]);
  const svc = new Set(W3A_FUNCTIONS.filter((f) => f.startsWith("public.admin_bulk_")));
  inv("privileges", priv.length === W3A_FUNCTIONS.length, "a W3a function is missing");
  for (const p of priv) inv("privileges", !p.anon && !p.auth && !p.pub && p.svc === svc.has(p.f), `privileges of ${p.f}: ${JSON.stringify(p)}`);
  const tables = await q<{ t: string; p: string; has: boolean }>(a, `SELECT t, p, has_table_privilege(r, 'public.' || t, p) has
    FROM unnest(array['signup_bonus_bulk_previews', 'signup_bonus_bulk_confirmations']) t, unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) p,
    unnest(array['service_role', 'anon', 'authenticated']) r WHERE has_table_privilege(r, 'public.' || t, p)`);
  inv("privileges", tables.length === 1 && tables[0].t === "signup_bonus_bulk_previews" && tables[0].p === "SELECT", `table rights: ${JSON.stringify(tables)}`);
  let err = "";
  try {
    await a.query("BEGIN");
    await a.query("SET LOCAL ROLE service_role");
    await a.query(`INSERT INTO public.signup_bonus_bulk_confirmations (list_hash, user_count, decision_ref, confirmed_by) VALUES ($1, 1, 'D-0001', 'app')`, [jsListHash([randomUUID()])]);
  } catch (e) { err = e instanceof Error ? e.message : String(e); } finally { await a.query("ROLLBACK"); }
  inv("privileges", /permission denied/i.test(err), `service_role confirmation insert: ${err || "accepted"}`);
};

/** The previews keep every row and change only started_at, once; the confirmations are append-only. */
export const bkAppendOnly: Scenario = async ({ a }) => {
  await reset(a);
  await setFrom(a);
  await bonusOn(a);
  const admin = await newAdmin(a);
  const run = await startedList(a, admin, [await oldUser(a)], "append_only");
  const raises = async (sql: string) => { try { await a.query(sql); return false; } catch { return true; } };
  const checks: Array<[string, string]> = [
    ["preview DELETE", `DELETE FROM public.signup_bonus_bulk_previews`],
    ["preview TRUNCATE", `TRUNCATE public.signup_bonus_bulk_previews`],
    ["preview re-start", `UPDATE public.signup_bonus_bulk_previews SET started_at = now()`],
    ["preview un-start", `UPDATE public.signup_bonus_bulk_previews SET started_at = NULL`],
    ["preview expiry moved", `UPDATE public.signup_bonus_bulk_previews SET expires_at = now() + interval '1 day'`],
    ["preview ids changed", `UPDATE public.signup_bonus_bulk_previews SET user_ids = ARRAY['${randomUUID()}']::uuid[]`],
    ["confirmation UPDATE", `UPDATE public.signup_bonus_bulk_confirmations SET user_count = 2`],
    ["confirmation DELETE", `DELETE FROM public.signup_bonus_bulk_confirmations`],
    ["confirmation TRUNCATE", `TRUNCATE public.signup_bonus_bulk_confirmations`],
  ];
  for (const [name, sql] of checks) inv("append_only", await raises(sql), `${name} did not raise`);
  inv("append_only", (await previewRows(a)) === 1 && (await num(a, `SELECT count(*) FROM public.signup_bonus_bulk_confirmations WHERE list_hash = $1`, [run.hash])) === 1,
    "a row was removed");
};

/** T2.20 for W3a: no W3a function writes credit_ledger, and every W2a function's live body is still the one written in the W2a file. */
export const bkNoLedgerInsert: Scenario = async ({ a }) => {
  const src = await q<{ f: string; s: string }>(a, `SELECT f, prosrc s FROM unnest($1::text[]) f JOIN pg_proc p ON p.oid = f::regprocedure`, [W3A_FUNCTIONS]);
  inv("no_ledger_insert", src.length === W3A_FUNCTIONS.length, "a W3a function is missing");
  for (const { f, s } of src) inv("no_ledger_insert", !/INSERT\s+INTO\s+public\.credit_ledger\b/i.test(s), `${f} writes credit_ledger`);
  const w2a = readFileSync(path.join(ROOT, W2A_MIGRATION), "utf8");
  for (const f of W2A_FUNCTIONS) {
    const name = f.slice(0, f.indexOf("("));
    const head = `CREATE OR REPLACE FUNCTION ${name}(`;
    const at = w2a.indexOf(head);
    if (at < 0 || w2a.indexOf(head, at + 1) >= 0) throw new Error(`${name} is not in the W2a file exactly once`);
    const open = w2a.indexOf("AS $$", at) + "AS $$".length;
    const body = w2a.slice(open, w2a.indexOf("\n$$;\n", open) + 1);
    const live = await val<string>(a, `SELECT md5(prosrc) FROM pg_proc WHERE oid = $1::regprocedure`, [f]);
    inv("w2a_untouched", live === createHash("md5").update(body).digest("hex"), `${f}: the live body is not the W2a file's`);
  }
};

/** A confirmed, started list built straight in the tables (the preview is bypassed on purpose: the grant must refuse on its own). */
async function forcedList(c: Client, admin: string, ids: string[]): Promise<{ hash: string; ids: string[] }> {
  const s = sortIds(ids);
  const hash = jsListHash(s);
  await c.query(`INSERT INTO public.signup_bonus_bulk_previews (list_hash, user_ids, admin_id, expires_at, started_at)
    VALUES ($1, $2::uuid[], $3, now() + interval '10 minutes', now())`, [hash, s, admin]);
  await confirmList(c, hash, s.length);
  return { hash, ids: s };
}

/** HoCR W3a P2-1 cases 1-2: an exclusion added AFTER the preview still needs its acknowledgement (bulk never acknowledges), and a
 * disposable account forced into a confirmed, started list is refused by the grant itself. Nothing is written for either. */
export const bkLateExclusion: Scenario = async ({ a }) => {
  await reset(a);
  await setFrom(a);
  await bonusOn(a);
  const admin = await newAdmin(a);
  const [late, good] = [await oldUser(a), await oldUser(a)];
  const l = await startedList(a, admin, [late, good], "late_exclusion");
  await a.query(`INSERT INTO public.signup_bonus_exclusions (user_id, kind, reason, created_by) VALUES ($1, 'excluded', 'synthetic late exclusion', 'test')`, [late]);
  const sum0 = await ledgerSum(a);
  const r = await bkOne(a, admin, l.hash, l.ids, late);
  inv("late_exclusion", r.granted === false && r.reason === "needs_ack" && r.warning === "excluded", `late exclusion: ${JSON.stringify(r)}`);
  inv("late_exclusion", (await signupRows(a, late)) === 0 && (await auditOf(a, late)) === 0 && (await outboxOf(a, late, "personal")) === 0
    && (await ledgerSum(a)) === sum0, "late exclusion wrote rows");
  inv("late_exclusion", (await bkOne(a, admin, l.hash, l.ids, good)).granted === true, "the other account of the list still grants");
  const domain = `throwaway${hex(4)}.example`;
  await a.query(`INSERT INTO public.disposable_email_domains (domain) VALUES ($1)`, [domain]);
  const disposable = await newUser(a, { email: `d${hex(8)}@${domain}`, createdAt: OLD });
  const f = await forcedList(a, admin, [disposable]);
  const sum1 = await ledgerSum(a);
  const d = await bkOne(a, admin, f.hash, f.ids, disposable);
  inv("late_exclusion", d.granted === false && d.reason === "disposable_domain" && (await signupRows(a, disposable)) === 0
    && (await ledgerSum(a)) === sum1, `forced disposable account: ${JSON.stringify(d)}`);
};

/** HoCR W3a P2-1 cases 3-4: two lists of the SAME admin at once. A confirmed list that was never started cannot grant because another
 * list of this admin is started; starting a list after a newer preview of another list starts that list's own row, and it grants. */
export const bkCrossList: Scenario = async ({ a }) => {
  await reset(a);
  await setFrom(a);
  await bonusOn(a);
  const admin = await newAdmin(a);
  const listA = [await oldUser(a), await oldUser(a)];
  const listB = [await oldUser(a), await oldUser(a)];
  // Case 3: A confirmed, not started; B started.
  const pa = await bkPreview(a, admin, listA);
  await confirmList(a, String(pa.list_hash), 2);
  const b = await startedList(a, admin, listB, "cross_list");
  const r = await bkOne(a, admin, String(pa.list_hash), pa.user_ids as string[], (pa.user_ids as string[])[0]);
  inv("cross_list", r.granted === false && r.reason === "token_expired" && (await signupRows(a, (pa.user_ids as string[])[0])) === 0,
    `unstarted list A granted through started list B: ${JSON.stringify(r)}`);
  inv("cross_list", (await bkOne(a, admin, b.hash, b.ids, b.ids[0])).granted === true, "list B grants");
  // Case 4: a newer preview of a third list C, then start A: A's own row starts (C's stays open) and A grants.
  const listC = [await oldUser(a), await oldUser(a)];
  const pc = await bkPreview(a, admin, listC);
  inv("cross_list", pc.ok === true && pc.list_hash !== pa.list_hash, `preview C: ${JSON.stringify(pc)}`);
  const s = await bkStart(a, admin, String(pa.list_hash), pa.user_ids as string[]);
  const rows = (await a.query(`SELECT list_hash, started_at IS NOT NULL AS started FROM public.signup_bonus_bulk_previews WHERE list_hash IN ($1, $2)`,
    [pa.list_hash, pc.list_hash])).rows as Array<{ list_hash: string; started: boolean }>;
  const startedOf = (h: unknown) => rows.find((x) => x.list_hash === h)?.started;
  inv("cross_list", s.ok === true && startedOf(pa.list_hash) === true && startedOf(pc.list_hash) === false,
    `start A after a newer preview C: ${JSON.stringify([s, rows])}`);
  for (const u of pa.user_ids as string[]) {
    const g = await bkOne(a, admin, String(pa.list_hash), pa.user_ids as string[], u);
    inv("cross_list", g.granted === true && (await signupRows(a, u)) === 1, `list A grant: ${JSON.stringify(g)}`);
  }
};

/** HoCR W3a P2-2: the preview's remaining skip reasons (already_claimed, disposable_domain, email_key_used) and its 10-minute life. */
export const bkPreviewReasons: Scenario = async ({ a }) => {
  await reset(a);
  await setFrom(a);
  await bonusOn(a);
  const admin = await newAdmin(a);
  const keyOf = async (email: string) => val<string>(a, `SELECT encode(sha256(convert_to(public.signup_email_key($1), 'UTF8')), 'hex')`, [email]);
  // A claim row of its own that is not a grant (a refused claim): already_claimed.
  const claimedEmail = `c${hex(8)}@example.com`;
  const claimed = await newUser(a, { email: claimedEmail, createdAt: OLD });
  await a.query(`INSERT INTO public.signup_bonus_claims (email_key, email_domain, user_id, ledger_id, granted, source)
    VALUES ($1, 'example.com', $2, NULL, false, 'trigger')`, [await keyOf(claimedEmail), claimed]);
  // A disposable domain.
  const domain = `throwaway${hex(4)}.example`;
  await a.query(`INSERT INTO public.disposable_email_domains (domain) VALUES ($1)`, [domain]);
  const disposable = await newUser(a, { email: `d${hex(8)}@${domain}`, createdAt: OLD });
  // The same real address already claimed by another (deleted) account: email_key_used.
  const reusedEmail = `r${hex(8)}@example.com`;
  const reused = await newUser(a, { email: reusedEmail, createdAt: OLD });
  await a.query(`INSERT INTO public.signup_bonus_claims (email_key, email_domain, user_id, ledger_id, granted, source)
    VALUES ($1, 'example.com', $2, $3, true, 'trigger')`, [await keyOf(reusedEmail), randomUUID(), `signup_${randomUUID()}`]);
  const good = await oldUser(a);
  const p = await bkPreview(a, admin, [claimed, disposable, reused, good]);
  const sk = skippedOf(p);
  inv("preview_reasons", p.ok === true && JSON.stringify(p.user_ids) === JSON.stringify([good]) && sk[claimed] === "already_claimed"
    && sk[disposable] === "disposable_domain" && sk[reused] === "email_key_used" && Object.keys(sk).length === 3, `preview: ${JSON.stringify(p)}`);
  const life = await num(a, `SELECT extract(epoch FROM expires_at - created_at) FROM public.signup_bonus_bulk_previews WHERE list_hash = $1`, [p.list_hash]);
  const left = (Date.parse(String(p.expires_at)) - Date.now()) / 1000;
  inv("preview_reasons", life === 600 && left > 540 && left <= 600, `the preview lives 10 minutes: row ${life}s, answer ${left}s left`);
};

export const WELCOME_BULK: Record<string, Scenario> = {
  bkPreviewExact, bkSkipReasons, bkToken, bkConfirm, bkNotInList, bkMax50, bkRerun, bkCrashAtomic, bkOneGift, bkCap, bkNotAdmin, bkPrivileges,
  bkAppendOnly, bkNoLedgerInsert, bkLateExclusion, bkCrossList, bkPreviewReasons,
};

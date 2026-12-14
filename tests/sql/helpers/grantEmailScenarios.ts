import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { Client } from "pg";
import { connectTo, inv, reset, type Scenario } from "./trialScenarios";

/**
 * DT-20261214-welcome-grant-admin W4a (PLAN-W-v1 T4.1-T4.8 + PLAN-W-v2 T4.4a-e, T4.11, T4.12): the grant e-mail outbox and the
 * gift e-mail replacing the welcome. The scratch server has no pg_net and no Vault, so the template gets two stubs: net.http_post
 * records every call in net._calls, vault.decrypted_secrets holds a dummy key. Then 20261013170000 (without its pg_net line) and
 * the W4a file are applied. E-mails of a user = recorded welcome calls + distinct idempotency keys the claim returned for them.
 * Every scenario runs on its own copy of the template (the mutant harness); a failed check throws Invariant(field).
 */
const ROOT = path.resolve(__dirname, "../../..");
export const W4A_MIGRATION = "supabase/migrations/20261215120000_grant_email_outbox_send.sql";
export const WELCOME_MIGRATION = "supabase/migrations/20261013170000_welcome_email_on_confirm.sql";
const PG_NET_LINE = 'create extension if not exists "pg_net" with schema "extensions";\n';

export const W4A_STUBS = `
CREATE SCHEMA IF NOT EXISTS net;
CREATE TABLE IF NOT EXISTS net._calls (id bigserial PRIMARY KEY, url text, body jsonb, headers jsonb);
CREATE OR REPLACE FUNCTION net.http_post(url text, body jsonb DEFAULT '{}'::jsonb, params jsonb DEFAULT '{}'::jsonb,
  headers jsonb DEFAULT '{}'::jsonb, timeout_milliseconds integer DEFAULT 5000)
RETURNS bigint LANGUAGE sql AS $$ INSERT INTO net._calls (url, body, headers) VALUES (url, body, headers) RETURNING id $$;
CREATE SCHEMA IF NOT EXISTS vault;
CREATE TABLE IF NOT EXISTS vault.decrypted_secrets (name text PRIMARY KEY, decrypted_secret text);
INSERT INTO vault.decrypted_secrets VALUES ('send-email-welcome-key', 'dummy-test-key') ON CONFLICT DO NOTHING;
`;

export const W4A_FUNCTIONS = [
  "public.grant_email_deliverable(uuid)",
  "public.grant_email_replaces_welcome(uuid)",
  "public.send_welcome_email()",
  "public.grant_email_outbox_claim(integer)",
  "public.grant_email_outbox_finish(bigint,text,text)",
  "public.admin_grant_email_resend(uuid,bigint,text)",
];

const read = (f: string) => readFileSync(path.join(ROOT, f), "utf8");

/** On top of buildTemplate(): the stubs, the welcome migration as written (minus its pg_net line), then W4a. */
export async function prepareW4aTemplate(database: string): Promise<void> {
  const c = await connectTo(database);
  try {
    await c.query(W4A_STUBS);
    const old = read(WELCOME_MIGRATION);
    if (old.split(PG_NET_LINE).length !== 2) throw new Error("the welcome migration's pg_net line is not there exactly once");
    await c.query("SET client_min_messages = error");
    await c.query(old.replace(PG_NET_LINE, ""));
    await c.query(read(W4A_MIGRATION));
    const n = Number((await c.query(`SELECT count(*) n FROM pg_proc WHERE oid = ANY ($1::text[]::regprocedure[])`, [W4A_FUNCTIONS])).rows[0].n);
    if (n !== W4A_FUNCTIONS.length) throw new Error(`template ${database}: W4a functions missing (${n})`);
  } finally {
    await c.end();
  }
}

/** The W4a block inside send_welcome_email (removing it must give back the 20261013170000 body byte for byte). */
export const W4A_BLOCK = `    -- W4a: the gift e-mail replaces the welcome for a user whose gift row is queued and deliverable.
    begin
      if public.grant_email_replaces_welcome(new.id) then
        return new;
      end if;
    exception when others then
      null;                       -- W4a: any error here falls through to the welcome send
    end;
`;
/** The function body between `as $$` and the closing `$$;` of send_welcome_email in a file. */
export function welcomeBody(text: string): string {
  const head = "create or replace function public.send_welcome_email()";
  const at = text.indexOf(head);
  if (at < 0 || text.indexOf(head, at + 1) >= 0) throw new Error("send_welcome_email is not in the file exactly once");
  const open = text.indexOf("as $$", at) + "as $$".length;
  const close = text.indexOf("\n$$;\n", open) + 1;
  return text.slice(open, close);
}

type Json = Record<string, unknown>;
interface ClaimRow { outbox_id: string; grant_ref: string; user_id: string; kind: string; points: string | null; idempotency_key: string }
interface OutboxRow { id: string; status: string; status_reason: string | null; attempts: number; resend_count: number; sent_at: Date | null;
  last_resend_at: Date | null; provider_id: string | null }

const hex = (n: number) => randomUUID().replace(/-/g, "").slice(0, n);
const rid = () => `ge_${hex(20)}`;
async function val<T = unknown>(c: Client, sql: string, params: unknown[] = []): Promise<T> {
  const r = await c.query({ text: sql, values: params, rowMode: "array" });
  return r.rows[0]?.[0] as T;
}
const num = async (c: Client, sql: string, params: unknown[] = []) => Number(await val(c, sql, params));
async function rpc(c: Client, fn: string, ...args: unknown[]): Promise<Json> {
  return (await val<Json>(c, `SELECT public.${fn}(${args.map((_, i) => `$${i + 1}`).join(", ")})`, args)) ?? {};
}

async function setMode(c: Client, mode: unknown, allow: unknown = []): Promise<void> {
  await c.query(`UPDATE public.settings_private SET value = $1::jsonb WHERE key = 'grant_emails_mode'`, [JSON.stringify(mode)]);
  await c.query(`UPDATE public.settings_private SET value = $1::jsonb WHERE key = 'grant_emails_test_allowlist'`, [JSON.stringify(allow)]);
}
async function bonus(c: Client, on: boolean, cap = 100000): Promise<void> {
  await c.query(`UPDATE public.settings_private SET value = $1::jsonb WHERE key = 'signup_bonus_enabled'`, [String(on)]);
  await c.query(`UPDATE public.settings_private SET value = $1::jsonb WHERE key = 'signup_bonus_daily_cap'`, [String(cap)]);
}
/** Trial limits enforce (the grant needs it), the given e-mail mode, the gift switch. */
async function setup(c: Client, mode: unknown, allow: unknown = [], gift = true): Promise<void> {
  await reset(c);
  await setMode(c, mode, allow);
  await bonus(c, gift);
}
/** A new sign-up: inserted unconfirmed, then confirmed (fires the signup-bonus trigger, then the welcome trigger). */
async function signUp(c: Client, email = `u${hex(10)}@example.com`): Promise<string> {
  const id = randomUUID();
  await c.query(`INSERT INTO auth.users (id, email) VALUES ($1, $2)`, [id, email]);
  await c.query(`UPDATE auth.users SET email_confirmed_at = now() WHERE id = $1`, [id]);
  return id;
}
async function plainUser(c: Client, email = `p${hex(10)}@example.com`, admin = false): Promise<string> {
  const id = randomUUID();
  await c.query(`INSERT INTO auth.users (id, email, raw_app_meta_data) VALUES ($1, $2, $3::jsonb)`, [id, email, admin ? '{"role":"admin"}' : "{}"]);
  return id;
}
const calls = (c: Client, u: string) => num(c, `SELECT count(*) FROM net._calls WHERE body ->> 'welcomeUserId' = $1`, [u]);
async function claim(c: Client, limit = 50): Promise<ClaimRow[]> {
  return (await c.query(`SELECT * FROM public.grant_email_outbox_claim($1)`, [limit])).rows as ClaimRow[];
}
/** P1-3: the claim must never raise; a raise is a red on the caller's field. */
async function claimSafe(c: Client, field: string): Promise<ClaimRow[]> {
  try { return await claim(c); } catch (e) { inv(field, false, `the claim raised: ${e instanceof Error ? e.message : String(e)}`); return []; }
}
const of = (rows: ClaimRow[], u: string) => rows.filter((r) => r.user_id === u);
async function row(c: Client, u: string, kind: string): Promise<OutboxRow> {
  return (await c.query(`SELECT * FROM public.grant_email_outbox WHERE user_id = $1 AND kind = $2`, [u, kind])).rows[0] as OutboxRow;
}
async function rowById(c: Client, id: string): Promise<OutboxRow> {
  return (await c.query(`SELECT * FROM public.grant_email_outbox WHERE id = $1`, [id])).rows[0] as OutboxRow;
}
async function personalRow(c: Client, u: string, status = "pending", extra = ""): Promise<string> {
  return val<string>(c, `INSERT INTO public.grant_email_outbox (grant_ref, user_id, kind, status) VALUES ($1, $2, 'personal', $3)
    RETURNING id::text`, [`adm_${hex(16)}`, u, status]).then(async (id) => {
    if (extra) await c.query(`UPDATE public.grant_email_outbox SET ${extra} WHERE id = $1`, [id]);
    return id;
  });
}
const finish = (c: Client, id: string, outcome: string, provider: string | null = null) => rpc(c, "grant_email_outbox_finish", id, outcome, provider);
const resend = (c: Client, admin: string, id: string | null, requestId: string) => rpc(c, "admin_grant_email_resend", admin, id, requestId);
const auditCount = (c: Client) => num(c, `SELECT count(*) FROM public.admin_grant_audit WHERE action = 'email_resend'`);

/** A user welcomed at confirm (gift off), the Edge claim at now()-welcomeAgo (null = no log row: rejected and deleted), then the
 * gift queued at now()-giftAgo. */
async function welcomedThenGift(c: Client, welcomeAgoSec: number | null, giftAgoSec: number): Promise<string> {
  await bonus(c, false);
  const u = await signUp(c);
  if (welcomeAgoSec !== null) {
    await c.query(`INSERT INTO public.welcome_email_log (user_id, sent_at) VALUES ($1, now() - make_interval(secs => $2))`, [u, welcomeAgoSec]);
  }
  await bonus(c, true);
  const g = await rpc(c, "grant_signup_bonus_atomic", u, "dashboard");
  if (g.granted !== true) throw new Error(`setup: the later grant failed ${JSON.stringify(g)}`);
  await c.query(`UPDATE public.grant_email_outbox SET created_at = now() - make_interval(secs => $2) WHERE user_id = $1`, [u, giftAgoSec]);
  return u;
}

/** Waits until `pid` waits on a lock (max ~5 s); returns whether it did. */
async function waitBlocked(obs: Client, pid: number): Promise<boolean> {
  for (let i = 0; i < 50; i += 1) {
    if ((await num(obs, `SELECT count(*) FROM pg_stat_activity WHERE pid = $1 AND wait_event_type = 'Lock'`, [pid])) === 1) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
}
const pidOf = async (c: Client) => num(c, `SELECT pg_backend_pid()`);

// ---------------------------------------------------------------- T4.1 race case 1: a deliverable new sign-up with a gift gets exactly the gift e-mail
export const geGiftOnly: Scenario = async ({ a }) => {
  await setup(a, "on");
  const u = await signUp(a);
  const rows = of(await claim(a), u);
  inv("one_email_gift", (await calls(a, u)) === 0 && rows.length === 1, `welcome calls ${await calls(a, u)}, claimed ${rows.length}`);
  inv("one_email_gift", rows[0].kind === "welcome_gift" && rows[0].idempotency_key === `grant-signup_${u}-0` && Number(rows[0].points) === 300,
    `claimed row ${JSON.stringify(rows[0])}`);
  inv("one_email_gift", (await val(a, `SELECT grant_ref FROM public.welcome_email_log WHERE user_id = $1`, [u])) === `signup_${u}`, "the gift owns the welcome claim");
  const f = await finish(a, rows[0].outbox_id, "sent", "prov_1");
  const r = await row(a, u, "welcome_gift");
  inv("one_email_gift", f.ok === true && r.status === "sent" && r.sent_at !== null && r.provider_id === "prov_1" && r.attempts === 1, `finish ${JSON.stringify(f)} ${r.status}`);
  inv("one_email_gift", of(await claim(a), u).length === 0, "a sent row is never claimed again");
};

// ---------------------------------------------------------------- T4.2 race case 3: gift refused at confirm (switch, cap) → the old welcome only
export const geRefused: Scenario = async ({ a }) => {
  await setup(a, "on", [], false);
  const off = await signUp(a);
  await bonus(a, true, 0);
  const cap = await signUp(a);
  const rows = await claim(a);
  for (const u of [off, cap]) {
    const out = await num(a, `SELECT count(*) FROM public.grant_email_outbox WHERE user_id = $1`, [u]);
    inv("refused_welcome", (await calls(a, u)) === 1 && out === 0 && of(rows, u).length === 0, `welcome ${await calls(a, u)}, outbox ${out}`);
  }
};

// ---------------------------------------------------------------- T4.3 race case 2: test_only. A real address: the welcome, the gift held; a test address: the gift
export const geTestOnly: Scenario = async ({ a }) => {
  const tester = `Tester.${hex(8)}@Example.COM`;
  await setup(a, "test_only", [` ${tester} `]);
  const real = await signUp(a);
  const test = await signUp(a, tester.toLowerCase());
  const rows = await claim(a);
  const r = await row(a, real, "welcome_gift");
  inv("test_only_real", (await calls(a, real)) === 1 && of(rows, real).length === 0 && r.status === "held_test_only" && r.status_reason === "mode_test_only",
    `real: welcome ${await calls(a, real)}, claimed ${of(rows, real).length}, ${r.status}/${r.status_reason}`);
  inv("test_only_real", (await calls(a, test)) === 0 && of(rows, test).length === 1, `test address: welcome ${await calls(a, test)}, claimed ${of(rows, test).length}`);
};

// ---------------------------------------------------------------- T4.4a-e (P1-1): the 10-minute rule, gift time vs welcome claim time
export const geWindow: Scenario = async ({ a }) => {
  await setup(a, "on");
  const u4a = await welcomedThenGift(a, 11 * 60, 9 * 60); // welcome T, gift T+2min, cron T+11
  const u4b = await welcomedThenGift(a, 24 * 3600 + 300, 300); // welcome T, gift T+1 day
  const u4c = await welcomedThenGift(a, 60, 300); // welcome claimed after the gift was queued
  const u4e = await welcomedThenGift(a, null, 300); // the welcome was rejected; the Edge Function deleted its log row
  const keys = new Map<string, Set<string>>();
  const add = (rows: ClaimRow[]) => rows.forEach((r) => keys.set(r.user_id, (keys.get(r.user_id) ?? new Set()).add(r.idempotency_key)));
  add(await claim(a));
  const emails = async (u: string, welcomeDelivered: boolean) => (welcomeDelivered ? await calls(a, u) : 0) + (keys.get(u)?.size ?? 0);
  for (const [u, name] of [[u4a, "4a"], [u4c, "4c"]] as const) {
    const r = await row(a, u, "welcome_gift");
    inv("window10", (await emails(u, true)) === 1 && r.status === "skipped" && r.status_reason === "welcome_race_10min", `${name}: ${await emails(u, true)} e-mails, ${r.status}/${r.status_reason}`);
  }
  inv("window10", (await emails(u4b, true)) === 2 && (await val(a, `SELECT grant_ref FROM public.welcome_email_log WHERE user_id = $1`, [u4b])) === null,
    `4b: ${await emails(u4b, true)} e-mails (welcome + gift), log row untouched`);
  inv("window10", (await emails(u4e, false)) === 1 && (await val(a, `SELECT grant_ref FROM public.welcome_email_log WHERE user_id = $1`, [u4e])) === `signup_${u4e}`,
    `4e: ${await emails(u4e, false)} e-mails`);
  // 4d: a second claim, then a re-claim after 15 minutes: the same decision and the same key, never a second gift e-mail.
  add(await claim(a));
  await a.query(`UPDATE public.grant_email_outbox SET claimed_at = now() - interval '16 minutes' WHERE user_id = ANY ($1) AND status = 'sending'`, [[u4b, u4e]]);
  const again = await claim(a);
  add(again);
  inv("window10", of(again, u4b).length === 1 && of(again, u4e).length === 1 && of(again, u4a).length === 0 && of(again, u4c).length === 0,
    `re-claim: ${JSON.stringify(again.map((r) => r.idempotency_key))}`);
  for (const u of [u4a, u4b, u4c, u4e]) inv("window10", (keys.get(u)?.size ?? 0) <= 1, `two gift keys for one user: ${[...(keys.get(u) ?? [])]}`);
};

// ---------------------------------------------------------------- T4.5 race case 5: the Edge claim and the cron claim on one user, and two cron claims
export const geRace: Scenario = async ({ a, b, open }) => {
  await setup(a, "on");
  const obs = await open();
  const [pa, pb] = [await pidOf(a), await pidOf(b)]; // read before any statement is left pending on a session
  const edge = async (c: Client, u: string) => (await c.query(`INSERT INTO public.welcome_email_log (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING RETURNING user_id`, [u])).rowCount === 1;
  // (1) the cron claims first, the Edge Function waits on the claim row and then finds it taken.
  const u1 = await welcomedThenGift(a, null, 0);
  await a.query("BEGIN");
  const c1 = of(await claim(a), u1).length;
  const pe = edge(b, u1);
  await waitBlocked(obs, pb);
  await a.query("COMMIT");
  const e1 = await pe;
  inv("one_owner", c1 + (e1 ? 1 : 0) === 1 && c1 === 1, `cron first: claimed ${c1}, edge sent ${e1}`);
  // (2) the Edge Function claims first, the cron waits on it and then skips (the welcome came after the gift was queued).
  const u2 = await welcomedThenGift(a, null, 0);
  await b.query("BEGIN");
  const e2 = await edge(b, u2);
  const pc = claim(a);
  await waitBlocked(obs, pa);
  await b.query("COMMIT");
  const c2 = of(await pc, u2).length;
  inv("one_owner", c2 + (e2 ? 1 : 0) === 1 && e2, `edge first: claimed ${c2}, edge sent ${e2}`);
  // (3) two cron claims at once: SKIP LOCKED gives the row to one of them.
  const u3 = await welcomedThenGift(a, null, 0);
  await a.query("BEGIN");
  const ca = of(await claim(a), u3).length;
  const cb = of(await claim(b), u3).length;
  await a.query("COMMIT");
  inv("one_owner", ca + cb === 1 && !(await edge(b, u3)), `two claims: ${ca} + ${cb}`);
};

// ---------------------------------------------------------------- T4.6 (+P2-4): mode off, unknown outcomes, rejections, exhausted unknowns
export const geStates: Scenario = async ({ a }) => {
  await setup(a, "off", [], false);
  const u = await plainUser(a);
  const r1 = await personalRow(a, u);
  const snap = () => val<string>(a, `SELECT md5(string_agg(o::text, '|' ORDER BY o.id)) FROM public.grant_email_outbox o`);
  const s0 = await snap();
  const off = await claim(a);
  inv("mode_off", off.length === 0 && (await snap()) === s0, `mode off: ${off.length} rows, changed ${(await snap()) !== s0}`);
  await setMode(a, "on");
  const k1 = of(await claim(a), u).find((x) => x.outbox_id === r1);
  const fu = await finish(a, r1, "unknown");
  const none = (await claim(a)).filter((x) => x.outbox_id === r1).length;
  await a.query(`UPDATE public.grant_email_outbox SET claimed_at = now() - interval '16 minutes' WHERE id = $1`, [r1]);
  const k2 = (await claim(a)).find((x) => x.outbox_id === r1);
  inv("unknown_retry", !!k1 && !!k2 && k1.idempotency_key === k2.idempotency_key && fu.status === "sending" && none === 0 && (await rowById(a, r1)).attempts === 2,
    `unknown: ${k1?.idempotency_key} → ${k2?.idempotency_key}, ${JSON.stringify(fu)}, early re-claim ${none}`);
  const r2 = await personalRow(a, u);
  const seen: string[] = [];
  for (let i = 0; i < 3; i += 1) {
    const got = (await claim(a)).some((x) => x.outbox_id === r2);
    const f = await finish(a, r2, "rejected");
    seen.push(`${got}:${f.status}`);
  }
  const bad = await finish(a, r2, "bogus");
  const notSending = await finish(a, r2, "sent");
  inv("reject_cap", seen.join(",") === "true:pending,true:pending,true:failed" && bad.reason === "bad_outcome" && notSending.reason === "not_sending",
    `rejections ${seen.join(",")} ${JSON.stringify(bad)} ${JSON.stringify(notSending)}`);
  const r3 = await personalRow(a, u, "sending", "attempts = 5, claimed_at = now() - interval '16 minutes'");
  const r4 = await personalRow(a, u, "sending", "attempts = 4, claimed_at = now() - interval '16 minutes'");
  const got = await claim(a);
  const x3 = await rowById(a, r3);
  inv("unknown_exhausted", !got.some((x) => x.outbox_id === r3) && x3.status === "failed" && x3.status_reason === "unknown_exhausted"
    && got.some((x) => x.outbox_id === r4) && (await rowById(a, r4)).attempts === 5, `exhausted: ${x3.status}/${x3.status_reason}`);
};

// ---------------------------------------------------------------- T4.7 trigger order
export const geTriggerOrder: Scenario = async ({ a }) => {
  const t = (await a.query(`SELECT tgname, tgenabled FROM pg_trigger WHERE tgrelid = 'auth.users'::regclass AND NOT tgisinternal
    AND tgname IN ('zz_on_email_confirmed_send_welcome', 'on_email_confirmed_send_welcome', 'on_email_confirmed_signup_bonus') ORDER BY tgname COLLATE "C"`)).rows;
  inv("trigger_order", t.map((x) => `${x.tgname}:${x.tgenabled}`).join(",") === "on_email_confirmed_signup_bonus:O,zz_on_email_confirmed_send_welcome:O",
    `triggers: ${JSON.stringify(t)}`);
  const fn = await val(a, `SELECT tgfoid::regprocedure::text FROM pg_trigger WHERE tgname = 'zz_on_email_confirmed_send_welcome'`);
  inv("trigger_order", fn === "send_welcome_email()" || fn === "public.send_welcome_email()", `trigger function ${fn}`);
};

// ---------------------------------------------------------------- T4.8 (+P2-1, P2-3): the admin resend
export const geResend: Scenario = async ({ a }) => {
  await setup(a, "on");
  const admin = await plainUser(a, undefined, true);
  const u = await plainUser(a);
  const s = await personalRow(a, u, "sent", "sent_at = now() - interval '1 hour'");
  const other = await personalRow(a, u, "failed");
  const notAdmin = await resend(a, u, s, rid());
  inv("resend", notAdmin.reason === "not_admin" && (await auditCount(a)) === 0, `non-admin: ${JSON.stringify(notAdmin)}`);
  const soon = await resend(a, admin, s, rid());
  inv("resend", soon.reason === "resend_too_soon" && (await rowById(a, s)).status === "sent", `sent 1 h ago: ${JSON.stringify(soon)}`);
  await a.query(`UPDATE public.grant_email_outbox SET sent_at = now() - interval '2 days' WHERE id = $1`, [s]);
  const req = rid();
  const ok = await resend(a, admin, s, req);
  const r = await rowById(a, s);
  const audit = (await a.query(`SELECT * FROM public.admin_grant_audit WHERE request_id = $1`, [req])).rows[0];
  inv("resend", ok.ok === true && ok.reason === "queued" && r.status === "pending" && r.resend_count === 1 && r.attempts === 0 && r.last_resend_at !== null
    && r.status_reason === "admin_resend", `queued: ${JSON.stringify(ok)} ${JSON.stringify(r)}`);
  inv("resend", audit?.action === "email_resend" && audit.reason_code === "resend" && audit.points === null && audit.admin_id === admin && audit.user_id === u,
    `audit ${JSON.stringify(audit)}`);
  const replay = await resend(a, admin, s, req);
  const conflict = await resend(a, admin, other, req);
  const pending = await resend(a, admin, s, rid());
  inv("resend", replay.replay === true && replay.ok === true && conflict.reason === "request_id_conflict" && pending.reason === "not_resendable"
    && (await auditCount(a)) === 1, `replay ${JSON.stringify(replay)} conflict ${JSON.stringify(conflict)} pending ${JSON.stringify(pending)}`);
  // P2-3: sent → resend → held → resend within 24 h of the resend.
  await setMode(a, "test_only", []);
  await claim(a);
  const held = await rowById(a, s);
  const again = await resend(a, admin, s, rid());
  inv("resend", held.status === "held_test_only" && again.reason === "resend_too_soon", `after a held resend: ${held.status} ${JSON.stringify(again)}`);
  // A skipped welcome_gift (welcome first) resent by an admin is claimed: resend_count > 0 skips the welcome claim.
  await setMode(a, "on");
  const w = await welcomedThenGift(a, 60, 120);
  await claim(a);
  const wr = await row(a, w, "welcome_gift");
  const wq = await resend(a, admin, wr.id, rid());
  const got = of(await claim(a), w);
  inv("resend", wr.status === "skipped" && wq.ok === true && got.length === 1 && got[0].idempotency_key === `grant-signup_${w}-1`,
    `skipped gift resent: ${wr.status} ${JSON.stringify(wq)} ${JSON.stringify(got)}`);
};

// ---------------------------------------------------------------- T4.11 (P1-3): bad settings never raise and never drop the welcome
export const geNeverRaises: Scenario = async ({ a }) => {
  for (const [name, mode, allow] of [["allow-list scalar", "test_only", "x@example.com"], ["allow-list object", "test_only", { a: "x@example.com" }]] as const) {
    await setup(a, mode, allow);
    const u = await signUp(a);
    const rows = await claimSafe(a, "never_raises");
    const r = await row(a, u, "welcome_gift");
    inv("never_raises", (await calls(a, u)) === 1 && of(rows, u).length === 0 && r.status === "held_test_only", `${name}: welcome ${await calls(a, u)}, ${r.status}`);
  }
  await setup(a, 5, []);
  const n = await signUp(a);
  const rows = await claimSafe(a, "never_raises");
  inv("never_raises", (await calls(a, n)) === 1 && rows.length === 0 && (await row(a, n, "welcome_gift")).status === "pending", "mode set to a JSON number = off");
};

/** T4.11b (P1-3): an error inside the W4a check falls through to the welcome send; the grant and the auth write stay. */
export const geWelcomeOnError: Scenario = async ({ a }) => {
  await setup(a, "on");
  const def = await val<string>(a, `SELECT pg_get_functiondef('public.grant_email_replaces_welcome(uuid)'::regprocedure)`);
  await a.query(`CREATE OR REPLACE FUNCTION public.grant_email_replaces_welcome(p_user_id uuid) RETURNS boolean LANGUAGE plpgsql
    AS $$ BEGIN RAISE EXCEPTION 'w4a test: forced failure'; END $$`);
  try {
    const u = await signUp(a);
    const confirmed = await val(a, `SELECT email_confirmed_at IS NOT NULL FROM auth.users WHERE id = $1`, [u]);
    const ledger = await num(a, `SELECT count(*) FROM public.credit_ledger WHERE id = $1`, [`signup_${u}`]);
    inv("welcome_on_error", (await calls(a, u)) === 1 && confirmed === true && ledger === 1, `welcome ${await calls(a, u)}, confirmed ${confirmed}, ledger ${ledger}`);
  } finally {
    await a.query(def);
  }
};

// ---------------------------------------------------------------- T4.12 (P2-2): guest and internal addresses are skipped first, never held, never sent
export const geGuest: Scenario = async ({ a }) => {
  await setup(a, "on");
  const admin = await plainUser(a, undefined, true);
  for (const email of [`guest_${hex(32)}@diger.tech`, `staff.${hex(6)}@Diger.Tech`]) {
    const u = await plainUser(a, email);
    await a.query(`UPDATE auth.users SET email_confirmed_at = now() WHERE id = $1`, [u]);
    const m = await rpc(a, "admin_manual_add_atomic", admin, u, 50, "order_compensation", "تعويض", rid(), null);
    if (m.success !== true) throw new Error(`setup: manual add failed ${JSON.stringify(m)}`);
    const rows = await claim(a);
    const r = await row(a, u, "personal");
    const d = await val(a, `SELECT public.grant_email_deliverable($1)`, [u]);
    inv("guest_skipped", of(rows, u).length === 0 && r.status === "skipped" && r.status_reason === "guest_or_internal" && d === false,
      `${email.split("@")[1]}: ${r.status}/${r.status_reason}, deliverable ${d}`);
  }
  const blank = await plainUser(a, "  ");
  await personalRow(a, blank);
  await claim(a);
  const rb = await row(a, blank, "personal");
  inv("guest_skipped", rb.status === "skipped" && rb.status_reason === "no_address", `empty address: ${rb.status}/${rb.status_reason}`);
};

// ---------------------------------------------------------------- privileges, the live body, apply twice
export const gePrivileges: Scenario = async ({ a }) => {
  const p = (await a.query(`SELECT f, has_function_privilege('anon', f::regprocedure, 'EXECUTE') anon,
      has_function_privilege('authenticated', f::regprocedure, 'EXECUTE') auth, has_function_privilege('service_role', f::regprocedure, 'EXECUTE') svc,
      (SELECT prosecdef FROM pg_proc WHERE oid = f::regprocedure) def, (SELECT array_to_string(proconfig, ',') FROM pg_proc WHERE oid = f::regprocedure) cfg
    FROM unnest($1::text[]) f`, [W4A_FUNCTIONS])).rows;
  const svc = new Set(["public.send_welcome_email()", "public.grant_email_outbox_claim(integer)", "public.grant_email_outbox_finish(bigint,text,text)",
    "public.admin_grant_email_resend(uuid,bigint,text)"]);
  for (const x of p) {
    inv("privileges", !x.anon && !x.auth && x.svc === svc.has(x.f) && x.def === true && /search_path=/.test(x.cfg ?? ""), `${x.f}: ${JSON.stringify(x)}`);
  }
  inv("privileges", p.length === W4A_FUNCTIONS.length, `functions found ${p.length}`);
  const col = await val(a, `SELECT data_type FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'welcome_email_log' AND column_name = 'grant_ref'`);
  inv("privileges", col === "text", `welcome_email_log.grant_ref ${col}`);
};

export const geLiveBody: Scenario = async ({ a }) => {
  const live = await val<string>(a, `SELECT prosrc FROM pg_proc WHERE oid = 'public.send_welcome_email()'::regprocedure`);
  const file = welcomeBody(read(W4A_MIGRATION));
  inv("live_body", live === file, "send_welcome_email prosrc = the W4a file body");
  inv("live_body", file.split(W4A_BLOCK).length === 2 && file.replace(W4A_BLOCK, "") === welcomeBody(read(WELCOME_MIGRATION)),
    "minus the W4a block, the body is the 20261013170000 body byte for byte");
};

export const geApplyTwice: Scenario = async ({ a }) => {
  const state = () => val<string>(a, `SELECT concat_ws(' | ',
      (SELECT string_agg(f || '=' || md5(p.prosrc) || ':' || coalesce(array_to_string(p.proacl, ','), ''), ' ' ORDER BY f)
         FROM unnest($1::text[]) f JOIN pg_proc p ON p.oid = f::regprocedure),
      (SELECT string_agg(tgname, ',' ORDER BY tgname) FROM pg_trigger WHERE tgrelid = 'auth.users'::regclass AND NOT tgisinternal))`, [W4A_FUNCTIONS]);
  const s1 = await state();
  await a.query("SET client_min_messages = error");
  await a.query(read(W4A_MIGRATION));
  inv("apply_twice", (await state()) === s1 && !s1.includes("on_email_confirmed_send_welcome,") && s1.includes("zz_on_email_confirmed_send_welcome"), "a 2nd apply is a no-op");
};

// ---------------------------------------------------------------- G2 P2-1: only a welcome_gift row replaces the welcome (a manual add before confirmation does not)
export const geKindPinned: Scenario = async ({ a }) => {
  await setup(a, "on", [], false);
  const admin = await plainUser(a, undefined, true);
  const u = await plainUser(a);
  const m = await rpc(a, "admin_manual_add_atomic", admin, u, 50, "order_compensation", "تعويض", rid(), null);
  if (m.success !== true) throw new Error(`setup: manual add failed ${JSON.stringify(m)}`);
  const personal = await num(a, `SELECT count(*) FROM public.grant_email_outbox WHERE user_id = $1 AND kind = 'personal'`, [u]);
  const gifts = await num(a, `SELECT count(*) FROM public.grant_email_outbox WHERE user_id = $1 AND kind = 'welcome_gift'`, [u]);
  if (personal !== 1 || gifts !== 0) throw new Error(`setup: personal ${personal}, welcome_gift ${gifts}`);
  await a.query(`UPDATE auth.users SET email_confirmed_at = now() WHERE id = $1`, [u]);
  const r = await val(a, `SELECT public.grant_email_replaces_welcome($1)`, [u]);
  inv("welcome_kind", (await calls(a, u)) === 1 && r === false, `a personal row only: welcome calls ${await calls(a, u)}, replaces_welcome ${r}`);
};

// ---------------------------------------------------------------- G2 P2-3: the exact 10:00 edge of the 10-minute rule (just under = skip, at 10:00 = send)
export const geWindowEdge: Scenario = async ({ a }) => {
  await setup(a, "on");
  const at = async (gap: string) => {
    const u = await welcomedThenGift(a, 3600, 0);
    await a.query(`UPDATE public.grant_email_outbox o SET created_at = (SELECT w.sent_at FROM public.welcome_email_log w WHERE w.user_id = o.user_id) + $2::interval
      WHERE o.user_id = $1 AND o.kind = 'welcome_gift'`, [u, gap]);
    return u;
  };
  const exact = await at("10 minutes");
  const under = await at("9 minutes 59.999999 seconds");
  const rows = await claim(a);
  const re = await row(a, exact, "welcome_gift");
  const ru = await row(a, under, "welcome_gift");
  inv("window_edge", of(rows, exact).length === 1 && re.status === "sending", `gap 10:00: claimed ${of(rows, exact).length}, ${re.status}/${re.status_reason}`);
  inv("window_edge", of(rows, under).length === 0 && ru.status === "skipped" && ru.status_reason === "welcome_race_10min",
    `gap 9:59.999999: claimed ${of(rows, under).length}, ${ru.status}/${ru.status_reason}`);
};

// ---------------------------------------------------------------- G2 P2-3: mode off with the address on the allow-list: not deliverable, the welcome goes, nothing is claimed
export const geModeOffAllow: Scenario = async ({ a }) => {
  const tester = `tester.${hex(8)}@example.com`;
  await setup(a, "off", [tester]);
  const u = await signUp(a, tester);
  const d = await val(a, `SELECT public.grant_email_deliverable($1)`, [u]);
  const rows = await claim(a);
  const r = await row(a, u, "welcome_gift");
  inv("mode_off_allow", d === false && (await calls(a, u)) === 1 && of(rows, u).length === 0 && r.status === "pending" && r.attempts === 0,
    `mode off + allow-listed: deliverable ${d}, welcome calls ${await calls(a, u)}, claimed ${of(rows, u).length}, ${r.status}`);
};

export const GRANT_EMAIL: Record<string, Scenario> = {
  geGiftOnly, geRefused, geTestOnly, geWindow, geRace, geStates, geTriggerOrder, geResend, geNeverRaises, geWelcomeOnError, geGuest,
  gePrivileges, geLiveBody, geApplyTwice, geKindPinned, geWindowEdge, geModeOffAllow,
};

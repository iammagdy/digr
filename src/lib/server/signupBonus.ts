import { sendPlatformEmail } from "./sendPlatformEmail";
import { alertTimeAr, ownerAlertRecipient } from "./topupOwnerAlert";
import { GUEST_EMAIL_RE } from "./guestIdentity";
import { toArabicDigits } from "../arabicDigits";
import { SITE_URL } from "../site";

/**
 * The free trial grant, server side (DT-20261213-trial-points PR-A2; SQL in 20261213100000_signup_bonus.sql).
 * The database decides everything (points, cap, address rules, paying accounts); this file only asks it, from three
 * places: POST /api/trial/grant after /verify, every dashboard balance load, and the watchdog cron (sweep + alerts).
 * Nothing here throws, reads a request body, or sends an amount: the points come from settings_private.
 */
export type SignupBonusSource = "verify" | "dashboard";

export interface SignupBonusUser {
  id: string;
  email?: string | null;
  /** Confirmed by the sign-in service itself (isEmailConfirmedByAuth / resolveTrustedEmailVerified), never metadata. */
  confirmed: boolean;
}

export interface SignupBonusResult {
  called: boolean;
  granted: boolean;
  reason?: string;
}

export interface SignupBonusDeps {
  send?: typeof sendPlatformEmail;
  env?: Record<string, string | undefined>;
  log?: (line: string) => void;
}

const GRANT_ALERT_REASONS = ["grant_error", "daily_cap"] as const;

const isGuestAddress = (email: string | null | undefined): boolean => GUEST_EMAIL_RE.test(String(email || "").trim());

/** Calls the grant once. Unconfirmed and guest sessions never reach the database. On grant_error the admin is alerted. */
export async function ensureSignupBonus(admin: any, user: SignupBonusUser | null | undefined, source: SignupBonusSource, deps: SignupBonusDeps = {}): Promise<SignupBonusResult> {
  if (!user?.id || !user.confirmed) return { called: false, granted: false, reason: "unconfirmed" };
  if (isGuestAddress(user.email)) return { called: false, granted: false, reason: "guest_or_internal" };
  let reason = "";
  let granted = false;
  try {
    const { data, error } = await admin.rpc("grant_signup_bonus_atomic", { p_user_id: user.id, p_source: source });
    if (error) reason = "rpc_error";
    else {
      granted = data?.granted === true;
      reason = granted ? "" : String(data?.reason || (data?.already ? "already" : ""));
    }
  } catch {
    reason = "rpc_error";
  }
  if (reason === "grant_error" || reason === "rpc_error") {
    (deps.log ?? console.error)(`[signup_bonus:${reason}] source=${source}`);
    await flushGrantAlerts({ client: admin, ...deps });
  }
  return { called: true, granted, ...(reason ? { reason } : {}) };
}

/**
 * Dashboard retry: only when neither the grant row nor a claim exists for this user (two primary-key / unique lookups),
 * then the grant. Bounded by timeoutMs; any error is swallowed so the balance always returns.
 */
export async function ensureSignupBonusOnDashboard(admin: any, user: SignupBonusUser | null | undefined, opts: SignupBonusDeps & { timeoutMs?: number; isConfirmed?: () => Promise<boolean> } = {}): Promise<SignupBonusResult | null> {
  if (!user?.id || isGuestAddress(user.email)) return null;
  const work = (async (): Promise<SignupBonusResult | null> => {
    const [row, claim] = await Promise.all([
      admin.from("credit_ledger").select("id").eq("id", `signup_${user.id}`).maybeSingle(),
      admin.from("signup_bonus_claims").select("user_id").eq("user_id", user.id).maybeSingle(),
    ]);
    if (row?.error || claim?.error) return null;
    if (row?.data || claim?.data) return null;
    const confirmed = user.confirmed || (opts.isConfirmed ? await opts.isConfirmed() : false);
    return ensureSignupBonus(admin, { ...user, confirmed }, "dashboard", opts);
  })().catch(() => null);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), opts.timeoutMs ?? 2000); });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

interface GrantEventRow {
  id: number;
  reason: (typeof GRANT_ALERT_REASONS)[number];
  source: string;
  created_at: string;
}

/** The «job-update» variables of the one summary e-mail (admin only; no customer data: counts and times only). */
export function buildGrantAlertVars(rows: GrantEventRow[], siteUrl: string = SITE_URL): Record<string, string> {
  const errors = rows.filter((r) => r.reason === "grant_error").length;
  const capped = rows.filter((r) => r.reason === "daily_cap").length;
  const last = rows.reduce((max, r) => (r.created_at > max ? r.created_at : max), rows[0]?.created_at ?? "");
  return {
    Name: "الإدارة",
    Subject: errors > 0 ? "تنبيه: تعذّر منح نقاط التجربة لبعض الحسابات" : "تنبيه: وصلت نقاط التجربة إلى الحد اليومي",
    Heading: "نقاط التجربة المجانية",
    Preheader: `حسابات تنتظر نقاط التجربة: ${toArabicDigits(rows.length)}.`,
    Lead: `تعذّر المنح: ${toArabicDigits(errors)} حساب. الحد اليومي: ${toArabicDigits(capped)} حساب. الفحص الدوري يعيد المحاولة تلقائيًا ولا يمنح أي حساب أكثر من مرة.`,
    DetailOne: "إذا تكرر التنبيه، راجع إعدادات نقاط التجربة وسجل الأخطاء.",
    DetailTwo: last ? `آخر حالة: ${alertTimeAr(last)}.` : "",
    ButtonLabel: "افتح لوحة الإدارة",
    JobURL: `${siteUrl}/admin`,
  };
}

/**
 * Sends ONE e-mail to ADMIN_ALERT_EMAIL for every grant_error / daily_cap event not yet alerted, then marks them.
 * No recipient → nothing is marked (the events wait for the next run). Never throws.
 */
export async function flushGrantAlerts(deps: SignupBonusDeps & { client: any }): Promise<{ pending: number; sent: boolean; skipped?: "no_recipient" | "read_error" | "send_failed" }> {
  const log = deps.log ?? ((line: string) => console.log(line));
  let rows: GrantEventRow[] = [];
  try {
    const { data, error } = await deps.client
      .from("signup_bonus_events")
      .select("id, reason, source, created_at")
      .is("alerted_at", null)
      .in("reason", [...GRANT_ALERT_REASONS])
      .order("id", { ascending: true })
      .limit(200);
    if (error || !Array.isArray(data)) return { pending: 0, sent: false, skipped: "read_error" };
    rows = data as GrantEventRow[];
  } catch {
    return { pending: 0, sent: false, skipped: "read_error" };
  }
  if (rows.length === 0) return { pending: 0, sent: false };
  const to = ownerAlertRecipient(deps.env);
  if (!to) {
    log("[signup_bonus:alert_skipped] no ADMIN_ALERT_EMAIL");
    return { pending: rows.length, sent: false, skipped: "no_recipient" };
  }
  const ids = rows.map((r) => Number(r.id));
  let ok = false;
  try {
    const result = await (deps.send ?? sendPlatformEmail)("job-update", to, buildGrantAlertVars(rows), `signup-bonus-alert:${ids[0]}-${ids[ids.length - 1]}`);
    ok = !(result && (result as { ok?: boolean }).ok === false);
  } catch {
    ok = false;
  }
  if (!ok) return { pending: rows.length, sent: false, skipped: "send_failed" };
  try { await deps.client.rpc("signup_bonus_mark_alerted", { p_ids: ids }); } catch { /* the idempotency key stops a resend of the same set */ }
  log(`[signup_bonus:alert] events=${rows.length} sent`);
  return { pending: rows.length, sent: true };
}

/** Watchdog step: the retry sweep, then the alerts. Never throws. */
export async function runSignupBonusCron(client: any, deps: SignupBonusDeps = {}): Promise<{ sweep: unknown; alerts: unknown }> {
  let sweep: unknown = null;
  try {
    const { data, error } = await client.rpc("signup_bonus_sweep", { p_limit: 200 });
    sweep = error ? { error: "rpc_error" } : data;
  } catch {
    sweep = { error: "rpc_error" };
  }
  const alerts = await flushGrantAlerts({ client, ...deps });
  return { sweep, alerts };
}

import { sendPlatformEmail } from "./sendPlatformEmail";
import { alertTimeAr, ownerAlertRecipient } from "./topupOwnerAlert";
import { GUEST_EMAIL_RE } from "./guestIdentity";
import { toArabicDigits } from "../arabicDigits";
import { SITE_URL } from "../site";
import { suspensionVerdict } from "./accountSuspension";

/**
 * The free trial grant, server side (DT-20261213-trial-points PR-A2; SQL in 20261213100000_signup_bonus.sql).
 * The database decides everything (points, cap, address rules, paying accounts); this file only asks it, from three
 * places: POST /api/trial/grant after /verify, every dashboard balance load, and /api/cron/signup-bonus (sweep + alerts).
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

const GRANT_ALERT_REASONS = ["grant_error", "daily_cap", "daily_cap_warn"] as const;

/** The dashboard grant never holds the balance longer than this (CR-G2-A P2-3: the bound is the default, not a caller's choice). */
export const SIGNUP_BONUS_DASHBOARD_TIMEOUT_MS = 2000;

const isGuestAddress = (email: string | null | undefined): boolean => GUEST_EMAIL_RE.test(String(email || "").trim());

/**
 * Calls the grant once. Unconfirmed and guest sessions never reach the database; neither does a suspended account: the ban
 * is asked fresh of the sign-in service and the check FAILS CLOSED (unknown → no grant; the cron retries later). On
 * grant_error the admin is alerted from the events; on rpc_error (the database itself could not be asked, so no event row
 * exists) the admin is alerted directly (CR-G2-A P1-3).
 */
export async function ensureSignupBonus(admin: any, user: SignupBonusUser | null | undefined, source: SignupBonusSource, deps: SignupBonusDeps = {}): Promise<SignupBonusResult> {
  if (!user?.id || !user.confirmed) return { called: false, granted: false, reason: "unconfirmed" };
  if (isGuestAddress(user.email)) return { called: false, granted: false, reason: "guest_or_internal" };
  const verdict = await suspensionVerdict(() => admin, user.id, null, { fresh: true }).catch(() => "unknown" as const);
  if (verdict === "suspended") return { called: false, granted: false, reason: "suspended" };
  if (verdict !== "active") return { called: false, granted: false, reason: "suspension_unknown" };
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
    if (reason === "rpc_error") await alertGrantRpcError(source, deps);
    await flushGrantAlerts({ client: admin, ...deps });
  }
  return { called: true, granted, ...(reason ? { reason } : {}) };
}

/**
 * Dashboard retry: only when neither the grant row nor a claim exists for this user (two primary-key / unique lookups),
 * then the grant. Bounded by SIGNUP_BONUS_DASHBOARD_TIMEOUT_MS; any error is swallowed so the balance always returns.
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
  const timeout = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), opts.timeoutMs ?? SIGNUP_BONUS_DASHBOARD_TIMEOUT_MS); });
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
  /** daily_cap_warn only: «<grants today>/<cap>» (counts, never an address). */
  detail?: string | null;
}

/** The «job-update» variables of the one summary e-mail (admin only; no customer data: counts and times only). */
export function buildGrantAlertVars(rows: GrantEventRow[], siteUrl: string = SITE_URL): Record<string, string> {
  const errors = rows.filter((r) => r.reason === "grant_error").length;
  const capped = rows.filter((r) => r.reason === "daily_cap").length;
  // D-0609: early warning, written by SQL at most once per UTC day when today's grants reach half the cap.
  const warn = rows.find((r) => r.reason === "daily_cap_warn");
  const warnMatch = /^(\d+)\/(\d+)$/.exec(String(warn?.detail ?? ""));
  const warnLine = warn
    ? warnMatch
      ? ` منح اليوم ${toArabicDigits(Number(warnMatch[1]))} من ${toArabicDigits(Number(warnMatch[2]))} (نصف الحد اليومي). يمكن رفع الحد اليومي قبل أي حملة (الإعداد signup_bonus_daily_cap).`
      : " منح اليوم وصل إلى نصف الحد اليومي. يمكن رفع الحد اليومي قبل أي حملة (الإعداد signup_bonus_daily_cap)."
    : "";
  const last = rows.reduce((max, r) => (r.created_at > max ? r.created_at : max), rows[0]?.created_at ?? "");
  return {
    Name: "الإدارة",
    Subject:
      errors > 0
        ? "تنبيه: تعذّر منح نقاط التجربة لبعض الحسابات"
        : capped > 0
          ? "تنبيه: وصلت نقاط التجربة إلى الحد اليومي"
          : "تنبيه مبكر: نقاط التجربة وصلت إلى نصف الحد اليومي",
    Heading: "نقاط التجربة المجانية",
    Preheader:
      errors + capped > 0
        ? `حسابات تنتظر نقاط التجربة: ${toArabicDigits(errors + capped)}.`
        : "تنبيه مبكر قبل الوصول إلى الحد اليومي لنقاط التجربة.",
    Lead: `تعذّر المنح: ${toArabicDigits(errors)} حساب. الحد اليومي: ${toArabicDigits(capped)} حساب.${warnLine} الفحص الدوري يعيد المحاولة تلقائيًا ولا يمنح أي حساب أكثر من مرة.`,
    DetailOne: "إذا تكرر التنبيه، راجع إعدادات نقاط التجربة وسجل الأخطاء.",
    DetailTwo: last ? `آخر حالة: ${alertTimeAr(last)}.` : "",
    ButtonLabel: "افتح لوحة الإدارة",
    JobURL: `${siteUrl}/admin`,
  };
}

const rpcErrorAlerted = new Map<string, string>();

/** Test hook: forgets the in-memory once-per-hour guard of the direct rpc_error alert. */
export function resetSignupBonusAlertMemory(): void {
  rpcErrorAlerted.clear();
}

/**
 * The database could not be asked at all (rpc_error: no event row can exist), so the admin is alerted directly, at most
 * once per source per UTC hour (memory guard + the e-mail idempotency key across instances). Counts and times only; never throws.
 */
export async function alertGrantRpcError(source: SignupBonusSource | "sweep", deps: SignupBonusDeps = {}, now: Date = new Date()): Promise<{ sent: boolean; skipped?: "repeat" | "no_recipient" | "send_failed" }> {
  const log = deps.log ?? ((line: string) => console.log(line));
  const hour = now.toISOString().slice(0, 13);
  if (rpcErrorAlerted.get(source) === hour) return { sent: false, skipped: "repeat" };
  const to = ownerAlertRecipient(deps.env);
  if (!to) {
    log("[signup_bonus:alert_skipped] no ADMIN_ALERT_EMAIL");
    return { sent: false, skipped: "no_recipient" };
  }
  let ok = false;
  try {
    const result = await (deps.send ?? sendPlatformEmail)("job-update", to, {
      Name: "الإدارة",
      Subject: "تنبيه: تعذّر الوصول إلى قاعدة البيانات لمنح نقاط التجربة",
      Heading: "نقاط التجربة المجانية",
      Preheader: "تعذّر طلب منح نقاط التجربة من قاعدة البيانات.",
      Lead: source === "sweep" ? "تعذّر تشغيل الفحص الدوري لنقاط التجربة. سيعيد الفحص المحاولة تلقائيًا." : "تعذّر طلب منح نقاط التجربة لحساب واحد على الأقل. الفحص الدوري يعيد المحاولة تلقائيًا ولا يمنح أي حساب أكثر من مرة.",
      DetailOne: "إذا تكرر التنبيه، راجع حالة قاعدة البيانات وسجل الأخطاء.",
      DetailTwo: `آخر حالة: ${alertTimeAr(now.toISOString())}.`,
      ButtonLabel: "افتح لوحة الإدارة",
      JobURL: `${SITE_URL}/admin`,
    }, `signup-bonus-rpc-error:${source}:${hour}`);
    ok = !(result && (result as { ok?: boolean }).ok === false);
  } catch {
    ok = false;
  }
  if (!ok) return { sent: false, skipped: "send_failed" };
  rpcErrorAlerted.set(source, hour);
  log(`[signup_bonus:alert] rpc_error source=${source} sent`);
  return { sent: true };
}

/**
 * Sends ONE e-mail to ADMIN_ALERT_EMAIL for every grant_error / daily_cap event not yet alerted, then marks them.
 * The daily cap is told at most once per UTC day (CR-G2-A P2-5): when a daily_cap event was already alerted today, new
 * daily_cap events are marked without an e-mail (when that cannot be read, they wait). No recipient → nothing is marked
 * (the events wait for the next run). Never throws.
 */
export async function flushGrantAlerts(deps: SignupBonusDeps & { client: any }): Promise<{ pending: number; sent: boolean; skipped?: "no_recipient" | "read_error" | "send_failed" }> {
  const log = deps.log ?? ((line: string) => console.log(line));
  let rows: GrantEventRow[] = [];
  try {
    const { data, error } = await deps.client
      .from("signup_bonus_events")
      .select("id, reason, source, created_at, detail")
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
  if (rows.some((r) => r.reason === "daily_cap")) {
    const dayStart = new Date().toISOString().slice(0, 10) + "T00:00:00.000Z";
    let capToldToday: boolean | null = null;
    try {
      const { data, error } = await deps.client.from("signup_bonus_events").select("id").eq("reason", "daily_cap").gte("alerted_at", dayStart).limit(1);
      capToldToday = error || !Array.isArray(data) ? null : data.length > 0;
    } catch {
      capToldToday = null;
    }
    if (capToldToday !== false) {
      const capIds = rows.filter((r) => r.reason === "daily_cap").map((r) => Number(r.id));
      if (capToldToday === true) {
        try { await deps.client.rpc("signup_bonus_mark_alerted", { p_ids: capIds }); } catch { /* retried next run, still without an e-mail */ }
      }
      rows = rows.filter((r) => r.reason !== "daily_cap");
      if (rows.length === 0) return { pending: 0, sent: false };
    }
  }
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

/** The /api/cron/signup-bonus run: the retry sweep, then the alerts (a sweep rpc_error alerts directly). Never throws. */
export async function runSignupBonusCron(client: any, deps: SignupBonusDeps = {}): Promise<{ sweep: unknown; alerts: unknown }> {
  let sweep: unknown = null;
  try {
    const { data, error } = await client.rpc("signup_bonus_sweep", { p_limit: 200 });
    sweep = error ? { error: "rpc_error" } : data;
  } catch {
    sweep = { error: "rpc_error" };
  }
  if ((sweep as { error?: string } | null)?.error === "rpc_error") {
    (deps.log ?? console.error)("[signup_bonus:rpc_error] source=sweep");
    await alertGrantRpcError("sweep", deps).catch(() => null);
  }
  const alerts = await flushGrantAlerts({ client, ...deps });
  return { sweep, alerts };
}

import { bannedUntilOf } from "./accountSuspension";
import { GUEST_EMAIL_RE } from "./guestIdentity";
import { MISSION_TABLE } from "../agentMission/constants";
import { ADDON_MARKER_COLUMN, withoutAddonRows } from "../agentMission/addonMarker";

/**
 * THE WELCOME-GRANT TAB, READ SIDE (DT-20261214-welcome-grant-admin / W1, D-0631). Everything the admin tab «منح الترحيب» shows is computed here, from reads only:
 * the sign-in service's accounts, `signup_bonus_claims`, `signup_bonus_events`, `credit_ledger`, `topups`, `missions`, `disposable_email_domains` and `settings_private`.
 * Nothing in this file writes, and no full e-mail address ever leaves it: the only e-mail text in an answer is `maskEmail(...)`.
 * The list, the chips and the six cards all go through ONE filter (`filterRows`), so a card's number is, by construction, the table's total for that card's filter.
 */

export const GRANT_GROUPS = ["all", "granted", "eligible_pending", "blocked", "not_eligible"] as const;
export type GrantGroup = (typeof GRANT_GROUPS)[number];
export type GrantRange = "all" | "today" | "7d" | "30d" | "custom";
export type GrantDateBy = "signup" | "grant";

export const GRANT_SCAN_CAP = 5000;
const AUTH_PAGE = 1000;
const PAGE = 1000;
const MAX_PAGES = 100;
const CHUNK = 100;
const DAY_MS = 86_400_000;

/** The refusals the SQL grant writes as events and that a later sweep can still retry or that stay final: only these make an account «ممنوع». `daily_cap_warn` and `guest_or_internal`/`paid_account` are not blocks. */
export const BLOCK_REASONS = ["daily_cap", "disabled", "grant_error", "email_key_used", "disposable_domain"] as const;
export const NOT_ELIGIBLE_REASONS = ["paying", "guest_internal", "before_from", "no_start_date", "excluded", "unconfirmed", "suspended"] as const;

export interface GrantUser { id: string; email: string; createdAt: string; confirmed: boolean; suspended: boolean }
export interface ClaimRow { user_id: string; granted: boolean; source: string | null; created_at: string }
export interface EventRow { user_id: string; reason: string; source?: string | null; detail?: string | null; created_at: string }
export interface WorldSettings { enabled: boolean; points: number; dailyCap: number; from: string | null; trialMode: string | null; emailsMode: string | null }
export interface GrantWorld {
  users: GrantUser[]; claims: ClaimRow[]; events: EventRow[];
  paying: Set<string>;                              // approved top-up or a ledger «topup» row
  topups: Array<{ user_id: string; created_at: string }>; // ledger «topup» rows (time of the money, for «شحنوا بعد المنحة»)
  firstMission: Map<string, string[]>;              // user -> mission times (ordinary rows only)
  disposable: Set<string>; excluded: Set<string>; settings: WorldSettings;
  scanLimited: boolean; failed: string[];
}
export interface GrantRow {
  id: string; email: string; createdAt: string; confirmed: boolean;
  group: Exclude<GrantGroup, "all">; reason: string | null; statusKey: string;
  grantedAt: string | null; source: string | null; countedInCap: boolean;
  firstRequestAt: string | null; toppedUpAt: string | null;
}

// ---------- privacy ----------
/** `ahmed@gmail.com` → `a***@gmail.com`. No `@` → `***`. The domain is not personal; the local part is cut to its first character. */
export function maskEmail(email: unknown): string {
  const s = typeof email === "string" ? email.trim() : "";
  const at = s.lastIndexOf("@");
  if (at < 1) return "***";
  return `${Array.from(s.slice(0, at))[0]}***${s.slice(at)}`;
}
const EMAIL_IN_TEXT = /[^\s@<>()"',;]+@[^\s@<>()"',;]+\.[^\s@<>()"',;]+/g;
/** Free text from the database (a ledger note, an event detail) with every e-mail address inside it replaced by `***`. */
export const scrubEmails = (v: unknown): string => String(v ?? "").replace(EMAIL_IN_TEXT, "***");

// ---------- classification (pure) ----------
const domainOf = (email: string) => { const at = email.lastIndexOf("@"); return at < 0 ? "" : email.slice(at + 1).trim().toLowerCase(); };
const isGuestOrInternal = (email: string) => GUEST_EMAIL_RE.test(email) || domainOf(email) === "diger.tech" || domainOf(email) === "";

/** The ONE status of one account, in this order (the first that applies wins):
 *  granted → guest_internal → paying → excluded → no_start_date → before_from → unconfirmed → suspended → blocked:<reason> → eligible_pending.
 *  No usable `signup_bonus_from` (unset or invalid) = nobody is shown as eligible (CTO F1, PR-F fails closed with grant_error/no_start_date): fail closed, never eligible-by-default. */
export function classifyGrant(i: {
  user: GrantUser; claim?: ClaimRow; events: EventRow[]; paying: boolean; excluded: boolean; disposable: boolean; from: string | null;
}): { group: GrantRow["group"]; reason: string | null; statusKey: string } {
  const out = (group: GrantRow["group"], reason: string | null) => ({ group, reason, statusKey: reason ? `${group}:${reason}` : group });
  const { user, claim } = i;
  if (claim?.granted) return out("granted", null);
  if (isGuestOrInternal(user.email)) return out("not_eligible", "guest_internal");
  if (i.paying || claim?.granted === false || i.events.some((e) => e.reason === "paid_account")) return out("not_eligible", "paying");
  if (i.excluded) return out("not_eligible", "excluded");
  if (!i.from) return out("not_eligible", "no_start_date");
  if (Date.parse(user.createdAt) < Date.parse(i.from)) return out("not_eligible", "before_from");
  if (!user.confirmed) return out("not_eligible", "unconfirmed");
  if (user.suspended) return out("not_eligible", "suspended");
  if (i.disposable) return out("blocked", "disposable_domain");
  const latest = [...i.events].filter((e) => (BLOCK_REASONS as readonly string[]).includes(e.reason)).sort((a, b) => (a.created_at < b.created_at ? 1 : -1))[0];
  if (latest) return out("blocked", latest.reason);
  return out("eligible_pending", null);
}

/** `admin` → إدارة · `backfill`/`bulk` → جماعي · trigger/verify/dashboard/sweep → تلقائي (the screen's three labels). */
export const sourceLabelKey = (s: string | null): "auto" | "admin" | "bulk" | "other" =>
  s === "admin" ? "admin" : s === "backfill" || s === "bulk" ? "bulk" : s && ["trigger", "verify", "dashboard", "sweep"].includes(s) ? "auto" : "other";

/** Every scanned account as one classified row, newest sign-up first. The order is TOTAL: sign-up date, then the account id, so two accounts with the same date never swap places and no page edge can skip or repeat a row (CTO decision, CR P2-2). */
export function buildRows(w: GrantWorld): GrantRow[] {
  const claimBy = new Map(w.claims.map((c) => [c.user_id, c]));
  const eventsBy = new Map<string, EventRow[]>();
  for (const e of w.events) eventsBy.set(e.user_id, [...(eventsBy.get(e.user_id) ?? []), e]);
  const topupsBy = new Map<string, string[]>();
  for (const t of w.topups) topupsBy.set(t.user_id, [...(topupsBy.get(t.user_id) ?? []), t.created_at]);
  return [...w.users].sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0)).map((user) => {
    const claim = claimBy.get(user.id);
    const c = classifyGrant({ user, claim, events: eventsBy.get(user.id) ?? [], paying: w.paying.has(user.id), excluded: w.excluded.has(user.id), disposable: w.disposable.has(domainOf(user.email)), from: w.settings.from });
    const grantedAt = c.group === "granted" ? (claim?.created_at ?? null) : null;
    const after = (times: string[] | undefined) => (grantedAt ? [...(times ?? [])].filter((t) => t >= grantedAt).sort()[0] ?? null : null);
    return {
      id: user.id, email: user.email, createdAt: user.createdAt, confirmed: user.confirmed, ...c, grantedAt,
      source: c.group === "granted" ? (claim?.source ?? null) : null,
      countedInCap: c.group === "granted" && claim?.source !== "backfill",
      firstRequestAt: after(w.firstMission.get(user.id)),
      toppedUpAt: grantedAt ? ([...(topupsBy.get(user.id) ?? [])].filter((t) => t > grantedAt).sort()[0] ?? null) : null,
    };
  });
}

// ---------- the one filter ----------
export interface GrantFilter {
  group?: GrantGroup; reason?: string; range?: GrantRange; from?: string; to?: string; dateBy?: GrantDateBy;
  firstRequest?: boolean; toppedUp?: boolean; counted?: boolean; q?: string;
}
/** The start of the current UTC day (the day the daily cap counts). */
export const utcDayStartMs = (now: number) => Math.floor(now / DAY_MS) * DAY_MS;
/**
 * «منح اليوم» counted the way the SQL counts it (CTO decision, CR P2-1): the CLAIMS granted today, source ≠ backfill.
 * The same count the daily cap uses, so a claim whose account was deleted (or is outside the scan) still counts.
 */
export function claimsGrantedToday(claims: ClaimRow[], now: number): number {
  const day = utcDayStartMs(now);
  return claims.filter((c) => c.granted && c.source !== "backfill" && Date.parse(c.created_at) >= day).length;
}
const parseDayStart = (s?: string) => (s && /^\d{4}-\d{2}-\d{2}$/.test(s) ? Date.parse(`${s}T00:00:00Z`) : NaN);

export function rangeBounds(f: GrantFilter, now: number): { fromMs: number; toMs: number } | null {
  const day = utcDayStartMs(now);
  if (f.range === "today") return { fromMs: day, toMs: Infinity };
  if (f.range === "7d") return { fromMs: now - 7 * DAY_MS, toMs: Infinity };
  if (f.range === "30d") return { fromMs: now - 30 * DAY_MS, toMs: Infinity };
  if (f.range === "custom") {
    const a = parseDayStart(f.from), b = parseDayStart(f.to);
    return { fromMs: Number.isFinite(a) ? a : -Infinity, toMs: Number.isFinite(b) ? b + DAY_MS : Infinity };
  }
  return null;
}

export function filterRows(rows: GrantRow[], f: GrantFilter, now: number): GrantRow[] {
  const b = rangeBounds(f, now);
  const q = (f.q ?? "").trim().toLowerCase();
  return rows.filter((r) => {
    if (f.group && f.group !== "all" && r.group !== f.group) return false;
    if (f.reason && r.reason !== f.reason) return false;
    if (f.firstRequest && !r.firstRequestAt) return false;
    if (f.toppedUp && !r.toppedUpAt) return false;
    if (f.counted && !r.countedInCap) return false;
    if (b) {
      const at = f.dateBy === "grant" ? r.grantedAt : r.createdAt;
      const ms = at ? Date.parse(at) : NaN;
      if (!(ms >= b.fromMs && ms < b.toMs)) return false;
    }
    if (q && !r.email.toLowerCase().includes(q) && r.id.toLowerCase() !== q) return false;
    return true;
  });
}

export interface GrantCard { count: number; filter: GrantFilter }
export interface GrantCards {
  signupsToday: GrantCard; grantsToday: GrantCard & { cap: number }; eligibleNotGranted: GrantCard;
  blocked: GrantCard & { byReason: Record<string, number> }; firstRequest: GrantCard; toppedUp: GrantCard;
}
/**
 * The six cards. Each is `{count, filter}` and `count === filterRows(rows, filter).length` (a test pins it).
 * The ONE exception is «منح اليوم»: its count comes from the CLAIMS (the SQL's own count, CTO decision / CR P2-1), because a claim of a deleted account is still a grant the cap counted.
 */
export function computeCards(rows: GrantRow[], cap: number, now: number, grantsTodayCount?: number): GrantCards {
  const card = (filter: GrantFilter): GrantCard => ({ count: filterRows(rows, filter, now).length, filter });
  const blockedFilter: GrantFilter = { group: "blocked" };
  const byReason: Record<string, number> = {};
  for (const r of filterRows(rows, blockedFilter, now)) byReason[r.reason ?? "?"] = (byReason[r.reason ?? "?"] ?? 0) + 1;
  const grants = card({ group: "granted", range: "today", dateBy: "grant", counted: true });
  return {
    signupsToday: card({ range: "today", dateBy: "signup" }),
    grantsToday: { ...grants, count: grantsTodayCount ?? grants.count, cap },
    eligibleNotGranted: card({ group: "eligible_pending" }),
    blocked: { ...card(blockedFilter), byReason },
    firstRequest: card({ group: "granted", firstRequest: true }),
    toppedUp: card({ group: "granted", toppedUp: true }),
  };
}
export function computeChips(rows: GrantRow[], f: GrantFilter, now: number): Record<GrantGroup, number> {
  const base = filterRows(rows, { ...f, group: "all", reason: undefined }, now);
  const n = (g: GrantRow["group"]) => base.filter((r) => r.group === g).length;
  return { all: base.length, granted: n("granted"), eligible_pending: n("eligible_pending"), blocked: n("blocked"), not_eligible: n("not_eligible") };
}

/** When the daily cap's day starts over: the next UTC midnight, with its clock time in Cairo (02:00 in winter, 03:00 in summer: the platform's zone rules decide). */
export function capReset(now: number): { resetsAt: string; cairoTime: string } {
  const next = utcDayStartMs(now) + DAY_MS;
  const t = new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Cairo", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(next);
  return { resetsAt: new Date(next).toISOString(), cairoTime: t };
}

// ---------- reads (service role, read only) ----------
type Page<T> = PromiseLike<{ data: T[] | null; error: unknown }>;
async function readAll<T>(read: (from: number, to: number) => Page<T>): Promise<{ rows: T[]; failed: boolean }> {
  const rows: T[] = [];
  for (let p = 0; p < MAX_PAGES; p++) {
    const { data, error } = await read(p * PAGE, p * PAGE + PAGE - 1);
    if (error) return { rows, failed: true };
    const got = Array.isArray(data) ? data : [];
    rows.push(...got);
    if (got.length < PAGE) break;
  }
  return { rows, failed: false };
}
const chunks = <T>(xs: T[], n = CHUNK): T[][] => { const out: T[][] = []; for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n)); return out; };

export async function readAccounts(client: any, now: number, cap = GRANT_SCAN_CAP): Promise<{ users: GrantUser[]; scanLimited: boolean; failed: boolean }> {
  const users: GrantUser[] = [];
  for (let page = 1; users.length < cap; page++) {
    const { data, error } = await client.auth.admin.listUsers({ page, perPage: AUTH_PAGE });
    if (error) return { users, scanLimited: false, failed: true };
    const got: any[] = Array.isArray(data?.users) ? data.users : [];
    for (const u of got) {
      users.push({
        id: String(u.id), email: typeof u.email === "string" ? u.email : "", createdAt: String(u.created_at ?? ""),
        confirmed: Boolean(u.email_confirmed_at ?? u.confirmed_at), suspended: (bannedUntilOf(u) ?? 0) > now,
      });
    }
    if (got.length < AUTH_PAGE) return { users, scanLimited: false, failed: false };
  }
  return { users: users.slice(0, cap), scanLimited: true, failed: false };
}

const scalar = (v: any) => (v && typeof v === "object" && "value" in v ? v.value : v);
export async function readSettings(client: any): Promise<WorldSettings> {
  const { data } = await client.from("settings_private").select("key,value").in("key", ["signup_bonus_enabled", "signup_bonus_points", "signup_bonus_daily_cap", "signup_bonus_from", "trial_limits", "grant_emails_mode"]);
  const m = new Map<string, any>((Array.isArray(data) ? data : []).map((r: any) => [r.key, r.value]));
  const num = (k: string, d: number) => { const n = Number(scalar(m.get(k))); return Number.isFinite(n) && n > 0 ? n : d; };
  const from = scalar(m.get("signup_bonus_from"));
  const mode = m.get("trial_limits")?.mode;
  const em = scalar(m.get("grant_emails_mode"));
  return {
    enabled: scalar(m.get("signup_bonus_enabled")) === true, points: num("signup_bonus_points", 300), dailyCap: num("signup_bonus_daily_cap", 10),
    from: typeof from === "string" && Number.isFinite(Date.parse(from)) ? from : null,
    trialMode: typeof mode === "string" ? mode : null, emailsMode: em === "test_only" || em === "off" || em === "on" ? em : null,
  };
}

/** Reads everything the list needs. A table that cannot be read is named in `failed` and counts as empty (the screen says so); nothing here writes. */
export async function loadWorld(client: any, now: number, only?: { userId: string }): Promise<GrantWorld> {
  const failed: string[] = [];
  const mark = async <T>(name: string, p: Promise<{ rows: T[]; failed: boolean }>) => { const r = await p; if (r.failed) failed.push(name); return r.rows; };
  const eqUser = (q: any) => (only ? q.eq("user_id", only.userId) : q);
  const acc = only
    ? await (async () => { const { data } = await client.auth.admin.getUserById(only.userId); const u = data?.user; return { users: u ? [{ id: String(u.id), email: typeof u.email === "string" ? u.email : "", createdAt: String(u.created_at ?? ""), confirmed: Boolean(u.email_confirmed_at ?? u.confirmed_at), suspended: (bannedUntilOf(u) ?? 0) > now }] : [], scanLimited: false, failed: !u }; })()
    : await readAccounts(client, now);
  if (acc.failed) failed.push("accounts");
  const [claims, events, ledgerTopups, approved, disposableRows, settings] = await Promise.all([
    mark<ClaimRow>("claims", readAll((a, b) => eqUser(client.from("signup_bonus_claims").select("user_id,granted,source,created_at").order("created_at", { ascending: true })).range(a, b))),
    mark<EventRow>("events", readAll((a, b) => eqUser(client.from("signup_bonus_events").select("user_id,reason,source,detail,created_at").order("id", { ascending: true })).range(a, b))),
    mark<{ user_id: string; created_at: string }>("ledger", readAll((a, b) => eqUser(client.from("credit_ledger").select("user_id,created_at").eq("type", "topup").order("created_at", { ascending: true })).range(a, b))),
    mark<{ user_id: string }>("topups", readAll((a, b) => eqUser(client.from("topups").select("user_id").eq("status", "approved").order("created_at", { ascending: true })).range(a, b))),
    mark<{ domain: string }>("disposable", readAll((a, b) => client.from("disposable_email_domains").select("domain").order("domain", { ascending: true }).range(a, b))),
    readSettings(client).catch(() => { failed.push("settings"); return { enabled: false, points: 300, dailyCap: 10, from: null, trialMode: null, emailsMode: null } as WorldSettings; }),
  ]);
  const grantedIds = claims.filter((c) => c.granted).map((c) => c.user_id);
  const firstMission = new Map<string, string[]>();
  for (const ids of chunks(grantedIds)) {
    const got = await mark<any>("missions", readAll((a, b) => client.from(MISSION_TABLE).select(`user_id,created_at,${ADDON_MARKER_COLUMN}`).in("user_id", ids).order("created_at", { ascending: true }).range(a, b)));
    for (const m of withoutAddonRows(got)) firstMission.set(m.user_id, [...(firstMission.get(m.user_id) ?? []), m.created_at]);
  }
  return {
    users: acc.users, claims, events, topups: ledgerTopups, firstMission, scanLimited: acc.scanLimited, failed, settings,
    paying: new Set([...approved.map((t) => t.user_id), ...ledgerTopups.map((t) => t.user_id)]),
    disposable: new Set(disposableRows.map((d) => String(d.domain).toLowerCase())), excluded: new Set<string>(), // the exclusion list arrives with W2
  };
}

/** The balance of just these accounts: the sum of their own ledger rows (never the whole ledger). */
export async function readBalancesFor(client: any, ids: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>(ids.map((id) => [id, 0]));
  for (const part of chunks(ids)) {
    const { rows } = await readAll<{ user_id: string; delta: number }>((a, b) => client.from("credit_ledger").select("user_id,delta").in("user_id", part).order("created_at", { ascending: true }).range(a, b));
    for (const r of rows) out.set(r.user_id, (out.get(r.user_id) ?? 0) + (Number(r.delta) || 0));
  }
  return out;
}

/** One list row as the screen gets it: masked, no id of any table but the account's own. */
export function publicRow(r: GrantRow, balance: number | null) {
  return {
    id: r.id, email: maskEmail(r.email), createdAt: r.createdAt, confirmed: r.confirmed, group: r.group, reason: r.reason, statusKey: r.statusKey,
    grantedAt: r.grantedAt, source: r.source, sourceLabel: sourceLabelKey(r.source), balance, firstRequestAt: r.firstRequestAt, toppedUpAt: r.toppedUpAt,
  };
}

// ---------- request parsing ----------
export const GRANT_PAGE_SIZES = { min: 10, max: 50, def: 25 } as const;
export function parseGrantFilter(sp: URLSearchParams): { filter: GrantFilter; page: number; pageSize: number } {
  const g = sp.get("status") ?? "all";
  const group = (GRANT_GROUPS as readonly string[]).includes(g) ? (g as GrantGroup) : "all";
  const r = sp.get("range") ?? "all";
  const range = (["all", "today", "7d", "30d", "custom"] as const).find((x) => x === r) ?? "all";
  const reason = sp.get("reason") ?? "";
  const ps = Number(sp.get("pageSize"));
  return {
    filter: {
      group, range, reason: [...BLOCK_REASONS, ...NOT_ELIGIBLE_REASONS].includes(reason as never) ? reason : undefined,
      from: sp.get("from") ?? undefined, to: sp.get("to") ?? undefined, dateBy: sp.get("dateBy") === "grant" ? "grant" : "signup",
      firstRequest: sp.get("firstRequest") === "1", toppedUp: sp.get("toppedUp") === "1", counted: sp.get("counted") === "1", q: (sp.get("q") ?? "").trim().slice(0, 80),
    },
    page: Math.max(1, Math.floor(Number(sp.get("page"))) || 1),
    pageSize: Number.isFinite(ps) && ps >= GRANT_PAGE_SIZES.min ? Math.min(GRANT_PAGE_SIZES.max, Math.floor(ps)) : GRANT_PAGE_SIZES.def,
  };
}

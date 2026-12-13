import { ADDON_MARKER_COLUMN, hasAddonMarker } from "../agentMission/addonMarker";
import { MISSION_TABLE } from "../agentMission/constants";
import { hasPlanStages } from "../agentMission/customerView";
import { PENDING_WINDOW_MS } from "../requests/expiry";
import { bannedUntilOf } from "./accountSuspension";
import { insertJobNotice } from "./jobNotices";
import { isEmailConfirmedByAuth } from "./trustedEmailVerification";
import { resolveDisplayName, sendPlatformEmail } from "./sendPlatformEmail";

/**
 * THE ABANDONED-CHAT REMINDER (DT-20261213-trial-points part D, D-0600). A customer who asked a question's worth of request, was asked ONE question
 * back and never answered gets ONE friendly e-mail, a day later, that opens THAT chat. The rule is read from stored state, never from words:
 *
 *   the chat's mission waits for the customer's answer (`needs_input`), has no job (nothing was ever held), is not an add-on row, has no plan with stages
 *   (no price was ever drawn), and NOTHING in the chat (a message, a mission update) is newer than REMINDER_AFTER_MS; no mission of the chat ever had a plan,
 *   a job or an old-style quote. Once per chat for ever (a deterministic notice id is the claim), at most one reminder a day per customer.
 *
 * It sends nothing about money, reads no customer text, and returns COUNTS only (no id, address or name is ever logged or returned). Default OFF: the owner
 * turns it on with CHAT_REMINDER_MODE (dry_run counts, live sends). It reserves, charges, releases and grants nothing.
 */
export const REMINDER_AFTER_MS = 24 * 3600_000;
/** A reminder must leave the plan alive: a waiting request is expired after PENDING_WINDOW_MS (requests/expiry.ts), so none is sent for one closer than this to it. */
export const REMINDER_MIN_LIFE_LEFT_MS = 6 * 3600_000;
export const REMINDER_MAX_MISSION_AGE_MS = PENDING_WINDOW_MS - REMINDER_MIN_LIFE_LEFT_MS;
export const REMINDER_MAX_CANDIDATES = 100;
export const REMINDER_MAX_PER_RUN = 10;
/** The same shape the chat page accepts for `?c=` (src/app/dashboard/chat/page.tsx). */
export const CHAT_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
export const reminderNoticeId = (conversationId: string) => `notif_remind_${conversationId}`;
const REMINDER_ID_LIKE = "notif\\_remind\\_%";
/** A status that already means a price was shown (the card of a plan, an approval, a run). */
const PRICED_STATUSES = ["plan_ready", "approved", "executing", "completed"];

export type ReminderMode = "off" | "dry_run" | "live";
export function chatReminderModeOf(raw: string | undefined | null): ReminderMode {
  // exact words only: no trim, no lower-case ("LIVE", " live ", "Live" are all off)
  return raw === "live" ? "live" : raw === "dry_run" ? "dry_run" : "off";
}

/** The words of the reminder (Egyptian Arabic, no name of a provider, no number, no money; UI/UX Designer reviews them). The e-mail uses the existing compact template. */
export const REMINDER_COPY = {
  title: "طلبك لسه مستنيك",
  lead: "سألناك سؤال بسيط عن طلبك وفضلنا مستنيين إجابتك عشان نجهّز لك الخطة.",
  detail: "طلبك محفوظ زي ما سبته، ومفيش حاجة اتخصمت من رصيدك.",
  button: "كمّل طلبك",
  preheader: "سؤال واحد بسيط ونكمّل من مكان ما وقفت.",
} as const;

export interface ReminderMission {
  id: string; user_id: string; status: string; job_id?: string | null; created_at?: string | null; updated_at?: string | null;
  stages?: unknown; addon?: unknown;
}
const ms = (v: unknown): number => { const t = Date.parse(String(v ?? "")); return Number.isFinite(t) ? t : -Infinity; };

/** THE RULE, pure. `lastMessageAt`: the newest message of the chat. `chatHasPrice`: a mission or a quote of the chat ever had a price. */
export function abandonedBeforePrice(input: { now: number; mission: ReminderMission; lastMessageAt: string | null; chatHasPrice: boolean }): boolean {
  const { mission: m, now } = input;
  if (m.status !== "needs_input" || m.job_id || hasAddonMarker(m) || hasPlanStages({ stages: m.stages }) || input.chatHasPrice) return false;
  const created = ms(m.created_at);
  const touched = Math.max(ms(m.updated_at), ms(input.lastMessageAt));
  if (created === -Infinity || touched === -Infinity) return false;
  return now - touched >= REMINDER_AFTER_MS && now - created <= REMINDER_MAX_MISSION_AGE_MS;
}

/** Who may be e-mailed: a real address the sign-in service confirmed (never a flag the customer can write), not a guest, not banned (suspension or deletion grace), the reminder switch not off. */
export function reminderRecipient(user: { email?: string | null; email_confirmed_at?: string | null; banned_until?: string | null; user_metadata?: Record<string, any> | null } | null | undefined, now: number = Date.now()): { email: string; name: string } | null {
  if (!user?.email || user.user_metadata?.is_guest || !isEmailConfirmedByAuth(user)) return null;
  // a suspended account or one in the deletion grace (the sign-in service ban is still in the future) is not e-mailed
  const bannedUntil = bannedUntilOf(user);
  if (bannedUntil !== null && bannedUntil > now) return null;
  const notif = user.user_metadata?.prefs?.notif;
  if (notif && typeof notif === "object" && notif.reminder === false) return null;
  return { email: user.email, name: resolveDisplayName(user) };
}

export interface ReminderCounts { mode: ReminderMode; candidates: number; would_send: number; sent: number; skipped: Record<string, number> }

export async function runChatReminders(client: any, opts: { now: number; mode: ReminderMode; siteUrl?: string | null; send?: typeof sendPlatformEmail }): Promise<ReminderCounts> {
  const { now, mode } = opts;
  const out: ReminderCounts = { mode, candidates: 0, would_send: 0, sent: 0, skipped: {} };
  if (mode === "off") return out;
  const skip = (why: string) => { out.skipped[why] = (out.skipped[why] ?? 0) + 1; };
  const send = opts.send ?? sendPlatformEmail;
  const site = (opts.siteUrl || "https://diger.tech").replace(/\/+$/, "");
  const iso = (t: number) => new Date(t).toISOString();

  const read = await client.from(MISSION_TABLE)
    .select(`id,user_id,status,job_id,created_at,updated_at,stages:plan_public->stages,${ADDON_MARKER_COLUMN}`)
    .eq("status", "needs_input").lt("updated_at", iso(now - REMINDER_AFTER_MS)).gt("created_at", iso(now - REMINDER_MAX_MISSION_AGE_MS))
    .order("updated_at", { ascending: false }).limit(REMINDER_MAX_CANDIDATES);
  if (read?.error || !Array.isArray(read?.data)) { skip("read_failed"); return out; }
  const candidates = (read.data as ReminderMission[]).filter((m) => m?.id && m?.user_id);
  out.candidates = candidates.length;
  if (!candidates.length) return out;

  // what was already sent: the once-per-chat claims and the one-a-day-per-customer cap; an unreadable answer sends NOTHING
  const users = [...new Set(candidates.map((m) => m.user_id))];
  const past = await client.from("notifications").select("id,user_id,created_at").in("user_id", users).like("id", REMINDER_ID_LIKE).limit(1000);
  if (past?.error || !Array.isArray(past?.data)) { skip("read_failed"); return out; }
  const claimed = new Set<string>(past.data.map((r: any) => String(r.id)));
  const today = new Set<string>(past.data.filter((r: any) => ms(r.created_at) > now - 24 * 3600_000).map((r: any) => String(r.user_id)));

  for (const m of candidates) {
    if (out.sent + out.would_send >= REMINDER_MAX_PER_RUN) { skip("per_run_cap"); break; }
    try {
      if (today.has(m.user_id)) { skip("daily_cap"); continue; }
      if (!abandonedBeforePrice({ now, mission: m, lastMessageAt: iso(0), chatHasPrice: false })) { skip("not_abandoned"); continue; }
      // the chat of this mission (the assistant card keeps the mission id in `messages.plan.agentMissionId`)
      const own = await client.from("messages").select("conversation_id").eq("user_id", m.user_id).eq("plan->>agentMissionId", m.id).limit(1);
      const conversationId = Array.isArray(own?.data) && own.data[0]?.conversation_id ? String(own.data[0].conversation_id) : "";
      if (!conversationId || !CHAT_ID_RE.test(conversationId)) { skip("no_chat"); continue; }
      if (claimed.has(reminderNoticeId(conversationId))) { skip("already_reminded"); continue; }
      const last = await client.from("messages").select("created_at").eq("conversation_id", conversationId).order("created_at", { ascending: false }).limit(1);
      const quoted = await client.from("messages").select("id").eq("conversation_id", conversationId).not("quote", "is", null).limit(1);
      const cards = await client.from("messages").select("mission:plan->>agentMissionId").eq("conversation_id", conversationId).not("plan->>agentMissionId", "is", null).limit(50);
      if (last?.error || quoted?.error || cards?.error || !Array.isArray(last?.data) || !Array.isArray(quoted?.data) || !Array.isArray(cards?.data)) { skip("read_failed"); continue; }
      const ids = [...new Set<string>(cards.data.map((r: any) => String(r?.mission ?? "")).filter(Boolean))];
      let priced = quoted.data.length > 0;
      if (!priced && ids.length) {
        const others = await client.from(MISSION_TABLE).select("id,status,job_id,stages:plan_public->stages").in("id", ids).limit(50);
        if (others?.error || !Array.isArray(others?.data)) { skip("read_failed"); continue; }
        priced = others.data.some((o: any) => hasPlanStages({ stages: o?.stages }) || o?.job_id || PRICED_STATUSES.includes(String(o?.status)));
      }
      if (!abandonedBeforePrice({ now, mission: m, lastMessageAt: last.data[0]?.created_at ?? null, chatHasPrice: priced })) { skip(priced ? "has_price" : "not_abandoned"); continue; }
      const got = await client.auth?.admin?.getUserById?.(m.user_id);
      const recipient = reminderRecipient(got?.data?.user, now);
      if (!recipient) { skip("user_not_eligible"); continue; }
      if (mode === "dry_run") { out.would_send += 1; today.add(m.user_id); continue; }
      const path = `/dashboard/chat?c=${encodeURIComponent(conversationId)}`;
      // the claim comes FIRST (the primary key refuses a second one: once per chat for ever, even for two runs at the same moment); a lost e-mail is never retried
      const claim = await insertJobNotice(client, m.user_id, { id: reminderNoticeId(conversationId), title: REMINDER_COPY.title, body: REMINDER_COPY.lead, link: path }, () => new Date(now));
      if (!claim) { skip("claim_failed"); continue; }
      today.add(m.user_id);
      const sent = await send("job-update", recipient.email, {
        Name: recipient.name, Subject: REMINDER_COPY.title, Preheader: REMINDER_COPY.preheader, Heading: REMINDER_COPY.title, Lead: REMINDER_COPY.lead,
        DetailOne: REMINDER_COPY.detail, DetailTwo: "", ButtonLabel: REMINDER_COPY.button, JobURL: `${site}${path}`,
      }, `chat-reminder:${conversationId}`);
      if (sent?.ok) out.sent += 1; else skip("email_failed");
    } catch {
      skip("error");
    }
  }
  return out;
}

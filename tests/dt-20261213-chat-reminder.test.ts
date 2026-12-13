import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";

const mailbox: Array<{ template: string; to: string; vars: Record<string, string>; key?: string }> = [];
let sendResult: { ok: boolean; reason?: string } = { ok: true };
vi.mock("../src/lib/server/sendPlatformEmail", async (original) => ({
  ...(await original<any>()),
  sendPlatformEmail: vi.fn(async (template: string, to: string, vars: Record<string, string>, key?: string) => { mailbox.push({ template, to, vars, key }); return sendResult; }),
}));

import {
  CHAT_ID_RE, REMINDER_AFTER_MS, REMINDER_COPY, REMINDER_MAX_MISSION_AGE_MS, REMINDER_MAX_PER_RUN, abandonedBeforePrice, chatReminderModeOf, reminderNoticeId, reminderRecipient, runChatReminders,
} from "../src/lib/server/chatReminder";
import { checkCustomerText } from "../src/lib/agentMission/text";

/**
 * DT-20261213-trial-points part D (D-0600): ONE friendly reminder, a day later, for a chat the customer left before any price; it opens THAT chat.
 * The fake keeps rows of missions, messages, notifications and users and answers the exact requests the sweep makes.
 */
const H = 3_600_000;
const NOW = Date.parse("2026-12-13T12:00:00Z");
const ago = (h: number) => new Date(NOW - h * H).toISOString();

interface World { missions: any[]; messages: any[]; users: Record<string, any>; notifications: Map<string, any>; failRead?: string }
const get = (row: any, col: string): any => (col === "plan->>agentMissionId" ? row.plan?.agentMissionId ?? null : row[col] ?? null);

function fakeDb(w: World) {
  const requests: string[] = [];
  const client: any = {
    requests,
    auth: { admin: { getUserById: async (id: string) => ({ data: { user: w.users[id] ?? null }, error: null }) } },
    from(table: string) {
      const f: Array<(r: any) => boolean> = [];
      let cols = ""; let order: [string, boolean] | null = null; let max = 1000;
      const q: any = {};
      q.select = (c: string) => { cols = c; return q; };
      q.eq = (c: string, v: unknown) => { f.push((r) => get(r, c) === v); return q; };
      q.lt = (c: string, v: string) => { f.push((r) => Date.parse(get(r, c)) < Date.parse(v)); return q; };
      q.gt = (c: string, v: string) => { f.push((r) => Date.parse(get(r, c)) > Date.parse(v)); return q; };
      q.in = (c: string, vals: unknown[]) => { f.push((r) => vals.includes(get(r, c))); return q; };
      q.like = (c: string, p: string) => { const re = new RegExp("^" + p.replace(/\\_/g, "_").replace(/%/g, ".*") + "$"); f.push((r) => re.test(String(get(r, c)))); return q; };
      q.not = (c: string, op: string, v: unknown) => { if (op === "is" && v === null) f.push((r) => get(r, c) !== null); return q; };
      q.order = (c: string, o: { ascending: boolean }) => { order = [c, o.ascending]; return q; };
      q.limit = (n: number) => { max = n; return q; };
      q.then = (resolve: any) => {
        requests.push(`${table}:select`);
        if (w.failRead === table) return resolve({ data: null, error: { message: "boom" } });
        const rows: any[] = table === "notifications" ? [...w.notifications.values()] : (w as any)[table];
        let out = rows.filter((r) => f.every((p) => p(r)));
        if (order) { const [c, asc] = order; out = [...out].sort((a, b) => (Date.parse(get(a, c)) - Date.parse(get(b, c))) * (asc ? 1 : -1)); }
        out = out.slice(0, max).map((r) => {
          if (cols.includes("mission:plan->>agentMissionId")) return { mission: get(r, "plan->>agentMissionId") };
          if (table === "messages" && cols === "conversation_id") return { conversation_id: r.conversation_id };
          if (table === "messages" && cols === "created_at") return { created_at: r.created_at };
          if (table === "messages") return { id: r.id };
          if (table === "notifications") return { id: r.id, user_id: r.user_id, created_at: r.created_at };
          return r;
        });
        return resolve({ data: out, error: null });
      };
      q.insert = async (row: any) => {
        requests.push(`${table}:insert`);
        if (table !== "notifications") return { error: null };
        if (w.notifications.has(row.id)) return { error: { code: "23505" } };
        w.notifications.set(row.id, row);
        return { error: null };
      };
      return q;
    },
  };
  return client;
}

const mission = (o: Record<string, unknown> = {}) => ({ id: "m1", user_id: "u1", status: "needs_input", job_id: null, created_at: ago(30), updated_at: ago(26), stages: null, addon: null, ...o });
const msg = (o: Record<string, unknown> = {}) => ({ id: `x${Math.random()}`, conversation_id: "cnv_1", user_id: "u1", created_at: ago(26), plan: null, quote: null, ...o });
const user = (o: Record<string, unknown> = {}) => ({ id: "u1", email: "a@example.com", email_confirmed_at: ago(900), user_metadata: { full_name: "سلمى" }, ...o });
const world = (o: Partial<World> = {}): World => ({
  missions: [mission()], messages: [msg(), msg({ plan: { agentMissionId: "m1" }, created_at: ago(26) })], users: { u1: user() }, notifications: new Map(), ...o,
});
const run = (w: World, mode: "live" | "dry_run" | "off" = "live", now = NOW) => { mailbox.length = 0; return runChatReminders(fakeDb(w), { now, mode, siteUrl: "https://diger.tech" }); };

describe("the rule: a chat left before a price (stored state, never words)", () => {
  const base = { now: NOW, lastMessageAt: ago(26), chatHasPrice: false };
  it("an unanswered question, 26 hours quiet, no job, no stages: yes", () => {
    expect(abandonedBeforePrice({ ...base, mission: mission() })).toBe(true);
  });
  it("counter-cases: every other state is no", () => {
    for (const m of [mission({ status: "plan_ready" }), mission({ status: "completed" }), mission({ status: "cancelled" }), mission({ status: "failed" }), mission({ status: "executing" }), mission({ job_id: "j1" }), mission({ stages: [{ n: 1 }] }), mission({ addon: { of: "m0" } })])
      expect(abandonedBeforePrice({ ...base, mission: m })).toBe(false);
    expect(abandonedBeforePrice({ ...base, mission: mission(), chatHasPrice: true })).toBe(false);
  });
  it("the day is exact: 23 h 59 m quiet no, exactly 24 h yes; a newer message wins over the mission's own update", () => {
    expect(abandonedBeforePrice({ ...base, mission: mission({ updated_at: new Date(NOW - REMINDER_AFTER_MS + 60_000).toISOString() }), lastMessageAt: null })).toBe(false);
    expect(abandonedBeforePrice({ ...base, mission: mission({ updated_at: new Date(NOW - REMINDER_AFTER_MS).toISOString() }), lastMessageAt: null })).toBe(true);
    expect(abandonedBeforePrice({ ...base, mission: mission(), lastMessageAt: ago(2) })).toBe(false);
  });
  it("a request that is about to expire is left alone (the link must open a live plan); missing or broken dates never send", () => {
    expect(abandonedBeforePrice({ ...base, mission: mission({ created_at: new Date(NOW - REMINDER_MAX_MISSION_AGE_MS - 60_000).toISOString() }) })).toBe(false);
    expect(abandonedBeforePrice({ ...base, mission: mission({ created_at: new Date(NOW - REMINDER_MAX_MISSION_AGE_MS).toISOString() }) })).toBe(true);
    expect(abandonedBeforePrice({ ...base, mission: mission({ created_at: null }) })).toBe(false);
    expect(abandonedBeforePrice({ ...base, mission: mission({ updated_at: "soon" }), lastMessageAt: null })).toBe(false);
  });
});

describe("the sweep (must-pass 1 to 7)", () => {
  it("1. no price, 24 h idle: exactly one e-mail, one in-app notice, the link opens THAT chat (7)", async () => {
    const w = world();
    const r = await run(w);
    expect(r).toMatchObject({ mode: "live", candidates: 1, sent: 1 });
    expect(mailbox).toHaveLength(1);
    expect(mailbox[0]).toMatchObject({ template: "job-update", to: "a@example.com", key: "chat-reminder:cnv_1" });
    expect(mailbox[0].vars.JobURL).toBe("https://diger.tech/dashboard/chat?c=cnv_1");
    expect([...w.notifications.keys()]).toEqual([reminderNoticeId("cnv_1")]);
    expect(w.notifications.get(reminderNoticeId("cnv_1"))).toMatchObject({ user_id: "u1", link: "/dashboard/chat?c=cnv_1", read: false });
  });

  it("2. a second (and third) run sends nothing more, even a day later", async () => {
    const w = world();
    await run(w);
    const again = await run(w);
    expect(mailbox).toHaveLength(0);
    expect(again.skipped).toMatchObject({ daily_cap: 1 });
    const later = await run(w, "live", NOW + 25 * H);
    expect(later.skipped).toMatchObject({ already_reminded: 1 });
    expect(mailbox).toHaveLength(0);
    expect(w.notifications.size).toBe(1);
  });

  it("2b. a claim that already exists (a run at the same moment) stops the second send", async () => {
    const w = world();
    const db = fakeDb(w);
    const [a, b] = await Promise.all([runChatReminders(db, { now: NOW, mode: "live" }), runChatReminders(db, { now: NOW, mode: "live" })]);
    expect(a.sent + b.sent).toBe(1);
    expect(mailbox).toHaveLength(1);
  });

  it("3. a chat that reached a price is never reminded: stages, a job, a priced status, or an old-style quote", async () => {
    for (const price of [
      { other: mission({ id: "m0", status: "plan_ready", created_at: ago(40), updated_at: ago(40) }) },
      { other: mission({ id: "m0", status: "completed", job_id: "j0", created_at: ago(40), updated_at: ago(40) }) },
      { other: mission({ id: "m0", status: "cancelled", stages: [{ n: 1 }], created_at: ago(40), updated_at: ago(40) }) },
      { quote: true },
    ]) {
      const w = world();
      if ("other" in price) { w.missions.push(price.other); w.messages.push(msg({ plan: { agentMissionId: "m0" }, created_at: ago(40) })); }
      else w.messages.push(msg({ quote: { points: 10 }, created_at: ago(40) }));
      const r = await run(w);
      expect(mailbox).toHaveLength(0);
      expect(r.skipped).toMatchObject({ has_price: 1 });
      expect(w.notifications.size).toBe(0);
    }
  });

  it("3b. a mission that itself shows a plan or a job is never a candidate", async () => {
    for (const m of [mission({ status: "plan_ready" }), mission({ job_id: "j1" }), mission({ stages: [{ n: 1 }] }), mission({ addon: { of: "m0" } })]) {
      const w = world({ missions: [m] });
      await run(w);
      expect(mailbox).toHaveLength(0);
    }
  });

  it("4. the customer came back in the last 24 h (a message or a mission update): no reminder", async () => {
    const w = world();
    w.messages.push(msg({ created_at: ago(3) }));
    await run(w);
    expect(mailbox).toHaveLength(0);
    const w2 = world({ missions: [mission({ updated_at: ago(3) })] });
    expect((await run(w2)).candidates).toBe(0);
    expect(mailbox).toHaveLength(0);
  });

  it("5. an unconfirmed address, a guest, a missing address, a missing user, or the reminder switch off: no e-mail and no claim", async () => {
    for (const u of [user({ email_confirmed_at: null }), user({ user_metadata: { is_guest: true } }), user({ email: null }), user({ user_metadata: { email_verified: true }, email_confirmed_at: null }), user({ user_metadata: { prefs: { notif: { reminder: false } } } }), null]) {
      const w = world({ users: { u1: u } });
      const r = await run(w);
      expect(mailbox).toHaveLength(0);
      expect(r.skipped).toMatchObject({ user_not_eligible: 1 });
      expect(w.notifications.size).toBe(0);
    }
  });

  it("5c. a banned account (suspension or deletion grace: banned_until in the future) gets no e-mail and no claim; a ban that ended does", async () => {
    const w = world({ users: { u1: user({ banned_until: new Date(NOW + 24 * H).toISOString() }) } });
    const r = await run(w);
    expect(mailbox).toHaveLength(0);
    expect(r.skipped).toMatchObject({ user_not_eligible: 1 });
    expect(w.notifications.size).toBe(0);
    const w2 = world({ users: { u1: user({ banned_until: new Date(NOW - 24 * H).toISOString() }) } });
    expect((await run(w2)).sent).toBe(1);
    expect(mailbox).toHaveLength(1);
    expect(reminderRecipient(user({ banned_until: new Date(NOW + 24 * H).toISOString() }), NOW)).toBeNull();
    expect(reminderRecipient(user({ banned_until: new Date(NOW - 24 * H).toISOString() }), NOW)).not.toBeNull();
    expect(reminderRecipient(user({ banned_until: null }), NOW)).not.toBeNull();
  });

  it("5d. the sweep judges the ban by its own `now`, not the machine clock", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(NOW - 400 * 24 * H); // the machine clock is far before the sweep's now: a ban that ended at NOW - 24 h looks "future" to it
      const w = world({ users: { u1: user({ banned_until: new Date(NOW - 24 * H).toISOString() }) } });
      expect((await run(w)).sent).toBe(1);
    } finally { vi.useRealTimers(); }
  });

  it("5b. the other switches do not matter: «done» off still gets the reminder; the default (no prefs) gets it", async () => {
    expect(reminderRecipient(user({ user_metadata: { prefs: { notif: { done: false } } } }))).not.toBeNull();
    expect(reminderRecipient(user({ user_metadata: {} }))).not.toBeNull();
    expect(reminderRecipient(user({ user_metadata: { prefs: { notif: { reminder: true } } } }))).not.toBeNull();
  });

  it("6. several abandoned chats of one customer: one reminder per chat, but at most one e-mail a day; the next day the next chat", async () => {
    const w = world();
    w.missions.push(mission({ id: "m2", updated_at: ago(28), created_at: ago(40) }));
    w.messages.push(msg({ conversation_id: "cnv_2", plan: { agentMissionId: "m2" }, created_at: ago(28) }));
    const first = await run(w);
    expect(mailbox).toHaveLength(1);
    expect(first.skipped).toMatchObject({ daily_cap: 1 });
    expect(mailbox[0].vars.JobURL).toBe("https://diger.tech/dashboard/chat?c=cnv_1");
    await run(w, "live", NOW + 25 * H);
    expect(mailbox.map((m) => m.vars.JobURL)).toEqual(["https://diger.tech/dashboard/chat?c=cnv_2"]);
    await run(w, "live", NOW + 50 * H);
    expect(mailbox).toHaveLength(0);
    expect(w.notifications.size).toBe(2);
  });

  it("6b. two customers are independent", async () => {
    const w = world();
    w.missions.push(mission({ id: "m2", user_id: "u2" }));
    w.messages.push(msg({ conversation_id: "cnv_2", user_id: "u2", plan: { agentMissionId: "m2" } }));
    w.users.u2 = user({ id: "u2", email: "b@example.com" });
    await run(w);
    expect(mailbox.map((m) => m.to).sort()).toEqual(["a@example.com", "b@example.com"]);
  });

  it("7. a conversation id the chat page would refuse is never mailed", async () => {
    expect(CHAT_ID_RE.test("cnv_1")).toBe(true);
    expect(CHAT_ID_RE.test("a/b")).toBe(false);
    const w = world({ messages: [msg({ conversation_id: "../x?y=1", plan: { agentMissionId: "m1" } })] });
    const r = await run(w);
    expect(mailbox).toHaveLength(0);
    expect(r.skipped).toMatchObject({ no_chat: 1 });
  });

  it("a mission with no chat row at all (never shown in a chat) is skipped", async () => {
    const r = await run(world({ messages: [] }));
    expect(mailbox).toHaveLength(0);
    expect(r.skipped).toMatchObject({ no_chat: 1 });
  });

  it("mode off sends and reads nothing; dry_run counts and claims nothing; anything but the exact word is off", async () => {
    const w = world();
    const db = fakeDb(w);
    expect(await runChatReminders(db, { now: NOW, mode: "off" })).toMatchObject({ candidates: 0, sent: 0 });
    expect(db.requests).toEqual([]);
    const dry = await run(w, "dry_run");
    expect(dry).toMatchObject({ would_send: 1, sent: 0 });
    expect(mailbox).toHaveLength(0);
    expect(w.notifications.size).toBe(0);
    // exact words only: no trim, no lower-case
    for (const raw of [undefined, null, "", "on", "true", "1", "LIVE", "Live", " live ", "live ", "LIVE ", "livee", " dry_run", "dry_run ", "DRY_RUN", "Dry_Run"]) expect(chatReminderModeOf(raw as any)).toBe("off");
    expect(chatReminderModeOf("dry_run")).toBe("dry_run");
    expect(chatReminderModeOf("live")).toBe("live");
  });

  it("a read that fails sends nothing (never a guess): the sent list, the chat checks, the candidates", async () => {
    for (const failRead of ["notifications", "missions", "messages"]) {
      const w = world({ failRead });
      const r = await run(w);
      expect(mailbox).toHaveLength(0);
      expect(r.sent).toBe(0);
      expect(w.notifications.size).toBe(0);
    }
  });

  it("an e-mail that fails is not sent again on the next run (at most once); the in-app notice stays", async () => {
    const w = world();
    sendResult = { ok: false, reason: "provider_error" };
    const r = await run(w);
    sendResult = { ok: true };
    expect(r).toMatchObject({ sent: 0, skipped: { email_failed: 1 } });
    await run(w, "live", NOW + 2 * H);
    expect(mailbox).toHaveLength(0);
    expect(w.notifications.size).toBe(1);
  });

  it("a run is bounded: at most REMINDER_MAX_PER_RUN reminders, and the result carries counts only (no address, id or name)", async () => {
    const w = world({ missions: [], messages: [], users: {} });
    for (let i = 0; i < 25; i += 1) {
      w.missions.push(mission({ id: `m${i}`, user_id: `u${i}` }));
      w.messages.push(msg({ conversation_id: `cnv_${i}`, user_id: `u${i}`, plan: { agentMissionId: `m${i}` } }));
      w.users[`u${i}`] = user({ id: `u${i}`, email: `p${i}@example.com` });
    }
    const r = await run(w);
    expect(r.sent).toBe(REMINDER_MAX_PER_RUN);
    expect(mailbox).toHaveLength(REMINDER_MAX_PER_RUN);
    const text = JSON.stringify(r);
    expect(text).not.toMatch(/example\.com|cnv_|m\d|u\d|سلمى/);
  });
});

describe("the words, the route and the footprint", () => {
  it("the Arabic copy passes the customer-text check: Arabic, no provider, no dollar, no id; and promises only what is true", () => {
    for (const [k, v] of Object.entries(REMINDER_COPY)) {
      const c = checkCustomerText(v, { maxChars: 160 });
      expect({ k, issues: c.issues }).toEqual({ k, issues: [] });
    }
    expect(REMINDER_COPY.detail).toMatch(/مفيش حاجة اتخصمت/);
    expect(REMINDER_COPY.preheader).toBe("سؤال واحد بسيط ونكمّل من مكان ما وقفت.");
  });

  it("the e-mail carries only the template words and the one link; no mission id or e-mail address in the text", async () => {
    await run(world());
    const body = JSON.stringify(mailbox[0].vars);
    expect(body).not.toMatch(/m1|a@example\.com/);
    expect(Object.keys(mailbox[0].vars).sort()).toEqual(["Name", "Subject", "Preheader", "Heading", "Lead", "DetailOne", "DetailTwo", "ButtonLabel", "JobURL"].sort());
  });

  it("the route is guarded by the cron secret, defaults off, and logs one fixed string at most", () => {
    const src = readFileSync("src/app/api/cron/chat-reminder/route.ts", "utf8");
    expect(src).toMatch(/verifyCronSecret\(req\)/);
    expect(src).toMatch(/CHAT_REMINDER_MODE/);
    expect(src.match(/console\./g) ?? []).toHaveLength(1);
    expect(src).toMatch(/console\.error\("\[chat-reminder\] failed"\)/);
    const lib = readFileSync("src/lib/server/chatReminder.ts", "utf8");
    expect(lib).not.toMatch(/console\./);
  });

  it("the reminder touches no money: the sweep never reads or writes a wallet, a ledger, a hold or a job", () => {
    const lib = readFileSync("src/lib/server/chatReminder.ts", "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    expect(lib).not.toMatch(/\.rpc\(|wallet|ledger|reserve|refund|points_|\.from\("jobs"\)|\.update\(|\.delete\(/i);
  });

  it("the settings page has the reminder switch, on by default", () => {
    const src = readFileSync("src/app/dashboard/settings/page.tsx", "utf8");
    expect(src).toMatch(/\["reminder", "تذكير بطلب لم يكتمل"/);
    expect(src).toMatch(/reminder: true/);
    expect(checkCustomerText("تذكير بطلب لم يكتمل").issues).toEqual([]);
  });
});

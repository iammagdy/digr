import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeSupabase } from "./helpers/fakeSupabase";

/**
 * DT-20261214-welcome-grant-admin / W1: the READ-ONLY welcome-grant tab (list + cards + drawer). The real admin check runs; only the server client is faked.
 * Must-pass: non-admin 403 · no full e-mail address in any answer · every card's number is its filter's table total · a paying account is `not_eligible:paying` · nothing is written.
 */
const NOW = Date.parse("2026-12-14T12:00:00Z");
const HOUR = 3_600_000;
const DAY = 86_400_000;
const at = (msAgo: number) => new Date(NOW - msAgo).toISOString();
const FROM = at(30 * DAY);
const ADMIN = { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", email: "boss@admin.test", app_metadata: { role: "admin" }, user_metadata: {} };
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const state = vi.hoisted(() => ({ user: null as any, db: null as any, created: 0 }));
vi.mock("../src/lib/supabase/server", () => ({
  createServerSideClient: vi.fn(async () => ({ auth: { getUser: vi.fn(async () => ({ data: { user: state.user }, error: null })) } })),
  createAdminClient: vi.fn(() => { state.created += 1; return state.db; }),
}));

import { GET as LIST } from "../src/app/api/admin/welcome-grants/route";
import { GET as DRAWER } from "../src/app/api/admin/welcome-grants/[id]/route";
import { GRANT_SCAN_CAP, capReset, classifyGrant, maskEmail, parseGrantFilter, readAccounts, scrubEmails } from "../src/lib/server/welcomeGrants";

type Acc = { id: string; email: string; created_at: string; email_confirmed_at: string | null; banned_until: string | null };
const acc = (n: number, email: string, over: Partial<Acc> = {}): Acc => ({ id: id(n), email, created_at: at(2 * HOUR), email_confirmed_at: at(HOUR), banned_until: null, ...over });

const U = {
  granted: acc(1, "sara.hassan@gmail.com", { created_at: at(5 * HOUR) }),      // granted today by the verify step, then a request and a top-up
  backfill: acc(2, "omar.backfill@gmail.com", { created_at: at(40 * DAY) }),    // granted today by the backfill: shown, but not counted in the cap
  paying: acc(3, "mona.payer@gmail.com", { created_at: at(3 * DAY) }),          // a ledger top-up, no claim
  pendingTopup: acc(4, "ali.pendingtopup@gmail.com", { created_at: at(18 * HOUR) }), // only a PENDING top-up: not paying; signed up YESTERDAY (UTC) 18 h ago: not «today»
  guest: acc(5, "guest_0123456789abcdef0123456789abcdef@diger.tech", { created_at: at(HOUR) }),
  before: acc(6, "hany.old@gmail.com", { created_at: at(90 * DAY) }),
  pending: acc(7, "nour.new@gmail.com", { created_at: at(HOUR) }),
  capped: acc(8, "kareem.capped@gmail.com", { created_at: at(3 * HOUR) }),
  disposable: acc(9, "temp.person@mailinator.test", { created_at: at(4 * HOUR) }),
  unconfirmed: acc(10, "lina.unconfirmed@gmail.com", { created_at: at(HOUR), email_confirmed_at: null }),
  suspended: acc(11, "adel.banned@gmail.com", { created_at: at(2 * HOUR), banned_until: new Date(NOW + DAY).toISOString() }),
  claimRefused: acc(12, "rana.refused@gmail.com", { created_at: at(2 * DAY) }),  // a granted=false claim (the SQL refused: paid account)
  yesterday: acc(13, "yara.yesterday@gmail.com", { created_at: at(2 * DAY) }),
};
const ALL = Object.values(U);

function world(over: { ledger?: any[]; accounts?: Acc[]; cap?: number; enabled?: boolean; extraClaims?: any[] } = {}) {
  const ledger = over.ledger ?? [
    { id: `signup_${U.granted.id}`, user_id: U.granted.id, delta: 300, type: "grant", note: "نقاط التجربة المجانية", created_at: at(3 * HOUR) },
    { id: "led_topup_1", user_id: U.granted.id, delta: 100, type: "topup", note: "شحن من sara.hassan@gmail.com", created_at: at(HOUR) },
    { id: "led_spend_1", user_id: U.granted.id, delta: -50, type: "charge", note: "مهمة", created_at: at(2 * HOUR) },
    { id: `signup_${U.backfill.id}`, user_id: U.backfill.id, delta: 300, type: "grant", note: "نقاط التجربة المجانية", created_at: at(2 * HOUR) },
    { id: "led_topup_2", user_id: U.paying.id, delta: 200, type: "topup", note: null, created_at: at(10 * DAY) },
    { id: `signup_${U.yesterday.id}`, user_id: U.yesterday.id, delta: 300, type: "grant", note: "نقاط التجربة المجانية", created_at: at(DAY + HOUR) },
    { id: "led_topup_3", user_id: U.yesterday.id, delta: 80, type: "topup", note: null, created_at: at(5 * DAY) }, // a top-up BEFORE the grant is not «شحن بعد المنحة»
  ];
  const accounts = over.accounts ?? ALL;
  const base = fakeSupabase({ tables: {
    profiles: [], admin_audit_log: [],
    signup_bonus_claims: [
      { email_key: "k1", user_id: U.granted.id, granted: true, source: "verify", created_at: at(3 * HOUR) },
      { email_key: "k2", user_id: U.backfill.id, granted: true, source: "backfill", created_at: at(2 * HOUR) },
      { email_key: "k3", user_id: U.claimRefused.id, granted: false, source: "sweep", created_at: at(DAY) },
      { email_key: "k4", user_id: U.yesterday.id, granted: true, source: "dashboard", created_at: at(DAY + HOUR) },
      ...(over.extraClaims ?? []),
    ],
    signup_bonus_events: [
      { id: 1, user_id: U.capped.id, reason: "daily_cap", source: "trigger", detail: null, created_at: at(HOUR) },
      { id: 2, user_id: U.capped.id, reason: "daily_cap_warn", source: "trigger", detail: "5/10", created_at: at(HOUR) },
      { id: 3, user_id: U.granted.id, reason: "daily_cap", source: "trigger", detail: "retry for sara.hassan@gmail.com", created_at: at(4 * HOUR) },
    ],
    credit_ledger: ledger,
    topups: [
      { id: "t1", user_id: U.pendingTopup.id, status: "pending", created_at: at(DAY) },
      { id: "t2", user_id: U.paying.id, status: "approved", created_at: at(10 * DAY) },
    ],
    missions: [
      { id: "m1", user_id: U.granted.id, created_at: at(2 * HOUR), status: "completed" },
      { id: "m_old", user_id: U.granted.id, created_at: at(10 * DAY), status: "completed" },                          // before the grant: not «first request after the grant»
      { id: "m_addon", user_id: U.yesterday.id, created_at: at(HOUR), addon: { v: 1 } },                              // an add-on row is not a request
    ],
    disposable_email_domains: [{ domain: "mailinator.test" }],
    settings_private: [
      { key: "signup_bonus_enabled", value: over.enabled ?? true }, { key: "signup_bonus_points", value: 300 }, { key: "signup_bonus_daily_cap", value: over.cap ?? 10 },
      { key: "signup_bonus_from", value: FROM }, { key: "trial_limits", value: { mode: "enforce" } },
    ],
  } });
  const db = {
    ...base,
    auth: { admin: {
      listUsers: async ({ page = 1, perPage = 50 }: { page?: number; perPage?: number } = {}) => ({ data: { users: accounts.slice((page - 1) * perPage, page * perPage) }, error: null }),
      getUserById: async (uid: string) => { const u = accounts.find((a) => a.id === uid); return u ? { data: { user: u }, error: null } : { data: { user: null }, error: { message: "not found" } }; },
    } },
  };
  state.db = db;
  return db;
}

const req = (qs = "") => new NextRequest(`http://localhost/api/admin/welcome-grants${qs ? `?${qs}` : ""}`);
const list = async (qs = "") => { const r = await LIST(req(qs)); return { status: r.status, body: await r.json(), text: "" }; };
const drawer = async (uid: string) => { const r = await DRAWER(req(), { params: Promise.resolve({ id: uid }) }); return { status: r.status, body: await r.json() }; };
const rowOf = (body: any, u: Acc) => body.rows.find((r: any) => r.id === u.id);

beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"], now: NOW }); state.user = ADMIN; state.created = 0; world(); });
afterEach(() => { vi.useRealTimers(); });

describe("W1: who may call it", () => {
  it("answers 403 to a signed-in non-admin and 401 to nobody, and reads nothing", async () => {
    state.user = { ...ADMIN, app_metadata: { role: "user" } };
    expect((await LIST(req())).status).toBe(403);
    expect((await DRAWER(req(), { params: Promise.resolve({ id: U.granted.id }) })).status).toBe(403);
    state.user = null;
    expect((await LIST(req())).status).toBe(401);
    expect(state.db.writes).toEqual([]);
  });
});

describe("W1: the status of every account (one status each)", () => {
  it("names each account by the first rule that applies, a paying account is not_eligible:paying", async () => {
    const { body } = await list("pageSize=50");
    const key = (u: Acc) => rowOf(body, u).statusKey;
    expect(key(U.granted)).toBe("granted");               // granted wins even though the account later paid
    expect(key(U.backfill)).toBe("granted");
    expect(key(U.yesterday)).toBe("granted");
    expect(key(U.paying)).toBe("not_eligible:paying");
    expect(key(U.claimRefused)).toBe("not_eligible:paying"); // the SQL's own «paid account» refusal
    expect(key(U.pendingTopup)).toBe("eligible_pending");   // counter-case: a PENDING top-up is not paying
    expect(key(U.guest)).toBe("not_eligible:guest_internal");
    expect(key(U.before)).toBe("not_eligible:before_from");
    expect(key(U.unconfirmed)).toBe("not_eligible:unconfirmed");
    expect(key(U.suspended)).toBe("not_eligible:suspended");
    expect(key(U.pending)).toBe("eligible_pending");
    expect(key(U.capped)).toBe("blocked:daily_cap");      // daily_cap_warn is not a block
    expect(key(U.disposable)).toBe("blocked:disposable_domain");
    expect(body.rows).toHaveLength(ALL.length);
    expect(body.chips).toEqual({ all: 13, granted: 3, eligible_pending: 2, blocked: 2, not_eligible: 6 });
  });
  it("shows the grant time, the source, the balance, the first request AFTER the grant and the top-up AFTER the grant", async () => {
    const { body } = await list("pageSize=50");
    const g = rowOf(body, U.granted);
    expect(g).toMatchObject({ grantedAt: at(3 * HOUR), source: "verify", sourceLabel: "auto", balance: 350, firstRequestAt: at(2 * HOUR), toppedUpAt: at(HOUR), confirmed: true });
    expect(rowOf(body, U.backfill)).toMatchObject({ sourceLabel: "bulk", firstRequestAt: null, toppedUpAt: null, balance: 300 });
    expect(rowOf(body, U.yesterday)).toMatchObject({ firstRequestAt: null, toppedUpAt: null, balance: 380 }); // its only mission row is an add-on; its top-up came before the grant
    expect(rowOf(body, U.pending)).toMatchObject({ grantedAt: null, balance: 0 });
  });
  it("classifyGrant keeps its order: granted > guest > paying > excluded > before_from > unconfirmed > suspended > block > pending", () => {
    const user = { id: "u", email: "x@gmail.com", createdAt: at(DAY), confirmed: true, suspended: false };
    const base = { user, events: [], paying: false, excluded: false, disposable: false, from: FROM };
    const k = (o: Partial<Parameters<typeof classifyGrant>[0]>) => classifyGrant({ ...base, ...o }).statusKey;
    expect(k({ claim: { user_id: "u", granted: true, source: "sweep", created_at: at(1) }, paying: true })).toBe("granted");
    expect(k({ user: { ...user, email: "guest_0123456789abcdef0123456789abcdef@diger.tech" }, paying: true })).toBe("not_eligible:guest_internal");
    expect(k({ paying: true, excluded: true })).toBe("not_eligible:paying");
    expect(k({ excluded: true, user: { ...user, createdAt: at(90 * DAY) } })).toBe("not_eligible:excluded");
    expect(k({ user: { ...user, createdAt: at(90 * DAY), confirmed: false } })).toBe("not_eligible:before_from");
    expect(k({ user: { ...user, confirmed: false, suspended: true } })).toBe("not_eligible:unconfirmed");
    expect(k({ user: { ...user, suspended: true }, disposable: true })).toBe("not_eligible:suspended");
    expect(k({ disposable: true, events: [{ user_id: "u", reason: "daily_cap", created_at: at(1) }] })).toBe("blocked:disposable_domain");
    expect(k({ events: [{ user_id: "u", reason: "disabled", created_at: at(5) }, { user_id: "u", reason: "grant_error", created_at: at(1) }] })).toBe("blocked:grant_error"); // the latest block
    expect(k({ events: [{ user_id: "u", reason: "daily_cap_warn", created_at: at(1) }] })).toBe("eligible_pending");
    expect(k({ from: null, user: { ...user, createdAt: at(900 * DAY) } })).toBe("not_eligible:no_start_date"); // CTO F1: no usable start date = nobody eligible
    expect(k({ from: null })).toBe("not_eligible:no_start_date");
    expect(k({ from: null, paying: true })).toBe("not_eligible:paying"); // the true status still wins over the missing setting
    expect(k({ from: null, claim: { user_id: "u", granted: true, source: "sweep", created_at: at(1) } })).toBe("granted");
  });
});

describe("W1: cards equal the table's filters", () => {
  const toQuery = (f: any) => new URLSearchParams(Object.entries({ status: f.group, reason: f.reason, range: f.range, dateBy: f.dateBy, from: f.from, to: f.to, firstRequest: f.firstRequest ? "1" : undefined, toppedUp: f.toppedUp ? "1" : undefined, counted: f.counted ? "1" : undefined }).filter(([, v]) => v !== undefined) as [string, string][]).toString();
  it("has the six cards with the expected numbers", async () => {
    const { body } = await list();
    const c = body.cards;
    expect(c.signupsToday.count).toBe(7);          // made since 00:00 UTC today: granted, guest, pending, capped, disposable, unconfirmed, suspended
    expect(c.grantsToday).toMatchObject({ count: 1, cap: 10 }); // the backfill grant is not counted; yesterday's is not today
    expect(c.eligibleNotGranted.count).toBe(2);
    expect(c.blocked.count).toBe(2);
    expect(c.blocked.byReason).toEqual({ daily_cap: 1, disposable_domain: 1 });
    expect(c.firstRequest.count).toBe(1);
    expect(c.toppedUp.count).toBe(1);
  });
  it("counts today's grants from the claims, so a claim of a deleted account still counts (the SQL's own count)", async () => {
    world({ extraClaims: [{ email_key: "k9", user_id: id(99), granted: true, source: "verify", created_at: at(HOUR) }] });
    const { body } = await list();
    expect(body.cards.grantsToday.count).toBe(2); // the verify grant + the deleted account's grant
    expect(body.cards.grantsToday.cap).toBe(10);
    expect(body.rows.some((r: any) => r.id === id(99))).toBe(false); // the account is gone: no row for it
  });
  it("each card's count is exactly the table total of that card's filter", async () => {
    const { body } = await list();
    for (const [name, card] of Object.entries<any>(body.cards)) {
      const r = await list(toQuery(card.filter));
      expect(r.body.total, name).toBe(card.count);
    }
  });
  it("the chips equal the table totals of the same chip (under the same search and range)", async () => {
    for (const qs of ["", "range=today", "q=gmail"]) {
      const { body } = await list(qs);
      for (const g of ["all", "granted", "eligible_pending", "blocked", "not_eligible"] as const) {
        const r = await list(`${qs}${qs ? "&" : ""}status=${g}`);
        expect(r.body.total, `${qs}|${g}`).toBe(body.chips[g]);
      }
    }
  });
  it("filters by a date range on the sign-up date or the grant date, and by reason", async () => {
    expect((await list("range=custom&from=2026-12-14&to=2026-12-14&dateBy=grant&status=granted")).body.total).toBe(2); // verify + backfill, both today (UTC)
    expect((await list("range=custom&from=2026-12-13&to=2026-12-13&dateBy=grant&status=granted")).body.total).toBe(1);
    expect((await list("range=7d")).body.total).toBe(11);
    expect((await list("status=blocked&reason=daily_cap")).body.total).toBe(1);
  });
  it("reads the cap and the switch from the settings, never a fixed 10", async () => {
    world({ cap: 25, enabled: false });
    const { body } = await list();
    expect(body.cards.grantsToday.cap).toBe(25);
    expect(body.settings).toMatchObject({ enabled: false, dailyCap: 25, points: 300, trialMode: "enforce", emailsMode: null });
    expect(body.failed).toEqual([]);
  });
  it("labels the cap's new day with Cairo's clock: 02:00 in winter, 03:00 in summer", () => {
    expect(capReset(NOW).cairoTime).toBe("02:00");
    expect(capReset(Date.parse("2026-07-14T12:00:00Z")).cairoTime).toBe("03:00");
  });
});

describe("W1: no full e-mail address ever leaves the server", () => {
  const emailLike = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
  const unmasked = (text: string) => (text.match(emailLike) ?? []).filter((m) => !/^.\*\*\*@/.test(m));
  it("the list (every status, every page, a search by the FULL address) holds only masked addresses and does not echo the search", async () => {
    const texts: string[] = [];
    for (const qs of ["pageSize=50", "status=granted", "status=blocked", "status=not_eligible", "page=2&pageSize=10", `q=${encodeURIComponent(U.granted.email)}`, "q=sara"]) {
      const r = await LIST(req(qs));
      texts.push(await r.text());
    }
    const joined = texts.join("\n");
    for (const u of ALL) expect(joined, u.email).not.toContain(u.email);
    expect(unmasked(joined)).toEqual([]);
    expect(joined).toContain("s***@gmail.com");
    const byAddress = JSON.parse(texts[5]);
    expect(byAddress.rows.map((r: any) => r.id)).toEqual([U.granted.id]);
    expect(texts[5]).not.toContain("sara.hassan");
  });
  it("the drawer of every account is masked too, and the e-mail text inside a ledger note or an event detail is removed", async () => {
    for (const u of ALL) {
      const r = await DRAWER(req(), { params: Promise.resolve({ id: u.id }) });
      const text = await r.text();
      expect(r.status).toBe(200);
      expect(text, u.email).not.toContain(u.email);
      expect(unmasked(text)).toEqual([]);
    }
    const g = (await drawer(U.granted.id)).body;
    expect(g.ledger.find((x: any) => x.id === "led_topup_1").note).toBe("شحن من ***");
    expect(g.events.find((x: any) => x.reason === "daily_cap").detail).toBe("retry for ***");
    expect(g.row.balance).toBe(350);
    expect(g.ledger.map((x: any) => x.id)).toContain(`signup_${U.granted.id}`);
  });
  it("maskEmail and scrubEmails on odd inputs", () => {
    expect(maskEmail("ahmed@gmail.com")).toBe("a***@gmail.com");
    expect(maskEmail("a@b.co")).toBe("a***@b.co");
    expect(maskEmail("name@x@y.com")).toBe("n***@y.com");
    for (const bad of ["", "no-at-sign", "@x.com", null, undefined, 42]) expect(maskEmail(bad as any)).toBe("***");
    expect(scrubEmails("from a.b+c@d-e.co.uk and x@y.io")).toBe("from *** and ***");
  });
});

describe("W1: the drawer", () => {
  it("answers 400 to a bad id and 404 to an unknown account, and lists the grant events", async () => {
    expect((await drawer("not-a-uuid")).status).toBe(400);
    expect((await drawer(id(999))).status).toBe(404);
    const c = (await drawer(U.capped.id)).body;
    expect(c.row.statusKey).toBe("blocked:daily_cap");
    expect(c.events).toHaveLength(2);
  });
});

describe("W1: the order of the rows", () => {
  it("sorts by sign-up date and then by id, so a page edge never skips or repeats a row", async () => {
    const same = at(HOUR);
    world({ accounts: [acc(23, "c@x.test", { created_at: same }), acc(21, "a@x.test", { created_at: same }), acc(22, "b@x.test", { created_at: same })] });
    const p1 = await list("pageSize=2");
    const p2 = await list("pageSize=2&page=2");
    const ids = [...p1.body.rows, ...p2.body.rows].map((r: any) => r.id);
    expect(ids).toEqual([id(21), id(22), id(23)]); // the same date → the id decides, not the read order
    expect(new Set(ids).size).toBe(3); // nothing repeated
    expect(p1.body.total).toBe(3);
  });
});

describe("W1: read only, bounded", () => {
  it("writes nothing and calls no rpc, over the list and every drawer", async () => {
    await list("pageSize=50");
    for (const u of ALL) await drawer(u.id);
    expect(state.db.writes).toEqual([]);
    expect(state.db.rpcCalls).toEqual([]);
  });
  it("reads the balances of the shown page only (not the whole ledger)", async () => {
    const reads: string[][] = [];
    const db = world();
    const from = db.from;
    db.from = (t: string) => { const b: any = from(t); if (t === "credit_ledger") { const inn = b.in; b.in = (c: string, v: any[]) => { if (c === "user_id") reads.push(v); return inn(c, v); }; } return b; };
    await list("pageSize=10");
    expect(reads.flat().length).toBeLessThanOrEqual(10);
  });
  it("flags a cut scan, clamps the page size, and ignores an unknown status", async () => {
    const many = Array.from({ length: 1000 }, (_, i) => ({ id: `u${i}`, email: `u${i}@x.test`, created_at: at(HOUR), email_confirmed_at: at(HOUR) }));
    const client = { auth: { admin: { listUsers: async () => ({ data: { users: many }, error: null }) } } };
    const out = await readAccounts(client, NOW, GRANT_SCAN_CAP);
    expect(out.scanLimited).toBe(true);
    expect(out.users).toHaveLength(GRANT_SCAN_CAP);
    expect(parseGrantFilter(new URLSearchParams("pageSize=9999&status=zzz&range=zzz")).pageSize).toBe(50);
    expect(parseGrantFilter(new URLSearchParams("status=zzz&range=zzz")).filter).toMatchObject({ group: "all", range: "all" });
  });
});

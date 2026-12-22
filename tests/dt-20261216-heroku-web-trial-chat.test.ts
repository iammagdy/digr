import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createMemoryDb, type MemoryDb } from "./helpers/memoryDb";
import { allowGuests } from "./helpers/guestRpc";
import { cleanMutants, loadMutant } from "./helpers/mutants";
import { readChatResponse } from "../src/lib/customerError";
import { TEMPORARY_FAILURE_NO_CHARGE_AR } from "../src/lib/customerError";
import { ChatHandler } from "../src/functions/shared/chatHandler";
import {
  KEEP_ALIVE_INTERVAL_MS, applyGuestCookie, responseStartLimitMs, withResponseStartKeepAlive,
} from "../src/lib/server/chatKeepAlive";

/**
 * DT-20261216-heroku-web-trial, C5 / cases 7, 8, 9. Heroku cuts a request with no first byte in 30 s (H12). With RESPONSE_START_LIMIT_MS set, the chat route answers
 * 200 at the limit and finishes the same JSON later. Fake model (the real handler on in-memory tables, delayed by fake timers), fake clock, no network, no money.
 */
const state = vi.hoisted(() => ({ user: null as any, db: null as any }));
vi.mock("../src/lib/supabase/server", () => ({
  createServerSideClient: vi.fn(async () => ({ auth: { getUser: vi.fn(async () => ({ data: { user: state.user }, error: null })), updateUser: vi.fn(async () => ({ data: { user: state.user }, error: null })) } })),
  createAdminClient: vi.fn(() => state.db),
}));
import { POST } from "../src/app/api/chat/route";
afterAll(cleanMutants);

const LIMIT = "20000";
const USER = { id: "u1", email: "a@example.com", email_confirmed_at: "2026-10-01T00:00:00Z", user_metadata: {} };
const MESSAGE = "هات ٣٠٠ تغريدة عن محمد صلاح بعد انتقاله لتركيا";

let db: MemoryDb;
let calls = 0;
let realHandle: (...a: any[]) => Promise<any>;
function turn(ms: number, outcome: "ok" | "fail") {
  calls = 0;
  vi.spyOn(ChatHandler.prototype, "handleUserMessage").mockImplementation(async function (this: any, ...a: any[]) {
    calls += 1;
    await new Promise((r) => setTimeout(r, ms));
    if (outcome === "fail") throw new Error("model down");
    return realHandle.apply(this, a);
  });
}
const request = (extra: Record<string, string> = {}, body: unknown = { message: MESSAGE }) =>
  new NextRequest("http://localhost/api/chat", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", ...extra } });

/** Runs the route on the fake clock. Records when the response object arrived, every chunk's time and the final text. */
async function run(opts: { post?: typeof POST; ms: number; outcome?: "ok" | "fail"; guest: boolean; limit?: string | null; body?: unknown; cancelAtMs?: number }) {
  if (opts.limit === null) vi.stubEnv("RESPONSE_START_LIMIT_MS", ""); else vi.stubEnv("RESPONSE_START_LIMIT_MS", opts.limit ?? LIMIT);
  state.user = opts.guest ? null : USER;
  turn(opts.ms, opts.outcome ?? "ok");
  const t0 = Date.now();
  let res: Response | undefined;
  const resP = (opts.post ?? POST)(request(opts.guest ? { "x-guest-mode": "true" } : {}, opts.body)).then((r) => { res = r; return r; });
  const arrivedAt = () => Date.now() - t0;
  let responseAt = -1;
  const chunks: Array<{ at: number; text: string }> = [];
  let finished = false;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  const dec = new TextDecoder();
  let cancelled = false;
  const pump = (async () => {
    await resP;
    responseAt = arrivedAt();
    reader = res!.body!.getReader();
    for (;;) {
      const r = await reader.read();
      if (r.done) break;
      chunks.push({ at: arrivedAt(), text: dec.decode(r.value) });
    }
    finished = true;
  })().catch(() => { finished = true; });
  while (!finished && Date.now() - t0 < 200_000) {
    await vi.advanceTimersByTimeAsync(500);
    if (opts.cancelAtMs !== undefined && !cancelled && reader && arrivedAt() >= opts.cancelAtMs) { cancelled = true; await reader.cancel(); finished = true; }
  }
  await vi.advanceTimersByTimeAsync(opts.ms + 100_000 > 0 ? 60_000 : 0); // let the (still running) turn end
  const text = chunks.map((c) => c.text).join("");
  const firstByteAt = chunks.length ? chunks[0].at : -1;
  const gaps = chunks.slice(1).map((c, i) => c.at - chunks[i].at);
  return { res: res!, responseAt, firstByteAt, gaps, text, chunks, finished };
}
const asResponse = (r: { res: Response; text: string }) => new Response(r.text, { status: r.res.status });
const storedUserMessages = () => db.rows("messages").filter((m: any) => m.role === "user").length;
const storedAssistantMessages = () => db.rows("messages").filter((m: any) => m.role === "assistant").length;

describe("chat reply start limit (RESPONSE_START_LIMIT_MS)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    db = allowGuests(createMemoryDb()); state.db = db;
    db.seed("profiles", [{ id: "u1", email: "a@example.com" }]);
    realHandle = ChatHandler.prototype.handleUserMessage as any;
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

  describe("case 7: fake model at 5 / 25 / 35 / 48 s, success, guest and signed in", () => {
    for (const guest of [true, false]) for (const sec of [5, 25, 35, 48]) {
      it(`${guest ? "guest" : "signed in"}, answer after ${sec} s, success: first byte before the limit, no gap over 12 s, one model run, one stored message, body parses`, async () => {
        const r = await run({ ms: sec * 1000, guest });
        expect(r.finished).toBe(true);
        expect(r.firstByteAt, "first byte").toBeLessThanOrEqual(20_000);
        expect(r.gaps.every((g) => g <= 12_000), `gaps ${r.gaps}`).toBe(true);
        expect(calls, "model runs").toBe(1);
        expect(storedUserMessages(), "stored user messages").toBe(1);
        expect(storedAssistantMessages(), "stored answers").toBe(1);
        const data = await readChatResponse(asResponse(r));
        expect(data.success).toBe(true);
        expect(typeof data.requestId).toBe("string");
        if (guest) expect(r.res.headers.get("set-cookie") ?? "", "guest cookie").toMatch(/guest_session_id=/);
        if (sec * 1000 < 20_000) {
          expect(r.res.headers.get("content-type")).toMatch(/application\/json/); // answered before the limit: the ordinary response, no spaces
          expect(r.text.startsWith("{")).toBe(true);
        } else {
          expect(r.res.status).toBe(200);
          expect(r.res.headers.get("cache-control")).toContain("no-transform"); // compression must not hold the spaces back
          expect(r.text.startsWith(" ")).toBe(true);
        }
      });
    }

    for (const guest of [true, false]) for (const sec of [5, 25, 35, 48]) {
      it(`${guest ? "guest" : "signed in"}, answer after ${sec} s, failure: same timing, one model run, the page gets a failure it already understands`, async () => {
        const r = await run({ ms: sec * 1000, outcome: "fail", guest });
        expect(r.finished).toBe(true);
        expect(r.firstByteAt).toBeLessThanOrEqual(20_000);
        expect(r.gaps.every((g) => g <= 12_000)).toBe(true);
        expect(calls).toBe(1);
        const err: any = await readChatResponse(asResponse(r)).then(() => null, (e) => e);
        expect(err, "readChatResponse throws on a failed turn").not.toBeNull();
        expect(r.text.trim().startsWith("{")).toBe(true);
        const body = JSON.parse(r.text);
        expect(body.success).toBe(false);
        expect(typeof body.error).toBe("string");
        if (sec * 1000 < 20_000) expect(r.res.status).toBe(500); // early: the real status
        else expect(r.res.status).toBe(200); // late: the status line was already sent
      });
    }

    it("a long wait only sends spaces until the answer: the interval is 10 s, the first space is immediate", async () => {
      const r = await run({ ms: 48_000, guest: false });
      expect(r.chunks[0].text).toBe(" ");
      expect(r.chunks.slice(0, -1).every((c) => c.text === " ")).toBe(true);
      expect(KEEP_ALIVE_INTERVAL_MS).toBe(10_000);
      expect(r.chunks.length).toBeGreaterThanOrEqual(4);
    });

    it("the guest cookie sent with the early headers is the cookie the ordinary response sets (same name, value shape and attributes)", async () => {
      const late = await run({ ms: 30_000, guest: true });
      const early = await run({ ms: 1_000, guest: true });
      const norm = (h: string | null) => (h ?? "").replace(/guest_session_id=[^;]+/, "guest_session_id=<id>").replace(/Expires=[^;]+/i, "Expires=<t>").toLowerCase().split(";").map((s) => s.trim()).sort().join("; ");
      expect(late.res.headers.get("set-cookie")).toMatch(/guest_session_id=/);
      expect(norm(late.res.headers.get("set-cookie"))).toBe(norm(early.res.headers.get("set-cookie")));
      expect(norm(late.res.headers.get("set-cookie"))).toContain("httponly");
      expect(norm(late.res.headers.get("set-cookie"))).toContain("max-age=2592000");
    });

    it("signed in with an old guest cookie: the late response clears it, exactly as the ordinary one does", async () => {
      const mk = async (ms: number) => {
        vi.stubEnv("RESPONSE_START_LIMIT_MS", LIMIT);
        state.user = USER; turn(ms, "ok");
        const p = POST(request({ cookie: "guest_session_id=legacy-cookie" }));
        let res: Response | undefined; p.then((r) => { res = r; });
        for (let i = 0; i < 200 && !res; i++) await vi.advanceTimersByTimeAsync(500);
        const reader = res!.body!.getReader(); let done = false; const pump = (async () => { for (;;) { const x = await reader.read(); if (x.done) break; } done = true; })();
        for (let i = 0; i < 400 && !done; i++) await vi.advanceTimersByTimeAsync(500);
        return res!.headers.get("set-cookie") ?? "";
      };
      const early = await mk(1_000);
      const late = await mk(30_000);
      expect(early).toMatch(/guest_session_id=;/);
      expect(late).toMatch(/guest_session_id=;/);
    });

    it("early refusals keep their status code (400 empty message, 400 bad JSON) even with the limit on", async () => {
      const empty = await run({ ms: 1_000, guest: false, body: { message: "   " } });
      expect(empty.res.status).toBe(400);
      expect(calls).toBe(0);
      vi.stubEnv("RESPONSE_START_LIMIT_MS", LIMIT);
      state.user = USER;
      const bad = await POST(new NextRequest("http://localhost/api/chat", { method: "POST", body: "{not json", headers: { "content-type": "application/json" } }));
      expect(bad.status).toBeGreaterThanOrEqual(400);
      expect(bad.status).toBeLessThan(500);
    });
  });

  describe("case 8: unset or invalid RESPONSE_START_LIMIT_MS = today's response", () => {
    it("limit null returns the very same promise (nothing wrapped)", () => {
      const p = Promise.resolve(new Response("x"));
      expect(withResponseStartKeepAlive(() => p, { limitMs: null })).toBe(p);
    });
    it("responseStartLimitMs accepts only whole milliseconds from 1000 to 28000", () => {
      for (const v of [undefined, "", " ", "abc", "999", "28001", "0", "-5", "1e4", "20000ms", "20.5", "０２０００", "00999", "100000", "NaN"]) expect(responseStartLimitMs({ RESPONSE_START_LIMIT_MS: v }), String(v)).toBeNull();
      for (const [v, n] of [["1000", 1000], ["20000", 20000], ["28000", 28000], [" 25000 ", 25000]] as const) expect(responseStartLimitMs({ RESPONSE_START_LIMIT_MS: v })).toBe(n);
    });
    for (const v of [null, "abc", "999", "28001", "20000ms", "1e4"]) {
      it(`value ${JSON.stringify(v)}: a 35 s turn answers at 35 s with the ordinary JSON, no early byte, same status and headers as unset`, async () => {
        const unset = await run({ ms: 35_000, guest: true, limit: null });
        const off = await run({ ms: 35_000, guest: true, limit: v === null ? "" : v });
        expect(off.responseAt).toBeGreaterThanOrEqual(35_000);
        expect(off.chunks.length).toBe(1);
        expect(off.text.startsWith("{")).toBe(true);
        expect(off.res.status).toBe(unset.res.status);
        const h = (r: Response) => [...r.headers.entries()].filter(([k]) => k !== "x-middleware-set-cookie").map(([k, x]) => `${k}=${k === "set-cookie" ? x.replace(/guest_session_id=[^;]+/, "guest_session_id=<id>").replace(/Expires=[^;]+/i, "") : x}`).sort().join("\n");
        expect(h(off.res)).toBe(h(unset.res));
        const shape = (t: string) => JSON.stringify(Object.keys(JSON.parse(t)).sort());
        expect(shape(off.text)).toBe(shape(unset.text));
        expect(calls).toBe(1);
      });
    }
  });

  describe("case 9: a client that disconnects during the wait", () => {
    it("the server survives: no unhandled rejection, the turn runs once and ends, the timers are cleared, the disconnect is logged", async () => {
      const unhandled: unknown[] = [];
      const onUnhandled = (e: unknown) => unhandled.push(e);
      process.on("unhandledRejection", onUnhandled);
      const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
      const r = await run({ ms: 48_000, guest: false, cancelAtMs: 25_000 });
      await vi.advanceTimersByTimeAsync(120_000);
      process.off("unhandledRejection", onUnhandled);
      expect(unhandled).toEqual([]);
      expect(calls).toBe(1);
      expect(storedUserMessages()).toBe(1);
      expect(vi.getTimerCount(), "no keep-alive timer is left").toBe(0);
      const lines = info.mock.calls.map((c) => String(c[0])).filter((l) => l.includes("chat_keepalive")).map((l) => JSON.parse(l));
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatchObject({ tag: "chat_keepalive", outcome: "client_gone" });
      expect(r.text.length).toBeGreaterThan(0);
    });
  });

  describe("the helper on its own", () => {
    it("a work promise that never settles ends at the hold cap with the ordinary Arabic failure JSON, never a hung connection", async () => {
      const res = await (async () => {
        const p = withResponseStartKeepAlive((ka) => { ka.cookie(null); return new Promise<Response>(() => undefined); }, { limitMs: 1000, intervalMs: 500, holdCapMs: 5000 });
        await vi.advanceTimersByTimeAsync(1000);
        return p;
      })();
      const textP = res.text();
      await vi.advanceTimersByTimeAsync(5000);
      const text = await textP;
      expect(JSON.parse(text)).toEqual({ success: false, error: TEMPORARY_FAILURE_NO_CHARGE_AR, reason: "internal_error" });
    });
    it("run is called exactly once on both paths", async () => {
      let n = 0;
      const early = withResponseStartKeepAlive(async (ka) => { ka.cookie(null); n += 1; return new Response("{}"); }, { limitMs: 1000 });
      await early;
      expect(n).toBe(1);
      let m = 0;
      const lateP = withResponseStartKeepAlive(async (ka) => { ka.cookie(null); m += 1; await new Promise((r) => setTimeout(r, 3000)); return new Response("{}"); }, { limitMs: 1000 });
      await vi.advanceTimersByTimeAsync(4000);
      await lateP;
      expect(m).toBe(1);
    });
    it("a rejection before the limit propagates unchanged", async () => {
      await expect(withResponseStartKeepAlive(async () => { throw new Error("boom"); }, { limitMs: 1000 })).rejects.toThrow("boom");
    });
    it("applyGuestCookie sets httpOnly lax 30-day path=/ and never touches a null change", () => {
      const { NextResponse } = require("next/server");
      const a = applyGuestCookie(new NextResponse("x"), { set: "abc" });
      const c = a.headers.get("set-cookie") as string;
      expect(c).toMatch(/guest_session_id=abc/); expect(c).toMatch(/HttpOnly/i); expect(c).toMatch(/SameSite=lax/i); expect(c).toMatch(/Max-Age=2592000/i); expect(c).toMatch(/Path=\//);
      expect(applyGuestCookie(new NextResponse("x"), null).headers.get("set-cookie")).toBeNull();
    });
  });

  describe("mutants (each must turn a test above red)", () => {
    const FILE = "src/lib/server/chatKeepAlive.ts";
    const exercise = async (mod: any, ms: number, interval = 10_000) => {
      let n = 0;
      const p = mod.withResponseStartKeepAlive(async (ka: any) => { ka.cookie(null); n += 1; await new Promise((r) => setTimeout(r, ms)); return new Response(JSON.stringify({ success: true }), { status: 200 }); }, { limitMs: 2000, intervalMs: interval, holdCapMs: 90_000 });
      let res: Response | undefined; p.then((r: Response) => { res = r; });
      await vi.advanceTimersByTimeAsync(2500);
      const arrivedBeforeWork = !!res;
      const reader = res?.body?.getReader();
      let text = ""; let done = false; const dec = new TextDecoder();
      const pump = reader ? (async () => { for (;;) { const x = await reader.read(); if (x.done) break; text += dec.decode(x.value); } done = true; })() : Promise.resolve();
      await vi.advanceTimersByTimeAsync(ms + 30_000);
      void pump;
      return { n, arrivedBeforeWork, text, done };
    };
    it("baseline: the real helper answers at the limit, runs once and ends with the JSON", async () => {
      const r = await exercise(await import("../src/lib/server/chatKeepAlive"), 40_000);
      expect(r.arrivedBeforeWork).toBe(true); expect(r.n).toBe(1); expect(r.text.trim()).toBe('{"success":true}');
    });
    it("mutant: the work is started twice (a second model run) -> caught", async () => {
      const { module } = await loadMutant(FILE, [{ from: "work = run({", to: "run({ cookie: () => true }); work = run({" }]);
      expect((await exercise(module, 40_000)).n).toBe(2);
    });
    it("mutant: no early answer (the timer never wins) -> caught", async () => {
      const { module } = await loadMutant(FILE, [{ from: "timer = setTimeout(() => { late = true; answered = true; resolve(streamLate()); }, waitMs);", to: "timer = setTimeout(() => { late = true; answered = true; resolve(streamLate()); }, waitMs + 10_000_000);" }]);
      expect((await exercise(module, 40_000)).arrivedBeforeWork).toBe(false);
    });
    it("mutant: the body is not forwarded (empty body) -> caught", async () => {
      const { module } = await loadMutant(FILE, [{ from: "finish(text, response.status >= 400", to: "finish('', response.status >= 400" }]);
      expect((await exercise(module, 40_000)).text.trim()).toBe("");
    });
    it("mutant: no keep-alive tick (a gap longer than the router allows) -> caught", async () => {
      const { module } = await loadMutant(FILE, [{ from: "ticker = setInterval(() => send(\" \"), intervalMs);", to: "ticker = undefined;" }]);
      const r = await exercise(module, 60_000);
      expect(r.text.replace(/\s/g, "")).toBe('{"success":true}'); // still valid ...
      // ... but the spaces that keep the connection alive are gone: only the first one and the body remain
      expect(r.text.length - r.text.trim().length).toBeLessThan(4);
    });
    it("mutant (route): the guest cookie is not handed to the helper -> the held answer has no cookie, caught by the cookie test", async () => {
      const { module } = await loadMutant<{ POST: typeof POST }>("src/app/api/chat/route.ts", [{ from: "keepAlive.cookie(newGuestCookieToSet ? { set: newGuestCookieToSet } : !isGuest && guestSessionCookie ? { clear: true } : null)", to: "keepAlive.cookie(null)" }]);
      const r = await run({ ms: 30_000, guest: true, post: module.POST });
      expect(r.res.headers.get("set-cookie")).toBeNull(); // the real route sends it (test "the guest cookie sent with the early headers ...")
      expect(r.res.status).toBe(200);
    });
    it("mutant: limit off still wraps (not byte-identical to today) -> caught", async () => {
      const { module } = await loadMutant(FILE, [{ from: "if (limitMs === null) return run(NOOP);", to: "if (limitMs === null) return run(NOOP).then((r) => r);" }]);
      const p = Promise.resolve(new Response("x"));
      expect(module.withResponseStartKeepAlive(() => p, { limitMs: null })).not.toBe(p);
    });
  });
});

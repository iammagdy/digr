import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMemoryStore } from "../agent/src/memoryStore";
import { planByCompiler } from "../agent/src/compiled";
import { RAW_PATH } from "../agent/src/gateway";
import { ingestRows } from "../agent/src/items/ingest";
import { ItemStore } from "../agent/src/items/itemStore";
import { runEngine } from "../agent/src/engine/run";
import { runInSandbox } from "../agent/src/sandbox";
import { emptyReviewState } from "../agent/src/review";
import { REASON_TEXT_AR, shortfallClauseAr, zeroDeliveryReasonAr } from "../agent/src/finalize";
import { JUDGED_DRY_PAGES } from "../agent/src/engine/run";
const REASON_STOP_AR = (r: string): string => shortfallClauseAr(r as never, { pending: 0, stop: null });
import { deliveredMissionsReader, loadApprovedPriorDelivery, priorDeliveryCardReader, priorDeliveryForPlanning, withPriorDelivery } from "../agent/src/priorDelivery";
import { withPromiseCaps } from "../src/lib/agentMission/repliesCard";
import { buildShapeDigest } from "../src/lib/modelPlanner/digest";
import { loadTregCatalog } from "../src/lib/treg/catalog";
import {
  PRIOR_DELIVERY_PATH, PRIOR_DELIVERY_REASON, canonicalLinkOf, planPriorDeliveryOf, deliveryKeysOf, parsePriorDeliverySnapshot, priorDeliveryLineAr, priorDeliveryMatcherOf, priorDeliverySnapshotOf,
} from "../src/lib/agentMission/priorDelivery";
import { EXISTING_REMOVAL_REASONS, isAllowedRemovalRaw } from "../src/lib/agentMission/rawDelivery";
import { parseBrief, storedBriefOf } from "../src/lib/agentMission/researchBrief";
import { briefPromptLines } from "../src/lib/agentMission/conversationModel";
import { agentChatTurn } from "../src/lib/agentMission/chatTurn";
import { setChatModelForTesting } from "../src/lib/agentMission/chatModel";
import type { PricedPlan, PricedStage } from "../src/lib/agentMission/plan";
import type { MissionRecord } from "../agent/src/types";
import { createMemoryDb } from "./helpers/memoryDb";
import { newMission } from "../agent/src/memoryStore";
import { advanceMissionDelivery } from "../agent/src/missionSettlement";
import { continuationByCode, continuationIdOf } from "../agent/src/sampleContinuation";
import type { RunnerDeps } from "../agent/src/runMission";
import { approveMission } from "../src/lib/agentMission/lifecycle";
import { sampleVersionOf } from "../src/lib/agentMission/overLimit";
import { chargeForDelivered } from "../src/lib/agentMission/price";
import { sampleKeysSha } from "../src/lib/agentMission/priorDelivery";
import { fakeMoneyClient } from "./helpers/agentMoney";
import { buildMissionFilesWithSummary } from "./helpers/withSummary";

/**
 * P0, 15 NOV 2026: «WITHOUT REPEATING WHAT WAS DELIVERED» IS ENFORCED (msn_8824508f840f703dee69, conversation b7abe45b18874b4b9d53; offline, zero paid calls).
 *
 * The customer: «هل ممكن تتوسع اكتر في استخراج التغريدات من دون تكرار بواقع 400 تغريدة», after msn_dd7c2e9c131b8783bf2e delivered 79 tweets. Before this change nothing in the system could honour «من دون تكرار»: no mission knew what
 * an earlier one delivered (the customer-exclusion switch `customer_exclusion_files_v1` checks COMPANIES against an uploaded spreadsheet; it cannot recognise a tweet). Now the model's reading (`exclude_delivered`) reaches the card,
 * the worker pins the identities of everything the conversation's earlier missions delivered, a planning sample never chooses one, and execution never delivers or charges one.
 */
const fx = JSON.parse(readFileSync(new URL("./fixtures/p0-x-account/production-2026-11-15-cd5f.json", import.meta.url), "utf8")) as { request_text: string; created_at: string; source_answer: string; page_1_items: Array<Record<string, unknown>> };
const catalog = loadTregCatalog();
const nowMs = Date.parse(fx.created_at);
const pageOf = (items: unknown[], nextCursor: string | null = null) => ({ output: { data: { items, nextCursor } } });
/** SYNTHETIC posts of the account about countering rumors (never production). */
const post = (id: string, text: string, at = "2024-05-02T09:00:00.000Z") => ({ id, text, authorName: "وزارة الصحة السعودية", authorUsername: "SaudiMOH", authorFollowers: 1, createdUtc: at, url: `https://x.com/i/web/status/${id}`, isReply: false, lang: "ar", likeCount: 1, replyCount: 0, retweetCount: 0, viewCount: 1 });
const EARLIER = [post("9100000000000000001", "تحذر وزارة الصحة من تداول الشائعات حول اللقاحات."), post("9100000000000000002", "لا صحة لما يتم تداوله عن فيروس جديد؛ نرجو عدم الالتفات للإشاعات.")];
const NEW = [post("9100000000000000003", "الوزارة تنفي ما يتم تداوله من شائعات عن نقص الأدوية."), post("9100000000000000004", "احذروا الشائعات الصحية واستقوا المعلومة من مصادرها الرسمية.")];
const ABOUT = new Set([...EARLIER, ...NEW].map((p) => p.id));
const judge = async ({ rows }: { rows: ReadonlyArray<{ id: string; text: string }> }) => ({ verdicts: new Map(rows.map((r) => [r.id, ABOUT.has(r.id)])), costUsd: 0.0004 });
const reviewer = () => { const asked: string[] = []; return { asked, budgetUsd: 1, state: async () => emptyReviewState(), review: async ({ rows }: { rows: Array<{ id: string }> }) => { asked.push(...rows.map((r) => r.id)); return new Map(rows.map((r) => [r.id, ABOUT.has(r.id)])); } }; };
/** What the earlier mission delivered, as its file's rows (the item store keeps the mapped row: id and link). */
const EARLIER_SNAPSHOT = priorDeliverySnapshotOf([{ id: "msn_dd7c2e9c131b8783bf2e", rows: EARLIER.map((p) => ({ id: p.id, link: `https://twitter.com/SaudiMOH/status/${p.id}?s=20` })) }]);
const parent = (p: PricedPlan): PricedStage => p.stages.find((s) => s.parent_key === null)!;

describe("the identity of a delivered item", () => {
  it("one post has one identity however its link is written", () => {
    const id = "1790000000000000001";
    const forms = [`https://x.com/SaudiMOH/status/${id}`, `https://twitter.com/saudimoh/status/${id}?s=20&t=abc`, `https://mobile.twitter.com/SaudiMOH/status/${id}/`, `https://x.com/i/web/status/${id}`];
    for (const f of forms) expect(canonicalLinkOf(f)).toBe(`x:status:${id}`);
    expect(canonicalLinkOf("https://www.tiktok.com/@a/video/7663879872137252114?lang=ar")).toBe("tiktok:video:7663879872137252114");
    expect(canonicalLinkOf("https://youtu.be/abcDEF12345")).toBe("youtube:video:abcDEF12345");
    expect(canonicalLinkOf("https://www.youtube.com/watch?v=abcDEF12345&t=3")).toBe("youtube:video:abcDEF12345");
    expect(canonicalLinkOf("https://www.instagram.com/reel/Cx1_ab/?igsh=1")).toBe("instagram:media:Cx1_ab");
    expect(canonicalLinkOf("not a link")).toBeNull();
    expect(deliveryKeysOf({ id: "9", link: `https://x.com/a/status/${id}` })).toEqual(["id:9", `x:status:${id}`]);
  });
  it("a row matches by its id OR by its link (another endpoint may key the same post differently)", () => {
    const m = priorDeliveryMatcherOf(EARLIER_SNAPSHOT);
    expect(m({ id: EARLIER[0].id })).toBe(true);
    expect(m({ id: "fingerprint_x", link: `https://x.com/i/web/status/${EARLIER[1].id}` })).toBe(true);
    expect(m({ id: NEW[0].id, link: NEW[0].url })).toBe(false);
  });
  it("the snapshot is pinned by its digest: an altered copy is refused", () => {
    expect(parsePriorDeliverySnapshot(JSON.parse(JSON.stringify(EARLIER_SNAPSHOT)))).toEqual(EARLIER_SNAPSHOT);
    expect(parsePriorDeliverySnapshot({ ...EARLIER_SNAPSHOT, keys: EARLIER_SNAPSHOT.keys.slice(1) })).toBeNull();
    expect(EARLIER_SNAPSHOT.items).toBe(2);
  });
  it("the reason is an allowed removal in raw delivery and is said truthfully to the customer", () => {
    expect(EXISTING_REMOVAL_REASONS).toContain(PRIOR_DELIVERY_REASON);
    expect(isAllowedRemovalRaw(PRIOR_DELIVERY_REASON)).toBe(true);
    expect(REASON_TEXT_AR[PRIOR_DELIVERY_REASON]).toBe("سُلّم لك في مهمة سابقة");
    expect(zeroDeliveryReasonAr({ found: 40, pending: 0, excludedByReason: { already_delivered: 40 } } as never)).toMatch(/سُلّم لك من قبل/);
    expect(priorDeliveryLineAr({ missions: 1, items: 79 })).toMatch(/نستبعد ٧٩ عنصرًا سُلّم لك في ١ مهمة سابقة/);
    // the card never promises a read past the sample it may not make
    expect(priorDeliveryLineAr({ missions: 1, items: 79 })).not.toMatch(/نقرأ المصدر أبعد/);
  });
});

describe("the model's reading reaches the card (no keyword list, no migration)", () => {
  it("the brief schema keeps `exclude_delivered` (and round-trips through the stored card); the prompt tells the model when to write it", () => {
    const b = parseBrief({ status: "ready", request: "جمع ٤٠٠ تغريدة على إكس", platforms: ["x"], content: ["tweets"], count: 400, topic: "الشائعات", exclude_delivered: true });
    expect(b.ok && b.brief.exclude_delivered).toBe(true);
    if (b.ok) expect(storedBriefOf({ researchBrief: b.brief })?.exclude_delivered).toBe(true);
    const off = parseBrief({ status: "ready", request: "جمع ٤٠٠ تغريدة على إكس", platforms: ["x"], content: ["tweets"], count: 400, topic: "الشائعات", exclude_delivered: "yes" });
    expect(off.ok && off.brief.exclude_delivered).toBeUndefined();
    expect(briefPromptLines(null).join("\n")).toMatch(/exclude_delivered/);
  });

  describe("the chat turn", () => {
    const USER = "8a2f1c3e-5a6b-4c7d-8e9f-0a1b2c3d4e5f";
    beforeEach(() => { vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("no network"); })); vi.spyOn(console, "info").mockImplementation(() => undefined); });
    afterEach(() => { setChatModelForTesting(null); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
    const world = () => {
      const db: any = createMemoryDb();
      db.seed("conversations", [{ id: "c1", user_id: USER, title: "t", status: "active" }]);
      db.seed("credit_ledger", [{ user_id: USER, delta: 1000 }]);
      db.seed("agent_settings", [{ key: "chat_research_brief_v1", value: true }]);
      db.seed("missions", [{ id: "msn_dd7c2e9c131b8783bf2e", user_id: USER, status: "completed", request_text: "x", plan: null, created_at: "2026-11-14T18:10:00Z" }]);
      db.seed("mission_events", []);
      db.seed("messages", [
        { id: "u0", conversation_id: "c1", user_id: USER, role: "user", content_ar: "أريد ٤٠٠ تغريدة عن الشائعات الصحية من حساب وزارة الصحة السعودية على إكس", request_status: "completed", created_at: "2026-11-14T18:10:00Z" },
        { id: "a0", conversation_id: "c1", user_id: USER, role: "assistant", content_ar: "…", plan: { agentMissionId: "msn_dd7c2e9c131b8783bf2e" }, created_at: "2026-11-14T18:10:30Z" },
        { id: "ucur", conversation_id: "c1", user_id: USER, role: "user", content_ar: "هل ممكن تتوسع اكتر في استخراج التغريدات من دون تكرار بواقع 400 تغريدة", request_status: "planning", created_at: "2026-11-15T09:22:11Z" },
        { id: "acur", conversation_id: "c1", user_id: USER, role: "assistant", content_ar: "…", created_at: "2026-11-15T09:22:11.5Z" },
      ]);
      return db;
    };
    const brief = (over: Record<string, unknown> = {}) => ({ status: "ready", request: "جمع ٤٠٠ تغريدة على إكس من حساب وزارة الصحة السعودية عن الشائعات الصحية", platforms: ["x"], content: ["tweets"], count: 400, topic: "الشائعات الصحية", source: "وزارة الصحة السعودية", period: "", country: "", language: "", ...over });
    const model = (b: Record<string, unknown>) => setChatModelForTesting(async () => ({ ok: true, text: JSON.stringify({ type: "data_request", reason: "scripted", reply: "", count: 400, brief: b }), usage: { inputTokens: 1, outputTokens: 1 } }));
    const run = (db: any) => agentChatTurn({ sb: db, userId: USER, conversationId: "c1", userMsgId: "ucur", assistantMsgId: "acur", message: "هل ممكن تتوسع اكتر في استخراج التغريدات من دون تكرار بواقع 400 تغريدة", conversationTitle: "t" });
    it("the model read «من دون تكرار»: the new card records the conversation's earlier missions (server-written, the worker verifies them)", async () => {
      model(brief({ exclude_delivered: true }));
      const db = world();
      const r = await run(db);
      expect(r.ok).toBe(true);
      const card = (db.rows("messages") as any[]).find((m) => m.id === "acur");
      expect(card.plan.priorDelivery).toEqual({ missionIds: ["msn_dd7c2e9c131b8783bf2e"] });
      expect(card.plan.researchBrief.exclude_delivered).toBe(true);
    });
    // CHANGED (P0, live msn_dae6a9b770b0560709cc): this message itself says «من دون تكرار»; the model's flag is no longer the only reading (the customer's own words record the exclusion, the worker verifies it)
    it("the customer's own «من دون تكرار» records the earlier missions even when the model leaves the flag unset", async () => {
      model(brief());
      const db = world();
      await run(db);
      const card = (db.rows("messages") as any[]).find((m) => m.id === "acur");
      expect(card.plan.priorDelivery).toEqual({ missionIds: ["msn_dd7c2e9c131b8783bf2e"] });
    });
    it("without any reading nothing is recorded (an ordinary new request is never narrowed)", async () => {
      model(brief());
      const db = world();
      const rows = db.rows("messages") as any[];
      const cur = rows.find((m) => m.id === "ucur");
      cur.content_ar = "هات ٤٠٠ تغريدة عن الشائعات الصحية من حساب وزارة الصحة السعودية";
      await agentChatTurn({ sb: db, userId: USER, conversationId: "c1", userMsgId: "ucur", assistantMsgId: "acur", message: cur.content_ar, conversationTitle: "t" });
      const card = rows.find((m) => m.id === "acur");
      expect(card.plan.priorDelivery).toBeUndefined();
    });
  });
});

describe("the worker verifies what it excludes", () => {
  it("only this customer's completed missions that delivered something; their item stores give the delivered identities", async () => {
    const db: any = createMemoryDb();
    db.seed("missions", [
      { id: "msn_aaaaaaaaaaaaaaaaaaaa", user_id: "u1", status: "completed", delivered_units: 2, plan: { stages: [{ key: "tweets", deliver: true, planned_rows: 2 }] } },
      { id: "msn_bbbbbbbbbbbbbbbbbbbb", user_id: "u2", status: "completed", delivered_units: 5, plan: { stages: [{ key: "tweets", deliver: true, planned_rows: 5 }] } },
      { id: "msn_cccccccccccccccccccc", user_id: "u1", status: "failed", delivered_units: 0, plan: { stages: [{ key: "tweets", deliver: true, planned_rows: 5 }] } },
    ]);
    const readMissions = deliveredMissionsReader(db);
    // another customer's mission is never returned; the worker decides by status and delivery
    expect((await readMissions(["msn_aaaaaaaaaaaaaaaaaaaa", "msn_bbbbbbbbbbbbbbbbbbbb", "msn_cccccccccccccccccccc"], "u1")).map((m) => m.id).sort()).toEqual(["msn_aaaaaaaaaaaaaaaaaaaa", "msn_cccccccccccccccccccc"]);
    const store = createMemoryStore();
    const items = await ItemStore.open(store, "msn_aaaaaaaaaaaaaaaaaaaa");
    const st = { key: "tweets", title_ar: "التغريدات", endpoint_id: "e", expected_rows: 2, planned_rows: 2, parent_key: null, deliver: true, columns: [{ key: "text", title_ar: "النص" }, { key: "link", title_ar: "الرابط" }], sample_rows: [] } as unknown as PricedStage;
    await ingestRows({ items, plan: { summary_ar: "x", stages: [st], price: {} } as unknown as PricedPlan, addEvent: async () => undefined }, st, EARLIER.map((p) => ({ id: p.id, text: p.text, link: p.url })), { silent: true, idField: null });
    const mission = { id: "msn_new0000000000000000", user_id: "u1" } as MissionRecord;
    const snap = await priorDeliveryForPlanning({ mission, store, readCard: async () => ({ missionIds: ["msn_aaaaaaaaaaaaaaaaaaaa", "msn_bbbbbbbbbbbbbbbbbbbb", "msn_new0000000000000000", "not-an-id"] }), readMissions });
    expect(snap?.missions).toEqual(["msn_aaaaaaaaaaaaaaaaaaaa"]);
    expect(snap?.items).toBe(2);
    expect(priorDeliveryMatcherOf(snap!)({ id: "other", link: `https://twitter.com/x/status/${EARLIER[1].id}` })).toBe(true);
    // no card record: nothing is read or excluded
    expect(await priorDeliveryForPlanning({ mission, store, readCard: async () => null, readMissions })).toBeNull();
  });
  it("the card reader: this user's card of this mission, then the conversation's earlier cards read BY THE WORKER (the chat's list may be empty after a failed read on its side); any failed read throws", async () => {
    const calls: Array<[string, unknown]> = [];
    const client = (results: Array<{ data: unknown; error: unknown }>) => { let n = 0; return { from: () => { const r = results[Math.min(n, results.length - 1)]; n += 1; const b: any = { select: () => b, eq: (c: string, v: unknown) => { calls.push([c, v]); return b; }, lt: (c: string, v: unknown) => { calls.push([`${c}<`, v]); return b; }, order: () => b, limit: () => Promise.resolve(r) }; return b; } }; };
    const card = { plan: { agentMissionId: "msn_x", priorDelivery: { missionIds: [] } }, created_at: "2026-11-15T09:22:11Z", conversation_id: "c1" };
    const earlier = [{ plan: { agentMissionId: "msn_dd7c" } }, { plan: { agentMissionId: "msn_cd5f" } }, { plan: null }];
    const read = priorDeliveryCardReader(client([{ data: [card], error: null }, { data: earlier, error: null }]));
    expect((await read("msn_x", "u1"))?.missionIds.sort()).toEqual(["msn_cd5f", "msn_dd7c"]);
    expect(calls).toEqual(expect.arrayContaining([["user_id", "u1"], ["role", "assistant"], ["plan->>agentMissionId", "msn_x"], ["conversation_id", "c1"], ["created_at<", "2026-11-15T09:22:11Z"]]));
    // a card that does not ask: nothing is read further
    expect(await priorDeliveryCardReader(client([{ data: [{ ...card, plan: { agentMissionId: "msn_x" } }], error: null }]))("msn_x", "u1")).toBeNull();
    await expect(priorDeliveryCardReader(client([{ data: null, error: { message: "down" } }]))("msn_x", "u1")).rejects.toThrow("prior_delivery_card_read_failed");
    await expect(priorDeliveryCardReader(client([{ data: [card], error: null }, { data: null, error: { message: "down" } }]))("msn_x", "u1")).rejects.toThrow("prior_delivery_conversation_read_failed");
  });
  it("what is NOT known is said, never «nothing to exclude»: an earlier mission still running (its items so far are excluded) and an earlier delivery whose items cannot be read; an older mission's stage file is read", async () => {
    const store = createMemoryStore();
    const st = { key: "tweets", title_ar: "التغريدات", endpoint_id: "e", expected_rows: 5, planned_rows: 5, parent_key: null, deliver: true, columns: [{ key: "text", title_ar: "النص" }, { key: "link", title_ar: "الرابط" }], sample_rows: [] } as unknown as PricedStage;
    const running = await ItemStore.open(store, "msn_run00000000000000000");
    await ingestRows({ items: running, plan: { summary_ar: "x", stages: [st], price: {} } as unknown as PricedPlan, addEvent: async () => undefined }, st, [EARLIER[0]].map((p) => ({ id: p.id, text: p.text, link: p.url })), { silent: true, idField: null });
    await store.putFile("msn_old00000000000000000", "rows/tweets.json", JSON.stringify([{ id: EARLIER[1].id, link: EARLIER[1].url }]), "application/json");
    const stages = [{ key: "tweets", rows: 5 }];
    const snap = await priorDeliveryForPlanning({
      mission: { id: "msn_new0000000000000000", user_id: "u1" } as MissionRecord, store, readCard: async () => ({ missionIds: ["msn_run00000000000000000", "msn_old00000000000000000", "msn_gone0000000000000000", "msn_none0000000000000000"] }),
      readMissions: async () => [
        { id: "msn_run00000000000000000", status: "executing", delivered: 0, stages },
        { id: "msn_old00000000000000000", status: "completed", delivered: 1, stages },
        { id: "msn_gone0000000000000000", status: "completed", delivered: 4, stages },
        { id: "msn_none0000000000000000", status: "cancelled", delivered: 0, stages },
      ],
    });
    expect(snap).toMatchObject({ items: 2, running: 1, unreadable: 1 });
    expect(snap!.missions.sort()).toEqual(["msn_old00000000000000000", "msn_run00000000000000000"]);
    const line = priorDeliveryLineAr(planPriorDeliveryOf(snap!));
    expect(line).toMatch(/نستبعد ٢ عنصرًا/);
    expect(line).toMatch(/١ مهمة سابقة ما زالت قيد التنفيذ/);
    expect(line).toMatch(/تعذّر علينا قراءة ما سُلّم في ١ مهمة سابقة/);
    expect(priorDeliveryLineAr({ missions: 0, items: 0, unreadable: 2 })).not.toMatch(/لم نجد في هذه المحادثة/);
    expect(parsePriorDeliverySnapshot(JSON.parse(JSON.stringify(snap)))).toEqual(snap);
  });
});

/** The planning and the real engine over one scripted source (page by cursor), with the earlier delivery pinned. */
async function continuation(pageFor: (params: Record<string, unknown>) => unknown, snapshot = EARLIER_SNAPSHOT) {
  const store = createMemoryStore();
  const served: Array<Record<string, unknown>> = [];
  const gateway = {
    async tregCall(input: { endpoint_id?: unknown; params?: unknown }) {
      const params = (input.params ?? {}) as Record<string, unknown>;
      served.push(params);
      const page = pageFor(params);
      const callId = `call_${String(served.length).padStart(4, "0")}`;
      await store.putFile("msn_t", RAW_PATH(callId), JSON.stringify(page), "application/json");
      const { reading } = buildShapeDigest(page, catalog.byId.get(String(input.endpoint_id))!);
      const next = (page as { output?: { data?: { nextCursor?: string | null } } }).output?.data?.nextCursor ?? null;
      return { ok: true as const, call_id: callId, http_status: 200, rows_in_page: reading.rows.length, has_more: next !== null, next_cursor: next, cost_usd: 0.00049 };
    },
  };
  const judged: string[] = [];
  const planned = await planByCompiler({ mission: { id: "msn_t", request_text: fx.request_text, answer_text: fx.source_answer, created_at: fx.created_at } as never, gateway: gateway as never, store, catalog, nowMs, choices: { sourceId: fx.source_answer }, answerIsChoice: true, judge: async (x: { subject: string; rows: ReadonlyArray<{ id: string; text: string }> }) => { judged.push(...x.rows.map((r) => r.id)); return judge(x); }, delivered: priorDeliveryMatcherOf(snapshot) } as never);
  if (planned.kind !== "plan") throw new Error(`no plan: ${planned.kind}`);
  const plan = await withPriorDelivery(planned.plan, "msn_t", store, snapshot);
  const planningCalls = served.length;
  const matcher = await loadApprovedPriorDelivery(store, "msn_t", plan.prior_delivery!);
  const items = await ItemStore.open(store, "msn_t");
  const approved = withPromiseCaps(plan);
  const rv = reviewer();
  const outcome = await runEngine({ reviewer: rv as never, items, store, plan: approved, missionId: "msn_t", gateway: gateway as never, priorDelivered: matcher!, sandbox: (code: string, inputs: Record<string, unknown>) => runInSandbox(code, inputs), addEvent: async () => undefined, deadlineMs: Date.now() + 600_000, sleep: async () => undefined, now: () => nowMs + 600_000, redesignStages: new Set(approved.stages.map((st) => st.key)) } as never);
  return { plan, outcome, items, store, judged, asked: rv.asked, executionCalls: served.length - planningCalls };
}

describe("a continuation never redelivers, and never charges, what was delivered before", () => {
  it("the planning sample is the earlier delivery: nothing of it is chosen or judged, the plan is still sized by the customer's 400, and execution reads past it and delivers only new items", async () => {
    const pageFor = (params: Record<string, unknown>) => (!params.cursor ? pageOf([...fx.page_1_items, ...EARLIER], "c1") : params.cursor === "c1" ? pageOf([EARLIER[0]], "c2") : params.cursor === "c2" ? pageOf(NEW, "c3") : pageOf([], null));
    const { plan, outcome, items, store, judged, asked, executionCalls } = await continuation(pageFor);
    // the card: sized by the request, with the exclusion said in numbers before approval
    expect(parent(plan).planned_rows).toBe(400);
    expect(parent(plan).sample_rows).toEqual([]);
    expect(plan.prior_delivery).toEqual({ digest: EARLIER_SNAPSHOT.digest, missions: 1, items: 2 });
    expect((plan.notes_ar ?? []).join(" ")).toContain(priorDeliveryLineAr({ missions: 1, items: 2 }));
    expect((plan.notes_ar ?? []).join(" ")).toMatch(/من العينة التي قرأناها ٢ سبق أن سلّمناه لك/);
    // nothing chosen: no sentence about «what we chose», and the left-out count is of rows NOT delivered before (the incident's three)
    expect((plan.notes_ar ?? []).join(" ")).not.toMatch(/ما اخترناه|من العناصر المختارة وعددها/);
    expect((plan.notes_ar ?? []).join(" ")).toMatch(/تركنا ٣ مما قرأناه/);
    expect(await store.getFile("msn_t", PRIOR_DELIVERY_PATH)).not.toBeNull();
    // never judged at planning (no model cost spent on them), never asked at execution
    for (const p of EARLIER) { expect(judged).not.toContain(p.id); expect(asked).not.toContain(p.id); }
    // execution read on and delivered only the new posts about the topic
    expect(executionCalls).toBeGreaterThanOrEqual(2);
    expect(outcome.stops.tweets).toBe("source_exhausted");
    const delivered = items.snapshotOfMemory().acceptedRows("tweets", 400).map((r) => String(r.id)).sort();
    expect(delivered).toEqual(NEW.map((p) => p.id).sort());
    // the earlier posts were read again (page 1 and again on page 2) and kept out with their reason: not delivered, not counted, not charged
    expect(items.counts("tweets").excludedByReason.already_delivered).toBe(2);
    expect(items.counts("tweets").accepted).toBe(2);
  });
  it("pages made only of what was delivered before do not end the read as «nothing about the topic» (a continuation reads past the earlier mission's pages)", async () => {
    const many = Array.from({ length: 6 }, (_, i) => Array.from({ length: 20 }, (_, j) => post(`92000000000000${String(i).padStart(2, "0")}${String(j).padStart(3, "0")}`, `احذروا الشائعات ${i}-${j}`)));
    for (const pg of many) for (const p of pg) ABOUT.add(p.id);
    const snapshot = priorDeliverySnapshotOf([{ id: "msn_dd7c2e9c131b8783bf2e", rows: many.flat().map((p) => ({ id: p.id, link: p.url })) }]);
    try {
      const pageFor = (params: Record<string, unknown>) => {
        const c = params.cursor ? Number(String(params.cursor).slice(1)) : 0;
        if (c < many.length) return pageOf(many[c], `p${c + 1}`);
        if (c === many.length) return pageOf(NEW, null);
        return pageOf([], null);
      };
      const { items, outcome } = await continuation(pageFor, snapshot);
      expect(outcome.stops.tweets).toBe("source_exhausted");
      expect(items.snapshotOfMemory().acceptedRows("tweets", 400).map((r) => String(r.id)).sort()).toEqual(NEW.map((p) => p.id).sort());
      expect(items.counts("tweets").excludedByReason.already_delivered).toBe(120);
    } finally { for (const pg of many) for (const p of pg) ABOUT.delete(p.id); }
  });
  it("off-topic pages that also carry a few earlier deliveries still end the read (the dry stop is not defeated), with a truthful reason", async () => {
    let page = 0;
    const offTopic = (n: number) => Array.from({ length: 19 }, (_, i) => post(`93000000000${String(n).padStart(3, "0")}${String(i).padStart(3, "0")}`, `منشور عن موضوع آخر ${n}-${i}`));
    const pageFor = (params: Record<string, unknown>) => { if (!params.cursor) return pageOf([...NEW], "p1"); page += 1; return pageOf([...offTopic(page), EARLIER[page % 2]], `p${page + 1}`); };
    const { outcome, executionCalls } = await continuation(pageFor);
    expect(outcome.stops.tweets).toBe("topic_dry");
    expect(executionCalls).toBeLessThanOrEqual(JUDGED_DRY_PAGES + 4);
    expect(REASON_STOP_AR("topic_dry")).toMatch(/لم نجد فيها ما يتحدث فعلًا عن موضوعك/);
  });
  it("FAIL CLOSED: a plan approved with an exclusion never ingests without exactly that snapshot", async () => {
    const store = createMemoryStore();
    const st = { key: "tweets", title_ar: "التغريدات", endpoint_id: "e", expected_rows: 5, planned_rows: 5, parent_key: null, deliver: true, columns: [{ key: "text", title_ar: "النص" }], sample_rows: [] } as unknown as PricedStage;
    const plan = { summary_ar: "x", stages: [st], price: {}, prior_delivery: { digest: EARLIER_SNAPSHOT.digest, missions: 1, items: 2 } } as unknown as PricedPlan;
    const items = await ItemStore.open(store, "msn_t");
    await expect(ingestRows({ items, plan, addEvent: async () => undefined }, st, [{ id: "1", text: "x" }], { silent: true, idField: null })).rejects.toThrow("prior_delivery_unavailable");
    // the private copy missing, or altered after approval: no matcher, so the runner stops before any call (runMission.ts)
    expect(await loadApprovedPriorDelivery(store, "msn_t", plan.prior_delivery!)).toBeNull();
    await store.putFile("msn_t", PRIOR_DELIVERY_PATH, JSON.stringify({ ...EARLIER_SNAPSHOT, keys: [] }), "application/json");
    expect(await loadApprovedPriorDelivery(store, "msn_t", plan.prior_delivery!)).toBeNull();
    await store.putFile("msn_t", PRIOR_DELIVERY_PATH, JSON.stringify(EARLIER_SNAPSHOT), "application/json");
    expect(await loadApprovedPriorDelivery(store, "msn_t", plan.prior_delivery!)).not.toBeNull();
  });
});

describe("the period is a gate at execution exactly where the planning gated it (the approved card's own rule)", () => {
  const st = (key = "videos") => ({ key, title_ar: "x", endpoint_id: "e", expected_rows: 5, planned_rows: 5, parent_key: null, deliver: true, columns: [{ key: "text", title_ar: "النص" }, { key: "posted_at", title_ar: "التاريخ" }], filters: [{ kind: "period", from: "2026-11-08", to: "2026-11-15", field: "posted_at", enabled: true }], sample_rows: [] } as unknown as PricedStage);
  const rows = [{ id: "old", text: "x", posted_at: "2025-01-01T10:00:00.000Z" }, { id: "in", text: "y", posted_at: "2026-11-10T10:00:00.000Z" }];
  const run = async (compiled: Record<string, unknown>) => {
    const items = await ItemStore.open(createMemoryStore(), "msn_t");
    const s = st();
    await ingestRows({ items, plan: { summary_ar: "x", stages: [s], price: {}, compiled } as unknown as PricedPlan, addEvent: async () => undefined }, s, rows, { silent: true, idField: null, raw: true });
    return items;
  };
  it("a plan whose planning only MARKED the period (TikTok, an ordinary X search): D-0485: the period is a filter at execution, the row outside it is not delivered (the card says so: gapLines.ts)", async () => {
    const items = await run({ by: "compiler", platform: "tiktok", promises: {} });
    expect(items.snapshotOfMemory().acceptedRows("videos").map((r) => r.id).sort()).toEqual(["in"]);
  });
  it("a plan whose planning chose inside the period (`period_gate`): the row outside it is never delivered or charged", async () => {
    const items = await run({ by: "compiler", platform: "x", promises: {}, period_gate: true });
    expect(items.snapshotOfMemory().acceptedRows("videos").map((r) => r.id)).toEqual(["in"]);
    expect(items.counts("videos").excludedByReason.filter_period).toBe(1);
  });
});

/**
 * DT-20261213-trial-points PR-G (PLAN-G §4 G5, HoCR G1-G P1-1): A COMPILED TRIAL SAMPLE (the stored 500-tweet X card at wallet 226: 410 tweets at u) IS DELIVERED THROUGH THE REAL
 * prepare/finalize path, its receipt binds the proof (`sample_keys`, one per billable tweet), and the continuation built from that receipt delivers only the other 90: no sample tweet is
 * ingested again, and sample + continuation are charged at most the full card's 240 (D-0600). Synthetic tweets (placeholder ids); the money is the fake of the SQL functions.
 */
describe("PR-G a compiled sample binds its proof and its continuation delivers only the rest [continuation_rest_only]", () => {
  const STORED = JSON.parse(readFileSync(new URL("./fixtures/trial-compiled-x-500.json", import.meta.url), "utf8")) as PricedPlan;
  const U = 0.478157;
  const SRC = "msn_compiledsample01";
  const USER = "fixture-user";
  const NOTES = { date: new Date(nowMs).toISOString(), llm: 0, executionTregUsd: 0, costUsd: 0, summary: null, outputError: null };
  const tweet = (n: number) => ({ id: `91000000000${String(n).padStart(8, "0")}`, text: `تغريدة تجريبية ${n} عن الذكاء الاصطناعي`, link: `https://x.com/i/web/status/91000000000${String(n).padStart(8, "0")}` });

  /** the mission's own plan approved on the money fake, its accepted rows in the item store, and the real advanceMissionDelivery (bind, verify, finalize) */
  async function deliverOn(missionId: string, plan: PricedPlan, rows: Array<Record<string, unknown>>, store = createMemoryStore()) {
    const money = fakeMoneyClient({ balance: 10_000 });
    const approved = await approveMission(money.client, { id: missionId, user_id: USER, plan });
    if (!approved.ok) throw new Error(`not approved: ${approved.code}`);
    store.missions.set(missionId, newMission({
      id: missionId, user_id: USER, plan, status: "executing", worker_id: "first", job_id: approved.jobId, quote_id: approved.quoteId,
      lease_until: new Date(Date.now() + 120_000).toISOString(), reserved_points: approved.reservePoints, unit_price_points: approved.unitPricePoints,
    }));
    money.bindDeliveryMissions({ get: (id) => store.missions.get(id), park: (id, due) => Object.assign(store.missions.get(id)!, { status: "approved", worker_id: null, lease_until: due }) });
    const items = await ItemStore.open(store, missionId);
    const key = plan.stages[0].key;
    await items.commit(rows.map((row) => ({ t: "item" as const, stage: key, id: String(row.id), state: "accepted" as const, by: "rule" as const, row })));
    const deps = { store, client: money.client, ownerId: "first", call: vi.fn(), driver: { run: vi.fn() }, models: { execution: "fixture" } } as unknown as RunnerDeps;
    const output = await buildMissionFilesWithSummary(plan, { [key]: rows.slice(0, plan.stages[0].planned_rows) });
    const result = await advanceMissionDelivery(deps, { ...store.missions.get(missionId)! }, async () => ({ workbook: output, notes: NOTES }));
    if (typeof result === "string") throw new Error(result);
    return { money, store, approved, receipt: result.receipt as Record<string, any>, bound: money.attempts.get(approved.jobId)?.delivery as Record<string, any> | undefined };
  }

  it("the 410-tweet sample settles 197 with sample_keys bound (410 = billable_units, sha matches); continuationPlan accepts the receipt: 90 rows at u for 43, the sample's tweets never again; 197 + 43 = 240 [continuation_rest_only]", async () => {
    const s = sampleVersionOf(structuredClone(STORED), 226);
    if (!s.ok) throw new Error(s.reason);
    const sample = s.version.plan;
    const delivered = Array.from({ length: 410 }, (_, i) => tweet(i + 1));
    const d = await deliverOn(SRC, sample, delivered);
    expect(d.approved).toMatchObject({ reservePoints: 226, unitPricePoints: U });
    // P1-1: the proof is bound for a compiled delivery: one identity per billable tweet, the sha of exactly those keys, in the receipt and in the binding
    expect(d.receipt).toMatchObject({ kind: "settled", physical_units: 410, billable_units: 410, charged_credits: 197 });
    expect(d.receipt.sample_keys).toHaveLength(d.receipt.billable_units);
    expect(d.receipt.sample_keys_sha).toBe(sampleKeysSha(d.receipt.sample_keys));
    expect(d.bound).toMatchObject({ sample_keys: d.receipt.sample_keys, sample_keys_sha: d.receipt.sample_keys_sha });
    expect(new Set(d.receipt.sample_keys.flat())).toEqual(new Set(delivered.flatMap((r) => deliveryKeysOf(r))));
    expect(chargeForDelivered(410, U)).toBe(197);

    // the source is completed; the SQL marker and terms are the ones continue_sample_atomic / sample_terms give for this receipt (real-PG proof: tests/sql/trial-sample-compiled.local-pg.test.ts)
    Object.assign(d.store.missions.get(SRC)!, { status: "completed" });
    const marker = { of: SRC, rows: 90, unit_points: U, full_price_points: 240, prior_rows: 410, prior_charged: 197, remainder_points: 43, proof_sha: d.receipt.sample_keys_sha };
    const id = continuationIdOf(SRC);
    d.store.missions.set(id, newMission({ id, user_id: USER, status: "planning", request_text: "طلب تجريبي", plan: { sampleContinuation: marker } } as never));
    const { of: _of, ...terms } = marker;
    const client = {
      rpc: async (fn: string) => (fn === "sample_terms" ? { data: { complete: true, user_id: USER, at: "2026-12-14T10:00:00.000Z", ...terms }, error: null } : { data: null, error: { message: fn } }),
      from: () => { const q: any = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: { job_id: d.approved.jobId, binding: d.bound, billable_units: d.receipt.billable_units }, error: null }) }; return q; },
    };
    const refused: string[] = [];
    let published: Record<string, any> | null = null;
    expect(await continuationByCode({ store: d.store, client, log: (l) => refused.push(l) }, d.store.missions.get(id)!, async (patch) => { published = patch; })).toBe(true);
    expect(refused).toEqual([]);
    const cont = published!.plan as PricedPlan;
    expect(published!.status).toBe("plan_ready");
    expect(cont.stages[0].planned_rows).toBe(90);
    expect(cont.price_pin).toEqual({ kind: "continuation", ...marker });
    expect([cont.price.unitPricePoints, cont.price.reservePoints, cont.price.maxChargePoints, cont.price.deliveredRows]).toEqual([U, 43, 43, 90]);
    expect(cont.prior_delivery).toMatchObject({ missions: 1, items: 410 });
    // HoCR P2-4 (R1): the continuation keeps the stored compiled mark byte for byte
    expect(cont.compiled).toEqual(STORED.compiled);

    // the engine's ingest with the approved prior-delivery file: no sample tweet (by id or by its link only) is taken again; the new ones are
    const matcher = await loadApprovedPriorDelivery(d.store, id, cont.prior_delivery!);
    expect(matcher).not.toBeNull();
    const items = await ItemStore.open(d.store, id);
    const capped = withPromiseCaps(cont);
    const again = [...delivered.slice(0, 5), ...delivered.slice(5, 8).map((r) => ({ id: `other_${r.id}`, text: r.text, link: r.link }))];
    const fresh = Array.from({ length: 4 }, (_, i) => tweet(1000 + i));
    await ingestRows({ items, plan: capped, addEvent: async () => undefined, priorDelivered: matcher! } as never, capped.stages[0], [...again, ...fresh], { silent: true, idField: null, raw: true });
    const seen = items.snapshotOfMemory();
    const taken = [...seen.acceptedRows(capped.stages[0].key), ...items.pendingItems(capped.stages[0].key).map((x) => x.row), ...items.uncheckedItems(capped.stages[0].key).map((x) => x.row)].map((r: any) => String(r.id));
    for (const r of again) expect(taken).not.toContain(r.id);
    expect(items.counts(capped.stages[0].key).excludedByReason.already_delivered).toBe(again.length);

    // D-0600: the continuation settles only new rows, at most its remainder; the sample's tweets are never billed again
    const rest = Array.from({ length: 90 }, (_, i) => tweet(2000 + i));
    const c = await deliverOn(id, cont, rest, d.store);
    expect(c.approved).toMatchObject({ reservePoints: 43, unitPricePoints: U });
    expect(c.receipt).toMatchObject({ kind: "settled", billable_units: 90 });
    expect(c.receipt.sample_keys).toBeUndefined();
    expect(c.receipt.charged_credits).toBeLessThanOrEqual(43);
    expect(d.receipt.charged_credits + c.receipt.charged_credits).toBeLessThanOrEqual(240);
    expect(d.receipt.charged_credits + marker.remainder_points).toBe(240);
  });
});

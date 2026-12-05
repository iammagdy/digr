import { vi, expect } from "vitest";
import { planStageWeights, weightedSettlementCharge } from "../../src/lib/agentMission/stageWeights";
import { independentStageCharge } from "./independentStageCharge";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import ExcelJS from "exceljs";
import { createMemoryDb, type MemoryDb } from "./memoryDb";
import { fakeMoneyClient, withAtomicMissionApproval } from "./agentMoney";
import { fakeRecorder, NOT_ADMIN, USER_ID } from "./agentHarness";
import { loadTregCatalog } from "../../src/lib/treg/catalog";
import { createFakeDriver, type FakeStep } from "../../agent/src/fakeDriver";
import { createMemoryStore, newMission, type MemoryStore } from "../../agent/src/memoryStore";
import { runExecution, runPlanning, type RunnerDeps } from "../../agent/src/runMission";
import { countProofFromWords, seedCountConfirmation } from "./countSeed";
import type { CountProof } from "../../src/lib/agentMission/countEvidence";
import { DEFAULT_PEOPLE_PER_PARENT } from "../../src/lib/agentMission/quantity";
import type { MissionRecord } from "../../agent/src/types";
import type { TregCallOptions, TregCallResult } from "../../src/functions/shared/tregClient";
import type { AccountAccess } from "../../src/lib/treg/dataPolicy";
import type { PricedPlan } from "../../src/lib/agentMission/plan";
import { agentChatTurn } from "../../src/lib/agentMission/chatTurn";
import { approveForCustomer, loadCustomerMission } from "../../src/lib/agentMission/customerActions";
import { storedBriefOf } from "../../src/lib/agentMission/researchBrief";
import { checkCustomerText } from "../../src/lib/agentMission/text";
import { repriceStoredPlan } from "../../src/lib/agentMission/lifecycle";
import type { CustomerMissionView } from "../../src/lib/agentMission/customerView";
import type { MissionNoticeFacts, MissionNoticeKind } from "../../src/lib/agentMission/notices";

/**
 * THE REPLAY HARNESS: a whole customer mission with ZERO real provider calls, end to end through the same code the site and the worker run:
 *
 *   the chat turn creates the mission  ->  the worker claims it and PLANS it with a fake model transcript against fake provider answers  ->  the customer's card is read through the customer
 *   API function  ->  the customer approves (the existing money functions, faked with the real arithmetic)  ->  the worker EXECUTES it (fake transcript, fake answers)  ->  settlement  ->  the
 *   files and the notice  ->  the customer's final view.
 *
 * `fetch` is stubbed to throw: a real network call from anywhere is a failure. The provider's answers are handed out in the order the calls are made (planning first, then execution).
 */
export interface ReplayInput {
  /** The customer's words in the chat. */
  request: string;
  /** Fake model transcript of the planning phase. */
  planning: FakeStep[];
  /** Fake model transcript of the execution phase, built from the approved plan. */
  execution: (plan: PricedPlan) => FakeStep[];
  /** Fake provider answers, in call order: planning calls first, then execution calls. */
  answers: Array<TregCallResult | ((o: TregCallOptions) => TregCallResult)>;
  access?: AccountAccess;
  balance?: number;
  models?: { planning: string; execution: string };
  /** The fake Context.dev / Firecrawl (tests/helpers/fakeContextDev.ts): when given, the agent has the web tools and its provider keys resolve to a test value. */
  web?: { fetchFn: ReturnType<typeof vi.fn>; requests: Array<{ url: string; body: any }> };
  /** Extra setup of the worker's dependencies. */
  deps?: (base: RunnerDeps) => RunnerDeps;
  /** The mission's store (default: the in-memory one). The stale-read store of cdnStaleStore.ts gives the real storage's read semantics. */
  makeStore?: () => MemoryStore;
  /** Runs after the customer read the card and before they approve (the plan editor, a second card read): the plan the worker then executes is the stored one at that moment. */
  beforeApproval?: (ctx: { client: any; missionId: string; db: MemoryDb; store: MemoryStore }) => Promise<void>;
  /** Runs before the chat turn (seed the chat's settings, e.g. brief mode, or the conversation's earlier messages). */
  beforeChat?: (db: MemoryDb) => void;
  /** A multi-part request makes several missions in one turn: the one this replay drives (default: the turn's first). The others stay as the chat left them. */
  chooseMission?: (turn: { missionId: string; extraMissions?: Array<{ id: string; contentAr?: string }> }, db: MemoryDb) => string;
  /** DT-20261205-size-one-pr (D-0468): the count the customer confirmed before planning (default: the count the request's own words state; null: none). Worlds whose subject is not the count. */
  countProof?: CountProof | null;
}

export interface ReplayResult {
  db: MemoryDb;
  store: MemoryStore;
  money: ReturnType<typeof fakeMoneyClient>;
  rec: ReturnType<typeof fakeRecorder>;
  call: ReturnType<typeof vi.fn>;
  web: ReplayInput["web"];
  missionId: string;
  mission: MissionRecord;
  plannedPlan: PricedPlan;
  /** What the customer's card showed when the plan was ready. */
  planView: CustomerMissionView;
  /** The final view after execution. */
  finalView: CustomerMissionView;
  notices: Array<{ kind: MissionNoticeKind; facts: MissionNoticeFacts; jobId: string | null }>;
  planningDriver: ReturnType<typeof createFakeDriver>;
  executionDriver: ReturnType<typeof createFakeDriver>;
  initialBalance: number;
  /** Every customer-API answer the replay read (strings only checked by assertCustomerSafe). */
  customerAnswers: unknown[];
}

export const REPLAY_USER = USER_ID;
const MODELS = { planning: "claude-haiku-5-5", execution: "claude-haiku-5-5" };

/** A client over the memory database and the money fake, with a record of every table written. */
export function replayClient(db: MemoryDb, money: ReturnType<typeof fakeMoneyClient>) {
  const written: string[] = [];
  const client: any = {
    from: (t: string) => {
      if (t === "credit_ledger") db.tables.set(t, money.ledger.map((row) => ({ ...row, user_id: REPLAY_USER })));
      const b = db.from(t); for (const m of ["insert", "update", "upsert"]) { const o = b[m]; b[m] = (...a: any[]) => { written.push(t); return o(...a); }; } return b; },
    rpc: withAtomicMissionApproval(db, money).rpc,
    storage: { from: (bucket: string) => ({ createSignedUrl: async (p: string) => ({ data: { signedUrl: `https://signed.example/${bucket}/${p}` }, error: null }) }) },
  };
  return { client, written };
}

export async function replay(input: ReplayInput): Promise<ReplayResult> {
  vi.stubGlobal("fetch", () => { throw new Error("a real network call was attempted"); });
  const db = createMemoryDb();
  const money = fakeMoneyClient({ balance: input.balance });
  const initialBalance = money.balance();
  const store = input.makeStore ? input.makeStore() : createMemoryStore();
  money.bindDeliveryMissions({
    get: (id) => store.missions.get(id),
    park: (id, due) => Object.assign(store.missions.get(id)!, { status: "approved", worker_id: null, lease_until: due }),
  });
  const { client } = replayClient(db, money);
  const rec = fakeRecorder({ dailyCapUsd: 5 });
  const queue = [...input.answers];
  const call = vi.fn(async (o: TregCallOptions) => { const n = queue.shift(); if (!n) throw new Error(`no fake provider answer left for ${o.endpointId}`); return typeof n === "function" ? n(o) : n; });
  const notices: ReplayResult["notices"] = [];
  const customerAnswers: unknown[] = [];

  // the worker's events and calls are mirrored into the tables the customer API reads
  let eventSeq = 0;
  const addEvent = store.addEvent.bind(store);
  store.addEvent = async (missionId, event) => {
    await addEvent(missionId, event);
    const stored = store.events[store.events.length - 1];
    db.rows("mission_events").push({ id: (eventSeq += 1), mission_id: missionId, kind: stored.kind, message_ar: stored.message_ar, counts: stored.counts ?? {}, created_at: new Date(Date.now() + eventSeq).toISOString() });
  };
  const addCall = store.addCall.bind(store);
  store.addCall = async (row) => { await addCall(row); db.rows("mission_calls").push({ ...row }); };
  db.seed("agent_worker_heartbeat", [{ worker_id: "w_replay", beat_at: new Date().toISOString() }]);

  // 1. the chat turn
  db.seed("conversations", [{ id: "conv1", user_id: REPLAY_USER, title: "محادثة جديدة" }]);
  db.seed("messages", [{ id: "u1", conversation_id: "conv1", role: "user", user_id: REPLAY_USER }, { id: "a1", conversation_id: "conv1", role: "assistant", user_id: REPLAY_USER }]);
  input.beforeChat?.(db);
  const turn = await agentChatTurn({ sb: client, userId: REPLAY_USER, conversationId: "conv1", userMsgId: "u1", assistantMsgId: "a1", message: input.request, conversationTitle: "محادثة جديدة" });
  if (!turn.ok) throw new Error(`the chat turn did not create a mission: ${turn.contentAr}`);
  const missionId = input.chooseMission ? input.chooseMission(turn, db) : turn.missionId;
  const row = db.rows("missions").find((m) => m.id === missionId)!;
  Object.assign(row, { created_at: new Date().toISOString(), updated_at: new Date().toISOString() }, Object.fromEntries(Object.entries(newMission({ id: missionId, user_id: REPLAY_USER })).filter(([k]) => row[k] === undefined)));
  store.missions.set(missionId, row as MissionRecord);

  const base = (driver: ReturnType<typeof createFakeDriver>): RunnerDeps => ({
    store, client, catalog: loadTregCatalog(), driver, recorder: rec.recorder, commit: rec.commit, call: call as any, models: input.models ?? MODELS,
    resolveAccess: async () => input.access ?? NOT_ADMIN,
    notify: async (n) => { notices.push({ kind: n.kind, facts: n.facts, jobId: n.jobId }); },
    // the brief the chat stored with the mission's card, read as the worker reads it (main.ts): only used while capability_discovery_v1 is on
    readMissionBrief: async (missionId, userId) => storedBriefOf(db.rows("messages").filter((m: any) => m.role === "assistant" && m.user_id === userId && m.plan?.agentMissionId === missionId).pop()?.plan ?? null),
    ...(input.web ? { providerKey: async () => "test-provider-key", fetchFn: input.web.fetchFn as any } : {}),
  });
  const wire = (driver: ReturnType<typeof createFakeDriver>) => (input.deps ? input.deps(base(driver)) : base(driver));

  // 2. the worker plans it
  const claimedForPlanning = await store.claimMission("w_replay", 120);
  expect(claimedForPlanning?.id).toBe(missionId);
  expect(claimedForPlanning?.status).toBe("planning");
  const planningDriver = createFakeDriver(input.planning);
  // PR B (round 18): a world whose planning ran through the deleted model path loads the STORED result of that planning (tests/fixtures/stored-plans: the plan, the pages, the call log and the events the planning left, captured once from the code of #364, keyed by the test's name) and goes on from the card: approval, execution, settlement, files are the code under test, with every assertion of the test kept.
  const stored0 = storedPlanning(nextStoredName(expect.getState().currentTestName ?? ""), missionId);
  if (stored0) {
    for (let i = 0; i < stored0.planningProviderCalls; i += 1) queue.shift();
    Object.assign(store.missions.get(missionId)!, stored0.mission, { id: missionId, user_id: REPLAY_USER });
    for (const [k, v] of Object.entries(stored0.files)) store.files.set(k, v);
    for (const c of stored0.calls) await store.addCall(c);
    for (const e of stored0.events) await store.addEvent(missionId, { kind: e.kind, message_ar: e.message_ar, ...(e.counts ? { counts: e.counts } : {}) } as never);
  } else {
    const proof = input.countProof === undefined ? countProofFromWords(input.request) : input.countProof;
    if (proof) await seedCountConfirmation(store, missionId, store.missions.get(missionId)!.request_text, { ...proof, ...(proof.per_company === undefined && input.countProof === undefined ? { per_company: DEFAULT_PEOPLE_PER_PARENT } : {}) });
    await runPlanning(wire(planningDriver), store.missions.get(missionId)!);
  }
  const planned = store.missions.get(missionId)!;
  if (planned.status !== "plan_ready" || !planned.plan) throw new Error(`planning did not end with a plan (status ${planned.status}; ${JSON.stringify(planningDriver.results.slice(-2))})`);

  // 3. the customer reads the card
  const planLoad = await loadCustomerMission(client, { id: missionId, userId: REPLAY_USER });
  if (!planLoad.ok) throw new Error("the customer could not read the mission");
  customerAnswers.push(planLoad);

  if (input.beforeApproval) await input.beforeApproval({ client, missionId, db, store });
  const shown = input.beforeApproval ? await loadCustomerMission(client, { id: missionId, userId: REPLAY_USER }) : planLoad;
  if (!shown.ok) throw new Error("the updated card could not be read");
  const stored = store.missions.get(missionId)!;
  // the plan the customer approves is the stored one (a plan edit may have replaced it)
  const approvedPlan = (stored.plan ?? planned.plan) as PricedPlan;

  // 4. the customer approves
  const approved = await approveForCustomer(client, { id: missionId, userId: REPLAY_USER, isGuest: false, emailVerified: true, approvalVersion: shown.view.approvalVersion });
  if (!approved.ok) throw new Error(`approval failed: ${approved.error}`);

  // 5. the worker executes it
  const claimedForExecution = await store.claimMission("w_replay", 120);
  expect(claimedForExecution?.status).toBe("executing");
  const executionDriver = createFakeDriver(input.execution(approvedPlan), { costUsd: 0.004 });
  await runExecution(wire(executionDriver), store.missions.get(missionId)!);
  const mission = store.missions.get(missionId)!;

  const finalLoad = await loadCustomerMission(client, { id: missionId, userId: REPLAY_USER });
  if (!finalLoad.ok) throw new Error("the customer could not read the final mission");
  customerAnswers.push(finalLoad);

  return { db, store, money, rec, call, web: input.web, missionId, mission, plannedPlan: approvedPlan, planView: planLoad.view, finalView: finalLoad.view, notices, planningDriver, executionDriver, initialBalance, customerAnswers };
}

const INTERNAL = /(treg|firecrawl|context\.dev|contextdev|anyapi|crawl4ai|litescrape|aiark|aviato|blitz|limadata|justoneapi|scrapecreators|tomba|\bx\.x\.|endpoint|call_\d{4}|out_\d{4}|msn_[a-z0-9]{6}|job_quote|quote_|USD|\$|measured_|worker_id)/i;

function strings(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) for (const v of value) strings(v, out);
  else if (value && typeof value === "object") for (const v of Object.values(value)) strings(v, out);
  return out;
}

/** What EVERY replay must show: the same invariants the owner asked for, checked on the real end state. */
export function assertReplayInvariants(r: ReplayResult, options: { expectDelivered?: number; expectStatus?: string } = {}): void {
  const m = r.mission;
  // nothing real: the provider was only ever called through the fake
  expect(r.call.mock.calls.length + (r.web?.fetchFn.mock.calls.length ?? 0)).toBeGreaterThan(0);
  // every event the worker wrote is Arabic only with no ASCII digit; the numbers are in the counts
  for (const e of r.store.events) {
    expect(checkCustomerText(e.message_ar, { maxChars: 1100 }).issues, e.message_ar).toEqual([]);
    expect(e.message_ar).not.toMatch(/[0-9]/);
    for (const [k, v] of Object.entries(e.counts ?? {})) { expect(k).toMatch(/^[a-z][a-z0-9_]*$/); expect(typeof v).toBe("number"); }
  }
  // the customer's two answers carry no endpoint, provider, id or dollar amount in any label or line (sample cells are data and are excluded)
  for (const a of r.customerAnswers as Array<{ view: CustomerMissionView }>) {
    const v = a.view;
    const labels = [v.summaryAr, v.priceLineAr, v.queueLineAr, v.currentLineAr, v.delayAr, v.remainingAr, v.closePageAr, v.resultSummaryAr, ...v.resultLinesAr, ...v.steps.flatMap((s) => [s.titleAr, s.detailAr, s.countAr]), ...v.stages.flatMap((s) => [s.titleAr, s.rowsAr, s.noteAr]), ...(v.samples ? [v.samples.stageTitleAr, ...v.samples.columns.map((c) => c.titleAr)] : []), ...v.files.map((f) => f.labelAr)].filter((x): x is string => typeof x === "string" && x.length > 0);
    for (const text of labels) { expect(text, text).not.toMatch(INTERNAL); expect(checkCustomerText(text, { maxChars: 1100 }).issues, text).toEqual([]); expect(text).not.toMatch(/[0-9]/); }
    // the card's stages add up to its total
    expect(v.stages.filter((s) => s.deliver).reduce((n, s) => n + s.rows, 0)).toBe(v.totalRows);
    expect(v.samples === null || (v.samples.rows.length >= 1 && v.samples.rows.length <= 3)).toBe(true);
    expect(JSON.stringify(strings(v.samples?.columns ?? []))).not.toMatch(/معرّ?ف/);
  }
  // the money: price by code from the measured cost, reserve x1.15, charge = ceil(delivered x unit) never above the reserve, the rest released; only the existing functions
  const plan = m.plan!;
  const price = repriceStoredPlan(plan);
  expect(price.unitPricePoints).toBe(plan.price.unitPricePoints);
  expect(price.reservePoints).toBe(plan.price.reservePoints);
  // the one pricing rule: the rule's unit is (provider + model cost) per delivered row x 5,500; the job stores the larger of it and the minimum spread over the volume; the reserve is max(minimum, ceil(volume x rule unit x 1.15))
  const ruleUnit = price.ruleUnitPoints ?? price.unitPricePoints;
  expect(Math.abs(ruleUnit - price.costPerFinalRowUsd * 5500)).toBeLessThan(0.0000011);
  expect(price.unitPricePoints).toBeGreaterThanOrEqual(ruleUnit);
  expect(price.reservePoints).toBe(Math.max(price.minChargePoints ?? 0, Math.ceil(Math.round(price.deliveredRows * ruleUnit * 1e6 * 1.15) / 1e6 - 1e-9)));
  expect(price.reservePoints).toBeLessThanOrEqual(25_000);
  expect(new Set(r.money.rpcCalls.map((c) => c.name))).toEqual(new Set(["create_quote_atomic", "accept_quote_atomic", "claim_job_chunk", "claim_agent_delivery_attempt_atomic", "finalize_agent_delivery_atomic"]));
  assertBoundReplay(r);
  const delivered = Number(m.delivered_units);
  if (options.expectDelivered !== undefined) expect(delivered).toBe(options.expectDelivered);
  expect(delivered).toBeLessThanOrEqual(price.deliveredRows);
  // D-0117 (DT-20261119-06 PART B): the settlement charges the BILLABLE rows (a person with none of the asked contacts is delivered but not charged); the count recorded for the job is the last complete_chunk's. It is never above the delivered rows
  const completed = [...r.money.legacyMoneyTrace()].reverse().find((c) => c.name === "complete_chunk");
  const billable = completed ? Number((completed.args as Record<string, unknown>).p_new_delivered_units) : delivered;
  expect(billable).toBeLessThanOrEqual(delivered);
  const oneUnit = Math.min(Math.ceil(Math.round(billable * price.unitPricePoints * 1e6) / 1e6 - 1e-9), price.reservePoints);
  // DT-20261203-blended-settle (D-0429): a mixed card whose delivery the stage weights make cheaper is charged by weight (the worker states the split, which adds up to the billable rows and never
  // passes a stage's rows in the file); any other delivery keeps the one unit. Never above the one-unit charge.
  const receipt = [...r.money.receipts.values()][0] as { stage_billable?: Record<string, number>; counts?: Record<string, number> } | undefined;
  const weights = planStageWeights(plan);
  const split = receipt?.stage_billable;
  if (split) {
    expect(weights).not.toBeNull();
    expect(Object.values(split).reduce((n, v) => n + v, 0)).toBe(billable);
    for (const [key, n] of Object.entries(split)) expect(n).toBeLessThanOrEqual(receipt?.counts?.[key] ?? 0);
  }
  // the pin is computed by the independent helper (raw plan fields, not the production weights) and the production arithmetic must agree with it
  const expectedCharge = split && weights ? independentStageCharge(plan as never, price.unitPricePoints, price.reservePoints, split) : oneUnit;
  if (split && weights) expect(weightedSettlementCharge({ unitPricePoints: price.unitPricePoints, weights, billable: split, reservedPoints: price.reservePoints })).toBe(expectedCharge);
  if (split) expect(expectedCharge).toBeLessThan(oneUnit);
  expect(m.charged_points).toBe(expectedCharge);
  expect(r.money.balance()).toBe(r.initialBalance - expectedCharge);
  expect(r.money.ledger.filter((l) => l.type === "reserve")).toHaveLength(1);
  expect(r.money.ledger.filter((l) => l.type === "release")).toHaveLength(1);
  // every execution call was recorded against the job; every call was committed with its actual charge
  expect(r.rec.rows.filter((x) => x.jobId !== null).every((x) => x.jobId === m.job_id)).toBe(true);
  expect(r.rec.rows.every((x) => x.committedUsd !== null)).toBe(true);
  // the notice the customer gets when it ends
  expect(r.notices).toHaveLength(1);
  expect(r.notices[0].kind).toBe(options.expectStatus === "partial" ? "partial" : "completed");
  expect(r.notices[0].facts).toMatchObject({ delivered, hasJob: true });
  expect(m.status).toBe("completed");
}

/** Reads the delivered workbook back. */
export async function readWorkbook(r: ReplayResult): Promise<ExcelJS.Workbook> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(((await r.store.getFileBytes(r.missionId, "result/result.xlsx")) as unknown) as ArrayBuffer);
  return wb;
}

/** Paged fake answers for an endpoint that returns `perPage` rows a call and a cursor: `make(offset, n)` builds the page body. */
export function pagedAnswers(total: number, perPage: number, costUsd: number, make: (offset: number, n: number, nextCursor: string | null) => unknown, tregResult: (data: unknown, cost: number) => TregCallResult): TregCallResult[] {
  const out: TregCallResult[] = [];
  for (let offset = 0; offset < total; offset += perPage) {
    const n = Math.min(perPage, total - offset);
    out.push(tregResult(make(offset, n, offset + n < total ? `cur_${offset + n}` : null), costUsd));
  }
  return out;
}

/** A model review that accepts every row it is given (a fixture whose rows the rule sends to the check: the companies of a sector, whose names do not all say it). Its tokens are small and counted like any review's. */
export const approvingReview = async ({ user }: { user: string }) => ({ text: JSON.stringify(Array((user.match(/^\d+\./gm) ?? []).length).fill(1)), usage: { input_tokens: 400, output_tokens: 20 } });

/** The stored planning of the test that is running (null when none was stored): the captured snapshot with the capture's mission id replaced by this run's. */
function storedPlanning(testName: string, missionId: string): { planningProviderCalls: number; mission: Record<string, unknown>; files: Record<string, string>; calls: any[]; events: any[] } | null {
  const file = new URL(`../fixtures/stored-plans/${createHash("sha1").update(testName).digest("hex").slice(0, 16)}.json`, import.meta.url);
  if (!existsSync(file)) return null;
  const text = readFileSync(file, "utf8");
  const snap = JSON.parse(text) as { mission: { id: string } };
  return JSON.parse(text.split(snap.mission.id).join(missionId));
}

/** The stored planning is keyed by the test's name and the number of the replay inside that test (a test may run several worlds). */
const replaysSeen = new Map<string, number>();
function nextStoredName(testName: string): string {
  const n = (replaysSeen.get(testName) ?? 0) + 1;
  replaysSeen.set(testName, n);
  return `${testName}#${n}`;
}


export function assertBoundReplay(r: ReplayResult): void {
  const mission = r.mission;
  const job = r.money.jobs.get(mission.job_id!);
  const receipt = r.money.receipts.get(mission.job_id!);
  const call = r.money.rpcCalls.find((entry) => entry.name === "finalize_agent_delivery_atomic");
  expect(receipt).toMatchObject({ job_id: mission.job_id, mission_id: mission.id, physical_units: mission.delivered_units, billable_units: job?.delivered_units, charged_credits: mission.charged_points });
  const permit = r.money.rpcCalls.find((entry) => entry.name === "claim_agent_delivery_attempt_atomic" &&
    entry.args.p_operation === "claim" && entry.args.p_trial_id === call?.args.p_trial_id);
  expect(permit?.args.p_worker_id).toMatch(/\S/);
  expect(call?.args).toMatchObject({ p_mission_id: mission.id, p_worker_id: permit?.args.p_worker_id, p_mode: "deliver", p_delivery: { job_id: mission.job_id, physical_units: mission.delivered_units, billable_units: job?.delivered_units } });
  expect(call?.args.p_trial_id).toMatch(/^[a-f0-9-]{36}$/);
  const xlsx = r.store.files.get(`${mission.id}/result/result.xlsx`);
  if (xlsx) {
    const hash = createHash("sha256").update(xlsx).digest("hex");
    const prefix = `${mission.user_id}/${mission.job_id}/sealed/${hash}`;
    expect(call?.args.p_delivery).toMatchObject({ xlsx_sha: hash, xlsx_path: `${prefix}/result.xlsx`, csv_path: `${prefix}/result.csv` });
  }
  const ledger = r.money.ledger.filter((row) => row.job_id === mission.job_id).map((row) => [row.type, row.delta]);
  expect(ledger).toEqual([["reserve", -Number(mission.reserved_points)], ["release", mission.reserved_points],
    ...(mission.charged_points ? [["charge", -mission.charged_points]] : [])]);
}

/**
 * DT-20261203-blended-settle (D-0429): the charge of a replay whose delivery the stage weights make cheaper. `split` is the billable rows per stage the test EXPECTS (it must equal what the worker stated);
 * the charge is computed by the independent helper (tests/helpers/independentStageCharge.ts) from the plan's raw stage fields, never read from the result.
 */
export function weightedChargeOf(r: ReplayResult, split: Record<string, number>): number {
  const receipt = [...r.money.receipts.values()][0] as { stage_billable?: Record<string, number> } | undefined;
  expect(receipt?.stage_billable).toEqual(split);
  const m = r.mission as unknown as { plan: Parameters<typeof planStageWeights>[0]; unit_price_points: number; reserved_points: number };
  expect(planStageWeights(m.plan)).not.toBeNull();
  return independentStageCharge(m.plan as never, Number(m.unit_price_points), Number(m.reserved_points), split);
}

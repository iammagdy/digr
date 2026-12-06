import { randomBytes } from "node:crypto";
import { REDESIGN_FLAGS_KEY, REDESIGN_MODES, isRedesignType, isSocialPlatform, normalizeRedesignFlags, readPlatformFlags, type RedesignMode } from "./redesignFlags";
import { AGENT_SOURCE_MEASURE_WINDOW_MS, AGENT_ALLOWED_MODELS, AGENT_DYNO_MEMORY_MB, AGENT_BUCKET, AGENT_HEARTBEAT_TABLE, AGENT_SETTINGS_TABLE, AGENT_TEST_ACCOUNT_EMAIL, MISSION_CALLS_TABLE, MISSION_EVENTS_TABLE, MISSION_TABLE, PLANNING_MODEL_SETTING_KEY, SOCIAL_DISCOVERY_SETTING_KEY } from "./constants";
import { memoryWarning } from "./concurrency";
import { latestBeat, workerAlive } from "./heartbeat";
import { approveMissionOnce } from "./approval";
import { llmCapAllowsApproval } from "./llmCapGate";
import { ADDON_MARKER_COLUMN, hasAddonMarker, withoutMarkerColumn } from "./addonMarker";
import { EXPIRED_SOCIAL_PLAN_AR, isStaleSocialPlan } from "./staleSocialPlan";
import { modelPlanningForTests } from "./testSeam";
import { repriceStoredPlan } from "./lifecycle";
import { customerPlanView, type PricedPlan } from "./plan";
import { sourceHealth, statsFromCalls, type RecordedCallFact } from "./sourceRanking";
import { missionDownloadName } from "./fileNames";
import { eventsOf as freeRerunEventsOf, holdRequestId as freeRerunHoldRequestId } from "./freeRerun";
import { FREE_RERUN_HOLD_GRANT, isFreeRerunEvents } from "./freeRerunMark";
import { grantCreditAsAdmin } from "../server/adminCredit";
import { DEFAULT_MISSION_PRICING_SETTINGS, MISSION_PRICING_SETTING_KEY, missionPricingSettingsProblemAr, normalizeMissionPricingSettings, type MissionPricingSettings } from "../missionPricing";

/**
 * What the admin page «الوكيل» does, on the server, with the service-role client. The page is for ONE account only in Phase A: the test account iam.magdy+1@outlook.com.
 * Nothing here writes a money table: approving goes through approveMission (the existing functions), and the worker settles.
 */
export type ActionResult<T = Record<string, unknown>> = ({ ok: true } & T) | { ok: false; status: number; error: string };
const bad = (status: number, error: string): { ok: false; status: number; error: string } => ({ ok: false, status, error });
/** The admin page's line when the daily model cap refuses an approval (admin only, never a customer screen). */
export const LLM_CAP_ADMIN_AR = "الحد اليومي لاستهلاك النموذج مكتمل؛ أعد المحاولة لاحقًا.";

const MIN_TEXT = 3;
const MAX_TEXT = 4000;
/** Missions that may be listed at once. */
const LIST_LIMIT = 20;
/**
 * MONEY PR 7e (docs/MONEY-PR-7A.md section 17): a review, review-fix or edit request of a DELIVERED file is a row of the missions table whose plan is `{ addon }`. This page is the RESEARCH missions' page: its answer, cancel and approve are refused for such a row
 * (before any account lookup, claim or money function, changing nothing), and the lists mark it `is_addon` so the page labels it and offers no research action. The add-on has its own approval and its own cancel.
 */
const ADDON_ROW_REFUSAL_AR = "هذا طلب مراجعة أو تعديل على ملف سُلّم، وليس مهمة بحث؛ لا يُجاب ولا يُعتمد ولا يُلغى من هذه الصفحة.";

/** The id of the test account, found by its e-mail in profiles (read only). Null when the account does not exist. */
export async function findTestAccount(client: any): Promise<{ id: string; email: string } | null> {
  const { data, error } = await client.from("profiles").select("id,email").eq("email", AGENT_TEST_ACCOUNT_EMAIL).maybeSingle();
  if (error || !data?.id) return null;
  if (String(data.email).toLowerCase() !== AGENT_TEST_ACCOUNT_EMAIL) return null;
  return { id: String(data.id), email: AGENT_TEST_ACCOUNT_EMAIL };
}

export async function createMission(client: any, input: { adminId: string; text: unknown }): Promise<ActionResult<{ id: string }>> {
  const text = String(input.text ?? "").replace(/\s+/g, " ").trim();
  if (text.length < MIN_TEXT) return bad(400, "اكتب نص المهمة.");
  if (text.length > MAX_TEXT) return bad(400, "نص المهمة أطول من المسموح.");
  const account = await findTestAccount(client);
  if (!account) return bad(404, "حساب الاختبار غير موجود.");
  const id = `msn_${randomBytes(10).toString("hex")}`;
  const { error } = await client.from(MISSION_TABLE).insert({ id, user_id: account.id, created_by: input.adminId, request_text: text, status: "queued" });
  if (error) return bad(500, "تعذّر إنشاء المهمة (هل طُبّق SQL الوكيل؟).");
  return { ok: true, id };
}

export async function answerQuestion(client: any, input: { id: string; text: unknown }): Promise<ActionResult> {
  const text = String(input.text ?? "").replace(/\s+/g, " ").trim();
  if (text.length < 1 || text.length > 1000) return bad(400, "اكتب الإجابة.");
  const { data } = await client.from(MISSION_TABLE).select(`id,status,${ADDON_MARKER_COLUMN}`).eq("id", input.id).maybeSingle();
  if (!data) return bad(404, "المهمة غير موجودة.");
  if (hasAddonMarker(data)) return bad(409, ADDON_ROW_REFUSAL_AR);
  if (data.status !== "needs_input") return bad(409, "المهمة لا تنتظر إجابة.");
  const upd = await client.from(MISSION_TABLE).update({ answer_text: text, status: "queued", question_ar: null, worker_id: null, lease_until: null, updated_at: new Date().toISOString() }).eq("id", input.id).eq("status", "needs_input");
  if (upd.error) return bad(500, "تعذّر حفظ الإجابة.");
  await client.from(MISSION_EVENTS_TABLE).insert({ mission_id: input.id, kind: "answer", message_ar: "وصلت إجابتك وعاد الوكيل إلى التخطيط." });
  return { ok: true };
}

export async function cancelMission(client: any, input: { id: string }): Promise<ActionResult> {
  const { data } = await client.from(MISSION_TABLE).select(`id,status,${ADDON_MARKER_COLUMN}`).eq("id", input.id).maybeSingle();
  if (!data) return bad(404, "المهمة غير موجودة.");
  if (hasAddonMarker(data)) return bad(409, ADDON_ROW_REFUSAL_AR);
  // before approval nothing is held: cancelling is just a status. An approved or executing mission holds money; the worker settles or releases it, so it cannot be cancelled here.
  if (!["queued", "needs_input", "plan_ready"].includes(data.status)) return bad(409, "لا يمكن إلغاء مهمة قيد التنفيذ أو معتمدة؛ ينتهي حجزها بالتسوية.");
  const upd = await client.from(MISSION_TABLE).update({ status: "cancelled", updated_at: new Date().toISOString() }).eq("id", input.id).in("status", ["queued", "needs_input", "plan_ready"]);
  if (upd.error) return bad(500, "تعذّر الإلغاء.");
  return { ok: true };
}

/** Approve: the shared approval path (claim, re-price by code, reserve through the existing functions), then hands the mission to the worker. */
export async function approvePlan(client: any, input: { id: string; adminId: string }): Promise<ActionResult<{ jobId: string; reservePoints: number; unitPricePoints: number }>> {
  const { data: mission } = await client.from(MISSION_TABLE).select("id,user_id,status,plan").eq("id", input.id).maybeSingle();
  if (!mission) return bad(404, "المهمة غير موجودة.");
  // before the plan checks, the account lookup, the claim and every money function: an add-on row would be CLAIMED (`approved`) by the shared approval and then crash on a plan that has no price
  if (hasAddonMarker(mission)) return bad(409, ADDON_ROW_REFUSAL_AR);
  if (mission.status !== "plan_ready" || !mission.plan) return bad(409, "لا توجد خطة جاهزة للاعتماد.");
  if (!modelPlanningForTests() && isStaleSocialPlan(mission.plan)) return bad(410, EXPIRED_SOCIAL_PLAN_AR);
  const account = await findTestAccount(client);
  if (!account || account.id !== mission.user_id) return bad(403, "هذه الصفحة تعمل لحساب الاختبار فقط.");
  const r = await approveMissionOnce(client, { id: input.id, actorId: input.adminId, messages: { insufficient_balance: "رصيد حساب الاختبار لا يكفي لحجز هذه المهمة." } });
  return r.ok ? { ok: true, jobId: r.jobId, reservePoints: r.reservePoints, unitPricePoints: r.unitPricePoints } : bad(r.status, r.error);
}

/**
 * THE ADMIN APPROVES A FREE RE-RUN ON THE CUSTOMER'S ACCOUNT (freeRerun.ts). The ordinary approval path holds the reserve from the customer's balance; when the balance is short,
 * the reserve is granted first (`admin_grant_credit_atomic`, one request id per mission) and the approval is tried once more. What the settlement charges is given back by
 * `compensateFreeRerun`. Only a mission carrying the free re-run marker is approved here; an add-on row or an ordinary mission is refused.
 */
export async function approveFreeRerun(client: any, input: { id: string; adminId: string }): Promise<ActionResult<{ jobId: string; reservePoints: number; holdGranted: number }>> {
  const { data: mission } = await client.from(MISSION_TABLE).select("id,user_id,created_by,status,plan").eq("id", input.id).maybeSingle();
  if (!mission) return bad(404, "المهمة غير موجودة.");
  if (hasAddonMarker(mission)) return bad(409, ADDON_ROW_REFUSAL_AR);
  if (!mission.created_by || mission.created_by === mission.user_id || !isFreeRerunEvents(await freeRerunEventsOf(client, input.id))) return bad(403, "هذه ليست مهمة تشغيل مجاني.");
  if (mission.status !== "plan_ready" || !mission.plan) return bad(409, "لا توجد خطة جاهزة للاعتماد.");
  if (!modelPlanningForTests() && isStaleSocialPlan(mission.plan)) return bad(410, EXPIRED_SOCIAL_PLAN_AR);
  // DT-20261206-unified-llm-cap (D-0492): the daily model cap ONCE, before the first approval and before any grant; both approvals below then skip it,
  // so the customer is never granted the reserve and then refused by the cap
  if (!(await llmCapAllowsApproval(client))) return bad(503, LLM_CAP_ADMIN_AR);
  const approve = () => approveMissionOnce(client, { id: input.id, actorId: input.adminId, expectUserId: mission.user_id, llmCap: "admitted", messages: { insufficient_balance: "رصيد العميل لا يكفي للحجز." } });
  let r = await approve();
  let holdGranted = 0;
  if (!r.ok && r.code === "insufficient_balance") {
    const reserve = Math.ceil(Number(repriceStoredPlan(mission.plan as PricedPlan).reservePoints) || 0);
    if (reserve <= 0) return bad(409, "تعذّر حساب الحجز.");
    const g = await grantCreditAsAdmin(client, { adminId: input.adminId, userId: mission.user_id, points: reserve, note: "تشغيل مجاني من فريق ديجر: رصيد لحجز طلبك.", requestId: freeRerunHoldRequestId(input.id) });
    if (!g.ok) return bad(502, g.messageAr);
    if (!g.alreadyGranted) await client.from(MISSION_EVENTS_TABLE).insert({ mission_id: input.id, kind: "call", message_ar: "علامة داخلية للمشرف: مُنح العميل رصيد الحجز للتشغيل المجاني.", counts: { [FREE_RERUN_HOLD_GRANT]: reserve } });
    holdGranted = reserve;
    r = await approve();
  }
  return r.ok ? { ok: true, jobId: r.jobId, reservePoints: r.reservePoints, holdGranted } : bad(r.status, r.error);
}

export async function setPlanningModel(client: any, input: { model: unknown; adminId: string }): Promise<ActionResult<{ model: string }>> {
  const model = String(input.model ?? "");
  if (!AGENT_ALLOWED_MODELS.includes(model)) return bad(400, "نموذج غير مسموح.");
  const { error } = await client.from(AGENT_SETTINGS_TABLE).upsert({ key: PLANNING_MODEL_SETTING_KEY, value: { model }, updated_at: new Date().toISOString(), updated_by: input.adminId }, { onConflict: "key" });
  if (error) return bad(500, "تعذّر حفظ الإعداد.");
  return { ok: true, model };
}

/**
 * The markup of the pricing rule (missionPricing.ts): saved in agent_settings (key `mission_pricing`) by the admin only. There is no minimum any more (D-0404): the row always gets `min_charge_points: 0`.
 * Returns the values before and after so the caller writes the audit row (who changed what, from what to what). A value out of range is refused; nothing here touches a money table.
 */
export async function setMissionPricing(client: any, input: { markup: unknown; adminId: string }): Promise<ActionResult<{ before: MissionPricingSettings; after: MissionPricingSettings }>> {
  const problem = missionPricingSettingsProblemAr({ markup: input.markup, minChargePoints: 0 });
  if (problem) return bad(400, problem);
  const after = normalizeMissionPricingSettings({ markup: Number(input.markup), min_charge_points: 0 });
  const current = await client.from(AGENT_SETTINGS_TABLE).select("value").eq("key", MISSION_PRICING_SETTING_KEY).maybeSingle();
  const before = normalizeMissionPricingSettings(current.data?.value);
  const { error } = await client.from(AGENT_SETTINGS_TABLE).upsert({ key: MISSION_PRICING_SETTING_KEY, value: { markup: after.markup, min_charge_points: after.minChargePoints }, updated_at: new Date().toISOString(), updated_by: input.adminId }, { onConflict: "key" });
  if (error) return bad(500, "تعذّر حفظ الإعداد.");
  return { ok: true, before, after };
}

/**
 * The redesign switch of ONE request type OR ONE SOCIAL PLATFORM (redesignFlags.ts): saved in agent_settings (key `redesign_flags`) by the admin only. A platform key (tiktok, x, instagram, facebook, youtube) is stored beside the six types in the same value; the mode
 * `inherit` (a platform only) removes it, so the platform follows its type again. A write of one key keeps every other key. Returns the mode before and after (`inherit` for an absent platform key) so the caller writes the audit row. An unknown key or mode is refused and
 * nothing is written; nothing here touches a money table.
 */
export async function setRedesignFlag(client: any, input: { type: unknown; mode: unknown; adminId: string }): Promise<ActionResult<{ before: RedesignMode | "inherit"; after: RedesignMode | "inherit" }>> {
  const platform = isSocialPlatform(input.type);
  if (!platform && !isRedesignType(input.type)) return bad(400, "نوع الطلب غير معروف.");
  const modeOk = (REDESIGN_MODES as ReadonlyArray<unknown>).includes(input.mode) || (platform && input.mode === "inherit");
  if (!modeOk) return bad(400, "الوضع غير معروف.");
  const mode = input.mode as RedesignMode | "inherit";
  const current = await client.from(AGENT_SETTINGS_TABLE).select("value").eq("key", REDESIGN_FLAGS_KEY).maybeSingle();
  const flags = normalizeRedesignFlags(current.data?.value);
  const platforms = readPlatformFlags(current.data?.value);
  const key = input.type as string;
  const before: RedesignMode | "inherit" = platform ? platforms[key as keyof typeof platforms] ?? "inherit" : flags[key as keyof typeof flags];
  const value: Record<string, unknown> = { ...flags, ...platforms };
  if (mode === "inherit") delete value[key]; else value[key] = mode;
  const { error } = await client.from(AGENT_SETTINGS_TABLE).upsert({ key: REDESIGN_FLAGS_KEY, value, updated_at: new Date().toISOString(), updated_by: input.adminId }, { onConflict: "key" });
  if (error) return bad(500, "تعذّر حفظ الإعداد.");
  return { ok: true, before, after: mode };
}

/** ROUND 34: the catalog-discovery switch values the admin may write: `test` (the compiler evaluates the catalog's tools for TEST accounts only) or `off`. Nothing else is accepted (`on` does not exist: no setting can give a derived tool to a customer). */
export const SOCIAL_DISCOVERY_MODES = ["test", "off"] as const;
export type SocialDiscoveryMode = (typeof SOCIAL_DISCOVERY_MODES)[number];
export const readSocialDiscoveryMode = (value: unknown): SocialDiscoveryMode => (value === "test" ? "test" : "off");

/** Writes ONLY the key `social_discovery` of `agent_settings` (the admin only; the route writes the audit row). Returns the mode before and after. An unknown mode is refused and nothing is written; nothing here touches a money table. */
export async function setSocialDiscovery(client: any, input: { mode: unknown; adminId: string }): Promise<ActionResult<{ before: SocialDiscoveryMode; after: SocialDiscoveryMode }>> {
  if (!(SOCIAL_DISCOVERY_MODES as ReadonlyArray<unknown>).includes(input.mode)) return bad(400, "الوضع غير معروف.");
  const current = await client.from(AGENT_SETTINGS_TABLE).select("value").eq("key", SOCIAL_DISCOVERY_SETTING_KEY).maybeSingle();
  const before = readSocialDiscoveryMode(current.data?.value);
  const after = input.mode as SocialDiscoveryMode;
  const { error } = await client.from(AGENT_SETTINGS_TABLE).upsert({ key: SOCIAL_DISCOVERY_SETTING_KEY, value: after, updated_at: new Date().toISOString(), updated_by: input.adminId }, { onConflict: "key" });
  if (error) return bad(500, "تعذّر حفظ الإعداد.");
  return { ok: true, before, after };
}

const SUMMARY_COLUMNS = `id,request_text,status,question_ar,reserved_points,unit_price_points,delivered_units,charged_points,planning_model,planning_llm_usd,execution_model,execution_llm_usd,planning_treg_usd,execution_treg_usd,created_at,updated_at,${ADDON_MARKER_COLUMN}`;

/** A row of the list as the page reads it: an add-on row says so (`is_addon`), and the selected marker column itself is not sent. */
const listRowOf = (row: Record<string, unknown>) => ({ ...withoutMarkerColumn(row), ...(hasAddonMarker(row) ? { is_addon: true as const } : {}) });

/**
 * LIVE ACCEPTANCE (acceptance/campaign.ts): what the test account's missions cost since a moment, each mission's recorded model and source spend (a charge never answered is recorded at its estimate by the gateways,
 * never at zero). Read-only. An add-on row is INCLUDED and marked `is_addon` (its spend is spend too); the marker column itself is not returned. An unreadable table is `ok: false`, never a zero.
 */
export interface AcceptanceMissionRow { id: string; status: string; created_at: string; planning_llm_usd: number; execution_llm_usd: number; planning_treg_usd: number; execution_treg_usd: number; reserved_points: number | null; charged_points: number | null; is_addon?: true }
export async function loadAcceptanceSpend(client: any, accountId: string, sinceIso: string): Promise<{ ok: true; missions: AcceptanceMissionRow[]; totalUsd: number } | { ok: false }> {
  try {
    const { data, error } = await client.from(MISSION_TABLE).select(`id,status,created_at,planning_llm_usd,execution_llm_usd,planning_treg_usd,execution_treg_usd,reserved_points,charged_points,${ADDON_MARKER_COLUMN}`).eq("user_id", accountId).gte("created_at", sinceIso).order("created_at", { ascending: true }).limit(50);
    if (error || !Array.isArray(data)) return { ok: false };
    const num = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);
    const orNull = (v: unknown) => (v === null || v === undefined ? null : num(v));
    const missions: AcceptanceMissionRow[] = data.map((m: Record<string, unknown>) => ({
      id: String(m.id), status: String(m.status), created_at: String(m.created_at),
      planning_llm_usd: num(m.planning_llm_usd), execution_llm_usd: num(m.execution_llm_usd), planning_treg_usd: num(m.planning_treg_usd), execution_treg_usd: num(m.execution_treg_usd),
      reserved_points: orNull(m.reserved_points), charged_points: orNull(m.charged_points), ...(hasAddonMarker(m) ? { is_addon: true as const } : {}),
    }));
    const totalUsd = Number(missions.reduce((s, m) => s + m.planning_llm_usd + m.execution_llm_usd + m.planning_treg_usd + m.execution_treg_usd, 0).toFixed(6));
    return { ok: true, missions, totalUsd };
  } catch {
    return { ok: false };
  }
}

/** The page's first load: the worker's heartbeat (alive or not), the model setting, and the latest missions. */
export async function loadOverview(client: any, now: number = Date.now()) {
  const [beats, setting, missions, pricing, redesign, contract, discovery] = await Promise.all([
    client.from(AGENT_HEARTBEAT_TABLE).select("worker_id,beat_at,active_missions,model,version,rss_mb,tree_rss_mb").order("beat_at", { ascending: false }).limit(5),
    client.from(AGENT_SETTINGS_TABLE).select("value").eq("key", PLANNING_MODEL_SETTING_KEY).maybeSingle(),
    client.from(MISSION_TABLE).select(SUMMARY_COLUMNS).order("created_at", { ascending: false }).limit(LIST_LIMIT),
    client.from(AGENT_SETTINGS_TABLE).select("value").eq("key", MISSION_PRICING_SETTING_KEY).maybeSingle(),
    client.from(AGENT_SETTINGS_TABLE).select("value").eq("key", REDESIGN_FLAGS_KEY).maybeSingle(),
    // READ ONLY (round 14): the last files whose description the delivery contract completed (the worker's internal events), for the admin's «ملفات صُحّحت تلقائيًا»
    client.from(MISSION_EVENTS_TABLE).select("mission_id,message_ar,counts,created_at").eq("kind", "call").order("created_at", { ascending: false }).limit(300),
    client.from(AGENT_SETTINGS_TABLE).select("value").eq("key", SOCIAL_DISCOVERY_SETTING_KEY).maybeSingle(),
  ]);
  const rows = Array.isArray(beats.data) ? beats.data : [];
  const last = latestBeat(rows);
  // the memory the freshest worker reported with its heartbeat (null before it reports any, or before the column exists)
  const newest = rows.find((r: any) => r.beat_at === last);
  const rss = Number(newest?.rss_mb);
  const tree = newest?.tree_rss_mb === null || newest?.tree_rss_mb === undefined ? null : Number(newest.tree_rss_mb);
  const memory = newest && Number.isFinite(rss) && newest.rss_mb !== null ? { rssMb: rss, treeRssMb: tree !== null && Number.isFinite(tree) ? tree : null, limitMb: AGENT_DYNO_MEMORY_MB, warn: memoryWarning(tree) } : null;
  return {
    tablesReady: !beats.error && !missions.error,
    worker: { ...workerAlive(last, now), lastBeatAt: last, workers: rows, memory },
    planningModel: typeof setting.data?.value?.model === "string" ? setting.data.value.model : null,
    allowedModels: AGENT_ALLOWED_MODELS,
    pricing: pricing.data?.value ? normalizeMissionPricingSettings(pricing.data.value) : { ...DEFAULT_MISSION_PRICING_SETTINGS },
    redesignFlags: normalizeRedesignFlags(redesign.data?.value),
    platformFlags: readPlatformFlags(redesign.data?.value),
    socialDiscovery: readSocialDiscoveryMode(discovery?.data?.value),
    testAccountEmail: AGENT_TEST_ACCOUNT_EMAIL,
    missions: Array.isArray(missions.data) ? (missions.data as Array<Record<string, unknown>>).map(listRowOf) : [],
    contractEvents: (Array.isArray(contract?.data) ? contract.data : []).filter((e: any) => e?.counts && Number(e.counts.adm_contract) === 1).slice(0, 20).map((e: any) => ({ mission_id: String(e.mission_id), message_ar: String(e.message_ar ?? ""), created_at: String(e.created_at ?? ""), r1: Number(e.counts.adm_r1) || 0, r2: Number(e.counts.adm_r2) || 0, r3: Number(e.counts.adm_r3) || 0, r4: Number(e.counts.adm_r4) || 0, completed: Number(e.counts.adm_completed) || 0 })),
  };
}

/**
 * THE HEALTH OF THE SOURCES, for the admin: every source whose recorded calls (the last fourteen days) failed on its configuration or its inputs, with its state (demoted or skipped for the time window), the reason, how many failures
 * since it last gave rows, when it is tried again, and what it really cost per row. Read only; the planner ranks and skips with the same function.
 */
export async function loadSourceHealth(client: any, now: number = Date.now()) {
  const since = new Date(now - AGENT_SOURCE_MEASURE_WINDOW_MS).toISOString();
  const { data, error } = await client.from(MISSION_CALLS_TABLE).select("endpoint_id,status,refused_reason,http_status,rows_returned,cost_usd,created_at,params_digest").gte("created_at", since).order("created_at", { ascending: false }).limit(5000);
  if (error) return { ok: false as const, sources: [] };
  const stats = statsFromCalls((data ?? []) as RecordedCallFact[]);
  const sources = [...stats.entries()].map(([id, s]) => {
    const h = sourceHealth(s, now);
    return { id, state: h.state, reason: h.reason, failures: h.failures, until: h.until === null ? null : new Date(h.until).toISOString(), attempts: s.attempts, withRows: s.withRows, rows: s.rows, usdPerRow: s.rows > 0 ? Number((s.costUsd / s.rows).toFixed(6)) : null };
  }).sort((a, b) => (a.state === "ok" ? 1 : 0) - (b.state === "ok" ? 1 : 0) || a.id.localeCompare(b.id));
  return { ok: true as const, sources };
}

/** One mission for the admin: everything, the plan in both views (the customer's and the internal one with the price computed by code), the events after `afterEventId`, and the call totals. */
export async function loadDetail(client: any, input: { id: string; afterEventId?: number }) {
  const { data: mission } = await client.from(MISSION_TABLE).select("*").eq("id", input.id).maybeSingle();
  if (!mission) return bad(404, "المهمة غير موجودة.");
  const isAddon = hasAddonMarker(mission);
  const [events, calls] = await Promise.all([
    client.from(MISSION_EVENTS_TABLE).select("id,kind,message_ar,counts,created_at").eq("mission_id", input.id).gt("id", input.afterEventId ?? 0).order("id", { ascending: true }).limit(500),
    client.from(MISSION_CALLS_TABLE).select("id,phase,endpoint_id,status,refused_reason,http_status,duration_ms,rows_returned,cost_usd,params_digest,created_at").eq("mission_id", input.id).order("created_at", { ascending: true }).limit(500),
  ]);
  // an add-on row has no research plan: it is shown as what it is (`is_addon`), never drawn through the research plan's card or priced by the research rule
  const plan = (isAddon ? null : mission.plan ?? null) as PricedPlan | null;
  const callRows: any[] = Array.isArray(calls.data) ? calls.data : [];
  return {
    ok: true as const,
    mission: { ...mission, plan: undefined, ...(isAddon ? { is_addon: true as const } : {}) },
    customerPlan: plan ? customerPlanView(plan) : null,
    // the internal view: which source each stage uses and what it measured, and the price recomputed by code from those measurements
    internalPlan: plan ? { stages: plan.stages.map((s) => ({ key: s.key, endpoint_id: s.endpoint_id, measured_cost_per_row_usd: s.measured_cost_per_row_usd, measured_from_calls: s.measured_from_calls })), price: repriceStoredPlan(plan) } : null,
    events: Array.isArray(events.data) ? events.data : [],
    calls: { total: callRows.length, refused: callRows.filter((c) => c.status === "refused").length, items: callRows.slice(-50) },
  };
}

/** A short-lived link to a result file of a mission (the private bucket is readable only with the service role). */
export async function fileLink(client: any, input: { id: string; name: string }): Promise<ActionResult<{ url: string; /** ROUND 20: the name the file is saved under (the route that serves the file itself writes it into its own header) */ download: string }>> {
  const { data: mission } = await client.from(MISSION_TABLE).select("id,files,plan,request_text,delivered_units,updated_at").eq("id", input.id).maybeSingle();
  const file = Array.isArray(mission?.files) ? (mission.files as Array<{ name: string; path: string; kind?: string }>).find((f) => f.name === input.name) : null;
  if (!file) return bad(404, "الملف غير موجود.");
  const download = missionDownloadName({ files: mission.files, kind: file.kind ?? input.name.split(".").pop() ?? "", plan: mission.plan, requestText: mission.request_text, deliveredUnits: mission.delivered_units, date: mission.updated_at });
  const { data, error } = await client.storage.from(AGENT_BUCKET).createSignedUrl(`${input.id}/${file.path}`, 120, { download });
  if (error || !data?.signedUrl) return bad(500, "تعذّر إنشاء رابط الملف.");
  return { ok: true, url: String(data.signedUrl), download };
}

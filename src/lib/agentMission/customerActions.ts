import { isDeepStrictEqual } from "node:util";
import { stage3QueueOn } from "./stage3/queueView";
import { createHash, hash, randomBytes } from "node:crypto";
import { AGENT_BUCKET, AGENT_MAX_MISSIONS_PER_HOUR, AGENT_MAX_OPEN_MISSIONS_PER_USER, MISSION_CALLS_TABLE, MISSION_EVENTS_TABLE, MISSION_TABLE, AGENT_HEARTBEAT_TABLE } from "./constants";
import { approveMissionOnce, STALE_MISSION_PLAN_AR, type ApprovalSnapshot } from "./approval";
import { MISSION_APPROVAL_PENDING_AR, repriceStoredPlan } from "./lifecycle";
import { CREDIT_LEDGER_TABLE } from "../supabase/ledger";
import { effectiveJobPointsCap } from "../jobPointsCap";
import { DEFAULT_MISSION_PRICING_SETTINGS } from "../missionPricing";
import { planNeedsRequote, planCannotRun, planToolUnavailable } from "./catalogPriceGuard";
import { TOOL_UNAVAILABLE_AR } from "./toolUnavailable";
import { storedPlanReplanReason, ZERO_MATCH_REPLAN_AR } from "./zeroMatch";
import { countAr, itemNounOf } from "./itemNoun";
import { EXPIRED_SOCIAL_PLAN_AR, isStaleSocialPlan } from "./staleSocialPlan";
import { modelPlanningForTests } from "./testSeam";
import { customerMissionView, type EventForCustomer, type MissionRowForCustomer, type QueueInfo } from "./customerView";
import { latestBeat, workerAlive } from "./heartbeat";
import { userWillBeEmailed } from "./emailEligibility";
import { fixedCountBasket, reducibleCountBasket, PAID_SOURCES_REQUIRED_AR, sampleBasketOf, samplePinOf, stripPin, type PricedPlan, type PricedStage } from "./plan";
import { applyPlanEdits, paidSourcesPreview } from "./planEdit";
import { carryFundedProof, isFundedStage, readFundedProof } from "./fundedScope";
import { loadTregCatalog } from "../treg/catalog";
import { resealCapabilitySelection } from "./capabilities/selection";
import { affordableVersionOf, publicPlanOf, sampleVersionOf, type SampleOffer } from "./overLimit";
import { readTrialStanding, type TrialStanding } from "../server/spendGate/trialGate";
import { missionDownloadName } from "./fileNames";
import { listOpenMissions, openLimitMessageAr, type OpenMissionView } from "./openMissions";
import { excelFromCsv } from "../server/excelFromCsv";
import { csvExportFromWorkbook, METHODOLOGY_FILE_NAME, packageCsvExport } from "../server/csvFromExcel";
import { ADDON_MARKER_COLUMN, hasAddonMarker, withoutAddonRows } from "./addonMarker";
import { CONTINUATION_FIXED_AR, SAMPLE_REQUOTED_AR } from "./sampleContinuation";
import { isSplitBasket } from "./basketShape";
import { sealCardParity } from "./cardParity";
import { editSummaryAr } from "./editNote";

/**
 * What a CUSTOMER does with a mission, on the server, with the service-role client and an explicit owner check on every call (a customer reaches only their own missions; the browser never
 * holds the service key). The agent plans and works in the worker; the site creates the mission, shows it, approves it through the existing money functions, and cancels or answers it.
 */
export type CustomerResult<T = Record<string, unknown>> = ({ ok: true } & T) | { ok: false; status: number; error: string; code?: "stale_plan" | "affordability_changed" | "approval_pending"; blockers?: OpenMissionView[]; /** MULTI-OBJECTIVE RELIABILITY: the id the caller chose already exists (another turn created it); nothing was written. */ conflict?: true };
export const READ_UNAVAILABLE_AR = "تعذّر تحديث حالة طلبك من الخادم الآن.";
const bad = (status: number, error: string): { ok: false; status: number; error: string } => ({ ok: false, status, error });

const MIN_TEXT = 3;
import { DEFAULT_CHAT_MESSAGE_CHARS as MAX_TEXT } from "../chat/messageLimit";
const CANCELLABLE = ["queued", "needs_input", "plan_ready"];
const SAFE_COLUMNS = `id,user_id,status,request_text,question_ar,plan_public,job_id,reserved_points,unit_price_points,delivered_units,charged_points,summary_ar,files,error,created_at,${ADDON_MARKER_COLUMN}`;
/**
 * MONEY PR 7e (docs/MONEY-PR-7A.md section 17): a review, review-fix or edit request of a DELIVERED file is a row of this table whose plan is `{ addon }`, not a research mission. Every action below that is written for a research mission refuses it, BEFORE it reads a plan,
 * claims a row or calls a money function, and changes nothing. Its own endpoint (stage4/reviewRequest.ts) is the only way to see or cancel it. The approval keeps its own sentence (below); every other action says this one.
 */
const ADDON_ROW_REFUSAL_AR = "هذا طلب على ملف سُلّم من قبل، وليس طلب بيانات جديدًا؛ تجده في صفحة الملف.";

export const SIGNUP_TO_APPROVE_AR = "سجّل حسابك أولًا لتعتمد المهمة؛ خطتك محفوظة وتنتظرك بعد التسجيل.";

/**
 * The per-hour limit counts RESEARCH missions: a review or edit request of a delivered file (an add-on row) is not one and must not use it up (a customer who makes and cancels review requests would otherwise lock themselves out of new requests). The cheap head count above runs
 * for everyone; only when it reaches the limit are the rows of the hour read once, to leave the add-on rows out. If that read fails the count stands as it was (the conservative answer).
 */
async function researchMissionsInTheHour(client: any, userId: string, since: string, counted: number): Promise<number> {
  try {
    const { data, error } = await client.from(MISSION_TABLE).select(`id,${ADDON_MARKER_COLUMN}`).eq("user_id", userId).gte("created_at", since).limit(500);
    return error || !Array.isArray(data) ? counted : withoutAddonRows(data).length;
  } catch { return counted; }
}

/** The mission of a chat request: created for the signed-in user (or the guest, who may look at the plan but must sign up before approving). The worker plans it. */
/** The form of a mission id (random, or chosen by the chat for one part of a multi-part request: `msn_` and 20 hex). */
export const MISSION_ID_FORM = /^msn_[a-f0-9]{20}$/;

export async function createCustomerMission(client: any, input: { userId: string; text: unknown; /** MULTI-OBJECTIVE RELIABILITY: an id chosen by the server (never the customer) so a retried or concurrent turn cannot create the same part twice: the primary key refuses the second insert. */ id?: string }): Promise<CustomerResult<{ id: string }>> {
  const text = String(input.text ?? "").replace(/\s+/g, " ").trim();
  if (text.length < MIN_TEXT) return bad(400, "اكتب نص المهمة.");
  if (text.length > MAX_TEXT) return bad(400, "نص المهمة أطول من المسموح.");
  // the limit counts exactly the missions `listOpenMissions` shows as the worker's (one definition, `openMissions.ts`); a planning mission with no live worker is ended there, and a question or plan that waits for the customer never blocks
  const blockers = (await listOpenMissions(client, { userId: input.userId })).filter((m) => m.blocksNewRequests);
  if (blockers.length >= AGENT_MAX_OPEN_MISSIONS_PER_USER) return { ...bad(429, openLimitMessageAr(blockers)), blockers };
  const hourAgo = new Date(Date.now() - 3600_000).toISOString();
  const recent = await client.from(MISSION_TABLE).select("id", { count: "exact", head: true }).eq("user_id", input.userId).gte("created_at", hourAgo);
  if (!recent?.error && typeof recent?.count === "number" && recent.count >= AGENT_MAX_MISSIONS_PER_HOUR && (await researchMissionsInTheHour(client, input.userId, hourAgo, recent.count)) >= AGENT_MAX_MISSIONS_PER_HOUR) {
    return bad(429, "أرسلت عددًا كبيرًا من الطلبات في ساعة واحدة. جرّب بعد قليل؛ لن يُخصم شيء.");
  }
  if (input.id !== undefined && !MISSION_ID_FORM.test(input.id)) return bad(400, "تعذّر بدء المهمة الآن. حاول بعد قليل؛ لم يُخصم شيء.");
  const id = input.id ?? `msn_${randomBytes(10).toString("hex")}`;
  const { error } = await client.from(MISSION_TABLE).insert({ id, user_id: input.userId, created_by: input.userId, request_text: text, status: "queued" });
  if (error) return { ...bad(500, "تعذّر بدء المهمة الآن. حاول بعد قليل؛ لم يُخصم شيء."), ...(input.id !== undefined && String(error?.code ?? "") === "23505" ? { conflict: true as const } : {}) };
  return { ok: true, id };
}

/** The queue the mission stands in: missions waiting before it, missions running now, and whether the worker is alive. Read only. */
export async function readQueue(client: any, mission: { id: string; created_at: string; status: string; user_id?: string }, now: number = Date.now()): Promise<QueueInfo> {
  const nowIso = new Date(now).toISOString();
  const [ahead, running, beats, aheadOwn, runningOwn] = await Promise.all([
    client.from(MISSION_TABLE).select("id", { count: "exact", head: true }).in("status", ["queued", "approved"]).lt("created_at", mission.created_at).neq("id", mission.id),
    client.from(MISSION_TABLE).select("id", { count: "exact", head: true }).in("status", ["planning", "executing"]).gt("lease_until", nowIso),
    client.from(AGENT_HEARTBEAT_TABLE).select("beat_at").order("beat_at", { ascending: false }).limit(3),
    // THE CUSTOMER'S OWN requests among them (round 14): a request that waits behind the customer's own running job says so
    mission.user_id ? client.from(MISSION_TABLE).select("id", { count: "exact", head: true }).in("status", ["queued", "approved"]).lt("created_at", mission.created_at).neq("id", mission.id).eq("user_id", mission.user_id) : Promise.resolve(null),
    mission.user_id ? client.from(MISSION_TABLE).select("id", { count: "exact", head: true }).in("status", ["planning", "executing"]).gt("lease_until", nowIso).eq("user_id", mission.user_id).neq("id", mission.id) : Promise.resolve(null),
  ]);
  const rows = Array.isArray(beats?.data) ? beats.data : [];
  return { ahead: typeof ahead?.count === "number" ? ahead.count : 0, running: typeof running?.count === "number" ? running.count : 0, workerAlive: workerAlive(latestBeat(rows), now).alive, ...(typeof aheadOwn?.count === "number" ? { aheadOwn: aheadOwn.count } : {}), ...(typeof runningOwn?.count === "number" ? { runningOwn: runningOwn.count } : {}) };
}

type ApprovalVersion = Readonly<{ updatedAt: string; planHash: string }>;

function approvalVersionOf(snapshot: ApprovalSnapshot): ApprovalVersion | null {
  if (!snapshot.plan || typeof snapshot.plan !== "object" || Array.isArray(snapshot.plan)
    || Object.keys(snapshot.plan).length === 0 || typeof snapshot.updated_at !== "string"
    || !Number.isFinite(Date.parse(snapshot.updated_at))) return null;

  const plan = JSON.stringify([snapshot.user_id, snapshot.id, snapshot.plan], (_key, value: unknown) => {
    if (value === null || typeof value !== "object" || Array.isArray(value)) return value;
    const fields = value as Record<string, unknown>;
    return Object.fromEntries(Object.keys(fields).sort().map((key) => [key, fields[key]]));
  });
  return { updatedAt: snapshot.updated_at, planHash: createHash("sha256").update(plan).digest("hex") };
}

function matchesApprovalVersion(supplied: unknown, version: ApprovalVersion | null): boolean {
  if (!version || supplied === null || typeof supplied !== "object" || Array.isArray(supplied)) return false;
  const { updatedAt, planHash } = supplied as Partial<ApprovalVersion>;
  return updatedAt === version.updatedAt && typeof planHash === "string"
    && /^[0-9a-f]{64}$/.test(planHash) && planHash === version.planHash;
}

function hasApprovalLink(row: { job_id?: unknown; quote_id?: unknown }): boolean {
  return typeof row.job_id === "string" && row.job_id.length > 0
    && typeof row.quote_id === "string" && row.quote_id.length > 0;
}

type CustomerApprovalState = "confirmed" | "pending" | "unapproved";

function approvalStateOf(mission: { status: string; job_id?: unknown; quote_id?: unknown }): CustomerApprovalState {
  if (hasApprovalLink(mission) && ["approved", "executing", "completed", "failed", "unserved"].includes(mission.status)) return "confirmed";
  return ["approved", "executing"].includes(mission.status) ? "pending" : "unapproved";
}

const staleApproval = () => ({ ...bad(409, STALE_MISSION_PLAN_AR), code: "stale_plan" as const });

type OfferSelection = { kind: "count" | "per_post"; count: number; reservePoints: number };
export type CustomerAffordability = {
  mode: "ready" | "offer" | "top_up" | "unavailable" | "edit";
  capPoints: number;
  availablePoints: number | null;
  reservePoints: number | null;
  limitedBy: "wallet" | "cap" | null;
  offer?: OfferSelection & { maxChargePoints: number; countAr: string; /** DT-20261213-trial-points C2: a trial sample (the full card's rows and price P, and «up to» the rest); absent on every other offer. */ sample?: SampleOffer;
    /** O-FIBER-NOPLAN PR-2 (COPY.md P2): the plan reads the CUSTOMER'S OWN LIST: the full list's count (and its words) and the full plan's most-charged points, for «اشحن وشغّل <N> بـ <X> نقطة». Absent on every other offer. */
    list?: { total: number; totalAr: string; fullPoints: number;
      /** O-NOPLAN-PR2-FIX1 (HoCR G2 P2-4): the hold the FULL plan needs at approval (what the wallet must cover, not its most-charged points) */
      fullReservePoints: number;
      /** the whole points to top up so that approval of the full plan passes (`wholePoints >= reservePoints`, approveForCustomer); null when no top-up can make the full plan approvable (over the job cap) */
      topUpPoints: number | null } };
  /** DT-20261212 PR-3: the stored plan has a definite-zero stage (storedPlanReplanReason); the card shows the re-plan line, no price, no hold, no approve. */
  zeroMatch?: true;
  /** DT-20261230-held-card-guard: the stored plan can no longer run (planCannotRun); the card shows the «not available» line, no price, no hold, no approve. */
  toolUnavailable?: true;
};

const AFFORDABILITY_CHANGED_AR = "تغيّر الرصيد أو الخطة. راجع العدد والحجز المؤقت ثم حاول مرة أخرى.";
const affordabilityChanged = (status: 402 | 409, error = AFFORDABILITY_CHANGED_AR) =>
  ({ ...bad(status, error), code: "affordability_changed" as const });

type VerifiedWallet = {
  points: number;
  wholePoints: number;
  lt: (points: number) => boolean;
  gte: (points: number) => boolean;
};

function parseDecimal(raw: unknown): { num: bigint; denExp: number } | null {
  if (typeof raw !== "string") return null;
  let str = raw.trim();
  if (str === "") return null;
  if (/[eE]/.test(str)) {
    const [coeff, expStr] = str.split(/[eE]/);
    const exp = Number(expStr);
    if (!Number.isSafeInteger(exp)) return null;
    const sign = coeff.startsWith("-") ? "-" : "";
    const cleanCoeff = coeff.replace(/^[+-]/, "");
    const parts = cleanCoeff.split(".");
    if (parts.length > 2) return null;
    const intPart = parts[0] || "0";
    const fracPart = parts[1] || "";
    if (exp >= 0) {
      if (exp >= fracPart.length) {
        str = sign + intPart + fracPart + "0".repeat(exp - fracPart.length);
      } else {
        str = sign + intPart + fracPart.slice(0, exp) + "." + fracPart.slice(exp);
      }
    } else {
      const absExp = -exp;
      if (absExp <= intPart.length) {
        str = sign + intPart.slice(0, intPart.length - absExp) + "." + intPart.slice(intPart.length - absExp) + fracPart;
      } else {
        str = sign + "0." + "0".repeat(absExp - intPart.length) + intPart + fracPart;
      }
    }
  }
  if (!/^[+-]?\d+(\.\d+)?$/.test(str)) return null;
  const isNegative = str.startsWith("-");
  const clean = str.replace(/^[+-]/, "");
  let [intStr, fracStr = ""] = clean.split(".");
  while (fracStr.endsWith("0")) fracStr = fracStr.slice(0, -1);
  const digits = intStr + fracStr;
  let num = BigInt(digits);
  if (isNegative) num = -num;
  return { num, denExp: fracStr.length };
}

const ZERO_BIG = BigInt(0);
const TEN_BIG = BigInt(10);
const pow10Big = (exp: number): bigint => TEN_BIG ** BigInt(exp);

async function readVerifiedWallet(client: any, userId: string): Promise<VerifiedWallet | null> {
  const countRows = () => client.from(CREDIT_LEDGER_TABLE).select("id", { count: "exact", head: true }).eq("user_id", userId);
  try {
    const first = await countRows();
    if (first.error || !Number.isSafeInteger(first.count) || first.count < 0) return null;
    const ids = new Set<unknown>();
    let totalNum = ZERO_BIG;
    let totalExp = 0;
    for (let offset = 0; offset < first.count; offset += 1000) {
      const length = Math.min(1000, first.count - offset);
      const page = await client.from(CREDIT_LEDGER_TABLE).select("id,delta::text").eq("user_id", userId)
        .order("id", { ascending: true }).range(offset, offset + length - 1);
      if (page.error || !Array.isArray(page.data) || page.data.length !== length) return null;
      for (const row of page.data) {
        if (!row || (typeof row.id !== "string" && !Number.isSafeInteger(row.id)) || row.id === ""
          || ids.has(row.id)) return null;
        ids.add(row.id);
        const parsed = parseDecimal(row.delta);
        if (!parsed) return null;
        if (parsed.denExp > totalExp) {
          totalNum = totalNum * pow10Big(parsed.denExp - totalExp) + parsed.num;
          totalExp = parsed.denExp;
        } else {
          totalNum = totalNum + parsed.num * pow10Big(totalExp - parsed.denExp);
        }
      }
    }
    const last = await countRows();
    if (last.error || last.count !== first.count) return null;
    if (totalNum <= ZERO_BIG) {
      totalNum = ZERO_BIG;
      totalExp = 0;
    }
    const points = totalNum === ZERO_BIG ? 0 : Number(totalNum) / Number(pow10Big(totalExp));
    const wholeBig = totalNum === ZERO_BIG ? ZERO_BIG : totalNum / pow10Big(totalExp);
    const wholePoints = Number(wholeBig);
    return {
      points,
      wholePoints,
      lt: (p: number) => wholePoints < p,
      gte: (p: number) => wholePoints >= p,
    };
  } catch {
    return null;
  }
}

function checkedPrice(plan: PricedPlan) {
  try {
    // DT-20261212 Bushehr PR-1 (D-0574): a stored stage whose sample showed nothing on the subject (0 matching, 0 to review) is never quoted again: the affordability read, the smaller offer and the approval all see «no price» (re-plan)
    if (planNeedsRequote(plan) || planCannotRun(plan) || storedPlanReplanReason(plan)) return null;
    const price = repriceStoredPlan(plan);
    return price.reservePoints === plan.price.reservePoints && price.unitPricePoints === plan.price.unitPricePoints
      && price.deliveredRows === plan.price.deliveredRows ? price : null;
  } catch {
    return null;
  }
}

/**
 * PR-G (HoCR G1-G P2-1/P2-2): the trial sample logs (skip in enforce, would_offer in shadow) are written ONCE per mission plan per server instance, not on every 10 s card poll. The key reuses
 * the approval version's plan digest the caller already computed (no second hash of the plan); a call without a key (the edit preview, a customer action, not a poll) logs as before.
 */
const TRIAL_LOGGED = new Set<string>();
const TRIAL_LOGGED_MAX = 2000;
function logTrialOnce(logKey: string | undefined, line: Record<string, unknown>): void {
  if (logKey !== undefined) {
    const key = `${String(line.tag)}:${logKey}`;
    if (TRIAL_LOGGED.has(key)) return;
    if (TRIAL_LOGGED.size >= TRIAL_LOGGED_MAX) TRIAL_LOGGED.delete(TRIAL_LOGGED.values().next().value as string);
    TRIAL_LOGGED.add(key);
  }
  console.info(JSON.stringify(line));
}

/**
 * DT-20261213-trial-points C2 (gaps 1 and 2): the sample is offered ONLY to a trial account whose limits are in enforce. Not a trial, a standing that cannot be read (blocked, an error, no answer):
 * today's offer, unchanged (never a sample by mistake). Shadow: today's offer, and a sample that would have been offered is logged. Enforce on a shape with no sample: no smaller offer (top up), one log.
 */
async function trialSampleOf(client: any, userId: string, plan: PricedPlan, limit: number, logKey: string | undefined): Promise<{ kind: "today" } | { kind: "skip" } | { kind: "sample"; version: Extract<ReturnType<typeof sampleVersionOf>, { ok: true }>["version"] }> {
  let standing: TrialStanding;
  try {
    standing = await readTrialStanding(client, { user_id: userId });
  } catch {
    return { kind: "today" };
  }
  if (standing.trial !== true) return { kind: "today" };
  const sample = sampleVersionOf(plan, limit);
  if (standing.mode !== "enforce") {
    if (sample.ok) logTrialOnce(logKey, { tag: "trial.sample_would_offer", count: sample.version.count, full_rows: sample.version.sample.fullRows });
    return { kind: "today" };
  }
  if (!sample.ok) {
    logTrialOnce(logKey, { tag: "trial.sample_skip", reason: sample.reason });
    return { kind: "skip" };
  }
  return { kind: "sample", version: sample.version };
}

async function affordabilityOf(client: any, userId: string, plan: PricedPlan, logKey?: string): Promise<{
  view: CustomerAffordability;
  candidate?: PricedPlan;
  limit?: number;
}> {
  const price = checkedPrice(plan);
  const capPoints = effectiveJobPointsCap();
  const base = { capPoints, availablePoints: null, reservePoints: price?.reservePoints ?? null, limitedBy: null };
  if (!price) return { view: { ...base, mode: "edit", ...(storedPlanReplanReason(plan) ? { zeroMatch: true as const } : planToolUnavailable(plan) ? { toolUnavailable: true as const } : {}) } };
  const wallet = await readVerifiedWallet(client, userId);
  if (!wallet) return { view: { ...base, mode: "unavailable" } };
  const availablePoints = wallet.points;
  const limit = Math.min(wallet.wholePoints, capPoints);
  const info = { ...base, availablePoints };
  // the smallest mission a wallet can buy: a stored plan's minimum, or one point (no minimum since D-0404: an empty wallet is sent to top up, never offered a smaller count)
  const minimum = Math.max(1, price.settings?.minChargePoints ?? DEFAULT_MISSION_PRICING_SETTINGS.minChargePoints);
  if (wallet.wholePoints < minimum) return { view: { ...info, mode: "top_up", limitedBy: "wallet" }, limit };
  const fits = !price.overCap && price.reservePoints <= limit;
  if (fits && !plan.hold_cap_preview) return { view: { ...info, mode: "ready" }, limit };

  const limitedBy = wallet.wholePoints < capPoints && price.reservePoints > wallet.wholePoints ? "wallet" : "cap";
  // DT-20261219-r6-partial-rest PR-1 (HoCR G1 P2-2): kept on `fixedCountBasket` on purpose (no change to the hold_cap_preview path; pinned in tests/dt-20261219-r6-people-offer.test.ts)
  const root = fits && plan.hold_cap_preview ? fixedCountBasket(plan)?.root : undefined;
  // C2 gap 4: a sample continuation is never offered a smaller card (its count and its hold are the remainder the SQL fixed). The trial standing is read only where a sample can help: the WALLET
  // limits the plan (a sample is sized to a trial wallet, far below the job cap), the full card itself fits the job cap (what the sample leads to can be held after a top-up) and the card may be held
  // at all (a split card never is); every other view is today's, with no read
  const sampleCanHelp = limitedBy === "wallet" && !price.overCap && price.reservePoints <= capPoints && !isSplitBasket(plan.stages);
  const trial = root || plan.sampleContinuation !== undefined || !sampleCanHelp ? null : await trialSampleOf(client, userId, plan, limit, logKey);
  if (trial?.kind === "skip") return { view: { ...info, limitedBy, mode: "top_up" }, limit };
  const candidate = root
    ? { kind: "count" as const, count: root.planned_rows, plan, countAr: countAr(root.planned_rows, itemNounOf(root.title_ar)) }
    : trial?.kind === "sample" ? trial.version
    : plan.sampleContinuation !== undefined ? null : affordableVersionOf(plan, limit);
  // O-FIBER-NOPLAN PR-2: the root stage that reads the customer's own list (its full count is what «the full plan» means on the card)
  const listStage = plan.stages.find((s) => s.parent_key === null && s.engine?.list_input !== undefined);
  if (!candidate) {
    const fitsCap = (!price.overCap && price.reservePoints <= capPoints) || Boolean(affordableVersionOf(plan, capPoints));
    const canTopUp = limitedBy === "wallet" && fitsCap;
    return { view: { ...info, limitedBy: canTopUp ? "wallet" : "cap", mode: canTopUp ? "top_up" : "edit" }, limit };
  }
  return {
    view: {
      ...info, limitedBy, mode: "offer",
      offer: { kind: candidate.kind, count: candidate.count, countAr: candidate.countAr,
        reservePoints: candidate.plan.price.reservePoints, maxChargePoints: candidate.plan.price.maxChargePoints,
        ...(trial?.kind === "sample" ? { sample: trial.version.sample } : {}),
        ...(candidate.kind === "count" && listStage ? { list: { total: listStage.planned_rows, totalAr: countAr(listStage.planned_rows, itemNounOf(listStage.title_ar)), fullPoints: price.maxChargePoints,
          fullReservePoints: price.reservePoints,
          // the SAME test approveForCustomer applies (no preview card, not over the cap, wholePoints >= reservePoints): topping up exactly this many whole points makes the full plan approvable
          topUpPoints: !plan.hold_cap_preview && !price.overCap && price.reservePoints <= capPoints ? Math.max(1, price.reservePoints - wallet.wholePoints) : null } } : {}) },
    },
    candidate: candidate.plan,
    limit,
  };
}

/** One mission as the customer reads it (never the plan's endpoints, costs, errors or workers): the view the card and the live panel draw. */
export async function loadCustomerMission(client: any, input: { id: string; userId: string; now?: number; isGuest?: boolean }) {
  // STAGE 3 S5: the approval time is read only when DIGER_STAGE3_QUEUE is on (unset: the select is exactly what it was)
  const stage3Queue = stage3QueueOn();
  const { data: mission, error: missionError } = await client.from(MISSION_TABLE).select(`${SAFE_COLUMNS},plan,updated_at,quote_id${stage3Queue ? ",approved_at" : ""}`).eq("id", input.id).eq("user_id", input.userId).maybeSingle();
  // DT-20261205-planning-resilience D: a read that FAILED is not «not found»: it answers 503 (the card counts it as http_503 and keeps what it has), never 404
  if (missionError) return bad(503, READ_UNAVAILABLE_AR);
  if (!mission || mission.user_id !== input.userId || hasAddonMarker(mission)) return bad(404, "المهمة غير موجودة.");
  const fetchJob = mission.job_id && mission.status === "completed"
    ? client.from("jobs").select("delivered_units").eq("id", mission.job_id).maybeSingle()
    : Promise.resolve({ data: null });
  const [events, calls, queue, jobRes] = await Promise.all([
    client.from(MISSION_EVENTS_TABLE).select("id,kind,message_ar,counts,created_at").eq("mission_id", input.id).order("id", { ascending: true }).limit(500),
    client.from(MISSION_CALLS_TABLE).select("id", { count: "exact", head: true }).eq("mission_id", input.id).neq("status", "refused"),
    readQueue(client, mission, input.now),
    fetchJob,
  ]);
  // the same for the events: a view drawn from a failed events read would show a mission without its lines or its ending
  if (events?.error) return bad(503, READ_UNAVAILABLE_AR);
  const jobDeliveredUnits = jobRes?.data?.delivered_units;
  const row: MissionRowForCustomer = {
    id: mission.id, status: mission.status, question_ar: mission.question_ar ?? null, plan_public: mission.plan_public ?? null, reserved_points: mission.reserved_points ?? null,
    unit_price_points: mission.unit_price_points ?? null, delivered_units: mission.delivered_units ?? null, charged_points: mission.charged_points ?? null, summary_ar: mission.summary_ar ?? null,
    files: Array.isArray(mission.files) ? mission.files : null, created_at: mission.created_at,
    error: mission.error ?? null,
    ...(typeof jobDeliveredUnits === "number" ? { charged_units: Number(jobDeliveredUnits) } : {}),
  };
  const evs: EventForCustomer[] = (Array.isArray(events?.data) ? events.data : []).map((e: any) => ({ id: Number(e.id), kind: String(e.kind), message_ar: String(e.message_ar ?? ""), counts: e.counts && typeof e.counts === "object" ? e.counts : {}, created_at: String(e.created_at) }));
  // the e-mail is promised only while it will really be sent (read only while the mission is in the worker's hands, when the line is shown)
  let emailWillBeSent: boolean | undefined;
  if (mission.status === "approved" || mission.status === "executing") {
    try { emailWillBeSent = userWillBeEmailed((await client.auth?.admin?.getUserById?.(input.userId))?.data?.user); } catch { emailWillBeSent = false; }
  }
  const view = customerMissionView({ mission: row, requestText: String(mission.request_text ?? ""), events: evs, queue, callsMade: typeof calls?.count === "number" ? calls.count : 0, now: input.now, emailWillBeSent, ...(stage3Queue ? { stage3Queue: { approvedAtMs: Date.parse(String(mission.approved_at ?? "")) || null } } : {}) });
  const approvalVersion = mission.status === "plan_ready" ? approvalVersionOf(mission) : null;
  const approvalState = approvalStateOf(mission);
  const affordability = !input.isGuest && approvalVersion && approvalState === "unapproved"
    ? (await affordabilityOf(client, input.userId, mission.plan, `${mission.id}:${approvalVersion.planHash}`)).view : undefined;
  return {
    ok: true as const, status: mission.status as string, requestText: String(mission.request_text ?? ""),
    view: { ...view, approvalState, ...(approvalVersion ? { approvalVersion } : {}), ...(affordability ? { affordability } : {}) },
  };
}

const APPROVE_MESSAGES: Record<string, string> = {
  insufficient_balance: "رصيدك لا يكفي لحجز هذه المهمة. اشحن رصيدك ثم اعتمدها؛ خطتك محفوظة ولم يُخصم شيء.",
  concurrency_limit: "عندك مهام شغالة بالفعل. انتظر اكتمال إحداها ثم اعتمد هذه؛ خطتك محفوظة ولم يُخصم شيء.",
  quote_expired: "انتهت صلاحية السعر المعروض، ولم يُخصم أي رصيد. اضغط «اعتمد» مجددًا لتحديث السعر وتأكيد البدء.",
  plan_changed: "تغيّر سعر الخطة في النظام، ولم يُخصم شيء من رصيدك. أعد إرسال الطلب ليُحسب لك بالسعر المحدّث.",
  quote_failed: "المهمة أكبر من الحد المسموح للحجز الواحد. قلّل العدد المطلوب ثم أعد الطلب؛ لم يُخصم شيء.",
  accept_failed: "تعذّر حجز الرصيد الآن؛ حاول بعد قليل ولم يُخصم شيء.",
  paid_consent_pending: PAID_SOURCES_REQUIRED_AR,
};

/**
 * Approve. A guest is told to sign up first, an unverified account to verify its e-mail. `precheck` is the route's own gate (provider gate, busy state, concurrency): it runs before anything is reserved.
 * The reserve itself is the shared approval path (the existing money functions); on success the customer is told once that the page may be closed.
 */
const NOT_A_MISSION_AR = "هذا طلب على ملف سُلّم من قبل، وليس طلب بيانات جديدًا؛ لا يُعتمد من هنا.";

export async function approveForCustomer(client: any, input: { id: string; userId: string; isGuest: boolean; emailVerified: boolean; approvalVersion?: unknown; precheck?: () => Promise<{ ok: true } | { ok: false; status: number; error: string }>; onApproved?: (r: { jobId: string }) => Promise<void> }): Promise<CustomerResult<{ jobId: string; reservePoints: number }>> {
  if (input.isGuest) return bad(401, SIGNUP_TO_APPROVE_AR);
  if (!input.emailVerified) return bad(403, "فعّل بريدك الإلكتروني أولًا ثم اعتمد المهمة.");
  const { data: mission } = await client.from(MISSION_TABLE).select("id,user_id,status,plan,updated_at,job_id,quote_id")
    .eq("id", input.id).eq("user_id", input.userId).maybeSingle();
  if (!mission || mission.user_id !== input.userId) return bad(404, "المهمة غير موجودة.");
  if (mission.status === "approved" || mission.status === "executing") {
    return bad(409, hasApprovalLink(mission) ? "هذه المهمة معتمدة وتعمل بالفعل." : MISSION_APPROVAL_PENDING_AR);
  }
  if (mission.status !== "plan_ready") return bad(409, "لا توجد خطة جاهزة للاعتماد.");
  // MONEY PR 7d: a review, review-fix or edit request of a DELIVERED file is a row of this table whose plan is `{ addon }`, not a mission plan. It is approved by its own function (a later task), never here: refused BEFORE anything is read or held
  if (hasAddonMarker(mission)) return bad(409, NOT_A_MISSION_AR);
  // DT-20261206-split-two-stage-baskets (D-0484): the shape fence FIRST, before any price, cap, wallet or top-up answer (a card that may not be held is never offered a top-up)
  if (isSplitBasket((mission.plan as PricedPlan | null)?.stages)) return bad(409, APPROVE_MESSAGES.plan_changed);
  // DT-20261212 Bushehr PR-1 (D-0574): a card priced on a sample with nothing on the subject is refused before any price, cap, wallet or money call (nothing is held); the customer plans again
  if (storedPlanReplanReason(mission.plan as PricedPlan | null)) return bad(409, ZERO_MATCH_REPLAN_AR);
  // DT-20261230-held-card-guard: a card that can no longer run is refused before any price, cap, wallet or money call
  if (mission.plan && planToolUnavailable(mission.plan as PricedPlan)) return bad(409, TOOL_UNAVAILABLE_AR);
  // PR B: a social plan the compiler did not build is refused BEFORE the reserve (nothing is held, no money function is called)
  if (!modelPlanningForTests() && isStaleSocialPlan(mission.plan)) return bad(410, EXPIRED_SOCIAL_PLAN_AR);
  const snapshot: ApprovalSnapshot = {
    id: mission.id, user_id: mission.user_id, status: mission.status, plan: mission.plan, updated_at: mission.updated_at,
  };
  if (!matchesApprovalVersion(input.approvalVersion, approvalVersionOf(snapshot))) return staleApproval();
  if (input.precheck) {
    const gate = await input.precheck();
    if (!gate.ok) return bad(gate.status, gate.error);
  }
  // DT-20261213-trial-points C4a (HoCR C2 P2-1, CTO D-0624): sample terms are only for an account that is STILL a trial in enforce. A customer who has since topped up (or whose standing is blocked or
  // unknown) is never held N rows at sample terms: the card is quoted again as today's full card, saved, and the approval is refused with no money call. A card without a sample pin reads nothing here
  // a paid company card whose stored schedule does not match it is refused BEFORE any price, wallet or money call (nothing is held): the worker would refuse it after the hold
  const staleCard = await fundedCardRefusal(client, snapshot.id, input.userId, snapshot.plan as PricedPlan);
  if (staleCard) return bad(409, staleCard);
  if ((snapshot.plan as PricedPlan).price_pin?.kind === "sample" && !(await stillEnforceTrial(client, input.userId))) return requoteSample(client, snapshot);
  const price = checkedPrice(snapshot.plan);
  if (!price) return bad(409, APPROVE_MESSAGES.plan_changed);
  if (snapshot.plan.hold_cap_preview || price.overCap || price.reservePoints > effectiveJobPointsCap()) return affordabilityChanged(409);
  const wallet = await readVerifiedWallet(client, input.userId);
  if (!wallet) return affordabilityChanged(409);
  if (wallet.wholePoints < price.reservePoints) return affordabilityChanged(402, APPROVE_MESSAGES.insufficient_balance);
  const r = await approveMissionOnce(client, { id: input.id, actorId: input.userId, expectUserId: input.userId, snapshot, messages: APPROVE_MESSAGES });
  if (!r.ok) {
    if (r.code === "stale_plan") return staleApproval();
    if (r.code === "approval_pending") return { ...bad(r.status, r.error), code: "approval_pending" };
    if (r.code === "insufficient_balance") return affordabilityChanged(402, r.error);
    return bad(r.status, r.error);
  }
  try { await input.onApproved?.({ jobId: r.jobId }); } catch { /* the notice never changes the approval */ }
  return { ok: true, jobId: r.jobId, reservePoints: r.reservePoints };
}

export async function cancelForCustomer(client: any, input: { id: string; userId: string }): Promise<CustomerResult<{ requestText: string }>> {
  const { data } = await client.from(MISSION_TABLE).select(`id,user_id,status,request_text,${ADDON_MARKER_COLUMN}`).eq("id", input.id).maybeSingle();
  if (!data || data.user_id !== input.userId) return bad(404, "المهمة غير موجودة.");
  // a review request has its own cancel (stage4/reviewRequest.ts): it checks that the request is unpaid and was never put through an approval, which this one does not know how to
  if (hasAddonMarker(data)) return bad(409, ADDON_ROW_REFUSAL_AR);
  // before approval nothing is held: cancelling is just a status. A mission that holds money ends by its own settlement.
  if (!CANCELLABLE.includes(data.status)) return bad(409, data.status === "cancelled" ? "هذه المهمة أُلغيت بالفعل." : "لا يمكن إلغاء مهمة بدأ تنفيذها؛ ينتهي حجزها بالتسوية.");
  // the update is read back: a compare-and-set that matched no row (the worker took the mission in the meantime) changed nothing and must never be answered as a cancel that worked
  const upd = await client.from(MISSION_TABLE).update({ status: "cancelled", updated_at: new Date().toISOString() }).eq("id", input.id).eq("user_id", input.userId).in("status", CANCELLABLE).select("id");
  if (upd.error) return bad(500, "تعذّر الإلغاء.");
  if (Array.isArray(upd.data) && upd.data.length === 0) return bad(409, "تغيّرت حالة المهمة قبل أن نلغيها؛ حدّث الصفحة وحاول مرة أخرى.");
  return { ok: true, requestText: String(data.request_text ?? "") };
}

/**
 * ROUND 57: «اكتب الطلب من جديد» READS the request's words back into the chat box and changes NOTHING: the plan on the card stays until the customer sends the new request (the chat then replaces it, as any new request does).
 * 13 Nov: the button cancelled the plan first, so a customer who opened the box and changed their mind had lost the plan. Read only; the customer's own mission only.
 */
export async function requestTextForCustomer(client: any, input: { id: string; userId: string }): Promise<CustomerResult<{ requestText: string }>> {
  const { data } = await client.from(MISSION_TABLE).select(`id,user_id,request_text,${ADDON_MARKER_COLUMN}`).eq("id", input.id).maybeSingle();
  if (!data || data.user_id !== input.userId || hasAddonMarker(data)) return bad(404, "المهمة غير موجودة.");
  return { ok: true, requestText: String(data.request_text ?? "") };
}

/** The mapped items of the page each stage's yield was measured on, read from the mission's own folder (null for a stage whose page is unavailable: its measured yield stays). */
async function readYieldRows(client: any, missionId: string, plan: PricedPlan): Promise<Map<string, Array<Record<string, unknown>>>> {
  const out = new Map<string, Array<Record<string, unknown>>>();
  for (const s of plan.stages) {
    if (!s.relevance || !s.yield_from || !/^out_\d{4,6}$/.test(s.yield_from)) continue;
    try {
      const { data } = await client.storage.from(AGENT_BUCKET).download(`${missionId}/out/${s.yield_from}.json`);
      const parsed = JSON.parse(typeof data?.text === "function" ? await data.text() : String(data ?? ""));
      if (Array.isArray(parsed) && parsed.every((r) => r && typeof r === "object")) out.set(s.key, parsed as Array<Record<string, unknown>>);
    } catch { /* the measured yield stays */ }
  }
  return out;
}

/**
 * THE CUSTOMER EDITS THE PLAN (the number of items, the period, the language, each exclusion, the main columns) while it waits for approval: applied to the stored plan by code, priced again by code (the model never decides a price),
 * stored with the card's own view, and shown again. Only a plan that is still «plan_ready» changes; once approved, the plan is what was priced and held. Nothing is held or charged here.
 */
async function preparePlanEdit(client: any, missionId: string, plan: PricedPlan, edits: unknown): Promise<CustomerResult<{ edited: PricedPlan }>> {
  const rows = await readYieldRows(client, missionId, plan);
  const r = applyPlanEdits(plan, edits, { yieldRows: (s: PricedStage) => rows.get(s.key) ?? null });
  if (!r.ok) return bad(r.code === "zero_match_replan" ? 409 : 400, r.errorAr);
  // capability_discovery_v1 plans only: the customer's edit is the one change of the stored parameters allowed before approval; the record of the approved scope follows it (no record: unchanged)
  const resealed = resealCapabilitySelection(r.plan);
  // D-0502 fix 4: a model-first ready card is sealed again before it is saved (neutral card, gap lines, conditions from the re-derived constraints); a card that still does not match its enforcement is not saved
  // (only a card built with stage constraints, i.e. sealed at publication by this release; an older card keeps today's edit, byte for byte)
  const parity = Boolean(resealed.compiled?.llm && resealed.compiled?.constraints);
  const sealed = parity ? sealCardParity(resealed) : null;
  if (sealed && sealed.issues.length > 0) return bad(400, "تعذّر حفظ تعديلك.");
  const edited = sealed ? sealed.plan : resealed;
  // DT-20261206-split-two-stage-baskets (D-0484): an edit never saves a card that may not be held as one basket (restoring a follow-up stage beside another item)
  if (isSplitBasket(edited.stages)) return bad(409, APPROVE_MESSAGES.plan_changed);
  return { ok: true, edited };
}

export async function editPlanForCustomer(client: any, input: { id: string; userId: string; edits: unknown; approvalVersion?: unknown; requireApprovalVersion?: boolean }): Promise<CustomerResult<{ status: string; requestText: string; editedAr: string }>> {
  const { data: mission } = await client.from(MISSION_TABLE).select("id,user_id,status,plan,request_text,updated_at").eq("id", input.id).eq("user_id", input.userId).maybeSingle();
  if (!mission || mission.user_id !== input.userId) return bad(404, "المهمة غير موجودة.");
  if (hasAddonMarker(mission)) return bad(409, ADDON_ROW_REFUSAL_AR);
  if (mission.status !== "plan_ready" || !mission.plan) return bad(409, "لا يمكن تعديل الخطة الآن.");
  // C2 gap 4: a sample continuation's plan is fixed by the SQL marker (the trigger refuses any change): refused before anything is written
  if ((mission.plan as PricedPlan).sampleContinuation !== undefined) return bad(409, CONTINUATION_FIXED_AR);
  const version = approvalVersionOf(mission);
  if (input.requireApprovalVersion && !matchesApprovalVersion(input.approvalVersion, version)) return staleApproval();
  const plan = mission.plan as PricedPlan;
  const stale = await fundedCardRefusal(client, mission.id, input.userId, plan);
  if (stale) return bad(409, stale);
  // C2: any customer edit drops the sample pin (only the server's `smaller` writes one): the edited card is priced as today
  const prepared = await preparePlanEdit(client, input.id, stripPin(plan), input.edits);
  if (!prepared.ok) return prepared;
  const { edited } = prepared;
  const upd = await saveReadyPlan(client, mission, edited);
  if (upd.error) return bad(500, "تعذّر حفظ تعديلك.");
  if (!Array.isArray(upd.data) || upd.data.length !== 1) return staleApproval();
  await client.from(MISSION_EVENTS_TABLE).insert({ mission_id: input.id, kind: "plan", message_ar: "حدّثنا الخطة بحسب تعديلك، والسعر محسوب من جديد.", counts: { stages: edited.stages.length, rows: edited.price.deliveredRows, unit_points_x1000: Math.round(edited.price.unitPricePoints * 1000), reserve_points: edited.price.reservePoints } });
  return { ok: true, status: "plan_ready", requestText: String(mission.request_text ?? ""), editedAr: editSummaryAr(plan, edited) };
}

export type PlanEditPreview = {
  reservePoints: number;
  maxChargePoints: number;
  deliveredRows: number;
  overCap: boolean;
  mode: CustomerAffordability["mode"];
  limitedBy: CustomerAffordability["limitedBy"];
  availablePoints: number | null;
  capPoints: number;
  shortPoints: number;
  approvalVersion: ApprovalVersion | null;
};

/**
 * DRY RUN OF THE CUSTOMER'S PLAN EDIT (DT-20261212 E-server): shares the exact owner/status guards, yield read, `applyPlanEdits`, parity seal, split-basket refusal, and wallet check of `editPlanForCustomer`,
 * but never saves the mission, never inserts an event, and never touches any money path.
 */
export async function previewPlanEditForCustomer(client: any, input: { id: string; userId: string; edits: unknown }): Promise<CustomerResult<{ preview: PlanEditPreview }>> {
  const { data: mission } = await client.from(MISSION_TABLE).select("id,user_id,status,plan,request_text,updated_at").eq("id", input.id).eq("user_id", input.userId).maybeSingle();
  if (!mission || mission.user_id !== input.userId) return bad(404, "المهمة غير موجودة.");
  if (hasAddonMarker(mission)) return bad(409, ADDON_ROW_REFUSAL_AR);
  if (mission.status !== "plan_ready" || !mission.plan) return bad(409, "لا يمكن تعديل الخطة الآن.");
  if ((mission.plan as PricedPlan).sampleContinuation !== undefined) return bad(409, CONTINUATION_FIXED_AR);
  const stale = await fundedCardRefusal(client, mission.id, input.userId, mission.plan as PricedPlan);
  if (stale) return bad(409, stale);
  const prepared = await preparePlanEdit(client, input.id, stripPin(mission.plan as PricedPlan), input.edits);
  if (!prepared.ok) return prepared;
  const { edited } = prepared;
  const { view } = await affordabilityOf(client, input.userId, edited);
  return {
    ok: true,
    preview: {
      reservePoints: edited.price.reservePoints,
      maxChargePoints: edited.price.maxChargePoints,
      deliveredRows: edited.price.deliveredRows,
      overCap: edited.price.overCap,
      mode: view.mode,
      limitedBy: view.limitedBy,
      availablePoints: view.availablePoints,
      capPoints: view.capPoints,
      shortPoints: view.availablePoints == null ? 0 : Math.max(0, Math.ceil(edited.price.reservePoints - view.availablePoints)),
      approvalVersion: approvalVersionOf(mission),
    },
  };
}

/**
 * THE PRICE OF ONE PAID SOURCES CHOICE ON THE CARD (DT-20261204-free-route-price A3, HoCR note bound by D-0445): the same owner-scoped read as `editPlanForCustomer` (the customer's own ready plan, never a file
 * add-on), the same yield rows as the edit's context, and the approval version of exactly that stored plan. The card sends the switch through `editPlanForCustomer` with that version and
 * `requireApprovalVersion`, so a plan saved after this preview is refused as stale, never edited at a price the customer did not see. Nothing is held, charged or stored here.
 */
export async function previewPaidSourcesForCustomer(client: any, input: { id: string; userId: string; stageKey: string }): Promise<CustomerResult<{ preview: ReturnType<typeof paidSourcesPreview>; approvalVersion: ApprovalVersion | null }>> {
  const { data: mission } = await client.from(MISSION_TABLE).select("id,user_id,status,plan,request_text,updated_at").eq("id", input.id).eq("user_id", input.userId).maybeSingle();
  if (!mission || mission.user_id !== input.userId) return bad(404, "المهمة غير موجودة.");
  if (hasAddonMarker(mission)) return bad(409, ADDON_ROW_REFUSAL_AR);
  if (mission.status !== "plan_ready" || !mission.plan) return bad(409, "لا يمكن تعديل الخطة الآن.");
  const plan = mission.plan as PricedPlan;
  // D-0458: a paid-only stage has no switch (no free side to choose), so there is nothing to preview
  if (!plan.stages.some((s) => s.key === input.stageKey && s.paid_sources && s.paid_sources.paid_only !== true)) return bad(400, "هذه المرحلة غير موجودة في الخطة.");
  const rows = await readYieldRows(client, input.id, plan);
  const preview = paidSourcesPreview(plan, input.stageKey, { yieldRows: (s: PricedStage) => rows.get(s.key) ?? null });
  return { ok: true, preview, approvalVersion: approvalVersionOf(mission) };
}

/** Trial + enforce, read now (the same reader as the card's view); a blocked standing, an error or a throw is NOT (fail closed: never sample terms when in doubt). */
async function stillEnforceTrial(client: any, userId: string): Promise<boolean> {
  try {
    const standing = await readTrialStanding(client, { user_id: userId });
    return standing.trial === true && standing.mode === "enforce";
  } catch {
    return false;
  }
}

/**
 * C4a: a sample-pinned card whose customer is no longer an enforce trial becomes today's card again: the pin is dropped and the count goes back to the full card's F through the customer's own edit path
 * (`preparePlanEdit`: today's price, reseal, shape fence); if that edit is refused, the card keeps its N rows without the pin (today's unit for N). Saved as a ready card (a new approval version), one plan
 * event, and 409 `plan_changed`: nothing is held or charged; the customer sees today's affordability on the next view.
 */
async function requoteSample(client: any, mission: ApprovalSnapshot): Promise<CustomerResult<{ jobId: string; reservePoints: number }>> {
  const pinned = mission.plan as PricedPlan;
  const base = stripPin(pinned);
  const pin = samplePinOf(pinned.price_pin);
  const full = pin ? await preparePlanEdit(client, mission.id, base, { count: pin.full_rows }) : null;
  const next: PricedPlan = full?.ok ? full.edited : { ...base, price: repriceStoredPlan(base) };
  const upd = await saveReadyPlan(client, mission, next);
  if (upd.error) return bad(500, "تعذّر تحديث الخطة.");
  if (!Array.isArray(upd.data) || upd.data.length !== 1) return staleApproval();
  await client.from(MISSION_EVENTS_TABLE).insert({ mission_id: mission.id, kind: "plan", message_ar: "حدّثنا الخطة بسعرها الكامل، والسعر محسوب من جديد.", counts: { stages: next.stages.length, rows: next.price.deliveredRows, unit_points_x1000: Math.round(next.price.unitPricePoints * 1000), reserve_points: next.price.reservePoints } });
  return bad(409, SAMPLE_REQUOTED_AR);
}

export const FUNDED_CARD_STALE_AR = "تعذّر اعتماد هذه الخطة أو تعديلها بسبب خطأ عندنا، ولم يُخصم منك شيء. اكتب طلبك من جديد لنجهّز لك خطة صحيحة.";
export const FUNDED_CARD_UNREAD_AR = "تعذّر التحقق من الخطة الآن، ولم يُخصم منك شيء. أعد المحاولة بعد قليل.";

/** Null: the card has no paid company stage, or its schedule is stored for exactly this card. */
async function fundedCardRefusal(client: any, missionId: string, userId: string, plan: PricedPlan | null): Promise<string | null> {
  if (!plan?.stages?.some(isFundedStage)) return null;
  const proof = await readFundedProof(client, missionId, userId, plan);
  return proof === "absent" ? FUNDED_CARD_STALE_AR : proof === "unread" ? FUNDED_CARD_UNREAD_AR : null;
}

async function saveReadyPlan(client: any, mission: ApprovalSnapshot, plan: PricedPlan) {
  // DT-20261206-split-two-stage-baskets (D-0484): the last line under every web save of a ready card (its callers refuse first)
  if (isSplitBasket(plan.stages)) throw new Error("split_shape");
  // the schedule of a paid company card follows the card to its new digest BEFORE the card is saved; a card that cannot carry it is not saved
  if (!(await carryFundedProof(client, mission.id, mission.user_id, mission.plan as PricedPlan, plan, loadTregCatalog()))) return { data: null, error: new Error("funded_proof") };
  const previous = Date.parse(mission.updated_at);
  const next = new Date(Number.isFinite(previous) ? Math.max(Date.now(), previous + 1) : Date.now()).toISOString();
  const update = client.from(MISSION_TABLE).update({
    plan, plan_public: publicPlanOf(plan), unit_price_points: plan.price.unitPricePoints,
    reserved_points: plan.price.reservePoints, updated_at: next,
  }).eq("id", mission.id).eq("user_id", mission.user_id).eq("status", "plan_ready");
  return (mission.updated_at == null ? update.is("updated_at", null) : update.eq("updated_at", mission.updated_at)).select("id");
}

function matchesOffer(supplied: unknown, offer: OfferSelection): boolean {
  if (!supplied || typeof supplied !== "object") return false;
  const candidate = supplied as Partial<OfferSelection>;
  return candidate.kind === offer.kind && candidate.count === offer.count && candidate.reservePoints === offer.reservePoints;
}

/** Select the server's current offer for this exact owned plan. Nothing is held here. */
export async function smallerVersionForCustomer(client: any, input: { id: string; userId: string; approvalVersion: unknown; offer: unknown }): Promise<CustomerResult<{ status: string }>> {
  const { data: mission } = await client.from(MISSION_TABLE).select("id,user_id,status,plan,updated_at").eq("id", input.id).eq("user_id", input.userId).maybeSingle();
  if (!mission || mission.user_id !== input.userId) return bad(404, "المهمة غير موجودة.");
  if (hasAddonMarker(mission)) return bad(409, ADDON_ROW_REFUSAL_AR);
  if (mission.status !== "plan_ready" || !mission.plan) return bad(409, "لا يمكن تعديل الخطة الآن.");
  // C2 gap 4: refused before any read of the wallet and any write
  if ((mission.plan as PricedPlan).sampleContinuation !== undefined) return bad(409, CONTINUATION_FIXED_AR);
  const stale = await fundedCardRefusal(client, mission.id, input.userId, mission.plan as PricedPlan);
  if (stale) return bad(409, stale);
  const version = approvalVersionOf(mission);
  if (!matchesApprovalVersion(input.approvalVersion, version)) return staleApproval();
  const { view, candidate, limit } = await affordabilityOf(client, input.userId, mission.plan, `${mission.id}:${version!.planHash}`);
  if (!candidate || !view.offer || limit == null) {
    if (input.offer != null || view.mode === "unavailable") return affordabilityChanged(409);
    return bad(400, "لا توجد نسخة أصغر تناسب الحد المسموح أو رصيدك. غيّر طلبك أو ألغِ المهمة؛ ولم يُخصم شيء.");
  }
  if (!matchesOffer(input.offer, view.offer)) return affordabilityChanged(409);
  const { hold_cap_preview: _preview, ...selected } = candidate;
  const next = resealCapabilitySelection(selected);
  if (isSplitBasket(next.stages)) return affordabilityChanged(409);
  const price = checkedPrice(next);
  if (!price || price.overCap || price.reservePoints !== view.offer.reservePoints
    || price.reservePoints > limit
    // PR-G + A4M M1 (D-0878): a sample and a compiled one-root plain count are cut from `sampleBasketOf` (a compiled plan has no `reducibleCountBasket`); every other offer is checked on the basket it was cut from (`affordableVersionOf`: `reducibleCountBasket`, DT-20261219-r6-partial-rest PR-1)
    || (view.offer.kind === "count" && (next.price_pin?.kind === "sample" || next.compiled ? sampleBasketOf(next) : reducibleCountBasket(next))?.root.planned_rows !== view.offer.count)) return affordabilityChanged(409);
  // F2 (DT-20261212): the smaller card is sealed like an edit (neutral headline from the new numbers, notes re-derived); the price object is never touched
  const parity = Boolean(next.compiled?.llm && next.compiled?.constraints);
  const sealed = parity ? sealCardParity(next) : null;
  if (sealed && sealed.issues.length > 0) return bad(400, "تعذّر حفظ النسخة الأصغر.");
  const saved = sealed ? sealed.plan : next;
  if (!isDeepStrictEqual(saved.price, next.price)) return affordabilityChanged(409);
  const upd = await saveReadyPlan(client, mission, saved);
  if (upd.error) return bad(500, "تعذّر حفظ النسخة الأصغر.");
  if (!Array.isArray(upd.data) || upd.data.length !== 1) return staleApproval();
  await client.from(MISSION_EVENTS_TABLE).insert({ mission_id: input.id, kind: "plan", message_ar: "جهّزنا نسخة أصغر من الخطة تناسب الحد المسموح، والسعر محسوب من جديد.", counts: { stages: saved.stages.length, rows: saved.price.deliveredRows, unit_points_x1000: Math.round(saved.price.unitPricePoints * 1000), reserve_points: saved.price.reservePoints, ...(view.offer.kind === "per_post" ? { smaller_per_post: view.offer.count } : {}) } });
  return { ok: true, status: "plan_ready" };
}

export async function answerForCustomer(client: any, input: { id: string; userId: string; text: unknown }): Promise<CustomerResult> {
  const text = String(input.text ?? "").replace(/\s+/g, " ").trim();
  if (text.length < 1 || text.length > 1000) return bad(400, "اكتب إجابتك.");
  const { data } = await client.from(MISSION_TABLE).select(`id,user_id,status,request_text,plan,${ADDON_MARKER_COLUMN}`).eq("id", input.id).maybeSingle();
  if (!data || data.user_id !== input.userId) return bad(404, "المهمة غير موجودة.");
  if (hasAddonMarker(data)) return bad(409, ADDON_ROW_REFUSAL_AR);
  // C4a (HoCR C2 P2-8): a sample continuation's plan is fixed by the SQL marker: it never goes back to planning
  if ((data.plan as PricedPlan | null)?.sampleContinuation !== undefined) return bad(409, CONTINUATION_FIXED_AR);
  if (data.status !== "needs_input") return bad(409, "المهمة لا تنتظر إجابة.");
  const upd = await client.from(MISSION_TABLE).update({ answer_text: text, status: "queued", question_ar: null, worker_id: null, lease_until: null, updated_at: new Date().toISOString() }).eq("id", input.id).eq("status", "needs_input");
  if (upd.error) return bad(500, "تعذّر حفظ الإجابة.");
  await client.from(MISSION_EVENTS_TABLE).insert({ mission_id: input.id, kind: "answer", message_ar: "وصلت إجابتك وعاد الوكيل إلى التخطيط.", counts: {} });
  return { ok: true };
}

type CustomerFileDescriptor = { name: string; path: string; kind?: string; sha256?: unknown };

function isSealedWorkbook(file: CustomerFileDescriptor): boolean {
  return file.kind === "xlsx" && file.name === "result.xlsx" && file.path === "result/result.xlsx"
    && typeof file.sha256 === "string" && /^[a-f0-9]{64}$/.test(file.sha256);
}

/** A short-lived link to a result file of the customer's own mission. */
export async function customerFileLink(client: any, input: { id: string; userId: string; name: string }): Promise<CustomerResult<{ url: string; /** ROUND 20: the name the file is saved under (the route that serves the file itself writes it into its own header) */ download: string }>> {
  const { data: mission } = await client.from(MISSION_TABLE).select("id,user_id,files,plan,request_text,delivered_units,updated_at").eq("id", input.id).maybeSingle();
  // a review request has no file of its own to hand out here: the published versions of the delivered file are served by their own route
  if (!mission || mission.user_id !== input.userId || hasAddonMarker(mission)) return bad(404, "الملف غير موجود.");
  const files = Array.isArray(mission.files) ? (mission.files as CustomerFileDescriptor[]) : [];
  // ROUND 32: a CSV is never a stored file's link (the stored CSV is the deepest stage only) and never silently the Excel: a customer's CSV is built from the mission's Excel by `customerCsvFile`, which the route calls for a CSV name.
  // A mission that has only a CSV (the oldest) still gets an Excel built from it, saved in the mission's own folder
  if (input.name.toLowerCase().endsWith(".csv")) return bad(400, CSV_REQUEST_INVALID_AR);
  const customerName = input.name;
  let file = files.find((f) => f.name === customerName && f.kind !== "csv") ?? null;
  if (files.some((descriptor) => descriptor && Object.hasOwn(descriptor, "sha256"))) {
    if (!file || !isSealedWorkbook(file)) return bad(404, "الملف غير موجود.");
    try {
      const { data, error } = await client.storage.from(AGENT_BUCKET).download(`${input.id}/${file.path}`);
      if (error || !data || createHash("sha256").update(Buffer.from(await data.arrayBuffer())).digest("hex") !== file.sha256) {
        return bad(404, "الملف غير موجود.");
      }
    } catch { return bad(500, "تعذّر إنشاء رابط الملف."); }
  }
  if (!file && /^result\.(xlsx|csv)$/.test(input.name)) {
    const csv = files.find((f) => f.kind === "csv" || f.name.toLowerCase().endsWith(".csv"));
    if (csv) {
      try {
        const { data } = await client.storage.from(AGENT_BUCKET).download(`${input.id}/${csv.path}`);
        const text = typeof data?.text === "function" ? await data.text() : String(data ?? "");
        if (text) {
          const path = "result/result.xlsx";
          const up = await client.storage.from(AGENT_BUCKET).upload(`${input.id}/${path}`, await excelFromCsv(text), { contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", upsert: true });
          if (!up?.error) file = { name: "result.xlsx", path, kind: "xlsx" };
        }
      } catch { /* the customer is told the file is missing; nothing was charged or changed */ }
    }
  }
  if (!file) return bad(404, "الملف غير موجود.");
  // the name the customer saves is the mission's name (the same function as «طلباتي» and the e-mail's link use), never «result.xlsx»
  const download = missionDownloadName({ files: mission.files, kind: file.kind ?? customerName.split(".").pop() ?? "", plan: mission.plan, requestText: mission.request_text, deliveredUnits: mission.delivered_units, date: mission.updated_at });
  const { data, error } = await client.storage.from(AGENT_BUCKET).createSignedUrl(`${input.id}/${file.path}`, 120, { download });
  if (error || !data?.signedUrl) return bad(500, "تعذّر إنشاء رابط الملف.");
  return { ok: true, url: String(data.signedUrl), download };
}

/** The words a customer reads when a CSV cannot be given (never a file of another kind in its place, never a technical word). */
export const CSV_REQUEST_INVALID_AR = "طلب الملف غير صالح.";
export const CSV_NOT_READY_AR = "ملف CSV غير جاهز لهذه المهمة بعد.";
export const CSV_SOURCE_MISSING_AR = "ملف النتائج غير متاح لهذه المهمة، فلا نستطيع تجهيز ملف CSV منها. جرّب ملف إكسل أو تواصل معنا.";
export const CSV_UNREADABLE_AR = "تعذّر تجهيز ملف CSV من ملف النتائج. جرّب ملف إكسل أو تواصل معنا.";
export const CSV_STORAGE_FAILED_AR = "تعذّر تجهيز ملف CSV الآن. حاول بعد قليل.";
/** The two CSV names a customer may ask for: the data (one CSV for one stage, an archive of CSVs for more) and the methodology. */
export const CUSTOMER_CSV_NAMES: readonly string[] = ["result.csv", METHODOLOGY_FILE_NAME];

const isMissingObject = (error: unknown): boolean => {
  const e = error as { status?: unknown; statusCode?: unknown; message?: unknown } | null;
  return String(e?.status ?? e?.statusCode ?? "") === "404" || /not.?found|does not exist|no such/i.test(String(e?.message ?? ""));
};

/**
 * THE CUSTOMER'S CSV of a mission of THEIR OWN (the same ownership check as every other file of a mission), built from the mission's own Excel (csvFromExcel.ts): ONE delivered stage is a plain CSV; MORE THAN ONE is an archive with a CSV per stage and the
 * methodology, so no delivered stage is left out of an export that calls itself the mission's; `methodology.csv` is the methodology alone. Reads the mission's files and nothing else: no admin file (`admin/…`) is ever read, nothing is written, nothing is charged.
 * A missing or unreadable file is an Arabic error with its own status; the Excel is never given in a CSV's place.
 */
export async function customerCsvFile(client: any, input: { id: string; userId: string; name: string }): Promise<CustomerResult<{ body: Buffer; download: string; kind: "csv" | "zip" }>> {
  if (!CUSTOMER_CSV_NAMES.includes(input.name)) return bad(400, CSV_REQUEST_INVALID_AR);
  const { data: mission } = await client.from(MISSION_TABLE).select("id,user_id,files,plan,request_text,delivered_units,updated_at").eq("id", input.id).maybeSingle();
  if (!mission || mission.user_id !== input.userId) return bad(404, "الملف غير موجود.");
  const files = Array.isArray(mission.files) ? (mission.files as CustomerFileDescriptor[]) : [];
  const source = files.find((f) => typeof f?.path === "string" && (f.kind === "xlsx" || String(f.name ?? "").toLowerCase().endsWith(".xlsx")));
  if (!source) return bad(404, files.length === 0 ? CSV_NOT_READY_AR : CSV_SOURCE_MISSING_AR);
  const sealed = files.some((file) => file && Object.hasOwn(file, "sha256"));
  if (sealed && !isSealedWorkbook(source)) return bad(404, CSV_SOURCE_MISSING_AR);
  let bytes: Buffer;
  try {
    const { data, error } = await client.storage.from(AGENT_BUCKET).download(`${input.id}/${source.path}`);
    if (error || !data) return isMissingObject(error) || !error ? bad(404, CSV_SOURCE_MISSING_AR) : bad(502, CSV_STORAGE_FAILED_AR);
    bytes = typeof data.arrayBuffer === "function" ? Buffer.from(await data.arrayBuffer()) : Buffer.from(data as Uint8Array);
  } catch (e) {
    return isMissingObject(e) ? bad(404, CSV_SOURCE_MISSING_AR) : bad(502, CSV_STORAGE_FAILED_AR);
  }
  if (sealed && hash("sha256", bytes) !== source.sha256) return bad(500, CSV_UNREADABLE_AR);
  let exp;
  try { exp = await csvExportFromWorkbook(bytes); } catch { return bad(500, CSV_UNREADABLE_AR); }
  const named = (kind: string) => missionDownloadName({ files: mission.files, kind, plan: mission.plan, requestText: mission.request_text, deliveredUnits: mission.delivered_units, date: mission.updated_at });
  if (input.name === METHODOLOGY_FILE_NAME && exp.methodologyCsv === null) return bad(404, CSV_SOURCE_MISSING_AR);
  if (input.name === METHODOLOGY_FILE_NAME) return { ok: true, body: Buffer.from(exp.methodologyCsv!, "utf8"), download: `منهجية - ${named("csv")}`.replace(/\s+/g, " "), kind: "csv" };
  const pack = packageCsvExport(exp);
  return { ok: true, body: pack.body, download: named(pack.kind), kind: pack.kind };
}

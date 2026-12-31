import { createHash, randomBytes } from "node:crypto";
import { refundedPointsFromSettle } from "../server/settleRefund";
import { AGENT_CAPABILITY_SLUG, AGENT_JOB_LEASE_SECONDS, AGENT_JOB_POINTS_CAP, AGENT_MAX_DELIVERED_ROWS } from "./constants";
import { planNeedsRequote, planCannotRun } from "./catalogPriceGuard";
import { TOOL_UNAVAILABLE_AR } from "./toolUnavailable";
import { storedPlanReplanReason, ZERO_MATCH_REPLAN_AR } from "./zeroMatch";
import { carriedRevision, chargeForDelivered, executionBudgetUsd, legacyPriceMissionByCode, priceMissionByCode, reservePointsFor, settlementCharge, type MissionPriceResult } from "./price";
import { continuationPinOf, firstSentenceAr, samplePinOf, sampleShapeOf, stagePriceInputs, type PricedPlan, notCheaperDefaultStages, pendingPaidStages, storedFreeScopeHolds, PAID_SOURCES_REQUIRED_AR } from "./plan";
import { planStageWeights } from "./stageWeights";
import { isSplitBasket } from "./basketShape";
import { estimatedGroupKeys, settlementChargeByStage, stageUnitsOf, type StageCounts, type StageUnits } from "./stageUnits";

/**
 * The two money moments of a mission. BOTH go through the functions the website already uses; no money table is written by hand:
 *
 *   approve  create_quote_atomic -> accept_quote_atomic (reserves res_<job> in the ledger and creates the job) -> claim_job_chunk (a long lease on the job so the website's
 *            old driver never runs a chunk of it; complete_chunk or release_job_atomic ends it)
 *   settle   (a plan with an ESTIMATED people stage: settle_job_by_stage_atomic instead, stageUnits.ts; never a fallback to the next line) complete_chunk (records the delivered unique rows and clears the lease) -> settle_job_atomic (charge = ceil(delivered x the job's unit price), never above the reserve; the minimum charge is inside that unit, see missionPricing.ts; the rest
 *            of the hold is released). Nothing delivered: complete_chunk at zero rows (clears the lease) then release_job_atomic (the whole hold comes back, nothing is charged).
 *
 * Every function takes the Supabase client so the tests can hand it a fake that records the calls.
 */

export type ApproveResult =
  | { ok: true; jobId: string; quoteId: string; reservePoints: number; unitPricePoints: number; deliveredRows: number; executionBudgetUsd: number }
  | { ok: false; code: string; messageAr: string };

/** The card's price no longer holds (a catalog correction or a withdrawn tool): the customer plans again. Also the worker's line when an approved job is not run for a withdrawn tool. */
export const PLAN_CHANGED_AR = "تغيّر سعر الخطة عن المخزّن؛ أعد التخطيط.";
const APPROVE_FAILURES: Record<string, string> = {
  insufficient_balance: "رصيد حساب الاختبار لا يكفي لحجز هذه المهمة.",
  concurrency_limit: "لدى الحساب مهمتان نشطتان بالفعل؛ انتظر اكتمال إحداهما.",
  quote_expired: "انتهت صلاحية عرض السعر؛ أعد الاعتماد.",
  plan_changed: PLAN_CHANGED_AR,
  quote_failed: "تعذّر إنشاء عرض السعر (قد يكون الحد الأقصى للحجز في قاعدة البيانات أقل من هذه المهمة).",
  accept_failed: "تعذّر اعتماد العرض وحجز الرصيد.",
  claim_failed: "تعذّر إغلاق المهمة أمام المنفّذ القديم؛ رجع لمحفظتك ولم يُخصم أي رصيد.",
  // a plan with an ESTIMATED people stage is settled per stage (stageUnits.ts): when the database cannot do that yet, nothing is held and nothing is charged
  // a stage running paid sources waits for THIS stage's own confirmation (D-0445 P0-2): refused before anything is held, never reported as an over-cap mission
  paid_consent_pending: PAID_SOURCES_REQUIRED_AR,
  settle_unavailable: "تعذّر التأكد من جاهزية التسوية لهذه المهمة، ولم يُحجز أي رصيد. حاول بعد قليل.",
};
export const MISSION_APPROVAL_PENDING_AR = "نتحقق الآن من اعتماد طلبك بعد انقطاع مؤقت، ولن تُحجز نقاطك مرتين. حدّث الصفحة للاطّلاع على أحدث حالة.";

const fail = (code: string): ApproveResult => ({ ok: false, code, messageAr: APPROVE_FAILURES[code] ?? "تعذّر اعتماد المهمة." });

/** The stored plan priced AGAIN by code: what the site shows and reserves is never a stored number that nobody recomputed. */
export function repriceStoredPlan(plan: PricedPlan) {
  // a plan stored before the one pricing rule (no `rule` on its price) is approved at the price it showed: the old formula; a new one is priced again with the markup and the minimum it was priced with,
  // and with the provider-free unit it was sealed with (D-0404): a plan quoted before the marker carries none and re-prices exactly as it did
  if (plan.price.rule !== 2) {
    const legacy = legacyPriceMissionByCode(plan.stages.map((s) => ({ rows: s.planned_rows, costPerRowUsd: s.measured_cost_per_row_usd, deliver: s.deliver })));
    // C2: a pin exists only under the one rule; a pinned legacy plan is held by nobody
    return plan.price_pin === undefined ? legacy : { ...legacy, overCap: true };
  }
  // AMEND-1 (P0-1): a card sealed item by item re-prices item by item; a basket quote re-prices as the basket it showed
  const base = priceMissionByCode(stagePriceInputs(plan.stages, plan.contact_steps), { settings: plan.price.settings, freeSourceUnitPoints: carriedRevision(plan.price).freeSourceUnitPoints, byItems: carriedRevision(plan.price).byItems });
  return plan.price_pin === undefined ? base : pinnedPrice(plan, base);
}

/**
 * DT-20261213-trial-points C2 (PLAN §C2, §C1 continuation binding): a plan the server pinned is priced at the pinned unit u, never at the unit of its own (smaller) count.
 *   sample        N rows (N < F, the one shape sampleShapeOf admits): unit u, charge at most ceil(N x u), hold ceil(N x u x 1.15) (a listed rate: the charge itself)
 *   continuation  R rows = the marker's: unit u, charge and hold = the marker's remainder (sample + continuation never above P)
 * A pin that is not valid in full is a price nobody may hold: `overCap`, so the card offers no approval and the approval refuses (fail closed).
 */
function pinnedPrice(plan: PricedPlan, base: MissionPriceResult): MissionPriceResult {
  const refused = { ...base, overCap: true };
  if (plan.price_pin?.kind === "sample") {
    const pin = samplePinOf(plan.price_pin);
    const rows = base.deliveredRows;
    if (!pin || !sampleShapeOf(plan).ok || rows < 1 || rows >= pin.full_rows || plan.sampleContinuation !== undefined) return refused;
    const max = chargeForDelivered(rows, pin.unit_points);
    return { ...base, unitPricePoints: pin.unit_points, maxChargePoints: max, reservePoints: base.listedRate ? max : reservePointsFor(rows, pin.unit_points) };
  }
  const pin = continuationPinOf(plan);
  if (!pin || base.deliveredRows !== pin.rows || (base.items?.length ?? 0) > 0) return refused;
  return { ...base, unitPricePoints: pin.unit_points, maxChargePoints: pin.remainder_points, reservePoints: pin.remainder_points };
}

/**
 * IS THE PER-STAGE SETTLEMENT IN THE DATABASE? A probe call with a job id that cannot exist. Only the POSITIVE answer counts: the function ran and said «Job probe not found» (code P0001). Anything else (the function missing: 42883 or PGRST202, a network error,
 * a timeout, a permission error, an answer that is not an error) is «not ready», so an outage can never let a customer pay through a settlement that is not there. No row is read or written by the probe: the function stops at its first lookup.
 */
export async function perStageSettlementReady(client: any): Promise<boolean> {
  try {
    const probe = await client.rpc("settle_job_by_stage_atomic", { p_job_id: "probe", p_units: { base: 0, estimated: 0 } });
    const e = probe?.error;
    return !!e && e.code === "P0001" && typeof e.message === "string" && e.message.includes("Job probe not found");
  } catch {
    return false;
  }
}

/**
 * IS THE WEIGHTED SETTLEMENT (settle_job_by_weights_atomic, 20261204010000) IN THE DATABASE? The same probe as above: only «Job probe not found» (P0001) counts; anything else is «not ready».
 */
export async function weightedSettlementReady(client: any): Promise<boolean> {
  try {
    const probe = await client.rpc("settle_job_by_weights_atomic", { p_job_id: "probe", p_units: {} });
    const e = probe?.error;
    return !!e && e.code === "P0001" && typeof e.message === "string" && e.message.includes("Job probe not found");
  } catch {
    return false;
  }
}

/**
 * EX-1 (P0-1): two JSON values are the same value: objects by their fields whatever their order (a field holding `undefined` is a field JSON drops), arrays element by element in order, numbers, strings,
 * booleans and null exactly. Used where a stored (JSONB) value is compared with the one the code computes again.
 */
export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => sameValue(v, b[i]));
  const fields = (o: object) => Object.entries(o).filter(([, v]) => v !== undefined);
  const left = fields(a);
  const right = new Map(fields(b));
  return left.length === right.size && left.every(([k, v]) => right.has(k) && sameValue(v, right.get(k)));
}

export async function approveMission(client: any, mission: { id: string; user_id: string; plan: PricedPlan }, options: { now?: Date; expiresInMinutes?: number; atomicMission?: { actorId: string; expectedUpdatedAt: string } } = {}): Promise<ApproveResult> {
  // a card quoted before a catalog price correction (DT-20261119-11 D7): refused before any price is recomputed, any quote made or any point reserved
  if (planNeedsRequote(mission.plan)) return fail("plan_changed");
  // DT-20261230-held-card-guard: a card that can no longer run (a held tool, a missing required input) is never held
  if (planCannotRun(mission.plan)) return { ok: false, code: "plan_changed", messageAr: TOOL_UNAVAILABLE_AR };
  // DT-20261212 Bushehr PR-1 (D-0574): a stage whose sample showed nothing on the subject (0 matching, 0 to review) is never held: refused before any price is recomputed or any RPC
  if (storedPlanReplanReason(mission.plan)) return { ok: false, code: "plan_changed", messageAr: ZERO_MATCH_REPLAN_AR };
  // DT-20261206-split-two-stage-baskets (D-0484): a card of two or more items where one has a follow-up stage is never held as one basket (basketShape.ts), before any price or RPC
  if (isSplitBasket(mission.plan.stages)) return fail("plan_changed");
  const price = repriceStoredPlan(mission.plan);
  const stored = mission.plan.price;
  if (price.unitPricePoints !== stored.unitPricePoints || price.reservePoints !== stored.reservePoints || price.deliveredRows !== stored.deliveredRows) return fail("plan_changed");
  // AMEND-1 (P0-1): each item's own price (the settlement's weights) is the one the code computes again, never a stored number nobody recomputed
  // EX-1 (P0-1): compared BY VALUE: the stored plan is JSONB, which keeps the fields but not their order; the items and each item's stage keys keep their order
  if (!sameValue(price.items ?? null, stored.items ?? null)) return fail("plan_changed");
  if (price.overCap || price.deliveredRows > AGENT_MAX_DELIVERED_ROWS) return fail("quote_failed");
  // THE PAID SOURCES CONSENT AND THE FREE CLAIM (DT-20261204-free-route-price A4, D-0445), before anything is held: a stage running paid without ITS OWN confirmation refuses the whole approval (P0-2), and a
  // stage stored on its free side must still be provably free in its final stored form (P0-1)
  if (pendingPaidStages(mission.plan).length > 0) return fail("paid_consent_pending");
  if (mission.plan.stages.some((s) => s.paid_sources?.on === false && !storedFreeScopeHolds(s))) return fail("quote_failed");
  // D-0456: a split stage the customer did not choose must stand on its cheaper side at the stored count, priced exactly as above
  if (mission.plan.stages.some((s) => s.paid_sources) && notCheaperDefaultStages(mission.plan, (stages) => repriceStoredPlan({ ...mission.plan, stages })).length > 0) return fail("plan_changed");
  // A PLAN WITH AN ESTIMATED PEOPLE STAGE (DT-20261119-01): its two unit prices travel in the accepted quote, and the settlement that reads them must exist BEFORE anything is held (nothing moves when it does not)
  const hasEstimate = estimatedGroupKeys(mission.plan.stages).size > 0;
  const units = hasEstimate ? stageUnitsOf(mission.plan) : null;
  if (hasEstimate && units === null) return fail("settle_unavailable");
  if (units !== null && !(await perStageSettlementReady(client))) return fail("settle_unavailable");
  // A CARD WITH TWO OR MORE DELIVERED STAGES (DT-20261203-blended-settle, stageWeights.ts): each stage's share of the price is sealed in the quote, so a stage that delivers less is charged less. For a card
  // priced on ONE blended unit a database without the weighted settlement settles on that unit as before (never more), so nothing is probed for it
  const weights = units === null ? planStageWeights(mission.plan) : null;
  // DT-20261205-mixed-items P0-1 (Gate 2 r1, D-0542): A CARD PRICED ITEM BY ITEM IS NEVER SETTLED ON ITS ONE UNIT. That unit spreads the dear item's price over the cheap item's rows (a short delivery of
  // the cheap item would pay the dear item's share), so the card is held ONLY when its exact item weights exist AND the weighted settlement answers the probe; else it is refused before anything is held
  if (units === null && (stored.items?.length ?? 0) >= 2 && (weights === null || !(await weightedSettlementReady(client)))) return fail("settle_unavailable");

  const now = options.now ?? new Date();
  const quoteId = `quote_${randomBytes(12).toString("hex")}`;
  const items = [{
    capabilitySlug: AGENT_CAPABILITY_SLUG, endpointId: AGENT_CAPABILITY_SLUG, missionId: mission.id,
    unitPricePoints: price.unitPricePoints, targetVolumeMin: 1, targetVolumeMax: price.deliveredRows, unitCostUsd: price.costPerFinalRowUsd,
    // what «طلباتي» says about the request: the one sentence the customer approved
    summaryAr: firstSentenceAr(mission.plan.summary_ar),
    ...(units !== null ? { stageUnitsPoints: { base: units.base, estimated: units.estimated }, stageRowsPlanned: { base: units.rows.base, estimated: units.rows.estimated } } : {}),
    ...(weights !== null ? { stageWeights: weights } : {}),
  }];
  const formats = ["xlsx", "csv"];
  const quoteHash = createHash("sha256").update(JSON.stringify({ items, formats })).digest("hex");
  const expiresAt = new Date(now.getTime() + (options.expiresInMinutes ?? 30) * 60_000).toISOString();

  const approval = (jobId: string): ApproveResult => ({
    ok: true, jobId, quoteId, reservePoints: price.reservePoints, unitPricePoints: price.unitPricePoints,
    deliveredRows: price.deliveredRows, executionBudgetUsd: executionBudgetUsd(price.reservePoints),
  });
  if (options.atomicMission) {
    const pending: ApproveResult = { ok: false, code: "approval_pending", messageAr: MISSION_APPROVAL_PENDING_AR };
    let response;
    try {
      response = await client.rpc("accept_mission_quote_atomic", {
        p_mission_id: mission.id, p_user_id: mission.user_id, p_actor_id: options.atomicMission.actorId,
        p_expected_plan: mission.plan, p_expected_updated_at: options.atomicMission.expectedUpdatedAt,
        p_quote_id: quoteId, p_quote_hash: quoteHash, p_items: items, p_total_points: price.reservePoints,
        p_output_formats: formats, p_expires_at: expiresAt, p_lease_seconds: AGENT_JOB_LEASE_SECONDS,
      });
    } catch {
      return pending;
    }
    if (response?.error) return pending;
    const body = response?.data;
    if (body?.success === true) {
      return typeof body.job_id === "string" && body.job_id.length > 0 && body.quote_id === quoteId
        && body.reserved_credits === price.reservePoints ? approval(body.job_id) : pending;
    }
    if (body?.success !== false) return pending;

    switch (body.error) {
      case "stale_plan": return fail("stale_plan");
      case "already_approved": return { ok: false, code: body.error, messageAr: "هذه الخطة اعتُمدت بالفعل." };
      case "not_plan_ready": return { ok: false, code: body.error, messageAr: "لا توجد خطة جاهزة للاعتماد." };
      case "claim_failed": return { ok: false, code: body.error, messageAr: "تعذّر بدء المهمة الآن؛ لم يُحجز أي رصيد." };
      case "insufficient_balance":
      case "concurrency_limit":
      case "quote_expired":
      case "quote_failed":
      case "accept_failed": return fail(body.error);
      default: return pending;
    }
  }

  const created = await client.rpc("create_quote_atomic", {
    p_user_id: mission.user_id, p_quote_id: quoteId, p_quote_hash: quoteHash, p_items: items,
    p_total_points: price.reservePoints, p_output_formats: formats, p_expires_at: expiresAt, p_previous_quote_ids: [],
  });
  if (created?.error || created?.data?.success === false) return fail("quote_failed");

  const accepted = await client.rpc("accept_quote_atomic", { p_quote_id: quoteId, p_user_id: mission.user_id, p_expected_quote_hash: quoteHash });
  if (accepted?.error) return fail("accept_failed");
  const body = accepted?.data;
  if (!body?.success) return fail(typeof body?.error === "string" && body.error in APPROVE_FAILURES ? body.error : "accept_failed");
  const jobId = String(body.job_id);

  const claim = await client.rpc("claim_job_chunk", { p_job_id: jobId, p_expected_step: 0, p_lease_seconds: AGENT_JOB_LEASE_SECONDS });
  if (claim?.error || claim?.data?.claimed !== true) {
    await client.rpc("release_job_atomic", { p_job_id: jobId, p_error_message: "تعذّر تجهيز المهمة للتنفيذ، فعاد الحجز المؤقت كاملًا." });
    return fail("claim_failed");
  }
  return approval(jobId);
}

export interface SettleInput {
  jobId: string;
  /** Unique final rows delivered (the rows of the delivered stages that were saved with a valid parent), already capped at the approved volume by the caller. */
  deliveredUnits: number;
  unitPricePoints: number;
  reservedPoints: number;
  /** TREG spend of the execution, USD, for complete_chunk's accumulated_cost_usd. */
  costUsd: number;
  resultPath: string | null;
  /** Reason recorded when nothing is delivered and the hold is released. */
  releaseReason?: string;
  /**
   * A mission whose people stage was priced by an ESTIMATE (stageUnitsOf of the APPROVED plan): its units and the rows delivered per group. When present, ONLY the per-stage function is used: if it fails the settlement is refused and
   * stays retryable (the hold stays), it never falls back to the one-unit function, which would charge the companies the blended price.
   */
  stage?: { units: StageUnits; counts: StageCounts };
}

export type SettleResult =
  | { ok: true; kind: "settled"; chargedPoints: number; releasedPoints: number; expectedChargedPoints: number; matchesExpectation: boolean }
  /** `firstRelease`: THIS call released the hold (release_job_atomic answered `already_released: false`); false when the job was already released by someone else (the watchdog, an admin), whose reason the row keeps. */
  | { ok: true; kind: "released"; chargedPoints: 0; releasedPoints: number; firstRelease: boolean }
  | { ok: false; code: string; detail: string };

export async function settleMission(client: any, input: SettleInput): Promise<SettleResult> {
  const delivered = Math.max(0, Math.floor(input.deliveredUnits));
  if (delivered === 0) {
    // release_job_atomic refuses while a chunk lease is held (found on the real function bodies on a scratch PostgreSQL): complete_chunk at zero rows clears the lease first
    const cleared = await client.rpc("complete_chunk", { p_job_id: input.jobId, p_expected_step: 0, p_new_cursor: "completed", p_new_delivered_units: 0, p_cost_usd: Math.max(0, Number(input.costUsd.toFixed(6))) });
    if (cleared?.error) return { ok: false, code: "complete_chunk_failed", detail: String(cleared.error.message ?? cleared.error.code ?? "").slice(0, 200) };
    const released = await client.rpc("release_job_atomic", { p_job_id: input.jobId, p_error_message: input.releaseReason ?? "لم يُسلَّم شيء من هذه المهمة، فعاد الحجز المؤقت كاملًا." });
    if (released?.error) return { ok: false, code: "release_failed", detail: String(released.error.message ?? released.error.code ?? "").slice(0, 200) };
    // the database says whether THIS call made the release or found it made (CTO-RULINGS-v3 R-P0-1: never collapsed); only an explicit «not already released» counts as ours
    return { ok: true, kind: "released", chargedPoints: 0, releasedPoints: input.reservedPoints, firstRelease: released?.data?.success === true && released.data.already_released === false };
  }
  // a per-stage settlement whose counts do not add up to the rows delivered is refused BEFORE anything is recorded (the database refuses it too)
  if (input.stage && (input.stage.counts.base < 0 || input.stage.counts.estimated < 0 || input.stage.counts.base + input.stage.counts.estimated !== delivered)) return { ok: false, code: "stage_counts_mismatch", detail: "the delivered rows per stage do not add up to the rows delivered" };
  const chunk = await client.rpc("complete_chunk", { p_job_id: input.jobId, p_expected_step: 0, p_new_cursor: "completed", p_new_delivered_units: delivered, p_cost_usd: Math.max(0, Number(input.costUsd.toFixed(6))) });
  if (chunk?.error) return { ok: false, code: "complete_chunk_failed", detail: String(chunk.error.message ?? chunk.error.code ?? "").slice(0, 200) };
  const stage = input.stage;
  const settled = stage
    ? await client.rpc("settle_job_by_stage_atomic", { p_job_id: input.jobId, p_units: { base: stage.counts.base, estimated: stage.counts.estimated }, p_points_cap: AGENT_JOB_POINTS_CAP, p_result_file_id: input.resultPath })
    : await client.rpc("settle_job_atomic", { p_job_id: input.jobId, p_points_cap: AGENT_JOB_POINTS_CAP, p_result_file_id: input.resultPath });
  if (settled?.error) return { ok: false, code: "settle_failed", detail: String(settled.error.message ?? settled.error.code ?? "").slice(0, 200) };
  const expected = stage
    ? { chargedPoints: settlementChargeByStage(stage.counts, stage.units, input.unitPricePoints, input.reservedPoints) }
    : settlementCharge({ deliveredUnits: delivered, unitPricePoints: input.unitPricePoints, reservedPoints: input.reservedPoints });
  const charged = Number(settled.data?.charged_credits ?? 0);
  const released = refundedPointsFromSettle(settled.data);
  return { ok: true, kind: "settled", chargedPoints: charged, releasedPoints: released, expectedChargedPoints: expected.chargedPoints, matchesExpectation: charged === expected.chargedPoints };
}

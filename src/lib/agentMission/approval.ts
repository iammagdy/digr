import { randomUUID } from "node:crypto";
import { MISSION_EVENTS_TABLE, MISSION_TABLE } from "./constants";
import { effectiveJobPointsCap } from "../jobPointsCap";
import { approveMission, PLAN_CHANGED_AR, repriceStoredPlan } from "./lifecycle";
import { isSplitBasket } from "./basketShape";
import { storedPlanReplanReason, ZERO_MATCH_REPLAN_AR } from "./zeroMatch";
import { planToolUnavailable } from "./catalogPriceGuard";
import { TOOL_UNAVAILABLE_AR } from "./toolUnavailable";
import { llmCapAllowsApproval, SPEND_CAP_REASON_AR } from "./llmCapGate";
import type { PricedPlan } from "./plan";
import { TRIAL_DAY_DONE_AR } from "../trialText";

/** The customer passes the owned snapshot read before precheck. The database compares it under the mission lock. */
export type ApprovalSnapshot = Readonly<{ id: string; user_id: string; status: string; plan: PricedPlan; updated_at: string }>;

export type ApprovalResult =
  | { ok: true; jobId: string; reservePoints: number; unitPricePoints: number }
  | { ok: false; status: number; error: string; code?: string };

export const STALE_MISSION_PLAN_AR = "تغيّرت الخطة أو السعر أثناء مراجعتك، وجرى تحديث البطاقة بالسعر الجديد؛ لم يُخصم شيء من رصيدك. راجع الخطة واضغط «اعتمد» للمتابعة.";

/** PLAN §B6: the clean refusals of `approveMission` (lifecycle.ts) after which a trial run admission may be given back (the SQL still demands the proof). */
const TRIAL_RELEASE_CODES: ReadonlySet<string> = new Set(["insufficient_balance", "concurrency_limit", "quote_expired", "quote_failed", "accept_failed", "claim_failed", "stale_plan", "not_plan_ready"]);

const bad = (status: number, error: string, code?: string): ApprovalResult => ({ ok: false, status, error, ...(code ? { code } : {}) });

export interface ApprovalInput {
  id: string;
  actorId: string;
  expectUserId?: string;
  snapshot?: ApprovalSnapshot;
  messages?: Partial<Record<string, string>>;
  /**
   * DT-20261206-unified-llm-cap: "admitted" only for a caller that asked the daily model cap itself before its own money step (the free re-run asks it once,
   * BEFORE its grant, so a grant is never followed by a cap refusal). Anything else: the cap is asked here, before `approveMission`.
   */
  llmCap?: "check" | "admitted";
}

export async function approveMissionOnce(client: any, input: ApprovalInput): Promise<ApprovalResult> {
  const mission: ApprovalSnapshot | null | undefined = input.snapshot
    ?? (await client.from(MISSION_TABLE).select("id,user_id,status,plan,updated_at").eq("id", input.id).maybeSingle()).data;
  if (!mission || mission.id !== input.id || (input.snapshot && !input.expectUserId)
    || (input.expectUserId && mission.user_id !== input.expectUserId)) return bad(404, "المهمة غير موجودة.");
  if (mission.status !== "plan_ready" || !mission.plan) return bad(409, "لا توجد خطة جاهزة للاعتماد.");
  if (typeof mission.updated_at !== "string" || !Number.isFinite(Date.parse(mission.updated_at))) {
    return bad(409, STALE_MISSION_PLAN_AR, "stale_plan");
  }
  // DT-20261206-split-two-stage-baskets (D-0484): the shape fence first, before the cap check and any money call (the admin approvals come through here too)
  if (isSplitBasket(mission.plan.stages)) return bad(409, input.messages?.plan_changed ?? PLAN_CHANGED_AR, "plan_changed");
  // DT-20261212 Bushehr PR-1 (D-0574): a card priced on a sample with nothing on the subject, before the cap reprice and any money call (admin approvals too)
  if (storedPlanReplanReason(mission.plan)) return bad(409, ZERO_MATCH_REPLAN_AR, "plan_changed");
  // DT-20261230-held-card-guard: a card that can no longer run, before the trial admission and any money call (admin approvals too)
  if (planToolUnavailable(mission.plan)) return bad(409, TOOL_UNAVAILABLE_AR, "plan_changed");

  if (mission.plan.hold_cap_preview || repriceStoredPlan(mission.plan).reservePoints > effectiveJobPointsCap()) {
    return bad(409, input.messages?.quote_failed ?? "المهمة أكبر من الحد المسموح للحجز الواحد.", "quote_failed");
  }

  // DT-20261206-unified-llm-cap (D-0492): the daily model cap BEFORE the first money call: refused, nothing is quoted, accepted, held or granted
  if (input.llmCap !== "admitted" && !(await llmCapAllowsApproval(client))) return bad(503, input.messages?.llm_cap ?? SPEND_CAP_REASON_AR, "llm_cap");

  // DT-20261213 PR-B7 (PLAN §B6, P0-3): the trial's run admission, owned by THIS attempt, before any money call. A paying account or an admin mission
  // answers {ok:true, trial:false} and writes nothing. An rpc error refuses (fail closed): no admission proof, no approval.
  const attemptId = randomUUID();
  let admitted: { ok?: unknown; trial?: unknown; owned?: unknown } | null = null;
  try {
    const admit = await client.rpc("trial_admit_atomic", { p_mission_id: mission.id, p_phase: "run", p_attempt_id: attemptId });
    if (!admit?.error && admit?.data && typeof admit.data === "object") admitted = admit.data;
  } catch { admitted = null; }
  if (!admitted) return bad(503, SPEND_CAP_REASON_AR, "trial_cap");
  if (admitted.ok !== true) return bad(429, TRIAL_DAY_DONE_AR, "trial_cap");

  const result = await approveMission(client, { id: mission.id, user_id: mission.user_id, plan: mission.plan }, {
    atomicMission: { actorId: input.actorId, expectedUpdatedAt: mission.updated_at },
  });
  // Give the admission back ONLY for a clean refusal in a parsed body, and only one THIS attempt owns; the SQL releases it only on proof that no money moved.
  // approval_pending (a throw, an rpc error, an unknown body, a lost reply) and already_approved never release: the admission stays counted.
  if (!result.ok && admitted.trial === true && admitted.owned === true && TRIAL_RELEASE_CODES.has(result.code)) {
    try { await client.rpc("trial_release_admission_atomic", { p_mission_id: mission.id, p_attempt_id: attemptId }); } catch { /* not released: it stays counted */ }
  }
  if (!result.ok) {
    if (result.code === "stale_plan") return bad(409, STALE_MISSION_PLAN_AR, result.code);
    return bad(result.code === "insufficient_balance" ? 402 : 409, input.messages?.[result.code] ?? result.messageAr, result.code);
  }

  await client.from(MISSION_EVENTS_TABLE).insert({ mission_id: input.id, kind: "system", message_ar: "اعتُمدت الخطة وحُجز الرصيد؛ يبدأ التنفيذ الآن.", counts: {} });
  return { ok: true, jobId: result.jobId, reservePoints: result.reservePoints, unitPricePoints: result.unitPricePoints };
}

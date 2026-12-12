import { MISSION_EVENTS_TABLE, MISSION_TABLE } from "./constants";
import { effectiveJobPointsCap } from "../jobPointsCap";
import { approveMission, PLAN_CHANGED_AR, repriceStoredPlan } from "./lifecycle";
import { isSplitBasket } from "./basketShape";
import { storedPlanReplanReason, ZERO_MATCH_REPLAN_AR } from "./zeroMatch";
import { llmCapAllowsApproval, SPEND_CAP_REASON_AR } from "./llmCapGate";
import type { PricedPlan } from "./plan";

/** The customer passes the owned snapshot read before precheck. The database compares it under the mission lock. */
export type ApprovalSnapshot = Readonly<{ id: string; user_id: string; status: string; plan: PricedPlan; updated_at: string }>;

export type ApprovalResult =
  | { ok: true; jobId: string; reservePoints: number; unitPricePoints: number }
  | { ok: false; status: number; error: string; code?: string };

export const STALE_MISSION_PLAN_AR = "تغيّرت الخطة أو السعر أثناء مراجعتك، وجرى تحديث البطاقة بالسعر الجديد؛ لم يُخصم شيء من رصيدك. راجع الخطة واضغط «اعتمد» للمتابعة.";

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

  if (mission.plan.hold_cap_preview || repriceStoredPlan(mission.plan).reservePoints > effectiveJobPointsCap()) {
    return bad(409, input.messages?.quote_failed ?? "المهمة أكبر من الحد المسموح للحجز الواحد.", "quote_failed");
  }

  // DT-20261206-unified-llm-cap (D-0492): the daily model cap BEFORE the first money call: refused, nothing is quoted, accepted, held or granted
  if (input.llmCap !== "admitted" && !(await llmCapAllowsApproval(client))) return bad(503, input.messages?.llm_cap ?? SPEND_CAP_REASON_AR, "llm_cap");

  const result = await approveMission(client, { id: mission.id, user_id: mission.user_id, plan: mission.plan }, {
    atomicMission: { actorId: input.actorId, expectedUpdatedAt: mission.updated_at },
  });
  if (!result.ok) {
    if (result.code === "stale_plan") return bad(409, STALE_MISSION_PLAN_AR, result.code);
    return bad(result.code === "insufficient_balance" ? 402 : 409, input.messages?.[result.code] ?? result.messageAr, result.code);
  }

  await client.from(MISSION_EVENTS_TABLE).insert({ mission_id: input.id, kind: "system", message_ar: "اعتُمدت الخطة وحُجز الرصيد؛ يبدأ التنفيذ الآن.", counts: {} });
  return { ok: true, jobId: result.jobId, reservePoints: result.reservePoints, unitPricePoints: result.unitPricePoints };
}

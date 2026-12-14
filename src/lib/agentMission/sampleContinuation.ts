import { createHash } from "node:crypto";
import { TRIAL_SAMPLE_PROOF_MISSING_AR } from "../trialText";
import { ADDON_MARKER_COLUMN, hasAddonMarker } from "./addonMarker";

/**
 * DT-20261213-trial-points PR-C4b (PLAN §C3 TS, SPLIT row C4): THE CUSTOMER CONTINUES A TRIAL SAMPLE.
 *
 * `continueSampleForCustomer`: ONE call of the C1 SQL `continue_sample_atomic` (it checks the owner, the completed sample, its proof, a paid top-up after
 * it and that rows are left, and creates the continuation queued WITH its marker in one transaction; a replay returns the same id). Then the chat card of
 * the continuation, with a fixed id (`card_` + the same hash), in the conversation of the sample's own card; an existing card is left as it is. A card
 * write that fails answers 503 and nothing else changes: the retry gets `replayed: true` and writes the missing card (repair). Nothing is held here: the
 * worker plans the continuation by code and the customer approves it like any card.
 *
 * `sampleContinuationStatusFor`: what the sample's card shows (C5): the SQL's `sample_continuation_status` of a completed sample of this customer. Any
 * other mission, an add-on row (the shared marker rule, money 7e: never a sample), or a read that fails: null (the answer is today's).
 */
const MISSION_TABLE = "missions";
const MESSAGES_TABLE = "messages";

export type ContinueResult = { ok: true; missionId: string; replayed: boolean } | { ok: false; status: number; error: string; code?: string };

const hashOf = (sourceId: string): string => createHash("sha256").update(`sample-continue:${sourceId}`, "utf8").digest("hex").slice(0, 20);
/** The ids the SQL and this file give: the continuation mission and its card. */
export const continuationIdsOf = (sourceId: string) => ({ missionId: `msn_${hashOf(sourceId)}`, cardId: `card_${hashOf(sourceId)}` });

// DT-20261213-trial-points C5: the final customer copy (PR-C/C5/COPY-C4.md, the Designer's lines 1-8 and the CTO's line 9, verbatim)
export const CONTINUE_UNAVAILABLE_AR = "تعذّر استكمال باقي النتائج حاليًا، ولم يُخصم شيء من رصيدك. يُرجى المحاولة مرة أخرى بعد قليل.";
export const CONTINUE_NO_TOPUP_AR = "اشحن رصيدك أولًا لاستكمال باقي النتائج، ولم يُخصم شيء منك حتى الآن.";
export const CONTINUE_NOTHING_LEFT_AR = "شملت العيّنة جميع النتائج المتاحة بالفعل، ولا يوجد باقٍ لاستكماله. لم يُخصم منك شيء إضافي.";
export const CONTINUE_NOT_ELIGIBLE_AR = "هذه المهمة غير متاحة للاستكمال الآن، ولم يُخصم منك شيء إضافي. يمكنك بدء طلب جديد عند الحاجة.";
export const CONTINUATION_CARD_AR = "نُجهّز لك الآن باقي النتائج بعد العيّنة، وسيظهر لك السعر كاملًا قبل أي خصم من رصيدك.";
/** a guest asks to continue: sign in first (the route, 401) */
export const CONTINUE_SIGN_IN_AR = "سجّل الدخول أولًا لاستكمال باقي النتائج، ولم يُخصم شيء من رصيدك.";
/** an edit, preview, smaller, ask_edit or answer on a continuation (409): its plan is fixed by the sample */
export const CONTINUATION_FIXED_AR = "خطة الاستكمال مرتبطة بالعيّنة السابقة ولا يمكن تعديلها، ولم يُخصم شيء من رصيدك. يمكنك اعتمادها كما هي أو بدء طلب جديد.";
/** a sample-pinned card approved when the account is no longer an enforce trial (409 after the requote, C4a): nothing held, the card is today's again */
export const SAMPLE_REQUOTED_AR = "حدّثنا الخطة بسعرها الكامل، ولم يُحجز أو يُخصم شيء من رصيدك. راجع الخطة المحدّثة قبل الموافقة.";

const REFUSALS: Record<string, { status: number; error: string }> = {
  no_topup: { status: 402, error: CONTINUE_NO_TOPUP_AR },
  sample_proof_missing: { status: 409, error: TRIAL_SAMPLE_PROOF_MISSING_AR },
  nothing_left: { status: 409, error: CONTINUE_NOTHING_LEFT_AR },
  not_eligible: { status: 409, error: CONTINUE_NOT_ELIGIBLE_AR },
};

export async function continueSampleForCustomer(client: any, input: { id: string; userId: string }): Promise<ContinueResult> {
  const unavailable: ContinueResult = { ok: false, status: 503, error: CONTINUE_UNAVAILABLE_AR };
  let made: { ok?: unknown; id?: unknown; replayed?: unknown; reason?: unknown } | null;
  try {
    const r = await client.rpc("continue_sample_atomic", { p_source_id: input.id, p_user_id: input.userId });
    made = r?.error ? null : (r?.data ?? null);
  } catch {
    made = null;
  }
  if (!made || typeof made !== "object") return unavailable;
  if (made.ok !== true) {
    const refusal = typeof made.reason === "string" ? REFUSALS[made.reason] : undefined;
    return refusal ? { ok: false, ...refusal, code: made.reason as string } : unavailable;
  }
  const ids = continuationIdsOf(input.id);
  if (made.id !== ids.missionId) return unavailable;
  // the card, in the sample card's own conversation (a fixed id: a retry never makes a second one)
  try {
    const src = await client.from(MESSAGES_TABLE).select("conversation_id,created_at").eq("user_id", input.userId).eq("role", "assistant").eq("plan->>agentMissionId", input.id)
      .order("created_at", { ascending: false }).limit(1);
    const conversationId = !src?.error && Array.isArray(src?.data) ? src.data[0]?.conversation_id : undefined;
    if (typeof conversationId !== "string" || conversationId === "") return unavailable;
    const card = await client.from(MESSAGES_TABLE).upsert({
      id: ids.cardId, conversation_id: conversationId, user_id: input.userId, role: "assistant", content_ar: CONTINUATION_CARD_AR, plan: { agentMissionId: ids.missionId },
    }, { onConflict: "id", ignoreDuplicates: true });
    if (card?.error) return unavailable;
  } catch {
    return unavailable;
  }
  return { ok: true, missionId: ids.missionId, replayed: made.replayed === true };
}

export type SampleContinuationStatus =
  | { complete: true; rows: number; remainderPoints: number; priorRows: number; priorCharged: number; unitPoints: number; fullPricePoints: number; toppedUp: boolean }
  | { complete: false; reason: "sample_proof_missing" | "nothing_left" };

export async function sampleContinuationStatusFor(client: any, input: { id: string; userId: string }): Promise<SampleContinuationStatus | null> {
  try {
    const { data: m, error } = await client.from(MISSION_TABLE).select(`id,user_id,status,plan,${ADDON_MARKER_COLUMN}`).eq("id", input.id).eq("user_id", input.userId).maybeSingle();
    if (error || !m || hasAddonMarker(m) || m.user_id !== input.userId || m.status !== "completed" || m.plan?.price_pin?.kind !== "sample") return null;
    const r = await client.rpc("sample_continuation_status", { p_source_id: input.id });
    const s = r?.error ? null : r?.data;
    if (!s || typeof s !== "object") return null;
    if (s.complete === true) {
      const n = [s.rows, s.remainder_points, s.prior_rows, s.prior_charged, s.unit_points, s.full_price_points];
      if (!n.every((x) => typeof x === "number" && Number.isFinite(x)) || typeof s.topped_up !== "boolean") return null;
      return { complete: true, rows: s.rows, remainderPoints: s.remainder_points, priorRows: s.prior_rows, priorCharged: s.prior_charged, unitPoints: s.unit_points, fullPricePoints: s.full_price_points, toppedUp: s.topped_up };
    }
    return s.reason === "sample_proof_missing" || s.reason === "nothing_left" ? { complete: false, reason: s.reason } : null;
  } catch {
    return null;
  }
}

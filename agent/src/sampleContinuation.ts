import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { EXCLUSION_SNAPSHOT_PATH } from "../../src/lib/agentMission/customerExclusion";
import { resealCapabilitySelection } from "../../src/lib/agentMission/capabilities/selection";
import { sealCardParity } from "../../src/lib/agentMission/cardParity";
import { repriceStoredPlan } from "../../src/lib/agentMission/lifecycle";
import { publicPlanOf } from "../../src/lib/agentMission/overLimit";
import { samplePinOf, sampleShapeOf, stripPin, type PricedPlan, type SampleContinuationMarker } from "../../src/lib/agentMission/plan";
import { applyPlanEdits } from "../../src/lib/agentMission/planEdit";
import { priorDeliveryFromProof, sampleKeysSha } from "../../src/lib/agentMission/priorDelivery";
import { loadApprovedExclusion } from "./customerExclusion";
import { withPriorDelivery } from "./priorDelivery";
import type { AgentStore, MissionRecord } from "./types";

/**
 * DT-20261213-trial-points PR-C4b (PLAN §C4 worker, SPLIT row C4): THE CONTINUATION OF A TRIAL SAMPLE IS PLANNED BY CODE.
 *
 * `continue_sample_atomic` (C1 SQL) queues a mission whose plan is ONLY the marker `sampleContinuation` (the rest of the full card: R = F − S rows at the
 * sample's unit u, for at most the remainder P − C). This runs FIRST in `runPlanning`, before the spend gate, the trial wiring, the meter and any model:
 * - no marker: false (planning as today);
 * - a marker: every field is checked, the source sample is read again (same user, completed, a sample pin, its job), the SQL's own terms of that job must
 *   equal the marker field by field, and the receipt's proof must hash to the marker's `proof_sha`. The plan is the source's own plan at R rows, pinned
 *   `{kind:'continuation', …marker}`, with the sample's delivered items excluded (the prior-delivery file from the proof) and the customer's exclusion list
 *   copied byte for byte. Published plan_ready; nothing is held here (the customer approves it as any card).
 * ANY failure: the honest end (unserved, the sentence below), 0 model calls, nothing held. The plan column is never written on a failure: the SQL trigger
 * keeps the marker, so the row keeps it too.
 */
/** DT-20261213-trial-points C5: the final copy, line 2 of PR-C/C5/COPY-C4.md (verbatim). */
export const CONTINUATION_UNSERVED_AR = "تعذّر تجهيز باقي النتائج لهذه المهمة، ولم يُخصم شيء من رصيدك. يمكنك بدء طلب جديد إن أردت.";

/** The deps it reads: the store, the service client (the SQL terms and the receipt), a log. */
export interface ContinuationDeps { store: AgentStore; client: any; log?: (line: string) => void }
export type PublishPlan = (patch: Record<string, unknown>) => Promise<void>;

const MARKER_KEYS = ["of", "rows", "unit_points", "full_price_points", "prior_rows", "prior_charged", "remainder_points", "proof_sha"] as const;
const int = (v: unknown, min: number, max: number): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= min && v <= max;
/** the SQL's unit: > 0, at most six decimals */
const unit = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0 && v < 1e9 && Math.abs(Math.round(v * 1e6) - v * 1e6) < 1e-6;

/** The id `continue_sample_atomic` gives the continuation of this source (msn_ + the first 20 hex of sha256('sample-continue:' || source)). */
export const continuationIdOf = (sourceId: string): string => `msn_${createHash("sha256").update(`sample-continue:${sourceId}`, "utf8").digest("hex").slice(0, 20)}`;

/** The marker when it is exactly the SQL's shape, else null. */
export function validMarker(raw: unknown): SampleContinuationMarker | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const m = raw as Record<string, unknown>;
  const keys = Object.keys(m);
  if (keys.length !== MARKER_KEYS.length || !MARKER_KEYS.every((k) => keys.includes(k))) return null;
  if (typeof m.of !== "string" || !/^msn_[A-Za-z0-9_-]{1,64}$/.test(m.of) || typeof m.proof_sha !== "string" || !/^[0-9a-f]{64}$/.test(m.proof_sha)) return null;
  if (!int(m.rows, 1, 99_999) || !unit(m.unit_points) || !int(m.full_price_points, 0, 999_999_999) || !int(m.prior_rows, 0, 5_000)
    || !int(m.prior_charged, 0, 999_999_999) || !int(m.remainder_points, 0, m.full_price_points as number)
    || m.remainder_points !== (m.full_price_points as number) - (m.prior_charged as number)) return null;
  return m as unknown as SampleContinuationMarker;
}

class Refused extends Error {}
function refuse(why: string): never { throw new Refused(why); }

/** The continuation's plan, or a refusal (never a model call, never a hold). */
async function continuationPlan(deps: ContinuationDeps, mission: MissionRecord, marker: SampleContinuationMarker): Promise<PricedPlan> {
  const { store } = deps;
  if (mission.id !== continuationIdOf(marker.of)) refuse("id");
  const source = await store.getMission(marker.of);
  if (!source || source.user_id !== mission.user_id || source.status !== "completed" || !source.plan || typeof source.job_id !== "string" || source.job_id === "") refuse("source");
  const sourcePlan = source!.plan as PricedPlan;
  const pin = samplePinOf(sourcePlan.price_pin);
  if (!pin || sourcePlan.sampleContinuation !== undefined) refuse("source_pin");
  // a sample that itself excluded earlier deliveries would need both lists: not offered (fail closed)
  if (sourcePlan.prior_delivery !== undefined) refuse("source_prior_delivery");
  if (pin!.full_rows - marker.prior_rows !== marker.rows || pin!.unit_points !== marker.unit_points || pin!.full_price_points !== marker.full_price_points) refuse("pin_terms");

  // the SQL's own terms of the sample (the receipt and the ledger), field by field
  const t = await deps.client.rpc("sample_terms", { p_pin: sourcePlan.price_pin, p_job_id: source!.job_id });
  const terms = (t?.error ? null : t?.data) as Record<string, unknown> | null;
  if (!terms || terms.complete !== true || terms.user_id !== mission.user_id || MARKER_KEYS.some((k) => k !== "of" && terms[k] !== marker[k])) refuse("terms");

  // the proof itself: the identities the sample delivered, hashed to the marker's sha
  const r = await deps.client.from("agent_delivery_receipts").select("job_id,binding,billable_units").eq("job_id", source!.job_id).maybeSingle();
  const binding = (r?.error ? null : r?.data?.binding) as { sample_keys?: unknown; sample_keys_sha?: unknown } | null;
  const keys = binding?.sample_keys;
  if (!Array.isArray(keys) || keys.length !== marker.prior_rows || r.data.billable_units !== marker.prior_rows || binding!.sample_keys_sha !== marker.proof_sha
    || sampleKeysSha(keys as string[][]) !== marker.proof_sha) refuse("proof");
  const prior = priorDeliveryFromProof(keys, source!.id);
  if (!prior || prior.items !== marker.prior_rows) refuse("proof_shape");

  // the source's own card at R rows, by the same edit a customer makes (the count), then pinned to the marker
  const base = stripPin(sourcePlan);
  const shape = sampleShapeOf(base);
  if (!shape.ok) refuse("shape");
  const edited = applyPlanEdits(base, { count: marker.rows });
  if (!edited.ok || !isDeepStrictEqual(base.contact_steps, edited.plan.contact_steps)) refuse("edit");
  const next = sampleShapeOf((edited as { plan: PricedPlan }).plan);
  if (!next.ok || next.root.planned_rows !== marker.rows || next.root.key !== (shape as { root: { key: string } }).root.key
    || next.root.endpoint_id !== (shape as { root: { endpoint_id?: string } }).root.endpoint_id) refuse("edit_shape");
  const resealed = resealCapabilitySelection((edited as { plan: PricedPlan }).plan);
  const sealed = resealed.compiled?.llm && resealed.compiled?.constraints ? sealCardParity(resealed) : null;
  if (sealed && sealed.issues.length > 0) refuse("parity");
  let plan: PricedPlan = { ...(sealed ? sealed.plan : resealed), price_pin: { kind: "continuation", ...marker }, sampleContinuation: mission.plan!.sampleContinuation };
  plan.price = repriceStoredPlan(plan);
  if (plan.price.overCap || plan.price.deliveredRows !== marker.rows || plan.price.unitPricePoints !== marker.unit_points
    || plan.price.reservePoints !== marker.remainder_points || plan.price.maxChargePoints !== marker.remainder_points) refuse("price");

  // the customer's exclusion list of the source, copied byte for byte (and read back with the approved digest)
  const mark = plan.customer_exclusion;
  if (mark?.applies) {
    const bytes = (await loadApprovedExclusion(store, source!.id, mark)) ? await store.getFileBytes(source!.id, EXCLUSION_SNAPSHOT_PATH) : null;
    if (!bytes) refuse("exclusion");
    await store.putFile(mission.id, EXCLUSION_SNAPSHOT_PATH, bytes!, "application/json");
    if (!(await loadApprovedExclusion(store, mission.id, mark))) refuse("exclusion_copy");
  }
  // the sample's delivered items, never again (the existing execution path loads this file and checks its digest)
  if (marker.prior_rows > 0) plan = await withPriorDelivery(plan, mission.id, store, prior);
  return plan;
}

/** True when this mission was a continuation and was handled here (published, or ended honestly); false: plan it as today. */
export async function continuationByCode(deps: ContinuationDeps, mission: MissionRecord, publish: PublishPlan): Promise<boolean> {
  const raw = (mission.plan as PricedPlan | null)?.sampleContinuation;
  if (raw === undefined) return false;
  let plan: PricedPlan | null = null;
  try {
    const marker = validMarker(raw);
    if (!marker || Object.keys(mission.plan ?? {}).length !== 1) refuse("marker");
    plan = await continuationPlan(deps, mission, marker!);
  } catch (e) {
    deps.log?.(`sample_continuation_refused ${mission.id} ${e instanceof Refused ? e.message : "error"}`);
    plan = null;
  }
  if (!plan) {
    await deps.store.updateMission(mission.id, { worker_id: null, lease_until: null, status: "unserved", question_ar: null, summary_ar: CONTINUATION_UNSERVED_AR });
    await deps.store.addEvent(mission.id, { kind: "result", message_ar: CONTINUATION_UNSERVED_AR });
    return true;
  }
  await publish({ worker_id: null, lease_until: null, status: "plan_ready", plan, plan_public: publicPlanOf(plan), unit_price_points: plan.price.unitPricePoints, reserved_points: plan.price.reservePoints });
  await deps.store.addEvent(mission.id, { kind: "plan", message_ar: plan.summary_ar, counts: { stages: plan.stages.length, rows: plan.price.deliveredRows, unit_points_x1000: Math.round(plan.price.unitPricePoints * 1000), reserve_points: plan.price.reservePoints } });
  return true;
}

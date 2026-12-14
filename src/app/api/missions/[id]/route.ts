import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/server";
import { answerForCustomer, approveForCustomer, cancelForCustomer, requestTextForCustomer, editPlanForCustomer, loadCustomerMission, previewPaidSourcesForCustomer, smallerVersionForCustomer } from "@/lib/agentMission/customerActions";
import { sendMissionNotice } from "@/lib/server/missionNotify";
import { resolveMissionViewer, safeMissionId, type MissionViewer } from "@/lib/server/missionViewer";
import { getLiveProviderGateStatusFromSettings } from "@/lib/server/providerGate";
import { getBusyState } from "@/lib/server/busyState";
import { llmCapAllowsApproval, SPEND_CAP_REASON_AR } from "@/lib/agentMission/llmCapGate";
import { countActiveJobs, evaluateConcurrentJobs } from "@/lib/server/concurrentJobs";
import { askCardForCustomer, askEditForCustomer, stage2FlagForMission } from "@/lib/agentMission/stage2/askEditAction";
import { methodologyMissionById } from "@/lib/agentMission/methodology/missions";
import { isMethodologyPurchased } from "@/lib/server/methodologyPurchase";
import { withPaidCaller } from "@/lib/server/spendGate/paidCaller";
import { CONTINUE_SIGN_IN_AR, continueSampleForCustomer, sampleContinuationStatusFor } from "@/lib/agentMission/sampleContinuation";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** The customer's own mission: the card and the live panel are drawn from this one answer (polled every few seconds while the mission is live). */
export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const id = safeMissionId((await ctx.params).id);
  if (!id) return NextResponse.json({ success: false, error: "bad_request" }, { status: 400 });
  const auth = await resolveMissionViewer(req);
  if (!auth.ok) return auth.response;
  const client = createAdminClient();
  // DT-20261213 PR-B4: every paid call of this request is spent for the viewer (a trial account's calls go through its trial gate)
  return withPaidCaller({ userId: auth.viewer.userId, missionId: id, client }, () => missionAnswer(client, id, auth));
}

async function missionAnswer(client: ReturnType<typeof createAdminClient>, id: string, auth: { viewer: MissionViewer }) {
  const r = await loadCustomerMission(client, { id, userId: auth.viewer.userId, isGuest: auth.viewer.isGuest });
  if (!r.ok) return NextResponse.json({ success: false, error: r.error }, { status: r.status });
  // ROUND 21: a delivered compiled mission carries the offer of its data-collection methodology (the job the purchase route takes, and whether it was already bought); every other mission's answer is what it was
  let methodology: { jobId: string; titleAr: string; purchased: boolean } | undefined;
  if (r.status === "completed" && !auth.viewer.isGuest) {
    const m = await methodologyMissionById(client, { missionId: id, userId: auth.viewer.userId });
    if (m) methodology = { jobId: m.jobId, titleAr: m.titleAr, purchased: await isMethodologyPurchased(client, { userId: auth.viewer.userId, jobId: m.jobId }) };
  }
  // DT-20261213-trial-points C4b: a completed trial sample says whether its rest can be continued (any other mission: nothing is added)
  const sampleContinuation = r.status === "completed" && !auth.viewer.isGuest ? await sampleContinuationStatusFor(client, { id, userId: auth.viewer.userId }) : null;
  // STAGE 2 S4 (docs/STAGE-2.md): the «فهمنا طلبك» card, only while the plan waits for approval and only when DIGER_STAGE2_ASK_CARD is on for the viewer (unset: nothing is read, the answer is today's)
  const askCard = r.status === "plan_ready" && (await stage2FlagForMission(client, "DIGER_STAGE2_ASK_CARD", id)) ? await askCardForCustomer(client, { id, userId: auth.viewer.userId }) : null;
  // STAGE 2 S10: the page may poll the live sheet (its own route) only when DIGER_STAGE2_LIVE_SHEET is on for the viewer (unset: nothing is read, the answer is today's)
  const liveSheet = await stage2FlagForMission(client, "DIGER_STAGE2_LIVE_SHEET", id);
  return NextResponse.json({ success: true, isGuest: auth.viewer.isGuest, status: r.status, requestText: r.requestText, view: r.view, ...(methodology ? { methodology } : {}), ...(sampleContinuation ? { sampleContinuation } : {}), ...(askCard ? { askCard } : {}), ...(liveSheet ? { liveSheet: true } : {}) }, { headers: { "Cache-Control": "no-store" } });
}

/**
 * Body {action}: "approve" (a guest signs up first; the reserve goes through the existing money functions), "cancel", "answer" (+ text), "smaller" (the smaller version of a plan above the limit, by code), "edit_plan" (+ edits: the number of items, the period, the language, the
 * exclusions and the columns of the plan itself, priced again by code and shown again for approval), or "edit" (cancels a mission that holds nothing and returns its words so the customer can retype the request).
 * The price is recomputed by code at approval; nothing the agent said sets it.
 * "ask_edit" (+ edit: one field of the «فهمنا طلبك» card; Stage 2, only when DIGER_STAGE2_ASK_CARD is on for the viewer, else 404) sends a plan that is not approved back to planning with the edit.
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const id = safeMissionId((await ctx.params).id);
  if (!id) return NextResponse.json({ success: false, error: "bad_request" }, { status: 400 });
  const auth = await resolveMissionViewer(req);
  if (!auth.ok) return auth.response;
  let body: any = {};
  try { body = await req.json(); } catch { /* bad input below */ }
  const client = createAdminClient();
  const { viewer } = auth;
  // DT-20261213 PR-B4: every paid call of this action is spent for the viewer (a trial account's calls go through its trial gate)
  return withPaidCaller({ userId: viewer.userId, missionId: id, client }, () => missionAction(client, id, viewer, body));
}

async function missionAction(client: ReturnType<typeof createAdminClient>, id: string, viewer: MissionViewer, body: any) {
  const fail = (r: { status: number; error: string; code?: string }) => NextResponse.json({ success: false, ...(r.code ? { code: r.code } : {}), error: r.error }, { status: r.status });

  if (body?.action === "approve") {
    const r = await approveForCustomer(client, {
      id, userId: viewer.userId, isGuest: viewer.isGuest, emailVerified: viewer.emailVerified, approvalVersion: body.approvalVersion,
      precheck: async () => {
        // DT-20261206-unified-llm-cap (D-0492): the daily model cap first, before the wallet and any top-up prompt (approveMissionOnce asks it again before the money call)
        if (!(await llmCapAllowsApproval(client))) return { ok: false, status: 503, error: SPEND_CAP_REASON_AR };
        const gate = await getLiveProviderGateStatusFromSettings(client);
        if (!gate.isReady) return { ok: false, status: 503, error: gate.messageAr };
        const busy = await getBusyState(client);
        if (busy.busy) return { ok: false, status: 503, error: busy.messageAr };
        const concurrency = evaluateConcurrentJobs(await countActiveJobs(client, viewer.userId));
        if (!concurrency.allowed) return { ok: false, status: 429, error: concurrency.messageAr };
        return { ok: true };
      },
      onApproved: async ({ jobId }) => { await sendMissionNotice(client, { userId: viewer.userId, missionId: id, jobId, kind: "started", facts: { delivered: 0, planned: 0, chargedPoints: 0, releasedPoints: 0, hasJob: true } }); },
    });
    if (r.ok) return NextResponse.json({ success: true, jobId: r.jobId });
    return fail(r);
  }
  // ROUND 57: «اكتب الطلب من جديد» only reads the words back; the plan stays until the new request is sent
  if (body?.action === "retype") {
    const r = await requestTextForCustomer(client, { id, userId: viewer.userId });
    return r.ok ? NextResponse.json({ success: true, requestText: r.requestText }) : fail(r);
  }
  if (body?.action === "cancel" || body?.action === "edit") {
    const r = await cancelForCustomer(client, { id, userId: viewer.userId });
    return r.ok ? NextResponse.json({ success: true, ...(body.action === "edit" ? { requestText: r.requestText } : {}) }) : fail(r);
  }
  if (body?.action === "edit_plan") {
    const r = await editPlanForCustomer(client, { id, userId: viewer.userId, edits: body.edits, approvalVersion: body.approvalVersion, requireApprovalVersion: true });
    return r.ok ? NextResponse.json({ success: true }) : fail(r);
  }
  // DT-20261204-free-route-price C2: the price of ONE paid sources choice, from the plan's own dry run (nothing is stored); the card submits the choice with the returned approvalVersion. Only the numbers the card shows leave here.
  if (body?.action === "preview_paid_sources") {
    const r = await previewPaidSourcesForCustomer(client, { id, userId: viewer.userId, stageKey: typeof body.stageKey === "string" ? body.stageKey : "" });
    if (!r.ok) return fail(r);
    const { on, pending, asks, overCap, price } = r.preview;
    return NextResponse.json({ success: true, preview: { on, pending, asks, overCap, maxChargePoints: price ? price.maxChargePoints : null }, approvalVersion: r.approvalVersion });
  }
  if (body?.action === "smaller") {
    if (viewer.isGuest) return NextResponse.json({ success: false, error: "سجّل الدخول لتجهيز نسخة جديدة من الخطة." }, { status: 401 });
    const r = await smallerVersionForCustomer(client, { id, userId: viewer.userId, approvalVersion: body.approvalVersion, offer: body.offer });
    return r.ok ? NextResponse.json({ success: true }) : fail(r);
  }
  // DT-20261213-trial-points C4b: the rest of a trial sample after a top-up (one SQL transaction makes it; nothing is held until the customer approves its card)
  if (body?.action === "continue_sample") {
    if (viewer.isGuest) return NextResponse.json({ success: false, error: CONTINUE_SIGN_IN_AR }, { status: 401 });
    const r = await continueSampleForCustomer(client, { id, userId: viewer.userId });
    return r.ok ? NextResponse.json({ success: true, missionId: r.missionId }) : fail(r);
  }
  // STAGE 2 S3 (docs/STAGE-2.md): an edit of the «فهمنا طلبك» card, only behind DIGER_STAGE2_ASK_CARD (unset: not found, as before this action existed). No money line is touched.
  if (body?.action === "ask_edit") {
    if (!(await stage2FlagForMission(client, "DIGER_STAGE2_ASK_CARD", id))) return NextResponse.json({ success: false, error: "not_found" }, { status: 404 });
    const r = await askEditForCustomer(client, { id, userId: viewer.userId, edit: body.edit });
    return r.ok ? NextResponse.json({ success: true, status: r.status, scope: r.scope }) : NextResponse.json({ success: false, error: r.error, ...(r.reason ? { reason: r.reason } : {}) }, { status: r.status });
  }
  if (body?.action === "answer") {
    const r = await answerForCustomer(client, { id, userId: viewer.userId, text: body.text });
    return r.ok ? NextResponse.json({ success: true }) : fail(r);
  }
  return NextResponse.json({ success: false, error: "bad_request" }, { status: 400 });
}

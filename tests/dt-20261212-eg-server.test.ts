import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AGENT_JOB_POINTS_CAP } from "../src/lib/agentMission/constants";
import type { PricedPlan } from "../src/lib/agentMission/plan";
import { applyPlanEdits } from "../src/lib/agentMission/planEdit";
import { publicPlanOf } from "../src/lib/agentMission/overLimit";
import {
  editPlanForCustomer,
  loadCustomerMission,
  previewPlanEditForCustomer,
  smallerVersionForCustomer,
} from "../src/lib/agentMission/customerActions";
import {
  EDIT_DONE_PREFIX_AR,
  EDIT_FAILED_PREFIX_AR,
  cardNoteOf,
  editFailedAr,
  editSummaryAr,
} from "../src/lib/agentMission/editNote";
import { checkCustomerText } from "../src/lib/agentMission/text";
import { createMemoryDb } from "./helpers/memoryDb";
import { REPLAY_USER } from "./helpers/agentReplay";
import { liveFacebookPlan } from "./helpers/facebookLiveShape";

const fixturePlan: PricedPlan = JSON.parse(
  readFileSync(resolve(process.cwd(), "tests/fixtures/dt-20261212-fb-videos-plan.json"), "utf8"),
);

const id = "msn_eg_fb_videos";
const owner = { id, userId: REPLAY_USER };
const timestamp = "2026-12-12T10:00:00Z";

function clonePlan(p: PricedPlan = fixturePlan): PricedPlan {
  return structuredClone(p);
}

function dbWith(patch: Record<string, unknown> = {}, p: PricedPlan = clonePlan(), balance = 5732) {
  const db = createMemoryDb();
  db.seed("missions", [{
    id,
    user_id: REPLAY_USER,
    status: "plan_ready",
    request_text: "عايز ٣ فيديوهات على فيسبوك عن موضوع الاختبار مع التعليقات",
    plan: p,
    plan_public: publicPlanOf(p),
    reserved_points: p.price.reservePoints,
    unit_price_points: p.price.unitPricePoints,
    created_at: timestamp,
    updated_at: timestamp,
    ...patch,
  }]);
  db.seed("credit_ledger", [{ id: "grant_fixture", user_id: REPLAY_USER, delta: balance }]);
  return { db, client: db };
}

beforeEach(() => vi.stubEnv("JOB_MAX_POINTS_CAP", ""));
afterEach(() => vi.unstubAllEnvs());

describe("DT-20261212 EG PR-1 server + wording", () => {
  it("T1.1 Megz exact case (pure): per_parent 50 on fb_comments gives 3 videos / 150 comments / hold 890 / max 774; {count:50} still refused", () => {
    const r = applyPlanEdits(clonePlan(), { stages: [{ key: "fb_comments", per_parent: 50 }] });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.plan.stages[0].planned_rows).toBe(3);
    expect(r.plan.stages[1].planned_rows).toBe(150);
    expect(r.plan.stages[1].per_parent_rows).toBe(50);
    expect(r.plan.price.deliveredRows).toBe(153);
    expect(r.plan.price.reservePoints).toBe(890);
    expect(r.plan.price.maxChargePoints).toBe(774);
    expect(r.plan.price.overCap).toBe(false);

    const rWithCount = applyPlanEdits(clonePlan(), { count: 3, stages: [{ key: "fb_comments", per_parent: 50 }] });
    expect(rWithCount.ok).toBe(true);
    if (!rWithCount.ok) return;
    expect(rWithCount.plan.price).toEqual(r.plan.price);

    const counterRoot50 = applyPlanEdits(clonePlan(), { count: 50 });
    expect(counterRoot50.ok).toBe(false);
    if (!counterRoot50.ok) expect(counterRoot50.errorAr).toBe("العدد أكبر من الحد المسموح لمهمة واحدة.");
  });

  it("T1.2 cap bug: 500 and 100 succeed; 501 and 1000 fail with 1..500; 'all' fails without counters; plan with counters allows 1200 and 'all'", () => {
    const r500 = applyPlanEdits(clonePlan(), { stages: [{ key: "fb_comments", per_parent: 500 }] });
    expect(r500.ok).toBe(true);
    if (r500.ok) expect(r500.plan.price.reservePoints).toBe(6107);

    const r100 = applyPlanEdits(clonePlan(), { stages: [{ key: "fb_comments", per_parent: 100 }] });
    expect(r100.ok).toBe(true);
    if (r100.ok) {
      expect(r100.plan.price.reservePoints).toBe(1470);
      expect(r100.plan.price.maxChargePoints).toBe(1278);
    }

    for (const badN of [501, 1000]) {
      const rBad = applyPlanEdits(clonePlan(), { stages: [{ key: "fb_comments", per_parent: badN }] });
      expect(rBad.ok).toBe(false);
      if (!rBad.ok) expect(rBad.errorAr).toContain("من ١ إلى ٥٠٠");
    }

    const rAll = applyPlanEdits(clonePlan(), { stages: [{ key: "fb_comments", per_parent: "all" }] });
    expect(rAll.ok).toBe(false);
    if (!rAll.ok) expect(rAll.errorAr).toContain("لا نعرف عدّاد");

    const withCounters = clonePlan();
    withCounters.stages[0].pinned_rows = [
      { id: "v1", comments_count: 800 },
      { id: "v2", comments_count: 900 },
      { id: "v3", comments_count: 1200 },
    ];
    const r1200 = applyPlanEdits(structuredClone(withCounters), { stages: [{ key: "fb_comments", per_parent: 1200 }] });
    expect(r1200.ok).toBe(true);
    const rAllCounters = applyPlanEdits(structuredClone(withCounters), { stages: [{ key: "fb_comments", per_parent: "all" }] });
    expect(rAllCounters.ok).toBe(true);
  });

  it("T1.3 stale note: per_parent 50 updates cap note to ٥٠ and drops ٥٠٠; count 2 keeps ٥٠٠; CR P2-1 prefix collision (from=50 vs ٥٠٠)", () => {
    const r50 = applyPlanEdits(clonePlan(), { stages: [{ key: "fb_comments", per_parent: 50 }] });
    expect(r50.ok).toBe(true);
    if (!r50.ok) return;
    expect(JSON.stringify([r50.plan.summary_ar, r50.plan.notes_ar, r50.plan.assumptions_ar]).includes("٥٠٠")).toBe(false);
    expect((r50.plan.notes_ar ?? []).some((n) => n.includes("بحد أقصى ٥٠"))).toBe(true);

    const rCount2 = applyPlanEdits(clonePlan(), { count: 2 });
    expect(rCount2.ok).toBe(true);
    if (!rCount2.ok) return;
    expect((rCount2.plan.notes_ar ?? []).some((n) => n.includes("بحد أقصى ٥٠٠"))).toBe(true);

    // CR P2-1: per_parent_rows=50 with a note still containing «بحد أقصى ٥٠٠» must NOT turn «٥٠٠» into «٣٠٠» when edited to 30
    const pPrefix = clonePlan();
    pPrefix.stages[1].per_parent_rows = 50;
    const r30 = applyPlanEdits(pPrefix, { stages: [{ key: "fb_comments", per_parent: 30 }] });
    expect(r30.ok).toBe(true);
    if (!r30.ok) return;
    expect((r30.plan.notes_ar ?? []).join("\n")).not.toContain("٣٠٠");
    expect((r30.plan.notes_ar ?? []).join("\n")).toContain("٥٠٠");

    // Separator collision: «بحد أقصى ٥٠٬٠٠٠» with from=50 must stay untouched
    const pSep = clonePlan();
    pSep.stages[1].per_parent_rows = 50;
    pSep.notes_ar = ["التعليقات: نقرأ حتى ٥٠٬٠٠٠ تعليق، بحد أقصى ٥٠٬٠٠٠ لكل عنصر."];
    const rSep = applyPlanEdits(pSep, { stages: [{ key: "fb_comments", per_parent: 30 }] });
    expect(rSep.ok).toBe(true);
    if (!rSep.ok) return;
    expect((rSep.plan.notes_ar ?? []).join("\n")).toContain("بحد أقصى ٥٠٬٠٠٠");
    expect((rSep.plan.notes_ar ?? []).join("\n")).not.toContain("بحد أقصى ٣٠");
  });

  it("T1.4 smaller version (F2 + D3 + CR P2-2): offer countAr, sealed summary, video/post units, no-llm counter, unrelated notes preserved, wrong reserve 409", async () => {
    const { db, client } = dbWith({}, clonePlan(), 5732);
    const loaded = await loadCustomerMission(client, { ...owner, isGuest: false });
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    const offer = loaded.view.affordability?.offer;
    expect(offer).toBeDefined();
    expect(offer!.kind).toBe("per_post");
    expect(offer!.count).toBe(467);
    expect(offer!.reservePoints).toBe(5725);
    expect(offer!.countAr).toBe("٣ فيديوهات مع ٤٦٧ تعليقًا لكل فيديو");

    const saved = await smallerVersionForCustomer(client, {
      ...owner,
      approvalVersion: loaded.view.approvalVersion,
      offer: { kind: offer!.kind, count: offer!.count, reservePoints: offer!.reservePoints },
    });
    expect(saved.ok).toBe(true);
    const row = db.rows("missions")[0] as { plan: PricedPlan };
    expect(row.plan.summary_ar).toBe("جمع ٣ فيديوهات و١٬٤٠١ تعليق");
    const notesText = (row.plan.notes_ar ?? []).join("\n");
    expect(notesText).toContain("حتى ٤٦٧ تعليق من كل فيديو");
    expect(notesText).not.toContain("٥٠٠");
    expect(notesText).not.toContain("١٬٥٠٠");
    expect(row.plan.price.reservePoints).toBe(5725);

    // Counter (a): Facebook POSTS plan keeps «من كل منشور»
    const fbPostsPlan = liveFacebookPlan().plan;
    const { db: dbPosts, client: clientPosts } = dbWith({}, structuredClone(fbPostsPlan), 5000);
    const loadedPosts = await loadCustomerMission(clientPosts, { ...owner, isGuest: false });
    expect(loadedPosts.ok).toBe(true);
    if (!loadedPosts.ok) return;
    const postsOffer = loadedPosts.view.affordability?.offer!;
    await smallerVersionForCustomer(clientPosts, {
      ...owner,
      approvalVersion: loadedPosts.view.approvalVersion,
      offer: { kind: postsOffer.kind, count: postsOffer.count, reservePoints: postsOffer.reservePoints },
    });
    const postsRow = dbPosts.rows("missions")[0] as { plan: PricedPlan };
    expect((postsRow.plan.notes_ar ?? []).join("\n")).toContain("من كل منشور");

    // Counter (b): YouTube plan says «فيديو»
    const ytPlan = clonePlan();
    ytPlan.compiled!.platform = "youtube";
    const { client: clientYt } = dbWith({}, ytPlan, 5732);
    const loadedYt = await loadCustomerMission(clientYt, { ...owner, isGuest: false });
    expect(loadedYt.ok).toBe(true);
    if (loadedYt.ok) expect(loadedYt.view.affordability?.offer?.countAr).toContain("لكل فيديو");

    // Counter (c): plan without compiled.llm keeps old summary byte-identical
    const noLlmPlan = clonePlan();
    delete noLlmPlan.compiled!.llm;
    const { db: dbNoLlm, client: clientNoLlm } = dbWith({}, noLlmPlan, 5732);
    const loadedNoLlm = await loadCustomerMission(clientNoLlm, { ...owner, isGuest: false });
    expect(loadedNoLlm.ok).toBe(true);
    if (!loadedNoLlm.ok) return;
    const noLlmOffer = loadedNoLlm.view.affordability?.offer!;
    await smallerVersionForCustomer(clientNoLlm, {
      ...owner,
      approvalVersion: loadedNoLlm.view.approvalVersion,
      offer: { kind: noLlmOffer.kind, count: noLlmOffer.count, reservePoints: noLlmOffer.reservePoints },
    });
    const noLlmRow = dbNoLlm.rows("missions")[0] as { plan: PricedPlan };
    expect(noLlmRow.plan.summary_ar).toBe("جمع ٣ فيديوهات و١٬٥٠٠ تعليق، بحد أقصى ٤٦٧ تعليق من كل فيديو.");

    // Counter (d) + CR P2-2: other stage notes and unrelated «بحد أقصى ٥٠٠ نقطة» note are kept
    const extraNotePlan = clonePlan();
    extraNotePlan.notes_ar = [
      ...(extraNotePlan.notes_ar ?? []),
      "ملاحظة إضافية: بحد أقصى ٥٠٠ نقطة للمكافأة.",
    ];
    const { db: dbExtra, client: clientExtra } = dbWith({}, extraNotePlan, 5732);
    const loadedExtra = await loadCustomerMission(clientExtra, { ...owner, isGuest: false });
    expect(loadedExtra.ok).toBe(true);
    if (!loadedExtra.ok) return;
    const extraOffer = loadedExtra.view.affordability?.offer!;
    await smallerVersionForCustomer(clientExtra, {
      ...owner,
      approvalVersion: loadedExtra.view.approvalVersion,
      offer: { kind: extraOffer.kind, count: extraOffer.count, reservePoints: extraOffer.reservePoints },
    });
    const extraRow = dbExtra.rows("missions")[0] as { plan: PricedPlan };
    expect((extraRow.plan.notes_ar ?? []).some((n) => n.includes("بحد أقصى ٥٠٠ نقطة"))).toBe(true);
    expect((extraRow.plan.notes_ar ?? []).some((n) => n.includes("نجمع بالعدد الذي طلبته"))).toBe(true);

    // Counter (e): wrong reservePoints refuses 409
    const { client: clientBad } = dbWith({}, clonePlan(), 5732);
    const loadedBad = await loadCustomerMission(clientBad, { ...owner, isGuest: false });
    expect(loadedBad.ok).toBe(true);
    if (!loadedBad.ok) return;
    const badRes = await smallerVersionForCustomer(clientBad, {
      ...owner,
      approvalVersion: loadedBad.view.approvalVersion,
      offer: { kind: "per_post", count: 467, reservePoints: 9999 },
    });
    expect(badRes.ok).toBe(false);
    if (!badRes.ok) expect(badRes.status).toBe(409);
  });

  it("T1.6 editNote: exact Megz summary string, checkCustomerText passes, and cardNoteOf classifies done/failed/null", () => {
    const before = clonePlan();
    const edited = applyPlanEdits(clonePlan(), { stages: [{ key: "fb_comments", per_parent: 50 }] });
    expect(edited.ok).toBe(true);
    if (!edited.ok) return;

    const doneText = editSummaryAr(before, edited.plan);
    expect(doneText).toBe("اتعدّل الطلب: التعليقات ٥٠٠ ← ٥٠ لكل فيديو · أقصى سعر الآن ٧٧٤ نقطة");

    const failedText = editFailedAr("العدد أكبر من الحد المسموح لمهمة واحدة.");
    const offerText = "٣ فيديوهات مع ٤٦٧ تعليقًا لكل فيديو";

    expect(checkCustomerText(doneText).issues).toEqual([]);
    expect(checkCustomerText(failedText).issues).toEqual([]);
    expect(checkCustomerText(offerText).issues).toEqual([]);

    expect(cardNoteOf(doneText)).toEqual({ kind: "done", textAr: doneText });
    expect(cardNoteOf(failedText)).toEqual({ kind: "failed", textAr: failedText });
    expect(cardNoteOf("جمع ٣ فيديوهات")).toBeNull();
    expect(EDIT_DONE_PREFIX_AR).toBe("اتعدّل الطلب");
    expect(EDIT_FAILED_PREFIX_AR).toBe("تعذّر تطبيق التعديل");
  });

  it("T1.7 preview == edit_plan, stores nothing, wallet modes, owner 404, non-ready 409, approvalVersion, and parity/split refusals", async () => {
    const cases = [
      { stages: [{ key: "fb_comments", per_parent: 50 }] },
      { stages: [{ key: "fb_comments", per_parent: 467 }] },
      { count: 2 },
      { stages: [{ key: "fb_comments", per_parent: 501 }] },
    ];

    for (const edits of cases) {
      const { db: dbPrev, client: clientPrev } = dbWith({}, clonePlan(), 5732);
      const beforeRow = structuredClone(dbPrev.rows("missions")[0]);
      const prev = await previewPlanEditForCustomer(clientPrev, { ...owner, edits });

      const { db: dbSave, client: clientSave } = dbWith({}, clonePlan(), 5732);
      const saved = await editPlanForCustomer(clientSave, { ...owner, edits });

      // Preview must never mutate the mission row or insert events
      expect(dbPrev.rows("missions")[0]).toEqual(beforeRow);
      expect(dbPrev.rows("mission_events")).toEqual([]);

      if (saved.ok) {
        expect(prev.ok).toBe(true);
        if (!prev.ok) continue;
        const storedPlan = (dbSave.rows("missions")[0] as { plan: PricedPlan }).plan;
        expect(prev.preview.reservePoints).toBe(storedPlan.price.reservePoints);
        expect(prev.preview.maxChargePoints).toBe(storedPlan.price.maxChargePoints);
        expect(prev.preview.deliveredRows).toBe(storedPlan.price.deliveredRows);
        expect(prev.preview.overCap).toBe(storedPlan.price.overCap);
        expect(prev.preview.approvalVersion).toBeTruthy();
      } else {
        expect(prev.ok).toBe(false);
        if (!prev.ok) {
          expect(prev.status).toBe(saved.status);
          expect(prev.error).toBe(saved.error);
        }
      }
    }

    // Wallet cases
    const { client: cReady } = dbWith({}, clonePlan(), 5732);
    const prevReady = await previewPlanEditForCustomer(cReady, {
      ...owner,
      edits: { stages: [{ key: "fb_comments", per_parent: 50 }] },
    });
    expect(prevReady.ok).toBe(true);
    if (prevReady.ok) {
      expect(prevReady.preview.mode).toBe("ready");
      expect(prevReady.preview.shortPoints).toBe(0);
    }

    const { client: cShort } = dbWith({}, clonePlan(), 300);
    const prevShort = await previewPlanEditForCustomer(cShort, {
      ...owner,
      edits: { stages: [{ key: "fb_comments", per_parent: 467 }] },
    });
    expect(prevShort.ok).toBe(true);
    if (prevShort.ok) {
      expect(["top_up", "offer", "edit"]).toContain(prevShort.preview.mode);
      expect(prevShort.preview.limitedBy).toBe("wallet");
      expect(prevShort.preview.shortPoints).toBe(5725 - 300);
    }

    // Owner scope 404
    const { client: cOther } = dbWith({}, clonePlan(), 5732);
    const prevOther = await previewPlanEditForCustomer(cOther, {
      id,
      userId: "other_user",
      edits: { count: 2 },
    });
    expect(prevOther.ok).toBe(false);
    if (!prevOther.ok) expect(prevOther.status).toBe(404);

    // Non-plan_ready 409
    const { client: cExec } = dbWith({ status: "executing" }, clonePlan(), 5732);
    const prevExec = await previewPlanEditForCustomer(cExec, { ...owner, edits: { count: 2 } });
    expect(prevExec.ok).toBe(false);
    if (!prevExec.ok) expect(prevExec.status).toBe(409);

    // HoCR parity/split refusal: a split basket (2+ items with a follow-up stage) must be refused by preview just like edit_plan
    const splitPlan = clonePlan();
    splitPlan.stages.push({ ...structuredClone(splitPlan.stages[0]), key: "extra_root", parent_key: null, planned_rows: 5, expected_rows: 5 });
    const { db: dbSplitPrev, client: cSplitPrev } = dbWith({}, structuredClone(splitPlan), 5732);
    const { client: cSplitSave } = dbWith({}, structuredClone(splitPlan), 5732);
    const splitPrev = await previewPlanEditForCustomer(cSplitPrev, { ...owner, edits: { count: 2 } });
    const splitSave = await editPlanForCustomer(cSplitSave, { ...owner, edits: { count: 2 } });
    expect(splitPrev.ok).toBe(false);
    expect(splitSave.ok).toBe(false);
    if (!splitPrev.ok && !splitSave.ok) {
      expect(splitPrev.status).toBe(splitSave.status);
      expect(splitPrev.error).toBe(splitSave.error);
    }
    expect(dbSplitPrev.rows("mission_events")).toEqual([]);
  });
});

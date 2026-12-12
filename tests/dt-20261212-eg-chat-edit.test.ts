import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { setChatModelForTesting, type ChatModelCall } from "../src/lib/agentMission/chatModel";
import { agentChatTurn } from "../src/lib/agentMission/chatTurn";
import {
  buildSystemPrompt,
  decideTurn,
  editsFromAnswer,
  parseModelAnswer,
} from "../src/lib/agentMission/conversationModel";
import { EDIT_NOOP_AR, cardNoteOf } from "../src/lib/agentMission/editNote";
import { openPlanFactsOf, planFactsLinesAr } from "../src/lib/agentMission/openPlanFacts";
import { publicPlanOf } from "../src/lib/agentMission/overLimit";
import type { PricedPlan } from "../src/lib/agentMission/plan";
import { REPLAY_USER } from "./helpers/agentReplay";
import { createMemoryDb } from "./helpers/memoryDb";

const fixturePlan: PricedPlan = JSON.parse(
  readFileSync(resolve(process.cwd(), "tests/fixtures/dt-20261212-fb-videos-plan.json"), "utf8"),
);

const MISSION_ID = "msn_egchatedit1";
const CONV_ID = "conv_eg_chat_edit";
const TS = "2026-12-12T10:00:00Z";

function clonePlan(): PricedPlan {
  return structuredClone(fixturePlan);
}

function seedOpenMission(balance = 5732) {
  const plan = clonePlan();
  const planPublic = publicPlanOf(plan);
  const db = createMemoryDb();
  db.seed("conversations", [{ id: CONV_ID, user_id: REPLAY_USER, title: "فيديوهات فيسبوك" }]);
  db.seed("messages", [
    { id: "m_u0", conversation_id: CONV_ID, user_id: REPLAY_USER, role: "user", content: "عايز ٣ فيديوهات على فيسبوك مع التعليقات", created_at: TS },
    { id: "m_a0", conversation_id: CONV_ID, user_id: REPLAY_USER, role: "assistant", content: "جهّزت لك الخطة في البطاقة.", plan: { agentMissionId: MISSION_ID }, created_at: TS },
  ]);
  db.seed("missions", [{
    id: MISSION_ID,
    user_id: REPLAY_USER,
    conversation_id: CONV_ID,
    status: "plan_ready",
    request_text: "عايز ٣ فيديوهات على فيسبوك مع التعليقات",
    plan,
    plan_public: planPublic,
    reserved_points: plan.price.reservePoints,
    unit_price_points: plan.price.unitPricePoints,
    created_at: TS,
    updated_at: TS,
  }]);
  db.seed("credit_ledger", [{ id: "grant_1", user_id: REPLAY_USER, delta: balance }]);
  return { db, plan, planPublic, facts: openPlanFactsOf(planPublic)! };
}

function scriptedModel(payload: Record<string, unknown>): ChatModelCall {
  return async () => ({
    ok: true,
    text: JSON.stringify({ type: "edit_of_open_request", reason: "test", reply: "", count: null, ...payload }),
  });
}

afterEach(() => setChatModelForTesting(null));

describe("DT-20261212 EG PR-2 chat edit layer", () => {
  it("S2.1 openPlanFacts exposes stage keys and roles in prompt lines", () => {
    const { facts } = seedOpenMission();
    expect(facts.stages.map((s) => ({ key: s.key, parentKey: s.parentKey, perParent: s.perParent }))).toEqual([
      { key: "fb_videos", parentKey: null, perParent: null },
      { key: "fb_comments", parentKey: "fb_videos", perParent: 500 },
    ]);
    const lines = planFactsLinesAr(facts).join("\n");
    expect(lines).toContain("key=fb_videos, العدد: ٣");
    expect(lines).toContain("key=fb_comments, لكل فيديو: ٥٠٠");

    const sys = buildSystemPrompt({
      balancePoints: 5732,
      open: { id: MISSION_ID, state: "plan_ready", requestText: "٣ فيديوهات", facts },
    });
    expect(sys).toContain("child_counts");
    expect(sys).toContain("per_parent");
  });

  it("T2.1 Megz sentence: count:3 + child_counts per_parent 50 -> 3/150/hold 890/max 774 and exact card banner; old count:50 hits limit", async () => {
    const { db, facts } = seedOpenMission();
    const message = "عايز ٣ فيديوهات ٥٠ تعليق لكل فيديو";
    const model = scriptedModel({
      count: 3,
      count_text: "٣",
      child_counts: [{ stage_key: "fb_comments", per_parent: 50, per_parent_text: "٥٠" }],
    });

    const d = await decideTurn({
      message,
      balancePoints: 5732,
      open: { id: MISSION_ID, state: "plan_ready", requestText: "٣ فيديوهات", facts },
    }, model);
    expect(d.edits).toEqual({ stages: [{ key: "fb_comments", per_parent: 50 }] });

    setChatModelForTesting(model);
    const turn = await agentChatTurn({
      sb: db,
      userId: REPLAY_USER,
      conversationId: CONV_ID,
      userMsgId: "m_u1",
      assistantMsgId: "m_a1",
      message,
    });
    expect(turn.ok).toBe(true);
    if (turn.ok) expect(turn.missionId).toBe(MISSION_ID);
    expect(turn.contentAr).toBe("اتعدّل الطلب: التعليقات ٥٠٠ ← ٥٠ لكل فيديو · أقصى سعر الآن ٧٧٤ نقطة");
    expect(turn.contentAr).not.toContain("العدد أكبر من الحد المسموح");

    const row = db.rows("missions")[0] as { plan: PricedPlan };
    expect(row.plan.stages[0].planned_rows).toBe(3);
    expect(row.plan.stages[1].planned_rows).toBe(150);
    expect(row.plan.price.reservePoints).toBe(890);
    expect(row.plan.price.maxChargePoints).toBe(774);

    // Counter: old model output shape (count: 50 alone) hits the limit message
    const { db: dbOld } = seedOpenMission();
    setChatModelForTesting(scriptedModel({ count: 50, count_text: "٥٠" }));
    const oldTurn = await agentChatTurn({
      sb: dbOld,
      userId: REPLAY_USER,
      conversationId: CONV_ID,
      userMsgId: "m_u_old",
      assistantMsgId: "m_a_old",
      message,
    });
    expect(oldTurn.contentAr).toContain("العدد أكبر من الحد المسموح لمهمة واحدة.");
  });

  it("T2.2 total child_counts divides by parentsAfterEdit (never count:500); total < parents returns reasonAr; count:5 divides by 5", async () => {
    const { db, facts } = seedOpenMission();
    const message = "خليها 500 تعليق إجمالي";
    const model = scriptedModel({
      count: null,
      child_counts: [{ stage_key: "fb_comments", total: 500, total_text: "500" }],
    });

    const d = await decideTurn({
      message,
      balancePoints: 5732,
      open: { id: MISSION_ID, state: "plan_ready", requestText: "٣ فيديوهات", facts },
    }, model);
    expect(d.edits).toEqual({ stages: [{ key: "fb_comments", per_parent: 166 }] });
    expect(d.count).toBeNull();

    setChatModelForTesting(model);
    const turn = await agentChatTurn({
      sb: db,
      userId: REPLAY_USER,
      conversationId: CONV_ID,
      userMsgId: "m_u2",
      assistantMsgId: "m_a2",
      message,
    });
    expect(turn.contentAr).toContain("١٦٦");

    // Counter: total < 3 videos
    const { db: dbSmall } = seedOpenMission();
    setChatModelForTesting(scriptedModel({
      count: null,
      child_counts: [{ stage_key: "fb_comments", total: 2, total_text: "2" }],
    }));
    const smallTurn = await agentChatTurn({
      sb: dbSmall,
      userId: REPLAY_USER,
      conversationId: CONV_ID,
      userMsgId: "m_u2b",
      assistantMsgId: "m_a2b",
      message: "خليها 2 تعليق إجمالي",
    });
    expect(smallTurn.contentAr).toContain("العدد الإجمالي أقل من عدد العناصر، اكتب عدد التعليقات لكل عنصر.");
    expect(dbSmall.rows("events")).toHaveLength(0);

    // Counter: total 500 with count 5 -> per_parent 100
    const d5 = await decideTurn({
      message: "5 فيديوهات و 500 تعليق إجمالي",
      balancePoints: 5732,
      open: { id: MISSION_ID, state: "plan_ready", requestText: "٣ فيديوهات", facts },
    }, scriptedModel({
      count: 5,
      count_text: "5",
      child_counts: [{ stage_key: "fb_comments", total: 500, total_text: "500" }],
    }));
    expect(d5.edits).toEqual({ count: 5, stages: [{ key: "fb_comments", per_parent: 100 }] });
  });

  it("T2.3 over-limit edit (10 videos) returns a failed CARD linked to the mission and leaves mission unchanged; count:100 hits same limit", async () => {
    const { db } = seedOpenMission();
    db.seed("messages", [{ id: "m_a3", conversation_id: CONV_ID, user_id: REPLAY_USER, role: "assistant", content: "", created_at: TS }]);
    setChatModelForTesting(scriptedModel({ count: 10, count_text: "10" }));
    const turn = await agentChatTurn({
      sb: db,
      userId: REPLAY_USER,
      conversationId: CONV_ID,
      userMsgId: "m_u3",
      assistantMsgId: "m_a3",
      message: "خليها 10 فيديوهات",
    });
    if (turn.ok) expect(turn.missionId).toBe(MISSION_ID);
    expect(turn.contentAr).toBe("تعذّر تطبيق التعديل: العدد أكبر من الحد المسموح لمهمة واحدة.");
    expect(cardNoteOf(turn.contentAr)?.kind).toBe("failed");

    const row = db.rows("missions")[0] as { updated_at: string; plan: PricedPlan };
    expect(row.updated_at).toBe(TS);
    expect(row.plan.stages[0].planned_rows).toBe(3);

    const savedMsg = db.rows("messages").find((m) => m.id === "m_a3") as { plan?: { agentMissionId?: string }; content?: string };
    expect(savedMsg.plan?.agentMissionId).toBe(MISSION_ID);

    const { db: db100 } = seedOpenMission();
    setChatModelForTesting(scriptedModel({ count: 100, count_text: "100" }));
    const turn100 = await agentChatTurn({
      sb: db100,
      userId: REPLAY_USER,
      conversationId: CONV_ID,
      userMsgId: "m_u3b",
      assistantMsgId: "m_a3b",
      message: "خليها 100 فيديو",
    });
    expect(turn100.contentAr).toBe("تعذّر تطبيق التعديل: العدد أكبر من الحد المسموح لمهمة واحدة.");
  });

  it("T2.4 no-op edit («٣ فيديوهات» when already 3) returns EDIT_NOOP_AR without saving or inserting an event", async () => {
    const { db } = seedOpenMission();
    setChatModelForTesting(scriptedModel({ count: 3, count_text: "٣" }));
    const turn = await agentChatTurn({
      sb: db,
      userId: REPLAY_USER,
      conversationId: CONV_ID,
      userMsgId: "m_u4",
      assistantMsgId: "m_a4",
      message: "عايز ٣ فيديوهات",
    });
    expect(turn.contentAr).toBe(EDIT_NOOP_AR);
    const row = db.rows("missions")[0] as { updated_at: string };
    expect(row.updated_at).toBe(TS);
    expect(db.rows("events")).toHaveLength(0);
  });

  it("T2.5 drops unsupported numbers, unknown stage keys, and root stage keys in child_counts; allows per_parent 'all'", () => {
    const { facts } = seedOpenMission();
    expect(editsFromAnswer("خلي التعليقات أقل", {
      count: null,
      child_counts: [{ stage_key: "fb_comments", per_parent: 75, text: "75" }],
    }, facts).edits).toBeUndefined();

    expect(editsFromAnswer("50 تعليق لكل فيديو", {
      count: null,
      child_counts: [{ stage_key: "msn_invented", per_parent: 50, text: "50" }],
    }, facts).edits).toBeUndefined();

    expect(editsFromAnswer("50 تعليق لكل فيديو", {
      count: null,
      child_counts: [{ stage_key: "fb_videos", per_parent: 50, text: "50" }],
    }, facts).edits).toBeUndefined();

    expect(editsFromAnswer("كل التعليقات لكل فيديو", {
      count: null,
      child_counts: [{ stage_key: "fb_comments", per_parent: "all" }],
    }, facts).edits).toEqual({ stages: [{ key: "fb_comments", per_parent: "all" }] });
  });

  it("T2.6 parseModelAnswer drops malformed child_counts and omits key when absent", () => {
    const absent = parseModelAnswer(JSON.stringify({ type: "other", reason: "r", reply: "مرحبا", count: null }));
    expect(absent).not.toBeNull();
    expect("child_counts" in absent!).toBe(false);

    for (const bad of [
      "not-an-array",
      Array.from({ length: 9 }, (_, i) => ({ stage_key: `k${i}`, per_parent: 10 })),
      [{ stage_key: "fb_comments", per_parent: -5 }],
      [{ stage_key: "fb_comments", per_parent: 12.5 }],
    ]) {
      const parsed = parseModelAnswer(JSON.stringify({
        type: "edit_of_open_request",
        reason: "r",
        reply: "",
        count: null,
        child_counts: bad,
      }));
      expect(parsed).not.toBeNull();
      expect("child_counts" in parsed!).toBe(false);
    }
  });
});

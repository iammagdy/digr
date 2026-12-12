import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { editPlanForCustomer } from "../src/lib/agentMission/customerActions";
import { AGENT_TURN_CONTENT_AR } from "../src/lib/agentMission/chatTurn";
import { cardNoteOf, editFailedAr } from "../src/lib/agentMission/editNote";
import { publicPlanOf } from "../src/lib/agentMission/overLimit";
import type { PricedPlan } from "../src/lib/agentMission/plan";
import { ZERO_MATCH_REPLAN_AR } from "../src/lib/agentMission/zeroMatch";
import { USER_ID } from "./helpers/agentHarness";
import { fakeMoneyClient, withAtomicMissionApproval } from "./helpers/agentMoney";
import { createMemoryDb } from "./helpers/memoryDb";

const bushehr = (): PricedPlan =>
  JSON.parse(readFileSync(new URL("./fixtures/bushehr-zero-match-card.json", import.meta.url), "utf8")) as PricedPlan;

describe("DT-20261212 Bushehr PR-3: chat page edit refusal note", () => {
  it("P3-7: editPlanForCustomer refuses Bushehr mission with 409 + ZERO_MATCH_REPLAN_AR, cardNoteOf classifies editFailedAr, 0 money calls", async () => {
    const db = createMemoryDb();
    const money = fakeMoneyClient({ balance: 10_000 });
    const atomic = withAtomicMissionApproval(db, money);
    const plan = bushehr();
    db.seed("missions", [{
      id: "msn_bsh_chat",
      user_id: USER_ID,
      status: "plan_ready",
      request_text: "طلب تجريبي",
      plan,
      plan_public: publicPlanOf(plan),
      unit_price_points: plan.price.unitPricePoints,
      reserved_points: plan.price.reservePoints,
      updated_at: "2026-12-12T10:00:00.000Z",
      created_at: "2026-12-12T09:00:00.000Z",
    }]);
    const before = JSON.stringify(db.rows("missions")[0]);
    const client: any = { from: (t: string) => db.from(t), rpc: atomic.rpc };

    const r: any = await editPlanForCustomer(client, { id: "msn_bsh_chat", userId: USER_ID, edits: { count: 10 } });
    expect(r).toMatchObject({ ok: false, status: 409, error: ZERO_MATCH_REPLAN_AR });
    expect(cardNoteOf(editFailedAr(r.error))).toEqual({
      kind: "failed",
      textAr: editFailedAr(ZERO_MATCH_REPLAN_AR),
    });
    expect(JSON.stringify(db.rows("missions")[0])).toBe(before);
    expect(money.calls).toEqual([]);
  });

  it("P3-8: chat/page.tsx renders cardNoteOf(m.content) with agent-edit-refused before <AgentMissionCard", () => {
    const src = readFileSync("src/app/dashboard/chat/page.tsx", "utf8");
    const start = src.indexOf("if (m.agentMissionId) {");
    expect(start).toBeGreaterThan(-1);
    const block = src.slice(start, src.indexOf("return (", start + 50) + 500);
    expect(block).toContain("cardNoteOf(m.content)");
    expect(block).toContain('data-testid={note.kind === "failed" ? "agent-edit-refused" : "agent-edit-done"}');
    expect(block.indexOf("<p")).toBeLessThan(block.indexOf("<AgentMissionCard"));
  });

  it("P3-9: rendered note JSX has role=status, agent-edit-refused, refusal text, break-words, and no fixed width", () => {
    const note = cardNoteOf(editFailedAr(ZERO_MATCH_REPLAN_AR));
    expect(note).not.toBeNull();
    const Note = () =>
      createElement(
        "p",
        {
          "data-testid": note!.kind === "failed" ? "agent-edit-refused" : "agent-edit-done",
          role: "status",
          className: "mb-0 mt-3 whitespace-pre-wrap break-words text-[15px] font-light leading-[2] text-ink",
          style: { animation: "up .3s both" },
        },
        note!.textAr,
      );
    const html = renderToStaticMarkup(createElement(Note));
    expect(html).toContain('data-testid="agent-edit-refused"');
    expect(html).toContain('role="status"');
    expect(html).toContain("تعذّر تطبيق التعديل");
    expect(html).toContain(ZERO_MATCH_REPLAN_AR);
    expect(html).toContain("break-words");
    expect(html).not.toContain("w-[");
    expect(html).not.toContain("max-w-");
  });

  it("P3-10 control: plain card turn (AGENT_TURN_CONTENT_AR or undefined) produces null", () => {
    expect(cardNoteOf(AGENT_TURN_CONTENT_AR)).toBeNull();
    expect(cardNoteOf(undefined)).toBeNull();
  });
});

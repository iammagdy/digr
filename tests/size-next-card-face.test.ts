import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AgentMissionCardBody } from "../src/components/mission/AgentMissionCard";
import { customerMissionView, type MissionRowForCustomer } from "../src/lib/agentMission/customerView";
import { checkCustomerText } from "../src/lib/agentMission/text";

const HONEST = "شرط «من ٥١ لـ٢٠٠ موظف»: مش متأكدين منه ولا نقدر نضمنه.";
const HONEST_2 = "شرط «في القاهرة»: مش متأكدين منه ولا نقدر نضمنه.";
const HONEST_3 = "شرط «تأسست بعد ٢٠١٥»: مش متأكدين منه ولا نقدر نضمنه.";
const OTHER = "النتائج قد تختلف حسب التغطية المتاحة.";

function buildMission(planPublic: Record<string, unknown>): MissionRowForCustomer {
  return {
    id: "msn_size_next_face",
    status: "plan_ready",
    question_ar: null,
    plan_public: {
      summary_ar: "١٠ شركات برمجيات في مصر.",
      stages: [
        {
          key: "companies",
          title_ar: "شركات برمجيات في مصر",
          expected_rows: 10,
          deliver: true,
          note_ar: null,
          parent_key: null,
        },
      ],
      price: {
        total_points: 100,
        reserve_points: 100,
        delivered_rows: 10,
        unit_label_ar: "شركة",
      },
      expected_minutes: 2,
      ...planPublic,
    } as never,
    reserved_points: 100,
    unit_price_points: 10,
    delivered_units: null,
    charged_points: null,
    summary_ar: null,
    files: null,
    created_at: "2026-12-02T10:00:00Z",
  };
}

describe("DT-20261202-size-next card face: honest unconfirmed conditions", () => {
  it("V-1: maps unconfirmed_ar to unconfirmedConditionsAr and removes duplicate lines from notesAr", () => {
    const view = customerMissionView({
      mission: buildMission({ unconfirmed_ar: [HONEST], notes_ar: [HONEST, OTHER] }),
      events: [],
      now: Date.now(),
    });
    expect(view.unconfirmedConditionsAr).toEqual([HONEST]);
    expect(view.notesAr).toEqual([OTHER]);
  });

  it("V-2: old card without unconfirmed_ar keeps notesAr unchanged", () => {
    const view = customerMissionView({
      mission: buildMission({ notes_ar: [OTHER] }),
      events: [],
      now: Date.now(),
    });
    expect(view.notesAr).toEqual([OTHER]);
  });

  it("V-3 (M2): renders agent-unconfirmed-conditions before agent-price with HONEST verbatim and excludes HONEST from agent-notes", () => {
    const view = customerMissionView({
      mission: buildMission({ unconfirmed_ar: [HONEST], notes_ar: [HONEST, OTHER] }),
      events: [],
      now: Date.now(),
    });
    const html = renderToStaticMarkup(createElement(AgentMissionCardBody, { view, isGuest: false }));
    const blockIdx = html.indexOf('data-testid="agent-unconfirmed-conditions"');
    const priceIdx = html.indexOf('data-testid="agent-price"');
    expect(blockIdx).toBeGreaterThan(-1);
    expect(priceIdx).toBeGreaterThan(-1);
    expect(blockIdx).toBeLessThan(priceIdx);
    expect(html).toContain(HONEST);

    const notesMatch = html.match(/data-testid="agent-notes"[^>]*>([\s\S]*?)<\/p>/);
    expect(notesMatch).not.toBeNull();
    expect(notesMatch![1]).toContain(OTHER);
    expect(notesMatch![1]).not.toContain(HONEST);
  });

  it("V-4 (C6): does not render agent-unconfirmed-conditions when unconfirmed_ar is absent", () => {
    const view = customerMissionView({
      mission: buildMission({ notes_ar: [OTHER] }),
      events: [],
      now: Date.now(),
    });
    const html = renderToStaticMarkup(createElement(AgentMissionCardBody, { view, isGuest: false }));
    expect(html).not.toContain('data-testid="agent-unconfirmed-conditions"');
  });

  it("V-5: shows 2 lines by default and folds the 3rd behind «عرض باقي الشروط (١)»", () => {
    const view = customerMissionView({
      mission: buildMission({ unconfirmed_ar: [HONEST, HONEST_2, HONEST_3] }),
      events: [],
      now: Date.now(),
    });
    const html = renderToStaticMarkup(createElement(AgentMissionCardBody, { view, isGuest: false }));
    expect(html).toContain(HONEST);
    expect(html).toContain(HONEST_2);
    expect(html).not.toContain(HONEST_3);
    expect(html).toContain("عرض باقي الشروط (١)");
  });

  it("V-6 (F-N3): omits unconfirmedConditionsAr key when unconfirmed_ar is absent or empty", () => {
    const viewAbsent = customerMissionView({
      mission: buildMission({ notes_ar: [OTHER] }),
      events: [],
      now: Date.now(),
    });
    expect("unconfirmedConditionsAr" in viewAbsent).toBe(false);

    const viewEmpty = customerMissionView({
      mission: buildMission({ unconfirmed_ar: [], notes_ar: [OTHER] }),
      events: [],
      now: Date.now(),
    });
    expect("unconfirmedConditionsAr" in viewEmpty).toBe(false);
  });

  it("V-7 (F-N3): guardViewText strips lines with foreign Latin words from unconfirmedConditionsAr", () => {
    const foreignLine = "شرط «Apollo»: مش متأكدين منه ولا نقدر نضمنه.";
    const view = customerMissionView({
      mission: buildMission({ unconfirmed_ar: [foreignLine] }),
      requestText: "عايز ١٠ شركات برمجيات في مصر",
      events: [],
      now: Date.now(),
    });
    expect(view.unconfirmedConditionsAr ?? []).toEqual([]);
  });

  it("V-8 (ruling c): new Arabic UI strings pass checkCustomerText with zero issues", () => {
    for (const text of ["تنبيه حول شروط الطلب", "عرض باقي الشروط (١)", "أخفِ"]) {
      expect(checkCustomerText(text).issues).toEqual([]);
    }
  });
});

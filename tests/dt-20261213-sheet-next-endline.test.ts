import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  customerMissionView,
  STOPPED_PLAN_STEP_TITLES_AR,
  type EventForCustomer,
  type MissionRowForCustomer,
} from "../src/lib/agentMission/customerView";
import { customerPlanView, validateAndPricePlan, type PlanLookup } from "../src/lib/agentMission/plan";
import { checkCustomerText } from "../src/lib/agentMission/text";

const calls = new Map([
  ["call_0001", { id: "call_0001", endpointId: "x.x.search-posts-all", ok: true, costUsd: 0.05, rows: 10, durationMs: 3000 }],
]);
const lookup: PlanLookup = {
  call: (id) => calls.get(id) ?? null,
  evidenceText: () => "9000 https://x.example/p/9000",
  endpointAllowed: () => true,
};

function planWithStages() {
  const checked = validateAndPricePlan(
    {
      summary_ar: "ستحصل على منشورات القهوة.",
      stages: [
        {
          key: "posts",
          title_ar: "المنشورات",
          endpoint_id: "x.x.search-posts-all",
          expected_rows: 20,
          parent_key: null,
          deliver: true,
          columns: [
            { key: "text", title_ar: "النص" },
            { key: "url", title_ar: "الرابط" },
          ],
          sample_rows: [{ text: "post 0", url: "https://x.example/p/9000" }],
          measured_by: ["call_0001"],
        },
      ],
    },
    lookup,
  );
  if (!checked.ok) throw new Error(checked.issues.join("; "));
  return customerPlanView(checked.plan as never);
}

const row = (over: Partial<MissionRowForCustomer> = {}): MissionRowForCustomer => ({
  id: "msn_sn_pr3_001",
  status: "unserved",
  question_ar: null,
  plan_public: null,
  reserved_points: 0,
  unit_price_points: null,
  delivered_units: 0,
  charged_points: 0,
  summary_ar: null,
  files: [],
  created_at: "2026-12-13T02:00:00Z",
  ...over,
});

const ev = (
  id: number,
  kind: EventForCustomer["kind"],
  message_ar: string,
  counts: Record<string, number> | null = null,
): EventForCustomer => ({
  id,
  kind,
  message_ar,
  counts,
  created_at: "2026-12-13T02:00:10Z",
});

const assertSafe = (line: string | null) => {
  expect(line).toBeTruthy();
  expect(checkCustomerText(line!).issues).toEqual([]);
};

describe("DT-20261213-sheet-next PR-3: unserved/failed banner shows stopped step reason", () => {
  it.each([1, 2, 3, 4] as const)(
    "unserved without summary or plan uses STOPPED_PLAN_STEP_TITLES_AR[%i - 1]",
    (stopAt) => {
      const title = STOPPED_PLAN_STEP_TITLES_AR[stopAt - 1];
      const v = customerMissionView({
        mission: row({ status: "unserved" }),
        events: [ev(10, "result", "تعذّر تجهيز الخطة", { planning_stop: stopAt })],
      });
      expect(v.phase).toBe("unserved");
      expect(v.endLineAr).toBe(`لم نتمكن من تجهيز طلبك: ${title}، ولم يُخصم منك شيء.`);
      assertSafe(v.endLineAr);
    },
  );

  it.each([1, 2, 3, 4] as const)(
    "failed without summary or plan uses STOPPED_PLAN_STEP_TITLES_AR[%i - 1]",
    (stopAt) => {
      const title = STOPPED_PLAN_STEP_TITLES_AR[stopAt - 1];
      const v = customerMissionView({
        mission: row({ status: "failed" }),
        events: [ev(10, "result", "تعذّر تجهيز الخطة", { planning_stop: stopAt })],
      });
      expect(v.phase).toBe("failed");
      expect(v.endLineAr).toBe(`تعذّر استكمال مهمتك: ${title}، ولم يُخصم منك شيء.`);
      assertSafe(v.endLineAr);
    },
  );

  it("COUNTER-1: when summary_ar is present, endLineAr uses summary_ar and does not append stop reason", () => {
    const summary = "الطلب خارج نطاق المصادر المتاحة حالياً.";
    const vUnserved = customerMissionView({
      mission: row({ status: "unserved", summary_ar: summary }),
      events: [ev(10, "result", "تعذّر تجهيز الخطة", { planning_stop: 2 })],
    });
    expect(vUnserved.endLineAr).toBe(summary);
    assertSafe(vUnserved.endLineAr);

    const vFailed = customerMissionView({
      mission: row({ status: "failed", summary_ar: summary }),
      events: [ev(10, "result", "تعذّر تجهيز الخطة", { planning_stop: 2 })],
    });
    expect(vFailed.endLineAr).toBe(summary);
    assertSafe(vFailed.endLineAr);
  });

  it("COUNTER-2: without planning_stop mark, unserved and failed keep generic sentences", () => {
    const vUnserved = customerMissionView({
      mission: row({ status: "unserved" }),
      events: [ev(10, "result", "تعذّر تجهيز الخطة", null)],
    });
    expect(vUnserved.endLineAr).toBe("لم نتمكن من تجهيز طلبك، ولم يُخصم منك شيء.");
    assertSafe(vUnserved.endLineAr);

    const vFailed = customerMissionView({
      mission: row({ status: "failed" }),
      events: [ev(10, "result", "تعذّر تجهيز الخطة", null)],
    });
    expect(vFailed.endLineAr).toBe("تعذّر استكمال مهمتك ولم يُخصم منك شيء.");
    assertSafe(vFailed.endLineAr);
  });

  it("COUNTER-3: when plan_public.stages is non-empty, planning_stop mark falls back to generic sentence", () => {
    const plan = planWithStages();
    const vUnserved = customerMissionView({
      mission: row({ status: "unserved", plan_public: plan }),
      events: [ev(10, "result", "تعذّر تجهيز الخطة", { planning_stop: 2 })],
    });
    expect(vUnserved.endLineAr).toBe("لم نتمكن من تجهيز طلبك، ولم يُخصم منك شيء.");
    assertSafe(vUnserved.endLineAr);

    const vFailed = customerMissionView({
      mission: row({ status: "failed", plan_public: plan }),
      events: [ev(10, "result", "تعذّر تجهيز الخطة", { planning_stop: 3 })],
    });
    expect(vFailed.endLineAr).toBe("تعذّر استكمال مهمتك ولم يُخصم منك شيء.");
    assertSafe(vFailed.endLineAr);
  });

  it("COUNTER-4: planning_stop older than the last customer answer is ignored (generic sentence)", () => {
    const v = customerMissionView({
      mission: row({ status: "unserved" }),
      events: [
        ev(5, "result", "تعذّر تجهيز الخطة", { planning_stop: 2 }),
        ev(8, "answer", "أريد متاجر الرياض فقط", null),
      ],
    });
    expect(v.endLineAr).toBe("لم نتمكن من تجهيز طلبك، ولم يُخصم منك شيء.");
    assertSafe(v.endLineAr);
  });

  it("COUNTER-5: phase done or partial with a planning_stop mark keeps unchanged result lines", () => {
    const plan = planWithStages();
    const vDone = customerMissionView({
      mission: row({
        status: "completed",
        plan_public: plan,
        reserved_points: 100,
        unit_price_points: 5,
        delivered_units: 20,
        charged_points: 100,
        files: [{ name: "result.xlsx", kind: "xlsx" }],
      }),
      events: [ev(10, "result", "اكتملت المهمة", { planning_stop: 2 })],
    });
    expect(vDone.phase).toBe("done");
    expect(vDone.endLineAr).toBe(vDone.resultLinesAr[0]);
    expect(vDone.endLineAr).not.toContain("ما لقيناش مصادر كفاية");

    const vPartial = customerMissionView({
      mission: row({
        status: "completed",
        plan_public: plan,
        reserved_points: 100,
        unit_price_points: 5,
        delivered_units: 12,
        charged_points: 60,
        files: [{ name: "result.xlsx", kind: "xlsx" }],
      }),
      events: [ev(10, "result", "اكتملت المهمة", { planning_stop: 2 })],
    });
    expect(vPartial.phase).toBe("partial");
    expect(vPartial.endLineAr).toBe(vPartial.resultLinesAr[0]);
    expect(vPartial.endLineAr).not.toContain("ما لقيناش مصادر كفاية");

    const src = readFileSync(new URL("../src/lib/agentMission/customerView.ts", import.meta.url), "utf8");
    expect(src).toContain('(phase === "unserved" || phase === "failed") && !hasPlanStages(plan)');
  });
});

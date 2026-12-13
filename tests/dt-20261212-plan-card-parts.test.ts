import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AgentMissionCardBody } from "../src/components/mission/AgentMissionCard";
import { customerMissionView, planPartsOf, STOPPED_PLAN_STEP_TITLES_AR, stopStepOf, type EventForCustomer, type MissionRowForCustomer } from "../src/lib/agentMission/customerView";
import { SAMPLE_WAIT_LINES_AR } from "../src/lib/agentMission/sampleWait";
import { checkCustomerText } from "../src/lib/agentMission/text";
import { PLANNING_STEP_TITLES } from "../src/lib/missionView";
import { loadTregCatalog, type CatalogEndpoint } from "../src/lib/treg/catalog";
import { candidatesFor, directWebEndpoints } from "../agent/src/llmPlanner/catalogView";

/**
 * DT-20261212-iran-split-p0 (B). Live: a 4-part request showed «بنجرب عينة صغيرة للتأكد من الجودة» four times in 69 s (the per-part sample lines carried no mark, so the quiet ladder and the step title took turns in the headline).
 * The planner now marks every part line ({plan_part: k, plan_parts: N}); the card says «الجزء k من N», only moves forward, and an ended request keeps the steps it really finished.
 */
const T0 = Date.parse("2026-12-12T14:34:00.000Z");
const at = (s: number) => new Date(T0 + s * 1000).toISOString();
const row = (status: string): MissionRowForCustomer => ({ id: "msn_b1", status, question_ar: null, plan_public: null, reserved_points: null, unit_price_points: null, delivered_units: null, charged_points: null, summary_ar: null, files: null, created_at: at(0) } as unknown as MissionRowForCustomer);
const ev = (id: number, kind: string, message_ar: string, counts: Record<string, number> | null, s: number): EventForCustomer => ({ id, kind, message_ar, counts, created_at: at(s) });
const SAMPLE_TITLE = PLANNING_STEP_TITLES[2];
const PART_LINE = (k: string, n: string) => `بنجرب عينة صغيرة · الجزء ${k} من ${n}`;
const [L1] = SAMPLE_WAIT_LINES_AR;
const partLine = (id: number, k: number, n: number, s: number) => ev(id, "progress", `نختار المصدر المناسب لجمع الأخبار ونجرب عينة حقيقية منه.`, { plan_part: k, plan_parts: n }, s);
/** The live run of the 4-part request: its timeline in seconds, with the marks the planner now writes. */
const LIVE: EventForCustomer[] = [
  ev(1, "system", "بدأ الوكيل دراسة طلبك.", {}, 0),
  ev(2, "progress", "فهمنا طلبك: أخبار.", null, 4),
  partLine(3, 1, 4, 8), partLine(4, 2, 4, 18), partLine(5, 3, 4, 33), partLine(6, 4, 4, 47),
  ev(7, "progress", "بنجهز العدد والسعر من العينة الحقيقية.", { planning_price: 1 }, 69),
];
const CALLS = (s: number) => (s < 12 ? 0 : s < 22 ? 1 : s < 38 ? 3 : 6);
const view = (s: number, events: EventForCustomer[] = LIVE, status = "planning", callsMade: number | null = null) => {
  const now = T0 + s * 1000;
  return customerMissionView({ mission: row(status), events: events.filter((e) => Date.parse(e.created_at) <= now), queue: { ahead: 0, running: 0, workerAlive: true }, now, callsMade: callsMade ?? CALLS(s) });
};
const firstOpen = (v: ReturnType<typeof view>) => { const i = v.steps.findIndex((s) => s.state !== "done"); return i < 0 ? v.steps.length : i; };
const digitsOf = (t: string) => Number(t.replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d))).match(/الجزء (\d+)/)?.[1] ?? 0);

describe("must-pass: a 4-part request, swept every 0.5 s over the live 69 s", () => {
  it("the headline never goes back to the bare step title after the first part, the part counter only grows 1 to 4, and the stepper never moves back", () => {
    let part = 0;
    let open = 0;
    const seen = new Set<number>();
    for (let s = 8; s <= 68.5; s += 0.5) {
      const v = view(s);
      expect(v.currentLineAr).not.toBe(SAMPLE_TITLE);
      const k = digitsOf(v.currentLineAr);
      expect(k).toBeGreaterThanOrEqual(part);
      if (k > 0) { part = k; seen.add(k); }
      expect(firstOpen(v)).toBeGreaterThanOrEqual(open);
      open = firstOpen(v);
      expect(v.steps[2].countAr).toBeUndefined();
    }
    expect([...seen]).toEqual([1, 2, 3, 4]);
    expect(view(20).currentLineAr).toBe(PART_LINE("٢", "٤"));
    expect(view(60).currentLineAr).toBe(PART_LINE("٤", "٤"));
  });
  it("the quiet ladder moves under the part headline (liveDetailAr) and never replaces it", () => {
    const slow = LIVE.slice(0, 4); // part 2 is slow: nothing new for 16 s
    const v = view(18 + 16, slow);
    expect(v.currentLineAr).toBe(PART_LINE("٢", "٤"));
    expect(v.liveDetailAr).toBe(L1);
    expect(view(18 + 5, slow).liveDetailAr ?? null).toBeNull();
  });
  it("the price line starts the price step: the headline is the price step, the stepper is on step 4", () => {
    const v = view(70);
    expect(v.steps.map((s) => s.state)).toEqual(["done", "done", "done", "running"]);
  });
  it("the card draws the part headline and the detail under it, once each, with no count in the track", () => {
    const v = view(18 + 16, LIVE.slice(0, 4));
    const html = renderToStaticMarkup(createElement(AgentMissionCardBody, { view: v, isGuest: false, quietSinceMs: T0, nowMs: T0 + 34_000 }));
    expect(html.split(PART_LINE("٢", "٤")).length - 1).toBe(1);
    expect(html.split(L1).length - 1).toBe(1);
  });
  it("a run that ALSO wrote the older counter keys ({samples, stages}) still shows no count in the track: the headline carries the part", () => {
    const both = [...LIVE.slice(0, 4), ev(8, "progress", "عينة", { samples: 2, stages: 4 }, 20)];
    const v = view(21, both, "planning", 2);
    expect(v.steps[2].countAr).toBeUndefined();
    expect(v.currentLineAr).toBe(PART_LINE("٢", "٤"));
  });
  it("the new sentence passes the customer-text check unchanged", () => {
    const line = PART_LINE("٢", "٤");
    expect(checkCustomerText(line, { maxChars: 200 })).toMatchObject({ text: line, issues: [] });
  });
});

describe("counter-cases: what does not change", () => {
  it("a 1-part request keeps today's card: the step title, then the quiet ladder as the headline", () => {
    const one = [LIVE[0], LIVE[1], partLine(3, 1, 1, 8)];
    expect(view(10, one, "planning", 1).currentLineAr).toBe(SAMPLE_TITLE);
    expect(view(8 + 16, one, "planning", 1).currentLineAr).toBe(L1);
    expect(view(8 + 16, one, "planning", 1).liveDetailAr ?? null).toBeNull();
  });
  it("a run that wrote no mark (older runs, the discovery path) is exactly what it was", () => {
    const old = [LIVE[0], LIVE[1], ev(3, "progress", "نختار المصدر المناسب لجمع الأخبار ونجرب عينة حقيقية منه.", null, 8)];
    const v = view(10, old, "planning", 1);
    expect(v.currentLineAr).toBe(SAMPLE_TITLE);
    expect(v.liveDetailAr ?? null).toBeNull();
    expect(planPartsOf(old as EventForCustomer[])).toBeNull();
  });
  it("a mission that is not planning never shows a part line", () => {
    for (const status of ["executing", "unserved", "failed"]) expect(view(60, LIVE, status).currentLineAr).not.toContain("الجزء");
  });
  it("a bad mark (zero, negative, text) is ignored", () => {
    const bad = [LIVE[0], ev(2, "progress", "x", { plan_part: 0, plan_parts: 4 }, 3), ev(3, "progress", "y", { plan_part: -1, plan_parts: 4 }, 4)];
    expect(planPartsOf(bad)).toBeNull();
  });
});

describe("must-pass: a confirmation re-plan is ONE new pass, no flicker back, no stale count", () => {
  const answered = [...LIVE.slice(0, 6), ev(8, "answer", "كمّل", null, 50), ev(9, "system", "استأنف الوكيل دراسة طلبك من حيث توقّف.", {}, 51)];
  it("right after the answer the old «٤ من ٤» is gone; the new pass counts from its own first part line and only grows", () => {
    expect(planPartsOf(answered)).toBeNull();
    expect(view(52, answered, "planning", 6).currentLineAr).not.toContain("الجزء");
    const next = [...answered, partLine(10, 3, 4, 55), partLine(11, 4, 4, 60)];
    expect(view(56, next, "planning", 7).currentLineAr).toBe(PART_LINE("٣", "٤"));
    expect(view(61, next, "planning", 8).currentLineAr).toBe(PART_LINE("٤", "٤"));
    let part = 0;
    for (let s = 52; s <= 70; s += 0.5) { const k = digitsOf(view(s, next, "planning", 8).currentLineAr); expect(k).toBeGreaterThanOrEqual(part); part = Math.max(part, k); }
  });
  it("the stepper stays on the sample step across the answer (never back to sources)", () => {
    const v = view(52, answered, "planning", 6);
    expect(v.steps.slice(0, 2).map((s) => s.state)).toEqual(["done", "done"]);
  });
});

describe("failure card: the steps it really finished stay done; only where it stopped is marked", () => {
  it("ended after the price line: sources and sample ✓, the price step stopped, nothing else red", () => {
    const v = view(75, LIVE, "unserved", 6);
    expect(v.steps.map((s) => s.state)).toEqual(["done", "done", "done", "stopped"]);
  });
  it("COUNTER (the 15 Nov P0 stays): ended with no price line, sources and sample are NOT shown as done", () => {
    const v = view(75, LIVE.slice(0, 6), "unserved", 6);
    expect(v.steps.map((s) => s.state)).toEqual(["done", "stopped"]);
  });
  it("COUNTER: a price line of an EARLIER pass (a customer answer after it) does not count", () => {
    const v = view(75, [...LIVE, ev(8, "answer", "عدّل", null, 72)], "unserved", 6);
    expect(v.steps.map((s) => s.state)).toEqual(["done", "stopped"]);
  });
});

// ---- the planner side: the marks it writes (typed numbers; the card reads them, never the words)
const catalog = loadTregCatalog();
const WEB = directWebEndpoints({ contextdev: true, firecrawl: false });
const qName = (e: CatalogEndpoint): string | undefined => e.inputs.find((i) => /^(q|query|text)$/.test(i.name))?.name;
const toolParams = (e: CatalogEndpoint, phrase: string): Record<string, unknown> => ({
  ...Object.fromEntries(e.inputs.filter((i) => i.required).map((i) => [i.name, Array.isArray(i.enum) && i.enum.length > 0 ? i.enum[0] : i.example ?? "x"])),
  [qName(e)!]: phrase,
});
const offered = (): CatalogEndpoint[] => candidatesFor(catalog, null, "web", "web.search.news", 8, { web: WEB }).filter((e) => !WEB.some((w) => w.id === e.id) && qName(e) !== undefined);

async function run(stepKeys: string[]) {
  const { planWithLlm } = await import("../agent/src/llmPlanner/planner");
  const tool = offered()[0]!;
  const steps = stepKeys.map((key) => ({ key, title_ar: `أخبار ${key}`, platform: "web", capability: "web.search.news", parent: null, deliver: true, count: { total: 20, all: false }, topic: `موضوع ${key}`, search_terms: [] }));
  const answers: Record<string, unknown[]> = {
    request_plan: [{ decision: "plan", understanding_ar: "أخبار.", assumptions_ar: [], accepts_available: false, steps }],
    tool_choice: stepKeys.map((k) => ({ options: [{ endpoint_id: tool.id, params: toolParams(tool, `موضوع ${k}`), more_params: [] }] })),
  };
  const MAP = { fields: { id: ["url"], title: ["title"], link: ["url"] }, extra: [] };
  const lines: Array<{ line: string; counts?: Record<string, number> }> = [];
  const pages = new Map<string, unknown>();
  let n = 0;
  await planWithLlm({ words: ["هات أخبار"], request: "", scoutAllowed: false }, {
    model: async ({ tool: t }) => {
      if (t.name === "field_map") return { input: MAP, costUsd: 0.001 };
      const next = (answers[t.name] ?? []).shift();
      return next === undefined ? null : { input: next, costUsd: 0.001 };
    },
    catalog, access: null, today: "2026-12-12", webTools: WEB,
    onProgress: async (line, counts) => { lines.push({ line, ...(counts ? { counts } : {}) }); },
    probe: async () => {
      n += 1; const call_id = `call_${n}`;
      pages.set(call_id, { data: { results: Array.from({ length: 5 }, (_, k) => ({ title: `عنوان ${k}`, url: `https://site.example/${n}/${k}` })) } });
      return { ok: true as const, call_id, http_status: 200, rows_in_page: 5, has_more: false, next_cursor: null, shape: null, first_rows: [], warnings: [], saved: call_id };
    },
    readPage: async (id) => pages.get(id) ?? null,
  });
  return lines;
}
const marks = (lines: Array<{ counts?: Record<string, number> }>) => lines.filter((l) => l.counts && "plan_part" in l.counts).map((l) => [l.counts!.plan_part, l.counts!.plan_parts]);

describe("the planner marks each part's sample line", () => {
  it("one step: one mark, 1 of 1", async () => { expect(marks(await run(["a"]))).toEqual([[1, 1]]); });
  it("two steps: 1 of 2 then 2 of 2, in order", async () => { expect(marks(await run(["a", "b"]))).toEqual([[1, 2], [2, 2]]); });
  it("counter: the understanding line and the price line carry no part mark", async () => {
    const lines = await run(["a", "b"]);
    for (const l of lines) if (l.counts && "plan_part" in l.counts) expect(l.line).toContain("ونجرب عينة حقيقية");
  });
  it("skipped step: counter may skip forward (1 to 3 of 4) and never goes back", () => {
    const skipped = [ev(1, "progress", "فهمنا طلبك", null, 0), partLine(2, 1, 4, 8), partLine(3, 3, 4, 20), partLine(4, 2, 4, 22)];
    expect(planPartsOf(skipped)).toEqual({ done: 3, of: 4 });
    expect(view(24, skipped, "planning", 2).currentLineAr).toBe(PART_LINE("٣", "٤"));
  });
});

describe("case 2 stopStepOf & ended-card steps (A-T1..A-T6)", () => {
  const noPriceEvents = LIVE.slice(0, 6);
  const withStop = (stop: unknown) => [
    ...noPriceEvents,
    ev(9, "result", "تعذّر تجهيز الخطة", { planning_stop: stop as number }, 75),
  ];

  it("A-T1: planning_stop 1..4 marks steps < stopAt done, == stopAt stopped, and drops steps > stopAt", () => {
    expect(view(75, withStop(1), "unserved", 6).steps.map((s) => s.state)).toEqual(["stopped"]);
    expect(view(75, withStop(2), "unserved", 6).steps.map((s) => s.state)).toEqual(["done", "stopped"]);
    expect(view(75, withStop(3), "unserved", 6).steps.map((s) => s.state)).toEqual(["done", "done", "stopped"]);
    expect(view(75, withStop(4), "unserved", 6).steps.map((s) => s.state)).toEqual(["done", "done", "done", "stopped"]);
  });

  it("A-T2 COUNTER: absent or invalid planning_stop (5, 0, '3', 2.5) falls back to [done, stopped]", () => {
    expect(stopStepOf(noPriceEvents)).toBeNull();
    expect(view(75, noPriceEvents, "unserved", 6).steps.map((s) => s.state)).toEqual(["done", "stopped"]);
    for (const bad of [5, 0, "3", 2.5]) {
      expect(stopStepOf(withStop(bad))).toBeNull();
      expect(view(75, withStop(bad), "unserved", 6).steps.map((s) => s.state)).toEqual(["done", "stopped"]);
    }
  });

  it("A-T3 COUNTER: a planning_stop result event OLDER than the last customer answer is ignored", () => {
    const events = [
      ...withStop(3),
      ev(10, "answer", "تعديل", null, 80),
      ev(11, "progress", "فهمنا طلبك", null, 82),
    ];
    expect(stopStepOf(events)).toBeNull();
    expect(view(85, events, "unserved", 6).steps.map((s) => s.state)).toEqual(["done", "stopped"]);
  });

  it("A-T4 COUNTER: planned === true with an ended phase stays unchanged (all 4 done)", () => {
    const plannedRow = {
      ...row("failed"),
      plan_public: {
        summary_ar: "ملخص",
        stages: [{ key: "s1", title_ar: "الأولى", expected_rows: 10, deliver: true, columns: [{ key: "text", title_ar: "النص" }] }],
      },
    } as unknown as MissionRowForCustomer;
    const v = customerMissionView({ mission: plannedRow, requestText: "طلب", events: noPriceEvents, queue: null, callsMade: 2, now: T0 + 75_000 });
    expect(v.steps.map((s) => s.state)).toEqual(["done", "done", "done", "done"]);
  });

  it("A-T5 COUNTER: price mark newer than last answer and no stop mark falls back to 4", () => {
    expect(view(75, LIVE, "unserved", 6).steps.map((s) => s.state)).toEqual(["done", "done", "done", "stopped"]);
  });

  it("GUARD A-T6: a done step can never become stopped (property loop + static guard)", () => {
    for (const stopAt of [null, 1, 2, 3, 4] as const) {
      const evs = stopAt === null ? noPriceEvents : withStop(stopAt);
      const expectedAt = stopAt ?? 2;
      for (const status of ["unserved", "failed", "cancelled"] as const) {
        const states = view(75, evs, status, 6).steps.map((s) => s.state);
        expect(states).toHaveLength(expectedAt);
        states.forEach((st, i) => {
          if (i + 1 < expectedAt) expect(st).toBe("done");
          else expect(st).toBe("stopped");
        });
        expect(states.map((s) => s[0]).join("")).toMatch(/^d*s$/);
      }
    }
    const src = readFileSync("src/lib/agentMission/customerView.ts", "utf8");
    expect(src).not.toContain('s.state === "done") s.state = "stopped"');
  });

  it("B3 & P1-1: stopped-step title replaces achievement title ONLY when stopStepOf(events) is non-null; cancelled card stays neutral", () => {
    const stopped2 = view(75, withStop(2), "unserved", 6);
    expect(stopped2.steps[1].titleAr).toBe("ما لقيناش مصادر كفاية");
    expect(stopped2.steps[1].titleAr).not.toContain("لقينا المصادر");
    expect(stopped2.steps[0].titleAr).toBe(PLANNING_STEP_TITLES[0]);

    const stopped4 = view(75, withStop(4), "unserved", 6);
    expect(stopped4.steps[3].titleAr).toBe("ما قدرناش نجهّز السعر");
    expect(stopped4.steps.slice(0, 3).map((s) => s.titleAr)).toEqual(PLANNING_STEP_TITLES.slice(0, 3));

    const running = view(75, noPriceEvents, "planning", 6);
    expect(running.steps.map((s) => s.titleAr)).toEqual([...PLANNING_STEP_TITLES]);

    const cancelled = view(75, noPriceEvents, "cancelled", 6);
    expect(cancelled.steps[1].titleAr).toBe(PLANNING_STEP_TITLES[1]);
    expect(cancelled.steps.map((s) => s.titleAr).join(" ")).not.toContain("ما لقيناش مصادر كفاية");

    for (const title of STOPPED_PLAN_STEP_TITLES_AR) {
      expect(checkCustomerText(title).issues).toEqual([]);
    }
  });
});

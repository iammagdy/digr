import { describe, expect, it } from "vitest";
import { liveSnippetsOf } from "../src/lib/agentMission/stage2/liveSheetView";
import { pollResponse, type LiveSnapshot } from "../src/lib/agentMission/stage2/liveSheet";
import type { LiveData } from "../src/lib/agentMission/stage2/livePoller";
import { buildLiveSnapshot } from "../agent/src/stage2/liveSnapshot";
import { COMPANY_NAME_TITLE_AR, PERSON_NAME_TITLE_AR } from "../src/lib/agentMission/taskContracts";
import type { PricedPlan } from "../src/lib/agentMission/plan";

function makeLive(over: Partial<Extract<LiveData, { changed: true }>> = {}): Extract<LiveData, { changed: true }> {
  return {
    changed: true,
    cursor: "c1",
    status: "running",
    delivered: 2,
    promised: 10,
    counterAr: "٢ من ١٠",
    workLog: [],
    sheets: [
      {
        stageKey: "companies",
        nameAr: "الشركات",
        headers: [COMPANY_NAME_TITLE_AR, "الدولة", "المدينة", "الصناعة", "حجم الشركة", "المعرّف"],
        total: 2,
        leadCol: 0,
      },
    ],
    window: {
      stageKey: "companies",
      offset: 0,
      rows: [
        {
          id: "r1",
          parentId: null,
          cells: [
            { k: "text", v: "Elm Company" },
            { k: "text", v: "SA" },
            { k: "text", v: "Riyadh" },
            { k: "text", v: "Software Development" },
            { k: "text", v: "201-500" },
            { k: "text", v: "elm.sa" },
          ],
        },
        {
          id: "r2",
          parentId: null,
          cells: [
            { k: "text", v: "SDAIA" },
            { k: "text", v: "SA" },
            { k: "text", v: "Riyadh" },
            { k: "text", v: "Software Development" },
            { k: "text", v: "501-1000" },
            { k: "text", v: "sdaia.gov.sa" },
          ],
        },
      ],
    },
    truncated: false,
    retryAfterMs: 1000,
    ...over,
  };
}

describe("DT-20261212 S2: liveSnippetsOf & leadCol", () => {
  it("B-S1: with leadCol=0, shows company names newest-first and never repeats industry", () => {
    const snippets = liveSnippetsOf(makeLive());
    expect(snippets.map((s) => s.textAr)).toEqual(["SDAIA", "Elm Company"]);
    expect(snippets.every((s) => !s.textAr.includes("Software Development"))).toBe(true);
  });

  it("B-S2 COUNTER: without leadCol, falls back to longest text (reproduces the old bug)", () => {
    const live = makeLive({
      sheets: [
        {
          stageKey: "companies",
          nameAr: "الشركات",
          headers: ["النص", "الدولة", "المدينة", "الصناعة", "حجم الشركة", "المعرّف"],
          total: 2,
        },
      ],
    });
    expect(liveSnippetsOf(live).map((s) => s.textAr)).toEqual(["Software Development", "Software Development"]);
  });

  it("B-S3 COUNTER: blank lead cell yields no line (never falls back to industry)", () => {
    const live = makeLive({
      window: {
        stageKey: "companies",
        offset: 0,
        rows: [
          {
            id: "r1",
            parentId: null,
            cells: [
              { k: "text", v: "   " },
              { k: "text", v: "SA" },
              { k: "text", v: "Riyadh" },
              { k: "text", v: "Software Development" },
            ],
          },
        ],
      },
    });
    expect(liveSnippetsOf(live)).toEqual([]);
  });

  it("B-S4 COUNTER: posts sheet (no leadCol) with handle column keeps old behaviour", () => {
    const postsLive = makeLive({
      sheets: [
        { stageKey: "posts", nameAr: "المنشورات", headers: ["النص", "الحساب", "المعرّف"], total: 1 },
      ],
      window: {
        stageKey: "posts",
        offset: 0,
        rows: [
          {
            id: "p1",
            parentId: null,
            cells: [
              { k: "text", v: "منشور طويل عن السوق التقني في الرياض" },
              { k: "text", v: "tech_user" },
              { k: "text", v: "p1" },
            ],
          },
        ],
      },
    });
    expect(liveSnippetsOf(postsLive)).toEqual([
      { handle: "tech_user", textAr: "منشور طويل عن السوق التقني في الرياض" },
    ]);
  });

  it("B-S5: uses the sheet matching window.stageKey (sheet 2 with leadCol=1), not sheet 1", () => {
    const multiLive = makeLive({
      sheets: [
        { stageKey: "first", nameAr: "الأولى", headers: ["النص"], total: 1 },
        { stageKey: "second", nameAr: "الثانية", headers: ["الدولة", COMPANY_NAME_TITLE_AR, "الصناعة"], total: 1, leadCol: 1 },
      ],
      window: {
        stageKey: "second",
        offset: 0,
        rows: [
          {
            id: "r1",
            parentId: null,
            cells: [
              { k: "text", v: "SA" },
              { k: "text", v: "Aramco Digital" },
              { k: "text", v: "Cloud & Industrial Software" },
            ],
          },
        ],
      },
    });
    expect(liveSnippetsOf(multiLive)).toEqual([{ handle: null, textAr: "Aramco Digital" }]);
  });

  it("B-S6 + CR P2-1: buildLiveSnapshot sets leadCol on company sheets (including B2B) and omits it on posts sheets", () => {
    const companyPlan: PricedPlan = {
      summary_ar: "شركات",
      stages: [
        {
          key: "companies",
          title_ar: "الشركات",
          endpoint_id: "b2b.companies",
          expected_rows: 10,
          parent_key: null,
          deliver: true,
          columns: [
            { key: "company_name", title_ar: COMPANY_NAME_TITLE_AR },
            { key: "industry", title_ar: "الصناعة" },
          ],
          sample_rows: [],
          measured_by: ["c1"],
          unit_price_points: 1,
          max_points: 10,
        },
      ],
      reserve_points: 10,
      max_points: 10,
      eta_minutes: 1,
    } as unknown as PricedPlan;

    const snap = buildLiveSnapshot({
      missionId: "msn_co_1",
      plan: companyPlan,
      snap: {
        stage: () => ({ accepted: 1, duplicates: 0, rejected: 0 }) as never,
        lastSeq: 1,
        acceptedRows: (k: string) =>
          k === "companies" ? [{ id: "1", company_name: "Elm Company", industry: "Software Development" }] : [],
      },
      status: "running",
      nowMs: 1_700_000_000_000,
    });
    expect(snap.sheets[0]?.leadCol).toBe(0);
    expect(snap.sheets[0]?.rows[0]?.cells[0]?.v).toBe("Elm Company");

    const postsPlan: PricedPlan = {
      ...companyPlan,
      stages: [
        {
          ...companyPlan.stages[0]!,
          key: "posts",
          title_ar: "المنشورات",
          columns: [{ key: "text", title_ar: "النص" }],
        },
      ],
    } as unknown as PricedPlan;
    const postsSnap = buildLiveSnapshot({
      missionId: "msn_posts_1",
      plan: postsPlan,
      snap: {
        stage: () => ({ accepted: 1, duplicates: 0, rejected: 0 }) as never,
        lastSeq: 1,
        acceptedRows: (k: string) => (k === "posts" ? [{ id: "1", text: "Hello world" }] : []),
      },
      status: "running",
      nowMs: 1_700_000_000_000,
    });
    expect(postsSnap.sheets[0]?.leadCol).toBeUndefined();
  });

  it("CR P2-2 COUNTER: person sheet guard skips leadCol when PERSON_NAME_TITLE_AR is also a non-context column", () => {
    const mixedPersonPlan: PricedPlan = {
      summary_ar: "أشخاص",
      stages: [
        {
          key: "people",
          title_ar: "الأشخاص",
          endpoint_id: "b2b.people",
          expected_rows: 10,
          parent_key: null,
          deliver: true,
          columns: [
            { key: "full_name", title_ar: PERSON_NAME_TITLE_AR },
            { key: "source", title_ar: COMPANY_NAME_TITLE_AR },
          ],
          sample_rows: [],
          measured_by: ["c1"],
          unit_price_points: 1,
          max_points: 10,
        },
      ],
      reserve_points: 10,
      max_points: 10,
      eta_minutes: 1,
    } as unknown as PricedPlan;

    const snap = buildLiveSnapshot({
      missionId: "msn_ppl_1",
      plan: mixedPersonPlan,
      snap: {
        stage: () => ({ accepted: 1, duplicates: 0, rejected: 0 }) as never,
        lastSeq: 1,
        acceptedRows: (k: string) =>
          k === "people" ? [{ id: "1", full_name: "أحمد علي", source: "Elm Company" }] : [],
      },
      status: "running",
      nowMs: 1_700_000_000_000,
    });
    expect(snap.sheets[0]?.leadCol).toBeUndefined();
  });

  it("B-S7: pollResponse passes leadCol when present and omits the key when absent", () => {
    const snap: LiveSnapshot = {
      v: 1,
      missionId: "msn_1",
      cursor: "cur1",
      status: "running",
      delivered: 1,
      promised: 5,
      counterAr: "١ من ٥",
      sheets: [
        { stageKey: "co", nameAr: "شركات", headers: [COMPANY_NAME_TITLE_AR], rows: [], leadCol: 0 },
        { stageKey: "posts", nameAr: "منشورات", headers: ["النص"], rows: [] },
      ],
      workLog: [],
      builtAt: 1_700_000_000_000,
    };
    const res = pollResponse(snap, { cursor: null, sheet: null, offset: 0, limit: 10 });
    expect(res.changed).toBe(true);
    if (res.changed) {
      expect(res.sheets[0]).toHaveProperty("leadCol", 0);
      expect("leadCol" in res.sheets[1]!).toBe(false);
    }
  });
});

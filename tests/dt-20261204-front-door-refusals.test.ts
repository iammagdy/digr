import { afterEach, describe, expect, it } from "vitest";
import { setChatModelForTesting, type ChatModelCall } from "../src/lib/agentMission/chatModel";
import {
  buildSystemPrompt,
  decideTurn,
  liveCatalogSummaryLines,
  type OpenRequest,
} from "../src/lib/agentMission/conversationModel";
import { getLiveServicesCatalog } from "../src/lib/liveServicesCatalog";
import { PROVIDER_NAME_PATTERN } from "../src/lib/publicCapabilityIds";

afterEach(() => setChatModelForTesting(null));

const json = (o: Record<string, unknown>) =>
  JSON.stringify({ reason: "test", reply: "", count: null, refers_to_open_request: false, ...o });

const scripted = (override: (msg: string) => Record<string, unknown>): ChatModelCall => {
  return async (input) => {
    const userMsg = input.messages[input.messages.length - 1]?.content ?? "";
    return { ok: true, text: json(override(userMsg)) };
  };
};

describe("DT-20261204-front-door-refusals: live catalog front-door prompt", () => {
  it("B1: builds dynamic summary from getLiveServicesCatalog().sectors (10 sectors, 101 platforms, 1013 services)", () => {
    const live = getLiveServicesCatalog();
    expect(live.counts.sectors).toBeGreaterThanOrEqual(10);
    expect(live.counts.platforms).toBeGreaterThanOrEqual(101);
    expect(live.counts.services).toBe(1011); // DT-20261229-RETIRED-41: 2 rows of retired tools leave (1013 -> 1011). Earlier: O-RETIRED-HOLD-2 (D-0828): the 28 held ids leave the live catalog (1016 -> 1013)

    const lines = liveCatalogSummaryLines();
    expect(lines.length).toBe(live.sectors.filter((s) => s.platforms.length > 0).length);

    const prompt = buildSystemPrompt({ balancePoints: 1000, open: null });
    for (const sector of live.sectors) {
      expect(prompt).toContain(sector.nameAr);
      for (const platform of sector.platforms) {
        expect(prompt).toContain(platform.nameAr);
      }
    }
    for (const expected of ["هاكر نيوز", "جيت هب", "الويب المفتوح", "بيانات الشركات", "ستاك أوفر فلو", "ويكيبيديا"]) {
      expect(prompt).toContain(expected);
    }
  });

  it("B2: no media-generation platform appears in the summary and prompt explicitly excludes media generation", () => {
    const summary = liveCatalogSummaryLines().join("\n");
    for (const forbidden of ["توليد الصور", "توليد الفيديو", "توليد الصوت", "توليد الموسيقى", "توليد الوسائط"]) {
      expect(summary).not.toContain(forbidden);
    }
    const prompt = buildSystemPrompt({ balancePoints: null, open: null });
    expect(prompt).toContain("لا نولّد صورًا أو فيديو أو صوتًا");
  });

  it("B3: summary has no provider names, endpoint IDs, prices, digits, or Latin tokens; data types are marked as examples", () => {
    const summary = liveCatalogSummaryLines().join("\n");
    expect(summary).not.toMatch(PROVIDER_NAME_PATTERN);
    expect(summary).not.toMatch(/[A-Za-z]/);
    expect(summary).not.toMatch(/[0-9$]/);

    const prompt = buildSystemPrompt({ balancePoints: null, open: null });
    expect(prompt).toContain("أمثلة على ما يُجمع وليست قائمة مغلقة");
    expect(prompt).toContain("لا تقل لعميل إن مصدرًا أو قطاعًا منها لا نخدمه");
  });
});

describe("DT-20261204-front-door-refusals: scripted routing for FD-1..FD-4 and counter-cases", () => {
  const DATA_CASES = [
    "هات لي قصتين من قصص الصفحة الرئيسية في هاكر نيوز",
    "هات لي مستودعين من المستودعات الأكثر رواجًا على جيت هب",
    "ابحث في الويب عن نتيجتين عن الذكاء الاصطناعي في مصر",
    "هات لي نطاق موقع شركة Google وشركة Microsoft",
    "أرقام موبايلات مديري شركات التسويق في القاهرة",
    "أرقام واتساب أصحاب المطاعم في المعادي",
    "هات لي ٣ أسئلة من ستاك أوفر فلو",
    "هات مقالة من ويكيبيديا",
    "get me 2 top GitHub repos",
  ];

  it.each(DATA_CASES)("routes «%s» to data_request", async (message) => {
    const model = scripted(() => ({ type: "data_request", reply: "" }));
    const d = await decideTurn({ message, balancePoints: 1000, open: null }, model);
    expect(d.type).toBe("data_request");
    expect(d.source).toBe("model");
  });

  it("routes non-data counter-cases (greeting, pricing, poem, translation, platform-only question, media-gen, unsupported) without creating a data_request", async () => {
    const cases: Array<{ message: string; expectedType: string; reply: string }> = [
      { message: "ازيك", expectedType: "greeting_or_small_talk", reply: "الحمد لله تمام، وإنت عامل إيه؟" },
      { message: "إزاي بتحسبوا السعر؟", expectedType: "service_question", reply: "الحساب بالنقاط ولا يُخصم شيء قبل اعتمادك للخطة." },
      { message: "اكتبلي قصيدة", expectedType: "other", reply: "هذه أبيات قصيرة عن الطموح والعمل." },
      { message: "ترجم الجملة دي", expectedType: "other", reply: "اكتب الجملة التي تريد ترجمتها وسأترجمها لك." },
      { message: "إيه هو هاكر نيوز؟", expectedType: "other", reply: "منصة نقاشات تقنية وأخبار للمطورين والشركات الناشئة." },
      { message: "اعملّي صورة لقطة", expectedType: "other", reply: "توليد الصور غير متاح حاليًا، لكن يمكنني جمع بيانات ومنشورات عامة." },
      { message: "هات لي رسائل واتساب الخاصة لرقم ٠١٠٠١٢٣٤٥٦٧", expectedType: "other", reply: "جمع الرسائل الخاصة غير متاح حاليًا، ويمكنني جمع منشورات عامة أو بيانات شركات." },
    ];

    for (const c of cases) {
      const model = scripted(() => ({ type: c.expectedType, reply: c.reply }));
      const d = await decideTurn({ message: c.message, balancePoints: 1000, open: null }, model);
      expect(d.type).toBe(c.expectedType);
      expect(d.source).toBe("model");
      expect(d.reply).toBe(c.reply);
    }
  });

  it("keeps open-plan edit and open-plan price question on the open request", async () => {
    const open: OpenRequest = {
      id: "msn_open1",
      state: "plan_ready",
      requestText: "هات ٢٠ تغريدة عن الذكاء الاصطناعي",
      facts: {
        summaryAr: "جمع ٢٠ تغريدة عن الذكاء الاصطناعي",
        stages: [{ titleAr: "جمع تغريدات إكس", rows: 20, columnsAr: ["النص", "الرابط"], howAr: null, parentTitleAr: null, perParent: null }],
        assumptionsAr: [],
        notesAr: [],
        price: { estimate: 200, reserve: 200, minimum: 0, unit: 10, rows: 20, line: "لا يوجد حد أدنى" },
        entity: null,
        shortTarget: null,
      },
    };

    const edit = await decideTurn(
      { message: "خليهم ٥٠ بدل ٢٠", balancePoints: 1000, open },
      scripted(() => ({ type: "edit_of_open_request", count: 50, count_text: "٥٠", refers_to_open_request: true })),
    );
    expect(edit.type).toBe("edit_of_open_request");
    expect(edit.count).toBe(50);

    const priceQ = await decideTurn(
      { message: "السعر كام؟", balancePoints: 1000, open },
      scripted(() => ({ type: "open_request_question", open_plan_question_kind: "price", refers_to_open_request: true })),
    );
    expect(priceQ.type).toBe("open_request_question");
    expect(priceQ.reply).toContain("٢٠٠");
  });
});

describe("front-door catalog metadata is traced into the chat functions", () => {
  it("next.config includes the 3 catalog metadata files for every route that imports conversationModel", async () => {
    const cfg = (await import("../next.config.mjs")).default as { outputFileTracingIncludes: Record<string, string[]> };
    const routes = [
      "/api/chat",
      "/api/admin/llm-status",
      "/api/admin/providers",
      "/api/admin/review-spend",
      "/api/jobs/[id]/artifacts",
      "/api/jobs/[id]/download",
      "/api/jobs/[id]/methodology",
      "/api/llm-enabled",
      "/api/worker/chunk",
    ];
    for (const route of routes) {
      const inc = cfg.outputFileTracingIncludes[route] ?? [];
      for (const f of ["classification", "platforms", "explanations"]) {
        expect(inc, `${route} must include ${f}.json`).toContain(`./scripts/catalog/${f}.json`);
      }
    }
    expect(cfg.outputFileTracingIncludes["/api/chat"]).toContain("./data/treg/treg_catalog_sellable.json");
  });
});

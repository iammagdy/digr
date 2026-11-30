import { createHash } from "node:crypto";
import ExcelJS from "exceljs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatHandler } from "../src/functions/shared/chatHandler";
import { clearBriefCacheForTesting } from "../src/functions/shared/briefManager";
import { generateShapedExcelReport, shapedPayload } from "../src/functions/shared/fileGenerators";
import { setChatModelForTesting, type ChatModelCall, type ChatModelInput } from "../src/lib/agentMission/chatModel";
import { AGENT_BUCKET, MISSION_TABLE } from "../src/lib/agentMission/constants";
import { deliveredShapedCsv, deliveredShapedXlsx, type DeliveredTable } from "../src/lib/agentMission/deliveredTable";
import { buildSystemPrompt, decideTurn, openResultPromptLines, type OpenRequest } from "../src/lib/agentMission/conversationModel";
import { checkCustomerText } from "../src/lib/agentMission/text";
import {
  FileSpecSchema,
  applySpecToRows,
  decodeFileSpec,
  describeFileSpecAr,
  encodeFileSpec,
  validateFileSpec,
  type DatasetColumn,
  type FileSpec,
} from "../src/lib/fileSpec";
import * as fileSpecMod from "../src/lib/fileSpec";
import { PROVIDER_NAME_PATTERN } from "../src/lib/publicCapabilityIds";
import { LONG_TEXT_P90_CHARS, type ColumnProfileEntry } from "../src/lib/server/resultTable";
import { clearSavedResultColumnsCacheForTesting } from "../src/lib/server/savedResultColumns";
import * as shapeTurnMod from "../src/lib/shapeTurn";
import { parseShapeModelAnswer, shapeFileReply, shapeSystemPrompt, validateShapedOutput } from "../src/lib/shapeTurn";
import { createChatDb } from "./helpers/chatSession";
import { fakeSupabase } from "./helpers/fakeSupabase";

const COLS: DatasetColumn[] = [
  { key: "text", titleAr: "النص" },
  { key: "city", titleAr: "المدينة" },
  { key: "likes", titleAr: "الإعجابات" },
  { key: "code", titleAr: "المعرف" },
];
const TITLES = COLS.map((c) => c.titleAr);
const SHAPING_MARK = "You turn a customer's request about HOW THEIR ALREADY-DELIVERED";
const jsonRes = (obj: unknown, usage = { inputTokens: 420, outputTokens: 60 }) => ({
  ok: true as const,
  text: JSON.stringify(obj),
  usage,
});

const ROWS_36 = Array.from({ length: 36 }, (_, i) => ({
  text: `منشور رقم ${i + 1}`,
  city: i % 3 === 0 ? "القاهرة" : i % 3 === 1 ? "الجيزة" : "القاهرة الجديدة",
  likes: (i + 1) * 10,
  code: `ID_${i + 1}`,
}));

const FIVE_COMPANIES_LEGACY = {
  metadata: { entityType: "companies", title: "شركات" },
  rows: [
    { company_name: "ألفا", city: "القاهرة الجديدة", location: "New Cairo, Cairo, Egypt", headcount: 50 },
    { company_name: "بيتا", city: "الجيزة", location: "Giza, Egypt", headcount: 20 },
    { company_name: "جاما", city: "", location: "Al Jizah, Egypt", headcount: 10 },
    { company_name: "دلتا", city: "القاهرة", location: "Cairo, Egypt", headcount: 80 },
    { company_name: "أوميجا", city: "القاهرة", location: "Cairo, Egypt", headcount: 40 },
  ],
};

let worldSeq = 0;
function createFlowWorld(opts: {
  agentChat?: boolean;
  legacyPayload?: Record<string, any> | null;
  decide?: (input: ChatModelInput) => Record<string, unknown> | "fail";
  shape?: (input: ChatModelInput) => Record<string, unknown> | "fail";
}) {
  const seq = ++worldSeq;
  const conversationId = `conv_2g_${seq}`;
  const userId = `user_2g_${seq}`;
  const quoteId = `q_2g_${seq}`;
  const hasDelivered = Boolean(opts.legacyPayload);
  const legacyJobId = `job_quote_${createHash("md5").update(quoteId).digest("hex")}`;
  const messages: any[] = hasDelivered
    ? [
        { id: "msg_user_0", conversation_id: conversationId, user_id: userId, created_at: "2026-11-28T10:00:00Z", content: "طلب سابق" },
        { id: "msg_card_0", conversation_id: conversationId, user_id: userId, created_at: "2026-11-28T10:05:00Z", content: "تم التسليم", request_quote_id: quoteId, quote: { quoteId } },
      ]
    : [];
  const jobs = hasDelivered
    ? [
        {
          id: legacyJobId,
          user_id: userId,
          conversation_id: conversationId,
          endpoint_id: "icypeas.companies.search",
          platform: "companies",
          status: "completed",
          charged_credits: 10,
          delivered_units: 5,
          created_at: "2026-11-28T10:06:00Z",
        },
      ]
    : [];
  const storageFiles: Record<string, string> = {};
  if (opts.legacyPayload) storageFiles[`results/${userId}/${legacyJobId}/data.json`] = JSON.stringify(opts.legacyPayload);

  const tables: Record<string, any[]> = {
    conversations: [{ id: conversationId, $id: conversationId, user_id: userId, userId, title: "x", status: "active", totalTokens: 0 }],
    profiles: [{ id: userId, email: "a@example.com" }],
    credit_ledger: [{ user_id: userId, delta: 5000 }],
    messages,
    missions: [],
    jobs,
    plans_quotes: [],
    job_events: [],
    llm_usage: [],
    notes: [],
  };

  const supabase = fakeSupabase({ tables });
  const db: any = {
    ...createChatDb(),
    from: (t: string) => {
      const b = supabase.from(t);
      b.update = () => {
        const u: any = { eq: () => u, then: (res: any, rej: any) => Promise.resolve({ error: null }).then(res, rej) };
        return u;
      };
      return b;
    },
    rpc: (fn: string, a: any) => supabase.rpc(fn, a),
    storage: {
      from: (bucket: string) => ({
        download: async (path: string) => {
          const f = storageFiles[`${bucket}/${path}`];
          if (!f) return { data: null, error: { message: "not found", status: 404 } };
          return {
            data: {
              size: Buffer.byteLength(f, "utf8"),
              text: async () => f,
              arrayBuffer: async () => Buffer.from(f).buffer,
            },
            error: null,
          };
        },
      }),
    },
  };

  const calls: ChatModelInput[] = [];
  setChatModelForTesting((async (input: ChatModelInput) => {
    calls.push(input);
    if (input.system.includes(SHAPING_MARK)) {
      const a = opts.shape ? opts.shape(input) : { kind: "cant" };
      return a === "fail" ? { ok: false, failure: "http_503" } : jsonRes(a);
    }
    const a = opts.decide ? opts.decide(input) : { type: "data_request", file_turn: null };
    return a === "fail" ? { ok: false, failure: "http_529" } : jsonRes({ type: "other", reason: "t", reply: "", count: null, ...a }, { inputTokens: 700, outputTokens: 40 });
  }) as ChatModelCall);

  const handler = new ChatHandler(db);
  (handler as any).llm.executeTurn = vi.fn(async () => {
    throw new Error("legacy planning model must never run");
  });
  if (opts.agentChat !== false) handler.agentChat = { enabled: true };
  const ledgerBefore = JSON.stringify(tables.credit_ledger);

  const ask = (message: string) =>
    handler.handleUserMessage({ userId, conversationId, message, userBalance: 5000 } as any) as Promise<any>;

  const assertNothingCharged = async (res: any) => {
    expect(res.planQuote).toBeUndefined();
    expect(res.revisionQuote).toBeUndefined();
    expect(res.agentMission).toBeUndefined();
    const { data: mRows } = await supabase.from("missions").select("*");
    const { data: jRows } = await supabase.from("jobs").select("*");
    const { data: qRows } = await supabase.from("plans_quotes").select("*");
    expect(mRows ?? []).toHaveLength(0);
    expect(jRows ?? []).toHaveLength(hasDelivered ? 1 : 0);
    expect(qRows ?? []).toHaveLength(0);
    expect(JSON.stringify(tables.credit_ledger)).toBe(ledgerBefore);
  };

  return { ask, calls, assertNothingCharged, supabase };
}

describe("UL2a-2g P3 / T1–T2: fileSpec limit validation, round-trip, apply order, and wording", () => {
  it.each([0, -1, 1.5, 20_001, "10", null, NaN, true])("T1 bad limit (%s) is refused by validateFileSpec & schema", (badLimit) => {
    expect(FileSpecSchema.safeParse({ limit: badLimit }).success).toBe(false);
    expect(validateFileSpec({ limit: badLimit }, COLS).ok).toBe(false);
  });

  it.each([1, 10, 20_000])("T1 good limit (%i) is kept by validateFileSpec and encodeFileSpec/decodeFileSpec round-trip", (goodLimit) => {
    const v = validateFileSpec({ limit: goodLimit }, COLS);
    expect(v.ok).toBe(true);
    if (v.ok) {
      expect((v.spec as any).limit).toBe(goodLimit);
      const round = decodeFileSpec(encodeFileSpec(v.spec));
      expect((round as any)?.limit).toBe(goodLimit);
      const v2 = validateFileSpec(round, COLS);
      expect(v2.ok).toBe(true);
      if (v2.ok) expect((v2.spec as any).limit).toBe(goodLimit);
    }
  });

  it("T1: .strict() refuses offset and applySpecToRows runs filter -> sort -> limit in order", () => {
    expect(FileSpecSchema.safeParse({ offset: 10 }).success).toBe(false);
    const filteredTop3 = applySpecToRows(ROWS_36, {
      version: 1,
      filters: [{ column: "city", op: "equals", value: "القاهرة" }],
      sortBy: [{ column: "likes", direction: "desc" }],
      limit: 3,
    } as FileSpec);
    expect(filteredTop3.map((r) => r.likes)).toEqual([340, 310, 280]);

    expect(applySpecToRows(ROWS_36, { version: 1, limit: 100 } as FileSpec)).toHaveLength(36);
    expect(applySpecToRows(ROWS_36, { version: 1 })).toHaveLength(36);
  });

  it("T2: firstResultsAr, resultsCountAr, and describeFileSpecAr match §1, pass checkCustomerText, and contain no صف/سجل", () => {
    const firstResultsAr = (fileSpecMod as any).firstResultsAr as (n: number) => string;
    const resultsCountAr = (shapeTurnMod as any).resultsCountAr as (n: number) => string;

    expect(firstResultsAr(1)).toBe("أول نتيجة");
    expect(firstResultsAr(2)).toBe("أول نتيجتين");
    expect(firstResultsAr(3)).toBe("أول ٣ نتائج");
    expect(firstResultsAr(10)).toBe("أول ١٠ نتائج");
    expect(firstResultsAr(11)).toBe("أول ١١ نتيجة");
    expect(firstResultsAr(99)).toBe("أول ٩٩ نتيجة");
    expect(firstResultsAr(100)).toBe("أول ١٠٠ نتيجة");

    expect(resultsCountAr(1)).toBe("نتيجة واحدة");
    expect(resultsCountAr(2)).toBe("نتيجتان");
    expect(resultsCountAr(8)).toBe("٨ نتائج");
    expect(resultsCountAr(36)).toBe("٣٦ نتيجة");

    const specs: Array<[any, string]> = [
      [{ sortBy: [{ column: "likes", direction: "desc" }], limit: 10 }, "ترتيب حسب «الإعجابات»، أول ١٠ نتائج بعد الترتيب"],
      [{ filters: [{ column: "city", op: "contains", value: "القاهرة" }], limit: 5 }, "تصفية بشرط واحد، أول ٥ نتائج بعد التصفية"],
      [{ groupBy: { column: "city", mode: "sheets" }, limit: 10 }, "شيت منفصل لكل قيمة في «المدينة»، أول ١٠ نتائج من إجمالي الملف"],
      [{ limit: 2 }, "أول نتيجتين"],
    ];
    for (const [spec, want] of specs) {
      const desc = describeFileSpecAr(spec, COLS);
      expect(desc).toBe(want);
      expect(desc).not.toMatch(/(?:^|[\s،«])(صف|صفوف|سجل|سجلات)(?:$|[\s،».])/);
      expect(checkCustomerText(desc).issues).toEqual([]);
    }
  });
});

describe("UL2a-2g P2 / T3, T4, S4, S7, T8: shapeFileReply, parseShapeModelAnswer, validateShapedOutput, and widenExactTextFilters", () => {
  it("T3: shapeFileReply handles limit < rows, limit > rows (honest note), limit === rows (Z7), rows absent, and 1-row shortage", () => {
    const rNormal = (shapeFileReply as any)({ spec: { version: 1, sortBy: [{ column: "likes", direction: "desc" }], limit: 10 }, columns: COLS, jobId: "j1", ignoredNames: [], rows: ROWS_36 });
    expect(rNormal.finalContentAr).toContain("أول ١٠ نتائج بعد الترتيب");
    expect(rNormal.finalContentAr).not.toContain("ملاحظة: طلبت");

    const rTooHigh = (shapeFileReply as any)({ spec: { version: 1, sortBy: [{ column: "likes", direction: "desc" }], limit: 100 }, columns: COLS, jobId: "j1", ignoredNames: [], rows: ROWS_36 });
    expect(rTooHigh.finalContentAr).not.toContain("أول ١٠٠ نتيجة بعد الترتيب");
    expect(rTooHigh.finalContentAr).toContain("ملاحظة: طلبت أول ١٠٠ نتيجة، لكن الملف فيه ٣٦ نتيجة فقط، فجهزت لك الملف كله.");
    expect(checkCustomerText(rTooHigh.finalContentAr).issues).toEqual([]);

    // Z7 counter: limit === available -> no note
    const rEqual = (shapeFileReply as any)({ spec: { version: 1, sortBy: [{ column: "likes", direction: "desc" }], limit: 36 }, columns: COLS, jobId: "j1", ignoredNames: [], rows: ROWS_36 });
    expect(rEqual.finalContentAr).toContain("أول ٣٦ نتيجة بعد الترتيب");
    expect(rEqual.finalContentAr).not.toContain("ملاحظة: طلبت");

    // rows absent -> no note, plain limit sentence
    const rUnknown = (shapeFileReply as any)({ spec: { version: 1, limit: 100 }, columns: COLS, jobId: "j1", ignoredNames: [] });
    expect(rUnknown.finalContentAr).toContain("أول ١٠٠ نتيجة");
    expect(rUnknown.finalContentAr).not.toContain("ملاحظة: طلبت");

    // 1 row & limit 5 -> نتيجة واحدة
    const rOne = (shapeFileReply as any)({ spec: { version: 1, limit: 5 }, columns: COLS, jobId: "j1", ignoredNames: [], rows: [ROWS_36[0]!] });
    expect(rOne.finalContentAr).toContain("لكن الملف فيه نتيجة واحدة فقط، فجهزت لك الملف كله.");
  });

  it("T4 + S4 (Z10) + S7: parseShapeModelAnswer & validateShapedOutput accept limit-only, coerce digit strings, drop bad limit string alone", () => {
    const parsedLimit = parseShapeModelAnswer(JSON.stringify({ kind: "shape", spec: { limit: 10 }, named: [] }));
    expect(parsedLimit?.type).toBe("shape_file");
    if (parsedLimit?.type === "shape_file") expect((parsedLimit.spec as any).limit).toBe(10);

    expect(parseShapeModelAnswer(JSON.stringify({ kind: "shape", spec: { limit: 0 }, named: [] }))).toEqual({
      type: "answer_question",
      answerAr: shapeTurnMod.SHAPE_NOT_UNDERSTOOD_AR,
    });

    // S7: ASCII & Arabic-Indic digit strings coerce to integer
    for (const sLimit of ["10", " ١٠ "]) {
      const coerced = parseShapeModelAnswer(JSON.stringify({ kind: "shape", spec: { sortBy: [{ column: "الإعجابات", direction: "desc" }], limit: sLimit }, named: [] }));
      expect(coerced?.type).toBe("shape_file");
      if (coerced?.type === "shape_file") expect((coerced.spec as any).limit).toBe(10);
    }

    // S7: bad limit string drops ONLY limit, keeping valid sort; standalone bad string fails as not understood
    for (const badStr of ["عشرة", "أول ١٠", "-5", "1.5"]) {
      const keptSort = parseShapeModelAnswer(JSON.stringify({ kind: "shape", spec: { sortBy: [{ column: "الإعجابات", direction: "desc" }], limit: badStr }, named: [] }));
      expect(keptSort?.type, badStr).toBe("shape_file");
      if (keptSort?.type === "shape_file") expect((keptSort.spec as any).limit).toBeUndefined();

      expect(parseShapeModelAnswer(JSON.stringify({ kind: "shape", spec: { limit: badStr }, named: [] }))).toEqual({
        type: "answer_question",
        answerAr: shapeTurnMod.SHAPE_NOT_UNDERSTOOD_AR,
      });
    }

    // validateShapedOutput limit-only + S4 Z10 with named use:file and opts.values
    const okPlain = validateShapedOutput({ type: "shape_file", spec: { limit: 10 } }, COLS);
    expect(okPlain?.kind).toBe("ok");

    const okZ10 = validateShapedOutput(
      { type: "shape_file", spec: { limit: 10 }, named: [{ said: "الملف", column: "الملف", use: "file" }] },
      COLS,
      { values: { city: ["القاهرة"] }, customerText: "أول ١٠ من الملف" },
    );
    expect(okZ10?.kind).toBe("ok");
  });

  it("T8 + S1 + S4 (Z13): widenExactTextFilters widens only when every containing value STARTS with target and profile checks pass", () => {
    const widenWithInfo = (shapeTurnMod as any).applyWidenedTextFilters as (input: {
      spec: FileSpec;
      rows: Array<Record<string, any>>;
      profile: Record<string, ColumnProfileEntry> | null;
      columns: DatasetColumn[];
    }) => { spec: FileSpec; widened: Array<{ column: string; columnTitleAr: string; value: string }> };

    const cols: DatasetColumn[] = [
      { key: "city", titleAr: "المدينة" },
      { key: "status", titleAr: "الحالة" },
      { key: "id_col", titleAr: "المعرف" },
      { key: "score", titleAr: "النقاط" },
      { key: "bio", titleAr: "الوصف" },
    ];
    const rows = [
      { city: "القاهرة", status: "مقبول", id_col: "A1", score: 5, bio: "x".repeat(90) + " القاهرة" },
      { city: "القاهرة، مصر", status: "غير مقبول", id_col: "A1-x", score: 5, bio: "y".repeat(90) + " القاهرة طويلة" },
      { city: "الجيزة", status: "مرفوض", id_col: "A2", score: 15, bio: "z".repeat(90) + " الجيزة" },
      { city: "الجيزة", status: "مقبول", id_col: "A3", score: 50, bio: "w".repeat(90) + " الجيزة" },
    ];
    const profile: Record<string, ColumnProfileEntry> = {
      city: { nonEmpty: 4, distinct: 3, form: "text", p90Len: 12 },
      status: { nonEmpty: 4, distinct: 3, form: "text", p90Len: 9 },
      id_col: { nonEmpty: 4, distinct: 4, form: "text", p90Len: 4 },
      score: { nonEmpty: 4, distinct: 3, form: "number", p90Len: 2 },
      bio: { nonEmpty: 4, distinct: 4, form: "text", p90Len: LONG_TEXT_P90_CHARS + 20 },
    };

    // Repeating text + all containing values start with القاهرة ("القاهرة", "القاهرة، مصر") -> widens!
    const wCity = widenWithInfo({
      spec: { version: 1, filters: [{ column: "city", op: "equals", value: "القاهرة" }] },
      rows,
      profile,
      columns: cols,
    });
    expect(wCity.spec.filters![0]!.op).toBe("contains");
    expect(wCity.widened).toEqual([{ column: "city", columnTitleAr: "المدينة", value: "القاهرة" }]);

    // S1 negation/status: "غير مقبول" contains "مقبول" WITHOUT starting with it -> stays equals!
    const wStatus = widenWithInfo({
      spec: { version: 1, filters: [{ column: "status", op: "equals", value: "مقبول" }] },
      rows,
      profile,
      columns: cols,
    });
    expect(wStatus.spec.filters![0]!.op).toBe("equals");
    expect(wStatus.widened).toEqual([]);

    // S1 mixed non-prefix place ("ضواحي القاهرة" contains القاهرة without starting with it) -> stays equals!
    const wMixed = widenWithInfo({
      spec: { version: 1, filters: [{ column: "city", op: "equals", value: "القاهرة" }] },
      rows: [...rows, { city: "ضواحي القاهرة", status: "مقبول", id_col: "A4", score: 15, bio: "k".repeat(90) }],
      profile: { ...profile, city: { nonEmpty: 5, distinct: 4, form: "text", p90Len: 14 } },
      columns: cols,
    });
    expect(wMixed.spec.filters![0]!.op).toBe("equals");

    // Whole value (الجيزة) -> stays equals (Z16)
    const wWhole = widenWithInfo({
      spec: { version: 1, filters: [{ column: "city", op: "equals", value: "الجيزة" }] },
      rows,
      profile,
      columns: cols,
    });
    expect(wWhole.spec.filters![0]!.op).toBe("equals");

    // Identifier column (distinct === nonEmpty) -> stays equals (Z14)
    const wId = widenWithInfo({
      spec: { version: 1, filters: [{ column: "id_col", op: "equals", value: "A1" }] },
      rows,
      profile,
      columns: cols,
    });
    expect(wId.spec.filters![0]!.op).toBe("equals");

    // S4 Z13: repeating numeric column with STRING value "5" AND mixed text token on a number-profile column -> both stay equals (never widens number column)
    const wNumStr = widenWithInfo({
      spec: { version: 1, filters: [{ column: "score", op: "equals", value: "5" }] },
      rows,
      profile,
      columns: cols,
    });
    expect(wNumStr.spec.filters![0]!.op).toBe("equals");

    const wNumMixed = widenWithInfo({
      spec: { version: 1, filters: [{ column: "score", op: "equals", value: "5x" }] },
      rows: [
        { score: "5x" },
        { score: "5x بلس" },
        { score: 20 },
        { score: 20 },
      ],
      profile: { ...profile, score: { nonEmpty: 4, distinct: 3, form: "number", p90Len: 6 } },
      columns: cols,
    });
    expect(wNumMixed.spec.filters![0]!.op).toBe("equals");

    // not_equals, profile: null, long text -> stay exact
    expect(
      widenWithInfo({
        spec: { version: 1, filters: [{ column: "city", op: "not_equals", value: "القاهرة" }] },
        rows,
        profile,
        columns: cols,
      }).spec.filters![0]!.op,
    ).toBe("not_equals");
    expect(
      widenWithInfo({
        spec: { version: 1, filters: [{ column: "city", op: "equals", value: "القاهرة" }] },
        rows,
        profile: null,
        columns: cols,
      }).spec.filters![0]!.op,
    ).toBe("equals");
    expect(
      widenWithInfo({
        spec: { version: 1, filters: [{ column: "bio", op: "equals", value: "القاهرة" }] },
        rows,
        profile: { ...profile, bio: { nonEmpty: 4, distinct: 2, form: "text", p90Len: LONG_TEXT_P90_CHARS + 20 } },
        columns: cols,
      }).spec.filters![0]!.op,
    ).toBe("equals");
  });
});

describe("UL2a-2g P4 / T5, T6, T7, T9: ChatHandler flow, download builders parity, and widening disclosure", () => {
  beforeEach(() => {
    clearBriefCacheForTesting();
    clearSavedResultColumnsCacheForTesting();
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("no network"); }));
  });
  afterEach(() => {
    setChatModelForTesting(null);
    clearSavedResultColumnsCacheForTesting();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("T5: handler legacy 5-company flow applies limit=3, sort+limit=2, and limit=100 (honest shortage note)", async () => {
    const w3 = createFlowWorld({
      legacyPayload: FIVE_COMPANIES_LEGACY,
      decide: () => ({ type: "other", file_turn: "shape" }),
      shape: () => ({ kind: "shape", spec: { limit: 3 }, named: [] }),
    });
    const r3 = await w3.ask("أول ٣");
    expect(r3.fileShape?.spec?.limit).toBe(3);
    expect(applySpecToRows(FIVE_COMPANIES_LEGACY.rows, r3.fileShape.spec)).toHaveLength(3);
    expect(r3.contentAr).toContain("أول ٣ نتائج");
    await w3.assertNothingCharged(r3);

    const wSort2 = createFlowWorld({
      legacyPayload: FIVE_COMPANIES_LEGACY,
      decide: () => ({ type: "other", file_turn: "shape" }),
      shape: () => ({ kind: "shape", spec: { sortBy: [{ column: "headcount", direction: "desc" }], limit: 2 }, named: [] }),
    });
    const rSort2 = await wSort2.ask("أعلى ٢ في عدد الموظفين");
    const sortedTop2 = applySpecToRows(FIVE_COMPANIES_LEGACY.rows, rSort2.fileShape.spec);
    expect(sortedTop2.map((r) => r.headcount)).toEqual([80, 50]);
    expect(rSort2.contentAr).toContain("أول نتيجتين بعد الترتيب");
    await wSort2.assertNothingCharged(rSort2);

    const w100 = createFlowWorld({
      legacyPayload: FIVE_COMPANIES_LEGACY,
      decide: () => ({ type: "other", file_turn: "shape" }),
      shape: () => ({ kind: "shape", spec: { sortBy: [{ column: "headcount", direction: "desc" }], limit: 100 }, named: [] }),
    });
    const r100 = await w100.ask("رتب وأول ١٠٠");
    expect(applySpecToRows(FIVE_COMPANIES_LEGACY.rows, r100.fileShape.spec)).toHaveLength(5);
    expect(r100.contentAr).toContain("ملاحظة: طلبت أول ١٠٠ نتيجة، لكن الملف فيه ٥ نتائج فقط، فجهزت لك الملف كله.");
    await w100.assertNothingCharged(r100);
  });

  it("T6: all four download builders agree with applySpecToRows for sort+limit 10 and groupBy+limit 10", async () => {
    const table: DeliveredTable = {
      sheetName: "النتائج",
      sheetCount: 1,
      columns: COLS,
      rows: ROWS_36,
    };
    const legacyPayload = {
      metadata: { title: "نتائج", codebook: COLS.map((c) => ({ field: c.key, titleAr: c.titleAr })) },
      rows: ROWS_36,
    };
    const sortLimitSpec = { version: 1 as const, sortBy: [{ column: "likes", direction: "desc" as const }], limit: 10 } as FileSpec;

    const agentXlsx = await deliveredShapedXlsx(table, sortLimitSpec);
    const wbA = new ExcelJS.Workbook();
    await wbA.xlsx.load(agentXlsx as any);
    expect(wbA.worksheets[0]!.rowCount - 1).toBe(10);

    const agentCsv = (await deliveredShapedCsv(table, sortLimitSpec)).toString("utf8").trim().split(/\r?\n/);
    expect(agentCsv.length - 1).toBe(10);

    const legacyXlsx = await generateShapedExcelReport(legacyPayload, sortLimitSpec);
    const wbL = new ExcelJS.Workbook();
    await wbL.xlsx.load(legacyXlsx as any);
    expect(wbL.worksheets[0]!.rowCount - 1).toBe(10);

    const payloadCsvPdf = shapedPayload(legacyPayload, sortLimitSpec);
    expect(payloadCsvPdf.rows).toHaveLength(10);
    expect(payloadCsvPdf.metadata.rowsCount).toBe(10);

    // groupBy + limit 10: total data rows across all sheets === 10
    const groupLimitSpec = { version: 1 as const, groupBy: { column: "city", mode: "sheets" as const }, limit: 10 } as FileSpec;
    const gAgentWb = new ExcelJS.Workbook();
    await gAgentWb.xlsx.load((await deliveredShapedXlsx(table, groupLimitSpec)) as any);
    const agentTotal = gAgentWb.worksheets.reduce((sum, ws) => sum + (ws.rowCount - 1), 0);
    expect(agentTotal).toBe(10);

    const gLegacyWb = new ExcelJS.Workbook();
    await gLegacyWb.xlsx.load((await generateShapedExcelReport(legacyPayload, groupLimitSpec)) as any);
    const legacyTotal = gLegacyWb.worksheets.reduce((sum, ws) => sum + (ws.rowCount - 1), 0);
    expect(legacyTotal).toBe(10);
  });

  it("T7 (counters): sort-only has no limit key/أول, filter >100 has no limit, and standalone data_request opens mission", async () => {
    const wSort = createFlowWorld({
      legacyPayload: FIVE_COMPANIES_LEGACY,
      decide: () => ({ type: "other", file_turn: "shape" }),
      shape: () => ({ kind: "shape", spec: { sortBy: [{ column: "headcount", direction: "desc" }] }, named: [] }),
    });
    const rSort = await wSort.ask("رتبهم تنازلي");
    expect(rSort.fileShape?.spec?.limit).toBeUndefined();
    expect(rSort.contentAr).not.toContain("أول");

    const wFilter = createFlowWorld({
      legacyPayload: FIVE_COMPANIES_LEGACY,
      decide: () => ({ type: "other", file_turn: "shape" }),
      shape: () => ({ kind: "shape", spec: { filters: [{ column: "headcount", op: "gt", value: 100 }] }, named: [] }),
    });
    const rFilter = await wFilter.ask("عدد الموظفين أكبر من ١٠٠");
    expect(rFilter.fileShape?.spec?.limit).toBeUndefined();

    const wMission = createFlowWorld({
      legacyPayload: FIVE_COMPANIES_LEGACY,
      decide: () => ({ type: "data_request", file_turn: null }),
    });
    const rMission = await wMission.ask("عايز ١٠٠ تعليق من تيك توك عن الذهب");
    expect(rMission.outputType).toBe("agent_mission");
    expect(rMission.fileShape).toBeUndefined();
  });

  it("T9 + S1: model-written equals Cairo widens to contains with disclosure sentence (even on explicit exact phrasing); code-read equals stays exact", async () => {
    for (const msg of ["فلتر على المدينة (القاهرة)", "فلتر المدينة تساوي القاهرة بالضبط"]) {
      const wModel = createFlowWorld({
        legacyPayload: FIVE_COMPANIES_LEGACY,
        decide: () => ({ type: "other", file_turn: "shape" }),
        shape: () => ({ kind: "shape", spec: { filters: [{ column: "المدينة", op: "equals", value: "القاهرة" }] } }),
      });
      const rModel = await wModel.ask(msg);
      expect(rModel.fileShape.spec.filters).toEqual([{ column: "city", op: "contains", value: "القاهرة" }]);
      expect(applySpecToRows(FIVE_COMPANIES_LEGACY.rows, rModel.fileShape.spec)).toHaveLength(3);
      expect(rModel.contentAr).toContain("وشملت التصفية كل القيم التي تبدأ بـ«القاهرة» في «المدينة».");
      expect(checkCustomerText(rModel.contentAr).issues).toEqual([]);
      await wModel.assertNothingCharged(rModel);
    }

    // Z15 counter: code-read explicit equals (0 model calls) stays equals (2 rows) and has no widening disclosure
    const wCode = createFlowWorld({ agentChat: false, legacyPayload: FIVE_COMPANIES_LEGACY });
    const rCode = await wCode.ask("فلتر الملف على المدينة يساوي القاهرة");
    expect(wCode.calls).toHaveLength(0);
    expect(rCode.fileShape.spec.filters).toEqual([{ column: "city", op: "equals", value: "القاهرة" }]);
    expect(applySpecToRows(FIVE_COMPANIES_LEGACY.rows, rCode.fileShape.spec)).toHaveLength(2);
    expect(rCode.contentAr).not.toContain("وشملت التصفية كل القيم التي تبدأ");
    await wCode.assertNothingCharged(rCode);
  });
});

describe("UL2a-2g P1 & prompt pins / T10, T11", () => {
  it("T10 + S2: shapeSystemPrompt & openResultPromptLines contain all required lines cleanly with no provider names", () => {
    const sPrompt = shapeSystemPrompt(COLS, { city: ["القاهرة", "القاهرة، مصر"] });
    const anchor = sPrompt.indexOf("A filter by a name");
    expect(anchor).toBeGreaterThan(-1);
    const limitRule =
      'A "limit" in spec is a whole number N that keeps only the first N rows after the filters and the sort. Write it only when the customer asks for a number of ROWS of this file: the first N, the top N or the N largest by a column (sortBy that column desc plus limit N), the N smallest (asc plus limit N). A number inside a filter (more than 100 likes) is a filter, never a limit; a number of items to collect is not a limit. For "the last N" with no sort column that makes the last rows clear, answer with form 2.';
    const containsRule =
      "When the sample values of a text column hold the customer's word inside longer values (for example a place followed by its country), the customer means all of them: use contains. Keep equals for identifiers, links, numbers, or an explicit request for an exact match.";
    expect(sPrompt).toContain('"limit" (a whole number, see the line about limit)');
    expect(sPrompt).toContain(limitRule);
    expect(sPrompt).toContain(containsRule);
    expect(sPrompt.indexOf(limitRule)).toBeGreaterThan(anchor);
    expect(sPrompt.indexOf(containsRule)).toBeGreaterThan(anchor);
    expect(PROVIDER_NAME_PATTERN.test(sPrompt)).toBe(false);

    const dPrompt = buildSystemPrompt({ balancePoints: 100, open: null, openResult: { columns: TITLES } });
    const A1 = "النتيجة المفتوحة موجودة فعلًا الآن أمام العميل في الصفحة، فلا تقل له أبدًا إنه لا يوجد ملف مفتوح، ولا تعامل رسالة عن هذا الملف على أنها خارج نطاق الخدمة.";
    const A2 =
      "ورسالة قصيرة عن ترتيب الملف أو اتجاه الترتيب أو تصفيته أو تقسيمه أو عدد الصفوف التي يريدها منه تخص هذا الملف المفتوح حتى لو لم تذكر كلمة «الملف» ولا اسم عمود (مثل «اعكس الترتيب» أو «الأكبر فوق» أو «أول ١٥ بس»)، فاكتب file_turn بالقيمة \"shape\". وعدد يصف كم صفًا من هذا الملف يريده (الأول أو الأعلى أو الأكبر) هو \"shape\"، أما عدد يصف كم عنصرًا يجمعه الطلب فهو \"request\".";
    const A3 =
      "وإذا طلب العميل ترتيبًا أو تصفية أو تقسيمًا بعمود ليس بين أعمدة الملف المذكورة أعلاه، فالرسالة ما زالت عن هذا الملف: اكتب file_turn بالقيمة \"shape\"، فالنظام يخبره بأعمدة ملفه الحقيقية ويسأله عن العمود المقصود، إلا إذا طلبت الرسالة جمع بيانات جديدة، فهي data_request.";
    expect(dPrompt).toContain(A1);
    expect(dPrompt).toContain(A2);
    expect(dPrompt).toContain(A3);
    expect(dPrompt).toContain("إلا إذا طلبت الرسالة جمع بيانات جديدة، فهي data_request");
    expect(dPrompt).toContain("ممكن…؟");
    expect(dPrompt).toContain("مثال:");
    expect(dPrompt).toContain("الطلبات المهذبة أو الحوارية");
    expect(PROVIDER_NAME_PATTERN.test(openResultPromptLines(TITLES).join("\n"))).toBe(false);
  });

  const OPEN_REQ: OpenRequest = { id: "m1", state: "plan_ready", requestText: "هات ٥٠ شركة" };
  it.each([
    { label: "(edit, shape)", open: null, answer: { type: "edit_of_open_request", file_turn: "shape" }, wantType: "other", wantTurn: "shape" },
    { label: "(edit, unclear)", open: null, answer: { type: "edit_of_open_request", file_turn: "unclear" }, wantType: "other", wantTurn: "unclear" },
    { label: "(edit, absent)", open: null, answer: { type: "edit_of_open_request" }, wantType: "data_request", wantTurn: "request" },
    { label: "(other, shape)", open: null, answer: { type: "other", file_turn: "shape" }, wantType: "other", wantTurn: "shape" },
    { label: "(service_question, null)", open: null, answer: { type: "service_question", file_turn: null, reply: "ديجر خدمة" }, wantType: "service_question", wantTurn: undefined },
    { label: "(edit, shape) with OPEN plan_ready", open: OPEN_REQ, answer: { type: "edit_of_open_request", file_turn: "shape", refers_to_open_request: true }, wantType: "edit_of_open_request", wantTurn: "shape" },
    { label: "(edit, request) with OPEN plan_ready", open: OPEN_REQ, answer: { type: "edit_of_open_request", file_turn: "request", refers_to_open_request: true }, wantType: "edit_of_open_request", wantTurn: undefined },
  ])("T11 routing grid $label -> type=$wantType, fileTurn=$wantTurn", async ({ open, answer, wantType, wantTurn }) => {
    const d = await decideTurn(
      { message: "رتبهم", balancePoints: 100, open, openResult: { columns: TITLES } },
      (async () => ({ ok: true, text: JSON.stringify({ reason: "t", reply: "", count: null, ...answer }), usage: { inputTokens: 1, outputTokens: 1 } })) as ChatModelCall,
    );
    expect(d.type).toBe(wantType);
    expect(d.fileTurn).toBe(wantTurn);
  });
});

describe("UL2a-2g FIX1 (D-0310 / F1–F5): lift spec.named/closest, Form 1 prompt, Form 2 echoed-digit guard, F4, and D-0309 N1/N2", () => {
  beforeEach(() => {
    clearBriefCacheForTesting();
    clearSavedResultColumnsCacheForTesting();
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("no network"); }));
  });
  afterEach(() => {
    setChatModelForTesting(null);
    clearSavedResultColumnsCacheForTesting();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("F1: lifts named/closest out of spec (top level wins), runs verbatim Giza diag raws through handler, keeps strict for other keys and missing columns", async () => {
    const rawGizaWithValue =
      '{"kind":"shape","spec":{"filters":[{"column":"المدينة","op":"contains","value":"الجيزة"}],"named":[{"said":"الجيزة","column":null,"closest":["المدينة","المقر والنطاق الجغرافي"],"use":"value"}]}}';
    const rawGizaEmptyNamed =
      '{"kind":"shape","spec":{"filters":[{"column":"المدينة","op":"contains","value":"الجيزة"}],"named":[]}}';
    const rawMainTopLevel =
      '{"kind":"shape","spec":{"filters":[{"column":"المدينة","op":"contains","value":"الجيزة"}]},"named":[{"said":"النتائج","column":null,"closest":[],"use":"file"}]}';

    const p1 = parseShapeModelAnswer(rawGizaWithValue, "فلتر على الجيزة");
    expect(p1).toMatchObject({
      type: "shape_file",
      spec: { filters: [{ column: "المدينة", op: "contains", value: "الجيزة" }] },
      named: [{ said: "الجيزة", column: null, use: "value" }],
    });

    const p2 = parseShapeModelAnswer(rawGizaEmptyNamed, "فلتر على الجيزة");
    expect(p2).toMatchObject({
      type: "shape_file",
      spec: { filters: [{ column: "المدينة", op: "contains", value: "الجيزة" }] },
    });

    const pMain = parseShapeModelAnswer(rawMainTopLevel, "فلتر النتائج على الجيزة");
    expect(pMain).toMatchObject({
      type: "shape_file",
      spec: { filters: [{ column: "المدينة", op: "contains", value: "الجيزة" }] },
      named: [{ said: "النتائج", column: null, use: "file" }],
    });

    // UL2a-2h (G2r2 N1): for `named`, both lists are merged (top first); `closest` keeps top-level wins
    const rawBoth =
      '{"kind":"shape","spec":{"filters":[{"column":"المدينة","op":"contains","value":"الجيزة"}],"named":[{"said":"خطأ","column":null}],"closest":["المعرف"]},"named":[],"closest":[]}';
    const pBoth = parseShapeModelAnswer(rawBoth, "خطأ في الجيزة");
    expect(pBoth).toMatchObject({ type: "shape_file", spec: { filters: [{ column: "المدينة", op: "contains", value: "الجيزة" }] } });
    if (pBoth?.type === "shape_file") {
      expect(pBoth.named).toEqual([{ said: "خطأ", column: null }]);
      expect(pBoth.closest).toBeUndefined();
    }
    const rawBothNonEmpty =
      '{"kind":"shape","spec":{"filters":[{"column":"المدينة","op":"contains","value":"الجيزة"}],"named":[{"said":"خطأ","column":null}],"closest":["المعرف"]},"named":[{"said":"المدينة","column":"المدينة","use":"column"}],"closest":["النص"]}';
    const pBothNonEmpty = parseShapeModelAnswer(rawBothNonEmpty, "المدينة خطأ في الجيزة");
    if (pBothNonEmpty?.type === "shape_file") {
      expect(pBothNonEmpty.named).toEqual([
        { said: "المدينة", column: "المدينة", use: "column" },
        { said: "خطأ", column: null },
      ]);
      expect(pBothNonEmpty.closest).toEqual(["النص"]);
    }

    // Counter-case 1: other unknown key in spec still refused by .strict()
    expect(parseShapeModelAnswer('{"kind":"shape","spec":{"filters":[{"column":"المدينة","op":"contains","value":"الجيزة"}],"foo":1}}')).toEqual({
      type: "answer_question",
      answerAr: shapeTurnMod.SHAPE_NOT_UNDERSTOOD_AR,
    });

    // Counter-case 2: spec.named with missing column (use: "column") still triggers missing-column question (L-S path), not dropped
    const rawMissingCol =
      '{"kind":"shape","spec":{"sortBy":[],"named":[{"said":"المشاهدات","column":null,"use":"column"}],"closest":["الإعجابات"]}}';
    const pMissing = parseShapeModelAnswer(rawMissingCol, "رتبهم على المشاهدات");
    expect(pMissing?.type).toBe("shape_file");
    const checkedMissing = validateShapedOutput(pMissing as any, COLS, { customerText: "رتبهم على المشاهدات" });
    expect(checkedMissing?.kind).toBe("answer");
    if (checkedMissing?.kind === "answer") {
      expect(checkedMissing.missing).toContain("المشاهدات");
      expect(checkedMissing.namedProblem).toBe(true);
      expect(checkedMissing.finalContentAr).toContain("الإعجابات");
    }

    // End-to-end handler on FIVE_COMPANIES_LEGACY with verbatim diag raws -> 1 row (Giza), 0 charge
    for (const rawText of [rawGizaWithValue, rawGizaEmptyNamed]) {
      const w = createFlowWorld({
        legacyPayload: FIVE_COMPANIES_LEGACY,
        decide: () => ({ type: "other", file_turn: "shape" }),
        shape: () => JSON.parse(rawText),
      });
      const r = await w.ask("فلتر على الجيزة");
      expect(r.fileShape?.spec?.filters).toEqual([{ column: "city", op: "contains", value: "الجيزة" }]);
      expect(applySpecToRows(FIVE_COMPANIES_LEGACY.rows, r.fileShape.spec)).toHaveLength(1);
      expect(r.contentAr).toContain("تصفية بشرط واحد");
      await w.assertNothingCharged(r);
    }
  });

  it("F2 & F4: shapeSystemPrompt puts named outside spec with explicit rule and includes F4 no-column limit rule", () => {
    const sPrompt = shapeSystemPrompt(COLS);
    expect(sPrompt).toContain('{"kind":"shape","spec":{...},"named":[...]}');
    expect(sPrompt).toContain('"named" and "closest" go next to "spec", never inside it.');
    expect(sPrompt).toContain(
      "When the customer asks for the first or top N and names no column, use Form 1 with a sensible listed column in sortBy plus the limit (the reply already says which column, so the customer can change it); do not ask.",
    );
  });

  it("F3: Form 2 answerAr allows normalized digit runs echoed from customerText, refuses unasked digits and unsafe text", () => {
    const okMsg = "بأي عمود تحب أرتبهم؟ مثلاً: رتبهم حسب النص واديني أول ١٠.";
    expect(parseShapeModelAnswer(JSON.stringify({ kind: "answer", answerAr: okMsg }), "رتبهم واديني أول ١٠")).toEqual({
      type: "answer_question",
      answerAr: okMsg,
    });
    // Cross-script equivalence: customer ASCII "10", answer Arabic-Indic "١٠" -> allowed
    expect(parseShapeModelAnswer(JSON.stringify({ kind: "answer", answerAr: okMsg }), "رتبهم واديني أول 10")).toEqual({
      type: "answer_question",
      answerAr: okMsg,
    });

    // Counter: same customer text, answer with unasked numbers («٥ نقاط», «٢٠») -> refused
    for (const badAnswer of [
      "العملية تحتاج ٥ نقاط إضافية.",
      "بأي عمود تحب أرتب أول ٢٠؟",
      "بأي صفوف تحب أرتب أول ١٠؟",
    ]) {
      expect(parseShapeModelAnswer(JSON.stringify({ kind: "answer", answerAr: badAnswer }), "رتبهم واديني أول ١٠"), badAnswer).toEqual({
        type: "answer_question",
        answerAr: shapeTurnMod.SHAPE_NOT_UNDERSTOOD_AR,
      });
    }

    // Counter: customer text without digits + answer with digit -> refused
    expect(
      parseShapeModelAnswer(JSON.stringify({ kind: "answer", answerAr: okMsg }), "رتبهم من فضلك"),
    ).toEqual({
      type: "answer_question",
      answerAr: shapeTurnMod.SHAPE_NOT_UNDERSTOOD_AR,
    });
    expect(parseShapeModelAnswer(JSON.stringify({ kind: "answer", answerAr: okMsg }))).toEqual({
      type: "answer_question",
      answerAr: shapeTurnMod.SHAPE_NOT_UNDERSTOOD_AR,
    });
  });

  it("F5 N2: widenedFiltersSentenceAr skips toArabicDigits inside quoted value and uses «ما طلبته» when value has Latin letters", () => {
    const rCairo = (shapeFileReply as any)({
      spec: { version: 1, filters: [{ column: "city", op: "contains", value: "Cairo" }] },
      columns: COLS,
      jobId: "j1",
      ignoredNames: [],
      widenedFilters: [{ column: "city", columnTitleAr: "المدينة", value: "Cairo" }],
    });
    expect(rCairo.finalContentAr).toContain("وشملت التصفية كل القيم التي تبدأ بما طلبته في «المدينة».");
    expect(rCairo.finalContentAr).not.toContain("Cairo");
    expect(checkCustomerText(rCairo.finalContentAr).issues).toEqual([]);

    const rA1 = (shapeFileReply as any)({
      spec: { version: 1, filters: [{ column: "code", op: "contains", value: "A1" }] },
      columns: COLS,
      jobId: "j1",
      ignoredNames: [],
      widenedFilters: [{ column: "code", columnTitleAr: "المعرف", value: "A1" }],
    });
    expect(rA1.finalContentAr).toContain("وشملت التصفية كل القيم التي تبدأ بما طلبته في «المعرف».");
    expect(rA1.finalContentAr).not.toContain("A١");
    expect(rA1.finalContentAr).not.toContain("A1");
    expect(checkCustomerText(rA1.finalContentAr).issues).toEqual([]);

    // No toArabicDigits inside quoted Arabic+digit value
    const rQuotedDigit = (shapeFileReply as any)({
      spec: { version: 1, filters: [{ column: "city", op: "contains", value: "القاهرة 1" }] },
      columns: COLS,
      jobId: "j1",
      ignoredNames: [],
      widenedFilters: [{ column: "city", columnTitleAr: "المدينة", value: "القاهرة 1" }],
    });
    expect(rQuotedDigit.finalContentAr).toContain("كل القيم التي تبدأ بـ«القاهرة 1» في «المدينة»");
  });

  it("F5 N1: repeating long-text column with prefix-matching values does NOT widen (pins p90Len guard)", () => {
    const widenWithInfo = (shapeTurnMod as any).applyWidenedTextFilters as (input: {
      spec: FileSpec;
      rows: Array<Record<string, any>>;
      profile: Record<string, ColumnProfileEntry> | null;
      columns: DatasetColumn[];
    }) => { spec: FileSpec; widened: Array<{ column: string; columnTitleAr: string; value: string }> };

    const cols: DatasetColumn[] = [{ key: "bio", titleAr: "الوصف" }];
    const rows = [
      { bio: "القاهرة " + "ط".repeat(95) },
      { bio: "القاهرة الكبرى " + "ط".repeat(95) },
      { bio: "الجيزة " + "ط".repeat(95) },
      { bio: "الجيزة " + "ط".repeat(95) },
    ];
    const profile: Record<string, ColumnProfileEntry> = {
      bio: { nonEmpty: 4, distinct: 3, form: "text", p90Len: LONG_TEXT_P90_CHARS + 20 },
    };
    const res = widenWithInfo({
      spec: { version: 1, filters: [{ column: "bio", op: "equals", value: "القاهرة" }] },
      rows,
      profile,
      columns: cols,
    });
    expect(res.spec.filters![0]!.op).toBe("equals");
    expect(res.widened).toEqual([]);
  });
});

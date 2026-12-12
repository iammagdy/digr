import { SUMMARY_SHEET_AR } from "../src/lib/modelPlanner/missionWorkbook";
import { createHash } from "node:crypto";
import ExcelJS from "exceljs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatHandler } from "../src/functions/shared/chatHandler";
import { clearBriefCacheForTesting } from "../src/functions/shared/briefManager";
import { setChatModelForTesting, type ChatModelCall, type ChatModelInput } from "../src/lib/agentMission/chatModel";
import { AGENT_BUCKET } from "../src/lib/agentMission/constants";
import { clearSavedResultColumnsCacheForTesting } from "../src/lib/server/savedResultColumns";
import { buildSystemPrompt, decideTurn, openResultPromptLines, type OpenRequest } from "../src/lib/agentMission/conversationModel";
import { checkCustomerText } from "../src/lib/agentMission/text";
import {
  deterministicShapeSpec,
  resolveShapeAnswer,
  type DatasetColumn,
  type FileSpec,
  type PendingShapeSpec,
} from "../src/lib/fileSpec";
import { PROVIDER_NAME_PATTERN } from "../src/lib/publicCapabilityIds";
import { columnProfile } from "../src/lib/server/resultTable";
import * as shapeTurnMod from "../src/lib/shapeTurn";
import {
  SHEET_SENTENCE_AR,
  applyWidenedTextFilters,
  columnsCountAr,
  dropUnrequestedColumns,
  fileFactsAnswerAr,
  numberNextToForeignWord,
  parseShapeModelAnswer,
  pruneEmptySpecFields,
  routeFileTurn,
  runShapeModel,
  shapePendingFromPlan,
  shapeSystemPrompt,
  validateShapedOutput,
} from "../src/lib/shapeTurn";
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

async function makeWorkbook(sheets: Array<{ name: string; rows: Array<Array<string | number>> }>): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.addWorksheet(SUMMARY_SHEET_AR);
  for (const s of sheets) {
    const ws = wb.addWorksheet(s.name);
    for (const r of s.rows) ws.addRow(r);
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}

let worldSeq = 0;
function createFlowWorld(opts: {
  agentChat?: boolean;
  legacyPayload?: Record<string, any> | null;
  workbookBytes?: Buffer | null;
  decide?: (input: ChatModelInput) => Record<string, unknown> | "fail";
  shape?: (input: ChatModelInput) => Record<string, unknown> | "fail";
  extraMessages?: (ids: { conversationId: string; userId: string }) => any[];
}) {
  const seq = ++worldSeq;
  const conversationId = `conv_2h_${seq}`;
  const userId = `user_2h_${seq}`;
  const missionId = `msn_2h_${seq}_12345678`;
  const jobId = `job_2h_${seq}_12345678`;
  const quoteId = `q_2h_${seq}`;
  const hasDelivered = Boolean(opts.legacyPayload || opts.workbookBytes);
  const isAgent = Boolean(opts.workbookBytes);
  const messages: any[] = hasDelivered
    ? [
        { id: "msg_user_0", conversation_id: conversationId, user_id: userId, role: "user", created_at: "2026-11-28T10:00:00Z", content_ar: "طلب سابق", content: "طلب سابق" },
        {
          id: "msg_card_0",
          conversation_id: conversationId,
          user_id: userId,
          role: "assistant",
          created_at: "2026-11-28T10:05:00Z",
          content_ar: "تم التسليم",
          content: "تم التسليم",
          ...(isAgent ? { plan: { agentMissionId: missionId } } : { request_quote_id: quoteId, quote: { quoteId } }),
        },
      ]
    : [];
  messages.push(...(opts.extraMessages ? opts.extraMessages({ conversationId, userId }) : []));
  const legacyJobId = isAgent ? jobId : `job_quote_${createHash("md5").update(quoteId).digest("hex")}`;
  const jobs = hasDelivered
    ? [
        {
          id: legacyJobId,
          user_id: userId,
          conversation_id: conversationId,
          endpoint_id: isAgent ? "agent-mission" : "icypeas.companies.search",
          platform: isAgent ? undefined : "companies",
          status: "completed",
          charged_credits: 10,
          delivered_units: 5,
          created_at: "2026-11-28T10:06:00Z",
        },
      ]
    : [];
  const missions = isAgent
    ? [
        {
          id: missionId,
          user_id: userId,
          job_id: legacyJobId,
          files: [{ name: "result.xlsx", path: "result/result.xlsx", kind: "xlsx" }],
          delivered_units: 5,
        },
      ]
    : [];
  const storageFiles: Record<string, Buffer | string> = {};
  if (opts.legacyPayload) storageFiles[`results/${userId}/${legacyJobId}/data.json`] = JSON.stringify(opts.legacyPayload);
  if (opts.workbookBytes) storageFiles[`${AGENT_BUCKET}/${missionId}/result/result.xlsx`] = opts.workbookBytes;

  const tables: Record<string, any[]> = {
    conversations: [{ id: conversationId, $id: conversationId, user_id: userId, userId, title: "x", status: "active", totalTokens: 0 }],
    profiles: [{ id: userId, email: "a@example.com" }],
    credit_ledger: [{ user_id: userId, delta: 5000 }],
    messages,
    missions,
    jobs,
    plans_quotes: [],
    job_events: [],
    llm_usage: [],
    notes: [],
  };

  const updates: Array<{ t: string; patch: any }> = [];
  const supabase = fakeSupabase({ tables });
  const db: any = {
    ...createChatDb(),
    from: (t: string) => {
      const b = supabase.from(t);
      b.update = (patch: any) => {
        updates.push({ t, patch });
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
              size: Buffer.isBuffer(f) ? f.length : Buffer.byteLength(String(f), "utf8"),
              text: async () => (Buffer.isBuffer(f) ? f.toString("utf8") : String(f)),
              arrayBuffer: async () =>
                Buffer.isBuffer(f)
                  ? f.buffer.slice(f.byteOffset, f.byteOffset + f.byteLength)
                  : Buffer.from(String(f)).buffer,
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
    expect(mRows ?? []).toHaveLength(isAgent ? 1 : 0);
    expect(jRows ?? []).toHaveLength(hasDelivered ? 1 : 0);
    expect(qRows ?? []).toHaveLength(0);
    expect(JSON.stringify(tables.credit_ledger)).toBe(ledgerBefore);
  };

  return { ask, calls, assertNothingCharged, supabase, updates };
}

const LEGACY = {
  metadata: { entityType: "companies", title: "شركات" },
  rows: ROWS_36.map((r) => ({ company_name: r.text, city: r.city, likes_count: r.likes, code: r.code })),
};
afterEach(() => {
  clearBriefCacheForTesting();
  clearSavedResultColumnsCacheForTesting();
  setChatModelForTesting(null as any);
  vi.restoreAllMocks();
});
const answerCard = (questionId: string, value: string) => JSON.stringify({ type: "clarification_answers", answers: [{ questionId, value }] });

describe("UL2a-2h item 1a: the code reader never glues the rest of a sentence into a column name", () => {
  it.each([
    ["رتب حسب النص أول ١٠", null],
    ["رتب حسب الإعجابات أول ٥", null],
    ["رتب حسب المشاهدات أول ١٠", null],
    ["رتب حسب النص الأحدث", null],
    ["سيب الأعمدة النص أول ١٠", null],
    ["فلتر على الإعجابات الأكثر يساوي ١٠٠", null],
  ])("T1a reads %s as «not mine» (the model reads it)", (text, want) => {
    expect(deterministicShapeSpec(text, COLS)).toBe(want);
  });

  it.each([
    ["رتب حسب المشاهدات", { version: 1, sortBy: [{ column: "المشاهدات", direction: "asc" }] }],
    ["رتب النتائج حسب المدينة", { version: 1, sortBy: [{ column: "city", direction: "asc" }] }],
    ["رتب حسب الإعجابات تنازلي", { version: 1, sortBy: [{ column: "likes", direction: "desc" }] }],
    ["سيب الأعمدة النص والمدينة", { version: 1, columns: ["text", "city"] }],
    ["فلتر على المدينة يساوي القاهرة", { version: 1, filters: [{ column: "city", op: "equals", value: "القاهرة" }] }],
    ["فلتر على الإعجابات أكبر من ١٠٠", { version: 1, filters: [{ column: "likes", op: "gt", value: 100 }] }],
    ["فلتر على المشاهدات يساوي ١٠٠", { version: 1, filters: [{ column: "المشاهدات", op: "equals", value: "١٠٠" }] }],
  ])("T1b counter: %s is still read by code", (text, want) => {
    expect(deterministicShapeSpec(text, COLS)).toEqual(want);
  });

  it("T1b counter: a real two-word title is a whole name; a title followed by more words is not", () => {
    const cols2: DatasetColumn[] = [{ key: "company_name", titleAr: "اسم الشركة" }, ...COLS];
    expect(deterministicShapeSpec("رتب النتائج حسب اسم الشركة", cols2)).toEqual({ version: 1, sortBy: [{ column: "company_name", direction: "asc" }] });
    expect(deterministicShapeSpec("رتب حسب اسم الشركة الأحدث", cols2)).toBeNull();
  });

  it("T1c (handler): «رتب حسب المدينة أول ١٠» (the same shape as «رتب حسب النص أول ١٠») reaches the shaping model (not the column card) and gives the sort AND the limit; the missing-column sentence still gets its card", async () => {
    const w = createFlowWorld({
      legacyPayload: LEGACY,
      decide: () => ({ file_turn: "shape", type: "other" }),
      shape: () => ({ kind: "shape", spec: { sortBy: [{ column: "المدينة", direction: "asc" }], limit: 10 }, named: [{ said: "المدينة", column: "المدينة", use: "column" }] }),
    });
    const r = await w.ask("رتب حسب المدينة أول ١٠");
    expect(w.calls.filter((c) => c.system.includes(SHAPING_MARK))).toHaveLength(1);
    expect(r.fileShape?.spec).toMatchObject({ sortBy: [{ direction: "asc" }], limit: 10 });
    expect(r.contentAr).toContain("أول ١٠ نتائج");
    const miss = createFlowWorld({ legacyPayload: LEGACY, decide: () => ({ file_turn: "shape", type: "other" }) });
    const rm = await miss.ask("رتب حسب المشاهدات");
    expect(miss.calls.filter((c) => c.system.includes(SHAPING_MARK))).toHaveLength(0);
    expect(rm.clarificationItems?.[0]?.id).toBe("shape_sort_asc_required");
  });
});

describe("UL2a-2h item 1b: the card answer completes the model's own spec", () => {
  const pending: PendingShapeSpec = {
    questionId: "shape_sort_desc_required",
    spec: { version: 1, sortBy: [{ column: "المشاهدات", direction: "desc" }], filters: [{ column: "city", op: "contains", value: "القاهرة" }], limit: 10 },
    replace: "المشاهدات",
  };

  it("T2a: the chosen column replaces ONLY the unknown one; limit, filter and direction stay", () => {
    const r = resolveShapeAnswer({ questionId: "shape_sort_desc_required", value: "الإعجابات", columns: COLS, pending });
    expect(r).toEqual({
      ok: true,
      spec: { version: 1, sortBy: [{ column: "likes", direction: "desc" }], filters: [{ column: "city", op: "contains", value: "القاهرة" }], limit: 10 },
      ignored: [],
    });
  });

  it("T2b counter: no pending, another question id, or a column the pending step never used → today's answer (column alone)", () => {
    expect(resolveShapeAnswer({ questionId: "shape_sort_desc_required", value: "الإعجابات", columns: COLS })).toMatchObject({ ok: true, spec: { sortBy: [{ column: "likes", direction: "desc" }] } });
    const r1: any = resolveShapeAnswer({ questionId: "shape_sort_desc_required", value: "الإعجابات", columns: COLS });
    expect(r1.spec.limit).toBeUndefined();
    const r2: any = resolveShapeAnswer({ questionId: "shape_sort_asc_required", value: "الإعجابات", columns: COLS, pending });
    expect(r2.spec.limit).toBeUndefined();
    const r3: any = resolveShapeAnswer({ questionId: "shape_sort_desc_required", value: "الإعجابات", columns: COLS, pending: { ...pending, replace: "غيره" } });
    expect(r3.spec.limit).toBeUndefined();
  });

  it("T2c: shapePendingFromPlan accepts a well-formed value only", () => {
    expect(shapePendingFromPlan({ shapePending: pending })).toEqual(pending);
    for (const bad of [
      null,
      {},
      { shapePending: { ...pending, questionId: "shape_choice_required" } },
      { shapePending: { ...pending, spec: { foo: 1 } } },
      { shapePending: { ...pending, replace: "" } },
      { shapePending: "x" },
    ]) {
      expect(shapePendingFromPlan(bad)).toBeNull();
    }
  });

  it("T2d (handler, both halves): a model spec with an unknown sort column and a limit is asked as ONE card that is stored with the spec; the answer gives the sort AND the limit, 10 results, 0 charge", async () => {
    const asked = createFlowWorld({
      legacyPayload: LEGACY,
      decide: () => ({ file_turn: "shape", type: "other" }),
      shape: () => ({ kind: "shape", spec: { sortBy: [{ column: "المشاهدات", direction: "desc" }], limit: 10 }, named: [] }),
    });
    const r1 = await asked.ask("رتبهم حسب المشاهدات واديني أول ١٠");
    const card = r1.clarificationItems?.[0];
    expect(card?.id).toBe("shape_sort_desc_required");
    const stored = asked.updates.find((u) => u.t === "messages" && u.patch?.plan?.shapePending);
    expect(stored?.patch.plan.shapePending).toMatchObject({ questionId: "shape_sort_desc_required", replace: "المشاهدات", spec: { limit: 10 } });
    await asked.assertNothingCharged(r1);
    const answering = createFlowWorld({
      legacyPayload: LEGACY,
      extraMessages: (ids) => [
        { id: "msg_q", conversation_id: ids.conversationId, user_id: ids.userId, role: "assistant", created_at: "2026-11-28T10:10:00Z", content_ar: "سؤال", content: "سؤال", plan: stored!.patch.plan },
      ],
    });
    const r2 = await answering.ask(answerCard("shape_sort_desc_required", "عدد الإعجابات"));
    expect(r2.fileShape?.spec).toMatchObject({ sortBy: [{ direction: "desc" }], limit: 10 });
    expect(r2.contentAr).toContain("أول ١٠ نتائج");
    expect(answering.calls.filter((c) => c.system.includes(SHAPING_MARK))).toHaveLength(0);
    await answering.assertNothingCharged(r2);
  });

  it("S2(a) / M1: older assistant row with shapePending + NEWER plain assistant row → card answer has NO limit (only latest assistant row is read)", async () => {
    const stalePending: PendingShapeSpec = {
      questionId: "shape_sort_desc_required",
      spec: { version: 1, sortBy: [{ column: "المشاهدات", direction: "desc" }], limit: 10 },
      replace: "المشاهدات",
    };
    const w = createFlowWorld({
      legacyPayload: LEGACY,
      extraMessages: (ids) => [
        { id: "msg_q_old", conversation_id: ids.conversationId, user_id: ids.userId, role: "assistant", created_at: "2026-11-28T10:10:00Z", content_ar: "سؤال قديم", content: "سؤال قديم", plan: { shapePending: stalePending } },
        { id: "msg_newer_plain", conversation_id: ids.conversationId, user_id: ids.userId, role: "assistant", created_at: "2026-11-28T10:12:00Z", content_ar: "رد أحدث", content: "رد أحدث", plan: null },
      ],
    });
    const r = await w.ask(answerCard("shape_sort_desc_required", "عدد الإعجابات"));
    expect(r.fileShape?.spec?.sortBy).toEqual([{ column: "likes_count", direction: "desc" }]);
    expect(r.fileShape?.spec?.limit).toBeUndefined();
    await w.assertNothingCharged(r);
  });
});

describe("UL2a-2h item 2: a question about the open file is answered from the file, the number counted by code", () => {
  it("T3a: file_turn «ask» → the count and the columns come from the file; the model's own number and the price answer are never shown; no shaping call; 0 charge", async () => {
    const w = createFlowWorld({ legacyPayload: LEGACY, decide: () => ({ type: "service_question", file_turn: "ask", reply: "الملف فيه ٤٠٠ نتيجة" }) });
    const r = await w.ask("الملف فيه كام نتيجة؟");
    expect(r.outputType).toBe("answer_question");
    expect(r.contentAr).toContain("ملفك فيه ٣٦ نتيجة");
    expect(r.contentAr).not.toContain("٤٠٠");
    expect(r.contentAr).not.toContain("قيمة النقطة");
    expect(checkCustomerText(r.contentAr).issues).toEqual([]);
    expect(w.calls.filter((c) => c.system.includes(SHAPING_MARK))).toHaveLength(0);
    expect(w.calls).toHaveLength(1);
    await w.assertNothingCharged(r);
  });

  it("T3b counters & S4: price/account keep their answers; «ask» with open request ignored; prompt omits «ask» when open plan exists and includes it when none exists", async () => {
    const price = createFlowWorld({ legacyPayload: LEGACY, decide: () => ({ type: "service_question", file_turn: null, reply: "" }) });
    expect((await price.ask("النقطة بكام؟")).contentAr).toContain("قيمة النقطة");
    const acct = createFlowWorld({ legacyPayload: LEGACY, decide: () => ({ type: "account_question", file_turn: null, account_topic: "topup" }) });
    expect((await acct.ask("رصيدي كام؟")).contentAr).not.toContain("ملفك فيه");
    const open: OpenRequest = { id: "msn_1", state: "plan_ready", requestText: "طلب" };
    const d = await decideTurn(
      { message: "الخطة فيها كام شركة؟", balancePoints: 100, open, openResult: { columns: TITLES } },
      (async () => jsonRes({ type: "open_request_question", reason: "t", reply: "", count: null, file_turn: "ask" })) as ChatModelCall,
    );
    expect(d.fileTurn).toBeUndefined();
    const promptWithOpen = buildSystemPrompt({ balancePoints: 100, open, openResult: { columns: TITLES } });
    const promptWithoutOpen = buildSystemPrompt({ balancePoints: 100, open: null, openResult: { columns: TITLES } });
    expect(promptWithOpen).not.toContain('file_turn بالقيمة "ask"');
    expect(promptWithoutOpen).toContain('file_turn بالقيمة "ask"');
    const lim = createFlowWorld({
      legacyPayload: LEGACY,
      decide: () => ({ type: "other", file_turn: "shape" }),
      shape: () => ({ kind: "shape", spec: { limit: 3 }, named: [] }),
    });
    const rl = await lim.ask("أول ٣");
    expect(rl.fileShape?.spec).toMatchObject({ limit: 3 });
  });

  it("T3c: the model's prompt lines for «ask» exist, name no number and no provider", () => {
    const lines = openResultPromptLines(TITLES).join("\n");
    expect(lines).toContain('file_turn بالقيمة "ask"');
    expect(PROVIDER_NAME_PATTERN.test(lines)).toBe(false);
  });

  it("T3d + S2(d) + S5: fileFactsAnswerAr counts by code, passes checkCustomerText, includes multi-sheet note (M22), and says «الملف الأصلي فيه» after a custom file", async () => {
    for (const n of [1, 2, 8, 36]) {
      const a = fileFactsAnswerAr({ table: { rows: Array.from({ length: n }, () => ({})), sheet: null }, columns: COLS });
      expect(a).toContain(`ملفك فيه ${(shapeTurnMod as any).resultsCountAr(n)}`);
      expect(checkCustomerText(a).issues).toEqual([]);
    }
    expect([1, 2, 5, 11].map(columnsCountAr)).toEqual(["عمود واحد", "عمودان", "٥ أعمدة", "١١ عمودًا"]);
    const none = fileFactsAnswerAr({ table: null, columns: COLS });
    expect(none).toContain("لا أستطيع عدّ النتائج");
    expect(none).not.toMatch(/[٠-٩]+ نتيج/);
    expect(routeFileTurn({ readerSaysShaping: false, decision: { source: "model", fileTurn: "ask" } })).toEqual({ shaping: true, unclear: false, ask: true, by: "model" });

    // S2(d) / M22: multi-sheet file carries SHEET_SENTENCE_AR
    const multi = fileFactsAnswerAr({ table: { rows: [{}, {}], sheet: { name: "النتائج", count: 3 } }, columns: COLS });
    expect(multi).toContain(SHEET_SENTENCE_AR("النتائج", 3));
    expect(checkCustomerText(multi).issues).toEqual([]);

    // S5: customBuilt unit & handler with earlier assistant row carrying plan.fileShape
    const origUnit = fileFactsAnswerAr({ table: { rows: [{}, {}], sheet: null }, columns: COLS, customBuilt: true });
    expect(origUnit.startsWith("الملف الأصلي فيه ")).toBe(true);
    expect(checkCustomerText(origUnit).issues).toEqual([]);
    const wCustom = createFlowWorld({
      legacyPayload: LEGACY,
      decide: () => ({ type: "service_question", file_turn: "ask", reply: "" }),
      extraMessages: (ids) => [
        {
          id: "msg_custom_1",
          conversation_id: ids.conversationId,
          user_id: ids.userId,
          role: "assistant",
          created_at: "2026-11-28T10:10:00Z",
          content_ar: "جهزت لك الملف",
          content: "جهزت لك الملف",
          plan: { fileShape: { spec: { version: 1, limit: 3 }, jobId: "j_prev" } },
        },
      ],
    });
    const rCustom = await wCustom.ask("الملف فيه كام نتيجة؟");
    expect(rCustom.contentAr.startsWith("الملف الأصلي فيه ٣٦ نتيجة")).toBe(true);
    expect(checkCustomerText(rCustom.contentAr).issues).toEqual([]);
    await wCustom.assertNothingCharged(rCustom);
  });
});

describe("UL2a-2h item 3: reply quality on the file", () => {
  it("T4a (3b + S10 + S1): unrequested columns dropped; customer-named columns (single, multi-word, joined prefix) kept; empty lists pruned", () => {
    const five = { version: 1, columns: ["text", "city", "likes"], limit: 3 };
    expect(dropUnrequestedColumns({ spec: five, named: [], columns: COLS, customerText: "أول ٣" })).toEqual({ spec: { version: 1, limit: 3 }, dropped: true });
    expect(dropUnrequestedColumns({ spec: five, named: [], columns: COLS, customerText: "خلي بس النص والمدينة أول ٣" }).dropped).toBe(false);
    expect(dropUnrequestedColumns({ spec: five, named: [{ said: "الكلام", column: "النص", use: "column" }], columns: COLS, customerText: "خلي الكلام أول ٣" }).dropped).toBe(false);
    expect(dropUnrequestedColumns({ spec: { version: 1, columns: ["text", "city", "likes", "code"] }, named: [], columns: COLS, customerText: "النص والمدينة" }).dropped).toBe(true);
    expect(dropUnrequestedColumns({ spec: { version: 1, columns: ["المشاهدات"], limit: 3 }, named: [], columns: COLS, customerText: "أول ٣" }).dropped).toBe(false);
    const cols2: DatasetColumn[] = [{ key: "company_name", titleAr: "اسم الشركة" }, ...COLS];
    // T4a-multi: «اسم الشركة» in text WITHOUT named -> kept
    expect(dropUnrequestedColumns({ spec: { version: 1, columns: ["company_name", "city"] }, named: [], columns: cols2, customerText: "خلي بس اسم الشركة والمدينة" }).dropped).toBe(false);
    expect(dropUnrequestedColumns({ spec: { version: 1, columns: ["company_name", "city"] }, named: [], columns: cols2, customerText: "خلي اسم الشركة بس" }).dropped).toBe(false);
    expect(dropUnrequestedColumns({ spec: { version: 1, columns: ["company_name", "city"] }, named: [], columns: cols2, customerText: "احتفظ باسم الشركة والنص" }).dropped).toBe(false);
    // S1: joined prefix («بالمدينة والنص», «اسم والمدينة») with named: [] -> kept
    expect(dropUnrequestedColumns({ spec: { version: 1, columns: ["city", "text"] }, named: [], columns: COLS, customerText: "احتفظ بالمدينة والنص" }).dropped).toBe(false);
    expect(dropUnrequestedColumns({ spec: { version: 1, columns: ["company_name", "city"] }, named: [], columns: cols2, customerText: "سيب الاعمدة اسم والمدينة" }).dropped).toBe(false);
    // Counter: partial word «اسم» for «اسم الشركة» -> dropped
    expect(dropUnrequestedColumns({ spec: { version: 1, columns: ["company_name", "city"] }, named: [], columns: cols2, customerText: "أول ٣ في اسم" }).dropped).toBe(true);
    expect(pruneEmptySpecFields({ columns: [], filters: [], sortBy: [{ column: "text", direction: "asc" }], limit: 3 })).toEqual({ sortBy: [{ column: "text", direction: "asc" }], limit: 3 });
  });

  it("T4b (3b + S1, handler): «أول ٣» keeps all columns; «احتفظ بالمدينة والنص أول ٣» with named [] keeps the 2 columns + limit 3", async () => {
    const w1 = createFlowWorld({
      legacyPayload: LEGACY,
      decide: () => ({ file_turn: "shape", type: "other" }),
      shape: () => ({ kind: "shape", spec: { columns: ["اسم الشركة", "المدينة", "عدد الإعجابات"], limit: 3 }, named: [] }),
    });
    const r1 = await w1.ask("أول ٣");
    expect(r1.fileShape?.spec).toEqual({ version: 1, limit: 3 });
    expect(r1.contentAr).not.toContain("الأعمدة المختارة");

    const w2 = createFlowWorld({
      legacyPayload: LEGACY,
      decide: () => ({ file_turn: "shape", type: "other" }),
      shape: () => ({
        kind: "shape",
        spec: { columns: ["اسم الشركة", "المدينة"], limit: 3 },
        named: [{ said: "اسم الشركة", column: "اسم الشركة", use: "column" }, { said: "المدينة", column: "المدينة", use: "column" }],
      }),
    });
    const r2 = await w2.ask("خلي بس اسم الشركة والمدينة أول ٣");
    expect(r2.fileShape?.spec).toMatchObject({ columns: expect.any(Array), limit: 3 });
    expect((r2.fileShape?.spec as any).columns).toHaveLength(2);

    // S1 handler case: «احتفظ بالمدينة والنص أول ٣» with model columns [city, text] + named [] -> 2 columns + limit 3
    const wbS1 = await makeWorkbook([
      {
        name: "المنشورات",
        rows: [
          ["النص", "المدينة", "الإعجابات", "المعرف"],
          ...ROWS_36.slice(0, 6).map((r) => [r.text, r.city, r.likes, r.code]),
        ],
      },
    ]);
    const wS1 = createFlowWorld({
      workbookBytes: wbS1,
      decide: () => ({ file_turn: "shape", type: "other" }),
      shape: () => ({ kind: "shape", spec: { columns: ["المدينة", "النص"], limit: 3 }, named: [] }),
    });
    const rS1 = await wS1.ask("احتفظ بالمدينة والنص أول ٣");
    expect(rS1.fileShape?.spec).toMatchObject({ limit: 3 });
    expect((rS1.fileShape?.spec as any).columns).toHaveLength(2);
    await wS1.assertNothingCharged(rS1);
  });

  it("T5 (3c + S6 + S2(b)): repeated number allowed with customer/product/one-letter-prefixed neighbour; foreign before/after neighbours refused", () => {
    const shown = (answer: string, customer: string) => (parseShapeModelAnswer(JSON.stringify({ kind: "answer", answerAr: answer }), customer) as any).answerAr === answer;
    expect(shown("بأي عمود تبغى؟ مثلا: رتبهم حسب النص واديني أول ١٠.", "رتبهم واديني أول ١٠")).toBe(true);
    expect(shown("تقصد أول ١٠ نتائج؟", "أول ١٠")).toBe(true);
    expect(shown("بأي عمود تريد الترتيب لأول ١٠؟", "رتبهم أول ١٠")).toBe(true); // S6
    expect(shown("بأي عمود تريد؟ ٥٠ نقطة", "٥٠")).toBe(false);
    expect(shown("بأي عمود تريد؟ ٥٠ جنيه", "٥٠")).toBe(false);
    expect(shown("تريد أول ١٠ شركات؟", "أول ١٠")).toBe(false);
    expect(shown("السعر ٥٠ يا فندم", "٥٠")).toBe(false); // S2(b)
    expect(shown("السعر ٥٠؟", "٥٠")).toBe(false); // S2(b) / M12 before-only neighbour
    expect(numberNextToForeignWord("أول ١٠", "رتب أول ١٠")).toBe(false);
    expect(shown("بأي عمود؟ أول ١٠", "أول 010")).toBe(true);
  });

  it("T6 (3a + S2(c)): retry once only on Form 2 with a named column; cant/not-understood takes 1 call with no retry", async () => {
    const answerQ = JSON.stringify({ kind: "answer", answerAr: "بأي عمود تريد الترتيب؟" });
    const cantA = JSON.stringify({ kind: "cant" });
    const badJson = "not json";
    const shapeA = JSON.stringify({ kind: "shape", spec: { sortBy: [{ column: "النص", direction: "desc" }] }, named: [{ said: "النص", column: "النص", use: "column" }] });
    const seen: string[] = [];
    const model = (replies: string[]) =>
      (async (input: ChatModelInput) => {
        seen.push(input.system);
        return { ok: true as const, text: replies[Math.min(seen.length - 1, replies.length - 1)]!, usage: { inputTokens: 100, outputTokens: 10 } };
      }) as ChatModelCall;

    const run = await runShapeModel({ text: "رتب على حسب النص من الآخر للأول", columns: COLS, model: model([answerQ, shapeA]) });
    expect(run.output.type).toBe("shape_file");
    expect(run.retried).toBe(true);
    expect(run.inputTokens).toBe(200);
    expect(seen).toHaveLength(2);
    expect(seen[1]).toContain("«النص»");
    expect(seen[0]).not.toContain("Note: the customer's text names these columns");

    seen.length = 0;
    const again = await runShapeModel({ text: "رتب على حسب النص", columns: COLS, model: model([answerQ, answerQ]) });
    expect(again.output).toEqual({ type: "answer_question", answerAr: "بأي عمود تريد الترتيب؟" });
    expect(seen).toHaveLength(2);

    seen.length = 0;
    const none = await runShapeModel({ text: "رتبهم زي ما تحب", columns: COLS, model: model([answerQ]) });
    expect(none.output.type).toBe("answer_question");
    expect(none.retried).toBeUndefined();
    expect(seen).toHaveLength(1);

    // S2(c) / M15: cant or unusable code-level «not understood» with a named column -> 1 call, no retry
    seen.length = 0;
    const cantRun = await runShapeModel({ text: "رتب على حسب النص", columns: COLS, model: model([cantA]) });
    expect(cantRun.output.type).toBe("answer_question");
    expect(cantRun.retried).toBeUndefined();
    expect(seen).toHaveLength(1);

    seen.length = 0;
    const badRun = await runShapeModel({ text: "رتب على حسب النص", columns: COLS, model: model([badJson]) });
    expect(badRun.output.type).toBe("answer_question");
    expect(badRun.retried).toBeUndefined();
    expect(seen).toHaveLength(1);
  });

  it("T7: the shaping prompt carries the new lines and keeps the old dialect and named lines; no provider name", () => {
    const p = shapeSystemPrompt(COLS);
    expect(p).toContain("never ask which column");
    expect(p).toContain('"exact": true');
    expect(p).toContain("never in a dialect the customer did not write in");
    expect(p).toContain("another dialect than the customer's is never acceptable");
    expect(p).toContain('"named" and "closest" go next to "spec", never inside it.');
    expect(PROVIDER_NAME_PATTERN.test(p)).toBe(false);
  });
});

describe("UL2a-2h item 4: the widening net respects an exact request and keeps code columns exact", () => {
  const rows = [
    ...Array.from({ length: 3 }, () => ({ city: "القاهرة", ref: "A1" })),
    ...Array.from({ length: 3 }, () => ({ city: "القاهرة الجديدة", ref: "A10" })),
    ...Array.from({ length: 2 }, () => ({ city: "الجيزة", ref: "A1" })),
  ];
  const cols: DatasetColumn[] = [{ key: "city", titleAr: "المدينة" }, { key: "ref", titleAr: "المرجع" }];
  const profile = columnProfile({ columns: cols, rows });
  const eq = (column: string, value: string) => ({ version: 1, filters: [{ column, op: "equals", value }] }) as FileSpec;

  it("T8a: a place widens (counter) unless the model marked an exact request", () => {
    expect(applyWidenedTextFilters({ spec: eq("city", "القاهرة"), rows, profile, columns: cols }).widened).toHaveLength(1);
    expect(applyWidenedTextFilters({ spec: eq("city", "القاهرة"), rows, profile, columns: cols, exact: true })).toEqual({ spec: eq("city", "القاهرة"), widened: [] });
    expect(applyWidenedTextFilters({ spec: eq("city", "القاهرة"), rows, profile, columns: cols, exact: false }).widened).toHaveLength(1);
  });

  it("T8b: a column of codes stays exact (read from its cells), a place column still widens", () => {
    expect(applyWidenedTextFilters({ spec: eq("ref", "A1"), rows, profile, columns: cols })).toEqual({ spec: eq("ref", "A1"), widened: [] });
    expect((shapeTurnMod as any).isCodeLikeColumn(rows, "ref")).toBe(true);
    expect((shapeTurnMod as any).isCodeLikeColumn(rows, "city")).toBe(false);
  });

  it("T8c: the model's «exact» is read at the top and lifted out of spec; absent or false means not exact", () => {
    const top = parseShapeModelAnswer(JSON.stringify({ kind: "shape", spec: { filters: [{ column: "المدينة", op: "equals", value: "القاهرة" }] }, named: [], exact: true }), "فلتر المدينة القاهرة بالضبط") as any;
    expect(top.exact).toBe(true);
    const inside = parseShapeModelAnswer(JSON.stringify({ kind: "shape", spec: { filters: [{ column: "المدينة", op: "equals", value: "القاهرة" }], exact: true }, named: [] }), "فلتر المدينة القاهرة بالضبط") as any;
    expect(inside.type).toBe("shape_file");
    expect(inside.exact).toBe(true);
    const none = parseShapeModelAnswer(JSON.stringify({ kind: "shape", spec: { filters: [{ column: "المدينة", op: "equals", value: "القاهرة" }] }, named: [], exact: "yes" }), "فلتر المدينة القاهرة") as any;
    expect(none.exact).toBeUndefined();
  });

  it("T8d (handler): an exact request the model marked stays equals; the same without the mark widens (disclosure)", async () => {
    const mk = (exact: boolean) =>
      createFlowWorld({
        legacyPayload: FIVE_COMPANIES_LEGACY,
        decide: () => ({ file_turn: "shape", type: "other" }),
        shape: () => ({ kind: "shape", spec: { filters: [{ column: "المدينة", op: "equals", value: "القاهرة" }] }, named: [], ...(exact ? { exact: true } : {}) }),
      });
    const exact = await mk(true).ask("فلتر المدينة تساوي القاهرة بالضبط");
    expect((exact.fileShape?.spec as any).filters[0].op).toBe("equals");
    expect(exact.contentAr).not.toContain("وشملت التصفية");
    const wide = await mk(false).ask("فلتر على المدينة (القاهرة)");
    expect((wide.fileShape?.spec as any).filters[0].op).toBe("contains");
    expect(wide.contentAr).toContain("وشملت التصفية");
  });
});

describe("UL2a-2h item 5: small notes", () => {
  it("T9 (G2r2 N1): an empty top-level named list never hides a nested missing column; equal entries are not doubled", () => {
    const raw = JSON.stringify({ kind: "shape", spec: { sortBy: [{ column: "المدينة", direction: "desc" }], named: [{ said: "المشاهدات", column: null, use: "column" }] }, named: [] });
    expect((parseShapeModelAnswer(raw, "رتب حسب المشاهدات") as any).named).toEqual([{ said: "المشاهدات", column: null, use: "column" }]);
    const both = JSON.stringify({ kind: "shape", spec: { sortBy: [{ column: "المدينة", direction: "desc" }] }, named: [{ said: "المدينة", column: "المدينة", use: "column" }] });
    expect((parseShapeModelAnswer(both, "رتب حسب المدينة") as any).named).toHaveLength(1);
    const checked = validateShapedOutput(parseShapeModelAnswer(raw, "رتب حسب المشاهدات") as any, COLS, { customerText: "رتب حسب المشاهدات" });
    expect(checked?.kind).toBe("answer");
  });

  it("T10 (G2r2 N3): leading zeros: customer «010» and answer «١٠» is the same number (shown); «١١» is not", () => {
    const answer = (a: string, c: string) => (parseShapeModelAnswer(JSON.stringify({ kind: "answer", answerAr: a }), c) as any).answerAr;
    expect(answer("بأي عمود؟ أول ١٠", "أول 010")).toBe("بأي عمود؟ أول ١٠");
    expect(answer("بأي عمود؟ أول ١١", "أول 010")).toBe(shapeTurnMod.SHAPE_NOT_UNDERSTOOD_AR);
    expect(answer("أول ١٠ نتائج؟", "010 نتيجة")).toBe("أول ١٠ نتائج؟");
  });
});

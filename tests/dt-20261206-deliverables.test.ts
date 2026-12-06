import ExcelJS from "exceljs";
import { describe, expect, it, vi } from "vitest";
vi.mock("../agent/src/workbook", async (orig) => (await import("./helpers/keepSummary")).keepSummaryModule(await orig<typeof import("../agent/src/workbook")>()));
import { buildMissionFiles } from "../agent/src/workbook";
import { createMemoryStore } from "../agent/src/memoryStore";
import { ItemStore } from "../agent/src/items/itemStore";
import { ingestRows } from "../agent/src/items/ingest";
import { methodsUsedAr, METHODS_LABEL, missionFactsOf, relevanceCheckedOf } from "../agent/src/methodology";
import { markFenceOf } from "../agent/src/items/fence";
import { gapLinesAr } from "../src/lib/agentMission/gapLines";
import type { PricedPlan, PricedStage } from "../src/lib/agentMission/plan";
import { MARKS_KEY, MARK_COLUMNS_AR, MARK_COLUMN_ORDER, marksExclusion, savedMarkExclusion } from "../src/lib/agentMission/rawMarks";
import { readWorkbookMethodology } from "../src/lib/agentMission/methodology/readWorkbook";
import { buildMethodologyDocument, documentLines } from "../src/lib/agentMission/methodology/document";
import { renderMethodologyPdf } from "../src/lib/agentMission/methodology/pdf";
import { PROVIDER_NAME_PATTERN } from "../src/lib/publicCapabilityIds";
import { pdfDrawnText } from "./helpers/pdfText";

/**
 * DT-20261206-deliverables (Megz D-0485 items 4, 5, 6). SYNTHETIC FIXTURES ONLY (no production row).
 *  A. the marks are no columns of the file and they FILTER: a row a condition the customer asked excludes is not delivered and not counted.
 *  B. the methodology is ONE page and says the methods the mission really used: no code language, no provider name.
 *  C. twin columns: identical on EVERY row -> one; equal on all rows but one, a constant data column, a one-row file -> kept.
 */
const stage = (over: Record<string, unknown>) => ({ endpoint_id: "e", expected_rows: 2, planned_rows: 5, parent_key: null, deliver: true, sample_rows: [], measured_by: [], measured_from_calls: [], measured_cost_per_row_usd: 0.0001, ...over });
const plan = (stages: unknown[], extra: Record<string, unknown> = {}): PricedPlan => ({ summary_ar: "ستحصل على منشورات وتعليقاتها. وتفاصيل أخرى.", stages: stages as never, price: { totalCostUsd: 0, deliveredRows: 2, costPerFinalRowUsd: 0.0001, unitPricePoints: 1, reservePoints: 2, maxChargePoints: 2, overCap: false }, ...extra }) as PricedPlan;
const load = async (xlsx: Buffer) => { const wb = new ExcelJS.Workbook(); await wb.xlsx.load(xlsx as unknown as ArrayBuffer); return wb; };
const header = (sheet: ExcelJS.Worksheet) => (sheet.getRow(1).values as unknown[]).slice(1).map(String);
const dataRows = (sheet: ExcelJS.Worksheet) => Math.max(0, sheet.rowCount - 1);
const MARK_TITLES = [...MARK_COLUMN_ORDER.map((k) => MARK_COLUMNS_AR[k]), "المصدر المسمّى"];

const POST_COLUMNS = [{ key: "text", title_ar: "نص المنشور" }, { key: "is_reply", title_ar: "رد" }, { key: "lang", title_ar: "رمز اللغة" }];
async function ingestPosts(filters: unknown[], incoming: Array<Record<string, unknown>>) {
  const s = stage({ key: "posts", title_ar: "المنشورات", columns: POST_COLUMNS, filters }) as unknown as PricedStage;
  const p = plan([s]);
  const items = await ItemStore.open(createMemoryStore(), "msn_deliverables01");
  const res = await ingestRows({ items, plan: p, addEvent: async () => undefined }, s, incoming, { silent: true, idField: null, raw: true, now: Date.parse("2026-12-05T10:00:00Z") });
  return { p, items, res, accepted: items.acceptedRows("posts") };
}
const SYNTH = [
  { id: "1", text: "منشور عربي أول عن الموضوع", is_reply: false, lang: "ar" },
  { id: "2", text: "منشور عربي ثان عن الموضوع", is_reply: false, lang: "ar" },
  { id: "3", text: "@someone رد على منشور آخر", is_reply: true, lang: "ar" },
  { id: "4", text: "English words only in this post", is_reply: false, lang: "en" },
];

describe("A. the marks filter and are no columns (must-pass 1)", () => {
  it("a mission with the reply and language conditions: no mark column, the excluded rows are absent, the delivered count is the file's rows", async () => {
    const { p, accepted, items } = await ingestPosts([{ kind: "exclude_replies", field: "is_reply" }, { kind: "language", field: "lang", lang: "ar" }], SYNTH);
    expect(accepted.map((r) => r.id).sort()).toEqual(["1", "2"]);
    expect(items.counts("posts").accepted).toBe(2);
    const sheet = (await load((await buildMissionFiles(p, { posts: accepted })).xlsx)).getWorksheet("المنشورات")!;
    for (const t of MARK_TITLES) expect(header(sheet)).not.toContain(t);
    expect(dataRows(sheet)).toBe(accepted.length);
    expect(accepted.every((r) => r[MARKS_KEY] !== undefined)).toBe(true);
  });
  it("COUNTER: conditions the customer did not ask for exclude nothing (every row is delivered)", async () => {
    const { accepted } = await ingestPosts([], SYNTH);
    expect(accepted.map((r) => r.id).sort()).toEqual(["1", "2", "3", "4"]);
  });
  it("the period condition filters too: a post outside the days asked is not delivered", async () => {
    const rows = [{ id: "1", text: "منشور داخل الفترة هنا", created: "2026-12-04T10:00:00Z" }, { id: "2", text: "منشور خارج الفترة هنا", created: "2026-10-01T10:00:00Z" }];
    const s = stage({ key: "posts", title_ar: "المنشورات", columns: [{ key: "text", title_ar: "نص المنشور" }, { key: "created", title_ar: "التاريخ" }], filters: [{ kind: "period", field: "created", days: 7 }] }) as unknown as PricedStage;
    const p = plan([s]);
    const items = await ItemStore.open(createMemoryStore(), "msn_deliverables02");
    await ingestRows({ items, plan: p, addEvent: async () => undefined }, s, rows, { silent: true, idField: null, raw: true, now: Date.parse("2026-12-05T10:00:00Z") });
    expect(items.acceptedRows("posts").map((r) => r.id)).toEqual(["1"]);
  });
});

const sheetOf = async (columns: Array<{ key: string; title_ar: string }>, rows: Array<Record<string, unknown>>, withMarks = false) => {
  const s = stage({ key: "posts", title_ar: "المنشورات", columns });
  const marked = rows.map((r) => (withMarks ? { ...r, [MARKS_KEY]: { reply: false, repost: false, lang: "ar", inPeriod: true, named: null } } : r));
  return (await load((await buildMissionFiles(plan([s]), { posts: marked })).xlsx)).getWorksheet("المنشورات")!;
};
const rowsOf = (n: number, fill: (i: number) => Record<string, unknown>) => Array.from({ length: n }, (_, i) => ({ id: `r${i + 1}`, ...fill(i) }));
const COLS_AB = [{ key: "text", title_ar: "نص المنشور" }, { key: "a", title_ar: "الإعجابات" }, { key: "b", title_ar: "عدد الإعجابات" }];

describe("C. twin columns (must-pass 2 and the counters)", () => {
  for (const marked of [true, false]) {
    const kind = marked ? "raw (marked) sheet" : "plain sheet";
    it(`${kind}: two columns equal on every row are one`, async () => {
      const sheet = await sheetOf(COLS_AB, rowsOf(5, (i) => ({ text: `منشور رقم ${i}`, a: `${10 + i}`, b: `${10 + i}` })), marked);
      expect(header(sheet).filter((h) => h === "الإعجابات" || h === "عدد الإعجابات")).toHaveLength(1);
    });
    it(`${kind}: COUNTER two columns equal on all rows but one keep both`, async () => {
      const sheet = await sheetOf(COLS_AB, rowsOf(5, (i) => ({ text: `منشور رقم ${i}`, a: `${10 + i}`, b: i === 4 ? "99" : `${10 + i}` })), marked);
      expect(header(sheet)).toEqual(expect.arrayContaining(["الإعجابات", "عدد الإعجابات"]));
    });
    it(`${kind}: COUNTER a constant column that is real data stays`, async () => {
      const cols = [{ key: "text", title_ar: "نص المنشور" }, { key: "country", title_ar: "الدولة" }, { key: "a", title_ar: "الإعجابات" }];
      const sheet = await sheetOf(cols, rowsOf(5, (i) => ({ text: `منشور رقم ${i}`, country: "مصر", a: `${10 + i}` })), marked);
      expect(header(sheet)).toContain("الدولة");
    });
    it(`${kind}: COUNTER two constant columns with the same value both stay`, async () => {
      const cols = [{ key: "text", title_ar: "نص المنشور" }, { key: "c1", title_ar: "الدولة" }, { key: "c2", title_ar: "بلد النشر" }];
      const sheet = await sheetOf(cols, rowsOf(5, (i) => ({ text: `منشور رقم ${i}`, c1: "مصر", c2: "مصر" })), marked);
      expect(header(sheet)).toEqual(expect.arrayContaining(["الدولة", "بلد النشر"]));
    });
    it(`${kind}: COUNTER a one-row file keeps all its data columns`, async () => {
      const sheet = await sheetOf(COLS_AB, rowsOf(1, () => ({ text: "منشور وحيد", a: "7", b: "7" })), marked);
      expect(header(sheet)).toEqual(expect.arrayContaining(["نص المنشور", "الإعجابات", "عدد الإعجابات"]));
    });
  }
  it("COUNTER a file without marks and without twins keeps every column and every cell", async () => {
    const sheet = await sheetOf([{ key: "text", title_ar: "نص المنشور" }, { key: "a", title_ar: "الإعجابات" }], rowsOf(3, (i) => ({ text: `منشور رقم ${i}`, a: `${i + 1}` })));
    expect(header(sheet)).toEqual(["نص المنشور", "الإعجابات", "المعرّف"]);
    expect(dataRows(sheet)).toBe(3);
  });
});

const searchStage = (extra: Record<string, unknown> = {}) => stage({ key: "pages", title_ar: "صفحات الويب", capability: "web.search", columns: [{ key: "title", title_ar: "العنوان" }, { key: "url", title_ar: "الرابط" }], ...extra });
const FORBIDDEN_WORDS = /python|بايثون|بايثن/i;
const pagesOf = async (p: PricedPlan, rows: Record<string, unknown>[], facts?: Parameters<typeof buildMissionFiles>[2]) => {
  const built = await buildMissionFiles(p, { pages: rows }, facts);
  const m = await readWorkbookMethodology(built.xlsx);
  const doc = buildMethodologyDocument({ methodology: m!, subtitleAr: "بحث في الويب" });
  const pdf = await renderMethodologyPdf(doc, { compress: false });
  return { doc, pdf, m: m! };
};
const pageCount = (pdf: Buffer): number => (pdf.toString("latin1").match(/\/Type \/Page\b/g) ?? []).length;
const searchRows = rowsOf(4, (i) => ({ title: `نتيجة بحث ${i}`, url: `https://example.org/${i}` }));
/** A stage record: by default a stage that really ran (it recorded reads and items); `over` changes it. */
const rec = (over: Record<string, unknown> = {}) => ({ found: 5, duplicates: 1, accepted: 4, excluded: 0, pending: 0, unchecked: 0, acceptedByRule: 4, acceptedByModel: 0, excludedByReason: {}, stop: null, pages: 1, ...over });
/** A stage the plan holds but the mission never started: the item store recorded nothing for it. */
const NEVER_RAN = rec({ found: 0, duplicates: 0, accepted: 0, acceptedByRule: 0, pages: 0 });

describe("B. the one-page methodology (must-pass 3)", () => {
  it("a search-only mission lists the search and what it really did, on one page, no code language, no provider name", async () => {
    const p = plan([searchStage()]);
    const { doc, pdf, m } = await pagesOf(p, searchRows, { requestText: "ابحث عن صفحات عن الموضوع", stages: { pages: { found: 5, duplicates: 1, accepted: 4, excluded: 0, pending: 0, unchecked: 0, acceptedByRule: 4, acceptedByModel: 0, excludedByReason: {}, stop: null } } });
    expect(pageCount(pdf)).toBe(1);
    const methods = m.items.find((i) => i.label === METHODS_LABEL)!.values;
    expect(methods.some((l) => /بحثنا في المصادر العامة/.test(l))).toBe(true);
    expect(methods.some((l) => /التكرار|المكررة/.test(l))).toBe(true);
    // what the mission did NOT do is not claimed: no page reading, no comments, no maps, no exclusion file
    for (const l of methods) expect(l).not.toMatch(/قرأنا نصوص الصفحات|التعليقات|الخرائط|ملف الاستبعاد|صلة كل نتيجة/);
    const text = [...documentLines(doc), ...pdfDrawnText(pdf)].join("\n");
    expect(text).not.toMatch(FORBIDDEN_WORDS);
    expect(text).not.toMatch(PROVIDER_NAME_PATTERN);
    expect(documentLines(doc).join("\n")).toContain("الطرق التي استُخدمت");
  });
  it("a mission that also read pages and checked relevance says so, and still fits one page", async () => {
    const read = stage({ key: "read", title_ar: "نص الصفحات", capability: "web.extract", parent_key: "pages", per_parent_rows: 1, columns: [{ key: "text", title_ar: "النص" }] });
    const p = plan([searchStage({ relevance: { terms: ["الموضوع"], judge: "model" } }), read]);
    // both stages recorded reads and items, and the relevance check judged some of them (amendment 1: each line has its evidence)
    const methods = methodsUsedAr(p, { stages: { pages: rec({ duplicates: 0, acceptedByModel: 2, relevanceChecked: 3 }), read: rec({ pages: 2 }) } });
    expect(methods.some((l) => /بحثنا في المصادر العامة/.test(l))).toBe(true);
    expect(methods.some((l) => /قرأنا نصوص الصفحات/.test(l))).toBe(true);
    expect(methods.some((l) => /صلة كل نتيجة/.test(l))).toBe(true);
  });
  it("de-duplication is said by what the record says: «أزلنا» when repeats were removed, «فحصنا» when none were found", () => {
    const p = plan([searchStage()]);
    const rec = (duplicates: number) => ({ stages: { pages: { found: 5, duplicates, accepted: 4, excluded: 0, pending: 0, unchecked: 0, acceptedByRule: 4, acceptedByModel: 0, excludedByReason: {}, stop: null } } });
    expect(methodsUsedAr(p, rec(2)).some((l) => /أزلنا النتائج المكررة/.test(l))).toBe(true);
    expect(methodsUsedAr(p, rec(0)).some((l) => /فحصنا النتائج بحثًا عن التكرار/.test(l))).toBe(true);
  });
  it("the document lists at most eight methods and at most three limits, whatever the file states", () => {
    const many = Array.from({ length: 20 }, (_, i) => `طريقة رقم ${i}`);
    const doc = buildMethodologyDocument({ methodology: { items: [{ label: METHODS_LABEL, values: many }, { label: "حدود هذا التسليم", values: many }], table: { head: [], rows: [] }, reasons: [], sheets: [] }, subtitleAr: "x" });
    expect(doc.sections.find((s) => s.heading.startsWith("الطرق"))!.blocks).toHaveLength(8);
    expect(doc.sections.find((s) => s.heading === "حدود هذا التسليم")!.blocks).toHaveLength(3);
  });
  it("a long methodology (many methods, long limits, long request) is still ONE page", async () => {
    const stages = ["web.search", "web.extract", "google.maps.reviews", "companies.search", "tiktok.search.videos", "x.video.comments"].map((capability, i) => stage({ key: `s${i}`, title_ar: `مرحلة ${i}`, capability, columns: [{ key: "t", title_ar: "العمود" }] }));
    const methods = methodsUsedAr(plan(stages), { stages: Object.fromEntries(stages.map((st) => [String((st as Record<string, unknown>).key), rec()])) });
    expect(methods.length).toBeGreaterThanOrEqual(5);
    const longLine = "سطر طويل جدًا يصف حدًا من حدود التسليم ".repeat(12);
    const doc = buildMethodologyDocument({ methodology: { items: [{ label: METHODS_LABEL, values: methods.concat(methods).concat(methods) }, { label: "طلبك (بكلماتك)", values: [longLine.repeat(3)] }, { label: "حدود هذا التسليم", values: [longLine, longLine, longLine, longLine, longLine] }], table: { head: ["المرحلة", "المسلّم"], rows: Array.from({ length: 12 }, (_, i) => [`مرحلة ${i}`, `${i}`]) }, reasons: [], sheets: [] }, subtitleAr: "طلب طويل" });
    expect(pageCount(await renderMethodologyPdf(doc, { compress: false }))).toBe(1);
  });
  it("an older file with no methods item still gives a one-page document from its filter, de-duplication and relevance lines", () => {
    const doc = buildMethodologyDocument({ methodology: { items: [{ label: "المرشّحات المطبّقة", values: ["دون الردود"] }, { label: "إزالة المكرر", values: ["لم يظهر تكرار"] }], table: { head: [], rows: [] }, reasons: [], sheets: [] }, subtitleAr: "ملف قديم" });
    expect(documentLines(doc).join("\n")).toContain("دون الردود");
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
// AMENDMENT 1 (CTO D-0496, HoCR Gate 1 r1): P0 B = the methods come only from execution evidence; P0 A (the saved-row fence) = the unit tests; the money replay is in dt-20261206-deliverables-resume.test.ts
// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
const WITH_READ = () => {
  const read = stage({ key: "read", title_ar: "نص الصفحات", capability: "web.extract", parent_key: "pages", per_parent_rows: 1, columns: [{ key: "text", title_ar: "النص" }] });
  return plan([searchStage(), read]);
};
const PAGE_READING = /قرأنا نصوص الصفحات/;

describe("B2. every methods line has execution evidence (HoCR P0 B)", () => {
  it("MUST-PASS: a plan with a page-reading stage that never ran has no page-reading line (list and PDF)", async () => {
    const facts = { requestText: "ابحث عن صفحات عن الموضوع", stages: { pages: rec(), read: NEVER_RAN } };
    expect(methodsUsedAr(WITH_READ(), facts).some((l) => PAGE_READING.test(l))).toBe(false);
    const { doc, pdf } = await pagesOf(WITH_READ(), searchRows, facts);
    expect(documentLines(doc).join("\n")).not.toMatch(PAGE_READING);
    expect(pdfDrawnText(pdf).join("\n")).not.toMatch(/قرأنا نصوص/);
    expect(pageCount(pdf)).toBe(1);
  });
  it("COUNTER: the same plan keeps the page-reading line ONLY when extracted page text items exist (empty response with pages > 0 omits it)", () => {
    expect(methodsUsedAr(WITH_READ(), { stages: { pages: rec(), read: rec({ found: 0, accepted: 0, excluded: 0, pending: 0, unchecked: 0, pages: 2 }) } }).some((l) => PAGE_READING.test(l))).toBe(false);
    expect(methodsUsedAr(WITH_READ(), { stages: { pages: rec(), read: rec({ pages: undefined }) } }).some((l) => PAGE_READING.test(l))).toBe(true);
  });
  it("MUST-PASS (HoCR G1 r2 P0 3): a page-reading helper that ran with an empty response (pages > 0, 0 text items) never claims «قرأنا نصوص الصفحات» in methodsUsedAr or the PDF", async () => {
    const facts = { requestText: "ابحث عن صفحات عن الموضوع", stages: { pages: rec(), read: rec({ found: 0, accepted: 0, excluded: 0, pending: 0, unchecked: 0, pages: 2 }) } };
    expect(methodsUsedAr(WITH_READ(), facts).some((l) => PAGE_READING.test(l))).toBe(false);
    const { doc, pdf } = await pagesOf(WITH_READ(), searchRows, facts);
    expect(documentLines(doc).join("\n")).not.toMatch(PAGE_READING);
    expect(pdfDrawnText(pdf).join("\n")).not.toMatch(/قرأنا نصوص/);
  });
  it("a mission with no recorded facts lists no method at all (a plan alone is no evidence), and the document has no method section", async () => {
    expect(methodsUsedAr(WITH_READ(), undefined)).toEqual([]);
    expect(methodsUsedAr(WITH_READ(), { stages: { pages: NEVER_RAN, read: NEVER_RAN } })).toEqual([]);
    const { doc } = await pagesOf(plan([searchStage()]), searchRows, { requestText: "x", stages: { pages: NEVER_RAN } });
    expect(doc.sections.some((sec) => sec.heading.startsWith("الطرق"))).toBe(false);
  });
  it("a stage that read but found nothing says it searched, and claims no condition, no de-duplication and no exclusion file", () => {
    const p = plan([searchStage({ filters: [{ kind: "language", field: "lang", lang: "ar" }] })], { customer_exclusion: { applies: true, entities: 3 } });
    const methods = methodsUsedAr(p, { stages: { pages: rec({ found: 0, duplicates: 0, accepted: 0, acceptedByRule: 0, pages: 3 }) } });
    expect(methods).toHaveLength(1);
    expect(methods[0]).toMatch(/بحثنا في المصادر العامة/);
  });
  it("the relevance check is claimed only when the store recorded items it judged (a configured check that judged none is not claimed)", () => {
    const p = plan([searchStage({ relevance: { terms: ["الموضوع"], judge: "model" } })]);
    expect(methodsUsedAr(p, { stages: { pages: rec({ relevanceChecked: 0 }) } }).some((l) => /صلة كل نتيجة/.test(l))).toBe(false);
    expect(methodsUsedAr(p, { stages: { pages: rec() } }).some((l) => /صلة كل نتيجة/.test(l))).toBe(false);
    expect(methodsUsedAr(p, { stages: { pages: rec({ relevanceChecked: 2 }) } }).some((l) => /صلة كل نتيجة/.test(l))).toBe(true);
  });
  it("the exclusion file is claimed only when it applied and some stage recorded items it was applied to", () => {
    const withFile = plan([searchStage()], { customer_exclusion: { applies: true, entities: 3 } });
    expect(methodsUsedAr(withFile, { stages: { pages: NEVER_RAN } }).some((l) => /ملف الاستبعاد/.test(l))).toBe(false);
    expect(methodsUsedAr(withFile, { stages: { pages: rec() } }).some((l) => /ملف الاستبعاد/.test(l))).toBe(true);
    expect(methodsUsedAr(plan([searchStage()]), { stages: { pages: rec() } }).some((l) => /ملف الاستبعاد/.test(l))).toBe(false);
  });
  it("the facts the mission records carry the reads and the judged items from the item store's own counts", async () => {
    const s = stage({ key: "pages", title_ar: "صفحات الويب", capability: "web.search", columns: [{ key: "title", title_ar: "العنوان" }] }) as unknown as PricedStage;
    const p = plan([s]);
    const items = await ItemStore.open(createMemoryStore(), "msn_deliverables03");
    await items.commit([
      { t: "page", stage: "pages", stream: "q", call_id: null, cursor_in: null, cursor_next: null, has_more: false, ended: true, rows_in_page: 2 },
      { t: "item", stage: "pages", id: "a", state: "accepted", by: "model", row: { id: "a" } },
      { t: "item", stage: "pages", id: "b", state: "accepted", by: "rule", basis: "terms_only", row: { id: "b" } },
      { t: "item", stage: "pages", id: "c", state: "excluded", reason: "review_no", row: { id: "c" } },
      { t: "item", stage: "pages", id: "d", state: "excluded", reason: "review_failed", row: { id: "d" } },
    ]);
    const facts = missionFactsOf({ requestText: "x", plan: p, snap: items.snapshotOfMemory(), reviewStop: null });
    expect(facts.stages!.pages).toMatchObject({ pages: 1, found: 4, relevanceChecked: 3 });
  });
  it("relevanceCheckedOf counts judged items only (never «not reviewed» or «review failed»)", () => {
    expect(relevanceCheckedOf({ acceptedByModel: 1, acceptedByRuleBasis: { terms_only: 2, full_name: 1 }, excludedByReason: { review_no: 2, no_term: 1, not_reviewed: 5, review_failed: 4, filter_reply: 9, target_reached: 7 } })).toBe(1 + 3 + 3);
    expect(relevanceCheckedOf({ acceptedByModel: 0, acceptedByRuleBasis: {}, excludedByReason: { not_reviewed: 5 } })).toBe(0);
  });
  it("the Designer's final copy for the company step", () => {
    const p = plan([stage({ key: "co", title_ar: "الشركات", capability: "company.enrich", columns: [{ key: "n", title_ar: "الاسم" }] })]);
    const l = methodsUsedAr({ ...p, capability_selection: { stages: [{ stage_key: "co", operation: "company.enrich" }] } } as never, { stages: { co: rec() } });
    expect(l[0]).toBe("اطّلعنا على المواقع الرسمية للشركات لاستكمال بياناتها");
  });
});

describe("A2. the marks read as a rule (HoCR P0 A: the unit of the saved-row fence)", () => {
  const F = (kind: string, extra: Record<string, unknown> = {}) => [{ kind, ...extra }] as never;
  it.each([
    ["exclude_replies", {}, { reply: true }, "filter_reply"],
    ["exclude_reposts", {}, { repost: true }, "filter_repost"],
    ["language", { lang: "ar" }, { lang: "other" }, "filter_language"],
    ["language", { lang: "en" }, { lang: "ar" }, "filter_language"],
    ["period", {}, { inPeriod: false }, "filter_period"],
  ] as const)("%s %j: a row whose mark says so is excluded (%s)", (kind, extra, marks, reason) => {
    expect(marksExclusion(F(kind, extra), marks)).toBe(reason);
  });
  it.each([
    ["exclude_replies", {}, { reply: false }],
    ["exclude_replies", {}, { reply: null }],
    ["exclude_reposts", {}, { repost: false }],
    ["language", { lang: "ar" }, { lang: "ar" }],
    ["language", { lang: "ar" }, { lang: null }],
    ["language", { lang: "en" }, { lang: "other", langCode: null }],   // D-0497: a current worker judged it by its script (same rule as a fresh read); an older lossy «other» is excluded (see the P0 file)
    ["period", {}, { inPeriod: true }],
    ["period", {}, { inPeriod: null }],
  ] as const)("COUNTER %s %j with marks %j: nothing is excluded", (kind, extra, marks) => {
    expect(marksExclusion(F(kind, extra), marks)).toBeNull();
  });
  it("COUNTER: a condition the customer did not ask for (disabled, or absent) excludes nothing; a row with no marks is never excluded", () => {
    expect(marksExclusion([{ kind: "exclude_replies", enabled: false }] as never, { reply: true })).toBeNull();
    expect(marksExclusion([], { reply: true, repost: true, lang: "other", inPeriod: false })).toBeNull();
    expect(marksExclusion(undefined, { reply: true })).toBeNull();
    expect(marksExclusion(F("exclude_replies"), undefined)).toBeNull();
    expect(savedMarkExclusion(F("exclude_replies"), { id: "x" })).toBeNull();
  });
  it("COUNTER: the named source is no filter (a row of another page is still delivered)", () => {
    expect(marksExclusion([{ kind: "account", field: "user", values: ["page"] }] as never, { named: false })).toBeNull();
  });
  it("one rule for both readers: a row the ingest accepts is never cut by the fence, and a mark the filter's own field misses still excludes the row", async () => {
    // the customer's reply condition names no field: the ingest's own check sees only the text, the row's mark also sees its flag
    // row 5 is flagged a reply by its own field but its text starts with no handle: only the mark sees it
    const { accepted } = await ingestPosts([{ kind: "exclude_replies" }], [...SYNTH, { id: "5", text: "رد لا يبدأ بمنشن في نصه", is_reply: true, lang: "ar" }]);
    expect(accepted.map((r) => r.id).sort()).toEqual(["1", "2", "4"]);
    for (const r of accepted) expect(savedMarkExclusion([{ kind: "exclude_replies" }] as never, r)).toBeNull();
  });
  it("markFenceOf: only a TOP-LEVEL stage with an enabled mark condition has a fence", () => {
    const top = stage({ key: "posts", title_ar: "المنشورات", filters: [{ kind: "exclude_replies" }, { kind: "account", field: "u", values: ["a"] }] });
    const child = stage({ key: "comments", title_ar: "التعليقات", parent_key: "posts", filters: [{ kind: "exclude_replies" }] });
    const fence = markFenceOf(plan([top, child]))!;
    expect(fence("posts", { id: "1", [MARKS_KEY]: { reply: true } })).toBe("filter_reply");
    expect(fence("comments", { id: "2", [MARKS_KEY]: { reply: true } })).toBeNull();
    expect(fence("other", { id: "3", [MARKS_KEY]: { reply: true } })).toBeNull();
    expect(markFenceOf(plan([stage({ key: "posts", title_ar: "x", filters: [{ kind: "exclude_replies", enabled: false }] })]))).toBeUndefined();
    expect(markFenceOf(plan([stage({ key: "posts", title_ar: "x" })]))).toBeUndefined();
    expect(markFenceOf(undefined)).toBeUndefined();
  });
  it("the fence reads a saved row as excluded in every way the log can accept it: an item, a pending row resolved later, a spare swapped in; and a live commit", async () => {
    const s = stage({ key: "posts", title_ar: "المنشورات", columns: POST_COLUMNS, filters: [{ kind: "exclude_replies", field: "is_reply" }] }) as unknown as PricedStage;
    const fence = markFenceOf(plan([s]));
    const store = createMemoryStore();
    const bad = (id: string) => ({ id, [MARKS_KEY]: { reply: true, repost: false, lang: "ar", inPeriod: true, named: null } });
    const good = (id: string) => ({ id, [MARKS_KEY]: { reply: false, repost: false, lang: "ar", inPeriod: true, named: null } });
    // the log as an OLDER worker wrote it
    const old = await ItemStore.open(store, "msn_deliverables04");
    await old.commit([
      { t: "item", stage: "posts", id: "keep", state: "accepted", by: "rule", row: good("keep") },
      { t: "item", stage: "posts", id: "old-bad", state: "accepted", by: "rule", row: bad("old-bad") },
      { t: "item", stage: "posts", id: "pend-bad", state: "pending", row: bad("pend-bad") },
      { t: "item", stage: "posts", id: "spare-bad", state: "excluded", reason: "target_reached", row: bad("spare-bad") },
    ]);
    await old.commit([{ t: "resolve", stage: "posts", id: "pend-bad", state: "accepted", by: "model" }, { t: "swap", stage: "posts", out: "keep", in: "spare-bad" }]);
    // a NEW worker reads the same log: nothing the customer excluded is accepted
    const fresh = await ItemStore.open(store, "msn_deliverables04", { fence });
    // (the spare is not swapped in, so the good row it would have replaced stays)
    expect(fresh.acceptedRows("posts").map((r) => r.id)).toEqual(["keep"]);
    expect(fresh.counts("posts")).toMatchObject({ accepted: 1 });
    expect(fresh.counts("posts").excludedByReason.filter_reply).toBe(2);
    // an unfenced reader of the same log still sees what was written (the log itself is untouched)
    expect((await ItemStore.open(store, "msn_deliverables04")).counts("posts").accepted).toBe(3);
    // a live commit by another (older) writer: the new worker's memory applies the same rule
    await fresh.commit([{ t: "item", stage: "posts", id: "live-bad", state: "accepted", by: "rule", row: bad("live-bad") }, { t: "item", stage: "posts", id: "live-good", state: "accepted", by: "rule", row: good("live-good") }]);
    expect(fresh.acceptedRows("posts").map((r) => r.id)).toEqual(["keep", "live-good"]);
    // COUNTER: no fence = the log exactly as written
    expect((await ItemStore.open(store, "msn_deliverables04")).counts("posts").accepted).toBe(5);
  });
});

describe("D. the Designer's final plan-card sentences (DT-20261206-deliverables-COPY.md), word for word", () => {
  const sentenceOf = (cls: string) => gapLinesAr([{ cls, reason: "no_field" } as never])[0];
  it("period, language and replies say: excluded before delivery, not counted, not charged", () => {
    expect(sentenceOf("date")).toContain("فنستبعد ما كان خارج الفترة التي طلبتها قبل التسليم، وما يُستبعد لا يُحسب ولا يُخصم، وقد يقلّ العدد المسلَّم عن المطلوب.");
    expect(sentenceOf("language")).toContain("فنستبعد ما لم يكن باللغة التي طلبتها قبل التسليم، وما يُستبعد لا يُحسب ولا يُخصم، وقد يقلّ العدد المسلَّم عن المطلوب.");
    expect(sentenceOf("replies")).toContain("فنطبّق شرطك على الردود وإعادات النشر قبل التسليم، وما يُستبعد لا يُسلَّم ولا يُحسب ولا يُخصم، وقد يقلّ العدد المسلَّم عن المطلوب.");
  });
  it("COUNTER: the country and the named-source sentences are unchanged (the named column stays)", () => {
    expect(sentenceOf("country")).toContain("فقد تصلك نتائج من بلدان أخرى.");
    expect(sentenceOf("account")).toContain("فقد تصلك نتائج من حسابات أخرى، وفي الملف عمود يبيّن هل النتيجة من المصدر الذي سمّيته.");
  });
  it("no sentence promises a mark column for the period, the language or the replies", () => {
    for (const cls of ["date", "language", "replies"]) expect(sentenceOf(cls)).not.toMatch(/عمود/);
  });
});

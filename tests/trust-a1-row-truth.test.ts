import { describe, expect, it } from "vitest";
import { createMemoryStore } from "../agent/src/memoryStore";
import { ingestRows, type IngestDeps } from "../agent/src/items/ingest";
import { ItemStore } from "../agent/src/items/itemStore";
import { billedUnits, peopleWithoutRequestedContact } from "../src/lib/agentMission/billableRows";
import { priceMissionByCode } from "../src/lib/agentMission/price";
import { stagePriceInputs, type PricedPlan } from "../src/lib/agentMission/plan";
import * as places from "../src/lib/agentMission/places";
import * as contract from "../src/lib/agentMission/contract";

/**
 * O-TRUST-A1FIX fail-first (synthetic rows only). Helpers follow the trust-a1 probe and the reviews-few ingest test.
 * regionCodeOfName and authorKeyOf are read off the module so a missing export fails its own row, not the file.
 */
const NOW = Date.parse("2026-06-15T12:00:00Z");
const { personPlaceVerdict } = places;
const regionCodeOfName = (text: string): string | null => {
  const fn = (places as { regionCodeOfName?: (t: string) => string | null }).regionCodeOfName;
  if (typeof fn !== "function") throw new Error("regionCodeOfName missing");
  return fn(text);
};
const authorKeyOf = (row: Record<string, unknown>): string | null => {
  const fn = (contract as { authorKeyOf?: (r: Record<string, unknown>) => string | null }).authorKeyOf;
  if (typeof fn !== "function") throw new Error("authorKeyOf missing");
  return fn(row);
};

const planOf = (stages: any[]): PricedPlan => ({ summary_ar: "خطة.", stages, compiled: { by: "compiler" }, price: priceMissionByCode(stagePriceInputs(stages)) }) as PricedPlan;
const cols = (...keys: string[]) => keys.map((key) => ({ key, title_ar: key === "name" ? "الاسم" : key === "text" ? "النص" : key === "link" ? "الرابط" : key === "location" ? "المكان" : key === "country" ? "الدولة" : key === "title" ? "العنوان" : key }));
const stage = (extra: Record<string, unknown>, parent: string | null = null, planned = 10): any => ({
  key: "s", parent_key: parent, title_ar: "تغريدات", endpoint_id: "synthetic.local", planned_rows: planned, expected_rows: planned,
  measured_cost_per_row_usd: 0.01, deliver: true, yield_share: 1, review_share: 0, columns: cols("id", "text"), sample_rows: [], filters: [], ...extra,
});
const charge = (delivered: number, unbilled = 0) => billedUnits({ delivered, unbilledTotal: unbilled, unbilledInGroup: 0, stageCounts: null }).deliveredUnits;

async function run(stages: any[], targetKey: string, batches: Array<{ stage: any; rows: unknown[]; raw?: boolean }>, reviewer?: IngestDeps["reviewer"]) {
  const items = await ItemStore.open(createMemoryStore(), "msn_trust_a1fix");
  const plan = planOf(stages);
  const deps: IngestDeps = { items, plan, addEvent: async () => undefined, ...(reviewer ? { reviewer } : {}) };
  let duplicateTexts = 0;
  for (const batch of batches) {
    const result = await ingestRows(deps, batch.stage, batch.rows, { raw: batch.raw === true, now: NOW, targetRows: batch.stage.planned_rows });
    duplicateTexts = typeof result.duplicate_texts === "number" ? result.duplicate_texts : 0;
  }
  const accepted = items.acceptedRows(targetKey) as Array<Record<string, unknown>>;
  const excluded = new Map(items.excludedItems(targetKey).map((i) => [i.id, i.reason]));
  const unbilled = peopleWithoutRequestedContact(plan, { [targetKey]: accepted }).total;
  const ids = accepted.map((r) => String(r.id));
  return { accepted, ids, excluded, unbilled, billed: charge(accepted.length, unbilled), duplicateTexts };
}

const T = "الذكاء الاصطناعي يغير العالم اليوم";
const reviewerOf = (answers: Record<string, boolean> | null, asked: string[], stop: "budget" | null = null): IngestDeps["reviewer"] => ({
  budgetUsd: 1,
  review: async (input: { rows: Array<{ id: string }> }) => {
    asked.push(...input.rows.map((r) => r.id));
    if (answers === null) return new Map();
    return new Map(input.rows.map((r) => [r.id, answers[r.id] === true]));
  },
  state: async () => ({ stop }) as never,
});

describe("F1 person in another country", () => {
  it.each([
    ["1", ["EG"], "Tehran, Iran", "other_place"],
    ["2", ["EG"], "طهران، إيران", "other_place"],
    ["3", ["EG"], "  Tehran ,  Iran ", "other_place"],
    ["4", ["SA"], "Tehran, Iran", "other_place"],
    ["5", ["EG:cairo"], "Tehran, Iran", "other_place"],
    ["6", ["EG"], "Cairo, Egypt", "pass"],
    ["7", ["EG"], "Giza, Giza Governorate", "pass"],
    ["8", ["EG"], "Zagazig, Sharqia", "no_evidence"],
    ["9", ["EG"], "Tehran, Tehran", "no_evidence"],
    ["12", ["EG"], "Tehran, Tehran, Iran", "other_place"],
    ["14", ["US"], "Macon, Georgia", "other_place"],
  ] as const)("row %s %j %s → %s", (_id, asked, location, expected) => {
    expect(personPlaceVerdict([...asked], { location }, ["location"])).toBe(expected);
  });

  it("row 10 empty and Remote stay no_evidence", () => {
    expect(personPlaceVerdict(["EG"], { location: "" }, ["location"])).toBe("no_evidence");
    expect(personPlaceVerdict(["EG"], { location: "Remote" }, ["location"])).toBe("no_evidence");
  });

  it("row 11 Türkiye is not other_place when Turkey was asked", () => {
    expect(personPlaceVerdict(["TR"], { location: "Izmir, Türkiye" }, ["location"])).not.toBe("other_place");
  });

  it("row 13 Yemen and Germany are not other_place when that country was asked", () => {
    expect(personPlaceVerdict(["YE"], { location: "Aden, Yemen" }, ["location"])).not.toBe("other_place");
    expect(personPlaceVerdict(["DE"], { location: "Hamburg, Germany" }, ["location"])).not.toBe("other_place");
  });

  it.each([
    ["Germany", "DE"],
    ["Yemen", "YE"],
    ["United Kingdom", "GB"],
    ["France", "FR"],
    ["Iran", "IR"],
  ] as const)("regionCodeOfName %s → %s", (name, code) => {
    expect(regionCodeOfName(name)).toBe(code);
  });

  it("regionCodeOfName Sharqia → null", () => {
    expect(regionCodeOfName("Sharqia")).toBeNull();
  });

  it("ingest: Tehran, Iran is filter_place; Cairo, empty and Sharqia are delivered", async () => {
    const parent = stage({
      key: "co", title_ar: "شركات", deliver: false, planned_rows: 10,
      columns: cols("id", "country"),
      filters: [{ kind: "place", places: ["EG"], values: ["مصر"], fields: ["country"], enabled: true }],
    }, null, 10);
    const people = stage({
      key: "people", title_ar: "مسؤولو الشركات", parent_key: "co", role_preference: { role: "manager" },
      columns: cols("id", "name", "location", "email"),
      filters: [{ kind: "place", places: ["EG"], values: ["مصر"], fields: ["location"], enabled: true }],
    }, "co", 10);
    const person = (id: string, location: string) => ({ id, parent_id: "c1", name: "علي حسن", title: "Manager", email: `${id}@example.com`, location });
    const got = await run([parent, people], "people", [
      { stage: parent, rows: [{ id: "c1", country: "EG" }] },
      { stage: people, rows: [person("p1", "Tehran, Iran"), person("p2", "Cairo, Egypt"), person("p3", ""), person("p4", "Zagazig, Sharqia")] },
    ]);
    expect(got.excluded.get("p1")).toBe("filter_place");
    expect(got.ids).toEqual(["p2", "p3", "p4"]);
    expect(got.billed).toBe(got.ids.length);
  });
});

describe("F3 planning ids", () => {
  const body = (id: string, text: string, title = "عنوان") => ({ id, text, title });
  const topic = (planned: number, relevance: Record<string, unknown>, sample: unknown[] = []) => stage({
    key: "topic", title_ar: "موضوع", planned_rows: planned, expected_rows: planned,
    columns: cols("id", "text", "title"),
    sample_rows: sample,
    relevance: { subject_ar: "موضوع الطلب", terms: ["موضوع"], text_columns: ["text", "title"], judge: "model", review: true, ...relevance },
  }, null, planned);

  it("a explicit no on a planning id that was not on the card excludes it", async () => {
    const asked: string[] = [];
    const rows = [body("bad", "الطقس اليوم مشمس والحديقة هادئة جدا هذا المساء"), body("good", "خبر آخر عن حديقة مختلفة تماما عن السابق"), body("other", "صف ثالث لا علاقة له بما طلبه العميل هنا")];
    const got = await run([topic(10, { accepted_ids: ["bad", "good"] })], "topic", [{ stage: topic(10, { accepted_ids: ["bad", "good"] }), rows }], reviewerOf({ bad: false, good: true, other: true }, asked));
    expect(got.ids.sort()).toEqual(["good", "other"]);
    expect(got.excluded.get("bad")).toBe("review_no");
    expect(asked).toContain("bad");
    expect(got.billed).toBe(got.ids.length);
  });

  it("b a card sample with the same text is never asked and stays accepted", async () => {
    const asked: string[] = [];
    const s1 = body("s1", "هذا هو النص الذي رآه العميل على البطاقة كما هو");
    const st = topic(10, { accepted_ids: ["s1"] }, [s1]);
    const got = await run([st], "topic", [{ stage: st, rows: [s1] }], reviewerOf({}, asked));
    expect(got.ids).toEqual(["s1"]);
    expect(asked).not.toContain("s1");
    expect(got.billed).toBe(1);
  });

  it("c GB-073 a card id whose text changed is asked and an explicit no excludes it", async () => {
    const asked: string[] = [];
    const r42 = body("r42", "النص إكس كما ظهر على البطاقة للعميل");
    const r61card = body("r61", "النص واي كما ظهر على البطاقة للعميل");
    const r61now = body("r61", "النص زد لا علاقة له بما ظهر على البطاقة");
    const st = topic(10, { accepted_ids: ["r42", "r61"] }, [r42, r61card]);
    const got = await run([st], "topic", [{ stage: st, rows: [r42, r61now] }], reviewerOf({}, asked));
    expect(got.ids).toEqual(["r42"]);
    expect(got.excluded.get("r61")).toBe("review_no");
    expect(asked).toContain("r61");
    expect(asked).not.toContain("r42");
    expect(got.billed).toBe(1);
  });

  it("d an empty reviewer answer keeps the planning yes", async () => {
    const asked: string[] = [];
    const rows = [body("bad", "صف بلا إجابة من المراجع عن الطقس اليوم"), body("good", "صف ثان بلا إجابة من المراجع عن الحديقة")];
    const st = topic(10, { accepted_ids: ["bad", "good"] });
    const got = await run([st], "topic", [{ stage: st, rows }], reviewerOf(null, asked));
    expect(got.ids.sort()).toEqual(["bad", "good"]);
    expect(got.billed).toBe(2);
  });

  it("e no reviewer keeps the planning yes", async () => {
    const rows = [body("bad", "صف بلا مراجع أصلا عن الطقس في المدينة"), body("good", "صف ثان بلا مراجع أصلا عن الحديقة")];
    const st = topic(10, { accepted_ids: ["bad", "good"] });
    const got = await run([st], "topic", [{ stage: st, rows }]);
    expect(got.ids.sort()).toEqual(["bad", "good"]);
    expect(got.billed).toBe(2);
  });

  it("f a budget stop with no answer keeps the planning yes", async () => {
    const asked: string[] = [];
    const rows = [body("bad", "صف توقف الميزانية قبل أي إجابة عنه"), body("good", "صف ثان توقف الميزانية قبل أي إجابة")];
    const st = topic(10, { accepted_ids: ["bad", "good"] });
    const got = await run([st], "topic", [{ stage: st, rows }], reviewerOf(null, asked, "budget"));
    expect(got.ids.sort()).toEqual(["bad", "good"]);
    expect(got.billed).toBe(2);
  });

  it("g a full room of planning ids is still asked, and a no gives the place back", async () => {
    const asked: string[] = [];
    const rows = [body("a", "الصف ألف يملأ الغرفة قبل المراجعة"), body("b", "الصف باء يملأ الغرفة قبل المراجعة"), body("c", "الصف جيم يأخذ المكان الذي أعاده الرفض")];
    const st = topic(2, { accepted_ids: ["a", "b"] });
    const got = await run([st], "topic", [{ stage: st, rows }], reviewerOf({ a: false, b: true, c: true }, asked));
    expect(got.excluded.get("a")).toBe("review_no");
    expect(got.ids.sort()).toEqual(["b", "c"]);
    expect(asked).toEqual(expect.arrayContaining(["a", "b"]));
    expect(got.billed).toBe(2);
  });

  it("h card samples keep the room when a later row would take it", async () => {
    const asked: string[] = [];
    const A = body("A", "نص البطاقة ألف كما رآه العميل في العينة");
    const B = body("B", "نص البطاقة باء كما رآه العميل في العينة");
    const C = body("C", "صف ليس على البطاقة ويطلب مكانا في الغرفة");
    const st = topic(2, { accepted_ids: ["A", "B"] }, [A, B]);
    const got = await run([st], "topic", [{ stage: st, rows: [C, A, B] }], reviewerOf({ C: true }, asked));
    expect(got.ids.sort()).toEqual(["A", "B"]);
    expect(got.ids).not.toContain("C");
    expect(got.billed).toBe(2);
  });

  it("i reserved card slots leave room for the card and one earlier yes", async () => {
    const asked: string[] = [];
    const A = body("A", "نص البطاقة ألف المحجوز في الغرفة");
    const B = body("B", "نص البطاقة باء المحجوز في الغرفة");
    const Cs = ["C1", "C2", "C3"].map((id) => body(id, `صف ${id} ليس على البطاقة ويأتي قبلها في الدفعة`));
    const st = topic(3, { accepted_ids: ["A", "B"] }, [A, B]);
    const got = await run([st], "topic", [{ stage: st, rows: [...Cs, A, B] }], reviewerOf({ C1: true, C2: true, C3: true }, asked));
    expect(got.ids.sort()).toEqual(["A", "B", "C1"]);
    expect(got.excluded.get("C2")).toBe("target_reached");
    expect(got.excluded.get("C3")).toBe("target_reached");
    expect(got.billed).toBe(3);
  });
});

describe("F4 raw same text, never across different authors", () => {
  const tweets = (columns = cols("id", "text", "link"), planned = 10) => stage({ key: "tweets", title_ar: "تغريدات", columns }, null, planned);
  const row = (id: string, text: string, extra: Record<string, unknown> = {}) => ({ id, text, link: `https://example.com/p?s=${id}`, ...extra });

  it("a the same author and the same text is one row", async () => {
    const st = tweets();
    const got = await run([st], "tweets", [{ stage: st, raw: true, rows: [row("a", T, { username: "u1" }), row("b", T, { username: "u1" })] }]);
    expect(got.ids).toEqual(["a"]);
    expect(got.duplicateTexts).toBe(1);
    expect(got.billed).toBe(1);
  });

  it("b two authors stay two rows", async () => {
    const st = tweets();
    const got = await run([st], "tweets", [{ stage: st, raw: true, rows: [row("a", T, { username: "u1" }), row("b", T, { username: "u2" })] }]);
    expect(got.ids).toEqual(["a", "b"]);
    expect(got.billed).toBe(2);
  });

  it("c an unknown author never merges", async () => {
    const st = tweets();
    const got = await run([st], "tweets", [{ stage: st, raw: true, rows: [row("a", T, { username: "u1" }), row("b", T)] }]);
    expect(got.ids).toEqual(["a", "b"]);
    expect(got.billed).toBe(2);
  });

  it("d two rows with no author stay two rows", async () => {
    const st = tweets();
    const got = await run([st], "tweets", [{ stage: st, raw: true, rows: [row("a", T), row("b", T)] }]);
    expect(got.ids).toEqual(["a", "b"]);
    expect(got.billed).toBe(2);
  });

  it("e a later repeat of the same author merges, a different author does not", async () => {
    const st = tweets();
    const got = await run([st], "tweets", [{ stage: st, raw: true, rows: [row("a", T, { username: "u1" }), row("b", T, { username: "u2" }), row("c", T, { username: "u1" })] }]);
    expect(got.ids).toEqual(["a", "b"]);
    expect(got.billed).toBe(2);
  });

  it("f the author key is read back from the stored row on the next batch", async () => {
    const st = tweets();
    const got = await run([st], "tweets", [
      { stage: st, raw: true, rows: [row("a", T, { username: "u1" })] },
      { stage: st, raw: true, rows: [row("b", T, { username: "u1" })] },
    ]);
    expect(got.ids).toEqual(["a"]);
    expect(got.billed).toBe(1);
  });

  it("g a second batch by a different author stays", async () => {
    const st = tweets();
    const got = await run([st], "tweets", [
      { stage: st, raw: true, rows: [row("a", T, { username: "u1" })] },
      { stage: st, raw: true, rows: [row("b", T, { username: "u2" })] },
    ]);
    expect(got.ids).toEqual(["a", "b"]);
    expect(got.billed).toBe(2);
  });

  it("h a second batch with no author stays", async () => {
    const st = tweets();
    const got = await run([st], "tweets", [
      { stage: st, raw: true, rows: [row("a", T, { username: "u1" })] },
      { stage: st, raw: true, rows: [row("b", T)] },
    ]);
    expect(got.ids).toEqual(["a", "b"]);
    expect(got.billed).toBe(2);
  });

  it("i a text under 12 letters has no key", async () => {
    const st = tweets();
    const short = "شكرا جزيلا";
    const got = await run([st], "tweets", [{ stage: st, raw: true, rows: [row("a", short, { username: "u1" }), row("b", short, { username: "u1" })] }]);
    expect(got.ids).toEqual(["a", "b"]);
    expect(got.billed).toBe(2);
  });

  it("j two child comments with the same text and author both stay", async () => {
    const post = stage({ key: "post", title_ar: "منشورات", deliver: false, columns: cols("id", "text") });
    const comments = stage({ key: "comments", title_ar: "تعليقات", parent_key: "post", columns: cols("id", "text") }, "post");
    const got = await run([post, comments], "comments", [
      { stage: post, raw: true, rows: [{ id: "p", text: "منشور أب طويل بما يكفي ليكون منشورا" }] },
      { stage: comments, raw: true, rows: [
        { id: "a", parent_id: "p", text: T, username: "u1" },
        { id: "b", parent_id: "p", text: T, username: "u1" },
      ] },
    ]);
    expect(got.ids.sort()).toEqual(["a", "b"]);
    expect(got.billed).toBe(2);
  });

  it("k non-raw mode still keeps one text as one item", async () => {
    const st = tweets();
    const got = await run([st], "tweets", [{ stage: st, raw: false, rows: [row("a", T, { username: "u1" }), row("b", T, { username: "u2" })] }]);
    expect(got.ids).toEqual(["a"]);
    expect(got.billed).toBe(1);
  });

  it("m the same author merges when the author field is also a column", async () => {
    const st = tweets(cols("id", "text", "link", "username"));
    const got = await run([st], "tweets", [{ stage: st, raw: true, rows: [row("a", T, { username: "u1" }), row("b", T, { username: "u1" })] }]);
    expect(got.ids).toEqual(["a"]);
    expect(got.billed).toBe(1);
  });

  it("e2 the same display name with two handles stays two rows", async () => {
    const st = tweets();
    const got = await run([st], "tweets", [{ stage: st, raw: true, rows: [
      row("a", T, { author: "Ahmed", username: "h1" }),
      row("b", T, { author: "Ahmed", username: "h2" }),
    ] }]);
    expect(got.ids).toEqual(["a", "b"]);
    expect(got.billed).toBe(2);
  });

  it.each([
    ["username @Bob", { username: "@Bob" }, "bob"],
    ["user number", { user: 5 }, "5"],
    ["reply user id is not an author key", { in_reply_to_user_id: "9" }, null],
    ["parent_author is not an author key", { parent_author: "x" }, null],
    ["id beats display name", { user_id: "7", author: "Bob" }, "7"],
    ["handle beats display name", { author: "Ahmed", username: "h1" }, "h1"],
  ] as const)("authorKeyOf %s", (_name, rowObj, expected) => {
    expect(authorKeyOf({ ...rowObj })).toBe(expected);
  });
});

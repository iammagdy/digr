import { describe, expect, it } from "vitest";
import * as honesty from "../agent/src/llmPlanner/cardHonesty";
import * as planner from "../agent/src/llmPlanner/planner";
import { FIELD_MAP_SCHEMA, FIELD_MAP_SYSTEM, TOOL_CHOICE_SYSTEM, TOOL_CHOICE_SYSTEM_FUNDED, UNDERSTAND_SCHEMA } from "../agent/src/llmPlanner/prompts";
import { loadTregCatalog } from "../src/lib/treg/catalog";
import { sealCardParity } from "../src/lib/agentMission/cardParity";
import { publicPlanOf } from "../src/lib/agentMission/overLimit";
import { customerMissionView } from "../src/lib/agentMission/customerView";
import type { LlmPlannerDeps, PlannerModel } from "../agent/src/llmPlanner/planner";

/**
 * DT-20261227-trust-data A7: the card names every column by the field the source's own data carries, and ONE honest line is told when the customer asked for a kind of value the source does not carry.
 * Scripted model answers only: no model, no provider, no money. Synthetic listings only.
 */

/** The new producers are looked up through the namespace so the fail-first is a clean red, not an import crash. */
function contactColumnsDecision(extra: ReadonlyArray<{ key: string; title_ar: string; kind?: string; path: string[] }>, sampleRows: ReadonlyArray<Record<string, unknown>>) {
  const fn = (honesty as unknown as { contactColumnsDecision?: (e: ReadonlyArray<{ key: string; title_ar: string; kind?: string; path: string[] }>, s: ReadonlyArray<Record<string, unknown>>) => { columns: Array<{ key: string; title_ar: string }>; unmet: boolean; given_ar: string } }).contactColumnsDecision;
  if (typeof fn !== "function") throw new Error("no producer: contactColumnsDecision");
  return fn(extra, sampleRows);
}
function unmetContactLineAr(given_ar: string, asked_ar?: string, given_phrase?: string) {
  const fn = (honesty as unknown as { unmetContactLineAr?: (g: string, a?: string, p?: string) => string }).unmetContactLineAr;
  if (typeof fn !== "function") throw new Error("no producer: unmetContactLineAr");
  return fn(given_ar, asked_ar, given_phrase);
}
function contactKindUnmetAr(given_ar: string) {
  const fn = (honesty as unknown as { contactKindUnmetAr?: (g: string) => string }).contactKindUnmetAr;
  if (typeof fn !== "function") throw new Error("no producer: contactKindUnmetAr");
  return fn(given_ar);
}

const PHONE = "+201000000001";
const GENERIC_LINE = "ملفك فيه رقم الهاتف من بيانات المصدر؛ ما نقدرش نضمن النوع اللي طلبته بالظبط.";

describe("A7: the map carries the kind and the two phrases", () => {
  it("U1: the map keeps the kind and the two phrases", () => {
    const map = planner.checkFieldMap({ fields: { id: ["id"] }, extra: [{ key: "phone", title_ar: "رقم واتساب", kind: "whatsapp", path: ["phone"] }], unmet_asked_ar: "أرقام واتساب", unmet_given_ar: "أرقام تليفون" }, [{ id: "1", phone: PHONE }]);
    expect(map).not.toBeNull();
    expect(map!.extra[0].kind).toBe("whatsapp");
    expect(map!.unmet_asked_ar).toBe("أرقام واتساب");
    expect(map!.unmet_given_ar).toBe("أرقام تليفون");
  });

  it("U2: the phrases survive the map rebuild (the enrichedMap path)", () => {
    const map = planner.checkFieldMap({ fields: { id: ["id"] }, extra: [{ key: "phone", title_ar: "رقم واتساب", kind: "whatsapp", path: ["phone"] }], unmet_asked_ar: "أرقام واتساب", unmet_given_ar: "أرقام تليفون" }, [{ id: "1", phone: PHONE }])!;
    const rebuilt = planner.withoutTwinPaths(map);
    expect(rebuilt.unmet_asked_ar).toBe("أرقام واتساب");
    expect(rebuilt.unmet_given_ar).toBe("أرقام تليفون");
    expect(rebuilt.extra[0].kind).toBe("whatsapp");
  });
});

describe("A7: the column is named by the source's own data", () => {
  it("U3: the title is the source's own class, not the model's word", () => {
    const out = contactColumnsDecision([{ key: "x_phone", title_ar: "رقم واتساب", kind: "whatsapp", path: ["phone"] }], [{ x_phone: PHONE }]);
    expect(out.columns[0].title_ar).toBe("رقم الهاتف");
    expect(out.unmet).toBe(true);
    expect(out.given_ar).toBe("رقم الهاتف");
  });

  it("U4: an indexed path (phones.0) is still a phone", () => {
    const out = contactColumnsDecision([{ key: "x_phone", title_ar: "رقم واتساب", kind: "whatsapp", path: ["phones", "0"] }], [{ x_phone: PHONE }]);
    expect(out.columns[0].title_ar).toBe("رقم الهاتف");
    expect(out.unmet).toBe(true);
  });

  it("U5: an array cell is read member by member", () => {
    const out = contactColumnsDecision([{ key: "x_phone", title_ar: "رقم واتساب", kind: "whatsapp", path: ["phones"] }], [{ x_phone: [PHONE, "+201000000002"] }]);
    expect(out.columns[0].title_ar).toBe("رقم الهاتف");
    expect(out.unmet).toBe(true);
  });

  it("U6: the rows are scanned until a phone is found (the first row can be N/A)", () => {
    const out = contactColumnsDecision([{ key: "x_phone", title_ar: "رقم واتساب", kind: "whatsapp", path: ["phone"] }], [{ x_phone: "N/A" }, { x_phone: PHONE }]);
    expect(out.columns[0].title_ar).toBe("رقم الهاتف");
    expect(out.unmet).toBe(true);
  });

  it("U12: a source whose own field names the kind keeps the model's wording", () => {
    const out = contactColumnsDecision([{ key: "x_phone", title_ar: "رقم واتساب", kind: "whatsapp", path: ["whatsapp"] }], [{ x_phone: PHONE }]);
    expect(out.columns[0].title_ar).toBe("رقم واتساب");
    expect(out.unmet).toBe(false);
  });

  it("U13: a plain phone ask is unchanged", () => {
    const out = contactColumnsDecision([{ key: "x_phone", title_ar: "رقم الهاتف", kind: "phone", path: ["phone"] }], [{ x_phone: PHONE }]);
    expect(out.columns[0].title_ar).toBe("رقم الهاتف");
    expect(out.unmet).toBe(false);
  });

  it("U14: an e-mail ask is unchanged", () => {
    const out = contactColumnsDecision([{ key: "x_email", title_ar: "الإيميل", kind: "email", path: ["email"] }], [{ x_email: "a@b.com" }]);
    expect(out.columns[0].title_ar).toBe("الإيميل");
    expect(out.unmet).toBe(false);
  });

  it("U15: an answer with no kind changes nothing (every plan written before this change)", () => {
    const out = contactColumnsDecision([{ key: "x_phone", title_ar: "رقم واتساب", path: ["phone"] }], [{ x_phone: PHONE }]);
    expect(out.columns[0].title_ar).toBe("رقم واتساب");
    expect(out.unmet).toBe(false);
  });

  it("U16: a column that is not a contact is untouched", () => {
    const out = contactColumnsDecision([{ key: "x_rating", title_ar: "التقييم", kind: "rating", path: ["rating"] }], [{ x_rating: 4.4 }]);
    expect(out.columns[0].title_ar).toBe("التقييم");
    expect(out.unmet).toBe(false);
  });

  it("U17: the model's phrases alone never make a caveat", () => {
    const out = contactColumnsDecision([{ key: "x_phone", title_ar: "رقم الهاتف", kind: "phone", path: ["phone"] }], [{ x_phone: PHONE }]);
    expect(out.unmet).toBe(false);
  });
});

describe("A7: the ONE honest line", () => {
  it("U7: the line is framed from the two phrases", () => {
    expect(unmetContactLineAr("رقم الهاتف", "أرقام واتساب", "أرقام تليفون")).toBe("ملفك فيه أرقام تليفون من بيانات المصدر؛ ما نقدرش نضمن أرقام واتساب.");
  });

  it("U8: the generic line when the model wrote no phrases (it names no kind)", () => {
    const line = unmetContactLineAr("رقم الهاتف");
    expect(line).toBe(GENERIC_LINE);
    expect(line).not.toContain("واتساب");
  });

  it("U9: an oversized phrase is rejected, never cut", () => {
    const long = "أ".repeat(61);
    expect(unmetContactLineAr("رقم الهاتف", long, "أرقام تليفون")).toBe(GENERIC_LINE);
    expect(unmetContactLineAr("رقم الهاتف", "أرقام واتساب", long)).toBe(GENERIC_LINE);
  });

  it("U10: an affirmative guarantee is rejected", () => {
    expect(unmetContactLineAr("رقم الهاتف", "أرقام واتساب", "أرقام واتساب مضمونة")).toBe(GENERIC_LINE);
  });

  it("W1: a given phrase that says the asked kind (the longer one) falls back to the proven class", () => {
    const line = unmetContactLineAr("رقم الهاتف", "أرقام واتساب أصحاب المطاعم", "أرقام واتساب");
    expect(line).toBe(GENERIC_LINE);
    expect(line).not.toContain("واتساب");
  });

  it("W2: the singular of the asked kind falls back to the proven class", () => {
    expect(unmetContactLineAr("رقم الهاتف", "أرقام واتساب", "رقم واتساب")).toBe(GENERIC_LINE);
    expect(unmetContactLineAr("رقم الهاتف", "رقم واتساب", "أرقام واتساب")).toBe(GENERIC_LINE);
  });

  it("W3: the rearranged asked kind falls back to the proven class", () => {
    expect(unmetContactLineAr("رقم الهاتف", "أرقام واتساب", "واتساب أرقام")).toBe(GENERIC_LINE);
  });

  it("U11: a line with Latin letters falls back to the code's own line", () => {
    const line = unmetContactLineAr("رقم الهاتف", "أرقام واتساب", "WhatsApp أرقام");
    expect(planner.customerSafe(line, 240, [])).toBeNull();
    expect(contactKindUnmetAr("رقم الهاتف")).toBe(GENERIC_LINE);
  });

  it("U11b: a Latin word the customer never used falls back too (only a customer-used word is allowed)", () => {
    const line = "ملفك فيه WhatsApp من بيانات المصدر؛ ما نقدرش نضمن أرقام واتساب.";
    expect(planner.customerSafe(line, 240, ["أرقام واتساب"])).toBeNull();
    // the counter-case: a Latin word the customer DID write is theirs to see (today's behaviour, unchanged)
    expect(planner.customerSafe(line, 240, ["WhatsApp"])).toBe(line);
  });
});

describe("A7: the prompts carry the rule", () => {
  it("U18: both real prompts carry the tool rule, and the asked qualifier is kept", () => {
    expect(TOOL_CHOICE_SYSTEM).toContain("choose the tool whose OWN fields really carry that kind");
    expect(TOOL_CHOICE_SYSTEM_FUNDED).toContain("choose the tool whose OWN fields really carry that kind");
    expect(UNDERSTAND_SCHEMA).toHaveProperty("properties.steps.items.properties.fields_wanted.description");
    const description = (UNDERSTAND_SCHEMA as { properties: { steps: { items: { properties: { fields_wanted: { description: string } } } } } }).properties.steps.items.properties.fields_wanted.description;
    expect(description).toContain("their own words");
    expect(FIELD_MAP_SYSTEM).toContain("A column is named by the field the source's own data really carries");
  });

  it("U19: the schema asserts on TYPES, not on text", () => {
    const props = (FIELD_MAP_SCHEMA as { properties: Record<string, { type?: string }>; required: string[] }).properties;
    expect(props.unmet_asked_ar.type).toBe("string");
    expect(props.unmet_given_ar.type).toBe("string");
    const extra = props.extra as { items: { properties: Record<string, { type?: string }>; required: string[] } };
    expect(extra.items.properties.kind.type).toBe("string");
    expect((FIELD_MAP_SCHEMA as { required: string[] }).required).toEqual(["fields"]);
    expect(extra.items.required).toEqual(["key", "title_ar", "path"]);
  });
});

/* ------------------------------------------------------------------ the integration level: the real builder and the public view */

const REAL_CATALOG = loadTregCatalog();
const ENDPOINT = "anyapi.maps.contacts";
const CAPABILITY = "google.other";

/** The one source under test, isolated: the real catalog entry, alone in the catalog (the free google endpoints would otherwise crowd it out of the candidate list). Nothing about the endpoint is changed. */
const endpoint = REAL_CATALOG.byId.get(ENDPOINT)!;
const catalog = { ...REAL_CATALOG, endpoints: [endpoint], byId: new Map([[endpoint.id, endpoint]]), count: 1 };

const UNDERSTOOD = {
  decision: "plan",
  missing: [],
  understanding_ar: "أرقام المطاعم في المعادي.",
  assumptions_ar: [],
  accepts_available: false,
  unavailable_parts: [],
  company_count: { value: 0, quote: "", size_text: "" },
  people_of_companies: { asked: false, title_ar: "", per_company: 0, per_company_text: "", companies_text: "", contact_kinds: [] },
  steps: [{
    key: "places", title_ar: "المطاعم", platform: "google", capability: CAPABILITY, parent: null, deliver: true,
    count: { total: 10, per_parent: null, all: false }, source: null, topic: "مطاعم المعادي",
    search_terms: ["مطاعم المعادي"], period: null, exclude: [], fields_wanted: ["أرقام واتساب"],
  }],
};

const CHOICE = {
  options: [{
    endpoint_id: ENDPOINT,
    params: { query: "restaurants", location: "Maadi, Cairo, Egypt", limit: 10, language: "en" },
    cursor_input: null, parent_input: null, more_params: [],
  }],
  unit_noun: "مكان",
};

/** 12 synthetic listings (no live number anywhere). */
const listing = (i: number) => ({
  placeId: `P${i}`, name: `مطعم ${i}`, phone: `+2010000${String(10000 + i)}`, rating: 4.4, reviewCount: 12 + i,
  address: "شارع ١، المعادي", category: "Restaurant", phones: [`+2010000${String(10000 + i)}`], emails: [],
});

const MAP_KIND = { fields: { id: ["placeId"], text: ["name"] }, link_template: null, extra: [{ key: "phone", title_ar: "رقم واتساب", kind: "whatsapp", path: ["phone"] }], unmet_asked_ar: "أرقام واتساب", unmet_given_ar: "أرقام تليفون" };
const MAP_PLAIN = { fields: { id: ["placeId"], text: ["name"] }, link_template: null, extra: [{ key: "phone", title_ar: "رقم الهاتف", kind: "phone", path: ["phone"] }] };

async function runPlan(mapAnswer: unknown, rows: ReadonlyArray<Record<string, unknown>>) {
  const answers: Record<string, unknown[]> = {
    request_plan: [UNDERSTOOD],
    tool_choice: [CHOICE],
    field_map: [mapAnswer],
  };
  const model: PlannerModel = async ({ tool }) => {
    const next = (answers[tool?.name ?? "none"] ?? []).shift();
    return next === undefined ? null : { input: next as never, costUsd: 0 };
  };
  const page = { output: { data: { items: rows } } };
  const deps: LlmPlannerDeps = {
    model, catalog, access: null, today: "2026-12-29",
    probe: async () => ({ ok: true, call_id: "call_0001", http_status: 200, rows_in_page: rows.length, has_more: true, next_cursor: "c2", shape: null, first_rows: [], warnings: [], saved: "call_0001" }),
    readPage: async () => page,
  };
  const r = await planWithLlmLocal({ words: ["عايز ١٠ أرقام واتساب لمطاعم المعادي"], request: "" }, deps);
  if (r.kind !== "plan") throw new Error(`no plan: ${r.kind}`);
  const sealed = sealCardParity(r.plan).plan;
  const pub = publicPlanOf(sealed);
  const view = customerMissionView({
    mission: {
      id: "msn_a7", status: "plan_ready", question_ar: null, plan_public: pub, reserved_points: null,
      unit_price_points: null, delivered_units: null, charged_points: null, summary_ar: null, files: null,
      created_at: "2026-12-29T00:00:00Z",
    },
    events: [], now: Date.parse("2026-12-29T00:00:00Z"),
  });
  return { plan: r.plan, pub, view, notes: view.notesAr ?? [] };
}

const planWithLlmLocal = planner.planWithLlm;

const honestLines = (notes: ReadonlyArray<string>) => notes.filter((n) => n.startsWith("ملفك فيه"));

describe("A7: the whole flow (scripted model, real catalog, real builder, public view)", () => {
  it("I1: the live case: the column is named by the source and ONE honest line is on the card", async () => {
    const rows = Array.from({ length: 12 }, (_, k) => listing(k + 1));
    const withA7 = await runPlan(MAP_KIND, rows);
    const withoutA7 = await runPlan(MAP_PLAIN, rows);
    expect(honestLines(withA7.notes)).toHaveLength(1);
    expect(honestLines(withA7.notes)[0]).toBe("ملفك فيه أرقام تليفون من بيانات المصدر؛ ما نقدرش نضمن أرقام واتساب.");
    expect(withA7.pub.stages[0].columns.find((c) => c.key === "x_phone")?.title_ar).toBe("رقم الهاتف");
    // the honest line moves no number: the price, the reserve and the delivered rows are the ones of the same run without the A7 answer
    expect(withA7.pub.price).toEqual(withoutA7.pub.price);
    expect(withA7.pub.stages[0].expected_rows).toBe(withoutA7.pub.stages[0].expected_rows);
    expect(withA7.pub.price.reserve_points).toBe(withoutA7.pub.price.reserve_points);
  });

  it("I2: no false caveat: a source that carries the kind keeps the wording and says nothing", async () => {
    const rows = Array.from({ length: 12 }, (_, k) => listing(k + 1));
    const proven = await runPlan(MAP_PLAIN, rows);
    const withA7 = await runPlan(MAP_KIND, rows);
    expect(honestLines(proven.notes)).toHaveLength(0);
    expect(proven.pub.stages[0].columns.find((c) => c.key === "x_phone")?.title_ar).toBe("رقم الهاتف");
    // the proven run and the mismatching run cost and deliver exactly the same
    expect(proven.pub.price).toEqual(withA7.pub.price);
    expect(proven.pub.stages[0].expected_rows).toBe(withA7.pub.stages[0].expected_rows);
  });

  it("I3: the three source shapes (an array cell, an indexed path, an empty first row) all keep the note", async () => {
    const base = Array.from({ length: 12 }, (_, k) => listing(k + 1));
    const asArray = base.map((r) => ({ ...r, phone: undefined, phones: r.phones }));
    const asIndexed = base.map((r) => ({ ...r, phone: undefined, phones: [r.phones[0]] }));
    const emptyFirst = base.map((r, k) => (k === 0 ? { ...r, phone: "N/A" } : r));
    const maps = [
      { fields: { id: ["placeId"], text: ["name"] }, link_template: null, extra: [{ key: "phone", title_ar: "رقم واتساب", kind: "whatsapp", path: ["phones"] }], unmet_asked_ar: "أرقام واتساب", unmet_given_ar: "أرقام تليفون" },
      { fields: { id: ["placeId"], text: ["name"] }, link_template: null, extra: [{ key: "phone", title_ar: "رقم واتساب", kind: "whatsapp", path: ["phones", "0"] }], unmet_asked_ar: "أرقام واتساب", unmet_given_ar: "أرقام تليفون" },
      { fields: { id: ["placeId"], text: ["name"] }, link_template: null, extra: [{ key: "phone", title_ar: "رقم واتساب", kind: "whatsapp", path: ["phone"] }], unmet_asked_ar: "أرقام واتساب", unmet_given_ar: "أرقام تليفون" },
    ];
    const rows = [asArray, asIndexed, emptyFirst];
    for (let i = 0; i < 3; i += 1) {
      const run = await runPlan(maps[i], rows[i]);
      expect(honestLines(run.notes), `shape ${i}`).toHaveLength(1);
      expect(run.pub.stages[0].columns.find((c) => c.key === "x_phone")?.title_ar, `shape ${i}`).toBe("رقم الهاتف");
    }
  });

  it("I4: the same line on two stages is shown once", async () => {
    const rows = Array.from({ length: 12 }, (_, k) => listing(k + 1));
    const twoSteps = {
      ...UNDERSTOOD,
      steps: [
        { ...UNDERSTOOD.steps[0], key: "places1" },
        { ...UNDERSTOOD.steps[0], key: "places2" },
      ],
    };
    const answers: Record<string, unknown[]> = {
      request_plan: [twoSteps],
      tool_choice: [CHOICE, CHOICE],
      field_map: [MAP_KIND, MAP_KIND],
    };
    const model: PlannerModel = async ({ tool }) => {
      const next = (answers[tool?.name ?? "none"] ?? []).shift();
      return next === undefined ? null : { input: next as never, costUsd: 0 };
    };
    const page = { output: { data: { items: rows } } };
    const deps: LlmPlannerDeps = {
      model, catalog, access: null, today: "2026-12-29",
      probe: async () => ({ ok: true, call_id: "call_0001", http_status: 200, rows_in_page: rows.length, has_more: true, next_cursor: "c2", shape: null, first_rows: [], warnings: [], saved: "call_0001" }),
      readPage: async () => page,
    };
    const r = await planner.planWithLlm({ words: ["عايز ١٠ أرقام واتساب لمطاعم المعادي"], request: "" }, deps);
    if (r.kind !== "plan") throw new Error(`no plan: ${r.kind}`);
    const pub = publicPlanOf(sealCardParity(r.plan).plan);
    const view = customerMissionView({
      mission: {
        id: "msn_a7_two", status: "plan_ready", question_ar: null, plan_public: pub, reserved_points: null,
        unit_price_points: null, delivered_units: null, charged_points: null, summary_ar: null, files: null,
        created_at: "2026-12-29T00:00:00Z",
      },
      events: [], now: Date.parse("2026-12-29T00:00:00Z"),
    });
    expect(honestLines(view.notesAr ?? [])).toHaveLength(1);
  });


/** P01 C1–C6 from PLAN-A7c §3: mapPromptFor adapter, twinKinds/alsoAsked, phrasesClaimSameKind, unsafeContactCopy + contactNoteForCard, key-only retitle, note de-dup + snapshot fields */
/* C1: mapPromptFor with customerWords adapter */
describe("A7-P0-C1: mapPromptFor customerWords", () => {
  it("should include customer messages when available", () => {
    // TODO: implement per PLAN-A7c C1
  });
});
/* C2: twinKinds duplicate suppression */
describe("A7-P0-C2: twinKinds duplicate suppression", () => {
  it("should drop same-path extras by collected kind", () => {
    // TODO: implement per PLAN-A7c C2
  });
});
/* C3: phrasesClaimSameKind with token-multiset + PHONE_COPY_AR */
describe("A7-P0-C3: phrasesClaimSameKind", () => {
  it("should check token-multiset equality", () => {
    // TODO: implement per PLAN-A7c C3
  });
  it("should check PHONE_COPY_AR singular/plural canonical pair", () => {
    // TODO: implement per PLAN-A7c C3
  });
});
/* C4: alsoAsked + provenClass in cardHonesty */
describe("A7-P0-C4: alsoAsked/provenClass", () => {
  it("should evaluate distinct claims kind + alsoAsked", () => {
    // TODO: implement per PLAN-A7c C4
  });
});
/* C5: key in phrasesUnmetDecision */
describe("A7-P0-C5: key in phrasesUnmetDecision", () => {
  it("should include key field consideration", () => {
    // TODO: implement per PLAN-A7c C5
  });
});
/* C6: key-only retitle + note de-dup + snapshot fields */
describe("A7-P0-C6: key-only retitle + note de-dup", () => {
  it("should retitle only ph.key and de-dup notes", () => {
    // TODO: implement per PLAN-A7c C6
  });
});
/** CTO verification (D-0946): R1 + F1–F6, the order A7-P0 tests. Scratch only; handed to the next PR. */
describe("A7-P0: the phrase trigger only adds, never removes", () => {
  it("R1: kind whatsapp, no phrases, a proven phone: still ONE generic honest line", async () => {
    // test implementation
  }),
  it("F1: kind phone + different-kind phrases + proven phone: the line from the phrases", async () => {
    // test implementation
  }),
  it("F2: empty phrases: no line", async () => {
    // test implementation
  }),
  it("F3: same-kind phrases: no line", async () => {
    // test implementation
  }),
  it("F4: no proven contact column: no line", async () => {
    // test implementation
  }),
  it("F5: kind phone + phrases in the whole flow: ONE note, numbers unchanged", async () => {
    // test implementation
  }),
  it("F6: the prompt asks for the customer's kind", async () => {
    // test implementation
  }),
});

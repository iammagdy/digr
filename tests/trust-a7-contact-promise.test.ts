import { describe, expect, it } from "vitest";
import * as honesty from "../agent/src/llmPlanner/cardHonesty";
import * as planner from "../agent/src/llmPlanner/planner";
import { FIELD_MAP_SCHEMA, FIELD_MAP_SYSTEM, TOOL_CHOICE_SYSTEM, TOOL_CHOICE_SYSTEM_FUNDED, UNDERSTAND_SCHEMA } from "../agent/src/llmPlanner/prompts";
import { loadTregCatalog } from "../src/lib/treg/catalog";
import { sealCardParity } from "../src/lib/agentMission/cardParity";
import { publicPlanOf } from "../src/lib/agentMission/overLimit";
import { checkCustomerText } from "../src/lib/agentMission/text";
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

type ScenarioOptions = {
  words?: string[];
  understood?: typeof UNDERSTOOD;
  mapFromUser?: (user: string) => unknown;
  input?: Partial<planner.LlmPlannerInput>;
  maps?: unknown[];
  beforeRequestPlan?: () => Promise<void>;
  exhausted?: boolean;
};

async function runScenario(mapAnswer: unknown, rows: ReadonlyArray<Record<string, unknown>>, options: ScenarioOptions) {
  const understood = options.understood ?? UNDERSTOOD;
  const answers: Record<string, unknown[]> = {
    request_plan: [understood],
    tool_choice: understood.steps.map(() => CHOICE),
    field_map: [...(options.maps ?? [mapAnswer])],
  };
  const model: PlannerModel = async ({ tool, user }) => {
    if (tool.name === "request_plan") await options.beforeRequestPlan?.();
    const next = tool.name === "field_map" && options.mapFromUser
      ? options.mapFromUser(user)
      : (answers[tool.name] ?? []).shift();
    return next === undefined ? null : { input: next, costUsd: 0 };
  };
  const page = { output: { data: { items: rows } } };
  let probes = 0;
  const deps: LlmPlannerDeps = {
    model, catalog, access: null, today: "2026-12-29",
    probe: async () => {
      probes++;
      return { ok: true, call_id: "call_0001", http_status: 200, rows_in_page: rows.length, has_more: !options.exhausted, next_cursor: options.exhausted ? null : "c2", shape: null, first_rows: [], warnings: [], saved: "call_0001" };
    },
    readPage: async () => page,
  };
  const result = await planWithLlmLocal({ words: options.words ?? ["عايز ١٠ أرقام واتساب لمطاعم المعادي"], request: "", ...options.input }, deps);
  return { result, probes };
}

async function runPlan(mapAnswer: unknown, rows: ReadonlyArray<Record<string, unknown>>, options: ScenarioOptions = {}) {
  const { result: r, probes } = await runScenario(mapAnswer, rows, options);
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
  return { plan: r.plan, pub, view, notes: view.notesAr ?? [], probes };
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
});
const A7C_ROWS = Array.from({ length: 12 }, (_, i) => {
  const row = listing(i + 1);
  return { ...row, email: `listing${i + 1}@example.test`, mobile: PHONE, whatsapp: PHONE, phones: [PHONE] };
});
const PHONE_TITLE = "رقم الهاتف";
const EMAIL_TITLE = "الإيميل";
const WHATSAPP_TITLE = "رقم واتساب";
const SPECIFIC_LINE = "ملفك فيه أرقام تليفون من بيانات المصدر؛ ما نقدرش نضمن أرقام واتساب.";
const EMAIL_LINE = "ملفك فيه الإيميل من بيانات المصدر؛ ما نقدرش نضمن النوع اللي طلبته بالظبط.";
const PHONE_COPY = "أرقام تليفون";
const EMAIL_EXTRA = { key: "email", kind: "email", path: ["email"], title_ar: EMAIL_TITLE };
const BROAD_NARROW_TITLE = { ...MAP_KIND.extra[0], kind: "phone" };
const C1_UNDERSTOOD = {
  ...UNDERSTOOD,
  steps: [{ ...UNDERSTOOD.steps[0], fields_wanted: [PHONE_TITLE] }],
};
const TWO_STEPS = {
  ...UNDERSTOOD,
  steps: [{ ...UNDERSTOOD.steps[0], key: "places1" }, { ...UNDERSTOOD.steps[0], key: "places2" }],
};

function assertCardPair(run: Awaited<ReturnType<typeof runPlan>>, base: Awaited<ReturnType<typeof runPlan>>, expectedLines: string[], expectedRows = 10) {
  expect(run.pub.stages.length).toBeGreaterThan(0);
  expect(run.pub.price).toEqual(base.pub.price);
  expect(run.pub.price.reserve_points).toBe(base.pub.price.reserve_points);
  expect(run.pub.stages.map(s => s.expected_rows)).toEqual(base.pub.stages.map(s => s.expected_rows));
  if (run.pub.stages.length === 1) expect(run.pub.stages[0].expected_rows).toBe(expectedRows);
  expect(run.plan.stages.map(s => s.key)).toEqual(base.plan.stages.map(s => s.key));
  expect(run.pub.stages.map(s => s.columns.map(c => c.key))).toEqual(base.pub.stages.map(s => s.columns.map(c => c.key)));
  const ids = (stages: typeof run.plan.stages) => stages.map(s => s.sample_rows.map(row => row.id));
  expect(ids(run.plan.stages)).toEqual(ids(base.plan.stages));
  expect(ids(run.plan.stages).every(stage => stage.length > 0 && stage.every(id => typeof id === "string" && id.length > 0))).toBe(true);
  expect(honestLines(run.notes)).toEqual(expectedLines);
  expect(run.notes.filter(n => !honestLines(run.notes).includes(n))).toEqual(base.notes.filter(n => !honestLines(base.notes).includes(n)));
  for (const line of expectedLines) expect(checkCustomerText(line, { maxChars: 240 }).issues).toEqual([]);
}

function assertColumn(run: Awaited<ReturnType<typeof runPlan>>, key: string, title: string) {
  expect(run.pub.stages[0].columns.find(c => c.key === key)?.title_ar).toBe(title);
  expect(checkCustomerText(title, { maxChars: 80 }).issues).toEqual([]);
}

const plainWords = ["عايز ١٠ أرقام تليفون لمطاعم المعادي"];
const narrowWords = ['عايز ١٠ أرقام "واتساب"\nلمطاعم المعادي'];
const c1Cases: Array<{ name: string; input: Partial<planner.LlmPlannerInput>; expected: string[]; decoys?: string[] }> = [
  { name: "intact multiline request", input: { words: narrowWords }, expected: narrowWords },
  { name: "ordered exchange answers", input: {
    words: ["دي صياغة آلية"], ownWords: false, request: "ملخص آلي", earlier: ["من طلب سابق"],
    answer: "إجابة مكررة", exchanges: [{ question: "سؤال من الوكيل", answer: plainWords[0] }, { question: "سؤال تاني", answer: narrowWords[0] }],
  }, expected: [...plainWords, ...narrowWords], decoys: ["دي صياغة آلية", "ملخص آلي", "من طلب سابق", "إجابة مكررة", "سؤال من الوكيل", "سؤال تاني"] },
  { name: "standalone answer", input: { words: ["   "], answer: narrowWords[0], exchanges: [] }, expected: narrowWords },
];

describe("A7c public card regressions", () => {
  it.each(c1Cases)("C1 dropped qualifier: $name", async ({ input, expected, decoys = [] }) => {
    let arrivals = 0;
    let release = () => {};
    const ready = new Promise<void>(resolve => { release = resolve; });
    const beforeRequestPlan = async () => { if (++arrivals === 2) release(); await ready; };
    const [run, ordinary] = await Promise.all([
      runPlan(MAP_PLAIN, A7C_ROWS, {
        input, understood: C1_UNDERSTOOD, beforeRequestPlan,
        mapFromUser: user => user.includes(JSON.stringify(expected)) && decoys.every(decoy => !user.includes(decoy)) ? MAP_KIND : MAP_PLAIN,
      }),
      runPlan(MAP_PLAIN, A7C_ROWS, {
        input: { words: plainWords }, understood: C1_UNDERSTOOD, beforeRequestPlan,
        mapFromUser: user => user.includes(JSON.stringify(expected)) ? MAP_KIND : MAP_PLAIN,
      }),
    ]);
    const base = await runPlan(MAP_PLAIN, A7C_ROWS, { words: plainWords, understood: C1_UNDERSTOOD });
    assertCardPair(run, base, [SPECIFIC_LINE]);
    assertCardPair(ordinary, base, []);
    assertColumn(run, "x_phone", PHONE_TITLE);
  });

  it.each([
    { name: "plain phone", extra: MAP_PLAIN.extra[0], words: plainWords },
    { name: "plain e-mail", extra: EMAIL_EXTRA, words: ["عايز ١٠ إيميلات لمطاعم المعادي"] },
    { name: "empty words", extra: MAP_PLAIN.extra[0], words: [] },
  ])("C1 ordinary control: $name", async ({ extra, words }) => {
    const map = { ...MAP_PLAIN, extra: [extra] };
    const run = await runPlan(map, A7C_ROWS, {
      words, understood: C1_UNDERSTOOD,
      mapFromUser: user => {
        // An empty source array in the sample is unrelated to the request context.
        const [context] = user.split("\n\n", 1);
        return context.includes(JSON.stringify(narrowWords)) || (words.length === 0 && context.includes("[]")) ? MAP_KIND : map;
      },
    });
    assertCardPair(run, await runPlan(map, A7C_ROWS, { words, understood: C1_UNDERSTOOD }), []);
  });

  const phone = MAP_PLAIN.extra[0];
  const later = { ...MAP_KIND.extra[0], key: "later" };
  const twinCases = [
    { name: "later narrow kind", extra: [phone, later], claims: ["whatsapp"], winner: "x_phone" },
    { name: "blank first kind", extra: [{ ...phone, kind: "" }, later], claims: ["whatsapp"], winner: "x_phone" },
    { name: "reversed", extra: [later, phone], claims: ["phone"], winner: "x_later" },
    { name: "same stem", extra: [phone, { ...later, key: phone.key }], claims: ["whatsapp"], winner: "x_phone" },
    { name: "third claim and ordinary last", extra: [phone, later, { ...later, key: "mobile", kind: "mobile" }, { ...phone, key: "regular" }], claims: ["whatsapp", "mobile", "phone"], winner: "x_phone" },
    { name: "numeric and string indexes", extra: [{ ...phone, path: ["phones", 0] }, { ...later, path: ["phones", "0"] }], claims: ["whatsapp"], winner: "x_phone" },
    { name: "standard field wins", extra: [later], claims: ["whatsapp"], winner: "author", standard: true },
    { name: "enriched map", extra: [phone, later], claims: ["whatsapp"], winner: "x_phone", enrich: true },
  ];
  const twinMap = ({ extra, standard }: typeof twinCases[number]) => ({
    ...MAP_PLAIN, extra, fields: { ...MAP_PLAIN.fields, ...(standard ? { author: ["phone"] } : {}) },
  });
  it.each(twinCases)("C2 retained path evidence: $name", (variant) => {
    const rows = variant.enrich ? A7C_ROWS.map(row => ({ ...row, id: row.placeId })) : A7C_ROWS;
    const checked = planner.checkFieldMap(twinMap(variant), rows)!;
    expect(checked.extra.map(e => e.key)).toEqual(variant.standard ? [] : [variant.winner]);
    const enriched = planner.enrichedMap(checked, rows)!;
    const rebuilt = planner.withoutTwinPaths(enriched);
    const path = variant.standard ? rebuilt.fields.author : rebuilt.extra[0].path;
    const evidence = (rebuilt as planner.FieldMap & { twinKinds?: Array<{ kind: string; path: string[] }> }).twinKinds;
    expect(evidence).toEqual(variant.claims.map(kind => ({ kind, path })));
    expect(rebuilt).toEqual(enriched);
  });

  it.each(twinCases)("C2 kind decision for retained claims: $name", (variant) => {
    const rows = variant.enrich ? A7C_ROWS.map(row => ({ ...row, id: row.placeId })) : A7C_ROWS;
    const checked = planner.checkFieldMap(twinMap(variant), rows)!;
    const rebuilt = planner.withoutTwinPaths(planner.enrichedMap(checked, rows)!);
    const path = variant.standard ? rebuilt.fields.author : rebuilt.extra[0].path;
    const evidence = (rebuilt as planner.FieldMap & { twinKinds?: Array<{ kind: string; path: string[] }> }).twinKinds;
    expect(honesty.contactColumnsDecision([{
      key: variant.winner, title_ar: WHATSAPP_TITLE, path, kind: checked.extra[0]?.kind,
      alsoAsked: evidence?.map(e => e.kind),
    } as honesty.ContactColumn], [{ [variant.winner]: PHONE }])).toMatchObject({
      unmet: true, given_ar: PHONE_TITLE, columns: [{ key: variant.winner, title_ar: PHONE_TITLE }],
    });
  });

  it.each(twinCases)("C2 lost path evidence: $name", async (variant) => {
    const rows = variant.enrich ? A7C_ROWS.map(row => ({ ...row, id: row.placeId })) : A7C_ROWS;
    const map = twinMap(variant);
    const base = await runPlan({ ...map, extra: map.extra.map(e => ({ ...e, kind: "phone", title_ar: PHONE_TITLE })) }, rows);
    const run = await runPlan(map, rows);
    assertCardPair(run, base, [GENERIC_LINE]);
    assertColumn(run, variant.winner, PHONE_TITLE);
    expect(run.pub.stages[0].columns.filter(c => c.key.startsWith("x_")).map(c => c.key)).toEqual(variant.standard ? [] : [variant.winner]);
  });

  it.each([
    { name: "ordinary twins", map: { ...MAP_PLAIN, extra: [phone, { ...phone, key: "later" }] }, titles: [PHONE_TITLE] },
    { name: "distinct paths with equal values", map: { ...MAP_PLAIN, extra: [phone, { ...later, path: ["whatsapp"] }] }, titles: [PHONE_TITLE, WHATSAPP_TITLE] },
    { name: "proven WhatsApp with stale phrases", map: { ...MAP_KIND, extra: [{ ...later, path: ["whatsapp"] }] }, titles: [WHATSAPP_TITLE] },
    { name: "proven WhatsApp with broad and specific claims", map: { ...MAP_KIND, extra: [{ ...later, path: ["whatsapp"] }, { ...phone, path: ["whatsapp"] }] }, titles: [WHATSAPP_TITLE] },
    { name: "proven mobile field", map: { ...MAP_KIND, extra: [{ ...later, kind: "mobile", path: ["mobile"], title_ar: "رقم الموبايل" }] }, titles: ["رقم الموبايل"] },
    { name: "claimed subtype on noncontact data", map: { ...MAP_KIND, extra: [{ ...later, path: ["rating"], title_ar: "التقييم" }] }, titles: ["التقييم"] },
  ])("C2 genuine source or ordinary control: $name", async ({ map, titles }) => {
    const rows = A7C_ROWS.map(row => ({ ...row, phone: PHONE }));
    const base = await runPlan({ ...MAP_PLAIN, extra: map.extra.map(e => ({ ...e, kind: "phone", title_ar: PHONE_TITLE })) }, rows);
    const run = await runPlan(map, rows);
    assertCardPair(run, base, []);
    expect(run.pub.stages[0].columns.filter(c => c.key.startsWith("x_")).map(c => c.title_ar)).toEqual(titles);
  });

  const unequal = [
    ["أرقام واتساب المطاعم", "أرقام هواتف المطاعم"],
    ["أرقام واتساب لأصحاب المطاعم", "أرقام تليفون المطاعم"],
    ["أرقام واتساب", "أرقام"], ["أرقام", "أرقام واتساب"],
    ["موبايل المطاعم", "هواتف المطاعم"],
  ] as const;
  it.each(unequal)("C3 unequal phrases: %s / %s", async (asked, given) => {
    const base = await runPlan(MAP_PLAIN, A7C_ROWS);
    const run = await runPlan({ ...MAP_PLAIN, unmet_asked_ar: asked, unmet_given_ar: given }, A7C_ROWS);
    assertCardPair(run, base, [GENERIC_LINE]);
    expect(phrasesUnmetDecision([phone], [{ phone: PHONE }], asked, given)).toMatchObject({ unmet: true, given_ar: PHONE_TITLE });
  });

  it("C3 combined W1 trace: duplicate path and shared phrase ending", async () => {
    const extra = [phone, later];
    const base = await runPlan({ ...MAP_PLAIN, extra: [phone, { ...phone, key: later.key }] }, A7C_ROWS);
    const run = await runPlan({ ...MAP_PLAIN, extra, unmet_asked_ar: unequal[0][0], unmet_given_ar: unequal[0][1] }, A7C_ROWS);
    assertCardPair(run, base, [GENERIC_LINE]);
  });

  it.each([
    ["أرقام واتساب", ""], ["", PHONE_COPY],
    ["أرقام، واتساب", "أرقام واتساب"], ["أرقام واتساب", "واتساب أرقام"],
    ["رقم تليفون", PHONE_COPY],
  ])("C3 quiet phrases: %s / %s", async (asked, given) => {
    const base = await runPlan(MAP_PLAIN, A7C_ROWS);
    const run = await runPlan({ ...MAP_PLAIN, unmet_asked_ar: asked, unmet_given_ar: given }, A7C_ROWS);
    assertCardPair(run, base, []);
    expect(phrasesUnmetDecision([phone], [{ phone: PHONE }], asked, given)).toEqual({ unmet: false, given_ar: "" });
  });

  it("C3 phrases with category only cannot prove a contact", async () => {
    const map = { ...MAP_PLAIN, extra: [{ key: "cat", title_ar: "التصنيف", kind: "category", path: ["category"] }] };
    const run = await runPlan({ ...map, unmet_asked_ar: unequal[0][0], unmet_given_ar: unequal[0][1] }, A7C_ROWS);
    assertCardPair(run, await runPlan(map, A7C_ROWS), []);
  });

  it.each([
    { name: "affirmative guarantee", given: "رقم واتساب مضمون" },
    { name: "disjoint positive copy", given: "وسيلة مؤكدة" },
    { name: "oversized copy", given: "أ".repeat(61) },
    { name: "missing copy", given: undefined },
    { name: "equivalent phrases", given: MAP_KIND.unmet_asked_ar },
  ])("C4 contradictory copy: $name", async ({ given }) => {
    const run = await runPlan({ ...MAP_KIND, unmet_given_ar: given }, A7C_ROWS);
    assertCardPair(run, await runPlan(MAP_PLAIN, A7C_ROWS), [GENERIC_LINE]);
    if (given === "رقم واتساب مضمون") expect(unmetContactLineAr(PHONE_TITLE, MAP_KIND.unmet_asked_ar, given)).toBe(GENERIC_LINE);
  });

  it.each([
    { kind: "whatsapp", asked: "رقم واتساب", expected: "ملفك فيه أرقام تليفون من بيانات المصدر؛ ما نقدرش نضمن رقم واتساب." },
    { kind: "mobile", asked: "أرقام موبايل", expected: "ملفك فيه أرقام تليفون من بيانات المصدر؛ ما نقدرش نضمن أرقام موبايل." },
  ])("C4 safe framed copy for $kind", async ({ kind, asked, expected }) => {
    const run = await runPlan({ ...MAP_KIND, extra: [{ ...phone, kind }], unmet_asked_ar: asked }, A7C_ROWS);
    assertCardPair(run, await runPlan(MAP_PLAIN, A7C_ROWS), [expected]);
  });

  it.each([
    { name: "broad kind", extra: [BROAD_NARROW_TITLE], given: PHONE_COPY, note: SPECIFIC_LINE },
    { name: "no kind", extra: [{ ...BROAD_NARROW_TITLE, kind: "" }], given: PHONE_COPY, note: SPECIFIC_LINE },
    { name: "e-mail first with safe copy", extra: [EMAIL_EXTRA, BROAD_NARROW_TITLE], given: PHONE_COPY, note: SPECIFIC_LINE },
    { name: "e-mail first with title match", extra: [EMAIL_EXTRA, { ...BROAD_NARROW_TITLE, title_ar: unequal[0][0] }], given: unequal[0][1], asked: unequal[0][0], note: GENERIC_LINE },
    { name: "genuine mobile and noncontact columns first", extra: [
      { key: "mobile", kind: "mobile", path: ["mobile"], title_ar: "رقم الموبايل" },
      { key: "rating", kind: "rating", path: ["rating"], title_ar: "التقييم" }, BROAD_NARROW_TITLE,
    ], given: PHONE_COPY, note: SPECIFIC_LINE },
  ])("C5 misleading title: $name", async ({ extra, given, asked, note }) => {
    const run = await runPlan({ ...MAP_KIND, extra, unmet_given_ar: given, unmet_asked_ar: asked ?? MAP_KIND.unmet_asked_ar }, A7C_ROWS);
    const base = await runPlan({ ...MAP_PLAIN, extra: extra.map(e => e.key === "phone" ? phone : e) }, A7C_ROWS);
    expect(run.view.fileContentsAr).toContain(PHONE_TITLE);
    expect(run.view.fileContentsAr).not.toContain(WHATSAPP_TITLE);
    assertCardPair(run, base, [note]);
    assertColumn(run, "x_phone", PHONE_TITLE);
    for (const e of extra.filter(e => e.key !== "phone")) assertColumn(run, `x_${e.key}`, e.title_ar);
    const flags = (stages: typeof run.plan.stages) => stages.map(s => s.columns.map(({ title_ar: _title, ...rest }) => rest));
    expect(flags(run.plan.stages)).toEqual(flags(base.plan.stages));
  });

  it.each([true, false])("C5 mixed MU2: e-mail first = %s", async (emailFirst) => {
    const ordered = <T,>(contact: T, email: T) => emailFirst ? [email, contact] : [contact, email];
    const run = await runPlan({ ...MAP_KIND, extra: ordered(MAP_KIND.extra[0], EMAIL_EXTRA), unmet_given_ar: "أ".repeat(61) }, A7C_ROWS);
    const base = await runPlan({ ...MAP_PLAIN, extra: ordered(phone, EMAIL_EXTRA) }, A7C_ROWS);
    assertCardPair(run, base, [GENERIC_LINE]);
    assertColumn(run, "x_phone", PHONE_TITLE);
    assertColumn(run, "x_email", EMAIL_TITLE);
  });

  const noPhrases = { ...MAP_PLAIN, extra: MAP_KIND.extra };
  const ordinaryEmail = { ...MAP_PLAIN, extra: [EMAIL_EXTRA] };
  it.each([
    { name: "specific then generic", maps: [MAP_KIND, noPhrases], ordinary: [MAP_PLAIN, MAP_PLAIN], notes: [SPECIFIC_LINE] },
    { name: "generic then specific", maps: [noPhrases, MAP_KIND], ordinary: [MAP_PLAIN, MAP_PLAIN], notes: [SPECIFIC_LINE] },
    { name: "two ordinary stages", maps: [MAP_PLAIN, MAP_PLAIN], ordinary: [MAP_PLAIN, MAP_PLAIN], notes: [] },
  ])("C6 two different notes: $name", async ({ maps, ordinary, notes }) => {
    const run = await runPlan(null, A7C_ROWS, { understood: TWO_STEPS, maps });
    const base = await runPlan(null, A7C_ROWS, { understood: TWO_STEPS, maps: ordinary });
    expect(run.pub.stages).toHaveLength(2);
    assertCardPair(run, base, notes);
  });

  it.each([true, false])("C6 distinct contact classes: phone first = %s", async (phoneFirst) => {
    const emailMismatch = { ...ordinaryEmail, extra: [{ ...EMAIL_EXTRA, kind: "direct" }] };
    const maps = phoneFirst ? [noPhrases, emailMismatch] : [emailMismatch, noPhrases];
    const ordinary = phoneFirst ? [MAP_PLAIN, ordinaryEmail] : [ordinaryEmail, MAP_PLAIN];
    const notes = phoneFirst ? [GENERIC_LINE, EMAIL_LINE] : [EMAIL_LINE, GENERIC_LINE];
    const run = await runPlan(null, A7C_ROWS, { understood: TWO_STEPS, maps });
    const base = await runPlan(null, A7C_ROWS, { understood: TWO_STEPS, maps: ordinary });
    expect(run.pub.stages).toHaveLength(2);
    expect(honestLines(run.plan.notes_ar ?? [])).toEqual(notes);
    expect(honestLines(run.pub.notes_ar ?? [])).toEqual(notes);
    // known display limit: dedupeNearIdentical merges the two class lines; view fix = LEFTOVER A7c-V (D-0957)
    assertCardPair(run, base, [notes[0]]);
  });

  it("C6 saved sample: the warning survives acceptance with zero new probes", async () => {
    const short = A7C_ROWS.slice(0, 3);
    const snapshot = async (map: unknown) => {
      const { result } = await runScenario(map, short, { exhausted: true });
      if (result.kind !== "question") throw new Error(`expected scout question, received ${result.kind}`);
      expect(result.scout).toBe(true);
      expect(result.scoutSnapshot?.[0]?.found).toBe(3);
      expect(result.scoutSnapshot?.[0]?.sampleRows.map(row => row.id)).toEqual(["P1", "P2", "P3"]);
      return { question: result.question_ar, answer: result.options_ar[0], priorScout: JSON.parse(JSON.stringify(result.scoutSnapshot)) as planner.PriorScoutStepSnapshot[] };
    };
    const resume = async (input: Awaited<ReturnType<typeof snapshot>>) => {
      const run = await runPlan(null, short, { understood: { ...UNDERSTOOD, accepts_available: true }, input, exhausted: true });
      expect(run.probes).toBe(0);
      expect(run.plan.stages[0].sample_rows.map(row => row.id)).toEqual(["P1", "P2", "P3"]);
      return run;
    };
    const initial = await snapshot(MAP_KIND);
    const ordinary = await snapshot(MAP_PLAIN);
    const base = await resume(ordinary);
    const run = await resume(initial);
    assertCardPair(run, base, [SPECIFIC_LINE], 3);
    assertColumn(run, "x_phone", PHONE_TITLE);
    expect(run.plan.stages[0].columns).toEqual(initial.priorScout[0].columns);
    const legacy = initial.priorScout.map(s => {
      const { unmetContactAr: _line, unmetContactLabelAr: _label, ...rest } = s as typeof s & { unmetContactAr?: string; unmetContactLabelAr?: string };
      return rest;
    });
    assertCardPair(await resume({ ...initial, priorScout: legacy }), base, [], 3);
  });
});


/** CTO verification (D-0946): R1 + F1–F6, the order A7-P0 tests. Scratch only; handed to the next PR. */
function phrasesUnmetDecision(extra: ReadonlyArray<{ key: string; title_ar: string; kind?: string; path: string[] }>, rows: ReadonlyArray<Record<string, unknown>>, asked?: string, given?: string) {
  const fn = (honesty as unknown as { phrasesUnmetDecision?: (e: typeof extra, r: typeof rows, a?: string, g?: string) => { unmet: boolean; given_ar: string } }).phrasesUnmetDecision;
  if (typeof fn !== "function") throw new Error("no producer: phrasesUnmetDecision");
  return fn(extra, rows, asked, given);
}
const PLAIN_EXTRA = [{ key: "phone", title_ar: "رقم الهاتف", kind: "phone", path: ["phone"] }];

describe("A7-P0: the phrase trigger only adds, never removes", () => {
  it("R1: kind whatsapp, no phrases, a proven phone: still ONE generic honest line", async () => {
    const rows = Array.from({ length: 12 }, (_, k) => listing(k + 1));
    const map = { fields: { id: ["placeId"], text: ["name"] }, link_template: null, extra: [{ key: "phone", title_ar: "رقم واتساب", kind: "whatsapp", path: ["phone"] }] };
    const run = await runPlan(map, rows);
    expect(honestLines(run.notes)).toHaveLength(1);
    expect(honestLines(run.notes)[0]).toBe(GENERIC_LINE);
  });
  it("F1: kind phone + different-kind phrases + proven phone: the line from the phrases", () => {
    const res = phrasesUnmetDecision(PLAIN_EXTRA, [{ phone: PHONE }], "رقم واتساب", "أرقام تليفون");
    expect(res.unmet).toBe(true);
    expect(unmetContactLineAr(res.given_ar, "رقم واتساب", "أرقام تليفون")).toBe("ملفك فيه أرقام تليفون من بيانات المصدر؛ ما نقدرش نضمن رقم واتساب.");
  });
  it("F2: empty phrases: no line", () => {
    expect(phrasesUnmetDecision(PLAIN_EXTRA, [{ phone: PHONE }], "", "")).toEqual({ unmet: false, given_ar: "" });
  });
  it("F3: same-kind phrases: no line", () => {
    expect(phrasesUnmetDecision(PLAIN_EXTRA, [{ phone: PHONE }], "رقم تليفون", "أرقام تليفون").unmet).toBe(false);
  });
  it("F4: no proven contact column: no line", () => {
    expect(phrasesUnmetDecision([{ key: "cat", title_ar: "التصنيف", path: ["category"] }], [{ category: "مطعم" }], "رقم واتساب", "أرقام تليفون").unmet).toBe(false);
  });
  it("F5: kind phone + phrases in the whole flow: ONE note, numbers unchanged", async () => {
    const rows = Array.from({ length: 12 }, (_, k) => listing(k + 1));
    const withPh = await runPlan({ ...MAP_PLAIN, unmet_asked_ar: "أرقام واتساب", unmet_given_ar: "أرقام تليفون" }, rows);
    const plain = await runPlan(MAP_PLAIN, rows);
    expect(honestLines(withPh.notes)).toHaveLength(1);
    expect(withPh.pub.price).toEqual(plain.pub.price);
    expect(withPh.pub.price.reserve_points).toBe(plain.pub.price.reserve_points);
    expect(withPh.pub.stages[0].expected_rows).toBe(plain.pub.stages[0].expected_rows);
  });
  it("F6: the prompt asks for the customer's kind", () => {
    expect(FIELD_MAP_SYSTEM).toContain("the kind the CUSTOMER asked for");
  });
});

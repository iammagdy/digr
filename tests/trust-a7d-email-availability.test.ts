import { describe, expect, it } from "vitest";
import * as honesty from "../agent/src/llmPlanner/cardHonesty";
import * as planner from "../agent/src/llmPlanner/planner";
import { FIELD_MAP_SCHEMA, FIELD_MAP_SYSTEM } from "../agent/src/llmPlanner/prompts";
import { loadTregCatalog } from "../src/lib/treg/catalog";
import { sealCardParity } from "../src/lib/agentMission/cardParity";
import { publicPlanOf } from "../src/lib/agentMission/overLimit";
import { checkCustomerText } from "../src/lib/agentMission/text";
import { customerMissionView } from "../src/lib/agentMission/customerView";
import type { LlmPlannerDeps, PlannerModel } from "../agent/src/llmPlanner/planner";

/**
 * DT-20261227-trust-data A7d: an e-mail ask on a source that carries no e-mail gets ONE specific honest line (never the generic copy, never silent); a column is tagged with the kind its own source field proves.
 * Scripted model answers only (shapes copied inline from the saved replays); no model, no provider, no money, synthetic values.
 */

const PHONE = "+201000000001";
const GENERIC_PHONE = "ملفك فيه رقم الهاتف من بيانات المصدر؛ ما نقدرش نضمن النوع اللي طلبته بالظبط.";
const GENERIC_EMAIL = "ملفك فيه الإيميل من بيانات المصدر؛ ما نقدرش نضمن النوع اللي طلبته بالظبط.";
const PHONE_LINE = "ملفك فيه الإيميل من بيانات المصدر؛ ما نقدرش نضمن رقم الهاتف.";
const WHATSAPP_LINE = "ملفك فيه أرقام تليفون من بيانات المصدر؛ ما نقدرش نضمن أرقام واتساب.";
const EMAIL_LINE = "ملفك فيه أرقام تليفون من بيانات المصدر؛ ما نقدرش نضمن الإيميل.";

const PHONE_COL = { key: "x_phone", title_ar: "رقم الهاتف", kind: "phone", path: ["phone"] };
const EMAIL_COL = { key: "x_email", title_ar: "البريد الإلكتروني", kind: "email", path: ["email"] };

describe("A7d: the composer", () => {
  const note = honesty.contactNoteForCard;
  it("N1: two free phrases alone prove nothing: the line is today's generic one", () => {
    for (const asked of ["البريد الإلكتروني", "هواتف المطاعم", "جوالات", "", "أ".repeat(61)]) expect(note("رقم الهاتف", asked, "أرقام تليفونات المطاعم")).toBe(GENERIC_PHONE);
    expect(note("الإيميل", "البريد الإلكتروني", "إيميلات المطاعم")).toBe(GENERIC_EMAIL);
  });
  it("N2: the exact given copy keeps today's specific line, never for a title the file lists or a class it may carry", () => {
    expect(note("رقم الهاتف", "أرقام واتساب", "أرقام تليفون")).toBe(WHATSAPP_LINE);
    expect(note("رقم الهاتف", "البريد الإلكتروني", "أرقام تليفون", { titles: ["البريد الإلكتروني"] })).toBe(GENERIC_PHONE);
    expect(note("رقم الهاتف", "هواتف المطاعم", "أرقام تليفون", { contradicted: true })).toBe(GENERIC_PHONE);
  });
  it("N3: a kind that is certainly missing is named by its own label", () => {
    for (const asked of [undefined, "", "رقم الهاتف", "هواتف المطاعم", "البريد الإلكتروني"]) expect(note("رقم الهاتف", asked, "أرقام وروابط", { missing: "email" })).toBe(EMAIL_LINE);
    expect(note("رقم الهاتف", "أرقام واتساب", "أرقام تليفون", { missing: "email" })).toBe(WHATSAPP_LINE);
    expect(note("الإيميل", undefined, undefined, { missing: "phone" })).toBe(PHONE_LINE);
  });
});

describe("A7d: what the stage delivers and what is missing", () => {
  const rows = [{ x_phone: "N/A" }, { x_phone: PHONE }];
  const col = (path: string, kind?: string): honesty.ContactColumn => ({ key: "x_v", title_ar: "قيمة", path: [path], ...(kind ? { kind } : {}) });
  const proven = (value: unknown, path = "source", kind?: string) => [...honesty.deliveredContactKindsOf([col(path, kind)], [{ x_v: value }])];
  const possible = (value: unknown, path = "source", kind?: string) => [...honesty.possibleContactKindsOf([col(path, kind)], [{ x_v: value }])];
  it("K1: proven = the source's own field or one e-mail address; a link or a tagged number proves nothing", () => {
    expect([...honesty.deliveredContactKindsOf([PHONE_COL], rows)]).toEqual(["phone"]);
    expect(proven("a@example.test")).toEqual(["email"]);
    expect(proven(["a@example.test"])).toEqual(["email"]);
    for (const v of ["https://maps.example/@30.1,31.1", "https://social.example/@company.name", "social.example/@company.name", "https://example.test", "اكتب لنا a@example.test"]) expect(proven(v)).toEqual([]);
    expect(proven(PHONE, "contactNumber", "phone")).toEqual([]);
  });
  it("K2: possible = any mapped value that may be the kind, in any digits; dates and coordinates are not", () => {
    for (const v of [PHONE, `${PHONE} ext 12`, "٠١٠٠٠٠٠٠٠٠٠", "010-0000-0001", 201000000001]) expect(possible(v, "contactNumber")).toEqual(["phone"]);
    for (const v of ["2026-12-29", "30.1234567", "https://example.test/about", "12345", ""]) expect(possible(v)).toEqual([]);
    expect(possible("اكتب لنا a@example.test")).toEqual(["email"]);
    expect(possible("https://x.example a@example.test")).toEqual(["email"]);
    expect(possible({ mail: ["a@example.test"] })).toEqual(["email"]);
    expect(possible("01000010001 - 01000010002")).toEqual(["phone"]);
    expect(possible(`2026-12-29 ${PHONE}`)).toEqual(["phone"]);
    for (const v of ["2026-12-29T10:00:00.000Z", "12345678901234567890"]) expect(possible(v)).toEqual([]);
  });
  it("K2b: a proven contact field is read whole: one field can hold both kinds", () => {
    for (const read of [proven, possible]) expect(read(`${PHONE} / a@example.test`, "phone").sort()).toEqual(["email", "phone"]);
    expect(possible(["a@example.test", PHONE], "email").sort()).toEqual(["email", "phone"]);
    expect(possible("01000000001/a@example.test", "email").sort()).toEqual(["email", "phone"]);
    expect(possible(PHONE, "phone")).toEqual(["phone"]);
    expect(possible("info@example.test", "email")).toEqual(["email"]);
    expect([...honesty.possibleContactKindsOf([{ key: "id", title_ar: "المعرف", path: ["id"] }], [{ id: "123456789" }])]).toEqual([]);
  });
  it("K2c: values written against each other are all read, whatever joins them", () => {
    const num = "01000010001", mail = "clinic@example.test", link = "https://clinic.example";
    for (const sep of [",", ";", "|", "،", "؛", "۔", "、", "/", "\\", " ", "\n", " - ", "-", "_", "&", "•", "·", ":", "(", "<", "«"]) {
      expect([sep, possible(`${num}${sep}${mail}`, "email").sort()]).toEqual([sep, ["email", "phone"]]);
      expect([sep, possible(`${mail}${sep}${num}`, "email").sort()]).toEqual([sep, ["email", "phone"]]);
    }
    for (const sep of [",", ";", "|", "،", "؛", "؟", "、", "/", " ", "\n", "-", "(", "<", '"', "•"]) {
      expect([sep, possible(`${link}${sep}${mail}`)]).toEqual([sep, ["email"]]);
      expect([sep, possible(`${mail}${sep}${link}`)]).toEqual([sep, ["email"]]);
    }
    for (const sep of [",", ";", "|", "،", "؛", " ", "\n", "(", "<", '"']) expect([sep, possible(`${link}${sep}${num}`)]).toEqual([sep, ["phone"]]);
    expect(possible("clinic\uff20example.test")).toEqual(["email"]);
    expect(possible(`${link};${num};${mail}`, "website").sort()).toEqual(["email", "phone"]);
  });
  it("K2d: a number is a phone however it is written; a date, a coordinate or one long id is not", () => {
    for (const v of ["010\u20110001\u20110001", "010\u20130001\u20130001", "020/123456", "+49 30/123456", "010\u00a00001\u00a00001", "010.0001.0001", "010.00010001", "+20.1000010001", "010_0001_0001", "010•0001•0001", "(+20) (100) 0010001", "(202) 555-0101", "\u200e+20 100 001\u200e0001", "\uff10\uff11\uff10\uff10\uff10\uff10\uff11\uff10\uff10\uff10\uff11", "٠١٠/٠٠٠١/٠٠٠١", "tel:+201000010001", "ت: 01000010001 القاهرة", `29/12/2026 ${PHONE}`, `30.0444196,31.2357116 ${PHONE}`]) expect([v, possible(v)]).toEqual([v, ["phone"]]);
    expect(possible("شارع النيل ت 01000010001", "address")).toEqual(["phone"]);
    for (const v of ["29/12/2026", "2026/12/29", "29-12-2026 10:30", "٢٩/١٢/٢٠٢٦", "30.0444196,31.2357116", "30.0444196 31.2357116", "-30.0444196", "https://maps.example/place/@30.0444196,31.2357116,17z/data=!3d30.0444196!4d31.2357116", "https://pics.example/logo@2x.png", "https://pics.example/logo@1.5x.png", "https://social.example/@company.name", "123456", "12345678901234567890"]) expect([v, possible(v)]).toEqual([v, []]);
    expect(possible(12345678, "views")).toEqual([]);
    // Doubt: a number inside or against a link, an address or a time may be the phone, so the card stays silent.
    for (const v of ["https://chat.example/201000010001", "https://clinic.example\u{1F4DE}01000010001", "https://clinic.example-01000010001", "https://clinic.example/#010-0001-0001", "2026-12-29 10:30-01000010001", "10:30.01000010001", "2026-12-29T10:30:00Z+201000010001"]) expect([v, possible(v)]).toEqual([v, ["phone"]]);
    for (const v of ["02 2345 6789-clinic@example.test", "clinic@example.test-02 2345 6789", "clinic@example.test\u260e02 2345 6789", "+20 100 001 0001.clinic@example.test", "201000010001@example.test"]) expect([v, possible(v).sort()]).toEqual([v, ["email", "phone"]]);
    for (const v of ["https://clinic.example\u{1F4E9}clinic@1clinic.test", "https://clinic.example\u2709clinic@example.test", "https://clinic.example-clinic@1clinic.test"]) expect([v, possible(v)]).toEqual([v, ["email"]]);
    const start = Date.now();
    for (const v of ["1".repeat(20000), "1.".repeat(20000), "a".repeat(20000), "a.".repeat(20000), `a@${"b.".repeat(20000)}1`]) possible(v);
    expect(Date.now() - start).toBeLessThan(5000);
  });
  it("K3: the model's own class counts only beside the other proven class, and never when the file may carry it", () => {
    const missing = honesty.missingContactKindOf;
    expect(missing([PHONE_COL], rows, "email", [], [])).toBe("email");
    expect(missing([PHONE_COL], rows, "phone", [], [])).toBeNull();
    expect(missing([PHONE_COL, EMAIL_COL], [{ x_phone: PHONE, x_email: "a@example.test" }], "email", [], [])).toBeNull();
    expect(missing([PHONE_COL, col("about")], [{ x_phone: PHONE, x_v: "اكتب لنا a@example.test" }], "email", [], [])).toBeNull();
    expect(missing([col("website")], [{ x_v: "https://x.example" }], "email", [], [])).toBeNull();
    expect(missing([{ ...PHONE_COL, kind: "email" }], rows, undefined, [], [])).toBe("email");
  });
  it("K4: an unread path counts only when its title is a field the customer asked for, in any order", () => {
    const unread = [{ kind: "email" as const, title_ar: "الإيميل" }, { kind: "email" as const, title_ar: "البريد الإلكتروني" }];
    for (const list of [unread, [...unread].reverse()]) expect(honesty.missingContactKindOf([PHONE_COL], rows, undefined, list, ["البريد الإلكتروني"])).toBe("email");
    expect(honesty.missingContactKindOf([PHONE_COL], rows, undefined, unread, ["رقم الهاتف"])).toBeNull();
  });
  it("K5: the model's class and the unread claims survive the map's own passes and make no column", () => {
    const items = [{ id: "1", phone: PHONE }];
    const answer = (unmet_contact: unknown) => ({ fields: { id: ["id"] }, extra: [{ key: "email", title_ar: "الإيميل", kind: " Email ", path: ["email"] }, { key: "phone", title_ar: "رقم الهاتف", kind: "", path: ["phone"] }], unmet_contact });
    const map = planner.checkFieldMap(answer("email"), items)!;
    expect(map.extra.map((e) => e.key)).toEqual(["x_phone"]);
    for (const m of [map, planner.withoutTwinPaths(map), planner.enrichedMap(map, items)!]) {
      expect(m.unreadContactClaims).toEqual([{ kind: "email", title_ar: "الإيميل" }]);
      expect(m.unmet_contact).toBe("email");
    }
    for (const v of ["none", "", "website", 3, undefined]) expect(planner.checkFieldMap(answer(v), items)!).not.toHaveProperty("unmet_contact");
  });
  it("K6: the prompt and the schema ask for the missing class", () => {
    expect(FIELD_MAP_SYSTEM).toContain("unmet_contact:");
    expect((FIELD_MAP_SCHEMA.properties as Record<string, { enum?: string[] }>).unmet_contact.enum).toEqual(["none", "phone", "email"]);
  });
});

describe("A7d: one line for the whole plan", () => {
  const line = (asked: string) => `ملفك فيه أرقام تليفون من بيانات المصدر؛ ما نقدرش نضمن ${asked}.`;
  const EXACT = "النوع اللي طلبته بالظبط";
  const told = (...lines: string[]) => { const notes = ["قبل"]; const map = new Map(); for (const l of lines) honesty.addContactLine(notes, map, l, "رقم الهاتف"); return notes.slice(1); };
  it("L1: two asks share one line; a repeat and the singular/plural form of one ask add nothing", () => {
    expect(told(line("الإيميل"), line("أرقام واتساب"), line("رقم واتساب"), line("الإيميل"))).toEqual([line("الإيميل ولا أرقام واتساب")]);
    expect(told(line("إيميلات المطاعم"), line("واتساب المطاعم"))).toEqual([line("إيميلات المطاعم ولا واتساب المطاعم")]);
  });
  it("L2: a customer's phrase replaces the generic ask, as today; a kind named by the code stays beside it", () => {
    for (const two of [[GENERIC_PHONE, line("أرقام واتساب")], [line("أرقام واتساب"), GENERIC_PHONE]]) expect(told(...two)).toEqual([line("أرقام واتساب")]);
    for (const two of [[GENERIC_PHONE, line("الإيميل")], [line("الإيميل"), GENERIC_PHONE]]) expect(told(...two)).toEqual([line(`الإيميل ولا ${EXACT}`)]);
    expect(told(GENERIC_PHONE, line("الإيميل"), line("أرقام واتساب"))).toEqual([line("الإيميل ولا أرقام واتساب")]);
    expect(told(GENERIC_PHONE, GENERIC_PHONE)).toEqual([GENERIC_PHONE]);
  });
  it("L3: another given class keeps its own line, and an oversized join keeps both", () => {
    const notes: string[] = []; const map = new Map();
    honesty.addContactLine(notes, map, EMAIL_LINE, "رقم الهاتف");
    honesty.addContactLine(notes, map, PHONE_LINE, "الإيميل");
    expect(notes).toEqual([EMAIL_LINE, PHONE_LINE]);
    const long = ["س", "ص", "ع", "غ"].map((c) => line(c.repeat(59)));
    expect(told(...long).join()).toContain("غ".repeat(59));
  });
});

/* ------------------------------------------------------------------ the integration level: the real builder and the public view */

const REAL_CATALOG = loadTregCatalog();
const ENDPOINT = "anyapi.maps.contacts";
const CAPABILITY = "google.other";
const endpoint = REAL_CATALOG.byId.get(ENDPOINT)!;
const catalog = { ...REAL_CATALOG, endpoints: [endpoint], byId: new Map([[endpoint.id, endpoint]]), count: 1 };

const UNDERSTOOD = {
  decision: "plan", missing: [], understanding_ar: "أرقام العيادات في المعادي.", assumptions_ar: [],
  accepts_available: false, unavailable_parts: [], company_count: { value: 0, quote: "", size_text: "" },
  people_of_companies: { asked: false, title_ar: "", per_company: 0, per_company_text: "", companies_text: "", contact_kinds: [] },
  steps: [{
    key: "places", title_ar: "العيادات", platform: "google", capability: CAPABILITY, parent: null, deliver: true,
    count: { total: 10, per_parent: null, all: false }, source: null, topic: "عيادات المعادي",
    search_terms: ["عيادات المعادي"], period: null, exclude: [], fields_wanted: ["البريد الإلكتروني"],
  }],
};
const CHOICE = {
  options: [{ endpoint_id: ENDPOINT, params: { query: "clinics", location: "Maadi, Cairo, Egypt", limit: 10, language: "en" }, cursor_input: null, parent_input: null, more_params: [] }],
  unit_noun: "مكان",
};
const listing = (i: number) => ({
  placeId: `P${i}`, name: `عيادة ${i}`, phone: `+2010000${String(10000 + i)}`, rating: 4.4, reviewCount: 12 + i,
  address: "شارع ١، المعادي", category: "Clinic", phones: [`+2010000${String(10000 + i)}`],
});
const ROWS = Array.from({ length: 12 }, (_, k) => listing(k + 1));
const ROWS_EMAIL = ROWS.map((r, k) => ({ ...r, email: `clinic${k + 1}@example.test` }));
const EMAIL_EXTRA = { key: "email", title_ar: "البريد الإلكتروني", kind: "email", path: ["email"] };
const PHONE_EXTRA = { key: "phone", title_ar: "رقم الهاتف", kind: "phone", path: ["phone"] };
const WEBSITE_EMAIL = { key: "website", title_ar: "الموقع الإلكتروني", kind: "email", path: ["website"] };
const ROWS_WEBSITE = ROWS.map((r) => ({ ...r, website: "https://x.example" }));

type Options = { words?: string[]; fieldsWanted?: string[]; rows?: ReadonlyArray<Record<string, unknown>>; second?: { map: unknown; fieldsWanted: string[] } };
async function runPlan(mapAnswer: unknown, options: Options = {}) {
  const rows = options.rows ?? ROWS;
  const first = { ...UNDERSTOOD.steps[0], fields_wanted: options.fieldsWanted ?? UNDERSTOOD.steps[0].fields_wanted };
  const more = options.second ? [{ ...first, key: "places2", title_ar: "المطاعم", topic: "مطاعم القاهرة", search_terms: ["مطاعم القاهرة"], fields_wanted: options.second.fieldsWanted }] : [];
  const understood = { ...UNDERSTOOD, steps: [first, ...more] };
  const answers: Record<string, unknown[]> = { request_plan: [understood], tool_choice: [CHOICE, ...more.map(() => CHOICE)], field_map: [mapAnswer, ...(options.second ? [options.second.map] : [])] };
  const model: PlannerModel = async ({ tool }) => {
    const next = (answers[tool.name] ?? []).shift();
    return next === undefined ? null : { input: next as never, costUsd: 0 };
  };
  const deps: LlmPlannerDeps = {
    model, catalog, access: null, today: "2026-12-29",
    probe: async () => ({ ok: true, call_id: "call_0001", http_status: 200, rows_in_page: rows.length, has_more: true, next_cursor: "c2", shape: null, first_rows: [], warnings: [], saved: "call_0001" }),
    readPage: async () => ({ output: { data: { items: rows } } }),
  };
  const r = await planner.planWithLlm({ words: options.words ?? ["عايز إيميلات ١٠ عيادات أسنان في المعادي"], request: "" }, deps);
  if (r.kind !== "plan") throw new Error(`no plan: ${r.kind}`);
  const pub = publicPlanOf(sealCardParity(r.plan).plan);
  const view = customerMissionView({
    mission: { id: "msn_a7d", status: "plan_ready", question_ar: null, plan_public: pub, reserved_points: null, unit_price_points: null, delivered_units: null, charged_points: null, summary_ar: null, files: null, created_at: "2026-12-29T00:00:00Z" },
    events: [], now: Date.parse("2026-12-29T00:00:00Z"),
  });
  const honest = (view.notesAr ?? []).filter((n) => n.startsWith("ملفك فيه"));
  for (const line of honest) expect(checkCustomerText(line, { maxChars: 240 }).issues).toEqual([]);
  return { plan: r.plan, pub, honest, titles: pub.stages[0].columns.map((c) => `${c.key}=${c.title_ar}`), row: r.plan.stages[0].sample_rows[0] as Record<string, unknown>, contents: view.fileContentsAr ?? "" };
}

describe("A7d: the e-mail ask on a source without e-mail", () => {
  // saved e1n-976 first answers (kinds/paths/phrases only, synthetic phone values)
  const SAVED_NO_EMAIL = [
    { name: "e1n-976 #1 (verbose given)", map: { fields: { id: ["placeId"], text: ["name"] }, link_template: null, extra: [PHONE_EXTRA, { key: "website", title_ar: "الموقع الإلكتروني", kind: "", path: ["website"] }], unmet_asked_ar: "البريد الإلكتروني", unmet_given_ar: "الموقع الإلكتروني ورقم الهاتف دون بريد إلكتروني" } },
    { name: "e1n-976 #3", map: { fields: { id: ["placeId"], text: ["name"] }, link_template: null, extra: [{ ...PHONE_EXTRA, title_ar: "رقم التليفون" }, { key: "website", title_ar: "الموقع الإلكتروني", kind: "", path: ["website"] }], unmet_asked_ar: "البريد الإلكتروني", unmet_given_ar: "أرقام تليفون وموقع إلكتروني" } },
    { name: "e1n-976 #4 (clinics)", map: { fields: { id: ["placeId"], text: ["name"] }, link_template: null, extra: [{ ...PHONE_EXTRA, title_ar: "رقم التليفون" }], unmet_asked_ar: "إيميلات العيادات", unmet_given_ar: "أرقام تليفون ومواقع إلكترونية للعيادات" } },
    { name: "e1n-main #1", map: { fields: { id: ["placeId"], text: ["name"] }, link_template: null, extra: [PHONE_EXTRA, { key: "website", title_ar: "الموقع الإلكتروني", kind: "", path: ["website"] }], unmet_asked_ar: "البريد الإلكتروني", unmet_given_ar: "أرقام تليفون ومواقع إلكترونية" } },
    { name: "e1n-main #3 (negative sentence given)", map: { fields: { id: ["placeId"], text: ["name"] }, link_template: null, extra: [PHONE_EXTRA], unmet_asked_ar: "الإيميل", unmet_given_ar: "لا يوجد إيميل في بيانات المصدر" } },
    { name: "e1n-main #5 (negative sentence given)", map: { fields: { id: ["placeId"], text: ["name"] }, link_template: null, extra: [{ ...PHONE_EXTRA, title_ar: "الهاتف" }], unmet_asked_ar: "البريد الإلكتروني", unmet_given_ar: "لا يوجد بريد إلكتروني في بيانات المصدر" } },
  ];
  it.each(SAVED_NO_EMAIL)("M1: exactly ONE specific line when the model names the missing class: $name", async ({ map }) => {
    const run = await runPlan({ ...map, unmet_contact: "email" });
    expect(run.honest).toEqual([EMAIL_LINE]);
    expect(run.titles).toContain("x_phone=رقم الهاتف");
  });

  it.each(SAVED_NO_EMAIL)("M1 counter: the same phrases without the class keep today's generic line: $name", async ({ map }) => {
    expect((await runPlan(map)).honest).toEqual([GENERIC_PHONE]);
  });

  it("M1 silent trace (e1n-976 #2): the rejected e-mail path still yields ONE line", async () => {
    const map = { fields: { id: ["placeId"], text: ["name"] }, link_template: null, extra: [EMAIL_EXTRA, { key: "phone", title_ar: "رقم الهاتف", kind: "", path: ["phone"] }, { key: "website", title_ar: "الموقع الإلكتروني", kind: "", path: ["website"] }], unmet_asked_ar: "", unmet_given_ar: "" };
    const run = await runPlan(map);
    expect(run.honest).toEqual([EMAIL_LINE]);
    expect(run.titles).toContain("x_phone=رقم الهاتف");
  });

  it("M2: an e-mail ask whose rows HAVE e-mail says nothing", async () => {
    const map = { fields: { id: ["placeId"], text: ["name"] }, link_template: null, extra: [EMAIL_EXTRA, { key: "website", title_ar: "الموقع الإلكتروني", kind: "website", path: ["website"] }], unmet_asked_ar: "", unmet_given_ar: "" };
    const run = await runPlan(map, { rows: ROWS_EMAIL });
    expect(run.titles).toContain("x_email=البريد الإلكتروني");
    expect(run.honest).toEqual([]);
  });

  it("M2b: rows with phone AND e-mail, with the phone and the website tagged email, never warn about e-mail", async () => {
    const map = { fields: { id: ["placeId"], text: ["name"] }, link_template: null, extra: [{ ...PHONE_EXTRA, kind: "email" }, EMAIL_EXTRA, WEBSITE_EMAIL], unmet_asked_ar: "", unmet_given_ar: "" };
    const run = await runPlan(map, { rows: ROWS_EMAIL.map((r) => ({ ...r, website: "https://x.example" })) });
    expect(run.honest).toEqual([]);
  });

  it("C2: a plain phone ask stays silent", async () => {
    const map = { fields: { id: ["placeId"], text: ["name"] }, link_template: null, extra: [PHONE_EXTRA], unmet_asked_ar: "", unmet_given_ar: "" };
    const run = await runPlan(map, { words: ["عايز أرقام تليفونات ١٠ عيادات في المعادي"], fieldsWanted: ["رقم الهاتف"] });
    expect(run.honest).toEqual([]);
  });

  it("C2b: a phone field whose name proves no class, beside an e-mail field, gets no false phone warning", async () => {
    const map = { fields: { id: ["placeId"], text: ["name"] }, link_template: null, extra: [{ ...PHONE_EXTRA, key: "contactnumber", path: ["contactNumber"] }, EMAIL_EXTRA], unmet_asked_ar: "", unmet_given_ar: "" };
    const run = await runPlan(map, { rows: ROWS_EMAIL.map(({ phone, phones: _p, ...r }) => ({ ...r, contactNumber: phone })), words: ["عايز أرقام تليفونات ١٠ عيادات في المعادي"], fieldsWanted: ["رقم الهاتف"] });
    expect(run.honest).toEqual([]);
  });

  it("C3: a phone or website column is never tagged e-mail; the source's own kind wins", async () => {
    const map = { fields: { id: ["placeId"], text: ["name"] }, link_template: null, extra: [PHONE_EXTRA, WEBSITE_EMAIL], unmet_asked_ar: "البريد الإلكتروني", unmet_given_ar: "أرقام تليفون ومواقع إلكترونية", unmet_contact: "email" };
    const run = await runPlan(map, { rows: ROWS_WEBSITE });
    expect(run.titles).toContain("x_phone=رقم الهاتف");
    expect(run.titles).toContain("x_website=الموقع الإلكتروني");
    expect(run.honest).toEqual([EMAIL_LINE]);
  });

  it("C4: a mixed e-mail + phone ask keeps the phone column normal and adds the ONE e-mail line", async () => {
    const map = { fields: { id: ["placeId"], text: ["name"] }, link_template: null, extra: [PHONE_EXTRA], unmet_asked_ar: "البريد الإلكتروني", unmet_given_ar: "أرقام تليفون ومواقع", unmet_contact: "email" };
    const run = await runPlan(map, { words: ["عايز أرقام تليفونات وإيميلات ١٠ عيادات في المعادي"], fieldsWanted: ["رقم الهاتف", "البريد الإلكتروني"] });
    expect(run.titles).toContain("x_phone=رقم الهاتف");
    expect(run.honest).toEqual([EMAIL_LINE]);
  });

  it("D3 guard: a plain phone ask with an invented e-mail path gets no e-mail warning", async () => {
    const map = { fields: { id: ["placeId"], text: ["name"] }, link_template: null, extra: [EMAIL_EXTRA, PHONE_EXTRA], unmet_asked_ar: "", unmet_given_ar: "" };
    const run = await runPlan(map, { words: ["عايز أرقام تليفونات ١٠ عيادات في المعادي"], fieldsWanted: ["رقم الهاتف"] });
    expect(run.honest).toEqual([]);
  });

  const mapOf = (extra: unknown[], asked = "", given = "", fields: Record<string, string[]> = {}) => ({ fields: { id: ["placeId"], text: ["name"], ...fields }, link_template: null, extra, unmet_asked_ar: asked, unmet_given_ar: given });
  const MAIL = "البريد الإلكتروني";

  it("G1: a mislabelled column shows the title of what it really holds, both ways", async () => {
    const phone = await runPlan(mapOf([{ ...EMAIL_EXTRA, path: ["phone"] }]));
    expect(phone.row.x_email).toBe(ROWS[0].phone);
    expect(phone.titles).toContain("x_email=رقم الهاتف");
    expect(phone.contents).not.toContain(MAIL);
    expect(phone.honest).toEqual([EMAIL_LINE]);
    const email = await runPlan(mapOf([{ ...PHONE_EXTRA, path: ["email"] }]), { rows: ROWS_EMAIL, fieldsWanted: ["رقم الهاتف"], words: ["عايز أرقام تليفونات ١٠ عيادات في المعادي"] });
    expect(email.titles).toContain("x_phone=الإيميل");
    expect(email.honest).toEqual([PHONE_LINE]);
  });

  it("G2: the line never denies what the file carries", async () => {
    const delivered = await runPlan(mapOf([EMAIL_EXTRA], MAIL, "إيميلات المطاعم"), { rows: ROWS_EMAIL });
    expect(delivered.honest).toEqual([GENERIC_EMAIL]);
    const both = await runPlan(mapOf([{ ...PHONE_EXTRA, kind: "email" }, EMAIL_EXTRA], MAIL, "أرقام تليفونات المطاعم"), { rows: ROWS_EMAIL });
    expect(both.honest.join()).not.toContain(`نضمن ${MAIL}`);
    const broad = await runPlan(mapOf([{ ...PHONE_EXTRA, kind: "email" }], "رقم الهاتف"), { fieldsWanted: ["رقم الهاتف", MAIL] });
    expect(broad.honest).toEqual([EMAIL_LINE]);
  });

  it("G3: an unread path is not absence when another column carries the kind", async () => {
    const standard = await runPlan(mapOf([{ ...EMAIL_EXTRA, path: ["backupEmail"] }, PHONE_EXTRA], "", "", { author: ["email"] }), { rows: ROWS_EMAIL });
    expect(standard.row.author).toBe(ROWS_EMAIL[0].email);
    expect(standard.honest).toEqual([]);
    const rows = ROWS_EMAIL.map(({ phone, phones: _p, ...r }) => ({ ...r, contactNumber: phone }));
    const unnamed = await runPlan(mapOf([PHONE_EXTRA, { ...PHONE_EXTRA, key: "main", path: ["contactNumber"] }, EMAIL_EXTRA]), { rows, fieldsWanted: ["رقم الهاتف"], words: ["عايز أرقام تليفونات ١٠ عيادات في المعادي"] });
    expect(unnamed.row.x_main).toBe(rows[0].contactNumber);
    expect(unnamed.honest).toEqual([]);
  });

  it.each([false, true])("G4: two stages that miss two kinds are both told on the page (reverse=%s)", async (reverse) => {
    const mail = { map: mapOf([EMAIL_EXTRA, PHONE_EXTRA]), fieldsWanted: [MAIL] };
    const whats = { map: mapOf([{ ...PHONE_EXTRA, kind: "whatsapp", title_ar: "رقم واتساب" }], "أرقام واتساب", "أرقام تليفون"), fieldsWanted: ["أرقام واتساب"] };
    const [a, b] = reverse ? [whats, mail] : [mail, whats];
    const run = await runPlan(a.map, { fieldsWanted: a.fieldsWanted, second: b, words: ["عايز إيميلات عيادات المعادي وأرقام واتساب مطاعم القاهرة"] });
    expect(run.pub.stages).toHaveLength(2);
    expect(run.pub.unserved_result_ar).toEqual([
      `ما نقدرش نضمن ${reverse ? "أرقام واتساب ولا الإيميل" : "الإيميل ولا أرقام واتساب"}.`,
    ]);
    expect(run.honest).toEqual([`ملفك فيه أرقام تليفون من بيانات المصدر؛ ما نقدرش نضمن ${reverse ? "أرقام واتساب ولا الإيميل" : "الإيميل ولا أرقام واتساب"}.`]);
  });

  it("G5: a class the file may carry is never denied, whatever the model says", async () => {
    const mail = await runPlan({ ...mapOf([PHONE_EXTRA, EMAIL_EXTRA], MAIL, "أرقام تليفون"), unmet_contact: "email" }, { rows: ROWS_EMAIL });
    expect(mail.honest.join()).not.toContain("نضمن الإيميل");
    expect(mail.honest.join()).not.toContain(`نضمن ${MAIL}`);
    const phone = await runPlan({ ...mapOf([PHONE_EXTRA], "هواتف المطاعم", "أرقام تليفون"), unmet_contact: "phone" }, { fieldsWanted: ["هواتف المطاعم"] });
    expect(phone.honest.join()).not.toContain("هواتف المطاعم");
  });

  it.each([["https://maps.example/@30.1,31.1"], ["https://social.example/@company.name"]])("G6: a link with «@» never erases the warning: %s", async (link) => {
    const run = await runPlan(mapOf([{ ...PHONE_EXTRA, kind: "email" }, { key: "website", title_ar: "الموقع", kind: "website", path: ["website"] }]), { rows: ROWS.map((r) => ({ ...r, website: link })) });
    expect(run.honest).toEqual([EMAIL_LINE]);
  });

  it.each([false, true])("G7: a missing e-mail never hides another stage's generic warning (reverse=%s)", async (reverse) => {
    const mail = { map: mapOf([EMAIL_EXTRA, PHONE_EXTRA]), fieldsWanted: [MAIL] };
    const mobile = { map: mapOf([{ ...PHONE_EXTRA, kind: "mobile" }]), fieldsWanted: ["أرقام موبايل"] };
    const [a, b] = reverse ? [mobile, mail] : [mail, mobile];
    const run = await runPlan(a.map, { fieldsWanted: a.fieldsWanted, second: b, words: ["عايز إيميلات عيادات المعادي وأرقام موبايل مطاعم القاهرة"] });
    expect(run.honest).toEqual(["ملفك فيه أرقام تليفون من بيانات المصدر؛ ما نقدرش نضمن الإيميل ولا النوع اللي طلبته بالظبط."]);
  });

  it("G9: one source field that holds phones and e-mails never makes the card deny either", async () => {
    const mixes: Array<(r: Record<string, unknown>, i: number) => unknown> = [
      (r, i) => (i === 0 ? `${r.phone} / clinic@example.test` : r.phone),
      (r, i) => (i === 0 ? "clinic@example.test" : r.phone),
      (r, i) => (i === ROWS.length - 1 ? "clinic@example.test" : r.phone),
    ];
    for (const mix of mixes) for (const [field, extra, cls] of [["phone", PHONE_EXTRA, "email"], ["phone", { ...PHONE_EXTRA, kind: "email" }, "email"], ["email", EMAIL_EXTRA, "phone"]] as const) {
      const rows = ROWS.map((r, i) => { const { phone: _p, phones: _q, ...rest } = r; return { ...rest, [field]: mix(r, i) }; });
      for (const said of [cls, "none"]) {
        const run = await runPlan({ ...mapOf([extra]), unmet_contact: said }, { rows, fieldsWanted: [cls === "email" ? MAIL : "رقم الهاتف"] });
        expect(run.honest).toEqual([]);
      }
    }
  });
  it("G10: values joined in one cell are never denied, with or without the model's class", async () => {
    const unreadPhone = { ...PHONE_EXTRA, path: ["missingPhone"] };
    const cases = [
      { field: "email", value: "01000010001,clinic@example.test", extra: [unreadPhone, EMAIL_EXTRA], cls: "phone", asked: "رقم الهاتف" },
      { field: "contact", value: "https://clinic.example;clinic@example.test", extra: [EMAIL_EXTRA, PHONE_EXTRA, { ...EMAIL_EXTRA, key: "info", title_ar: "بيانات التواصل", path: ["contact"] }], cls: "email", asked: MAIL },
      { field: "about", value: "للحجز \u260e 02 2345 6789-clinic@example.test", extra: [unreadPhone, EMAIL_EXTRA, { ...EMAIL_EXTRA, key: "info", title_ar: "النص", kind: "", path: ["about"] }], cls: "phone", asked: "رقم الهاتف" },
      { field: "about", value: "\u{1F310}https://clinic.example\u{1F4DE}01000010001", extra: [unreadPhone, EMAIL_EXTRA, { ...EMAIL_EXTRA, key: "info", title_ar: "النص", kind: "", path: ["about"] }], cls: "phone", asked: "رقم الهاتف" },
      { field: "contactNumber", value: "010\u20110001\u20110001", extra: [unreadPhone, { ...PHONE_EXTRA, key: "main", path: ["contactNumber"] }, EMAIL_EXTRA], cls: "phone", asked: "رقم الهاتف" },
    ];
    for (const { field, value, extra, cls, asked } of cases) for (const said of [cls, "none", undefined]) {
      const rows = (cls === "phone" ? ROWS_EMAIL : ROWS).map((r) => { const { phone, phones: _q, ...rest } = r as Record<string, unknown>; return { ...rest, ...(cls === "email" ? { phone } : {}), [field]: value }; });
      const run = await runPlan({ ...mapOf(extra), ...(said ? { unmet_contact: said } : {}) }, { rows, fieldsWanted: [asked] });
      expect([value, said, run.honest]).toEqual([value, said, []]);
    }
  });
  it("G11: a wrong broad class never blurs a narrower ask the source does not name", async () => {
    const run = await runPlan({ ...mapOf([{ ...PHONE_EXTRA, kind: "whatsapp" }], "أرقام واتساب", "أرقام تليفون"), unmet_contact: "phone" }, { fieldsWanted: ["أرقام واتساب"] });
    expect(run.honest).toEqual([WHATSAPP_LINE]);
    const broad = await runPlan({ ...mapOf([{ ...PHONE_EXTRA, path: ["mobile"] }], "هواتف المطاعم", "أرقام تليفون"), unmet_contact: "phone" }, { rows: ROWS.map(({ phone, phones: _q, ...r }) => ({ ...r, mobile: phone })), fieldsWanted: ["هواتف المطاعم"] });
    expect(broad.honest.join()).not.toContain("هواتف المطاعم");
  });
  it("G12: correcting one title never renames another column that is already right", async () => {
    const run = await runPlan(mapOf([{ ...PHONE_EXTRA, kind: "email" }, EMAIL_EXTRA], MAIL, "أرقام تليفونات المطاعم"), { rows: ROWS_EMAIL });
    expect(JSON.stringify(run.pub.stages[0].columns)).toContain(MAIL);
  });
  it.each([false, true])("G8: two asks that end with the same word are both told (reverse=%s)", async (reverse) => {
    const mail = { map: { ...mapOf([PHONE_EXTRA], "إيميلات المطاعم", "أرقام تليفونات المطاعم"), unmet_contact: "email" }, fieldsWanted: ["إيميلات المطاعم"] };
    const whats = { map: mapOf([{ ...PHONE_EXTRA, kind: "whatsapp" }], "واتساب المطاعم", "أرقام تليفون"), fieldsWanted: ["واتساب المطاعم"] };
    const [a, b] = reverse ? [whats, mail] : [mail, whats];
    const run = await runPlan(a.map, { fieldsWanted: a.fieldsWanted, second: b, words: ["عايز إيميلات مطاعم المعادي وواتساب مطاعم القاهرة"] });
    expect(run.honest).toEqual([`ملفك فيه أرقام تليفون من بيانات المصدر؛ ما نقدرش نضمن ${reverse ? "واتساب المطاعم ولا الإيميل" : "الإيميل ولا واتساب المطاعم"}.`]);
  });
});

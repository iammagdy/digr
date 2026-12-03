import { describe, expect, it } from "vitest";
import { customerPlanView, validateAndPricePlan, type PlanLookup } from "../src/lib/agentMission/plan";
import { approveMission } from "../src/lib/agentMission/lifecycle";
import { bindQuantityDetailed, bindQuantityNoun } from "../src/lib/agentMission/quantity";
import { REVISION_JOINER_AR } from "../src/lib/agentMission/revisionText";
import { fakeMoneyClient } from "./helpers/agentMoney";
import { sizeCountOf } from "../agent/src/sizeEnforce";
import overlay from "../data/treg/endpoint_metadata_overlay.json";

/**
 * DT-20261202-size-next2 RC3 (PLAN-v2 §1 RC3 + CTO rulings A1, A5(a), A5(b'), G1, G1a, G4): the company count in a size context, on the real validator → public card → fake approval.
 * - Main's read is byte-identical; the typed re-read (X1) also fires when the STRUCTURAL company-size stage has no trusted binding.
 * - Trust comes from an answer, from a binding on ANOTHER stage (G1a), or from a catalog noun of the company stage. Title text is never a trust signal.
 * - The company stage counts its endpoint's catalog noun plus the catalog noun of every size-marked endpoint.
 */

const QUOTE = "من ٥١ لـ٢٠٠ موظف";
const ARK = "aiark.companies.search";
const T1 = "شركات البرمجيات في مصر";
const TY10 = "عايز ١٠ شركات برمجيات في مصر من ٥١ لـ٢٠٠ موظف";
const TY200 = "عايز ٢٠٠ شركة برمجيات في مصر من ٥١ لـ٢٠٠ موظف";
const NOCOUNT = "عايز شركات برمجيات في مصر من ٥١ لـ٢٠٠ موظف";
const REV = (a: string, b: string) => `${a} ${REVISION_JOINER_AR} ${b}`;
const META = overlay as Record<string, any>;

interface Child { title: string; endpoint: string; expected: number; per: number }
interface World {
  title: string; request: string; typed?: string[] | null; quotes?: string[]; answer?: string; expected?: number;
  endpoint?: string; cap?: string | null; child?: Child; noPeople?: boolean; costUsd?: number; sampleRows?: number;
  /** EXC-1: the size condition's structured values (said_values) as the conditions call tags them */
  values?: string[];
}
interface Seam { requested: number | null; stageKey: string | null; rows: number[]; cardRows: number; cardHold: number; hold: number }

/** validator → public card → fake approval; the displayed hold must equal the approved hold */
async function seam(w: World): Promise<Seam> {
  const ep = w.endpoint ?? ARK;
  const lookup: PlanLookup = {
    call: (id) => ({ id, endpointId: id === "call_0002" && w.child ? w.child.endpoint : ep, ok: true, costUsd: w.costUsd ?? 0.0005, rows: w.sampleRows ?? 5, params: {} }) as never,
    evidenceText: () => "شركة مثال https://example.com", endpointAllowed: () => true, requestText: w.request,
    ...(w.answer ? { answerText: w.answer } : {}),
    ...(w.typed ? { sizeCount: sizeCountOf((w.quotes ?? [QUOTE]).map((said) => ({ key: "company_size", names: ["company_size"], said, ...(w.values ? { said_values: w.values } : {}) })), w.typed, undefined, w.answer ?? null)! } : {}),
    ...(w.child || w.noPeople === false ? {} : { plannerDecidedNoPeople: true }),
    ...(w.cap !== undefined ? { endpointCapability: (id: string) => (id === ep ? w.cap ?? null : id === ARK ? w.cap ?? null : null) } : {}),
  };
  const root = { key: "companies", title_ar: w.title, endpoint_id: ep, expected_rows: w.expected ?? 10, parent_key: null, deliver: true, columns: [{ key: "name", title_ar: "اسم" }, { key: "country", title_ar: "الدولة" }], sample_rows: [{ id: "c", name: "شركة مثال", country: "EG" }], measured_by: ["call_0001"] };
  const child = w.child ? { key: "people", title_ar: w.child.title, endpoint_id: w.child.endpoint, expected_rows: w.child.expected, per_parent_rows: w.child.per, parent_key: "companies", deliver: true, columns: [{ key: "name", title_ar: "الاسم" }], sample_rows: [{ id: "p", name: "شخص مثال" }], measured_by: ["call_0002"] } : null;
  const r = validateAndPricePlan({ summary_ar: "شركات برمجيات مصرية.", stages: child ? [root, child] : [root] }, lookup);
  if (!r.ok) throw new Error(JSON.stringify(r.issues));
  const pub = customerPlanView(r.plan);
  const money = fakeMoneyClient({ balance: 50000 });
  const ap = await approveMission(money.client, { id: "msn_sn2", user_id: "user_sn2", plan: r.plan });
  if (!ap.ok) throw new Error(JSON.stringify(ap));
  expect(ap.reservePoints).toBe(pub.price.reserve_points);
  return { requested: r.plan.quantity?.requested ?? null, stageKey: r.plan.quantity?.stage_key ?? null, rows: r.plan.stages.map((s) => s.planned_rows), cardRows: pub.price.delivered_rows, cardHold: pub.price.reserve_points, hold: ap.reservePoints };
}
const tenAt200 = (s: Seam) => expect([s.requested, ...s.rows, s.cardRows, s.cardHold, s.hold]).toEqual([10, 10, 10, 200, 200]);
const twoHundredAt209 = (s: Seam) => expect([s.requested, ...s.rows, s.hold]).toEqual([200, 200, 209]);

describe("DT-20261202-size-next2 RC3: bindQuantityNoun is the same binding as bindQuantityDetailed plus the counted noun", () => {
  const refs = [{ index: 0, title_ar: "شركات البرمجيات", deliver: true }, { index: 1, title_ar: "مديرين الشركات", deliver: true }];
  it.each([["عايز ١٠ شركات"], ["عايز ٥٠ مدير من ١٠ شركات"], ["ويكون عندهم ٢٠٠ تقييم"], ["مفيش رقم"], [""]])("%s → the same index/value/named; the noun is the counted word", (text) => {
    const a = bindQuantityDetailed(text, refs);
    const b = bindQuantityNoun(text, refs);
    expect(b === null ? null : { index: b.index, value: b.value, named: b.named }).toEqual(a);
    if (b) expect(b.noun.length).toBeGreaterThan(0);
  });
  it("bindQuantityDetailed returns exactly {index, value, named} (callers use toEqual)", () => {
    expect(Object.keys(bindQuantityDetailed("عايز ١٠ شركات", refs)!)).toEqual(["index", "value", "named"]);
  });
});

describe("DT-20261202-size-next2 C: company count in a size context (validator → card → fake approval)", () => {
  it("C-1 Count words: typed [turn 1, «ويكون عندهم ٢٠٠ تقييم»] (200 is a size number) → 10 / hold 200", async () => {
    tenAt200(await seam({ title: "شركات وبياناتها المتاحة", request: REV(TY10, "ويكون عندهم ٢٠٠ تقييم"), typed: [TY10, "ويكون عندهم ٢٠٠ تقييم"] }));
  });
  it("C-1b «ويكون عندهم ٣٠٠ تقييم» (NOT a size number) → the new trigger: 10 / hold 200, never 300", async () => {
    tenAt200(await seam({ title: "شركات وبياناتها المتاحة", request: REV(TY10, "ويكون عندهم ٣٠٠ تقييم"), typed: [TY10, "ويكون عندهم ٣٠٠ تقييم"] }));
  });
  it("C-2 «١٠ شركات» → 10 / hold 200", async () => tenAt200(await seam({ title: T1, request: TY10, typed: [TY10] })));
  it("C-3 size context, no count anywhere, proposal 20 → no quantity, 20 rows", async () => {
    const s = await seam({ title: T1, request: NOCOUNT, typed: [NOCOUNT], expected: 20 });
    expect([s.requested, ...s.rows]).toEqual([null, 20]);
  });
  it("C-3b (A4) size context, no count, proposal 51 or 200 → 20 rows (E2), never the size number", async () => {
    for (const expected of [51, 200]) {
      const s = await seam({ title: T1, request: NOCOUNT, typed: [NOCOUNT], expected });
      expect([s.requested, ...s.rows]).toEqual([null, 20]);
    }
  });
  it("C-3c (A4) NO size context, proposal 51 → 51 (main: no universal default)", async () => {
    const s = await seam({ title: T1, request: "عايز شركات برمجيات في مصر", expected: 51 });
    expect([s.requested, ...s.rows]).toEqual([null, 51]);
  });
  it("C-3d «ويكون عندهم ٣٠٠ تقييم» with no typed company count, proposal 20 → no quantity, 20 rows (never 300)", async () => {
    const s = await seam({ title: "شركات وبياناتها المتاحة", request: REV(NOCOUNT, "ويكون عندهم ٣٠٠ تقييم"), typed: [NOCOUNT, "ويكون عندهم ٣٠٠ تقييم"], expected: 20 });
    expect([s.requested, ...s.rows]).toEqual([null, 20]);
  });
  it("C-4 «٢٠٠ شركة» → 200 / hold 209", async () => twoHundredAt209(await seam({ title: T1, request: TY200, typed: [TY200] })));
  it("C-6 a title with no noun («البرمجيات في مصر») + typed 10 → 10 / hold 200", async () => tenAt200(await seam({ title: "البرمجيات في مصر", request: TY10, typed: [TY10] })));
  it("C-7 title «شركات بعدد الموظفين من ٥١ لـ٢٠٠» + «٣٠٠ موظف» in the request → «موظف» is no catalog noun of the stage → re-read → 10", async () => {
    tenAt200(await seam({ title: "شركات بعدد الموظفين من ٥١ لـ٢٠٠", request: "شركات برمجيات في مصر ٣٠٠ موظف", typed: [TY10] }));
  });
  it("C-8 a title with no noun + «عايز ١٢ شركة» → trusted by the catalog noun → 12", async () => {
    const t = "عايز ١٢ شركة برمجيات في مصر من ٥١ لـ٢٠٠ موظف";
    const s = await seam({ title: "البرمجيات في مصر", request: t, typed: [t] });
    expect([s.requested, ...s.rows]).toEqual([12, 12]);
  });
  it("C-8e (kills M13) the request's count named by the CATALOG noun («عددها ١٢ شركة») while the typed turn has none → trusted main read: 12", async () => {
    const s = await seam({ title: "البرمجيات في مصر", request: "شركات برمجيات في مصر من ٥١ لـ٢٠٠ موظف، عددها ١٢ شركة", typed: [NOCOUNT] });
    expect([s.requested, ...s.rows]).toEqual([12, 12]);
  });
  it("C-9 title «قائمة الموظفين في الشركات» + «٢٠٠ موظف» in the request → never 200 people/employees: 10 / hold 200", async () => {
    tenAt200(await seam({ title: "قائمة الموظفين في الشركات", request: `${TY10} ٢٠٠ موظف`, typed: [TY10] }));
  });
  it("C-9 the same title with typed 10 only → 10 / hold 200", async () => tenAt200(await seam({ title: "قائمة الموظفين في الشركات", request: TY10, typed: [TY10] })));
});

describe("DT-20261202-size-next2 G1/G1a: a binding on ANOTHER stage is kept; the size guard stays on every stage", () => {
  const MIX = ["عايز ١٠ شركات برمجيات في مصر ومدير من كل شركة", "ويكون الحد الأقصى ٢٠٠ موظف"];
  it.each([["aviato.companies.employees"], ["blitzapi.people.employee-finder"], ["tomba.companies.emails.list"]])("C-9b (G4: REVISION_JOINER_AR) Mixed, a child titled «الموظفين» on %s → companies 10, people = proposal 10, never 200", async (endpoint) => {
    const s = await seam({ title: T1, request: REV(MIX[0], MIX[1]), typed: MIX, child: { title: "الموظفين", endpoint, expected: 10, per: 1 } });
    expect([s.requested, s.stageKey, ...s.rows]).toEqual([10, "companies", 10, 10]);
  });
  const PPL = "عايز ٥٠ موظف من شركات برمجيات في مصر من ٥١ لـ٢٠٠ موظف";
  it.each([["aviato.companies.employees"], ["blitzapi.people.employee-finder"]])("C-8b (G4, kills M13) people count 50 on a child whose catalog noun is «موظف» (%s) → 50 people", async (endpoint) => {
    expect(META[endpoint]?.item_noun_ar?.singular).toBe("موظف");
    const s = await seam({ title: T1, request: PPL, typed: [PPL], child: { title: "الموظفين", endpoint, expected: 50, per: 5 } });
    expect([s.requested, s.stageKey, ...s.rows]).toEqual([50, "people", 10, 50]);
  });
  it("C-8c (G1a) «عايز ٥٠ موظف …» with a «شخص» child proposing 200 → 50 / hold 203", async () => {
    expect(META["tomba.companies.emails.list"]?.item_noun_ar?.singular).toBe("شخص");
    const s = await seam({ title: T1, request: PPL, typed: [PPL], child: { title: "الموظفين", endpoint: "tomba.companies.emails.list", expected: 200, per: 20 } });
    expect([s.requested, ...s.rows, s.cardHold, s.hold]).toEqual([50, 10, 50, 203, 203]);
  });
  it("C-8d (G1a) «عايز ٥٠ مدير …» with a «شخص» child «المديرين» proposing 200 → 50 / hold 203", async () => {
    const t = "عايز ٥٠ مدير من شركات برمجيات في مصر من ٥١ لـ٢٠٠ موظف";
    const s = await seam({ title: T1, request: t, typed: [t], child: { title: "المديرين", endpoint: "tomba.companies.emails.list", expected: 200, per: 20 } });
    expect([s.requested, ...s.rows, s.cardHold, s.hold]).toEqual([50, 10, 50, 203, 203]);
  });
  it("G1 (HoCR r2 P0-1) «عايز ٥٠ مدير من ١٠ شركات برمجيات من ٥١ لـ٢٠٠ موظف», child «مديرين الشركات» (catalog noun «موظف») proposed at 10 → 10 + 50, displayed hold = approved hold (203 with this evidence, as on e924fa77)", async () => {
    const t = "عايز ٥٠ مدير من ١٠ شركات برمجيات من ٥١ لـ٢٠٠ موظف";
    const s = await seam({ title: T1, request: t, typed: [t], child: { title: "مديرين الشركات", endpoint: "blitzapi.people.employee-finder", expected: 10, per: 6 } });
    expect([s.requested, s.stageKey, ...s.rows, s.cardHold, s.hold]).toEqual([50, "people", 10, 50, 203, 203]);
  });
  it("G1 «الحد الأقصى ٢٠٠ موظف» never binds 200 to any stage (a child named «موظفين» by its catalog noun): the old size guard", async () => {
    const t = ["عايز ١٠ شركات برمجيات في مصر وموظفين من كل شركة", "ويكون الحد الأقصى ٢٠٠ موظف"];
    const s = await seam({ title: T1, request: REV(t[0], t[1]), typed: t, child: { title: "موظفين الشركات", endpoint: "blitzapi.people.employee-finder", expected: 10, per: 1 } });
    expect(s.rows).not.toContain(200);
    expect(s.requested).not.toBe(200);
  });
});

describe("DT-20261202-size-next2 C-10/C-11 (A5(b')): a place-noun source in the STRUCTURAL company stage takes the company count", () => {
  // Test data: no catalog endpoint today has a non-company noun AND a marked capability; the lookup gives the maps endpoint the marked capability (fixture)
  const MAPS = "contextdev.parse.google-maps";
  it("fixture check: the maps endpoint's catalog noun is not «شركة»", () => {
    expect(META[MAPS]?.item_noun_ar?.singular).toBeTruthy();
    expect(META[MAPS]?.item_noun_ar?.singular).not.toBe("شركة");
  });
  it("C-10 «عايز ٣٢ شركة …», title with no noun → 32", async () => {
    const t = "عايز ٣٢ شركة برمجيات في مصر من ٥١ لـ٢٠٠ موظف";
    const s = await seam({ endpoint: MAPS, cap: "COMPANIES", title: "البرمجيات في مصر", request: t, typed: [t], expected: 40 });
    expect([s.requested, ...s.rows]).toEqual([32, 32]);
  });
  it("C-11 the same structure: «١٠ شركات» → 10 / hold 200; «٢٠٠ شركة» → 200 / hold 209", async () => {
    tenAt200(await seam({ endpoint: MAPS, cap: "COMPANIES", title: "البرمجيات في مصر", request: TY10, typed: [TY10], expected: 40 }));
    twoHundredAt209(await seam({ endpoint: MAPS, cap: "COMPANIES", title: "البرمجيات في مصر", request: TY200, typed: [TY200], expected: 40 }));
  });
});

describe("DT-20261202-size-next2 X (A1): no size context → main, byte-identical", () => {
  const POSTS = "treg.x.search.posts";
  it("X-1 «عايز ٢٠ منشور …» with a proposal of 200 → 20 rows / hold 209 on validator, card and approval", async () => {
    const s = await seam({ endpoint: POSTS, title: "منشورات عن التقنية", request: "عايز ٢٠ منشور عن التقنية على منصة إكس", expected: 200, costUsd: 0.001, sampleRows: 1 });
    expect([s.requested, ...s.rows, s.cardRows, s.cardHold, s.hold]).toEqual([20, 20, 20, 209, 209]);
  });
  it("X-2 the reverse «عايز ٢٠٠ منشور …» with a proposal of 20 → 200 rows / hold 1,348", async () => {
    const s = await seam({ endpoint: POSTS, title: "منشورات عن التقنية", request: "عايز ٢٠٠ منشور عن التقنية على منصة إكس", expected: 20, costUsd: 0.001, sampleRows: 1 });
    expect([s.requested, ...s.rows, s.cardRows, s.cardHold, s.hold]).toEqual([200, 200, 200, 1348, 1348]);
  });
  it("R58 «٣٢ شركة» with no size context → 32 (main)", async () => {
    const s = await seam({ title: T1, request: "عايز ٣٢ شركة برمجيات في مصر" });
    expect([s.requested, ...s.rows]).toEqual([32, 32]);
  });
});

describe("DT-20261202-size-next2 G-1 (A8): no size-capable root → the re-read binds nothing (gap G), on a VALID plan shape", () => {
  it("places root + people child (people rows ≤ parent rows), typed «١٠ شركات» + «الحد الأقصى ٢٠٠ موظف» → no quantity; the people keep their proposal (never 200)", async () => {
    const t = ["عايز ١٠ شركات برمجيات في مصر ومدير من كل شركة", "ويكون الحد الأقصى ٢٠٠ موظف"];
    const s = await seam({ endpoint: "litescrape.apple_maps.places", title: "أماكن في مصر", request: REV(t[0], t[1]), typed: t, expected: 10, child: { title: "مدير من كل مكان", endpoint: "blitzapi.people.employee-finder", expected: 10, per: 1 } });
    expect(s.requested).toBeNull();
    expect(s.rows).toEqual([10, 10]);
  });
});

describe("EXC-1 (D-0388) a2/a3/X2: a size number is never a per-parent count; a root count the customer named with its catalog noun in their own words stays", () => {
  const AT_MOST = "الحد الأقصى ٢٠٠ موظف";
  const MIX = ["عايز ١٠ شركات برمجيات في مصر ومدير من كل شركة", "ويكون الحد الأقصى ٢٠٠ موظف"];
  const BUCKETS = ["1 to 10", "11 to 50", "51 to 200"];
  const REWRITE1 = "١٠ شركات برمجيات في مصر، حجم كل شركة لا يتجاوز ٢٠٠ موظف، مع مدير من كل شركة";
  const REWRITE2 = "١٠ شركات برمجيات في مصر، ومدير من كل شركة، بحد أقصى ٢٠٠ موظف للشركة";
  const people = (endpoint = "aviato.companies.employees", expected = 10, per = 1, title = "موظفو كل شركة") => ({ title, endpoint, expected, per });
  const tenPlusTen = (s: Seam) => expect([s.requested, s.stageKey, ...s.rows, s.cardHold]).toEqual([10, "companies", 10, 10, s.hold]);

  it.each([["aviato.companies.employees"], ["leadmagic.x.employee-finder"]])("E1 (MX-2 rewrite «حجم كل شركة لا يتجاوز ٢٠٠ موظف») on %s → 10 + 10, never 2,000", async (endpoint) => {
    tenPlusTen(await seam({ title: T1, request: REWRITE1, typed: MIX, quotes: [AT_MOST], child: people(endpoint) }));
  });
  it("E2 (MX-3 rewrite «بحد أقصى ٢٠٠ موظف للشركة») → 10 + 10", async () => {
    tenPlusTen(await seam({ title: T1, request: REWRITE2, typed: MIX, quotes: [AT_MOST], child: people() }));
  });
  it("E3 (a3) the conditions call tagged «≤ ٢٠٠» with the buckets 1–10 / 11–50 / 51–200 → «١٠ شركات» is still the count: 10 + 10", async () => {
    tenPlusTen(await seam({ title: T1, request: REWRITE1, typed: MIX, quotes: [AT_MOST], values: BUCKETS, child: people() }));
  });
  it("E3b (a3, kills M-a3) a company root that is NOT size-capable (catalog noun «شركة», no size marker) + the bucket-tagged limit → «١٠ شركات» typed is still 10", async () => {
    const t = "عايز ١٠ شركات برمجيات في مصر والحد الأقصى ٢٠٠ موظف";
    const s = await seam({ endpoint: "tomba.companies.search.reveal", title: T1, request: t, typed: [t], quotes: [AT_MOST], values: BUCKETS, expected: 25 });
    expect([s.requested, ...s.rows, s.cardHold, s.hold]).toEqual([10, 10, 200, 200]);
  });
  it("E4 one message «… ومدير من كل شركة والحد الأقصى ٢٠٠ موظف» → 10 + 10", async () => {
    const t = "عايز ١٠ شركات برمجيات في مصر ومدير من كل شركة والحد الأقصى ٢٠٠ موظف";
    tenPlusTen(await seam({ title: T1, request: t, typed: [t], quotes: [AT_MOST], values: BUCKETS, child: people() }));
  });
  it("E5 counter: «و٣ مديرين من كل شركة» + the limit → 10 + 30", async () => {
    const t = "عايز ١٠ شركات برمجيات في مصر و٣ مديرين من كل شركة والحد الأقصى ٢٠٠ موظف";
    const s = await seam({ title: T1, request: t, typed: [t], quotes: [AT_MOST], values: BUCKETS, child: people("aviato.companies.employees", 30, 3, "مديرين من كل شركة") });
    expect([s.requested, ...s.rows, s.cardHold]).toEqual([10, 10, 30, s.hold]);
  });
  it("E6 counter: «و٥٠ مدير من كل شركة» with the bucket bound 50, proposal 1 per company → 10 + 500 (only the located size span is blanked)", async () => {
    const t = "عايز ١٠ شركات برمجيات في مصر و٥٠ مدير من كل شركة والحد الأقصى ٢٠٠ موظف";
    const s = await seam({ title: T1, request: t, typed: [t], quotes: [AT_MOST], values: BUCKETS, child: people("aviato.companies.employees", 10, 1, "مديرين من كل شركة") });
    // the customer's 50 per company is read (the bucket bound 50 is not a quote digit): 10 + 500, never the proposal's 10
    expect([s.requested, ...s.rows, s.cardHold]).toEqual([10, 10, 500, s.hold]);
  });
  it("E7 (X2) «عايز ٢٠٠ شركة … والحد الأقصى ٢٠٠ موظف» → 200 / hold 209: the customer named 200 companies in their own words", async () => {
    const t = "عايز ٢٠٠ شركة برمجيات في مصر والحد الأقصى ٢٠٠ موظف";
    const s = await seam({ title: T1, request: t, typed: [t], quotes: [AT_MOST], values: BUCKETS, expected: 200 });
    expect([s.requested, ...s.rows, s.cardRows, s.cardHold, s.hold]).toEqual([200, 200, 200, 209, 209]);
  });
  it("E7b (X2) «عايز شركات … والحد الأقصى ٢٠٠ موظف», no named count, proposal 200 → 20 / hold 200, never 200", async () => {
    const t = "عايز شركات برمجيات في مصر والحد الأقصى ٢٠٠ موظف";
    const s = await seam({ title: T1, request: t, typed: [t], quotes: [AT_MOST], values: BUCKETS, expected: 200 });
    expect([s.requested, ...s.rows, s.cardHold, s.hold]).toEqual([null, 20, 200, 200]);
  });
  it("E7c (X2) only the chat rewrite carries «٢٠٠ شركة» → 20 / hold 200 (never from the rewrite)", async () => {
    const t = "عايز شركات برمجيات في مصر والحد الأقصى ٢٠٠ موظف";
    const s = await seam({ title: T1, request: "٢٠٠ شركة برمجيات في مصر بحد أقصى ٢٠٠ موظف", typed: [t], quotes: [AT_MOST], values: BUCKETS, expected: 200 });
    expect([s.requested, ...s.rows, s.cardHold, s.hold]).toEqual([null, 20, 200, 200]);
  });
  it("E8 documents main: NO size context → the rewrite still reads 200 per company (the a1 hand-over supplies the size context live)", async () => {
    const s = await seam({ title: T1, request: REWRITE1, child: people() });
    expect(s.rows).toEqual([10, 2000]);
  });
});

describe("size-next3 (1, D-0389): only the LOCATED size span leaves the per-parent read; an unmatched rewrite never gives a multiplier", () => {
  const T3 = "عايز ١٠ شركات برمجيات في مصر من ٣ إلى ٢٠ موظف، و٣ مدير من كل شركة";
  const Q3 = "من ٣ إلى ٢٠ موظف";
  const T1R = "عايز ١٠ شركات برمجيات في مصر من ١ إلى ٢٠ موظف، و١ مدير من كل شركة";
  const Q1R = "من ١ إلى ٢٠ موظف";
  const PARA3 = "١٠ شركات برمجيات في مصر حجمها بين ٣ و٢٠ موظف مع ٣ مديرين لكل شركة";
  const MIX = ["عايز ١٠ شركات برمجيات في مصر ومدير من كل شركة", "ويكون الحد الأقصى ٢٠٠ موظف"];
  const AT_MOST = "الحد الأقصى ٢٠٠ موظف";
  const PER_CO = "عايز ١٠ شركات برمجيات في مصر ومدير من كل شركة، وحجم كل شركة لا يتجاوز ٢٠٠ موظف";
  const Q_PER_CO = "حجم كل شركة لا يتجاوز ٢٠٠ موظف";
  const REWRITE1 = "١٠ شركات برمجيات في مصر، حجم كل شركة لا يتجاوز ٢٠٠ موظف، مع مدير من كل شركة";
  const REWRITE2 = "١٠ شركات برمجيات في مصر، ومدير من كل شركة، بحد أقصى ٢٠٠ موظف للشركة";
  const ppl = (expected: number, per: number) => ({ title: "مديرين من كل شركة", endpoint: "aviato.companies.employees", expected, per });
  const rowsOf = (s: Seam) => { expect(s.cardHold).toBe(s.hold); return [s.requested, ...s.rows]; };

  it("N3-1 HoCR collision «من ٣ إلى ٢٠ موظف، و٣ مدير من كل شركة», proposal 1 per company → 10 + 30, displayed = held (e06: 10 + 10)", async () => {
    expect(rowsOf(await seam({ title: T1, request: T3, typed: [T3], quotes: [Q3], child: ppl(10, 1) }))).toEqual([10, 10, 30]);
  });
  it("N3-2 the same with a misleading proposal of 8 per company → 10 + 30 (e06: 10 + 80)", async () => {
    expect(rowsOf(await seam({ title: T1, request: T3, typed: [T3], quotes: [Q3], child: ppl(80, 8) }))).toEqual([10, 10, 30]);
  });
  it("N3-3 the range starts at 1 and «و١ مدير من كل شركة», proposal 8 → 10 + 10, the typed 10 companies kept (e06: 10 + 80)", async () => {
    expect(rowsOf(await seam({ title: T1, request: T1R, typed: [T1R], quotes: [Q1R], child: ppl(80, 8) }))).toEqual([10, 10, 10]);
  });
  it("N3-3b control: the same with proposal 1 → 10 + 10", async () => {
    expect(rowsOf(await seam({ title: T1, request: T1R, typed: [T1R], quotes: [Q1R], child: ppl(10, 1) }))).toEqual([10, 10, 10]);
  });
  it("N3-4 the chat rewrite paraphrased the size span, proposal 8 → the typed turns with the span blanked: 10 + 30 (e06: 10 + 80)", async () => {
    expect(rowsOf(await seam({ title: T1, request: PARA3, typed: [T3], quotes: [Q3], child: ppl(80, 8) }))).toEqual([10, 10, 30]);
  });
  it("N3-5 a rewrite that invents «٥ مديرين» never gives the multiplier: typed «ومدير من كل شركة» → 10 + 10 (e06: 10 + 50)", async () => {
    expect(rowsOf(await seam({ title: T1, request: "١٠ شركات برمجيات في مصر و٥ مديرين من كل شركة، حجم كل شركة لا يتجاوز ٢٠٠ موظف", typed: MIX, quotes: [AT_MOST], child: ppl(10, 1) }))).toEqual([10, 10, 10]);
  });
  it("N3-5b (P0 r1) the rewrite keeps the stored quote VERBATIM and invents «٥ مديرين»: the matched quote authenticates only itself → typed turns, 10 + 10 (0111de00: 10 + 50)", async () => {
    expect(rowsOf(await seam({ title: T1, request: "١٠ شركات برمجيات في مصر و٥ مديرين من كل شركة، ويكون الحد الأقصى ٢٠٠ موظف", typed: MIX, quotes: [AT_MOST], child: ppl(10, 1) }))).toEqual([10, 10, 10]);
  });
  // NEXT4 N4-S (D-0412): the answer is passed to sizeCountOf as runMission passes mission.answer_text; its VALID size spans are blanked before the count read, a swallowed quote (M3) never
  const Q3S = "من ٣ إلى ٢٠ موظف";
  it("N4-S1 (NEXT4) the answer carries only the size «من ٣ إلى ٢٠ موظف» → it is no count: the typed 10 companies stand, displayed = held", async () => {
    const s = await seam({ title: T1, request: "عايز ١٠ شركات برمجيات في مصر", typed: ["عايز ١٠ شركات برمجيات في مصر"], answer: Q3S, quotes: [Q3S] });
    expect([s.requested, ...s.rows, s.cardHold]).toEqual([10, 10, s.hold]);
  });
  it("N4-S2 (NEXT4 counter) the answer names a count AND the size «٢٠ شركة من ٣ إلى ٢٠ موظف» → the named 20 companies are kept", async () => {
    const s = await seam({ title: T1, request: "عايز شركات برمجيات في مصر", typed: ["عايز شركات برمجيات في مصر"], answer: "٢٠ شركة " + Q3S, quotes: [Q3S] });
    expect([s.requested, ...s.rows, s.cardHold]).toEqual([20, 20, s.hold]);
  });
  it("N4-S3 (NEXT4 counter, M3) the stored quote swallowed the count «٢٠ شركة من ٣ لـ٢٠ موظف» in the answer → never blanked, the named 20 companies are kept (d8b55703: null + 10)", async () => {
    const a = "٢٠ شركة من ٣ لـ٢٠ موظف";
    const s = await seam({ title: T1, request: "عايز شركات برمجيات في مصر", typed: ["عايز شركات برمجيات في مصر"], answer: a, quotes: [a] });
    expect([s.requested, ...s.rows, s.cardHold]).toEqual([20, 20, s.hold]);
  });
  // EX1 P0-2 (D-0417, HoCR gate2 r2): a quote with two numbers is a size range only when no number is a count named with the size stage's catalog noun; that count survives the masking
  const NAMED25 = "٢٥ شركة بحد أقصى ٢٠ موظف";
  it("EX1-P2a the stored quote in the answer «٢٥ شركة بحد أقصى ٢٠ موظف» → the named 25 companies survive the masking, displayed = held (aefff6a1: 20, the default)", async () => {
    const s = await seam({ title: T1, request: "عايز شركات برمجيات في مصر", typed: ["عايز شركات برمجيات في مصر"], answer: NAMED25, quotes: [NAMED25] });
    expect([s.requested, ...s.rows, s.cardHold]).toEqual([25, 25, s.hold]);
  });
  it("EX1-P2b the same quote in the typed turn «عايز ٢٥ شركة بحد أقصى ٢٠ موظف» → 25, displayed = held (aefff6a1: 20)", async () => {
    const t = "عايز " + NAMED25 + " برمجيات في مصر";
    const s = await seam({ title: T1, request: t, typed: [t], quotes: [NAMED25] });
    expect([s.requested, ...s.rows, s.cardHold]).toEqual([25, 25, s.hold]);
  });
  it("EX1-P2c the M3 shape «٢٥ شركة من ٣ لـ٢٠ موظف» in the answer → 25, displayed = held", async () => {
    const a = "٢٥ شركة من ٣ لـ٢٠ موظف";
    const s = await seam({ title: T1, request: "عايز شركات برمجيات في مصر", typed: ["عايز شركات برمجيات في مصر"], answer: a, quotes: [a] });
    expect([s.requested, ...s.rows, s.cardHold]).toEqual([25, 25, s.hold]);
  });
  it.each([["عايز ١٠ شركات برمجيات في مصر", 10, 10], ["عايز شركات برمجيات في مصر", null, 10]])("EX1-P2d counter: a lone employee bound «بحد أقصى ٢٠ موظف» in the answer is never a company count, never 20 (typed «%s» → requested %s, rows %i: the typed count or the proposal)", async (typed, requested, rows) => {
    const q = "بحد أقصى ٢٠ موظف";
    const s = await seam({ title: T1, request: typed, typed: [typed], answer: q, quotes: [q] });
    expect([s.requested, ...s.rows, s.cardHold]).toEqual([requested, rows, s.hold]);
  });
  it("EX1-P2e counter: a closed employee range «من ٣ إلى ٢٠ موظف» (no catalog company noun in it) is still blanked whole → the typed 10", async () => {
    const s = await seam({ title: T1, request: "عايز ١٠ شركات برمجيات في مصر", typed: ["عايز ١٠ شركات برمجيات في مصر"], answer: Q3S, quotes: [Q3S] });
    expect([s.requested, ...s.rows, s.cardHold]).toEqual([10, 10, s.hold]);
  });
  it("N3-6 one message whose located quote has the per-company shape «حجم كل شركة لا يتجاوز ٢٠٠ موظف» → 10 + 10 (no size context: 2,000)", async () => {
    expect(rowsOf(await seam({ title: T1, request: PER_CO, typed: [PER_CO], quotes: [Q_PER_CO], child: ppl(10, 1) }))).toEqual([10, 10, 10]);
    expect((await seam({ title: T1, request: PER_CO, child: ppl(10, 1) })).rows).toEqual([10, 2000]);
  });
  it("N3-7 the request does not carry the quote (REWRITE2), the typed turn does → the typed turn with the span blanked: 10 + 10", async () => {
    expect(rowsOf(await seam({ title: T1, request: REWRITE2, typed: [PER_CO], quotes: [Q_PER_CO], child: ppl(10, 1) }))).toEqual([10, 10, 10]);
  });
  it("N3-8 the stored quote is in NO typed turn → no word is read as a per-parent count: the proposal stands, 10 + 10, never 2,000", async () => {
    expect(rowsOf(await seam({ title: T1, request: REWRITE1, typed: [PER_CO], quotes: [AT_MOST], child: ppl(10, 1) }))).toEqual([10, 10, 10]);
  });
  it("N3-9 (A1) the size said AGAIN in a later turn, only the first is the stored quote: «ويكون الحد الأقصى ٢٠٠ موظف» is the size (its unit «موظف»), never 200 per company → 10 + 10", async () => {
    const t = ["عايز ١٠ شركات برمجيات في مصر من ٥١ لـ٢٠٠ موظف، ومدير من كل شركة", "ويكون الحد الأقصى ٢٠٠ موظف"];
    expect(rowsOf(await seam({ title: T1, request: "١٠ شركات برمجيات في مصر حجمها من ٥١ إلى ٢٠٠ موظف ومدير من كل شركة", typed: t, quotes: ["من ٥١ لـ٢٠٠ موظف"], child: ppl(10, 1) }))).toEqual([10, 10, 10]);
  });
  it("N3-10 (A1 counter) a per-company count of ANOTHER noun equal to a range number stays: «و٢٠ مدير من كل شركة» with «من ٣ إلى ٢٠ موظف» → 10 + 200", async () => {
    const t = "عايز ١٠ شركات برمجيات في مصر من ٣ إلى ٢٠ موظف، و٢٠ مدير من كل شركة";
    expect(rowsOf(await seam({ title: T1, request: t, typed: [t], quotes: [Q3], child: ppl(10, 1) }))).toEqual([10, 10, 200]);
  });
});

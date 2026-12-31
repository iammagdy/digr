import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import ServicesCatalogPage from "../src/app/services/page";
import { CatalogDynamicView } from "../src/components/services/CatalogDynamicView";
import { getSellableCatalogView, pagePriceLineAr } from "../src/lib/servicesCatalogView";
import { rowPagePrice } from "../src/lib/servicePagePrice";
import { buildLiveServicesCatalog, findClassificationRow, getLiveServicesCatalog, isLiveCatalogEndpoint } from "../src/lib/liveServicesCatalog";
import { categoryOf, isListableOnServices, policyVerdict } from "../src/lib/treg/dataPolicy";
import { isSellable, loadTregCatalog } from "../src/lib/treg/catalog";
import { checkCustomerText } from "../src/lib/agentMission/text";
import { PROVIDER_NAME_PATTERN } from "../src/lib/publicCapabilityIds";
import { ACCEPTABLE_USE_SECTIONS, PRIVACY, TERMS } from "../src/lib/legalText";
import { REV10_NEW_ROWS } from "./helpers/rev10NewRows";
import { catalogWithoutRetired41 } from "./helpers/retired41";
import { LOGIN_HELD_IDS } from "./helpers/catalogInputSchema";
import { catalogWithoutRev19, undoRev19InPlace } from "./helpers/rev19";

/**
 * DT-20261204-personal-data-listing (D-0430): the personal-contact lookups are LISTED on /services. The data policy decides (a sensitive rule marked `listed`), the plan card and the planner
 * are untouched. The reviewed Arabic names of the 12 new rows are DATA (scripts/catalog/classification.json); they are written here because the page must show exactly them.
 */
const catalog = loadTregCatalog();
const policy = JSON.parse(readFileSync("data/treg/data_policy.json", "utf8")) as {
  counts: Record<string, number>;
  rules: Array<{ id: string; category: string; listed?: boolean }>;
  rule: Record<string, string>;
  endpoints: Record<string, string>;
};
const EXPLANATIONS: Record<string, string> = JSON.parse(readFileSync("scripts/catalog/explanations.json", "utf8"));

/** `platform|nameAr` of the 12 services this change adds (26 sensitive + 8 other endpoints behind them: 34 endpoints). */
const NEW_SERVICES = [
  "linkedin|العثور على ملف شخص من بريده الإلكتروني",
  "linkedin|صورة ملف شخصي",
  "creators|التعرف على صانع المحتوى من بريده الإلكتروني",
  "creators|ملف صانع محتوى وبيانات تواصله وإحصاءاته",
  "creators|حسابات صانع محتوى على منصات أخرى",
  "people|تحويل اسم مستخدم مطوّر إلى ملف شخصي",
  "people|تحويل بريد إلكتروني إلى حسابات اجتماعية",
  "people|تحويل بريد أو ملف إلى هويات مرتبطة",
  "people|البحث عن البريد الشخصي لشخص",
  "people|توفر البريد الشخصي لملف",
  "people|أرقام الهاتف الشخصية لحساب اجتماعي",
  "people|البحث عن حسابات اجتماعية من رقم هاتف",
];

const servicesOf = (c: ReturnType<typeof getLiveServicesCatalog>) =>
  c.sectors.flatMap((s) => s.platforms.flatMap((p) => p.services.map((v) => ({ sector: s.id, platform: p.slug, key: `${p.slug}|${v.nameAr}`, v }))));
const live = () => getLiveServicesCatalog(catalog);
const shownKeys = () => new Set(servicesOf(live()).map((x) => x.key));
const keyOf = (e: { platform: string }) => `${e.platform}|${findClassificationRow(e as never)?.nameAr ?? ""}`;
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const unlistedRules = () => new Set(policy.rules.filter((r) => r.category === "sensitive" && r.listed !== true).map((r) => r.id));
const sensitiveIds = () => Object.keys(policy.endpoints).filter((id) => policy.endpoints[id] === "sensitive");
const unlistedSensitiveIds = () => sensitiveIds().filter((id) => unlistedRules().has(policy.rule[id]));
const listedSensitiveIds = () => sensitiveIds().filter((id) => !unlistedRules().has(policy.rule[id]));
const textOf = (html: string) => html.replace(/<script[\s\S]*?<\/script>/g, " ").replace(/<[^>]*>/g, " ").replace(/&[a-z#0-9]+;/gi, " ").replace(/\s+/g, " ");

describe("DT-20261204 personal-data listing: the policy lists the personal-contact lookups, nothing else changes", () => {
  it("P1 the 12 services are on /services, the 34 endpoints behind them are live, and the total moves by exactly those 12 (1002 → 1014; platforms stay 101)", () => {
    const keys = shownKeys();
    for (const k of NEW_SERVICES) expect(keys.has(k), k).toBe(true);
    // DT-20261219-treg-undercharge-sweep (rev 10): +2 getleadsio rows now priced (1014 -> 1016, 1010 -> 1012) (core +1: the new people row «جهات الاتصال في مؤسسة بالنطاق أو الدور» is a core row); the 12 rows of this change are unchanged
    // O-RETIRED-HOLD-2 (D-0828): the 28 held ids leave the live catalog: the full list 1016 -> 1013 and the catalog rows alone 1012 -> 1009
    expect(live().counts).toEqual({ sectors: 10, platforms: 101, services: 1011, coreServices: 39 }); // DT-20261229-RETIRED-41 CHANGED: the 2 rows with no tool left are gone (1013 -> 1011, 1009 -> 1007)
    expect(buildLiveServicesCatalog(catalog).counts).toEqual({ sectors: 10, platforms: 99, services: 1007, coreServices: 39 }); // the catalog rows alone; the 4 page parsers come on top
    const privateLive = catalog.endpoints.filter((e) => findClassificationRow(e)?.cls === "private" && isLiveCatalogEndpoint(e, catalog));
    expect(privateLive.length).toBe(33); // O-GH-LIST (PLAN r2 F1.3, PLAN.md:42 'the poll becomes poll-only'; liveServicesCatalog.ts:234 a poll is never a service): 34 -> 33, the GitHub job's poll is no longer a live service; its row stays shown through the trigger
    expect(privateLive.filter((e) => policy.endpoints[e.id] === "sensitive").length).toBe(26);
    expect(new Set(privateLive.map((e) => keyOf(e)))).toEqual(new Set(NEW_SERVICES));
  });

  it("P2 the 14 personal-contact rows that were already shown stay shown, and every listed sensitive endpoint is one the policy marks listed (S1-S5 only)", () => {
    expect(listedSensitiveIds().length).toBe(43);
    expect(unlistedSensitiveIds().length).toBe(7);
    const liveListed = listedSensitiveIds().filter((id) => isLiveCatalogEndpoint(catalog.byId.get(id)!, catalog));
    // DT-20261219-treg-undercharge-sweep (rev 10): getleadsio.people.enrich.from_email (S3) and getleadsio.people.phone.lookup (S5) were credit-zero and are priced, so they are live: 40 -> 42
    expect(liveListed).toEqual(expect.arrayContaining(["getleadsio.people.enrich.from_email", "getleadsio.people.phone.lookup"]));
    expect(liveListed.length).toBe(42); // 14 shown before + 26 now; 3 stay off for their own reasons (a free endpoint with no «free» price type ×2, an unpriced one ×1: the price rule, unchanged)
    expect(new Set(policy.rules.filter((r) => r.listed).map((r) => r.id))).toEqual(new Set(["S1_personal_contact", "S2_reverse_lookup", "S3_identity_resolve", "S4_person_lookup", "S5_enrich_by_email"]));
    for (const r of policy.rules.filter((x) => x.listed)) expect(r.category, r.id).toBe("sensitive");
  });

  it("P3 COUNTER sensitive-never-listed: the 7 advertising-id, personality and home-address endpoints are not live and their rows are not on the page; no blocked id is live", () => {
    const keys = shownKeys();
    const ids = unlistedSensitiveIds();
    expect(ids.length).toBe(7);
    expect(new Set(ids.map((id) => policy.rule[id]))).toEqual(new Set(["S6_advertising_ids", "S7_personality", "S8_home_address_family"]));
    for (const id of ids) {
      const e = catalog.byId.get(id)!;
      expect(isLiveCatalogEndpoint(e, catalog), id).toBe(false);
      expect(keys.has(keyOf(e)), `${id} -> ${keyOf(e)}`).toBe(false);
    }
    const blocked = Object.keys(policy.endpoints).filter((id) => policy.endpoints[id] === "blocked");
    expect(blocked.length).toBe(385); // O-CATALOG-INPUT-SCHEMA: the 38 login holds join the blocked rows (347 -> 385)
    for (const id of blocked) { const e = catalog.byId.get(id); if (e) expect(isLiveCatalogEndpoint(e, catalog), id).toBe(false); }
    // the policy's own answer (three other layers also hide a blocked id, so the question itself is asserted here)
    for (const id of blocked) expect(isListableOnServices(id), id).toBe(false);
    for (const id of ids) expect(isListableOnServices(id), id).toBe(false);
    for (const id of listedSensitiveIds()) expect(isListableOnServices(id), id).toBe(true);
    expect(isListableOnServices("not.an.endpoint")).toBe(true); // an id outside the policy file keeps the answer it had (listed unless blocked); a model-made id is never sellable anyway
    expect(isListableOnServices("apollo.people.search")).toBe(false); // a paused provider is blocked by name
  });

  it("P4 COUNTER own / write / helper classes still hide a line (only `private` stopped hiding): no own, write or helper endpoint is live", () => {
    for (const e of catalog.endpoints) {
      const cls = findClassificationRow(e)?.cls;
      if (cls === "own" || cls === "write" || cls === "helper") expect(isLiveCatalogEndpoint(e, catalog), `${e.id} (${cls})`).toBe(false);
    }
  });

  it("P5 COUNTER the 1002 existing rows are byte-identical (name, explanation, group, price, order); the digest is the one main produces", () => {
    // DT-20261219-treg-undercharge-sweep: the 2 rows rev 10 adds (getleadsio priced) are left out, so the 1002 earlier rows are compared as before
    const cohort = (page: ReturnType<typeof live>) => servicesOf(page).filter((x) => !NEW_SERVICES.includes(x.key) && !REV10_NEW_ROWS.includes(x.key)).map((x) => [x.sector, x.platform, x.v]);
    const stripped = (page: ReturnType<typeof live>) => servicesOf(page).filter((x) => !REV10_NEW_ROWS.includes(x.key)).map((x) => [x.sector, x.platform, { ...x.v, startingUnitPoints: undefined, startingRequestPoints: undefined, pagePrice: undefined }]);
    // DT-20261229-RETIRED-41 CHANGED: with the 41 withdrawals undone both digests are the earlier pins; as committed, the 2 rows with no tool left are gone.
    const without41 = catalogWithoutRetired41();
    undoRev19InPlace(without41); // DT-20261230-TREG-DRIFT (revision 19): every digest here keeps its pin with revision 19 undone
    const before = getLiveServicesCatalog(without41);
    expect([cohort(before).length, sha(JSON.stringify(cohort(before)))]).toEqual([999, "f83a979e43785deb9b3c4bbfd19ece6a02417204f3d690073224443ccdc9335d"]);
    expect(sha(stripped(before).map((r) => JSON.stringify(r)).join("\n"))).toBe("a8775b3f0bf0380ad24530e4afd3639b24c1549f70162ea495d6c7a89683ebf7");
    const rows = cohort(getLiveServicesCatalog(catalogWithoutRev19()));
    expect(rows.length).toBe(997); // DT-20261229-RETIRED-41 CHANGED: 999 -> 997. Earlier: O-RETIRED-HOLD-2 (D-0828): 3 of the cohort's rows leave the live catalog (1002 -> 999)
    // D-0404 (no minimum): the digest of the 1002 rows as the no-minimum branch produced them before #762 (feec5fe9); main's 03f885cd… had the 200 minimum on provider-free rows
    // DT-20261204-no-minimum-2 (D-0437): the 6 listed rows now show their reviewed tariff (YouTube search/channel 5.5→5, YouTube+TikTok comments →0.275, FB comments 8.25→1.034, FB posts 7.425→3.4485); every other row is byte-identical
    // DT-20261204-free-route-price C1 (D-0445): every non-listed row now carries its page price (`pagePrice`: bound / estimate / over the limit, replayed from the plan card's function) instead of `startingUnitPoints`; the digest below is the
    // one with that price field. The control digest beside it leaves the price fields out and is the SAME on 17053e03 (Part A) and on this change: names, explanations, groups, slugs, core flags and order of all 1014 rows are byte-identical.
    // DT-20261216-treg-repricing (rev 6): 26 rows change `pagePrice` only, each from one of the 44 repriced crawl4ai ids (was 8209eb7e…); the control digest below stays f57aaf3d…
    // DT-20261218-treg-price-holds (revision 7, D-0649): only rows that hold one of the 48 revision-7 ids change `pagePrice` (was 86428dc4…); the control digest below stays f57aaf3d…
    // DT-20261219-treg-undercharge-sweep (rev 10, D-0651): 19 rows move `pagePrice` only, each holding a rev-10 id (checked row by row against main bb6f1e7a; was e6f925f8…); the control digest below stays f57aaf3d…
    // DT-20261220-E3-claims (D-0672): the people enrich row (930fe28) is renamed to «إثراء بيانات شخص» and its explanation is rewritten; every other row is byte-identical (proof: docs/diger-team/DT-20261220-E3-claims/proof/)
    // OPS-TREG-price-rev12 (revision 12): 3 rows move their page price only (linkedin job search 276 -> 295 points, reddit profile and account 73 -> 74, tiktok-shop products 111 -> 115), each holding a rev-12 rise (anyapi.linkedin.search.jobs.full, anyapi.reddit.trending_posts, anyapi.tiktok_shop.creator); checked row by row against main 0b384a75 (the 1002 rows dumped under main's price file give 3f6cb159… again, and differ from this state in those 3 rows only); was 3f6cb159…; the CONTROL digest below is unchanged
    // OPS-TREG-price-rev13 CHANGED (D-0781): 2 rows move their page price only (companies «التقنيات التي تستخدمها شركة» and people «تحويل بريد أو ملف إلى هويات مرتبطة», 358 -> 422 points, 28.6 -> 35 a row), each holding a Findymail id repriced to 0.049 (checked row by row against main 98d3d46a: no other row moved; was fa17c160…); the control digest below stays cc3cfc97…
    // OPS-TREG-price-rev14 CHANGED (PART 2, D-0788): ONE row moves its page price only, «شركات مشابهة لشركة أو نطاق نموذجي» (be4e581: bound 6 points / 5.5 a row -> estimate 422 / 35), because leadsforge.companies.lookalike.preview is priced now (D-0785); proven whole-row by tests/dt-20261203-treg-ce-v2-withdraw.test.ts W4b (the other rows are byte-identical on the production-like world; was 919a32aa…); the control digest below stays as pinned.
    // OPS-TREG-price-rev15 CHANGED (D-0796): 4 rows move their page price only, each holding a revision-15 DFS id (google «استخراج كلمات مفتاحية ونتائج حسب الدولة» 8.7 -> 8.6 a row, web «…بالكلمة المفتاحية» 27.5 -> 21.1, amazon «كلمات يظهر بها منتج برمز المنتج» 11.1 -> 8.6, app-store «كلمات يظهر بها تطبيق بمعرّف التطبيق» 9.4 -> 8.6); proven row by row by tests/ops-treg-price-rev15.test.ts T9 (the other 1012 rows are byte-identical on the production-like world; was d98743c2…); the control digest below stays as pinned.
    // OPS-TREG-price-rev16 CHANGED (D-0810): ONE row moves its page price only, «البحث عن موظفين في شركات محددة» (s4 / people: estimate 86 points, 14.3 a row -> 215 points, 13 a row), because it holds limadata.people.employees.search (a minimum of 0.02 USD per call since revision 16); proven by dumping the 1002 rows on a control checkout of main (the stamps only at 16, which still gives the pinned digest below: 228efe3b…) and on this change and diffing them: exactly that one row differs, the other 1001 are byte-identical; the control digest below is unchanged. Was 228efe3b…
    // OPS-TREG-price-rev17 CHANGED (D-0838, re-pin ruled by D-0943): 10 rows move their page price only, all DOWN (web crawl 429 -> 215 points, web list of pages 429 -> 140; six company rows 253 -> 215, 163 -> 143 or 90 -> 86; company technologies and people linked identities 422 -> 358), each holding a revision-17 firecrawl, branddev or Findymail id; every name, explanation, group and order is byte-identical (rows compared with a stamp-only checkout of main) (was 6f53fc62…)
    // DT-20261229-PRICE-REV18 CHANGED (D-0982): the /services rows of the 12 sources whose price moved (tests/ops-treg-price-rev18.test.ts T7 proves no other row differs).
    expect(sha(JSON.stringify(rows))).toBe("94bcb02ab1c879175ae80335342cf1e68eae4645a4c02e730d3df3072fbf2287"); // DT-20261229-RETIRED-41 CHANGED (was f83a979e…, asserted above). Earlier: set by DT-20261229-PRICE-REV18 (line above). Earlier, O-RETIRED-HOLD-2 (D-0828): the 3 withdrawn rows leave the cohort and the 3 surviving rows move their estimate only (was 26ffc533…)
    const noPrice = stripped(getLiveServicesCatalog(catalogWithoutRev19()));
    expect(sha(noPrice.map((r) => JSON.stringify(r)).join("\n"))).toBe("e6f724286d7fa688525eef060ad7b62a04b39acfda492065c349d17cab726b87"); // DT-20261229-RETIRED-41 CHANGED (was a8775b3f…, asserted above). Earlier: O-RETIRED-HOLD-2 (D-0828): the 3 withdrawn rows leave the control (was cc3cfc97…)
  });

  it("P6 COUNTER the planner and the plan card read the data policy exactly as before, except for the seven D-0718 retired video holds: the category and verdict of every other id are the ones main gives, and the 34 new endpoints were already offered", () => {
    // DT-20261208-crawl4ai-fix: the 3 held crawl4ai job tools are released (the digest is main's before the hold, 94c42801…); the new status poll of those jobs is the one added id, pinned apart
    const ids = [...new Set([...Object.keys(policy.endpoints), ...catalog.endpoints.map((e) => e.id)])].filter((id) => id !== "crawl4ai.web.crawl.status").sort();
    const loginHeld = new Set<string>(LOGIN_HELD_IDS);
    const lines = (c: typeof catalog, undoHeld = false) => ids.map((id) => {
      const undo = undoHeld && loginHeld.has(id);
      return `${id}|${undo ? "public" : categoryOf(id)}|${undo ? true : policyVerdict(id, null).allowed}|${isSellable(id, c)}`;
    }).join("\n");
    // O-CATALOG-INPUT-SCHEMA: the 38 move from public|true|true to blocked|false|true. isSellable stays true. Undoing them in the text brings the earlier pins back.
    for (const id of LOGIN_HELD_IDS) expect(`${categoryOf(id)}|${policyVerdict(id, null).allowed}|${isSellable(id, catalog)}`, id).toBe("blocked|false|true");
    expect(sha(lines(catalog))).toBe("351a1e6ec7e04a5400cba68d5115c456143d3c087df9054df2bb590b8e9bacff");
    expect(sha(lines(catalog, true))).toBe("9c0895faa00631cdc82d64168c9c4ce28deee721e673aaeed9008e42772f48c6");
    expect(sha(lines(catalogWithoutRetired41()))).toBe("a4be71ba6719a2b5b1556913325967945ff74366fc19ba3df631c859a9c4e37c");
    expect(sha(lines(catalogWithoutRetired41(), true))).toBe("418c3f66ea86881c3f2f975d724d91d760cb7ecabe2f9f9aaa92e2b823f4b768");
    expect(`${categoryOf("crawl4ai.web.crawl.status")}|${isSellable("crawl4ai.web.crawl.status", catalog)}`).toBe("public|true");
    const privateLive = catalog.endpoints.filter((e) => findClassificationRow(e)?.cls === "private" && isLiveCatalogEndpoint(e, catalog));
    for (const e of privateLive) {
      expect(["public", "b2b_contact"], e.id).toContain(categoryOf(e.id)); // a sensitive id reads as public for the planner (FX-PRIV #633): unchanged
      expect(policyVerdict(e.id, null).allowed, e.id).toBe(true);
      expect(isSellable(e.id, catalog), e.id).toBe(true);
    }
    // only the customer catalog asks the new question
    let users = "";
    try { users = execFileSync("grep", ["-rl", "isListableOnServices", "src", "agent/src"], { encoding: "utf8" }); } catch { users = ""; }
    expect(users.split("\n").filter(Boolean).sort()).toEqual(["src/lib/liveServicesCatalog.ts", "src/lib/treg/dataPolicy.ts"]);
  });

  it("P7 PRICE the 12 rows go through the one page-price path of every other catalog row (rowPagePrice on the live endpoints of the row; DT-20261204-free-route-price C1): same numbers, no second price field", () => {
    const rowEndpoints = new Map<string, typeof catalog.endpoints>();
    for (const e of catalog.endpoints) {
      if (!isLiveCatalogEndpoint(e, catalog)) continue;
      const k = keyOf(e);
      rowEndpoints.set(k, [...(rowEndpoints.get(k) ?? []), e]);
    }
    const byKey = new Map(servicesOf(live()).map((x) => [x.key, x.v]));
    for (const k of NEW_SERVICES) {
      const v = byKey.get(k)!;
      expect(v.pagePrice, k).toEqual(rowPagePrice(rowEndpoints.get(k)!, catalog));
      expect(v.startingUnitPoints, `${k}: a non-listed catalog row carries only its page price`).toBeUndefined();
      expect(v.startingRequestPoints, `${k}: a catalog row never carries both prices`).toBeUndefined();
    }
  });

  it("P8 CUSTOMER TEXT the 12 rows have their own reviewed one-sentence explanation, Arabic only, no Latin, no provider name; the rendered page shows them and has no Latin", () => {
    const byKey = new Map(servicesOf(live()).map((x) => [x.key, x.v]));
    for (const k of NEW_SERVICES) {
      const v = byKey.get(k)!;
      expect(EXPLANATIONS[k], `${k} needs an entry in scripts/catalog/explanations.json`).toBeDefined();
      expect(v.explainAr, k).toBe(EXPLANATIONS[k]);
      for (const t of [v.nameAr, v.explainAr]) {
        expect(t, k).not.toMatch(/[A-Za-z0-9]/);
        expect(t, k).not.toMatch(PROVIDER_NAME_PATTERN);
        expect(checkCustomerText(t).issues, `${k}: ${t}`).toEqual([]);
      }
      expect(v.explainAr.startsWith("جمع "), `${k}: not the generic fallback sentence`).toBe(false);
    }
    // the page's card list (the page mounts this component with the same groups): every new service has its card, its sentence and its price line
    const cards = renderToStaticMarkup(createElement(CatalogDynamicView, { groups: getSellableCatalogView().groups, initialMounted: true }));
    const cardText = textOf(cards);
    NEW_SERVICES.forEach((k) => {
      expect(cardText, k).toContain(k.split("|")[1]);
      expect(cardText, k).toContain(EXPLANATIONS[k]);
      expect(cardText, `${k}: price line`).toContain(pagePriceLineAr(byKey.get(k)!.pagePrice!).replace(/\s+/g, " ")); // textOf folds every \s (also the U+00A0 inside «(≈ … جنيه)», O-SUNZU2-FIX1): compare like with like
    });
    for (const html of [cards, renderToStaticMarkup(createElement(ServicesCatalogPage))]) {
      expect(textOf(html)).not.toMatch(/[A-Za-z]/);
      expect(html).not.toMatch(PROVIDER_NAME_PATTERN);
    }
  });

  it("P9 the policy file: the four categories and their counts move only by the seven D-0718 retired video holds, the 28 O-RETIRED-HOLD-2 holds and the crawl4ai job tools (released) and their status poll (2925 / 231 / 50 / 347), only the rule marks are new, and the generator's own check passes", () => {
    expect(policy.counts).toEqual({ public: 2887, b2b_contact: 231, sensitive: 50, blocked: 385 });
    expect(() => execFileSync("node", ["scripts/treg/build-data-policy.mjs", "--check"], { stdio: "pipe" })).not.toThrow();
  });

  it("P10 TERMS clause 4 states the customer's responsibility for a lawful purpose and for data-protection law; the special categories stay banned; the other clauses and the retention text are untouched", () => {
    expect(TERMS).toHaveLength(6);
    const [heading, body] = TERMS[3];
    expect(heading.startsWith("٤. الاستخدام المقبول")).toBe(true);
    for (const phrase of ["وأنت وحدك المسؤول عن أن يكون غرضك من كل طلب مشروعًا", "أنظمة حماية البيانات الشخصية", "نقدّم بيانات من مصادر عامة أو مرخّصة", "الصحة", "المعتقد الديني", "لملاحقة الأفراد"]) expect(body, phrase).toContain(phrase);
    expect(body).not.toContain("جمع بيانات شخصية حساسة");
    expect(TERMS.map(([h]) => h.slice(0, 2))).toEqual(["١.", "٢.", "٣.", "٤.", "٥.", "٦."]);
    expect(PRIVACY[3][0]).toBe("مدة الاحتفاظ بالبيانات");
    expect(PRIVACY[4][0]).toBe("بيانات الأشخاص الواردة في نتائج طلبك");
    expect(PRIVACY[4][1]).toContain("بتكليف منك");
    expect(PRIVACY[4][1]).toContain("يمكنك مراسلة فريق الدعم");
    expect(PRIVACY[4][1], "no new promise").not.toContain("سننظر");
    expect(body, "no «public only» claim").not.toContain("العامة فقط");
    expect(PRIVACY[5][0]).toBe("حقوقك وضوابط الخصوصية");
    expect(ACCEPTABLE_USE_SECTIONS[1][1]).toContain("بيانات تواصل شخصية");
    expect(readFileSync("src/components/LegalPage.tsx", "utf8")).toContain("آخر تحديث: ديسمبر ٢٠٢٦"); // three of the five legal pages changed
    for (const t of [heading, body, PRIVACY[4][0], PRIVACY[4][1]]) expect(t).not.toMatch(/[A-Za-z]/);
    expect(ACCEPTABLE_USE_SECTIONS[1][1].split("• عند طلب بيانات تواصل شخصية")[1]).not.toMatch(/[A-Za-z]/);
  });
});

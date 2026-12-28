import { describe, expect, it } from "vitest";
import { createMemoryStore } from "../agent/src/memoryStore";
import { ingestRows, type IngestDeps } from "../agent/src/items/ingest";
import { ItemStore } from "../agent/src/items/itemStore";
import { billedUnits } from "../src/lib/agentMission/billableRows";
import { canonicalUrlKey } from "../src/lib/agentMission/contract";
import { priceMissionByCode } from "../src/lib/agentMission/price";
import { stagePriceInputs, type PricedPlan } from "../src/lib/agentMission/plan";
import { normalizeText } from "../src/lib/agentMission/relevance";
import { sameBoundValue, urlIdentityOf } from "../src/lib/agentMission/urlIdentity";

/** A5-1: one URL identity. Synthetic rows, no network, 0 USD. */
const NOW = Date.parse("2026-06-15T12:00:00Z");
const LONG = "هذا نص طويل يكفي ليكون عنصرا مكتوبا في الملف التجريبي";
const BASE = "https://example.com/p/1";
const planOf = (stages: any[]): PricedPlan => ({ summary_ar: "خطة.", stages, compiled: { by: "compiler" }, price: priceMissionByCode(stagePriceInputs(stages)) }) as PricedPlan;
const stage = (extra: Record<string, unknown>, parent: string | null = null, planned = 10): any => ({
  key: "s", parent_key: parent, title_ar: "عناصر", endpoint_id: "synthetic.local", planned_rows: planned, expected_rows: planned,
  measured_cost_per_row_usd: 0.01, deliver: true, yield_share: 1, review_share: 0,
  columns: [{ key: "title", title_ar: "العنوان" }, { key: "url", title_ar: "الرابط" }], sample_rows: [], filters: [], ...extra,
});
async function run(stages: any[], target: string, batches: Array<{ stage: any; rows: unknown[]; raw?: boolean; idField?: string | null }>) {
  const items = await ItemStore.open(createMemoryStore(), "msn_a5");
  const deps: IngestDeps = { items, plan: planOf(stages), addEvent: async () => undefined };
  const tallies: any[] = [];
  for (const b of batches) tallies.push(await ingestRows(deps, b.stage, b.rows, { now: NOW, ...(b.raw ? { raw: true } : {}), ...(b.idField !== undefined ? { idField: b.idField } : {}) }));
  const accepted = items.acceptedRows(target) as Array<Record<string, unknown>>;
  return {
    ids: accepted.map((r) => String(r.id)),
    excluded: new Map(items.excludedItems(target).map((i) => [i.id, i.reason])),
    billed: billedUnits({ delivered: accepted.length, unbilledTotal: 0, unbilledInGroup: 0, stageCounts: null }).deliveredUnits,
    tallies,
  };
}
function pair(a: string, b: string) {
  const s = stage({});
  return run([s], "s", [{ stage: s, idField: null, rows: [{ id: "x1", title: "عنوان أول مختلف", url: a }, { id: "x2", title: "عنوان ثان مختلف تماما", url: b }] }]);
}

const MERGE: Array<[string, string]> = [
  ["http", "http://example.com/p/1"],
  ["www", "https://www.example.com/p/1"],
  ["m", "https://m.example.com/p/1"],
  ["mobile", "https://mobile.example.com/p/1"],
  ["slash", "https://example.com/p/1/"],
  ["frag", "https://example.com/p/1#frag"],
  ["utm", "https://example.com/p/1?utm_source=x&fbclid=y"],
  ["upper", "HTTPS://EXAMPLE.COM/p/1"],
  ["port", "https://example.com:443/p/1"],
  ["user", "https://user:pw@example.com/p/1"],
  ["emptyq", "https://example.com/p/1?"],
  ["doubleslash", "https://example.com//p//1"],
  ["combined", "http://www.example.com//p/1/?utm_campaign=z"],
];
const COUNTERS: Array<[string, string]> = [
  ["https://example.com/p/1?id=1", "https://example.com/p/1?id=2"],
  ["https://example.com/story-1", "https://example.com/story-2"],
  ["https://example.com/p/1?page=1", "https://example.com/p/1?page=2"],
  ["https://example.com/w?v=A", "https://example.com/w?v=B"],
  ["https://example.com/p/1?s=1", "https://example.com/p/1?s=2"],
  ["https://example.com/p/1", "https://other.com/p/1"],
  ["https://blog.example.com/p/1", "https://www.example.com/p/1"],
  ["https://example.com/p/1?refresh=1", "https://example.com/p/1?refresh=2"],
  ["https://example.com/p/1?source_id=1", "https://example.com/p/1?source_id=2"],
  ["https://example.com/P/1", "https://example.com/p/1"],
];

const COMPANY = stage({ key: "co", title_ar: "شركات", deliver: false, columns: [{ key: "name", title_ar: "الشركة" }, { key: "website", title_ar: "الموقع" }] }, null, 2);
const PEOPLE = stage({ key: "pp", title_ar: "تقييمات الشركات", columns: [{ key: "text", title_ar: "النص", required: true }, { key: "site", title_ar: "موقع الشركة", required: true, parent_field: "website" }] }, "co", 10);
const PARENTS = { stage: COMPANY, rows: [{ id: "c1", name: "أوراسكوم", website: "https://www.orascom.com/" }, { id: "c2", name: "أخرى", website: "https://www.other.com/" }] };

describe("A5-1 URL identity", () => {
  it("must merge: two forms of one URL are one accepted row", async () => {
    const red: string[] = [];
    for (const [name, url] of MERGE) {
      const got = await pair(BASE, url);
      if (got.ids.length !== 1) red.push(`${name}=${got.ids.length}`);
    }
    expect(red).toEqual([]);
  });

  it("counters stay 2", async () => {
    for (const [a, b] of COUNTERS) {
      const got = await pair(a, b);
      expect(got.ids.length, `${a} vs ${b}`).toBe(2);
    }
    const got = await pair("https://m.com/x", "https://com/x");
    expect(got.ids.length, "m.com host guard").toBe(2);
  });

  it("raw text stage: authors and the no-url limit", async () => {
    const text = "تحضير عيش بلدي في البيت بطريقة واحدة طويلة";
    const mk = () => stage({ title_ar: "نقاشات الخبز", item_kind: "text", columns: [{ key: "text", title_ar: "النص" }, { key: "url", title_ar: "الرابط" }] });
    const authors = mk();
    const diffAuthors = await run([authors], "s", [{ stage: authors, raw: true, rows: [
      { id: "a", text, author_id: "u1", url: "https://x.example/u1/status/1" },
      { id: "b", text, author_id: "u2", url: "https://x.example/u2/status/2" },
    ] }]);
    expect(diffAuthors.ids.length).toBe(2);
    const noUrl = mk();
    const bare = await run([noUrl], "s", [{ stage: noUrl, raw: true, rows: [{ id: "a", text }, { id: "b", text }] }]);
    expect(bare.ids.length).toBe(2);
    const forms = mk();
    const same = await run([forms], "s", [{ stage: forms, raw: true, rows: [
      { id: "a", text, url: "https://x.example/p/1" },
      { id: "b", text, url: "http://www.x.example/p/1/?utm_source=z" },
    ] }]);
    expect(same.ids.length).toBe(1);
  });

  it("binding: URL forms of the parent site are delivered; a different page or host is unknown_parent", async () => {
    const parent = "https://www.orascom.com/";
    const yes = ["orascom.com", "http://orascom.com", "https://orascom.com/", "HTTPS://WWW.ORASCOM.COM", "https://orascom.com/?utm_source=x", "https://m.orascom.com"];
    for (const site of yes) {
      const co = stage({ key: "co", title_ar: "شركات", deliver: false, columns: [{ key: "name", title_ar: "الشركة" }, { key: "website", title_ar: "الموقع" }] }, null, 1);
      const pp = stage({ key: "pp", title_ar: "أشخاص", columns: [{ key: "name", title_ar: "الاسم" }, { key: "site", title_ar: "الموقع", parent_field: "website" }] }, "co", 2);
      const got = await run([co, pp], "pp", [
        { stage: co, rows: [{ id: "c1", name: "أوراسكوم", website: parent }] },
        { stage: pp, rows: [{ id: "p1", parent_id: "c1", name: "شخص", site }] },
      ]);
      expect(got.ids, site).toEqual(["p1"]);
      expect(got.tallies[1].rejected_unknown_parent, site).toBe(0);
    }
    for (const site of ["https://other.com", "https://orascom.com/about"]) {
      const co = stage({ key: "co", title_ar: "شركات", deliver: false, columns: [{ key: "name", title_ar: "الشركة" }, { key: "website", title_ar: "الموقع" }] }, null, 1);
      const pp = stage({ key: "pp", title_ar: "أشخاص", columns: [{ key: "name", title_ar: "الاسم" }, { key: "site", title_ar: "الموقع", parent_field: "website" }] }, "co", 2);
      const got = await run([co, pp], "pp", [
        { stage: co, rows: [{ id: "c1", name: "أوراسكوم", website: parent }] },
        { stage: pp, rows: [{ id: "p1", parent_id: "c1", name: "شخص", site }] },
      ]);
      expect(got.ids, site).toEqual([]);
      expect(got.excluded.get("p1"), site).toBe("unknown_parent");
      expect(got.tallies[1].rejected_unknown_parent, site).toBe(1);
    }
    const co = stage({ key: "co", title_ar: "شركات", deliver: false, columns: [{ key: "name", title_ar: "الشركة" }, { key: "note", title_ar: "ملاحظة" }] }, null, 2);
    const pp = stage({ key: "pp", title_ar: "أشخاص", columns: [{ key: "name", title_ar: "الاسم" }, { key: "note", title_ar: "ملاحظة", parent_field: "note" }] }, "co", 2);
    const cairo = await run([co, pp], "pp", [
      { stage: co, rows: [{ id: "c1", name: "أوراسكوم", note: "Cairo" }] },
      { stage: pp, rows: [{ id: "p1", parent_id: "c1", name: "شخص", note: "cairo" }] },
    ]);
    expect(cairo.ids).toEqual(["p1"]);
    const giza = await run([co, pp], "pp", [
      { stage: co, rows: [{ id: "c1", name: "أوراسكوم", note: "Cairo" }] },
      { stage: pp, rows: [{ id: "p1", parent_id: "c1", name: "شخص", note: "Giza" }] },
    ]);
    expect(giza.excluded.get("p1")).toBe("unknown_parent");
  });

  it("B1 a child of c1 whose site is c2's site is unknown_parent; the matching forms are delivered", async () => {
    const got = await run([COMPANY, PEOPLE], "pp", [PARENTS, { stage: PEOPLE, rows: [
      { id: "k1", parent_id: "c1", text: LONG, site: "https://other.com" },
      { id: "k2", parent_id: "c1", text: LONG, site: "other.com" },
      { id: "k3", parent_id: "c1", text: LONG, site: "https://orascom.com/about" },
      { id: "k4", parent_id: "c1", text: LONG, site: "http://orascom.com" },
      { id: "k5", parent_id: "c2", text: LONG, site: "orascom.com" },
      { id: "k6", parent_id: "c2", text: LONG, site: "https://m.other.com/?utm_source=x" },
    ] }]);
    expect(got.ids.sort()).toEqual(["k4", "k6"]);
    for (const k of ["k1", "k2", "k3", "k5"]) expect(got.excluded.get(k), k).toBe("unknown_parent");
    expect(got.tallies[1].rejected_unknown_parent).toBe(4);
    expect(got.billed).toBe(2);
  });

  it("B2 cross-batch: another URL form of a stored row is a duplicate, billed once", async () => {
    const s = stage({});
    const got = await run([s], "s", [
      { stage: s, rows: [{ id: "a1", title: "عنوان أول", url: "https://example.com/p/1" }], idField: null },
      { stage: s, rows: [{ id: "b9", title: "عنوان ثان", url: "http://www.example.com//p/1/?utm_campaign=z" }], idField: null },
    ]);
    expect(got.ids).toEqual(["a1"]);
    expect(got.tallies[1].duplicates_ignored).toBe(1);
    expect(got.billed).toBe(1);
  });

  it("child comments: distinct permalinks stay 2; the same post URL stays 1 (F-1, not fixed here)", async () => {
    const POST = "https://www.example-video.test/watch?v=VIDEO1";
    const parent = stage({ key: "po", title_ar: "منشورات", deliver: false, columns: [{ key: "title", title_ar: "العنوان" }, { key: "url", title_ar: "الرابط" }] }, null, 1);
    const child = stage({ key: "cm", title_ar: "تعليقات", columns: [{ key: "text", title_ar: "النص" }, { key: "url", title_ar: "الرابط" }] }, "po", 5);
    const distinct = await run([parent, child], "cm", [
      { stage: parent, rows: [{ id: "p1", title: "منشور", url: POST }] },
      { stage: child, rows: [
        { id: "c1", parent_id: "p1", text: "تعليق أول طويل", url: `${POST}&lc=1` },
        { id: "c2", parent_id: "p1", text: "تعليق ثان مختلف", url: `${POST}&lc=2` },
      ] },
    ]);
    expect(distinct.ids.length).toBe(2);
    const same = await run([parent, child], "cm", [
      { stage: parent, rows: [{ id: "p1", title: "منشور", url: POST }] },
      { stage: child, rows: [
        { id: "c1", parent_id: "p1", text: "تعليق أول طويل", url: POST },
        { id: "c2", parent_id: "p1", text: "تعليق ثان مختلف", url: POST },
      ] },
    ]);
    expect(same.ids.length).toBe(1);
  });

  it("urlIdentityOf and canonicalUrlKey agree on every must-merge form", () => {
    const all = [BASE, ...MERGE.map(([, url]) => url)];
    const key = urlIdentityOf(BASE);
    expect(key).toBeTruthy();
    for (const url of all) {
      expect(urlIdentityOf(url), url).toBe(key);
      expect(canonicalUrlKey(url), url).toBe(key);
    }
  });
});

/** The old key, verbatim from main contract.ts before A5-1. */
function oldKey(url: unknown): string | null {
  const u = String(url ?? "").trim();
  if (!u || !/^https?:\/\//i.test(u)) return null;
  try {
    const parsed = new URL(u);
    const isTracking = (k: string) => (/^(utm_|ref|fbclid|gclid|source|origin)/i.test(k) && !/^(refresh|source_id)$/i.test(k)) || /^(mc_cid|mc_eid|_ga)$/i.test(k);
    for (const k of [...parsed.searchParams.keys()]) if (isTracking(k)) parsed.searchParams.delete(k);
    const kept = [...parsed.searchParams.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    parsed.search = "";
    for (const [k, v] of kept) parsed.searchParams.append(k, v);
    const path = parsed.pathname.replace(/\/+$/, "");
    return `${parsed.protocol}//${parsed.hostname.toLowerCase()}${path}${parsed.search ? parsed.search : ""}`;
  } catch {
    return u.toLowerCase().replace(/\/+$/, "");
  }
}

const SCHEMES = ["http://", "https://", "HTTP://", "HtTpS://"];
const HOSTS = ["example.com", "EXAMPLE.com", "www.example.com", "m.example.com", "mobile.example.com", "example.com.", "www.example.com.", "blog.example.com", "m.com", "www.com", "مثال.com", "xn--mgbh0fb.com",
  "192.168.0.1", "[::1]", "user:pw@example.com", "example.com:443", "example.com:8080", "m.m.example.com", "www.m.example.com", "exa mple.com", "a..b"];
const PATHS = ["", "/", "/p/1", "/p/1/", "//p//1", "/P/1", "/p/1///", "/a%20b", "/a b", "/%D8%A7", "/ا", "/index.html", "/./p/1", "/x/../p/1", "/p/%2F1"];
const QUERIES = ["", "?", "?utm_source=x", "?id=1", "?id=2", "?a=1&b=2", "?b=2&a=1", "?a=1&a=2", "?a=2&a=1", "?s=1&utm_campaign=z", "?ref=1&id=1", "?refresh=1", "?source_id=1",
  "?q=a+b", "?q=a%20b", "?q=a b", "?=x", "?x", "?x=", "?%61=1", "?a=1&utm_source=y&a=1"];
const FRAGS = ["", "#f", "#"];
const EXTRA: unknown[] = ["http://exa mple.com/x", "https://", "http://[bad", "HTTP://EXA MPLE.COM/X/", "http://exa mple.com/x/", "ftp://example.com/p", "example.com/p", "", "   https://example.com/p/1  ", null, undefined, 123, "https://example.com/p/1\n", "https:example.com/p", "http:/example.com/p", "https:///example.com/p"];

function corpus(): unknown[] {
  const out: unknown[] = [...EXTRA];
  for (const s of SCHEMES) for (const h of HOSTS) for (const p of PATHS) for (const q of QUERIES) for (const f of FRAGS) out.push(`${s}${h}${p}${q}${f}`);
  return out;
}
const normalizeLikeOld = (a: string, b: string) => normalizeText(a) === normalizeText(b);

describe("A5-1 monotone coarsening", () => {
  const all = corpus();
  it("canonicalUrlKey delegates to urlIdentityOf", () => {
    for (const u of all.slice(0, 3000)) expect(canonicalUrlKey(u)).toBe(urlIdentityOf(u));
  });
  it("null exactly where the old key was null; never an empty string", () => {
    const bad: string[] = [];
    for (const u of all) {
      const o = oldKey(u); const n = urlIdentityOf(u);
      if ((o === null) !== (n === null) || n === "") bad.push(`${String(u)} old=${o} new=${n}`);
    }
    expect(bad).toEqual([]);
  });
  it("every pair the old key merged is still merged (grouped by old key over the whole corpus)", () => {
    const groups = new Map<string, Set<string>>();
    for (const u of all) {
      const o = oldKey(u); if (o === null) continue;
      const g = groups.get(o) ?? new Set<string>(); g.add(String(urlIdentityOf(u))); groups.set(o, g);
    }
    const split = [...groups].filter(([, g]) => g.size > 1).map(([o, g]) => `${o} -> ${[...g].join(" | ")}`);
    expect(split).toEqual([]);
  });
  it("order counter-cases stay apart, including a repeated key, a trailing dot and a parse failure", () => {
    const pairs: Array<[string, string]> = [
      ["https://example.com/p?id=1", "https://example.com/p?id=2"], ["https://example.com/a/story-1", "https://example.com/a/story-2"],
      ["https://example.com/w?v=A", "https://example.com/w?v=B"], ["https://example.com/p?s=1", "https://example.com/p?s=2"],
      ["https://example.com/p/1", "https://other.com/p/1"], ["https://blog.example.com/p/1", "https://www.example.com/p/1"],
      ["https://example.com/P/1", "https://example.com/p/1"], ["https://m.com/x", "https://com/x"], ["https://example.com/p?page=1", "https://example.com/p?page=2"],
      ["https://example.com/p?refresh=1", "https://example.com/p?refresh=2"], ["https://example.com/p?source_id=1", "https://example.com/p?source_id=2"],
      ["https://example.com/", "https://example.com/about"], ["https://example.com/p?a=1", "https://example.com/p?a=1&a=1"],
      ["https://example.com./p/1", "https://other.com/p/1"], ["http://[bad", "https://example.com/p/1"],
    ];
    for (const [a, b] of pairs) expect(urlIdentityOf(a), `${a} vs ${b}`).not.toBe(urlIdentityOf(b));
  });
  it("sameBoundValue binds URL forms of one page only", () => {
    const P = "https://www.orascom.com/";
    for (const c of ["orascom.com", "http://orascom.com", "https://orascom.com/", "HTTPS://WWW.ORASCOM.COM", "https://orascom.com/?utm_source=x", "https://m.orascom.com", "www.orascom.com/"]) expect(sameBoundValue(c, P), c).toBe(true);
    for (const c of ["https://other.com", "https://orascom.com/about", "orascom.com/about", "https://blog.orascom.com", "https://orascom.com/?id=2", "orascom.net", "info@orascom.com", "Orascom", "https://orascom.com.eg"]) expect(sameBoundValue(c, P), c).toBe(false);
    expect(sameBoundValue("Cairo", "cairo")).toBe(true);
    expect(sameBoundValue("Cairo", "Giza")).toBe(false);
    expect(sameBoundValue("M.Salah", "Salah")).toBe(false);
    expect(sameBoundValue("St.Mary", "St.Marys")).toBe(false);
    expect(sameBoundValue("3.14", "3.140")).toBe(false);
    expect(sameBoundValue("https://example.com/p?id=1", "https://example.com/p?id=2")).toBe(false);
    expect(sameBoundValue("https://example.com/P", "https://example.com/p")).toBe(normalizeLikeOld("https://example.com/P", "https://example.com/p"));
  });
});

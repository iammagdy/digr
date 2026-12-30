import { afterAll, describe, expect, it, vi } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { EGP_UNDER_PIASTRE_AR, egpApproxAr } from "../src/lib/egpApproxAr";
import { DEFAULT_CREDIT_VALUE_EGP } from "../src/lib/creditValue";
import { formatAr } from "../src/lib/arabicDigits";
import { CURRENCY_UNIT } from "../src/lib/calculator/copy";
import { DEFAULT_PRICING_BASIS } from "../src/lib/recordPricing";
import { loadTregCatalog } from "../src/lib/treg/catalog";
import { getLiveServicesCatalog } from "../src/lib/liveServicesCatalog";
import { FINAL_PRICE_CLAUSE_AR } from "../src/lib/pointsPhraseAr";
import { PAGE_PRICE_OVER_CAP_AR, getSellableCatalogView, pagePriceLineAr, type SellableCapabilityItem } from "../src/lib/servicesCatalogView";
import { CapabilityCard } from "../src/components/services/CapabilityCard";

/**
 * DT-20261221-sunzu-ux (D-0692, PLAN 1d7bb91c + HoCR G1 r1 C1–C4): the «(≈ … جنيه)» after every points figure on /services. Display only.
 * Real catalog, no network; the cap of one request is the production one (as in dt-20261204-free-route-price-page).
 */
vi.hoisted(() => { process.env.JOB_MAX_POINTS_CAP = ""; });
vi.stubGlobal("fetch", () => { throw new Error("no fetch"); });
afterAll(() => { vi.unstubAllGlobals(); });

const catalog = loadTregCatalog();
const live = () => getLiveServicesCatalog(catalog);
const itemsOf = (cv?: number): SellableCapabilityItem[] => getSellableCatalogView(live(), cv).groups.flatMap((g) => g.items);
const stripEgp = (t: string): string => t.replace(/ \(≈\u00A0[^)]*\)/g, "");
const ZERO_EGP = /≈\s[٠٫٬]+\sجنيه/; // «≈ ٠ جنيه», «≈ ٠٫٠ جنيه»: a priced figure shown as nothing
const POINTS_FIGURE = /[٠-٩][٠-٩٬٫]* (?:نقطة|نقاط|من النقاط)/g;
const decimalsShown = (egp: string): number => { const m = egp.match(/≈\s([٠-٩٬٫]+)\sجنيه/); const s = m?.[1] ?? ""; const i = s.indexOf("٫"); return i < 0 ? 0 : s.length - i - 1; };
const decimalsOf = (x: number): number => { const s = String(x); const i = s.indexOf("."); return i < 0 ? 0 : s.length - i - 1; };

/** Every points figure the live page shows (n, r, request, unit). */
function livePointsFigures(): number[] {
  const out = new Set<number>();
  for (const s of live().sectors) for (const p of s.platforms) for (const v of p.services) {
    if (v.pagePrice && v.pagePrice.kind !== "over_cap") { out.add(v.pagePrice.n); out.add(v.pagePrice.r); }
    if (v.startingRequestPoints) out.add(v.startingRequestPoints);
    if (v.startingUnitPoints) out.add(v.startingUnitPoints);
  }
  return [...out];
}
/** A wide grid of positive points values: integers, tenths, hundredths, thousandths, plus every live figure. */
function pointsGrid(): number[] {
  const g = new Set<number>(livePointsFigures());
  for (let i = 1; i <= 3000; i++) g.add(i);
  for (let i = 1; i <= 1000; i++) { g.add(Number((i / 10).toFixed(1))); g.add(Number((i / 100).toFixed(2))); g.add(Number((i / 1000).toFixed(3))); }
  for (const x of [0.275, 1.034, 3.4485, 17947, 1787.5, 892.3, 999.5, 71.5, 0.061, 0.091]) g.add(x);
  return [...g];
}
/** HoCR G1 oracle: the reviewed prototype (proto-egpApproxAr.ts, cap rounded UP). C1: at cv 0.10 the shipped helper must print exactly what it printed. */
function prototypeAtDefault(points: number): string {
  const cv = DEFAULT_CREDIT_VALUE_EGP, M = 1_000_000;
  const micro = Math.round(points * cv * M);
  if (micro < 10_000) return EGP_UNDER_PIASTRE_AR;
  const ruleStep = micro >= 100 * M ? M : micro >= M ? M / 10 : M / 100;
  const ps = Math.round(10 ** -Math.min(decimalsOf(points), 6) * cv * M);
  const cap = ps <= 1 ? 1 : 10 ** Math.ceil(Math.log10(ps) - 1e-9);
  const step = Math.max(ruleStep, cap);
  const q = Math.floor((micro + step / 2) / step) * step;
  const dec = Math.max(0, Math.round(Math.log10(M / step)));
  return `(≈\u00A0${formatAr(Number((q / M).toFixed(dec)))}\u00A0${CURRENCY_UNIT})`;
}

describe("E1: the must-pass values at the default credit value", () => {
  it.each([
    [145, "(≈\u00A0١٤٫٥\u00A0جنيه)"], [787, "(≈\u00A0٧٨٫٧\u00A0جنيه)"], [7.3, "(≈\u00A0٠٫٧٣\u00A0جنيه)"], [715, "(≈\u00A0٧١٫٥\u00A0جنيه)"], [71.5, "(≈\u00A0٧٫٢\u00A0جنيه)"],
    [17947, "(≈\u00A0١٬٧٩٥\u00A0جنيه)"], [1787.5, "(≈\u00A0١٧٩\u00A0جنيه)"], [999.5, "(≈\u00A0١٠٠\u00A0جنيه)"], [1000, "(≈\u00A0١٠٠\u00A0جنيه)"], [5.5, "(≈\u00A0٠٫٥٥\u00A0جنيه)"],
    [6, "(≈\u00A0٠٫٦\u00A0جنيه)"], [1.034, "(≈\u00A0٠٫١\u00A0جنيه)"], [0.275, "(≈\u00A0٠٫٠٣\u00A0جنيه)"], [3.4485, "(≈\u00A0٠٫٣٤\u00A0جنيه)"],
  ] as const)("%s points -> %s", (pts, expected) => { expect(egpApproxAr(pts)).toBe(expected); });
  it("the default argument is DEFAULT_CREDIT_VALUE_EGP", () => { expect(egpApproxAr(145)).toBe(egpApproxAr(145, DEFAULT_CREDIT_VALUE_EGP)); });
});

describe("E2: nothing, or less-than, never «≈ ٠» (C1)", () => {
  it.each([[0], [-1], [Number.NaN], [Number.POSITIVE_INFINITY]])("%s points -> \"\"", (pts) => { expect(egpApproxAr(pts)).toBe(""); });
  it("credit value 0, negative or non-finite -> \"\"", () => {
    for (const cv of [0, -1, Number.NaN]) expect(egpApproxAr(145, cv)).toBe("");
  });
  it("under one piastre -> the less-than line", () => {
    expect(EGP_UNDER_PIASTRE_AR).toBe("(≈\u00A0أقل\u00A0من\u00A0٠٫٠١\u00A0جنيه)");
    for (const pts of [0.01, 0.04, 0.061, 0.091]) expect(egpApproxAr(pts)).toBe(EGP_UNDER_PIASTRE_AR);
  });
  it.each([[0.12], [0.15], [0.2], [0.25], [DEFAULT_CREDIT_VALUE_EGP]])("no positive points value shows «≈ ٠» at cv %s", (cv) => {
    const bad = pointsGrid().map((p) => [p, egpApproxAr(p, cv)] as const).filter(([, s]) => s === "" || ZERO_EGP.test(s));
    expect(bad).toEqual([]);
  });
  it("at the default credit value every output equals the G1-reviewed prototype (C1: Fix A changes nothing at 0.10)", () => {
    expect(pointsGrid().filter((p) => egpApproxAr(p) !== prototypeAtDefault(p))).toEqual([]);
  });
});

describe("E3: never more precision than the points figure (cap)", () => {
  it("at the default credit value, EGP decimals <= points decimals + 1 for every live figure", () => {
    const bad = livePointsFigures().filter((p) => { const s = egpApproxAr(p); return s !== EGP_UNDER_PIASTRE_AR && decimalsShown(s) > decimalsOf(p) + 1; });
    expect(bad).toEqual([]);
    expect(decimalsShown(egpApproxAr(787))).toBe(1); // an integer figure never shows 2 decimals
  });
  it("C2: the cap binds at a non-power-of-ten credit value: 3 pts @0.12 -> ٠٫٤ (uncapped would be ٠٫٣٦)", () => {
    expect(egpApproxAr(3, 0.12)).toBe("(≈\u00A0٠٫٤\u00A0جنيه)");
    expect(egpApproxAr(72, 0.15)).toBe("(≈\u00A0١٠٫٨\u00A0جنيه)");
    expect(egpApproxAr(145, 0.2)).toBe("(≈\u00A0٢٩\u00A0جنيه)");
  });
});

describe("E4: every priced row of the live catalog", () => {
  it("one «(≈\u00A0…\u00A0جنيه)» right after each points figure; Arabic digits only; over_cap has none", () => {
    const items = itemsOf();
    expect(items.length).toBeGreaterThan(1000);
    let overCap = 0;
    for (const item of items) {
      const t = item.pricingUnitLabelAr;
      expect(t, item.id).toBeDefined();
      if (t === PAGE_PRICE_OVER_CAP_AR) { overCap++; expect(t).not.toMatch(/≈|جنيه/); continue; }
      const figures = t!.match(POINTS_FIGURE) ?? [];
      expect(figures.length, t).toBeGreaterThan(0);
      expect((t!.match(/≈/g) ?? []).length, t).toBe(figures.length);
      expect((t!.match(/(?:نقطة|نقاط|من النقاط) \(≈\u00A0[^)]+\u00A0جنيه\)/g) ?? []).length, t).toBe(figures.length);
      expect(t!, t).not.toMatch(ZERO_EGP);
      expect(t!, t).not.toMatch(/[0-9A-Za-z]/);
    }
    expect(overCap).toBe(1);
  });
});

describe("E5: the credit value drives every row", () => {
  it("passing cv 0.2 changes every priced row, never shows «≈ ٠», and leaves the points text identical", () => {
    const base = itemsOf(), at2 = itemsOf(0.2);
    expect(at2.length).toBe(base.length);
    base.forEach((b, i) => {
      const a = at2[i]!;
      expect(a.id).toBe(b.id);
      if (b.pricingUnitLabelAr === PAGE_PRICE_OVER_CAP_AR) { expect(a.pricingUnitLabelAr).toBe(PAGE_PRICE_OVER_CAP_AR); return; }
      expect(a.pricingUnitLabelAr, b.id).not.toBe(b.pricingUnitLabelAr);
      expect(a.pricingUnitLabelAr!, a.pricingUnitLabelAr).not.toMatch(ZERO_EGP);
      expect(stripEgp(a.pricingUnitLabelAr!)).toBe(stripEgp(b.pricingUnitLabelAr!));
    });
  });
  it("changing DEFAULT_CREDIT_VALUE_EGP in its source changes every priced row (no argument passed)", async () => {
    const base = itemsOf();
    vi.resetModules();
    vi.doMock("../src/lib/creditValue", async (orig) => ({ ...(await orig<typeof import("../src/lib/creditValue")>()), DEFAULT_CREDIT_VALUE_EGP: 0.2 }));
    try {
      const view = await import("../src/lib/servicesCatalogView");
      const mocked = view.getSellableCatalogView().groups.flatMap((g) => g.items);
      expect(mocked.length).toBe(base.length);
      base.forEach((b, i) => {
        const m = mocked[i]!;
        if (b.pricingUnitLabelAr === PAGE_PRICE_OVER_CAP_AR) return;
        expect(m.pricingUnitLabelAr, b.id).not.toBe(b.pricingUnitLabelAr);
        expect(m.pricingUnitLabelAr!).not.toMatch(ZERO_EGP);
        expect(stripEgp(m.pricingUnitLabelAr!)).toBe(stripEgp(b.pricingUnitLabelAr!));
      });
    } finally {
      vi.doUnmock("../src/lib/creditValue");
      vi.resetModules();
    }
  });
});

describe("E6: one credit value for points and EGP (C4)", () => {
  it("DEFAULT_CREDIT_VALUE_EGP equals the points basis (recordPricing.ts DEFAULT_PRICING_BASIS.creditValueEgp)", () => {
    expect(DEFAULT_CREDIT_VALUE_EGP).toBe(DEFAULT_PRICING_BASIS.creditValueEgp);
  });
});

describe("E7: no hard-coded rate (C3: strict, code and comments)", () => {
  it.each([["src/lib/egpApproxAr.ts"], ["src/lib/servicesCatalogView.ts"]])("%s", (file) => {
    const src = readFileSync(path.join(process.cwd(), file), "utf8");
    expect(src).not.toMatch(/0\.1\b/);
    expect(src).not.toMatch(/\b10\s*\/\s*100\b/);
  });
});

describe("E8: the #935 787/715 rows keep their points text", () => {
  it.each([
    ["ea02e17", "أصغر طلب حوالي ٧٨٧ نقطة، ثم حوالي ٧١٥ نقطة للعنصر، السعر النهائي يظهر في خطتك قبل أن توافق", "أصغر طلب حوالي ٧٨٧ نقطة (≈\u00A0٧٨٫٧\u00A0جنيه)، ثم حوالي ٧١٥ نقطة (≈\u00A0٧١٫٥\u00A0جنيه) للعنصر، السعر النهائي يظهر في خطتك قبل أن توافق"],
    ["c74e14d", "أصغر طلب حوالي ٧٨٧ نقطة، ثم حوالي ٧١٥ نقطة للعنصر، السعر النهائي يظهر في خطتك قبل أن توافق", "أصغر طلب حوالي ٧٨٧ نقطة (≈\u00A0٧٨٫٧\u00A0جنيه)، ثم حوالي ٧١٥ نقطة (≈\u00A0٧١٫٥\u00A0جنيه) للعنصر، السعر النهائي يظهر في خطتك قبل أن توافق"],
    ["f88051d", "أصغر طلب حوالي ٧٨٧ نقطة، ثم حوالي ٧١٫٥ نقطة للعنصر، السعر النهائي يظهر في خطتك قبل أن توافق", "أصغر طلب حوالي ٧٨٧ نقطة (≈\u00A0٧٨٫٧\u00A0جنيه)، ثم حوالي ٧١٫٥ نقطة (≈\u00A0٧٫٢\u00A0جنيه) للعنصر، السعر النهائي يظهر في خطتك قبل أن توافق"],
  ] as const)("%s", (id, points, shown) => {
    const item = itemsOf().find((i) => i.id === id);
    expect(item, id).toBeDefined();
    expect(item!.pricingUnitLabelAr).toBe(shown);
    expect(stripEgp(item!.pricingUnitLabelAr!)).toBe(points);
  });
});

describe("E9: the points text of every row is the text without the EGP (self-updating, HoCR P2)", () => {
  it("label minus «(≈\u00A0…)» equals the cv-0 view label (no EGP at all) on every row", () => {
    const shown = itemsOf(), bare = itemsOf(0);
    expect(bare.length).toBe(shown.length);
    shown.forEach((s, i) => {
      const b = bare[i]!;
      expect(b.id).toBe(s.id);
      expect(b.pricingUnitLabelAr ?? "", b.id).not.toMatch(/≈|جنيه/);
      expect(stripEgp(s.pricingUnitLabelAr ?? ""), s.id).toBe(b.pricingUnitLabelAr ?? "");
    });
  });
});

describe("E10: counter-case — the plan card, wallet and chat are not touched", () => {
  const files = (dir: string): string[] => readdirSync(dir).flatMap((n) => { const p = path.join(dir, n); return statSync(p).isDirectory() ? files(p) : /\.(ts|tsx)$/.test(n) ? [p] : []; });
  const all = [...files(path.join(process.cwd(), "src")), ...files(path.join(process.cwd(), "agent", "src"))].map((f) => path.relative(process.cwd(), f).split(path.sep).join("/"));
  const using = (re: RegExp) => all.filter((f) => re.test(readFileSync(f, "utf8"))).sort();
  it("egpApproxAr is imported only by the /services view", () => {
    expect(using(/from\s+["'][^"']*egpApproxAr["']/)).toEqual(["src/lib/servicesCatalogView.ts"]);
  });
  it("the /services price label is read only by the view and the services card", () => {
    expect(using(/pricingUnitLabelAr|pagePriceLineAr/)).toEqual(["src/components/services/CapabilityCard.tsx", "src/lib/servicesCatalogView.ts"]);
    expect(using(/from\s+["'][^"']*services\/CapabilityCard["']/).every((f) => f.startsWith("src/app/services/") || f.startsWith("src/components/services/"))).toBe(true);
  });
});

describe("E11: the 390 px card still splits the final-price clause", () => {
  it("estimate row: price span with the EGP, then the clause on its own line", () => {
    const base = { id: "x", titleAr: "عنوان", summaryAr: "ملخص", outputColumnsAr: [], sampleQueryAr: "أريد" } as unknown as SellableCapabilityItem;
    const html = renderToStaticMarkup(createElement(CapabilityCard, { item: { ...base, pricingUnitLabelAr: pagePriceLineAr({ kind: "estimate", n: 787, r: 715 }), pricingWide: true } }));
    expect(html).toContain('<span class="block">أصغر طلب حوالي ٧٨٧ نقطة (≈\u00A0٧٨٫٧\u00A0جنيه)، ثم حوالي ٧١٥ نقطة (≈\u00A0٧١٫٥\u00A0جنيه) للعنصر،</span>');
    expect(html).toContain(`<span class="block">${FINAL_PRICE_CLAUSE_AR}</span>`);
  });
});

describe("E12: the «(≈ X جنيه)» chunk never breaks across lines (O-SUNZU2-FIX1)", () => {
  const CHUNK = /\(≈[^)]*\)/g;
  it("on every built /services label: no ASCII space inside any chunk, U+00A0 after «≈» and before «جنيه», a normal space before «(»", () => {
    let chunks = 0;
    for (const item of itemsOf()) {
      const t = item.pricingUnitLabelAr ?? "";
      for (const m of t.matchAll(CHUNK)) {
        chunks++;
        expect(m[0], t).not.toMatch(/ /);
        expect(m[0], t).toMatch(/^\(≈\u00A0.+\u00A0جنيه\)$/);
        expect(t[m.index! - 1], t).toBe(" ");
      }
    }
    // D-0828 (O-RETIRED-HOLD-2): three live service cards leave the page (web/3bd4aa1 = exa.web.similar, pinterest/c8cc444 = dataforseo…pinterest-live, tripadvisor/3dc8969 = brightdata.x.tripadvisor-hotels); each carried exactly 2 chunks, and no other label changed
    // DT-20261229-RETIRED-41: 2 rows whose only tools TREG retired leave (jd «current price», taobao «shop products by seller id»), each with exactly 2 chunks
    expect(chunks).toBe(2010);
  });
  it("the less-than line and the rendered card keep the chunk whole", () => {
    expect(EGP_UNDER_PIASTRE_AR).not.toMatch(/ /);
    const base = { id: "x", titleAr: "عنوان", summaryAr: "ملخص", outputColumnsAr: [], sampleQueryAr: "أريد" } as unknown as SellableCapabilityItem;
    const html = renderToStaticMarkup(createElement(CapabilityCard, { item: { ...base, pricingUnitLabelAr: pagePriceLineAr({ kind: "bound", n: 6, r: 5.5 }), pricingWide: true } }));
    for (const m of html.matchAll(CHUNK)) expect(m[0]).not.toMatch(/ /);
    expect([...html.matchAll(CHUNK)].length).toBe(2);
  });
});

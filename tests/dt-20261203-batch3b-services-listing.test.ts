import { describe, expect, it } from "vitest";
import { buildLiveServicesCatalog, getLiveServicesCatalog, listedParsers, parserRequestPoints } from "../src/lib/liveServicesCatalog";
import { getSellableCatalogView } from "../src/lib/servicesCatalogView";
import { PARSERS, usdPerRowOfParser } from "../src/lib/agentMission/sources";
import { priceMissionByCode } from "../src/lib/agentMission/price";
import { DEFAULT_MISSION_PRICING_SETTINGS } from "../src/lib/missionPricing";
import { blockedEndpointReason } from "../src/lib/treg/blockList";
import { categoryOf } from "../src/lib/treg/dataPolicy";
import { checkCustomerText } from "../src/lib/agentMission/text";
import { PROVIDER_NAME_PATTERN } from "../src/lib/publicCapabilityIds";
import { loadTregCatalog } from "../src/lib/treg/catalog";

const catalog = loadTregCatalog();
const flagged = () => Object.values(PARSERS).filter((p) => p.plannable === true);
const stepOf = (p: { platform: string; capability?: string }) => ({
  key: "s1", title_ar: "العناصر", platform: p.platform, capability: p.capability, parent: null, deliver: true, count: { total: 5, all: false }, topic: "x", search_terms: [],
});
const planOf = (p: { platform: string; capability?: string }) => ({ decision: "plan", understanding_ar: "طلب", assumptions_ar: [], steps: [stepOf(p)] });
const toAr = (n: number): string => String(n).replace(/[0-9]/g, (d) => "٠١٢٣٤٥٦٧٨٩"[Number(d)]!);
const slugsOf = (c: ReturnType<typeof getLiveServicesCatalog>) => c.sectors.flatMap((s) => s.platforms.flatMap((p) => p.services.map((v) => `${p.slug}:${v.slug}`)));

describe("DT-20261203 batch 3b: the planner's page parsers are listed on /services, priced by the plan card's function", () => {
  // same harness as dt-20261203-parsers P6: goes through runLlmPlanning (run.ts) with ONLY the API that exists on main (webAvailable + web), so it fails on main for the behaviour, not for a missing export.
  const runThrough = async (target: { id: string; name: string; platform: string; capability?: string }, webAvailable: { firecrawl?: boolean; contextdev?: boolean }) => {
    const { runLlmPlanning } = await import("../agent/src/llmPlanner/run");
    const { RAW_PATH } = await import("../agent/src/gateway");
    const files = new Map<string, string>();
    const store = { getFile: async (_m: string, path: string) => files.get(path) ?? null, putFile: async (_m: string, path: string, t: string) => { files.set(path, t); }, addEvent: async () => undefined } as never;
    const answers: Record<string, unknown[]> = {
      request_plan: [planOf(target), planOf(target)],
      tool_choice: [{ options: [{ endpoint_id: target.id, params_json: JSON.stringify({ url: "https://acme.example/contact" }) }] }],
      field_map: [{ fields: { id: ["email"], title: ["email"], link: ["email"], text: ["email"] }, extra: [] }],
    };
    const parseCalls: Array<Record<string, unknown>> = [];
    const systems: string[] = [];
    const web = {
      async parsePage(args: Record<string, unknown>) {
        parseCalls.push(args);
        const call_id = `call_${parseCalls.length}`;
        files.set(RAW_PATH(call_id), JSON.stringify({ rows: Array.from({ length: 5 }, (_, k) => ({ email: `a${k}@acme.example` })) }));
        return { ok: true as const, call_id, rows_in_page: 5, shape: null, first_rows: [], saved: call_id };
      },
      async webSearch() { throw new Error("not used"); }, async webScrape() { throw new Error("not used"); }, async peopleSearch() { throw new Error("not used"); },
    };
    const result = await runLlmPlanning({
      mission: { id: "msn_parsers", request_text: "هات إيميلات شركة من صفحة التواصل", answer_text: null } as never, store,
      gateway: { tregCall: async () => { throw new Error("no catalog call expected"); } } as never,
      catalog, access: null, words: { current: ["هات إيميلات شركة من صفحة التواصل"], earlier: [] } as never, now: Date.parse("2026-12-03T12:00:00Z"),
      web: web as never, webAvailable,
      model: async ({ tool, system }) => { if (tool.name === "request_plan") systems.push(system); const next = (answers[tool.name] ?? []).shift(); return next === undefined ? null : { input: next, costUsd: 0.001 }; },
    });
    return { result, parseCalls, systems };
  };

  const base = () => buildLiveServicesCatalog(catalog); // the catalog rows alone (no parsers), exactly what main built before this batch
  const live = () => getLiveServicesCatalog(catalog);
  const listed = () => listedParsers();

  it("L1 the listing comes from metadata: every plannable parser carries a listing and is listed; an unflagged parser is not", () => {
    for (const p of flagged()) expect(p.listing, `${p.id} is offered to the planner, so it must be on /services`).toBeDefined();
    // the data category is declared by the metadata (LA price review P1): g2 reviews and links are public, emails and phone numbers are b2b_contact
    expect(Object.fromEntries(flagged().map((p) => [p.name, p.listing?.dataCategory]))).toEqual({ "g2-reviews": "public", emails: "b2b_contact", "phone-numbers": "b2b_contact", links: "public" });
    expect(listed().map((p) => p.id).sort()).toEqual(flagged().map((p) => p.id).sort());
    expect(listed().map((p) => p.id).sort()).toEqual(["contextdev.parse.emails", "contextdev.parse.g2-reviews", "contextdev.parse.links", "contextdev.parse.phone-numbers"]);
    for (const p of Object.values(PARSERS).filter((x) => x.plannable !== true)) expect(listed().map((x) => x.id)).not.toContain(p.id);
  });

  it("L2 counts: 1010 services / 99 platforms from the catalog (998 + 12 personal-contact rows, D-0430), +4 services and +2 platforms (g2, webpage) from the parsers; core services unchanged", () => {
    // DT-20261219-treg-undercharge-sweep (rev 10): +2 catalog rows (getleadsio acquisitions feed, colleagues/decision makers) now priced: 1010 -> 1012, 1014 -> 1016 (core +1: the new people row «جهات الاتصال في مؤسسة بالنطاق أو الدور» is a core row); the parser delta below is unchanged
    // O-RETIRED-HOLD-2 (D-0828): the 28 held ids leave the live catalog: the catalog rows alone 1012 -> 1009 and the full list 1016 -> 1013
    // DT-20261229-RETIRED-41: the 2 rows whose only tools TREG retired leave (1009 -> 1007, 1013 -> 1011)
    expect(base().counts).toEqual({ sectors: 10, platforms: 99, services: 1007, coreServices: 39 });
    expect(live().counts).toEqual({ sectors: 10, platforms: 101, services: 1011, coreServices: 39 });
    const before = new Set(slugsOf(base()));
    const after = slugsOf(live());
    expect(after.filter((x) => !before.has(x)).length).toBe(4);
    expect(new Set(after).size).toBe(after.length); // slugs stay unique
  });

  it("L3 COUNTER the 998 existing rows are byte-identical in name, explanation, group, price and order; the new platforms come after the old ones of their sector", () => {
    const b = base();
    const l = live();
    const parserPlatforms = new Set(listed().map((p) => p.platform));
    for (const sector of b.sectors) {
      const ls = l.sectors.find((x) => x.id === sector.id)!;
      expect(ls, sector.id).toBeDefined();
      const keep = ls.platforms.filter((p) => !parserPlatforms.has(p.slug));
      expect(JSON.stringify(keep)).toBe(JSON.stringify(sector.platforms));
      const names = ls.platforms.map((p) => p.slug);
      const firstParser = names.findIndex((n) => parserPlatforms.has(n));
      if (firstParser >= 0) expect(names.slice(firstParser).every((n) => parserPlatforms.has(n)), "parser platforms last").toBe(true);
    }
    const vb = getSellableCatalogView(b).groups.flatMap((g) => g.items.map((i) => JSON.stringify([g.id, i])));
    const vl = getSellableCatalogView(l).groups.flatMap((g) => g.items.filter((i) => i.pricingUnitLabelAr === undefined || i.pricingWide === true || !i.pricingUnitLabelAr.startsWith("أصغر طلب بحد أقصى")).map((i) => JSON.stringify([g.id, i])));
    expect(vl).toEqual(vb);
  });

  it("L4 COUNTER the policy gate: a flagged parser is not listed when its flag is off, its listing is gone, or its id is blocked", () => {
    const p = PARSERS.emails;
    const saved = { plannable: p.plannable, listing: p.listing, id: p.id };
    try {
      p.plannable = false;
      expect(listedParsers().map((x) => x.name)).not.toContain("emails");
      p.plannable = saved.plannable;
      p.listing = undefined;
      expect(listedParsers().map((x) => x.name)).not.toContain("emails");
      p.listing = saved.listing;
      const blocked = catalog.endpoints.find((e) => blockedEndpointReason(e.id, e.scope ?? null) !== null)!;
      expect(blocked, "the catalog has a blocked id to borrow").toBeDefined();
      p.id = blocked.id;
      expect(listedParsers().map((x) => x.name)).not.toContain("emails");
      // the block check on its own: an id of a known provider that is not sellable is refused although the listing declares a listable category
      const known = catalog.endpoints.find((e) => blockedEndpointReason(e.id, e.scope ?? null) === null)!;
      p.id = `${known.id}.zz-not-in-the-catalog`;
      expect(blockedEndpointReason(p.id, "public"), "the borrowed id is blocked by the block list").not.toBeNull();
      expect(categoryOf(p.id)).toBe("unclassified");
      expect(listedParsers().map((x) => x.name)).not.toContain("emails");
    } finally {
      p.plannable = saved.plannable; p.listing = saved.listing; p.id = saved.id;
    }
    expect(listedParsers().map((x) => x.name)).toContain("emails");
  });

  it("L4b COUNTER the category bar (same as a catalog row's isSellable): an unclassified parser that declares no category, or a sensitive/blocked/other one, is never listed; public and b2b_contact are", () => {
    const p = PARSERS.emails;
    const saved = p.listing!;
    try {
      expect(categoryOf(p.id), "the parser is unclassified in the policy snapshot, so the declared category decides").toBe("unclassified");
      for (const bad of [undefined, "sensitive", "blocked", "unclassified", "", "Public"]) {
        p.listing = { ...saved, dataCategory: bad as never };
        expect(listedParsers().map((x) => x.name), `dataCategory ${String(bad)}`).not.toContain("emails");
      }
      for (const good of ["public", "b2b_contact"] as const) {
        p.listing = { ...saved, dataCategory: good };
        expect(listedParsers().map((x) => x.name), `dataCategory ${good}`).toContain("emails");
      }
    } finally {
      p.listing = saved;
    }
    expect(listedParsers().map((x) => x.name)).toContain("emails");
  });

  it("L5 Arabic only on the page: names, explanations, platform names and the price label carry no Latin letter, no provider name and pass the customer-text check", () => {
    const view = getSellableCatalogView(live());
    const items = view.groups.flatMap((g) => g.items).filter((i) => i.pricingUnitLabelAr?.startsWith("أصغر طلب بحد أقصى") && i.pricingWide !== true);
    expect(items.length).toBe(4);
    for (const i of items) for (const t of [i.titleAr, i.summaryAr, i.pricingUnitLabelAr!, i.sampleQueryAr]) {
      expect(t, t).not.toMatch(/[A-Za-z]/);
      expect(PROVIDER_NAME_PATTERN.test(t), t).toBe(false);
      expect(checkCustomerText(t).issues, t).toEqual([]);
    }
    for (const sector of live().sectors) for (const pl of sector.platforms.filter((x) => listed().some((p) => p.platform === x.slug))) {
      for (const t of [pl.nameAr, pl.descAr]) { expect(t).not.toMatch(/[A-Za-z]/); expect(PROVIDER_NAME_PATTERN.test(t)).toBe(false); }
    }
    // every parser of one platform names that platform the same way
    for (const a of listed()) for (const b of listed().filter((x) => x.platform === a.platform)) expect([b.listing.platformNameAr, b.listing.platformDescAr, b.listing.sector]).toEqual([a.listing.platformNameAr, a.listing.platformDescAr, a.listing.sector]);
  });

  it("L6 PRICE the line is the plan card's function: priceMissionByCode on one row at the parser's own cost per row, and it is the number the real planner puts on the card", async () => {
    const view = getSellableCatalogView(live());
    for (const p of listed()) {
      const fromCard = priceMissionByCode([{ rows: 1, deliver: true, costPerRowUsd: usdPerRowOfParser(p) }], { settings: DEFAULT_MISSION_PRICING_SETTINGS });
      expect(parserRequestPoints(p), p.id).toBe(fromCard.maxChargePoints);
      expect(fromCard.minApplied, `${p.id}: no minimum (D-0404), the smallest request is its own price`).toBe(false);
      const svc = live().sectors.flatMap((s) => s.platforms).find((x) => x.slug === p.platform)!.services.find((x) => x.nameAr === p.listing.nameAr)!;
      expect(svc.startingRequestPoints).toBe(fromCard.maxChargePoints);
      expect(svc.startingUnitPoints, "a service never carries both prices").toBeUndefined();
      const item = view.groups.flatMap((g) => g.items).find((i) => i.titleAr === p.listing.nameAr)!;
      // DT-20261221-sunzu-ux: + «(≈ … جنيه)» at the default credit value, pinned as literals per request price (display only)
      const egpOfRequest: Record<number, string> = { 72: "٧٫٢", 73: "٧٫٣", 75: "٧٫٥", 77: "٧٫٧" };
      expect(egpOfRequest[fromCard.maxChargePoints], `${p.id} pinned EGP`).toBeDefined();
      expect(item.pricingUnitLabelAr).toBe(`أصغر طلب بحد أقصى ${toAr(fromCard.maxChargePoints)} نقطة (≈\u00A0${egpOfRequest[fromCard.maxChargePoints]}\u00A0جنيه)`);
      // THE CARD: the real planning path (scripted model, no live call) prices the same request; its card price is the number on /services
      const { result } = await runThrough(p, { contextdev: true });
      expect(result.kind, `${p.id} planned`).toBe("plan");
      if (result.kind !== "plan") continue;
      const price = (result.plan as { price: { maxChargePoints: number; minChargePoints: number; minApplied: boolean } }).price;
      expect(price.minApplied, `${p.id} no minimum on the card (D-0404)`).toBe(false);
      // D-0404: no minimum, so the 5-row card is no longer the same number as the 1-row line (both were the 200 minimum before). The /services line (the 1-row request) is never dearer than the 5-row card
      expect(svc.startingRequestPoints!, `${p.id} /services line <= card`).toBeLessThanOrEqual(price.maxChargePoints);
      expect(price.minChargePoints).toBe(DEFAULT_MISSION_PRICING_SETTINGS.minChargePoints);
    }
  });
});

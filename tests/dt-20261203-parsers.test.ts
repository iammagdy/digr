import { describe, expect, it } from "vitest";
import { checkUnderstanding, planWithLlm } from "../agent/src/llmPlanner/planner";
import { candidatesFor, capabilitiesOf, directParserEndpoints, directWebEndpoints, platformIndex, platformsOf } from "../agent/src/llmPlanner/catalogView";
import { TOOL_CHOICE_SCHEMA, UNDERSTAND_SCHEMA } from "../agent/src/llmPlanner/prompts";
import { PARSERS } from "../src/lib/agentMission/sources";
import { loadTregCatalog } from "../src/lib/treg/catalog";
import { readFileSync } from "node:fs";

const catalog = loadTregCatalog();
const KEYED = { contextdev: true, firecrawl: true };
const flagged = () => Object.values(PARSERS).filter((p) => p.plannable === true);
const unflagged = () => Object.values(PARSERS).filter((p) => p.plannable !== true);
/** One plan step as the model writes it: the platform and the capability WITHOUT the platform prefix, as the parser metadata spells it. */
const stepOf = (p: { platform: string; capability?: string }) => ({
  key: "s1", title_ar: "العناصر", platform: p.platform, capability: p.capability, parent: null, deliver: true, count: { total: 5, all: false }, topic: "x", search_terms: [],
});
const planOf = (p: { platform: string; capability?: string }) => ({ decision: "plan", understanding_ar: "طلب", assumptions_ar: [], steps: [stepOf(p)] });

describe("DT-20261203 batch 2: the plannable page parsers reach the model", () => {
  it("S0 the flag is metadata: exactly the entries that carry plannable:true are offered, nothing is named in code", () => {
    expect(flagged().length).toBeGreaterThanOrEqual(4);
    const offered = directParserEndpoints(KEYED).map((e) => e.id).sort();
    expect(offered).toEqual(flagged().map((p) => p.id).sort());
    for (const p of unflagged()) expect(offered).not.toContain(p.id);
    for (const e of directParserEndpoints(KEYED)) {
      expect(e.capability!.startsWith(`${e.platform}.`)).toBe(true); // the PREFIXED form the understanding check produces
      expect((e.cost as { usd: number }).usd).toBeGreaterThan(0);
    }
  });

  it("S1 the key decides: no key of the parser's provider means no parser", () => {
    expect(directParserEndpoints(null)).toEqual([]);
    expect(directParserEndpoints({})).toEqual([]);
    expect(directParserEndpoints({ firecrawl: true })).toEqual([]);
    expect(directParserEndpoints({ contextdev: false, firecrawl: true })).toEqual([]);
  });

  it("P1 the understanding validator accepts a step on every flagged parser with the key, and rejects it without", () => {
    const extra = directParserEndpoints(KEYED);
    for (const p of flagged()) {
      const ok = checkUnderstanding(planOf(p), catalog, null, false, extra);
      expect(ok.ok, `${p.platform}/${p.capability} with the key`).toBe(true);
      if (ok.ok) expect(ok.value.steps[0]!.capability).toBe(`${p.platform}.${p.capability}`);
      // counter: the same step without the key (nothing extra) is refused, as on main
      const no = checkUnderstanding(planOf(p), catalog, null, false);
      expect(no.ok, `${p.platform}/${p.capability} without the key`).toBe(false);
    }
    // the platform that the TREG catalog does not know at all is refused by name without the key
    const noPlatform = flagged().find((p) => !platformsOf(catalog, null).has(p.platform));
    expect(noPlatform, "at least one flagged parser sits on a platform the TREG catalog lacks").toBeDefined();
    const refused = checkUnderstanding(planOf(noPlatform!), catalog, null, false);
    expect(!refused.ok && refused.error).toContain("is not in the catalog index");
  });

  it("P1b flag off means rejected, even with the key (the flag is read when the offer is built)", () => {
    const g2 = Object.values(PARSERS).find((p) => p.plannable === true && !platformsOf(catalog, null).has(p.platform))!;
    g2.plannable = false;
    try {
      const extra = directParserEndpoints(KEYED);
      expect(extra.some((e) => e.id === g2.id)).toBe(false);
      expect(checkUnderstanding(planOf(g2), catalog, null, false, extra).ok).toBe(false);
    } finally {
      g2.plannable = true;
    }
  });

  it("P2 the index text lists the parsers under the platform and the capability the model writes, and only with the key", () => {
    const withKey = platformIndex(catalog, null, false, directParserEndpoints(KEYED));
    const without = platformIndex(catalog, null, false);
    for (const p of flagged()) {
      const line = withKey.split("\n").find((l) => l.startsWith(`${p.platform}: `));
      expect(line, `${p.platform} line`).toBeDefined();
      expect(line!).toContain(`${p.capability}(`); // printed without the platform prefix, like every other capability
    }
    for (const p of flagged().filter((x) => !platformsOf(catalog, null).has(x.platform))) expect(without.split("\n").some((l) => l.startsWith(`${p.platform}: `))).toBe(false);
    // counter: a platform the catalog already served keeps its own capabilities. DT-20261203 batch 3: the page parsers moved to a platform of their own, so the `web` line does not grow
    // (this was `length > before` while they sat on `web`); the rule is stated for any platform: it grows only when a flagged parser sits on it, and every capability it had stays.
    const flaggedPlatforms = new Set(flagged().map((p) => p.platform));
    for (const platform of platformsOf(catalog, null)) {
      const before = without.split("\n").find((l) => l.startsWith(`${platform}: `))!;
      const after = withKey.split("\n").find((l) => l.startsWith(`${platform}: `))!;
      if (flaggedPlatforms.has(platform)) expect(after.length, platform).toBeGreaterThan(before.length);
      else expect(after, platform).toBe(before);
      for (const c of capabilitiesOf(catalog, null, platform)) expect(after).toContain(c.slice(platform.length + 1));
    }
  });

  it("P3 candidatesFor with the PREFIXED capability returns the parsers; without the key or on another capability it returns none of them", () => {
    const parsers = directParserEndpoints(KEYED);
    for (const p of flagged()) {
      const ids = candidatesFor(catalog, null, p.platform, `${p.platform}.${p.capability}`, 8, { parsers }).map((e) => e.id);
      const sameKind = flagged().filter((x) => x.platform === p.platform && x.capability === p.capability).map((x) => x.id);
      expect(ids.sort(), `${p.id}`).toEqual(expect.arrayContaining(sameKind));
      expect(candidatesFor(catalog, null, p.platform, `${p.platform}.${p.capability}`, 8).map((e) => e.id)).not.toContain(p.id); // no key: not offered
    }
    // another capability of the same platform does not carry them
    const ids = candidatesFor(catalog, null, "web", "web.search.news", 8, { parsers }).map((e) => e.id);
    for (const p of flagged()) expect(ids).not.toContain(p.id);
  });

  it("P4 the output schemas do not grow: the parsers change the index TEXT only", () => {
    const platformProp = ((UNDERSTAND_SCHEMA as any).properties.steps.items.properties.platform) as Record<string, unknown>;
    expect(platformProp.enum).toBeUndefined();
    const endpointProp = JSON.stringify(TOOL_CHOICE_SCHEMA);
    expect(endpointProp).not.toMatch(/parse|plannable/);
    expect(JSON.stringify(UNDERSTAND_SCHEMA)).not.toMatch(/parse|plannable/);
  });

  it("P5 no provider, parser or platform literal is added in the llmPlanner files (the flag and the key decide)", () => {
    for (const f of ["agent/src/llmPlanner/catalogView.ts", "agent/src/llmPlanner/planner.ts", "agent/src/llmPlanner/run.ts"]) {
      const text = readFileSync(f, "utf-8");
      for (const p of flagged()) {
        expect(text.includes(`"${p.id}"`), `${f} names ${p.id}`).toBe(false);
        expect(text.includes(`"${p.name}"`), `${f} names ${p.name}`).toBe(false);
      }
    }
  });

  // P6 goes through runLlmPlanning (run.ts) with ONLY the API that exists on main (webAvailable + web), so it fails on main for the behaviour, not for a missing export.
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

  it("P6 END TO END through runLlmPlanning: a request on a flagged parser becomes a plan that names it (every flagged parser, with the key)", async () => {
    expect(flagged().length, "an empty loop would pass for nothing").toBeGreaterThanOrEqual(4);
    for (const target of flagged()) {
      const { result, parseCalls } = await runThrough(target, { contextdev: true });
      expect(result.kind, `${target.id} planned`).toBe("plan");
      if (result.kind !== "plan") continue;
      expect(JSON.stringify(result.plan.stages)).toContain(target.id);
      expect(parseCalls.length).toBeGreaterThan(0);
      expect(parseCalls.every((c) => c.parser === target.name), "the planning sample used the chosen parser").toBe(true);
      // the customer-visible card carries neither the id nor the provider
      expect(JSON.stringify((result as { card?: unknown; plan: { card?: unknown } }).plan.card ?? "")).not.toMatch(/contextdev|parse\./i);
    }
  });

  it("P7 COUNTER: without the provider's key the same request is not planned on the parser and no parse call is made ($0)", async () => {
    expect(flagged().length, "an empty loop would pass for nothing").toBeGreaterThanOrEqual(4);
    for (const target of flagged()) {
      const { result, parseCalls } = await runThrough(target, { firecrawl: true });
      expect(result.kind === "plan" && JSON.stringify(result.plan.stages).includes(target.id)).toBe(false);
      expect(parseCalls.length).toBe(0);
    }
  });

  it("P8 the understanding prompt the model READS lists the parsers (platform line and capability), and only with the key", async () => {
    const target = flagged()[0]!;
    const withKey = (await runThrough(target, { contextdev: true })).systems.join("\n");
    const without = (await runThrough(target, { firecrawl: true })).systems.join("\n");
    expect(withKey).toContain("CATALOG INDEX");
    for (const p of flagged()) {
      const line = withKey.split("\n").find((l) => l.startsWith(`${p.platform}: `));
      expect(line, `${p.platform} line in the prompt`).toContain(`${p.capability}(`);
    }
    for (const p of flagged().filter((x) => !platformsOf(catalog, null).has(x.platform))) expect(without.split("\n").some((l) => l.startsWith(`${p.platform}: `)), `${p.platform} without the key`).toBe(false);
  });
});

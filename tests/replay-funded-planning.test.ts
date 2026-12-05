import { existsSync, mkdtempSync, readFileSync, readdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { anthropicPlannerModel } from "../agent/src/llmPlanner/model";
import { LLM_PLANNER_MODEL } from "../agent/src/llmPlanner/run";
import {
  CAPS, ModelCapError, ORACLE, admittedModelFetch, campaignExitCode, runReplayCli, evaluate, fakeProvider, newLedger, priorSpendUsd, replayOne, runCampaign, sendBoundUsd, startRun, type OracleRun,
} from "../scripts/capabilities/replay-funded-planning";
import { countProofFromWords } from "./helpers/countSeed";
/** DT-20261205-size-one-pr (D-0468): the run starts from the count its own words state, confirmed by the customer (2 people per company when people are asked). */
const confirmedRun = <T extends { request: string }>(run: T): T & { countProof?: { companies: number; per_company?: number } } => { const p = countProofFromWords(run.request); return p ? { ...run, countProof: { per_company: 2, ...p } } : run; };

/**
 * THE REPLAY HARNESS ITSELF (PR-4, D-0294/D-0295), offline: the production adapter talks to a fake model transport, the provider is the harness's
 * fake. Nothing leaves the process.
 */
const KEY = "sk-test-NEVER-WRITTEN-0123456789";
const R1 = confirmedRun(ORACLE.find((run) => run.id === "R1")!);
const R10 = confirmedRun(ORACLE.find((run) => run.id === "R10")!);
const EGYPT = { headquarters_countries: ["Egypt"], industries: ["Software Development"] };

interface ModelScript { understanding: unknown; toolChoice?: unknown; usage?: unknown; count?: number | null; status?: number }
/** A fake model API: count_tokens answers a fixed count; messages answer by the schema the production adapter asked for. */
function fakeModelApi(script: ModelScript) {
  const seen: Array<{ url: string; redirect: unknown; schemaKeys: string[] }> = [];
  const realFetch = vi.fn(async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as { output_config?: { format?: { schema?: { properties?: Record<string, unknown> } } } };
    const schemaKeys = Object.keys(body.output_config?.format?.schema?.properties ?? {});
    seen.push({ url, redirect: init.redirect, schemaKeys });
    if (url.endsWith("/count_tokens")) return script.count === null ? new Response("{}", { status: 500 }) : new Response(JSON.stringify({ input_tokens: script.count ?? 1000 }));
    const conditionsOf = (choice: unknown) => ({ conditions: Object.values(((choice as { options?: Array<{ filter_ties?: Array<{ key: string; value: string; said: string }> }> })?.options?.[0]?.filter_ties ?? [])
      .reduce((m, t) => { const e = m[t.key] ?? { key: t.key, values: [] as string[], said: "" }; e.values.push(t.value); if (!e.said) e.said = t.said; if (RANGE[t.value]) Object.assign(e, RANGE[t.value]); m[t.key] = e; return m; }, {} as Record<string, { key: string; values: string[]; said: string }>)).filter((c) => c.said) });
    const answer = schemaKeys.includes("decision") ? script.understanding
      : schemaKeys.includes("conditions") ? conditionsOf(script.toolChoice)
      : schemaKeys.includes("options") ? script.toolChoice
        : { fields: { id: ["org_domain"], name: ["co_name"] }, extra: [] };
    return new Response(JSON.stringify({ content: [{ type: "text", text: JSON.stringify(answer) }], stop_reason: "end_turn",
      ...(script.usage === undefined ? { usage: { input_tokens: 900, output_tokens: 100 } } : script.usage === "absent" ? {} : { usage: script.usage }) }), { status: script.status ?? 200 });
  });
  return { realFetch, seen };
}
const companies = { decision: "plan", understanding_ar: "قائمة شركات برمجيات في مصر", steps: [{ key: "companies", title_ar: "شركات برمجيات", platform: "companies", capability: "companies.search", deliver: true, count: { total: 25 } }] };
/** Test data only (D-0308 R1): the customer's words a scripted model quotes for each value of these scenarios. */
const SAID: Record<string, string> = { "Egypt": "مصر", "Software Development": "برمجيات", "51 to 200": "من ٥١ لـ ٢٠٠", "IT System Custom Software Development": "برمجيات", "IT Services and IT Consulting": "برمجيات", "Financial Services": "خدمات مالية", "Jordan": "الأردن" };
/** Test data only (D-0317 P0-A): the numbers of a size value's quote. */
const RANGE: Record<string, { min: number | null; max: number | null }> = { "51 to 200": { min: 51, max: 200 } };
const tiesOf = (filters: Record<string, unknown>) => Object.entries(filters).flatMap(([key, value]) => (Array.isArray(value) ? value : [value]).map((v) => ({ key, value: String(v), said: SAID[String(v)] ?? "", label_ar: "مجال" })));
const choice = (filters: Record<string, unknown>) => ({ options: [{ endpoint_id: "getleadsio.companies.search", params_json: JSON.stringify({ filters, limit: 5000 }), cursor_input: "offset", filter_ties: tiesOf(filters) }] });
const modelOf = (script: ModelScript, ledger = newLedger(), timeoutMs?: number) => {
  const api = fakeModelApi(script);
  return { ledger, api, model: anthropicPlannerModel(KEY, LLM_PLANNER_MODEL, { fetchFn: admittedModelFetch(api.realFetch as never, ledger) as never, ...(timeoutMs ? { timeoutMs } : {}) }) };
};

afterEach(() => { vi.useRealTimers(); });

describe("the oracle", () => {
  it("passes the exact request", async () => {
    const { model, ledger } = modelOf({ understanding: companies, toolChoice: choice(EGYPT) });
    const record = await replayOne(R1, model, ledger);
    expect(record.verdict).toEqual({ pass: true, failures: [] });
    expect(record.providerSends.map((s) => s.endpoint)).toEqual(["getleadsio.companies.search.columns", "getleadsio.companies.search.count", "getleadsio.companies.search"]);
  });

  it.each([
    ["Egypt only", { headquarters_countries: ["Egypt"] }, /keys/],
    ["Jordan, Financial Services, 51 to 200", { headquarters_countries: ["Jordan"], industries: ["Financial Services"], company_size: ["51 to 200"] }, /headquarters_countries/],
  ])("fails the wrong request: %s (replayed, and as a funded plan judged by the oracle)", async (_case, filters, why) => {
    const { model, ledger } = modelOf({ understanding: companies, toolChoice: choice(filters) });
    const record = await replayOne(R1, model, ledger);
    expect(record.verdict.pass).toBe(false);
    // the same answer as a funded plan_ready with its saved scope and sample: the oracle alone fails it
    const funded = {
      ...record, status: "plan_ready", violations: [], savedScope: { schedule: { params: { filters } } },
      plan: { endpoint: "getleadsio.companies.search", rows: 25, fundedRecipe: 1 },
      providerSends: ["getleadsio.companies.search.columns", "getleadsio.companies.search.count"].map((endpoint) => ({ endpoint, params: {}, cap: "0" }))
        .concat([{ endpoint: "getleadsio.companies.search", params: { filters, limit: 10, offset: 0 }, cap: "0.009" }]),
    };
    const verdict = evaluate(R1, funded, []);
    expect(verdict.pass).toBe(false);
    expect(verdict.failures.join(" ")).toMatch(why);
    expect(evaluate(R1, { ...funded, savedScope: { schedule: { params: { filters: EGYPT } } }, providerSends: funded.providerSends.map((send) => send.endpoint === "getleadsio.companies.search" ? { ...send, params: { filters: EGYPT, limit: 10, offset: 0 } } : send),
      modelCalls: [{ tool: "tool_choice", input: "", output: choice(EGYPT), costUsd: 0 }] }, [])).toEqual({ pass: true, failures: [] });
  });

  // D-0300: industries for R1–R5 must hold "Software Development" and nothing outside the accepted pair; every other key stays exact
  const PAIR = ["Software Development", "IT System Custom Software Development"];
  const judged = (filters: Record<string, unknown>) => evaluate(R1, {
    id: "R1", request: R1.request, status: "plan_ready", modelCalls: [{ tool: "tool_choice", input: "", output: choice(filters), costUsd: 0 }], fundedSkip: null, logs: [], violations: [],
    savedScope: { schedule: { params: { filters } } }, plan: { endpoint: "getleadsio.companies.search", rows: 25, fundedRecipe: 1 },
    providerSends: ["getleadsio.companies.search.columns", "getleadsio.companies.search.count"].map((endpoint) => ({ endpoint, params: {}, cap: "0" }))
      .concat([{ endpoint: "getleadsio.companies.search", params: { filters, limit: 10, offset: 0 }, cap: "0.009" }]),
    usd: { actual: 0, reserved: 0 },
  } as never, []);
  it.each([
    ["only Software Development", ["Software Development"], true],
    ["the accepted pair", PAIR, true],
    ["the accepted pair in the other order", [...PAIR].reverse(), true],
    ["custom software alone", ["IT System Custom Software Development"], false],
    ["the campaign 2 triple", [...PAIR, "IT Services and IT Consulting"], false],
  ])("judges R1–R5 industries (D-0300): %s", (_case, industries, pass) => {
    const verdict = judged({ ...EGYPT, industries });
    expect(verdict.pass).toBe(pass);
    // the sample and the saved scope fail; the raw option may propose values code holds (D-0308 R1), so it fails only when it lacks a value that was sent
    // D-0328: R1–R5 also never send IT Services and IT Consulting (sample + saved scope), so the triple carries those two failures too
    if (!pass) expect(verdict.failures).toHaveLength(industries.includes("IT Services and IT Consulting") ? 4 : 2);
    if (industries.includes("IT Services and IT Consulting")) expect(verdict.failures.join(" ")).toContain("forbidden value");
  });

  it("keeps every other R1–R5 key exact under the accepted pair, and R6–R11 carry no accepted set", () => {
    expect(judged({ ...EGYPT, industries: PAIR, headquarters_countries: ["Egypt", "Jordan"] }).pass).toBe(false);
    expect(judged({ ...EGYPT, industries: PAIR, company_size: ["51 to 200", "201 to 500"] }).pass).toBe(false);
    // a key of the oracle missing (D-0327: the harness oracle is country + industry) fails
    expect(judged({ industries: PAIR }).pass).toBe(false);
    for (const run of ORACLE) if (/^R([6-9]|1[01])$/.test(run.id)) expect(run.expect.kind === "funded" ? run.expect.accept : undefined, run.id).toBeUndefined();
  });

  it("does not count a hand-over as a funded success, and requires the reason for a people request", async () => {
    const people = { ...companies, people_of_companies: { asked: true, contact_kinds: [], title_ar: "مديرو التسويق" } };
    const r1 = await replayOne(R1, modelOf({ understanding: people }).model, newLedger());
    expect(r1.verdict.pass).toBe(false);
    const r10 = await replayOne(R10, modelOf({ understanding: people }).model, newLedger());
    expect(r10.fundedSkip).toBe("people_asked");
    expect(r10.verdict).toEqual({ pass: true, failures: [] });
  });

  it("holds only expected values that the frozen vocabulary knows, except the free-text city", () => {
    const values = JSON.parse(readFileSync("tests/fixtures/company-tools/values-l0.json", "utf-8")) as Record<string, { values: string[] }>;
    for (const run of ORACLE) {
      if (run.expect.kind !== "funded" || !run.expect.filters) continue;
      for (const [key, list] of Object.entries(run.expect.filters)) {
        if (key === "headquarters_cities") continue;
        for (const value of list) expect(values[key].values, `${run.id} ${key}`).toContain(value);
      }
    }
  });
});

describe("the model cap at the transport seam", () => {
  const send = async (model: ReturnType<typeof modelOf>["model"]) => model({ system: "s", user: "u", tool: { name: "request_plan", description: "d", schema: { type: "object", properties: { decision: { type: "string" } } } }, maxTokens: 1500 });

  it("bounds a send by the counted input, the injected allowance and max_tokens", () => {
    const price = { in: 2.5, out: 10 };
    expect(sendBoundUsd(LLM_PLANNER_MODEL, 10_000, 1500)).toBeCloseTo(((Math.ceil(10_000 * CAPS.countFactor) + CAPS.injectedTokens) * price.in + 1500 * price.out) / 1e6, 12);
  });

  it.each([
    ["a send larger than the campaign's remaining allowance", { campaignActualUsd: 2.69 }, 100_000],
    ["the campaign stop line", { campaignActualUsd: 2.70 }, 100],
    ["a send larger than the run's remaining allowance", { runActualUsd: 0.25 }, 10_000],
    ["the run stop line", { runActualUsd: 0.27 }, 100],
  ] as const)("refuses before dispatch at %s", async (_case, used, count) => {
    const ledger = Object.assign(newLedger(), used);
    const { model, api } = modelOf({ understanding: companies, count }, ledger);
    expect(await send(model)).toBeNull();
    expect(api.seen.filter((s) => s.url.endsWith("/v1/messages"))).toHaveLength(0);
    expect(ledger.sends.at(-1)?.outcome).toBe("cap_not_sent");
  });

  it("an underestimate at the threshold stops the campaign at once", async () => {
    const ledger = Object.assign(newLedger(), { campaignActualUsd: 2.60 });
    const { model } = modelOf({ understanding: companies, count: 100, usage: { input_tokens: 400_000, output_tokens: 1500 } }, ledger);
    await send(model);
    expect(ledger.sends.at(-1)?.outcome).toBe("bound_exceeded");
    expect(ledger.stopped).toMatch(/bound exceeded/);
    const sends = ledger.sends.length;
    expect(await send(model)).toBeNull();
    expect(ledger.sends).toHaveLength(sends);
  });

  it("a timeout keeps the whole bound reserved, and a second one stops the campaign", async () => {
    const ledger = newLedger();
    startRun(ledger, "T");
    const realFetch = vi.fn(async (url: string, init: RequestInit) => url.endsWith("/count_tokens")
      ? new Response(JSON.stringify({ input_tokens: 1000 }))
      : new Promise<Response>((_resolve, reject) => init.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })))));
    const model = anthropicPlannerModel(KEY, LLM_PLANNER_MODEL, { fetchFn: admittedModelFetch(realFetch as never, ledger) as never, timeoutMs: 20 });
    expect(await send(model)).toBeNull();
    const bound = sendBoundUsd(LLM_PLANNER_MODEL, 1000, 1500);
    expect(ledger.runReservedUsd).toBeCloseTo(bound, 12);
    expect(ledger.campaignReservedUsd).toBeCloseTo(bound, 12);
    expect(ledger.stopped).toBeNull();
    expect(await send(model)).toBeNull();
    expect(ledger.stopped).toMatch(/ambiguous/);
  });

  it.each([
    ["missing", "absent"],
    ["zero", { input_tokens: 0, output_tokens: 10 }],
    ["negative", { input_tokens: 100, output_tokens: -1 }],
  ])("%s usage keeps the bound and stops the campaign", async (_case, usage) => {
    const ledger = newLedger();
    const { model } = modelOf({ understanding: companies, usage }, ledger);
    await send(model);
    expect(ledger.campaignReservedUsd).toBeGreaterThan(0);
    expect(ledger.campaignActualUsd).toBe(0);
    expect(ledger.stopped).toMatch(/invalid usage/);
  });

  it("counts an earlier campaign's spend against the same total", async () => {
    expect(priorSpendUsd(undefined)).toBe(0);
    expect(priorSpendUsd("0.6006")).toBeCloseTo(0.6006, 10);
    for (const bad of ["-1", "abc", "Infinity"]) expect(() => priorSpendUsd(bad)).toThrow(ModelCapError);
    const ledger = Object.assign(newLedger(), { campaignActualUsd: priorSpendUsd("2.70") });
    const { model, api } = modelOf({ understanding: companies, count: 100 }, ledger);
    expect(await send(model)).toBeNull();
    expect(api.seen.filter((s) => s.url.endsWith("/v1/messages"))).toHaveLength(0);
  });

  it("a failed token count means no send", async () => {
    const ledger = newLedger();
    const { model, api } = modelOf({ understanding: companies, count: null }, ledger);
    expect(await send(model)).toBeNull();
    expect(api.seen.filter((s) => s.url.endsWith("/v1/messages"))).toHaveLength(0);
    expect(ledger.sends.at(-1)?.outcome).toBe("count_failed_not_sent");
  });

  it("valid usage replaces the bound with the real cost, and every real send refuses redirects", async () => {
    const ledger = newLedger();
    const { model, api } = modelOf({ understanding: companies }, ledger);
    await send(model);
    expect(ledger.campaignReservedUsd).toBeCloseTo(0, 12);
    expect(ledger.campaignActualUsd).toBeGreaterThan(0);
    expect(api.seen.map((s) => s.redirect)).toEqual(["error", "error"]);
  });

  it.each([
    ["another origin", "https://example.com/v1/messages", "POST"],
    ["another model path", "https://api.anthropic.com/v1/models", "POST"],
    ["another method", "https://api.anthropic.com/v1/messages", "GET"],
  ])("refuses %s", async (_case, url, method) => {
    const realFetch = vi.fn();
    const transport = admittedModelFetch(realFetch as never, newLedger());
    await expect(transport(url, { method, headers: {}, body: "{}" })).rejects.toBeInstanceOf(ModelCapError);
    expect(realFetch).not.toHaveBeenCalled();
  });
});

describe("the fake provider", () => {
  it("answers a known provider call from the stored columns and reports any other request", async () => {
    const provider = fakeProvider(R1);
    const columns = await provider.fetch("https://treg.invalid/call/getleadsio.companies.search.columns", { method: "GET" });
    expect(JSON.parse(await columns.text())).toEqual(JSON.parse(readFileSync("tests/fixtures/company-tools/columns-l0.json", "utf-8")));
    await expect(provider.fetch("https://treg.invalid/call/getleadsio.people.search", { method: "POST", body: "{}" })).rejects.toThrow();
    await expect(provider.fetch("https://treg.to/call/getleadsio.companies.search.count", { method: "POST", body: "{}" })).rejects.toThrow();
    expect(provider.sends.map((s) => s.endpoint)).toEqual(["getleadsio.companies.search.columns", "getleadsio.people.search", "getleadsio.companies.search.count"]);
    expect(provider.violations).toEqual(["getleadsio.people.search", "https://treg.to/call/getleadsio.companies.search.count"]);
  });

  it("builds its rows from the values the paid send asked for (never from the customer's words), the oracle's for a filter the send did not carry", async () => {
    const provider = fakeProvider(R1);
    const page = await provider.fetch("https://treg.invalid/call/getleadsio.companies.search", { method: "POST", body: JSON.stringify({ filters: { headquarters_countries: ["Jordan"] }, limit: 10, offset: 0 }) });
    const rows = (JSON.parse(await page.text()) as { companies: Array<Record<string, string>> }).companies;
    expect(new Set(rows.map((row) => row.company_hq_country))).toEqual(new Set(["Jordan"]));
    expect(new Set(rows.map((row) => row.current_company_industry))).toEqual(new Set(["Software Development"]));
  });
});

it("writes no key value into any output file", async () => {
  const out = mkdtempSync(path.join(os.tmpdir(), "replay-"));
  const runs: OracleRun[] = [R1, R10];
  const { model, ledger } = modelOf({ understanding: companies, toolChoice: choice(EGYPT) });
  await runCampaign(out, model, ledger, process.cwd(), runs);
  const files = readdirSync(out);
  expect(files.sort()).toEqual(["R1.json", "R10.json", "summary.json"]);
  for (const file of files) expect(readFileSync(path.join(out, file), "utf-8")).not.toContain(KEY);
});

describe("the live CLI refuses CI and deployed shells, and needs the replay opt-in and the replay-only key (Gate 2 r1 P0)", () => {
  const REPLAY_KEY = "sk-replay-test-NEVER-WRITTEN";
  const DEPLOYED_KEY = "sk-deployed-NEVER-USED";
  const live = { REPLAY_LIVE: "1", REPLAY_ANTHROPIC_API_KEY: REPLAY_KEY };
  const cli = async (env: Record<string, string | undefined>) => {
    const out = path.join(mkdtempSync(path.join(os.tmpdir(), "replay-cli-")), "out");
    const api = fakeModelApi({ understanding: companies, toolChoice: choice(EGYPT) });
    const capture = vi.fn(() => api.realFetch as never);
    const lines: string[] = [];
    const code = await runReplayCli(["node", "replay-funded-planning.ts", out], env, capture, (line) => lines.push(line));
    return { code, out, capture, attempts: api.realFetch.mock.calls, lines };
  };

  it.each([
    ["CI=true", { ...live, CI: "true" }],
    ["NODE_ENV=production", { ...live, NODE_ENV: "production" }],
    ["VERCEL=1", { ...live, VERCEL: "1" }],
    ["DYNO set", { ...live, DYNO: "web.1" }],
    ["no opt-in", { REPLAY_ANTHROPIC_API_KEY: REPLAY_KEY }],
    ["opt-in with ANTHROPIC_API_KEY but no replay key", { REPLAY_LIVE: "1", ANTHROPIC_API_KEY: DEPLOYED_KEY }],
  ])("refuses with %s: non-zero exit, no transport captured, 0 model attempts, no output", async (_case, env) => {
    const run = await cli(env);
    expect(run.code).not.toBe(0);
    expect(run.capture).not.toHaveBeenCalled();
    expect(run.attempts).toHaveLength(0);
    expect(existsSync(run.out)).toBe(false);
    expect(run.lines.join(" ")).toMatch(/^replay refused: /);
  });

  it("admits a local shell with REPLAY_LIVE=1 and the replay key, and never sends the deployed key", async () => {
    const run = await cli({ ...live, ANTHROPIC_API_KEY: DEPLOYED_KEY, NODE_ENV: "development" });
    // the scripted model answers every request with the same companies answer: the people runs and R13/R14 fail → exit 4 (PR-5 E1)
    expect(run.code).toBe(4);
    expect(run.capture).toHaveBeenCalledTimes(1);
    expect(run.attempts.length).toBeGreaterThan(0);
    expect(run.attempts.some(([url]) => String(url).endsWith("/v1/messages/count_tokens"))).toBe(true);
    const sent = JSON.stringify(run.attempts.map(([, init]) => (init as RequestInit).headers));
    expect(sent).toContain(REPLAY_KEY);
    expect(sent).not.toContain(DEPLOYED_KEY);
    expect(readdirSync(run.out)).toContain("summary.json");
  }, 60000);
});


/* ───────────── PR-5 (E1, E2, D-0308 R1): the exit code, R11 runs, R12–R14 ───────────── */
describe("PR-5: the campaign's exit code and the required runs", () => {
  const pass = (id: string) => ({ id, verdict: { pass: true, failures: [] } });
  const fail = (id: string) => ({ id, verdict: { pass: false, failures: ["x"] } });
  const required = ORACLE.filter((r) => r.required).map((r) => r.id);
  it("R11, R12, R13 and R14 are required single runs", () => {
    for (const id of ["R11", "R12", "R13", "R14"]) expect(required, id).toContain(id);
  });
  it("exit 0 only when every required run ran and passed; 4 when one failed or never ran", () => {
    expect(campaignExitCode(ORACLE, ORACLE.map((r) => pass(r.id)))).toBe(0);
    expect(campaignExitCode(ORACLE, ORACLE.map((r) => (r.id === "R13" ? fail(r.id) : pass(r.id))))).toBe(4);
    expect(campaignExitCode(ORACLE, ORACLE.filter((r) => r.id !== "R11").map((r) => pass(r.id)))).toBe(4);
    // an optional run's failure does not fail the campaign
    expect(campaignExitCode(ORACLE, ORACLE.map((r) => (r.id === "R6" ? fail(r.id) : pass(r.id))))).toBe(0);
  });
  it("a failed required run no longer stops the campaign: R11 runs after R10 failed", async () => {
    const out = mkdtempSync(path.join(os.tmpdir(), "replay-r11-"));
    const R11 = ORACLE.find((r) => r.id === "R11")!;
    const { model, ledger } = modelOf({ understanding: companies, toolChoice: choice(EGYPT) });
    const result = await runCampaign(out, model, ledger, process.cwd(), [R10, R11]);
    expect(result.runs.map((r) => r.id)).toEqual(["R10", "R11"]);
    expect(result.runs.every((r) => !r.verdict.pass)).toBe(true);
    expect(result.stoppedAt).toBeNull();
  });

  const record = (run: OracleRun, sent: Record<string, unknown>, held: Record<string, string[]> | null, raw: Record<string, unknown> = sent) => ({
    id: run.id, request: run.request, status: "plan_ready", modelCalls: [{ tool: "tool_choice", input: "", output: choice(raw), costUsd: 0 }], fundedSkip: null, logs: [], violations: [],
    savedScope: { schedule: { params: { filters: sent } } }, plan: { endpoint: "getleadsio.companies.search", rows: 25, fundedRecipe: 1 },
    providerSends: ["getleadsio.companies.search.columns", "getleadsio.companies.search.count"].map((endpoint) => ({ endpoint, params: {}, cap: "0" }))
      .concat([{ endpoint: "getleadsio.companies.search", params: { filters: sent, limit: 10, offset: 0 }, cap: "0.009" }]),
    usd: { actual: 0, reserved: 0 }, held,
  }) as never;
  const R12: OracleRun = { id: "R12", required: true, request: "عايز ٢٥ شركة برمجيات في مصر",
    expect: { kind: "funded", route: "getleadsio.companies.search", rows: 25, filters: EGYPT,
      accept: { industries: { required: ["Software Development"], allowed: ["Software Development", "IT System Custom Software Development"] } },
      sentCount: { industries: 1 }, never: { industries: ["IT Services and IT Consulting"] } } };
  const R13 = ORACLE.find((r) => r.id === "R13")!;
  const R14 = ORACLE.find((r) => r.id === "R14")!;
  it("R12 (the exact live wording): ONE industry sent, D-0300 oracle; IT Services and IT Consulting never sent", () => {
    expect(evaluate(R12, record(R12, EGYPT, { industries: ["IT System Custom Software Development"] }, { ...EGYPT, industries: ["Software Development", "IT System Custom Software Development"] }), []).pass).toBe(true);
    expect(evaluate(R12, record(R12, { ...EGYPT, industries: ["Software Development", "IT System Custom Software Development"] }, null), []).pass).toBe(false);
    expect(evaluate(R12, record(R12, { ...EGYPT, industries: ["IT Services and IT Consulting"] }, null), []).pass).toBe(false);
  });
  it("R13: 1 sent + the other named industry held (sent ∪ held covers both)", () => {
    const sent = { headquarters_countries: ["Egypt"], industries: ["Financial Services"] };
    expect(evaluate(R13, record(R13, sent, { industries: ["Software Development"] }, { ...sent, industries: ["Financial Services", "Software Development"] }), []).pass).toBe(true);
    expect(evaluate(R13, record(R13, sent, null), []).pass).toBe(false);
    expect(evaluate(R13, record(R13, { ...sent, industries: ["Financial Services", "Software Development"] }, null), []).pass).toBe(false);
  });
  it("R14: exactly 1 industry sent from the frozen list, ≥1 held", () => {
    const sent = { headquarters_countries: ["Egypt"], industries: ["Software Development"] };
    expect(evaluate(R14, record(R14, sent, { industries: ["IT Services and IT Consulting"] }, { ...sent, industries: ["Software Development", "IT Services and IT Consulting"] }), []).pass).toBe(true);
    expect(evaluate(R14, record(R14, sent, null), []).pass).toBe(false);
    expect(evaluate(R14, record(R14, { ...sent, industries: ["Not In The List"] }, { industries: ["Software Development"] }), []).pass).toBe(false);
  });
});

/* ───────────── PR-6 fix 1 (D-0327): the size and revenue-with-digits replays expect the old path ───────────── */
describe("D-0327: the shipped oracle sends the size requests and the revenue-with-digits request to the old path", () => {
  it("R12 hands over (number_unexplained or filter_denied); R6–R7 hand over (number_unexplained); R1–R5 (no number, D-0328), R8, R9, R13, R14 stay funded", () => {
    expect(ORACLE.find((r) => r.id === "R12")!.expect).toEqual({ kind: "handover", reasons: ["number_unexplained", "filter_denied"] });
    for (const id of ["R1", "R2", "R3", "R4", "R5"]) { const run = ORACLE.find((r) => r.id === id)!; expect(run.request, id).toBe("عايز ٢٥ شركة برمجيات في مصر"); expect(run.required, id).toBe(true); expect(run.expect.kind, id).toBe("funded"); }
    for (const id of ["R6", "R7"]) expect(ORACLE.find((r) => r.id === id)!.expect, id).toEqual({ kind: "handover", reasons: ["number_unexplained"] });
    for (const id of ["R8", "R9", "R13", "R14"]) expect(ORACLE.find((r) => r.id === id)!.expect.kind, id).toBe("funded");
  });
  it("the exact live wording (R12) replayed with a model that maps the size → passes as a hand-over with 0 funded sends", async () => {
    const R1shipped = confirmedRun(ORACLE.find((r) => r.id === "R12")!);
    const { model, ledger } = modelOf({ understanding: companies, toolChoice: choice({ ...EGYPT, company_size: ["51 to 200"] }) });
    const record = await replayOne(R1shipped, model, ledger);
    expect(record.verdict).toEqual({ pass: true, failures: [] });
    expect(record.providerSends.filter((s) => s.endpoint.startsWith("getleadsio."))).toEqual([]);
  });
});

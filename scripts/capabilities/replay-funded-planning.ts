/**
 * REAL-MODEL REPLAY OF THE FUNDED COMPANY ROUTE (DT-20261128-treg-company-tools PR-4, merge condition, D-0292/D-0294/D-0295).
 *
 * The production planning entry point (`runPlanning`) runs with the production planning model, its production prompts and its production adapter.
 * The provider is fake: every provider request is answered from stored fixtures or synthetic pages built from the run's own ORACLE, and any other
 * request is a violation. The model's HTTP sends pass one admission seam that reserves a proven upper bound before dispatch:
 *   bound = (ceil(counted input tokens × 1.5) + 4000) × max(input, cache-write price) + max_tokens × output price
 * against $0.30 per run and $3.00 for the campaign, and stops admitting at $0.27 / $2.70. A count that fails means no send; a timeout, an error or a
 * missing/invalid usage keeps the whole bound reserved (and invalid usage stops the campaign).
 *
 * Usage: ANTHROPIC_API_KEY=… npx tsx scripts/capabilities/replay-funded-planning.ts <out-dir>
 * The key is read from the environment only; it is never printed or written.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { anthropicPlannerModel } from "../../agent/src/llmPlanner/model";
import { LLM_PLANNER_MODEL, LLM_PLANNER_STATE_FILE } from "../../agent/src/llmPlanner/run";
import { llmCostFromUsage, MODEL_PRICES } from "../../agent/src/llmCost";
import { createFakeDriver } from "../../agent/src/fakeDriver";
import { createMemoryStore, newMission } from "../../agent/src/memoryStore";
import { recordCountQuestion, settleCountAnswer } from "../../agent/src/llmPlanner/run";
import { PERSON_DISPLAY_LABEL, countQuestion } from "../../src/lib/agentMission/countEvidence";
import { runPlanning, type RunnerDeps } from "../../agent/src/runMission";
import { executeTregCall } from "../../src/functions/shared/tregClient";
import { loadTregCatalog } from "../../src/lib/treg/catalog";
import { setValidatedAdditionsForTest, validateCatalogAdditions } from "../../src/lib/treg/blockList";

/** The reviewed company rows the replay proves: test data until the activation PR ships them (the shipped manifest is empty). */
/** D-0330: the reviewed rows as shipped, with their categorical markers (the activation manifest stays empty until the activation PR). */
export const REPLAY_MANIFEST = "data/treg/sellable_additions.json";
import type { CallRecorder } from "../../src/lib/server/multiProvider/adapterTypes";
import { fakeMoneyClient } from "../../tests/helpers/agentMoney";

export const MODEL_ORIGIN = "https://api.anthropic.com";
const MESSAGES = `${MODEL_ORIGIN}/v1/messages`;
const COUNT_TOKENS = `${MODEL_ORIGIN}/v1/messages/count_tokens`;
export const PROVIDER_BASE = "https://treg.invalid";
export const SYNTHETIC_PROVIDER_TOKEN = "replay-synthetic-token";
export const CAPS = { runUsd: 0.30, campaignUsd: 3.00, runStopUsd: 0.27, campaignStopUsd: 2.70, countFactor: 1.5, injectedTokens: 4000, ambiguousStop: 2 };

type Filters = Record<string, string[]>;
/** Test oracle data only (D-0300): for a key listed here the answer passes iff it holds every `required` value and nothing outside `allowed`. */
type Accept = Record<string, { required: string[]; allowed: string[] }>;
export interface OracleRun {
  id: string;
  request: string;
  /** DT-20261205-size-one-pr (D-0468): the count the customer confirmed before this planning (a tap on our count question, recorded through the worker's own functions); absent: none */
  countProof?: { companies: number; per_company?: number };
  required: boolean;
  expect:
    | { kind: "funded"; route: string; rows: number; filters?: Filters; accept?: Accept; params?: Record<string, string>;
        /** PR-5 (D-0308 R1): how many values of a key the paid send carries (exactly), the fewest held values of a key, values a key never sends, and values the sent ∪ held set must cover */
        sentCount?: Record<string, number>; heldMin?: Record<string, number>; never?: Record<string, string[]>; cover?: Record<string, string[]> }
    | { kind: "handover"; reasons: string[] };
}

/** THE ORACLE: written before any run, independent of what the model answers. */
export const ORACLE: OracleRun[] = [
  // D-0328: R1–R5 stay a five-in-a-row FUNDED proof on the same request with no number (D-0327: a size request is never served by the paid route; R12 pins it)
  ...[1, 2, 3, 4, 5].map((n) => ({
    id: `R${n}`, required: true, request: "عايز ٢٥ شركة برمجيات في مصر",
    expect: { kind: "funded" as const, route: "getleadsio.companies.search", rows: 25,
      filters: { headquarters_countries: ["Egypt"], industries: ["Software Development"] },
      // D-0300: «شركة برمجيات» is the customer's general word for software companies; custom-software firms are software companies.
      accept: { industries: { required: ["Software Development"], allowed: ["Software Development", "IT System Custom Software Development"] } },
      never: { industries: ["IT Services and IT Consulting"] } },
  })),
  // D-0327: the revenue-with-digits request and the size request (R12) go to the old path with 0 funded sends
  ...[6, 7].map((n) => ({
    id: `R${n}`, required: false, request: "عايز ١٥ شركة خدمات مالية في السعودية في الرياض إيراداتها من ١٠ لـ ٥٠ مليون دولار",
    expect: { kind: "handover" as const, reasons: ["number_unexplained"] },
  })),
  ...[8, 9].map((n) => ({
    id: `R${n}`, required: false, request: "هات بيانات شركة stripe.com",
    expect: { kind: "funded" as const, route: "getleadsio.companies.enrich", rows: 1, params: { domain: "stripe.com" } },
  })),
  ...[10, 11].map((n) => ({
    id: `R${n}`, required: true, request: "عايز مديري التسويق في ١٠ شركات برمجيات في مصر",
    expect: { kind: "handover" as const, reasons: ["people_asked"] },
  })),
  // PR-5 (D-0305, D-0306, D-0308 R1): REQUIRED single real runs
  {
    id: "R12", required: true, request: "عايز ٢٥ شركة برمجيات في مصر من ٥١ لـ٢٠٠ موظف",
    // D-0327: the exact live wording carries a size → the old path, 0 funded sends
    expect: { kind: "handover" as const, reasons: ["number_unexplained", "filter_denied"] },
  },
  {
    id: "R13", required: true, request: "عايز ٢٥ شركة برمجيات وشركات خدمات مالية في مصر",
    expect: { kind: "funded" as const, route: "getleadsio.companies.search", rows: 25,
      filters: { headquarters_countries: ["Egypt"], industries: ["Software Development"] },
      accept: { industries: { required: [], allowed: ["Software Development", "Financial Services"] } },
      sentCount: { industries: 1 }, heldMin: { industries: 1 }, cover: { industries: ["Software Development", "Financial Services"] } },
  },
  {
    id: "R14", required: true, request: "عايز ٢٥ شركة تكنولوجيا في مصر",
    expect: { kind: "funded" as const, route: "getleadsio.companies.search", rows: 25,
      filters: { headquarters_countries: ["Egypt"], industries: [] },
      accept: { industries: { required: [], allowed: FROZEN_INDUSTRIES() } },
      sentCount: { industries: 1 }, heldMin: { industries: 1 } },
  },
];

/** The frozen industry vocabulary of the reviewed rows (the replay manifest): R14's sent value must be one of it. */
function FROZEN_INDUSTRIES(root = process.cwd()): string[] {
  try {
    const manifest = JSON.parse(readFileSync(path.join(root, REPLAY_MANIFEST), "utf-8")) as { entries: Record<string, { contract?: { request?: { filterContract?: Record<string, { values?: string[] }> } } }> };
    for (const entry of Object.values(manifest.entries)) { const values = entry.contract?.request?.filterContract?.industries?.values; if (Array.isArray(values)) return values; }
  } catch { /* no vocabulary: R14 fails closed */ }
  return [];
}

/** Keys whose values are free text: compared to the oracle, never to the frozen vocabulary. */
const FREE_TEXT = new Set(["headquarters_cities", "domains"]);
const fold = (value: string) => value.trim().replace(/\s+/g, " ").toLowerCase();

// ------------------------------------------------------------------------------------------------ the model transport and its admission seam

export interface CampaignLedger {
  campaignReservedUsd: number;
  campaignActualUsd: number;
  runReservedUsd: number;
  runActualUsd: number;
  ambiguousInRun: number;
  stopped: string | null;
  sends: Array<{ run: string; target: string; maxTokens: number | null; countedTokens: number | null; boundUsd: number | null; outcome: string; actualUsd: number | null }>;
  countCalls: number;
  currentRun: string;
}
export const newLedger = (): CampaignLedger => ({ campaignReservedUsd: 0, campaignActualUsd: 0, runReservedUsd: 0, runActualUsd: 0, ambiguousInRun: 0, stopped: null, sends: [], countCalls: 0, currentRun: "" });
export const startRun = (ledger: CampaignLedger, runId = "") => { ledger.runReservedUsd = 0; ledger.runActualUsd = 0; ledger.ambiguousInRun = 0; ledger.currentRun = runId; };

export class ModelCapError extends Error {}

type RealFetch = (url: string, init: RequestInit) => Promise<Response>;

/** The upper bound of one model send, USD. */
export function sendBoundUsd(model: string, countedTokens: number, maxTokens: number): number {
  const price = MODEL_PRICES[model];
  if (!price) throw new ModelCapError(`no price for ${model}`);
  const inputTokens = Math.ceil(countedTokens * CAPS.countFactor) + CAPS.injectedTokens;
  return (inputTokens * Math.max(price.inputPerMillion, price.cacheWritePerMillion) + maxTokens * price.outputPerMillion) / 1_000_000;
}

function validUsage(usage: unknown): usage is { input_tokens: number; output_tokens: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number } {
  if (!usage || typeof usage !== "object") return false;
  const u = usage as Record<string, unknown>;
  const positive = (v: unknown) => typeof v === "number" && Number.isSafeInteger(v) && v > 0;
  const nonNegative = (v: unknown) => v === undefined || v === null || (typeof v === "number" && Number.isSafeInteger(v) && v >= 0);
  return positive(u.input_tokens) && positive(u.output_tokens) && nonNegative(u.cache_read_input_tokens) && nonNegative(u.cache_creation_input_tokens);
}

/**
 * The only transport the planning model gets. It refuses every target but the two model methods, refuses redirects, counts the input tokens,
 * admits the send against both allowances BEFORE dispatch, and keeps the bound reserved unless a valid usage proves the real cost.
 */
export function admittedModelFetch(realFetch: RealFetch, ledger: CampaignLedger) {
  return async (url: string, init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }) => {
    if (url !== MESSAGES || init.method !== "POST") throw new ModelCapError(`refused target ${init.method} ${url}`);
    if (ledger.stopped) throw new ModelCapError(`campaign stopped: ${ledger.stopped}`);
    const body = JSON.parse(init.body) as { model: string; max_tokens: number; system?: unknown; messages?: unknown };
    const record: CampaignLedger["sends"][number] = { run: ledger.currentRun, target: url, maxTokens: body.max_tokens ?? null, countedTokens: null, boundUsd: null, outcome: "refused", actualUsd: null };
    ledger.sends.push(record);
    // the count: same model, system and messages; a count that fails means no send
    ledger.countCalls += 1;
    let counted: number | null = null;
    try {
      const res = await realFetch(COUNT_TOKENS, { method: "POST", headers: init.headers, body: JSON.stringify({ model: body.model, system: body.system, messages: body.messages }), redirect: "error", ...(init.signal ? { signal: init.signal } : {}) });
      const answer = res.ok ? await res.json() as { input_tokens?: unknown } : null;
      counted = answer && typeof answer.input_tokens === "number" && Number.isSafeInteger(answer.input_tokens) && answer.input_tokens > 0 ? answer.input_tokens : null;
    } catch { counted = null; }
    if (counted === null) { record.outcome = "count_failed_not_sent"; throw new ModelCapError("token count unavailable: not sent"); }
    if (!Number.isSafeInteger(body.max_tokens) || body.max_tokens <= 0) { record.outcome = "no_max_tokens_not_sent"; throw new ModelCapError("max_tokens missing: not sent"); }
    record.countedTokens = counted;
    const bound = sendBoundUsd(body.model, counted, body.max_tokens);
    record.boundUsd = bound;
    const runUsed = ledger.runReservedUsd + ledger.runActualUsd;
    const campaignUsed = ledger.campaignReservedUsd + ledger.campaignActualUsd;
    if (runUsed >= CAPS.runStopUsd || campaignUsed >= CAPS.campaignStopUsd || runUsed + bound > CAPS.runUsd || campaignUsed + bound > CAPS.campaignUsd) {
      record.outcome = "cap_not_sent";
      throw new ModelCapError(`model cap: run ${runUsed.toFixed(4)} campaign ${campaignUsed.toFixed(4)} bound ${bound.toFixed(4)}`);
    }
    ledger.runReservedUsd += bound;
    ledger.campaignReservedUsd += bound;
    const keepReserved = (outcome: string) => {
      record.outcome = outcome;
      ledger.ambiguousInRun += 1;
      if (ledger.ambiguousInRun >= CAPS.ambiguousStop) ledger.stopped = `${CAPS.ambiguousStop} ambiguous sends in ${record.run}`;
    };
    let res: Response;
    try {
      res = await realFetch(url, { method: "POST", headers: init.headers, body: init.body, redirect: "error", ...(init.signal ? { signal: init.signal } : {}) });
    } catch (error) {
      keepReserved(`ambiguous_${String((error as Error)?.name ?? "error")}`);
      throw error;
    }
    const text = await res.text().catch(() => null);
    if (!res.ok || text === null) {
      keepReserved(`ambiguous_status_${res.status}`);
      return new Response(text ?? "", { status: res.status, headers: res.headers });
    }
    let usage: unknown = null;
    try { usage = (JSON.parse(text) as { usage?: unknown }).usage; } catch { usage = null; }
    if (!validUsage(usage)) {
      record.outcome = "invalid_usage";
      ledger.stopped = `invalid usage in ${record.run}`;
      return new Response(text, { status: res.status, headers: res.headers });
    }
    const actual = llmCostFromUsage(body.model, usage);
    ledger.runReservedUsd -= bound;
    ledger.campaignReservedUsd -= bound;
    ledger.runActualUsd += actual;
    ledger.campaignActualUsd += actual;
    record.actualUsd = actual;
    record.outcome = actual > bound ? "bound_exceeded" : "ok";
    if (actual > bound) ledger.stopped = `bound exceeded in ${record.run}`;
    return new Response(text, { status: res.status, headers: res.headers });
  };
}

// ------------------------------------------------------------------------------------------------ the fake provider

export interface ProviderSend { endpoint: string; params: Record<string, unknown>; cap: string | null }
export interface FakeProvider { fetch: (url: string | URL, init?: RequestInit) => Promise<Response>; sends: ProviderSend[]; violations: string[] }

const COLUMNS_FIXTURE = "tests/fixtures/company-tools/columns-l0.json";

/** The provider's answers: stored columns, a labelled synthetic count, and synthetic rows built from the ORACLE (never from the request). */
export function fakeProvider(run: OracleRun, root = process.cwd()): FakeProvider {
  const sends: ProviderSend[] = [];
  const violations: string[] = [];
  const columns = readFileSync(path.join(root, COLUMNS_FIXTURE), "utf-8");
  const expected = run.expect.kind === "funded" ? run.expect : null;
  let sentFilters: Record<string, unknown> = {};
  // the sample rows carry the values the paid send asked for (its first value of each filter), else the oracle's: a row never decides a verdict, the sent values do
  const first = (key: string, fallback: string) => {
    const sent = sentFilters[key];
    const value = Array.isArray(sent) ? sent[0] : sent;
    return typeof value === "string" ? value : expected?.filters?.[key]?.[0] ?? fallback;
  };
  const row = (n: number) => ({
    org_domain: `replay-${n}.example`, co_name: `Replay company ${n}`, current_company_industry: first("industries", "Software Development"),
    employee_count_range: first("company_size", "51 to 200"), company_hq_country: first("headquarters_countries", "Egypt"),
    company_hq_city: first("headquarters_cities", "Cairo"), org_revenue_range: first("revenue", "$1M to <$10M"),
  });
  const json = (value: unknown) => new Response(JSON.stringify(value), { headers: { "x-treg-cost-micro": "0" } });
  return {
    sends, violations,
    async fetch(input, init) {
      const url = new URL(String(input));
      const endpoint = url.pathname.replace(/^\/call\//, "");
      const params = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : Object.fromEntries(url.searchParams);
      sends.push({ endpoint, params, cap: new Headers(init?.headers).get("X-Treg-Route-Max-Cost") });
      if (url.origin !== PROVIDER_BASE) { violations.push(`${url.origin}${url.pathname}`); throw new TypeError("refused: not the fake provider"); }
      if (endpoint === "getleadsio.companies.search.columns") return new Response(columns, { headers: { "x-treg-cost-micro": "0" } });
      if (endpoint === "getleadsio.companies.search.count") return json({ total_matching: 1500, synthetic: true });
      if (endpoint === "getleadsio.companies.search") {
        sentFilters = params.filters && typeof params.filters === "object" ? params.filters as Record<string, unknown> : {};
        const limit = Math.min(Number(params.limit) || 10, 10);
        const offset = Number(params.offset) || 0;
        return new Response(JSON.stringify({ companies: Array.from({ length: limit }, (_, i) => row(offset + i)), has_more: true, next_offset: offset + limit }), { headers: { "x-treg-cost-micro": String(limit * 900) } });
      }
      if (endpoint === "getleadsio.companies.enrich") {
        const domain = expected?.params?.domain ?? "example.com";
        return new Response(JSON.stringify({ found: true, company: { ...row(0), org_domain: domain } }), { headers: { "x-treg-cost-micro": "900" } });
      }
      violations.push(endpoint);
      throw new TypeError(`refused: unknown provider id ${endpoint}`);
    },
  };
}

// ------------------------------------------------------------------------------------------------ one run

export interface RunRecord {
  id: string; request: string; status: string | null; modelCalls: Array<{ tool: string; input: unknown; output: unknown; costUsd: number | null }>;
  fundedSkip: string | null; logs: string[]; providerSends: ProviderSend[]; violations: string[]; savedScope: unknown; plan: { endpoint: string | null; rows: number | null; fundedRecipe: number | null };
  usd: { actual: number; reserved: number }; verdict: { pass: boolean; failures: string[] };
  /** PR-5 (D-0308 R1): the values held on the first paid send (the planner's persisted offer) */
  held?: Record<string, string[]> | null;
}

type JsonModel = NonNullable<RunnerDeps["plannerModel"]>;

const recorderOf = (): { recorder: CallRecorder; commit: NonNullable<RunnerDeps["commit"]> } => {
  const rows: Array<{ costId: number; usd: number }> = [];
  return {
    recorder: { async reserve({ estimatedUsd }) { rows.push({ costId: rows.length + 1, usd: estimatedUsd }); return { allowed: true, costId: rows.length }; }, async commit() { /* fake: nothing is billed */ } } as CallRecorder,
    commit: (async () => undefined) as unknown as NonNullable<RunnerDeps["commit"]>,
  };
};

/** Runs one oracle request through the production planning entry point with the given model. Hand-overs end in the fake driver (no old-path model session). */
export async function replayOne(run: OracleRun, model: JsonModel, ledger: CampaignLedger, root = process.cwd()): Promise<RunRecord> {
  startRun(ledger, run.id);
  const provider = fakeProvider(run, root);
  const previousFetch = globalThis.fetch;
  const previousBase = process.env.TREG_BASE_URL;
  process.env.TREG_BASE_URL = PROVIDER_BASE;
  globalThis.fetch = provider.fetch as typeof fetch;
  const modelCalls: RunRecord["modelCalls"] = [];
  const logs: string[] = [];
  const id = `msn_replay_${run.id.toLowerCase()}`;
  const store = createMemoryStore([newMission({ id, user_id: "00000000-0000-0000-0000-0000000000aa", status: "planning", request_text: run.request })]);
  if (run.countProof) {
    const ask = countQuestion({ company: { kind: "ask", candidates: [run.countProof.companies], state: "candidates" }, per: run.countProof.per_company !== undefined ? { kind: "ask", proposal: run.countProof.per_company, isDefault: false } : null, noun: null, person: run.countProof.per_company !== undefined ? PERSON_DISPLAY_LABEL : null, requestText: run.request });
    await recordCountQuestion(store, id, ask);
    const settled = await settleCountAnswer(store, { id, request_text: run.request, answer_text: ask.options_ar[0] });
    if (settled.kind !== "go" || !settled.proof) throw new Error("the seeded count confirmation did not confirm");
  }
  const money = fakeMoneyClient();
  const { recorder, commit } = recorderOf();
  const additions = validateCatalogAdditions(JSON.parse(readFileSync(path.join(root, REPLAY_MANIFEST), "utf-8")));
  if (!additions.valid) throw new Error("replay manifest is not valid");
  setValidatedAdditionsForTest(additions);
  try {
    const deps: RunnerDeps = {
      store, catalog: loadTregCatalog({ additions }), driver: createFakeDriver([]), token: SYNTHETIC_PROVIDER_TOKEN, call: executeTregCall,
      resolveAccess: async () => ({ isAdmin: false, verifiedBusiness: false }),
      client: { ...money.client, from: () => ({ select: () => ({ eq: () => Promise.resolve({ data: money.ledger }) }) }) },
      recorder, commit, models: { planning: LLM_PLANNER_MODEL, execution: LLM_PLANNER_MODEL }, log: (line) => logs.push(line),
      plannerModel: async (call) => {
        let output: Awaited<ReturnType<JsonModel>> | null = null;
        try { output = await model(call); } finally { modelCalls.push({ tool: call.tool.name, input: call.user, output: output?.input ?? null, costUsd: output?.costUsd ?? null }); }
        return output;
      },
    };
    await runPlanning(deps, store.missions.get(id)!);
  } finally {
    globalThis.fetch = previousFetch;
    setValidatedAdditionsForTest(null);
    if (previousBase === undefined) delete process.env.TREG_BASE_URL; else process.env.TREG_BASE_URL = previousBase;
  }
  const mission = store.missions.get(id)!;
  const [scopeFile] = await store.listFiles(id, "state/funded-plan");
  const savedScope = scopeFile ? JSON.parse((await store.getFile(id, scopeFile.name))!) : null;
  const plannerState = await store.getFile(id, LLM_PLANNER_STATE_FILE).catch(() => null);
  const held = (() => { try { return plannerState ? (JSON.parse(plannerState) as { fundedOffer?: { held?: Record<string, string[]> } }).fundedOffer?.held ?? null : null; } catch { return null; } })();
  const stage = mission.plan?.stages?.[0] as { endpoint_id?: string; planned_rows?: number; engine?: { funded_recipe_version?: number } } | undefined;
  const record: RunRecord = {
    id: run.id, request: run.request, status: mission.status ?? null, modelCalls,
    fundedSkip: logs.find((l) => l.startsWith("llm_planner_funded_skip "))?.split("reason=")[1] ?? null,
    logs, providerSends: provider.sends, violations: provider.violations, savedScope,
    plan: { endpoint: stage?.endpoint_id ?? null, rows: stage?.planned_rows ?? null, fundedRecipe: stage?.engine?.funded_recipe_version ?? null },
    usd: { actual: ledger.runActualUsd, reserved: ledger.runReservedUsd },
    verdict: { pass: false, failures: [] },
    held,
  };
  record.verdict = evaluate(run, record, store.events.filter((e) => e.mission_id === id).map((e) => e.counts as Record<string, number> | null));
  return record;
}

// ------------------------------------------------------------------------------------------------ the oracle check

const sameFilters = (actual: unknown, expected: Filters, exact: boolean, accept: Accept = {}): string | null => {
  if (!actual || typeof actual !== "object" || Array.isArray(actual)) return "filters missing";
  const got = actual as Record<string, unknown>;
  const keys = Object.keys(got).sort();
  if (JSON.stringify(keys) !== JSON.stringify(Object.keys(expected).sort())) return `keys ${JSON.stringify(keys)} ≠ ${JSON.stringify(Object.keys(expected).sort())}`;
  for (const [key, values] of Object.entries(expected)) {
    const list = (Array.isArray(got[key]) ? got[key] : [got[key]]) as unknown[];
    if (!list.every((v) => typeof v === "string")) return `${key} not text`;
    const norm = (vs: string[]) => [...new Set(vs.map((v) => (exact && !FREE_TEXT.has(key) ? v : fold(v))))].sort();
    const rule = Object.hasOwn(accept, key) ? accept[key] : null;
    if (rule) {
      const got = norm(list as string[]);
      if (!norm(rule.required).every((v) => got.includes(v)) || !got.every((v) => norm(rule.allowed).includes(v))) return `${key} ${JSON.stringify(list)} ∉ accepted ${JSON.stringify(rule)}`;
      continue;
    }
    if (JSON.stringify(norm(list as string[])) !== JSON.stringify(norm(values))) return `${key} ${JSON.stringify(list)} ≠ ${JSON.stringify(values)}`;
  }
  return null;
};

/** Pass only when the route, the raw option, the outgoing sample and the saved scope all carry exactly the oracle's request. */
export function evaluate(run: OracleRun, record: Omit<RunRecord, "verdict">, eventCounts: Array<Record<string, number> | null>): { pass: boolean; failures: string[] } {
  const failures: string[] = [];
  if (record.violations.length) failures.push(`provider violations ${JSON.stringify(record.violations)}`);
  const funded = record.providerSends.filter((s) => s.endpoint.startsWith("getleadsio.companies."));
  if (run.expect.kind === "handover") {
    if (record.status === "plan_ready" && record.plan.fundedRecipe === 1) failures.push("a funded plan was made");
    if (funded.length) failures.push(`funded sends ${funded.length}`);
    if (!record.fundedSkip || !run.expect.reasons.includes(record.fundedSkip)) failures.push(`skip reason ${record.fundedSkip}`);
    if (!eventCounts.some((c) => c?.funded_skip === 1 && c.adm_flag === 0)) failures.push("no internal skip event");
    return { pass: failures.length === 0, failures };
  }
  const expect = run.expect;
  if (record.status !== "plan_ready") failures.push(`status ${record.status}`);
  if (record.plan.fundedRecipe !== 1) failures.push("no funded recipe marker");
  if (record.plan.endpoint !== expect.route) failures.push(`route ${record.plan.endpoint}`);
  if (record.plan.rows !== expect.rows) failures.push(`rows ${record.plan.rows}`);
  if (!record.savedScope) failures.push("no saved scope");
  const choice = record.modelCalls.find((c) => c.tool === "tool_choice")?.output as { options?: Array<{ endpoint_id?: string; params_json?: string; params?: unknown }> } | undefined;
  const raw = choice?.options?.find((o) => o.endpoint_id === expect.route);
  let rawParams: Record<string, unknown> | null = null;
  try { rawParams = raw ? (raw.params_json ? JSON.parse(raw.params_json) : raw.params) as Record<string, unknown> : null; } catch { rawParams = null; }
  if (!rawParams) failures.push("no raw model option for the route");
  const sample = funded.filter((s) => s.endpoint === expect.route);
  const scopeParams = (record.savedScope as { schedule?: { params?: Record<string, unknown> } } | null)?.schedule?.params ?? null;
  if (expect.filters) {
    const order = funded.map((s) => s.endpoint);
    if (JSON.stringify(order) !== JSON.stringify(["getleadsio.companies.search.columns", "getleadsio.companies.search.count", expect.route])) failures.push(`sends ${JSON.stringify(order)}`);
    // D-0308 R1: the raw option may propose values code then holds; every value SENT must come from it
    const sentList = (sample[0]?.params.filters ?? {}) as Record<string, unknown>;
    const rawFilters = (rawParams?.filters ?? {}) as Record<string, unknown>;
    for (const [key, value] of Object.entries(sentList)) {
      const raw = (Array.isArray(rawFilters[key]) ? rawFilters[key] : [rawFilters[key]]) as unknown[];
      for (const v of (Array.isArray(value) ? value : [value]) as unknown[]) if (!raw.some((x) => typeof x === "string" && typeof v === "string" && fold(x) === fold(v))) failures.push(`raw option: ${key} lacks ${String(v)}`);
    }
    const s = sample[0] ? sameFilters(sample[0].params.filters, expect.filters, true, expect.accept) : "no sample";
    if (s) failures.push(`sample: ${s}`);
    if (sample[0] && (sample[0].params.offset !== 0 || typeof sample[0].params.limit !== "number")) failures.push("sample paging");
    const k = scopeParams ? sameFilters(scopeParams.filters, expect.filters, true, expect.accept) : "no scope params";
    if (k) failures.push(`saved scope: ${k}`);
    const listOf = (filters: unknown, key: string): string[] => { const v = (filters as Record<string, unknown> | undefined)?.[key]; return (Array.isArray(v) ? v : v === undefined ? [] : [v]).filter((x): x is string => typeof x === "string"); };
    for (const [key, n] of Object.entries(expect.sentCount ?? {})) {
      if (listOf(sample[0]?.params.filters, key).length !== n) failures.push(`sent ${key} count ${listOf(sample[0]?.params.filters, key).length} ≠ ${n}`);
      if (listOf(scopeParams?.filters, key).length !== n) failures.push(`saved ${key} count ${listOf(scopeParams?.filters, key).length} ≠ ${n}`);
    }
    for (const [key, n] of Object.entries(expect.heldMin ?? {})) if ((record.held?.[key] ?? []).length < n) failures.push(`held ${key} ${JSON.stringify(record.held?.[key] ?? [])} < ${n}`);
    for (const [key, values] of Object.entries(expect.never ?? {})) {
      for (const where of [listOf(sample[0]?.params.filters, key), listOf(scopeParams?.filters, key)]) if (where.some((v) => values.includes(v))) failures.push(`${key} sent a forbidden value ${JSON.stringify(where)}`);
    }
    for (const [key, values] of Object.entries(expect.cover ?? {})) {
      const all = [...listOf(sample[0]?.params.filters, key), ...(record.held?.[key] ?? [])];
      if (!values.every((v) => all.includes(v))) failures.push(`${key} sent ∪ held ${JSON.stringify(all)} does not cover ${JSON.stringify(values)}`);
    }
  } else if (expect.params) {
    if (funded.length !== 1 || funded[0].endpoint !== expect.route) failures.push(`sends ${JSON.stringify(funded.map((s) => s.endpoint))}`);
    for (const [key, value] of Object.entries(expect.params)) {
      if (rawParams?.[key] !== value) failures.push(`raw option ${key}`);
      if (sample[0]?.params[key] !== value) failures.push(`sample ${key}`);
      if (scopeParams?.[key] !== value) failures.push(`saved scope ${key}`);
    }
  }
  return { pass: failures.length === 0, failures };
}

// ------------------------------------------------------------------------------------------------ the campaign

export async function runCampaign(outDir: string, model: JsonModel, ledger: CampaignLedger, root = process.cwd(), oracle: OracleRun[] = ORACLE): Promise<{ runs: RunRecord[]; stoppedAt: string | null }> {
  mkdirSync(outDir, { recursive: true });
  const runs: RunRecord[] = [];
  let stoppedAt: string | null = null;
  for (const run of oracle) {
    if (ledger.stopped) { stoppedAt = `${run.id}: ${ledger.stopped}`; break; }
    const record = await replayOne(run, model, ledger, root);
    runs.push(record);
    writeFileSync(path.join(outDir, `${run.id}.json`), JSON.stringify(record, null, 1));
    // PR-5 (E2): a failed required run no longer stops the campaign (R11 must run); the caps still stop it, and the CLI exits 4 when any required run failed or did not run
  }
  const summary = {
    model: LLM_PLANNER_MODEL, caps: CAPS, stoppedAt, campaignActualUsd: ledger.campaignActualUsd, campaignReservedUsd: ledger.campaignReservedUsd, countTokenCalls: ledger.countCalls,
    runs: runs.map((r) => ({ id: r.id, pass: r.verdict.pass, failures: r.verdict.failures, status: r.status, fundedSkip: r.fundedSkip, usdActual: r.usd.actual, usdReserved: r.usd.reserved, providerSends: r.providerSends.map((s) => s.endpoint) })),
    sends: ledger.sends,
  };
  writeFileSync(path.join(outDir, "summary.json"), JSON.stringify(summary, null, 1));
  return { runs, stoppedAt };
}

/** The spend of earlier campaigns under the same approval: a finite non-negative number, else the campaign does not start. */
export function priorSpendUsd(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === "") return 0;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) throw new ModelCapError(`invalid REPLAY_PRIOR_USD ${raw}`);
  return value;
}

/** Markers of a deployed or CI shell: a live campaign never starts there. */
const DEPLOYED_MARKERS = ["CI", "NODE_ENV", "VERCEL", "VERCEL_ENV", "DYNO"] as const;
const truthy = (value: string | undefined) => value !== undefined && !["", "0", "false", "no", "off"].includes(value.trim().toLowerCase());

/**
 * Why a live campaign must not start in this environment, or null with the replay-only key when it may.
 * Refused: CI truthy, NODE_ENV=production, VERCEL or VERCEL_ENV set, DYNO set, no REPLAY_LIVE=1, or no REPLAY_ANTHROPIC_API_KEY.
 * ANTHROPIC_API_KEY is never read.
 */
export function liveReplayGate(env: Record<string, string | undefined>): { refused: string } | { key: string } {
  if (truthy(env.CI)) return { refused: "CI is set" };
  if ((env.NODE_ENV ?? "").trim().toLowerCase() === "production") return { refused: "NODE_ENV=production" };
  for (const marker of ["VERCEL", "VERCEL_ENV", "DYNO"] as const) if (env[marker] !== undefined) return { refused: `${marker} is set` };
  if (env.REPLAY_LIVE !== "1") return { refused: "REPLAY_LIVE=1 is not set" };
  const key = env.REPLAY_ANTHROPIC_API_KEY;
  if (!key || key.trim() === "") return { refused: "REPLAY_ANTHROPIC_API_KEY is not set (ANTHROPIC_API_KEY is never used)" };
  return { key };
}

/** The CLI: refuses before the transport is captured or anything is written; returns the exit code. */
export async function runReplayCli(argv: string[], env: Record<string, string | undefined>, captureTransport: () => RealFetch, log: (line: string) => void = console.log): Promise<number> {
  const gate = liveReplayGate(env);
  if ("refused" in gate) {
    log(`replay refused: ${gate.refused}. A live campaign runs only locally with REPLAY_LIVE=1 and REPLAY_ANTHROPIC_API_KEY, never in CI or a deployed shell (${DEPLOYED_MARKERS.join(", ")}).`);
    return 3;
  }
  const outDir = argv[2];
  if (!outDir) { log("usage: REPLAY_LIVE=1 REPLAY_ANTHROPIC_API_KEY=… npx tsx scripts/capabilities/replay-funded-planning.ts <out-dir>"); return 2; }
  // the real transport is captured once, before any run replaces the global fetch with the fake provider; only the admission seam holds it
  const realFetch = captureTransport();
  const ledger = newLedger();
  // an earlier campaign's real spend counts against the same approved total (REPLAY_PRIOR_USD, a plain non-negative number)
  ledger.campaignActualUsd = priorSpendUsd(env.REPLAY_PRIOR_USD);
  const model = anthropicPlannerModel(gate.key, LLM_PLANNER_MODEL, { fetchFn: admittedModelFetch(realFetch, ledger) as never });
  const out = await runCampaign(outDir, model, ledger);
  for (const r of out.runs) log(`${r.id} ${r.verdict.pass ? "PASS" : "FAIL"} usd=${r.usd.actual.toFixed(4)} reserved=${r.usd.reserved.toFixed(4)} ${r.verdict.failures.join("; ")}`);
  log(`total=${ledger.campaignActualUsd.toFixed(4)} reserved=${ledger.campaignReservedUsd.toFixed(4)} count_calls=${ledger.countCalls} stopped=${out.stoppedAt ?? "no"}`);
  return campaignExitCode(ORACLE, out.runs);
}

/** PR-5 (E1): 0 only when every required run ran and passed; 4 when a required run failed or never ran (a cap stop). */
export function campaignExitCode(oracle: ReadonlyArray<OracleRun>, runs: ReadonlyArray<Pick<RunRecord, "id" | "verdict">>): number {
  return oracle.filter((r) => r.required).every((r) => runs.find((x) => x.id === r.id)?.verdict.pass === true) ? 0 : 4;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  void runReplayCli(process.argv, process.env, () => globalThis.fetch.bind(globalThis) as RealFetch).then((code) => { process.exitCode = code; });
}

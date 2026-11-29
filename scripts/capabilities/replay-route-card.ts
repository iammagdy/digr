/**
 * REAL-MODEL REPLAY OF THE ROUTE CHECK AND THE CARD AUDIT (DT-20261129-route-card-truth). Model-only probes: each one is ONE forced call of the production planning model through the production adapter, on the real fixtures
 * (the real understanding answer that put a company request on the map route; the real card that claimed an unapplied size filter), and the product's own code judges the answer (`withRoutedStep`, `withCardAudit`). No provider is called.
 * The transport is the same admission seam as the funded-route replay (scripts/capabilities/replay-funded-planning.ts): it counts the input tokens, reserves a proven upper bound BEFORE each send, and stops at the campaign allowance below.
 *
 * Usage: REPLAY_LIVE=1 REPLAY_ANTHROPIC_API_KEY=… [REPLAY_MAX_PRIORITY=1] npx tsx scripts/capabilities/replay-route-card.ts <out-dir>      (ANTHROPIC_API_KEY is never read; refused in CI and deployed shells)
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { anthropicPlannerModel } from "../../agent/src/llmPlanner/model";
import { LLM_PLANNER_MODEL, acceptOf } from "../../agent/src/llmPlanner/run";
import { checkUnderstanding, customerSafe, type PlannerModel } from "../../agent/src/llmPlanner/planner";
import { withRoutedStep } from "../../agent/src/llmPlanner/routeCheck";
import { NOT_SURE_AR, withCardAudit } from "../../agent/src/cardAudit";
import { loadTregCatalog } from "../../src/lib/treg/catalog";
import { CAPS, admittedModelFetch, liveReplayGate, newLedger, priorSpendUsd, startRun, type CampaignLedger } from "./replay-funded-planning";
import { SIZE_REQUEST, planOf } from "../../tests/helpers/routeCardFixtures";

/** This campaign's allowance (the order: ≈ USD 0.30, never above; stop earlier). The admission seam reads CAPS, so they are set for this campaign only, in the CLI. */
export const ROUTE_CARD_CAPS = { campaignUsd: 0.30, campaignStopUsd: 0.27, runUsd: 0.05, runStopUsd: 0.045 } as const;
const ACCESS = { isAdmin: false, verifiedBusiness: false };

/** The REAL understanding answer of the live run that put «عايز ٢٥ شركة برمجيات في مصر» on the map route (campaign 2, R1, verbatim). */
const REAL_MAPS_UNDERSTANDING = JSON.parse(readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "../../tests/fixtures/route-card/r1-understanding-maps.json"), "utf8")) as Record<string, unknown>;
/** A hand-built understanding of the same SHAPE for a request that belongs on the map route (labelled as a fixture in the output; the probe tests the ROUTE decision, not the understanding). */
const mapsStep = (request: string, title: string, topic: string, terms: string[], total: number, country: string): Record<string, unknown> => ({
  ...REAL_MAPS_UNDERSTANDING, understanding_ar: `قائمة بـ${title}`, assumptions_ar: [],
  steps: [{ key: "places", title_ar: title, platform: "google", capability: "google.serp.maps", deliver: true, count: { total, all: false }, topic, search_terms: terms, country, order: "any" }],
  _request: request,
});

const jobsStep = (request: string, title: string, topic: string, terms: string[], total: number, country: string): Record<string, unknown> => ({
  ...REAL_MAPS_UNDERSTANDING, understanding_ar: `قائمة بـ${title}`, assumptions_ar: [],
  steps: [{ key: "jobs", title_ar: title, platform: "linkedin", capability: "linkedin.search.jobs", deliver: true, count: { total, all: false }, topic, search_terms: terms, country, order: "any" }],
  _request: request,
});
const socialStep = (request: string, title: string, topic: string, terms: string[], total: number): Record<string, unknown> => ({
  ...REAL_MAPS_UNDERSTANDING, understanding_ar: `قائمة بـ${title}`, assumptions_ar: [],
  steps: [{ key: "posts", title_ar: title, platform: "facebook", capability: "facebook.search.posts", deliver: true, count: { total, all: false }, topic, search_terms: terms, country: null, order: "latest" }],
  _request: request,
});

/** `expectTo`: the TEST ORACLE's capability for an «offered» probe (evaluation data only; the product names none). */
export interface RouteProbe { id: string; request: string; understanding: Record<string, unknown>; expect: "offered" | "current"; forbidPlatforms?: ReadonlyArray<string>; priority: number; expectTo?: string }
export interface AuditProbe { id: string; request: string; plan: () => ReturnType<typeof planOf>; expect: "fixed" | "clean"; priority: number }
const ROUTE: RouteProbe[] = [
  ...[1, 2, 3, 4, 5].map((n) => ({ id: `RA${n}`, request: "عايز ٢٥ شركة برمجيات في مصر", understanding: REAL_MAPS_UNDERSTANDING, expect: "offered" as const, priority: 1, expectTo: "companies.search" })),
  ...[1, 2].map((n) => ({ id: `RC${n}`, request: "مطاعم في المعادي", understanding: mapsStep("مطاعم في المعادي", "المطاعم", "مطاعم في المعادي", ["مطاعم المعادي", "مطعم المعادي"], 20, "مصر"), expect: "current" as const, priority: n === 1 ? 1 : 2 })),
  ...[1, 2].map((n) => ({ id: `RD${n}`, request: "عايز ٣٠ كافيه في الإسكندرية بتقييم أكتر من ٤ ومعاهم رقم التليفون", understanding: mapsStep("", "الكافيهات", "كافيهات في الإسكندرية", ["كافيه الإسكندرية", "قهوة الإسكندرية"], 30, "مصر"), expect: "current" as const, priority: 2 })),
  { id: "RE1", request: "عايز ٢٠ محل ورد على الخريطة في مدينة نصر", understanding: mapsStep("", "محلات الورد", "محلات ورد في مدينة نصر", ["محل ورد مدينة نصر"], 20, "مصر"), expect: "current", priority: 3 },
  { id: "RJ1", request: "عايز ١٠ وظائف مطورين في القاهرة", understanding: jobsStep("عايز ١٠ وظائف مطورين في القاهرة", "وظائف مطورين", "وظائف مطورين في القاهرة", ["وظائف مطور"], 10, "مصر"), expect: "current", forbidPlatforms: ["companies"], priority: 2 },
  { id: "RS1", request: "عايز آخر ١٠ منشورات عن الطاقة الشمسية", understanding: socialStep("عايز آخر ١٠ منشورات عن الطاقة الشمسية", "منشورات الطاقة الشمسية", "الطاقة الشمسية", ["الطاقة الشمسية"], 10), expect: "current", forbidPlatforms: ["companies"], priority: 2 },
];
const NO_COND_PLAN = () => planOf({ params: { account: { location: { include: ["Egypt"] } } }, summary: "قائمة بشركات برمجيات في مصر مع اسم الشركة وموقعها.", assumptions: ["الشركات في مصر كلها دون تحديد مدينة"] });
const AUDIT: AuditProbe[] = [
  ...[1, 2, 3].map((n) => ({ id: `AA${n}`, request: SIZE_REQUEST, plan: () => planOf(), expect: "fixed" as const, priority: 2 })),
  { id: "AB1", request: SIZE_REQUEST, plan: () => planOf({ employees: [57, 64, 120] }), expect: "clean", priority: 3 },
  { id: "AC1", request: "عايز ٢٥ شركة برمجيات في مصر", plan: NO_COND_PLAN, expect: "clean", priority: 2 },
];
/** EVALUATION ONLY: the card's wording that claims the range (read on the model's card text, never on a customer's). */
const CLAIM_CUE = /تُستبعد|مستبعد|خارج\s(?:هذا\s)?النطاق/;

export interface ProbeRecord { id: string; kind: "route" | "audit"; request: string; pass: boolean; detail: string; usd: number }

const askOf = (model: PlannerModel) => async (system: string, user: string, tool: { name: string; description: string; schema: Record<string, unknown> }, maxTokens: number): Promise<unknown | null> => (await model({ system, user, tool, maxTokens }))?.input ?? null;

export async function runRouteProbe(p: RouteProbe, model: PlannerModel, ledger: CampaignLedger, catalog = loadTregCatalog()): Promise<ProbeRecord> {
  startRun(ledger, p.id);
  const checked = checkUnderstanding(p.understanding, catalog, ACCESS);
  if (!checked.ok) return { id: p.id, kind: "route", request: p.request, pass: false, detail: `fixture rejected: ${checked.error}`, usd: 0 };
  const logs: string[] = [];
  const moved = await withRoutedStep(checked.value, [p.request], { catalog, access: ACCESS, accept: acceptOf(catalog, ACCESS), log: (l) => logs.push(l) }, askOf(model), (text, max) => customerSafe(text, max, [p.request]));
  const step = checked.value.steps[0];
  return { id: p.id, kind: "route", request: p.request, pass: (p.expect === "offered") === moved && (!moved || p.expectTo === undefined || step.capability === p.expectTo) && !(p.forbidPlatforms ?? []).includes(step.platform), detail: `${logs.join(" | ") || "no route line"} expect=${p.expect} step=${step.platform}`, usd: ledger.runActualUsd };
}

export async function runAuditProbe(p: AuditProbe, model: PlannerModel, ledger: CampaignLedger, catalog = loadTregCatalog()): Promise<ProbeRecord> {
  startRun(ledger, p.id);
  const plan = p.plan();
  const logs: string[] = [];
  const run = await withCardAudit({ plan, said: [p.request], model, catalog, log: (l) => logs.push(l) });
  const card = [run.plan.summary_ar, ...(run.plan.assumptions_ar ?? [])];
  const pass = p.expect === "fixed"
    ? run.outcome === "fixed" && (run.plan.notes_ar ?? []).some((l) => l.includes(NOT_SURE_AR)) && !card.some((l) => CLAIM_CUE.test(l))
    : run.outcome === "clean" && run.plan === plan && !(run.plan.notes_ar ?? []).some((l) => l.includes(NOT_SURE_AR));
  return { id: p.id, kind: "audit", request: p.request, pass, detail: `${logs.join(" | ") || "no audit line"} outcome=${run.outcome} expect=${p.expect}`, usd: ledger.runActualUsd };
}

/** `maxPriority` 1 runs only the must-pass probes (6 probes: the real company request ×5 and one map counter; ≈ USD 0.049 at most, the Lead Architect's pre-code probe); 2 adds the second map counter, the rating counter ×2, the real size card ×3 and the no-condition card; 3 (default) runs all 15. */
export async function runRouteCardCampaign(outDir: string, model: PlannerModel, ledger: CampaignLedger, catalog = loadTregCatalog(), maxPriority = 3): Promise<{ records: ProbeRecord[]; stoppedAt: string | null }> {
  mkdirSync(outDir, { recursive: true });
  const all: Array<{ order: number; run: () => Promise<ProbeRecord> }> = [
    ...ROUTE.map((p) => ({ order: p.priority, run: () => runRouteProbe(p, model, ledger, catalog) })),
    ...AUDIT.map((p) => ({ order: p.priority, run: () => runAuditProbe(p, model, ledger, catalog) })),
  ].filter((item) => item.order <= maxPriority).sort((a, b) => a.order - b.order);
  const records: ProbeRecord[] = [];
  let stoppedAt: string | null = null;
  for (const item of all) {
    if (ledger.stopped) { stoppedAt = ledger.stopped; break; }
    if (ledger.campaignActualUsd + ledger.campaignReservedUsd >= ROUTE_CARD_CAPS.campaignStopUsd) { stoppedAt = `allowance ${(ledger.campaignActualUsd + ledger.campaignReservedUsd).toFixed(4)}`; break; }
    try { records.push(await item.run()); } catch (error) { stoppedAt = String((error as Error)?.message ?? error).slice(0, 160); break; }
  }
  writeFileSync(path.join(outDir, "route-card-results.json"), JSON.stringify({ records, stoppedAt, usd: ledger.campaignActualUsd, sends: ledger.sends }, null, 1));
  return { records, stoppedAt };
}

export async function runRouteCardCli(argv: string[], env: Record<string, string | undefined>, captureTransport: () => typeof fetch, log: (line: string) => void = console.log): Promise<number> {
  const gate = liveReplayGate(env);
  if ("refused" in gate) { log(`replay refused: ${gate.refused}.`); return 3; }
  const outDir = argv[2];
  if (!outDir) { log("usage: REPLAY_LIVE=1 REPLAY_ANTHROPIC_API_KEY=… npx tsx scripts/capabilities/replay-route-card.ts <out-dir>"); return 2; }
  Object.assign(CAPS, ROUTE_CARD_CAPS);
  const realFetch = captureTransport();
  const ledger = newLedger();
  ledger.campaignActualUsd = priorSpendUsd(env.REPLAY_PRIOR_USD);
  const model = anthropicPlannerModel(gate.key, LLM_PLANNER_MODEL, { fetchFn: admittedModelFetch(realFetch as never, ledger) as never });
  const out = await runRouteCardCampaign(outDir, model, ledger, undefined, [1, 2].includes(Number(env.REPLAY_MAX_PRIORITY)) ? Number(env.REPLAY_MAX_PRIORITY) : 3);
  for (const r of out.records) log(`${r.id} ${r.pass ? "PASS" : "FAIL"} usd=${r.usd.toFixed(4)} ${r.detail}`);
  log(`total=${ledger.campaignActualUsd.toFixed(4)} stopped=${out.stoppedAt ?? "no"} fails=${out.records.filter((r) => !r.pass).length}`);
  return out.records.every((r) => r.pass) && !out.stoppedAt ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  void runRouteCardCli(process.argv, process.env, () => globalThis.fetch.bind(globalThis)).then((code) => { process.exitCode = code; });
}

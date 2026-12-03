import { getValidatedAdditions } from "../../../src/lib/treg/blockList";
import { MODEL_SONNET } from "../../../src/lib/agentMission/constants";
import { isPeopleOfCompanyStep } from "../../../src/lib/agentMission/childSources";
import { cairoDayOf } from "../../../src/lib/agentMission/cairoTime";
import { RAW_PATH, type FundedSchedule, type Gateway, type GatewayCallResult } from "../gateway";
import { callTregWithAsync } from "../asyncTreg";
import type { WebGateway } from "../webGateway";
import { webRequestOf } from "../engine/sourceGateway";
import { directParserEndpoints, directWebEndpoints, peopleOfCompanyCapabilitiesOf } from "./catalogView";
import type { AgentStore, MissionRecord } from "../types";
import type { StoredCustomerWords } from "../../../src/lib/agentMission/customerWords";
import type { TregCatalog } from "../../../src/lib/treg/catalog";
import type { AccountAccess } from "../../../src/lib/treg/dataPolicy";
import { fundedOfferDigest, planWithLlm, type FundedOffer, type LlmPlanResult, type PlannerModel, type Understanding, type PriorScoutStepSnapshot } from "./planner";
import { REQUESTED_CONDITIONS_PATH } from "../companyPeopleRecovery";

/**
 * THE LLM PLANNER INSIDE THE WORKER: the model, the customer's words and the question it asked, and which requests it plans. The switch is `llm_planner_v1` (src/lib/agentMission/llmPlannerFlag.ts).
 */
export { LLM_PLANNER_SETTING_KEY, llmPlannerOn } from "../../../src/lib/agentMission/llmPlannerFlag";
/** The model that understands the request and chooses the tools (owner decision 15 Nov 2026). */
export const LLM_PLANNER_MODEL = MODEL_SONNET;
/** What this planner remembers between runs of one mission (the question it asked), in the mission's private folder. */
export const LLM_PLANNER_STATE_FILE = "state/llm_planner.json";
/**
 * The families the earlier, live-proven company and people path plans (finders of e-mails and phones, verification, decision makers): a request the model reads as one of them goes there.
 * Everything else the catalog collects (every social platform, forums, video sites, maps, reviews, news, the web catalog …) is planned here.
 */
export const B2B_PLATFORMS: ReadonlySet<string> = new Set(["companies", "people"]);
/** Company and people research goes on to its own path: a step on a B2B platform key OR a step whose tool is a people-of-company capability (the catalog files those under «linkedin» too). */
export const handsOverToB2B = (u: { steps: ReadonlyArray<{ platform: string; capability?: string | null }>; people_of_companies?: { asked: boolean } | null }, catalogHasPeople = false): boolean =>
  u.steps.some((s) => B2B_PLATFORMS.has(s.platform) || isPeopleOfCompanyStep(s)) || (catalogHasPeople && u.people_of_companies?.asked === true);
/** Whether the planner plans what the model understood: not a company-and-people request, and not a request whose required answer says the people of the companies were asked while this catalog can give them (DT-20261118-08: code acts on the answer even when the model wrote no people step). */
export function acceptOf(catalog: TregCatalog, access: AccountAccess | null): (u: Understanding) => boolean {
  const catalogHasPeople = peopleOfCompanyCapabilitiesOf(catalog, access).length > 0;
  return (u) => !handsOverToB2B(u, catalogHasPeople);
}

interface PlannerState {
  /** `count`: code's own company-count question (NEXT5): its answer is an explicit confirmation of the count */
  asked: Array<{ question_ar: string; answer: string | null; scout?: boolean; count?: boolean }>;
  scoutSnapshot?: PriorScoutStepSnapshot[];
  /** D-0308 R1: the held values offered with the last funded card or short-result question (released only by the exact option answer). */
  fundedOffer?: FundedOffer;
}

export async function readPlannerState(store: AgentStore, missionId: string): Promise<PlannerState> {
  try {
    const text = await store.getFile(missionId, LLM_PLANNER_STATE_FILE);
    const v = text ? (JSON.parse(text) as { asked?: unknown; scoutSnapshot?: unknown; fundedOffer?: unknown }) : null;
    const asked = Array.isArray(v?.asked) ? (v!.asked as Array<{ question_ar?: unknown; answer?: unknown; scout?: unknown }>).filter((a) => typeof a?.question_ar === "string").map((a) => ({ question_ar: String(a.question_ar), answer: typeof a.answer === "string" ? a.answer : null, ...(a.scout === true ? { scout: true as const } : {}), ...((a as { count?: unknown }).count === true ? { count: true as const } : {}) })) : [];
    const scoutSnapshot = Array.isArray(v?.scoutSnapshot) ? (v!.scoutSnapshot as PriorScoutStepSnapshot[]) : undefined;
    const offer = v?.fundedOffer as FundedOffer | undefined;
    const fundedOffer = offer && typeof offer.label === "string" && offer.held && typeof offer.held === "object" && offer.digest === fundedOfferDigest(offer.held) ? offer : undefined;
    return { asked, ...(scoutSnapshot ? { scoutSnapshot } : {}), ...(fundedOffer ? { fundedOffer } : {}) };
  } catch { return { asked: [] }; }
}
export async function writePlannerState(store: AgentStore, missionId: string, state: PlannerState): Promise<void> {
  try { await store.putFile(missionId, LLM_PLANNER_STATE_FILE, JSON.stringify(state), "application/json"); } catch { /* the next run asks again at worst */ }
}

/** The most questions the planner may ask for one mission before it plans with what it has. */
export const MAX_PLANNER_QUESTIONS = 2;
/** The most times one mission may stop to tell the customer what the real search found and ask what to do (take it, or widen). */
export const MAX_SCOUT_QUESTIONS = 2;
/** Samples of one source the planner's gateway allows (the default is 2): measuring what a source holds reads a few pages, and the planning runs again after the customer answers. The planning budget cap still bounds the spend. */
export const LLM_PLANNER_MAX_SAMPLES_PER_SOURCE = 12;

export interface RunLlmPlanningInput {
  mission: MissionRecord;
  store: AgentStore;
  gateway: Gateway;
  /** The direct web tools (Firecrawl, Context.dev) of this planning, and which of them the worker holds a key for. Absent: only the catalog's tools are offered. */
  web?: Pick<WebGateway, "parsePage" | "webSearch" | "webScrape" | "peopleSearch">;
  createWebForUnderstanding?: (u: Understanding) => RunLlmPlanningInput["web"];
  webAvailable?: { firecrawl?: boolean; contextdev?: boolean };
  catalog: TregCatalog;
  access: AccountAccess | null;
  model: PlannerModel;
  words: StoredCustomerWords | null;
  /** NEXT5 (D-0419): every answer of this mission, oldest first (recordMissionAnswer) */
  answers?: string[];
  pricingSettings?: unknown;
  availablePoints?: () => Promise<number | null>;
  fundedCaller?: (scope: FundedSchedule) => ReturnType<Gateway["fundedCaller"]>;
  now: number;
  log?: (line: string) => void;
}

/** Plans one mission with the model. The caller stores the result (plan card, question, or the honest end). */
export async function runLlmPlanning(input: RunLlmPlanningInput): Promise<LlmPlanResult & { asked: number }> {
  const { mission, store } = input;
  const state = await readPlannerState(store, mission.id);
  // the customer's answer to the planner's last question is kept with it (a later run reads every question and answer)
  const last = state.asked[state.asked.length - 1];
  const answer = typeof mission.answer_text === "string" && mission.answer_text.trim() !== "" ? mission.answer_text.trim() : null;
  const words = input.words && input.words.current.length > 0 ? input.words.current : [mission.request_text];
  // NEXT5 (P0-1): only the ORIGINAL words prove a count; the rewrite fallback above stays the model's context
  const proofWords = input.words && input.words.current.length > 0 ? input.words.current : null;
  // NEXT5 (P0-1, R1): the conditions stored by an earlier run feed the count proof before routing (a company_size counts as a size whether or not its quote is known); an unreadable file = a size may exist
  let sizeConditions: Array<{ key: string; said?: string }> = [];
  let sizeUnknown = false;
  try {
    const text = await store.getFile(mission.id, REQUESTED_CONDITIONS_PATH);
    if (text) {
      const v = JSON.parse(text) as { conditions?: unknown } | null;
      if (!v || !Array.isArray(v.conditions)) sizeUnknown = true;
      else sizeConditions = (v.conditions as Array<{ key?: unknown; said?: unknown }>).filter((c) => c !== null && typeof c === "object" && typeof c.key === "string").map((c) => ({ key: String(c.key), ...(typeof c.said === "string" ? { said: c.said } : {}) }));
    }
  } catch { sizeUnknown = true; }
  // Amendment A2: PriorScoutStepSnapshot is used ONLY when the customer's reply answers the LAST scout question of this same mission, and only once.
  // Clear it immediately after use, and when the customer sends a new or changed request instead of answering.
  // A turn answers the last scout question when: the last asked is scout, it was unanswered, and this turn carries the customer's answer (mission.answer_text).
  // Do NOT compare request text at all (remove requestText equality condition).
  const answeredLastScoutThisTurn = Boolean(
    last
    && last.scout === true
    && last.answer === null
    && answer !== null
    && state.scoutSnapshot
    && state.scoutSnapshot.length > 0
  );
  const priorScoutForTurn = answeredLastScoutThisTurn ? state.scoutSnapshot : undefined;
  let stateDirty = false;
  if (last && last.answer === null && answer) {
    last.answer = answer;
    stateDirty = true;
  }
  if (state.scoutSnapshot !== undefined) {
    delete state.scoutSnapshot;
    stateDirty = true;
  }
  if (stateDirty) {
    await writePlannerState(store, mission.id, state);
  }
  const qa = state.asked.filter((a) => a.answer !== null);
  let web = input.web;
  const schemas = new Map<string, Promise<GatewayCallResult>>();
  const fundedProbe = input.fundedCaller && ((scope: FundedSchedule, endpointId: string, params: Record<string, unknown>) => {
    const manifest = getValidatedAdditions();
    if (manifest.byId.get(endpointId)?.contract.role !== "schema") {
      return probeAny(input, undefined, endpointId, params, input.fundedCaller!(scope));
    }
    const key = `${manifest.version}:${endpointId}`;
    const known = schemas.get(key);
    if (known) return known;
    const loading = probeAny(input, undefined, endpointId, params, input.fundedCaller!(scope));
    schemas.set(key, loading);
    return loading;
  });
  const result = await planWithLlm(
    {
      words,
      earlier: input.words?.earlier ?? [],
      request: mission.request_text,
      question: qa.length > 0 ? qa.map((a) => a.question_ar).join(" | ") : null,
      answer: qa.length > 0 ? qa.map((a) => a.answer).join(" | ") : answer,
      exchanges: qa.map((a) => ({ question: a.question_ar, answer: String(a.answer) })),
      proofWords,
      sizeConditions,
      ...(sizeUnknown ? { sizeUnknown: true } : {}),
      confirmedAnswers: qa.filter((a) => a.count === true).map((a) => String(a.answer)),
      ...(input.answers && input.answers.length > 0 ? { answers: input.answers } : {}),
      scoutAllowed: state.asked.filter((a) => a.scout).length < MAX_SCOUT_QUESTIONS,
      ...(priorScoutForTurn ? { priorScout: priorScoutForTurn } : {}),
      ...(state.fundedOffer ? { fundedOffer: state.fundedOffer } : {}),
    },
    {
      model: input.model,
      catalog: input.catalog,
      access: input.access,
      probe: (endpointId, params) => probeAny(input, web, endpointId, params),
      ...((input.web || input.createWebForUnderstanding) && input.webAvailable ? { webTools: directWebEndpoints(input.webAvailable), parserTools: directParserEndpoints(input.webAvailable) } : {}),
      ...(input.createWebForUnderstanding ? {
        onUnderstanding: (u: Understanding) => { web = input.createWebForUnderstanding!(u); },
      } : {}),
      readPage: async (callId) => { const raw = await store.getFile(mission.id, RAW_PATH(callId)); if (raw === null) return null; try { return JSON.parse(raw) as unknown; } catch { return null; } },
      pricingSettings: input.pricingSettings,
      availablePoints: input.availablePoints,
      ...(fundedProbe ? { fundedProbe } : {}),
      today: cairoDayOf(input.now),
      onProgress: async (lineAr) => { await store.addEvent(mission.id, { kind: "progress", message_ar: lineAr }); },
      accept: acceptOf(input.catalog, input.access),
      ...(input.log ? { log: input.log } : {}),
    },
  );
  // a request that did not enter the funded route while reviewed paid rows are active says why (admin only: the event carries an internal count key, never customer text)
  if (result.kind === "cannot" && result.fundedSkip && getValidatedAdditions().byId.size > 0) {
    input.log?.(`llm_planner_funded_skip ${mission.id} reason=${result.fundedSkip}`);
    await store.addEvent(mission.id, { kind: "call", message_ar: "قياس داخلي: الطلب لم يدخل مسار الشركات المدفوع.", counts: { adm_flag: 0, funded_skip: 1, [`skip_${result.fundedSkip}`]: 1 } }).catch(() => undefined);
  }
  // D-0308 R1: the offer of THIS result replaces the last one (any change of the offered set is a new offer); no offer: none is kept
  const offer = result.kind === "plan" || result.kind === "question" ? result.fundedOffer : undefined;
  if (offer || state.fundedOffer) {
    if (offer) state.fundedOffer = offer; else delete state.fundedOffer;
    if (result.kind !== "question") await writePlannerState(store, mission.id, state);
  }
  // D-0304 C: the conditions the funded tool choice mapped before it handed over, for the old path's closed question
  if ((result.kind === "cannot" || result.kind === "question") && result.requestedConditions && result.requestedConditions.length > 0) {
    await store.putFile(mission.id, REQUESTED_CONDITIONS_PATH, JSON.stringify({ conditions: result.requestedConditions }), "application/json").catch(() => undefined);
  }
  if (result.kind === "question") {
    // a question beyond the limit is not asked: the planner is told to plan with sensible assumptions (one more understanding call)
    if (!result.scout && state.asked.filter((a) => !a.scout).length >= MAX_PLANNER_QUESTIONS) return { kind: "cannot", reason_ar: "", understanding: result.understanding, costUsd: result.costUsd, detail: "too_many_questions", asked: state.asked.length };
    state.asked.push({ question_ar: result.question_ar, answer: null, ...(result.scout ? { scout: true as const } : {}), ...(result.understanding.company_count_question === true ? { count: true as const } : {}) });
    if (result.scout && result.scoutSnapshot && result.scoutSnapshot.length > 0) {
      state.scoutSnapshot = result.scoutSnapshot;
    }
    await writePlannerState(store, mission.id, state);
  }
  return { ...result, asked: state.asked.length };
}

/** True when the model read the request as company or people research, which the earlier live-proven path plans (no paid call was made for it here). */
export const handedOver = (r: LlmPlanResult): boolean => r.kind === "cannot" && r.detail === "handed_over";

/** Direct web and catalog probes use their respective gateways and return the same answer shape. */
async function probeAny(input: RunLlmPlanningInput, web: RunLlmPlanningInput["web"], endpointId: string, params: Record<string, unknown>, funded?: ReturnType<Gateway["fundedCaller"]>): Promise<GatewayCallResult> {
  if (funded) return funded({ endpoint_id: endpointId, params });
  const req = webRequestOf(endpointId, params);
  if (req && input.createWebForUnderstanding && !web) throw new Error("Web planning budget was not initialized");
  if (req && web) {
    const w = await web[req.method]({ ...req.args, why: "llm planner probe" } as never);
    if (w.ok) return { ok: true, call_id: w.call_id, http_status: 200, rows_in_page: w.rows_in_page, has_more: false, next_cursor: null, shape: w.shape, first_rows: w.first_rows, warnings: [], saved: w.saved } as unknown as GatewayCallResult;
    if ("refused" in w) return { ok: false, call_id: w.call_id, refused: w.refused as never, message: w.message };
    return { ok: false, call_id: w.call_id, failed: true, http_status: 0, message: w.message };
  }
  return callTregWithAsync(
    { catalog: input.catalog, store: input.store, missionId: input.mission.id },
    (id, p) => input.gateway.tregCall({ endpoint_id: id, params: p, purpose: "planning sample", why: "llm planner probe" }),
    endpointId,
    params
  );
}

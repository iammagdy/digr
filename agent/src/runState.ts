import { AGENT_RUN_STATE_FILE } from "../../src/lib/agentMission/constants";
import type { Occurrence } from "../../src/lib/agentMission/foundation/occurrence";
import type { Choices, PendingChoice } from "../../src/lib/agentMission/foundation/countChoice";
import { instagramAccountOf } from "../../src/lib/agentMission/foundation/instagramAccount";
import { sourceIdOf } from "../../src/lib/agentMission/foundation/sourceScope";
import { rawStoreOf } from "./rawStore";
import type { AgentStore } from "./types";

/**
 * WHAT A MISSION REMEMBERS ABOUT ITS OWN RUNS: how many times each phase started and how many times it was put back in the queue, by cause. One small JSON file in the mission's own folder of the bucket
 * (application/json is one of the three types the bucket accepts), with an in-process copy beside it: this note is NEVER critical, so a failed read or write falls back to the copy and never breaks the mission.
 * The counters are what stops a mission that keeps failing (or keeps killing its worker) from looping for ever.
 */
export interface RunState { planningStarts: number; executionStarts: number; memoryRequeues: number; errorRequeues: number; /** Put back in the queue because the platform restarted the worker (a deploy): counted apart, with its own limit. */ restartRequeues: number; /** Decision 7 (a recurring event): the occurrence the customer chose, kept because the answer of a later question replaces `answer_text`. */ occurrence?: Occurrence; /** Round 14, Part B: the count, the comments per parent and the budget the customer chose, kept because each answer replaces `answer_text`; the question that waits for an answer; and how many question cards this request has had (at most three). */ choices?: Choices; pending?: PendingChoice; questionsAsked?: number; /** Round 25: the platform the customer chose at «من أنهي منصة؟» (kept because the answer of a later question, the count, replaces `answer_text`), and how many platform and clarifying cards were asked. */ platformAnswer?: string; platformAsked?: number; clarifyAsked?: number; /** STAGE 2 S5 (DIGER_STAGE2_QUESTION_CARDS): the topic-relation card waits for its answer, and the relation the customer chose (kept: a later answer replaces `answer_text`). Never written while the flag is off. */ stage2Pending?: "topic_relation"; topicRelation?: "about" | "made_with"; /** UNIFIED CAPABILITY DISCOVERY (capability_discovery_v1): the reduced scope (a step no capability serves) was asked, or the customer accepted it. Never written while the switch is off. */ capabilityScope?: "asked" | "accepted"; /** DT-20261205-mixed-items AMEND-1 (N1): the closed question for a plan that covers only some items was asked (its plan kept in state/items-scope.json), or answered. */ itemsScope?: "asked" | "answered"; /** DT-20261119-10b: saved-evidence company/people recovery asked its ONE clarifying question across worker resumes. */ peopleRecoveryAsked?: boolean }
const EMPTY: RunState = { planningStarts: 0, executionStarts: 0, memoryRequeues: 0, errorRequeues: 0, restartRequeues: 0 };

/** One copy per store (a store is one database; the copies of one never leak into another, and proxies over the same raw store share one key). */
const copiesOf = new WeakMap<AgentStore, Map<string, RunState>>();
const copies = (store: AgentStore): Map<string, RunState> => { const key = rawStoreOf(store); let m = copiesOf.get(key); if (!m) { m = new Map(); copiesOf.set(key, m); } return m; };
const clean = (v: unknown): RunState => {
  const o = v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  const n = (x: unknown) => (typeof x === "number" && Number.isFinite(x) && x >= 0 ? Math.floor(x) : 0);
  const occ = o.occurrence as { kind?: unknown; year?: unknown } | undefined;
  const occurrence: Occurrence | undefined = occ && (occ.kind === "latest" || occ.kind === "all") ? { kind: occ.kind } : occ && occ.kind === "year" && typeof occ.year === "number" && Number.isInteger(occ.year) ? { kind: "year", year: occ.year } : undefined;
  const c = (o.choices && typeof o.choices === "object" ? o.choices : {}) as Record<string, unknown>;
  const choices: Choices = { ...(typeof c.count === "number" && Number.isInteger(c.count) && c.count > 0 ? { count: c.count } : {}), ...(c.perParent === "all" || (typeof c.perParent === "number" && Number.isInteger(c.perParent) && c.perParent > 0) ? { perParent: c.perParent as number | "all" } : {}), ...(typeof c.budget === "number" && Number.isInteger(c.budget) && c.budget > 0 ? { budget: c.budget } : {}), ...(typeof c.instagramAccount === "string" && instagramAccountOf(c.instagramAccount) === c.instagramAccount ? { instagramAccount: c.instagramAccount } : {}), ...(c.instagramAccountDeclined === true ? { instagramAccountDeclined: true } : {}), ...(typeof c.youtubeChannel === "string" && c.youtubeChannel.trim() !== "" && c.youtubeChannel.length <= 120 ? { youtubeChannel: c.youtubeChannel.trim() } : {}), ...(c.youtubeChannelDeclined === true ? { youtubeChannelDeclined: true } : {}), ...(typeof c.conditionsAnswer === "string" && c.conditionsAnswer.trim() !== "" ? { conditionsAnswer: c.conditionsAnswer.trim().slice(0, 400) } : {}), ...(typeof c.sourceId === "string" && sourceIdOf(c.sourceId) !== null ? { sourceId: sourceIdOf(c.sourceId)! } : {}), ...(c.sourceWiden === true ? { sourceWiden: true } : {}), ...(typeof c.sourceName === "string" && c.sourceName.trim() !== "" && c.sourceName.length <= 120 ? { sourceName: c.sourceName.trim() } : {}), ...(c.sourceDeclined === true ? { sourceDeclined: true } : {}) };
  const pending = o.pending === "count" || o.pending === "budget" || o.pending === "per_parent" || o.pending === "instagram_account" || o.pending === "youtube_channel" || o.pending === "conditions" || o.pending === "source_id" ? o.pending : undefined;
  const platformAnswer = typeof o.platformAnswer === "string" && o.platformAnswer.trim() !== "" && o.platformAnswer.length <= 40 ? o.platformAnswer.trim() : undefined;
  const stage2Pending = o.stage2Pending === "topic_relation" ? o.stage2Pending : undefined;
  const topicRelation = o.topicRelation === "about" || o.topicRelation === "made_with" ? o.topicRelation : undefined;
  const capabilityScope = o.capabilityScope === "asked" || o.capabilityScope === "accepted" ? o.capabilityScope : undefined;
  const itemsScope = o.itemsScope === "asked" || o.itemsScope === "answered" ? o.itemsScope : undefined;
  return { planningStarts: n(o.planningStarts), executionStarts: n(o.executionStarts), memoryRequeues: n(o.memoryRequeues), errorRequeues: n(o.errorRequeues), restartRequeues: n(o.restartRequeues), ...(occurrence ? { occurrence } : {}), ...(Object.keys(choices).length > 0 ? { choices } : {}), ...(pending ? { pending } : {}), ...(stage2Pending ? { stage2Pending } : {}), ...(topicRelation ? { topicRelation } : {}), ...(n(o.questionsAsked) > 0 ? { questionsAsked: n(o.questionsAsked) } : {}), ...(platformAnswer ? { platformAnswer } : {}), ...(n(o.platformAsked) > 0 ? { platformAsked: n(o.platformAsked) } : {}), ...(n(o.clarifyAsked) > 0 ? { clarifyAsked: n(o.clarifyAsked) } : {}), ...(capabilityScope ? { capabilityScope } : {}), ...(itemsScope ? { itemsScope } : {}), ...(o.peopleRecoveryAsked === true ? { peopleRecoveryAsked: true } : {}) };
};

export async function readRunState(store: AgentStore, missionId: string): Promise<RunState> {
  let stored: RunState | null = null;
  try {
    const text = await store.getFile(missionId, AGENT_RUN_STATE_FILE);
    if (text) stored = clean(JSON.parse(text));
  } catch { /* a missing or broken note is read as the in-process copy */ }
  const copy = copies(store).get(missionId);
  // the larger of the two (the file survives a restart, the copy survives a failed write)
  if (!stored) return copy ? { ...copy } : { ...EMPTY };
  if (!copy) return stored;
  return { planningStarts: Math.max(stored.planningStarts, copy.planningStarts), executionStarts: Math.max(stored.executionStarts, copy.executionStarts), memoryRequeues: Math.max(stored.memoryRequeues, copy.memoryRequeues), errorRequeues: Math.max(stored.errorRequeues, copy.errorRequeues), restartRequeues: Math.max(stored.restartRequeues, copy.restartRequeues), ...((copy.occurrence ?? stored.occurrence) ? { occurrence: (copy.occurrence ?? stored.occurrence)! } : {}), ...((copy.choices ?? stored.choices) ? { choices: { ...(stored.choices ?? {}), ...(copy.choices ?? {}) } } : {}), ...((copy.pending ?? stored.pending) ? { pending: (copy.pending ?? stored.pending)! } : {}), ...((copy.stage2Pending ?? stored.stage2Pending) ? { stage2Pending: (copy.stage2Pending ?? stored.stage2Pending)! } : {}), ...((copy.topicRelation ?? stored.topicRelation) ? { topicRelation: (copy.topicRelation ?? stored.topicRelation)! } : {}), ...(Math.max(stored.questionsAsked ?? 0, copy.questionsAsked ?? 0) > 0 ? { questionsAsked: Math.max(stored.questionsAsked ?? 0, copy.questionsAsked ?? 0) } : {}), ...((copy.platformAnswer ?? stored.platformAnswer) ? { platformAnswer: (copy.platformAnswer ?? stored.platformAnswer)! } : {}), ...(Math.max(stored.platformAsked ?? 0, copy.platformAsked ?? 0) > 0 ? { platformAsked: Math.max(stored.platformAsked ?? 0, copy.platformAsked ?? 0) } : {}), ...(Math.max(stored.clarifyAsked ?? 0, copy.clarifyAsked ?? 0) > 0 ? { clarifyAsked: Math.max(stored.clarifyAsked ?? 0, copy.clarifyAsked ?? 0) } : {}), ...((stored.capabilityScope === "accepted" || copy.capabilityScope === "accepted") ? { capabilityScope: "accepted" as const } : (copy.capabilityScope ?? stored.capabilityScope) ? { capabilityScope: (copy.capabilityScope ?? stored.capabilityScope)! } : {}), ...((stored.itemsScope === "answered" || copy.itemsScope === "answered") ? { itemsScope: "answered" as const } : (copy.itemsScope ?? stored.itemsScope) ? { itemsScope: (copy.itemsScope ?? stored.itemsScope)! } : {}), ...((stored.peopleRecoveryAsked === true || copy.peopleRecoveryAsked === true) ? { peopleRecoveryAsked: true } : {}) };
}

/** Applies `change` to the note and saves it; returns the new state. Never throws. */
export async function updateRunState(store: AgentStore, missionId: string, change: (s: RunState) => RunState, log?: (line: string) => void): Promise<RunState> {
  const next = clean(change(await readRunState(store, missionId)));
  copies(store).set(missionId, next);
  try { await store.putFile(missionId, AGENT_RUN_STATE_FILE, JSON.stringify(next), "application/json"); } catch (e) { log?.(`run_state_not_saved ${missionId} ${String((e as Error)?.message ?? e).slice(0, 120)}`); }
  return next;
}


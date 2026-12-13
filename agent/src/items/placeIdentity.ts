import { classOfField } from "../../../src/lib/agentMission/fields";
import type { PricedPlan } from "../../../src/lib/agentMission/plan";
import { normalizeArabic } from "../../../src/lib/arabicNormalize";
import { normalizePhone } from "../../../src/lib/multiProvider/policy";
import { loadTregCatalog } from "../../../src/lib/treg/catalog";
import { isPlaceListStage } from "../llmPlanner/placeColumns";

/**
 * DT-20261213-dup-place (D-0586/D-0587/D-0589): ONE BUSINESS LISTED TWICE ON A LIST OF PLACES (two listings of a maps search, each with its own listing id, that share one call-centre number) is delivered and charged once.
 *
 * The rule, and nothing else (no word, category, chain or provider list):
 *  - the stage is a list of places by the EXISTING place classifier (`isPlaceListStage`), read on the plan's own stored data (endpoint, catalog capability, columns, sample rows): every other stage is untouched;
 *  - two rows are one business when they carry the SAME FULL international phone number (`+` and every digit; a local or unreadable number is no identity: never merged) AND the words of one name are all in the other;
 *  - GUARD (C1): the compiled LLM step of THIS stage (and only it) says what the customer asked for. The pair is kept as two rows when the smaller name is inside the step's topic or one of its own search phrases, or when the
 *    business the step names (its source) is inside both names (the customer asked for the branches of that business). No compiled step for the stage: no evidence, nothing is merged (doubt = keep both).
 */

type Stage = PricedPlan["stages"][number];
type Row = Record<string, unknown>;
type LlmStep = NonNullable<NonNullable<PricedPlan["compiled"]>["llm"]>["steps"][number];

const firstFilled = (rows: ReadonlyArray<Row> | undefined, key: string): unknown =>
  (rows ?? []).map((r) => r?.[key]).find((v) => v !== null && v !== undefined && String(v).trim() !== "");

/** The words of a text as every reader compares them: the full Arabic fold, every character that is not a letter or a digit a blank. */
export function wordsOf(value: unknown): Set<string> {
  return new Set(normalizeArabic(String(value ?? "")).replace(/[^\p{L}\p{N}]+/gu, " ").split(" ").filter(Boolean));
}

const within = (small: ReadonlySet<string>, big: ReadonlySet<string>): boolean => {
  for (const w of small) if (!big.has(w)) return false;
  return true;
};

/** The phone column of a stage: the first column whose stored sample value reads as a phone by its field and value (fields.ts), never by a header word. */
export function phoneKeyOf(stage: Pick<Stage, "columns" | "sample_rows">): string | null {
  for (const c of stage.columns) if (classOfField(c.key, firstFilled(stage.sample_rows, c.key)) === "phone") return c.key;
  return null;
}

/** POSITIVE SELECTOR: a delivered top-level stage that the existing place classifier calls a list of places, with a phone column. The same answer at ingest and at delivery (it reads only the stored plan). */
export function isPlaceIdentityStage(stage: Stage): boolean {
  if (stage.parent_key !== null || stage.deliver !== true || !stage.endpoint_id) return false;
  if (phoneKeyOf(stage) === null) return false;
  const capability = loadTregCatalog().byId.get(stage.endpoint_id)?.capability ?? null;
  return isPlaceListStage({
    endpointId: stage.endpoint_id,
    capability,
    columns: stage.columns,
    classOfKey: (k) => classOfField(k, firstFilled(stage.sample_rows, k)),
    textSamples: (stage.sample_rows ?? []).map((r) => String(r?.text ?? "")),
  });
}

export interface PlaceIdentity { phone: string; core: ReadonlySet<string> }

/** A row's identity: its full international phone and the words of its name. Null (never merged) without both. */
export function placeIdentityOf(row: Row, stage: Pick<Stage, "columns" | "sample_rows">): PlaceIdentity | null {
  const key = phoneKeyOf(stage);
  if (!key) return null;
  const phone = normalizePhone(String(row[key] ?? ""));
  if (!phone || !phone.startsWith("+")) return null;
  const core = wordsOf(row.text);
  return core.size > 0 ? { phone, core } : null;
}

export interface PlaceGuard {
  /** The step's topic and its own search phrases: a name inside one of them was asked for by name. */
  phrases: ReadonlyArray<ReadonlySet<string>>;
  /** The business the step names (its source, when it is not a link): its branches are what the customer asked for. */
  entities: ReadonlyArray<ReadonlySet<string>>;
}

/** The compiled LLM step of THIS stage (C1): never another root's step, never the global understanding. */
export function llmStepOf(plan: Pick<PricedPlan, "compiled">, stageKey: string): LlmStep | null {
  const steps = plan.compiled?.llm?.steps;
  if (!Array.isArray(steps)) return null;
  return steps.find((s) => s && s.key === stageKey) ?? null;
}

/** The guard of one stage, from its own compiled step. Null when the plan holds no such step: then nothing is merged. */
export function placeGuardOf(plan: Pick<PricedPlan, "compiled">, stageKey: string): PlaceGuard | null {
  const step = llmStepOf(plan, stageKey);
  if (!step) return null;
  const phrases = [step.topic, ...(Array.isArray(step.terms) ? step.terms : [])].map(wordsOf).filter((w) => w.size > 0);
  const named = step.source && step.source.kind !== "url" && !/^https?:\/\//i.test(String(step.source.value ?? "").trim()) ? wordsOf(step.source.value) : new Set<string>();
  return { phrases, entities: named.size > 0 ? [named] : [] };
}

/** THE ACCEPTED PLACES OF ONE STAGE: only rows that were finally accepted are added, so a rejected listing never hides a later valid one. */
export class AcceptedPlaces {
  private readonly byPhone = new Map<string, PlaceIdentity[]>();
  constructor(private readonly guard: PlaceGuard) {}
  add(id: PlaceIdentity): void {
    const list = this.byPhone.get(id.phone) ?? [];
    list.push(id);
    this.byPhone.set(id.phone, list);
  }
  /** The same business as a place accepted before (same full phone, one name inside the other) and nothing of this stage's step asks for both. */
  isDuplicate(id: PlaceIdentity): boolean {
    for (const e of this.byPhone.get(id.phone) ?? []) {
      const [small, big] = e.core.size <= id.core.size ? [e.core, id.core] : [id.core, e.core];
      if (small.size === 0 || !within(small, big)) continue;
      if (this.guard.phrases.some((p) => within(small, p))) continue;
      if (this.guard.entities.some((n) => within(n, e.core) && within(n, id.core))) continue;
      return true;
    }
    return false;
  }
}

/** The index of a stage, or null when the rule does not apply (not a list of places, or no evidence of what the stage asked for). */
export function placeIndexOf(plan: PricedPlan, stage: Stage): AcceptedPlaces | null {
  if (!isPlaceIdentityStage(stage)) return null;
  const guard = placeGuardOf(plan, stage.key);
  return guard ? new AcceptedPlaces(guard) : null;
}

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
 *  - GUARD (C1, Gate 2 r1 P0): the compiled LLM step of THIS stage (and only it) says what the customer asked for: its topic, its own search phrases and the business it names (its source, when not a link). The pair is
 *    merged ONLY when that evidence is present and clearly does not name the shared business: no word of the shared name (the smaller one, all of whose words are in the other) is a word of the evidence. A chain named
 *    anywhere in the step (topic only, source null, both names with a category word) keeps its branches. No compiled step, or a step with no readable topic, phrase or source: no evidence, nothing is merged (doubt = keep).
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
  /** The words of the step's topic and of its own search phrases (what the customer asked for, as the model wrote it). */
  asked: ReadonlySet<string>;
  /** The words of the business the step names (its source, when it is not a link). */
  named: ReadonlySet<string>;
}

/** The compiled LLM step of THIS stage (C1): never another root's step, never the global understanding. */
export function llmStepOf(plan: Pick<PricedPlan, "compiled">, stageKey: string): LlmStep | null {
  const steps = plan.compiled?.llm?.steps;
  if (!Array.isArray(steps)) return null;
  return steps.find((s) => s && s.key === stageKey) ?? null;
}

const textOf = (v: unknown): string => (typeof v === "string" ? v : "");

/** The guard of one stage, from its own compiled step. Null (nothing is merged) when the plan holds no such step or the step has no readable topic, search phrase or named business. */
export function placeGuardOf(plan: Pick<PricedPlan, "compiled">, stageKey: string): PlaceGuard | null {
  const step = llmStepOf(plan, stageKey);
  if (!step) return null;
  const asked = new Set([textOf(step.topic), ...(Array.isArray(step.terms) ? step.terms.map(textOf) : [])].flatMap((t) => [...wordsOf(t)]));
  const source = step.source && typeof step.source === "object" && step.source.kind !== "url" ? textOf(step.source.value).trim() : "";
  const named = source && !/^https?:\/\//i.test(source) ? wordsOf(source) : new Set<string>();
  return asked.size > 0 || named.size > 0 ? { asked, named } : null;
}

const shares = (a: ReadonlySet<string>, b: ReadonlySet<string>): boolean => {
  for (const w of a) if (b.has(w)) return true;
  return false;
};

/** THE ACCEPTED PLACES OF ONE STAGE: only rows that were finally accepted are added, so a rejected listing never hides a later valid one. */
export class AcceptedPlaces {
  private readonly byPhone = new Map<string, PlaceIdentity[]>();
  constructor(private readonly guard: PlaceGuard) {}
  add(id: PlaceIdentity): void {
    const list = this.byPhone.get(id.phone) ?? [];
    list.push(id);
    this.byPhone.set(id.phone, list);
  }
  /** The same business as a place accepted before (same full phone, one name inside the other) and this stage's step clearly does not name it (no word of the shared name in the step's evidence). */
  isDuplicate(id: PlaceIdentity): boolean {
    for (const e of this.byPhone.get(id.phone) ?? []) {
      const [small, big] = e.core.size <= id.core.size ? [e.core, id.core] : [id.core, e.core];
      if (small.size === 0 || !within(small, big)) continue;
      // the step names the shared business (or may): its branches are what was asked for, keep both
      if (shares(small, this.guard.asked) || shares(small, this.guard.named)) continue;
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

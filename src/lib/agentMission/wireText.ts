import { declaredConditionInputsOf, type ConditionInputs } from "../treg/catalog";
import type { AskedKind, SizeWireEntry } from "./sizeWire";

/**
 * MODEL-FACING WIRE TEXT (DT-20261202-size-next2, RC1 / A9). Every English string sent to the planning model about declared condition input paths,
 * wire send-backs, and per-call wire notes lives here. Pure catalog metadata only — never names providers or endpoints, never reads customer word lists.
 */
export interface WireConditionMiss {
  stage?: string;
  endpoint?: string;
  via?: string;
  kind: AskedKind;
  path: ReadonlyArray<string> | string;
  value_type: "string_list" | "string";
  reason: "missing" | "wrong_type";
  sentNear?: ReadonlyArray<string>;
}

const CONDITION_ORDER: readonly AskedKind[] = ["location", "industry", "city"];

export const INPUT_PATHS_GUIDANCE =
  "INPUT PATHS: for an id marked «send conditions at: …», put the customer's asked conditions at those exact declared paths using the required type; if size appears first, include that exact size wire as well.";

const joinPath = (path: ReadonlyArray<string> | string): string => (typeof path === "string" ? path : path.join("."));

const formatMiss = (m: WireConditionMiss, withStage: boolean): string => {
  const typeLabel = m.value_type === "string_list" ? "a list of strings" : "a string";
  const reasonText = m.reason === "wrong_type" ? "has the wrong type" : "is missing";
  const near = m.sentNear && m.sentNear.length > 0 ? ` (sent instead: ${m.sentNear.slice(0, 4).join(", ")})` : "";
  const prefix = withStage && m.stage && m.endpoint ? `stage «${m.stage}» ${m.endpoint}${m.via ? ` (${m.via})` : ""}: ` : "";
  return `${prefix}${m.kind} → ${joinPath(m.path)} (${typeLabel}) ${reasonText}${near}`;
};

/** Exact declared paths line for capability prompts and `catalog_search` hits; puts `sizeWire` first when present; null when nothing is declared. */
export function declaredInputsText(
  endpointId: string,
  sizeWire?: ReadonlyArray<SizeWireEntry> | null,
  inputsOf: (id: string) => ConditionInputs | null = declaredConditionInputsOf,
): string | null {
  const parts: string[] = [];
  if (sizeWire && sizeWire.length > 0) {
    parts.push(`size → ${sizeWire.map((w) => `${w.path.join(".")} = ${JSON.stringify(w.value)}`).join(", ")}`);
  }
  const ci = inputsOf(endpointId);
  if (ci) {
    for (const kind of CONDITION_ORDER) {
      const spec = ci[kind];
      if (!spec) continue;
      const typeLabel = spec.value_type === "string_list" ? "list of strings" : "string";
      parts.push(`${kind} → ${spec.path.join(".")} (${typeLabel})`);
    }
  }
  return parts.length > 0 ? parts.join("; ") : null;
}

/** Combined ONE-per-run send-back issue (`sizeIssue` + declared condition input misses); returns `sizeIssue` when there are no condition misses. */
export function wireIssueText(sizeIssue: string | null, misses: ReadonlyArray<WireConditionMiss>): string | null {
  if (misses.length === 0) return sizeIssue;
  const each = misses.map((m) => formatMiss(m, true)).join("; ");
  const condIssue = `the recipe misses declared condition input paths: ${each}. Set each declared path with the customer's own values, sample again, and propose again.`;
  return sizeIssue ? `${sizeIssue} Also: ${condIssue}` : condIssue;
}

/** Planning-time note attached to `treg_call` responses when a called endpoint misses declared condition paths; null when clean. */
export function wireNoteText(misses: ReadonlyArray<WireConditionMiss>): string | null {
  if (misses.length === 0) return null;
  const each = misses.map((m) => formatMiss(m, false)).join("; ");
  return `This call missed declared condition input paths: ${each}. Set each declared path with the customer's own values when proposing.`;
}

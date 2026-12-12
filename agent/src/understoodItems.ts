import { MAILBOX_LISTER_CAPABILITIES, isPeopleOfCompanyStep } from "../../src/lib/agentMission/childSources";
import { OBJECTIVE_OPERATIONS, type BriefObjective, type ObjectiveOperation } from "../../src/lib/agentMission/researchBrief";
import { operationOfCapability } from "../../src/lib/agentMission/capabilities/registry";
import { isOwnDataOf } from "../../src/lib/agentMission/capabilities/need";

/**
 * DT-20261205-mixed-items. THE ITEMS A REQUEST CARRIES, read from the planning model's STRUCTURED understanding only (its steps: platform, capability, parent, count): never from the customer's words, never from a list of words or
 * providers. A request with several items («٢٥ شركة و٥٠ خبر») is handed over to the company path as a whole; that path used to read it as the company item alone, so an answer to the COUNT question of the companies was taken as
 * «the customer chose companies only» and every other item was dropped without a word. Here each item stays its own chain of stages (a root step and what hangs under it), each with its own count; the count answer confirms only the
 * item it was asked about.
 *
 * Pure; never throws. A step the registry's capability rules map to no data operation becomes an `unsupported` objective (asked about before any plan, never dropped: capabilities/discover.ts).
 */
export interface UnderstoodStepLike {
  key: string;
  platform: string;
  capability: string;
  parent: string | null;
  deliver?: boolean;
  count?: { total: number | null; per_parent: number | null; all: boolean } | null;
}
export interface UnderstoodItemsInput { steps: ReadonlyArray<UnderstoodStepLike> }

const parentOf = (s: UnderstoodStepLike): string | null => (typeof s.parent === "string" && s.parent !== "" ? s.parent : null);
/** The data operation of a step (the registry's own capability rules), or null when none serves it. */
const operationOfStep = (s: UnderstoodStepLike): ObjectiveOperation | null => {
  const op = operationOfCapability(s.capability);
  return op !== null && (OBJECTIVE_OPERATIONS as readonly string[]).includes(op) && (op as string) !== "unsupported" ? (op as ObjectiveOperation) : null;
};
/** A step that belongs to the companies' own chain (the people of the companies, their public contacts): it is never an item of its own. */
const ofCompanyChain = (s: UnderstoodStepLike): boolean => isPeopleOfCompanyStep(s) || MAILBOX_LISTER_CAPABILITIES.has(s.capability) || operationOfStep(s) === "company.contacts";
const companyRootOf = (steps: ReadonlyArray<UnderstoodStepLike>): UnderstoodStepLike | undefined => steps.find((s) => parentOf(s) === null && operationOfStep(s) === "companies.discover");

/** The root steps that are items of their own (every root except the people and contacts of the companies). */
export function itemRootsOf(u: UnderstoodItemsInput | null | undefined): UnderstoodStepLike[] {
  const steps = u?.steps ?? [];
  const company = companyRootOf(steps);
  return steps.filter((s) => parentOf(s) === null && !(company && ofCompanyChain(s)));
}

/**
 * D-0550: THE STEPS THAT ARE ITEMS OF THEIR OWN, roots AND children. A child step is an item when its data is NOT its parent's own data, decided by data only: the step's `capability` (the catalog endpoints' `capability` field)
 * → the registry's operation (`operationOfCapability`) → `isOwnDataOf(child operation, parent operation)` (need.ts: the chain table: the people and contacts of the companies, the comments of posts, the reviews of places …). A child no
 * operation serves is an item too (no source serves it: disclosed, never dropped). A child of a parent no operation serves goes with its parent (as before). No step key, no word, no provider.
 */
export function itemStepsOf(u: UnderstoodItemsInput | null | undefined): UnderstoodStepLike[] {
  const steps = u?.steps ?? [];
  const company = companyRootOf(steps);
  const byKey = new Map(steps.map((s) => [s.key, s] as const));
  return steps.filter((s) => {
    if (company && s.key !== company.key && ofCompanyChain(s)) return false;
    const parentKey = parentOf(s);
    if (parentKey === null) return true;
    if (s.deliver === false) return false;
    const parent = byKey.get(parentKey);
    const parentOp = parent ? operationOfStep(parent) : null;
    if (parentOp === null) return false;
    const op = operationOfStep(s);
    return op === null || !isOwnDataOf(op, parentOp);
  });
}
/** D-0550: the keys of the child steps that are items of their own (`itemStepsOf` with a parent). */
export const childItemKeysOf = (u: UnderstoodItemsInput | null | undefined): Set<string> => new Set(itemStepsOf(u).filter((s) => parentOf(s) !== null).map((s) => s.key));

/** True when the understanding carries more than one item (companies + news, companies + reviews …). */
export const carriesSeveralItems = (u: UnderstoodItemsInput | null | undefined): boolean => itemStepsOf(u).length > 1;

/** True when some item is NOT a list of companies (the case in which «companies only» can never be what a count answer means). Unmapped steps count as other items. */
export const carriesOtherItems = (u: UnderstoodItemsInput | null | undefined): boolean => itemStepsOf(u).some((s) => operationOfStep(s) !== "companies.discover");

/**
 * Whether a plan with no stage under another may say «the request settled for the companies only» (tools.ts, the default unserved line): after an explicit companies-only choice, or an answer to a question with no people asked, and only
 * when the request carries no other item (such a line would contradict the card's own stages, or hide an item the plan left out).
 */
export const settledForCompaniesOnly = (a: { force: boolean; hasAnswer: boolean; isRecoveryRetry: boolean; understoodPeople: unknown; understanding: UnderstoodItemsInput | null | undefined }): boolean =>
  !carriesOtherItems(a.understanding) && (a.force || (a.hasAnswer && !a.isRecoveryRetry && !a.understoodPeople));

export interface UnderstoodObjectives {
  objectives: BriefObjective[];
  /** objective id → the count the understanding gives that item's own step (a positive integer, not «all»), for the items only (roots, and the child items of D-0550). */
  counts: Record<string, number>;
}

/**
 * Every step of the understanding as an objective of the registry's vocabulary, in the understanding's order: the parent is the step's own parent (a people or contacts step written with no parent hangs on the company item),
 * the platform is kept for social data only, and a step no operation serves is `unsupported` (its children go with it).
 */
export function objectivesOfUnderstanding(u: UnderstoodItemsInput, opts: { dropPeople?: boolean; addPeople?: boolean } = {}): UnderstoodObjectives {
  const steps = u.steps;
  const company = companyRootOf(steps);
  const out: BriefObjective[] = [];
  const counts: Record<string, number> = {};
  const childItems = childItemKeysOf(u);
  for (const s of steps) {
    const operation = operationOfStep(s);
    if (opts.dropPeople && operation === "people.discover") continue;
    const parent = parentOf(s) ?? (company && s.key !== company.key && ofCompanyChain(s) ? company.key : null);
    const social = operation !== null && operation.startsWith("social.");
    out.push({
      id: s.key,
      operation: operation ?? "unsupported",
      platform: social ? s.platform : null,
      parent,
      contacts: operation === "company.contacts" ? ["email"] : [],
      what: null,
    });
    const total = s.count && !s.count.all && typeof s.count.total === "number" && Number.isSafeInteger(s.count.total) && s.count.total > 0 ? s.count.total : null;
    if (parent === null && total !== null) counts[s.key] = total;
    // D-0550: a child item's own count: its total, else its per-parent number × its parent's count, else none (still an item, checked as «planned at all»)
    else if (parent !== null && childItems.has(s.key)) {
      const per = s.count && !s.count.all && typeof s.count.per_parent === "number" && Number.isSafeInteger(s.count.per_parent) && s.count.per_parent > 0 ? s.count.per_parent : null;
      const n = total ?? (per !== null && typeof counts[parent] === "number" ? per * counts[parent] : null);
      if (n !== null && Number.isSafeInteger(n)) counts[s.key] = n;
    }
  }
  if (opts.addPeople && company && !opts.dropPeople && !out.some((o) => o.operation === "people.discover")) {
    const at = out.findIndex((o) => o.id === company.key);
    out.splice(at + 1, 0, { id: "_people_of_companies", operation: "people.discover", platform: null, parent: company.key, contacts: [], what: null });
  }
  return { objectives: out, counts };
}

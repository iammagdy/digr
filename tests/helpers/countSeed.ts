import { LLM_PLANNER_STATE_FILE } from "../../agent/src/llmPlanner/run";
import { COMPANY_DISPLAY_NOUN, companiesAr, companyHitsIn, foldForCount, requestDigestOf, type CountProof } from "../../src/lib/agentMission/countEvidence";

/**
 * DT-20261205-size-one-pr (D-0468): a world whose subject is NOT the count starts from a count the customer already confirmed for this request (as a tap on our count question stores it),
 * so the company sends and the card of the path under test are allowed. Synthetic; written only to the test's memory store.
 */
/** `options.unscoped`: the confirmation as stored before the proof's scope existed (Gate 2 r2 P0-2: its scope is unknown). Otherwise a pair is «pair» and a companies-only proof is «companies» (our company question asked with the planner's structured «companies only»). */
export async function seedCountConfirmation(store: { putFile: (id: string, path: string, body: string, type: string) => Promise<unknown>; getFile?: (id: string, path: string) => Promise<string | null> }, missionId: string, requestText: string, proof: CountProof, options: { unscoped?: boolean } = {}): Promise<void> {
  const label = companiesAr(proof.companies, null);
  const prior = store.getFile ? await store.getFile(missionId, LLM_PLANNER_STATE_FILE).catch(() => null) : null;
  const state = prior ? JSON.parse(prior) as { asked?: unknown[] } : {};
  const entry = {
    question_ar: `يناسبك ${label}؟ لو عايز عدد تاني، اكتبه بالأرقام.`, answer: label,
    count: {
      kind: proof.per_company !== undefined ? "combined" : "company", question_ar: `يناسبك ${label}؟`, options_ar: [label], values: [{ companies: proof.companies, per_company: proof.per_company ?? null }],
      open: false, over_limit: false, person: proof.per_company !== undefined ? { singular: "شخص", plural: "أشخاص", forms: ["شخص", "أشخاص"] } : null, request_digest: requestDigestOf(requestText),
      ...(proof.per_company === undefined && !options.unscoped ? { scope: "companies" } : {}),
      confirmed: { companies: proof.companies, per_company: proof.per_company ?? null, ...(options.unscoped || proof.per_company !== undefined ? {} : { scope: "companies" }) },
    },
  };
  await store.putFile(missionId, LLM_PLANNER_STATE_FILE, JSON.stringify({ ...state, asked: [entry, ...((state.asked as unknown[]) ?? [])] }), "application/json");
}

/**
 * Test scaffolding only (never production): the count a world's own request states, for worlds whose subject is not the count. The companies: the one number written before «شركة/شركات»
 * (or the dual); the people per company: a number written right before «… من/في كل شركة». Null when the words give no companies count (the world then states its own proof).
 */
export function countProofFromWords(text: string): CountProof | null {
  const hits = [...new Set(companyHitsIn(text, COMPANY_DISPLAY_NOUN).map((h) => h.value))];
  const folded = foldForCount(text);
  const companies = hits.length >= 1 ? hits[0] : /(^|[^\p{L}])شركت(ين|ان)([^\p{L}]|$)/u.test(folded) ? 2 : null;
  if (companies === null) return null;
  const per = /(\d+)\s*[\p{L}ـ]*(?:\s+[\p{L}ـ]+){0,2}\s+(?:من|في|ف) كل شركه/u.exec(folded) ?? /(?:من|في) كل شركه\s+(\d+)/u.exec(folded);
  return { companies, ...(per ? { per_company: Number(per[1]) } : {}) };
}

/**
 * Test scaffolding only: the count a fixture world states, from its own words first, then from the fake model's understanding (the root step's total, the people step's per_parent or the
 * people ask's per_company). The people per company is added only when the world asks for people (2, the old default, when nothing states it). Null: the world states no companies count.
 */
export function countProofForWorld(text: string, understanding?: unknown): CountProof | null {
  const u = (understanding && typeof understanding === "object" ? understanding : {}) as { steps?: Array<{ key?: string; parent?: string | null; platform?: string; count?: { total?: number | null; per_parent?: number | null } }>; people_of_companies?: { asked?: boolean; per_company?: number | null }; companies_count?: number };
  const steps = Array.isArray(u.steps) ? u.steps : [];
  const root = steps.find((s) => !s.parent);
  const child = root ? steps.find((s) => s.parent && s.parent === root.key) : undefined;
  const words = countProofFromWords(text);
  const companies = words?.companies ?? (typeof u.companies_count === "number" && u.companies_count > 0 ? u.companies_count : null) ?? (root?.count?.total && root.count.total > 0 ? root.count.total : null);
  if (companies === null) return null;
  const peopleWanted = Boolean(child) || u.people_of_companies?.asked === true;
  if (!peopleWanted) return { companies };
  const per = words?.per_company ?? ((u.people_of_companies?.per_company ?? 0) > 0 ? u.people_of_companies!.per_company! : null) ?? ((child?.count?.per_parent ?? 0) > 0 ? child!.count!.per_parent! : null) ?? 2;
  return { companies, per_company: per };
}

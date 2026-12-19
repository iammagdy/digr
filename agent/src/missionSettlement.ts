import { createHash, randomUUID } from "node:crypto";
import { billedUnits, noBillableReasonAr, noBillableUnconfirmedReasonAr, peopleWithoutRequestedContact, type ContactKindAsked } from "../../src/lib/agentMission/billableRows";
import { AcceptedCompanies, storedCompanyEvidence } from "../../src/lib/agentMission/companyQuality";
import { isCompanyStage } from "../../src/lib/agentMission/entities";
import { missionFileTitleAr } from "../../src/lib/agentMission/fileNames";
import { samplePinOf } from "../../src/lib/agentMission/plan";
import { SAMPLE_PROOF_MAX_ROWS, sampleProofOf, type SampleProof } from "../../src/lib/agentMission/priorDelivery";
import { withPromiseCaps } from "../../src/lib/agentMission/repliesCard";
import { estimatedGroupKeys, stageCountsOf, stageUnitsOf } from "../../src/lib/agentMission/stageUnits";
import { planStageWeights, stageBillableOf, weightedChargeIsLower } from "../../src/lib/agentMission/stageWeights";
import { csvExportFromWorkbook } from "../../src/lib/server/csvFromExcel";
import { markFenceOf } from "./items/fence";
import { readSnapshot } from "./items/itemStore";
import { ensureOwned, isOwnershipError } from "./ownership";
import type { RunnerDeps } from "./runMission";
import type { MissionRecord } from "./types";
import { readDeliveredWorkbook, type WorkbookBillingLayout } from "./workbookBilling";

const MANIFEST = "settlement/v1.json";
/** DT-20261203-blended-settle fix 1: the manifest of a delivery whose v1 manifest was written by a worker from before the per-stage split and never bound: the same delivery, with its split stated. */
const MANIFEST_SPLIT = "settlement/v1-split.json";
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const sha = (value: Buffer | string) => createHash("sha256").update(value).digest("hex");

function planDigest(plan: MissionRecord["plan"]): string {
  return sha(JSON.stringify(plan, (_, value) => value && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, value[key]]))
    : value));
}

export interface DeliveryNotes {
  date: string;
  llm: number;
  executionTregUsd: number;
  summary: string | null;
  outputError: string | null;
  costUsd: number;
}

export interface DeliveryPreparation {
  workbook: { xlsx: Buffer; billingLayout: WorkbookBillingLayout } | null;
  notes: DeliveryNotes;
}

type Candidate = { notes: DeliveryNotes; plan_sha: string } & (
  | { empty: true; xlsx_sha?: never }
  | { empty: false; path: string; xlsx_sha: string; layout: WorkbookBillingLayout }
);
type Files = NonNullable<MissionRecord["files"]>;
interface Manifest {
  version: 1;
  job_id: string;
  mission_id: string;
  plan_sha: string;
  xlsx_sha: string | null;
  csv_sha: string | null;
  xlsx_path: string | null;
  csv_path: string | null;
  physical_units: number;
  billable_units: number;
  counts: Record<string, number>;
  stage_units: { base: number; estimated: number } | null;
  /** DT-20261203-blended-settle: the billable rows of each delivered stage of a weighted card (stageWeights.ts); absent on every other card, so their manifest is byte-identical to before. */
  stage_billable?: Record<string, number>;
  files: Files;
  /** `unconfirmed` (NP-14): how many of `total` our checks did not confirm; absent when none, so every other manifest is byte-identical to before. */
  unbilled: { total: number; kinds: ContactKindAsked[]; unconfirmed?: number };
  cost_usd: string;
  release_reason: string;
  notes: DeliveryNotes;
}
/** DT-20261213-trial-points C3: the binding of a trial sample carries its proof (never the stored manifest, so every other delivery and every manifest are byte-identical to before). */
type Binding = Manifest & { snapshot_sha: string } & Partial<SampleProof>;
export type DeliveryReceipt = Partial<Binding> & {
  job_id: string;
  mission_id: string;
  kind: "settled" | "released";
  physical_units: number;
  billable_units: number;
  charged_credits: number;
  refunded_credits: number;
};
type Progress = { candidate: Candidate | null; delivery: Binding | null; verify_count: number };
type Journal =
  | { kind: "not_started" | "legacy_mismatch" | "parked" | "recorded" | "bound" }
  | { kind: "error"; error: string }
  | { kind: "receipt"; receipt: DeliveryReceipt }
  | { kind: "progress"; progress: Progress; began?: boolean }
  | { kind: "attempt"; progress: Progress; mode: "verify" | "release_unsettled"; trial_id: string }
  | { kind: "exhausted" | "wait"; progress: Progress };

type FaultCode = "candidate_missing" | "storage_unavailable" | "manifest_invalid" | "binding_mismatch";
class DeliveryFault extends Error {
  constructor(readonly code: FaultCode) { super(code); }
}

export async function bounded<T>(work: () => PromiseLike<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.resolve().then(work),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new DeliveryFault("storage_unavailable")), 8000); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function journal(deps: RunnerDeps, mission: MissionRecord, operation: string, trial: string | null = null, binding: Candidate | Binding | { code: FaultCode } | null = null): Promise<Journal> {
  try {
    const response = await bounded(() => deps.client.rpc("claim_agent_delivery_attempt_atomic", {
      p_mission_id: mission.id, p_worker_id: deps.ownerId ?? mission.worker_id,
      p_operation: operation, p_trial_id: trial, p_binding: binding,
    }));
    const result = response as { data?: Journal; error?: unknown } | undefined;
    return result?.error || !result?.data?.kind ? { kind: "error", error: "unconfirmed" } : result.data;
  } catch {
    return { kind: "error", error: "unconfirmed" };
  }
}

export async function inspectMissionDelivery(deps: RunnerDeps, mission: MissionRecord): Promise<Journal> {
  await bounded(() => ensureOwned(deps, mission.id));
  return journal(deps, mission, "status");
}

function descriptors(workbookHash: string, csvHash: string, title: string): Files {
  return [
    { name: "result.xlsx", kind: "xlsx", path: "result/result.xlsx", sha256: workbookHash, download_name: `${title}.xlsx` },
    { name: "result.csv", kind: "csv", path: "result/result.csv", sha256: csvHash, download_name: `${title}.csv` },
  ];
}

async function prepareMissionDelivery(deps: RunnerDeps, mission: MissionRecord, candidate: Candidate, options: { stageBillable: boolean } = { stageBillable: true }) {
  if (!mission.plan || !mission.job_id || candidate.plan_sha !== planDigest(mission.plan)) throw new DeliveryFault("binding_mismatch");
  const plan = mission.plan;
  const bytes = candidate.empty ? null : await bounded(() => deps.store.getFileBytes(mission.id, candidate.path));
  if (!candidate.empty && !bytes) throw new DeliveryFault("candidate_missing");
  if (bytes && sha(bytes) !== candidate.xlsx_sha) throw new DeliveryFault("binding_mismatch");
  const readback = candidate.empty || !bytes
    ? { ok: true as const, counts: {} as Record<string, number>, unbilled: { total: 0, byStage: {}, kinds: [] as ContactKindAsked[] } }
    : await readDeliveredWorkbook(bytes, candidate.layout, plan);
  if (!readback.ok) throw new DeliveryFault("binding_mismatch");
  const { counts, unbilled } = readback;
  const physical = Object.values(counts).reduce((sum, count) => sum + count, 0);
  if (bytes && physical === 0) throw new DeliveryFault("binding_mismatch");
  const group = estimatedGroupKeys(plan.stages);
  const units = group.size > 0 ? stageUnitsOf(plan) : null;
  if (group.size > 0 && !units) throw new DeliveryFault("binding_mismatch");
  const deliveredByStage = units ? stageCountsOf(plan.stages, counts, units, physical) : null;
  const unbilledInGroup = Object.entries(unbilled.byStage).reduce((sum, [key, count]) => sum + (group.has(key) ? count : 0), 0);
  const billed = billedUnits({ delivered: physical, unbilledTotal: unbilled.total, unbilledInGroup, stageCounts: deliveredByStage });
  // the billable rows of each stage of a weighted card: they must add up to the billed rows, or the delivery is refused (the split is never guessed). They are stated only when the weights LOWER the
  // charge: any other delivery (full, every stage the same share, the cheaper stage short) keeps the manifest it has always had, so it settles byte for byte as before
  const weights = options.stageBillable && !units ? planStageWeights(plan) : null;
  const split = weights ? stageBillableOf(weights, counts, unbilled.byStage, billed.deliveredUnits) : null;
  if (weights && !split) throw new DeliveryFault("binding_mismatch");
  const stageBillable = weights && split && weightedChargeIsLower(Number(mission.unit_price_points), weights, split) ? split : null;
  const csv = bytes ? (await csvExportFromWorkbook(bytes)).stages.at(-1)?.csv : undefined;
  if (bytes && csv === undefined) throw new DeliveryFault("binding_mismatch");
  const prefix = `${mission.user_id}/${mission.job_id}/sealed/${candidate.xlsx_sha}`;
  const parentStage = plan.stages.find((stage) => stage.deliver && stage.parent_key === null);
  const title = missionFileTitleAr({ plan, requestText: mission.request_text, delivered: physical, date: new Date(candidate.notes.date), parentDelivered: parentStage ? (counts[parentStage.key] ?? null) : null });
  const csvHash = csv === undefined ? null : sha(csv);
  const manifest: Manifest = {
    version: 1, job_id: mission.job_id, mission_id: mission.id, plan_sha: candidate.plan_sha,
    xlsx_sha: candidate.xlsx_sha ?? null, csv_sha: csvHash,
    xlsx_path: bytes ? `${prefix}/result.xlsx` : null, csv_path: bytes ? `${prefix}/result.csv` : null,
    counts, physical_units: physical, billable_units: billed.deliveredUnits, stage_units: billed.counts,
    ...(stageBillable ? { stage_billable: stageBillable } : {}),
    files: candidate.xlsx_sha && csvHash ? descriptors(candidate.xlsx_sha, csvHash, title) : [],
    unbilled: { total: billed.reduced, kinds: unbilled.kinds, ...(unbilled.unconfirmed ? { unconfirmed: Math.min(unbilled.unconfirmed, billed.reduced) } : {}) },
    cost_usd: Math.max(0, candidate.notes.costUsd).toFixed(6),
    release_reason: physical > 0 && billed.deliveredUnits === 0
      ? (unbilled.unconfirmed ? noBillableUnconfirmedReasonAr(unbilled.kinds, unbilled.unconfirmed < physical) : noBillableReasonAr(unbilled.kinds))
      : "لم يُسلَّم شيء من هذه المهمة، فعاد الحجز المؤقت كاملًا.",
    notes: candidate.notes,
  };
  return { bytes, csv, manifest };
}

async function readMissionDelivery(deps: RunnerDeps, mission: MissionRecord, progress: Progress) {
  if (!progress.candidate) throw new DeliveryFault("candidate_missing");
  const legacy = await bounded(() => deps.store.getFileBytes(mission.id, MANIFEST));
  let prepared = await prepareMissionDelivery(deps, mission, progress.candidate);
  // A v1 manifest without the split (written by a worker from before it) while the weights lower this delivery's charge: if it was never bound, the delivery reads a second manifest that states the
  // split, so the quote's weights apply (never the blended unit); if it is already bound (sealed), it is read as it is and the database derives the split when no row was left unbilled.
  let path = MANIFEST;
  if (legacy && prepared.manifest.stage_billable && !storedHasStageBillable(legacy)) {
    if (progress.delivery && progress.delivery.snapshot_sha === sha(legacy)) prepared = await prepareMissionDelivery(deps, mission, progress.candidate, { stageBillable: false });
    else path = MANIFEST_SPLIT;
  }
  let stored = path === MANIFEST ? legacy : await bounded(() => deps.store.getFileBytes(mission.id, path));
  if (!stored && progress.delivery) throw new DeliveryFault("manifest_invalid");
  if (!stored) {
    await bounded(() => deps.store.putNewStrict(mission.id, path, JSON.stringify(prepared.manifest), "application/json"));
    stored = await bounded(() => deps.store.getFileBytes(mission.id, path));
  }
  if (!stored || stored.length > 2_097_152) throw new DeliveryFault("manifest_invalid");
  let actual: unknown;
  try { actual = JSON.parse(stored.toString("utf8")); } catch { throw new DeliveryFault("manifest_invalid"); }
  // JSONB canonicalizes the candidate's key order independently of the raw manifest bytes.
  if (!sameJson(actual, prepared.manifest) || (progress.delivery && progress.delivery.snapshot_sha !== sha(stored))) throw new DeliveryFault("binding_mismatch");
  const unconfirmed = new Set(progress.candidate.empty ? [] : (progress.candidate.layout ?? []).flatMap((sheet) => sheet.unconfirmed?.ids ?? []));
  const proof = await sampleProofFor(deps, mission, prepared.manifest, progress.delivery, unconfirmed);
  return { ...prepared, binding: { ...prepared.manifest, snapshot_sha: sha(stored), ...(proof ?? {}) } };
}

/**
 * DT-20261213-trial-points C3 (PLAN §C5): the proof of a trial sample (a plan pinned `kind: 'sample'`), else null. The rows are the ones the file was built from (runMission prepareExecutionDelivery: the
 * stage's accepted rows in log order through the plan's fence, a company stage without its duplicates, up to its rows), kept when billable; they must be exactly the file's rows and the billed count, or there
 * is no proof (the delivery still settles; no continuation is offered). Every other plan never reads the item store. A replay of a delivery bound without a proof (a worker from before) stays without one;
 * a bound proof that cannot be read again parks the delivery (a storage fault), never binds other bytes.
 */
async function sampleProofFor(deps: RunnerDeps, mission: MissionRecord, manifest: Manifest, bound: Binding | null, unconfirmed: ReadonlySet<string>): Promise<SampleProof | null> {
  const plan = mission.plan;
  if (!plan || !samplePinOf(plan.price_pin)) return null;
  if (bound && bound.sample_keys === undefined && bound.sample_keys_sha === undefined) return null;
  const proof = await sampleRowsProof(deps, mission, manifest, unconfirmed);
  if (!proof && bound) throw new DeliveryFault("storage_unavailable");
  return proof;
}

async function sampleRowsProof(deps: RunnerDeps, mission: MissionRecord, manifest: Manifest, unconfirmed: ReadonlySet<string>): Promise<SampleProof | null> {
  const plan = withPromiseCaps(mission.plan!);
  const root = plan.stages.length === 1 && plan.stages[0].deliver && plan.stages[0].parent_key === null ? plan.stages[0] : null;
  if (!root || manifest.billable_units > SAMPLE_PROOF_MAX_ROWS || manifest.physical_units !== (manifest.counts[root.key] ?? 0)) return null;
  const snap = await bounded(() => readSnapshot(deps.store, mission.id, markFenceOf(plan)));
  let rows = snap.acceptedRows(root.key, isCompanyStage(root) ? undefined : root.planned_rows);
  if (isCompanyStage(root)) {
    const companies = new AcceptedCompanies();
    rows = rows.filter((row) => {
      const evidence = storedCompanyEvidence(row, root);
      const decision = companies.inspect(evidence);
      if (decision === "duplicate_company" || decision === "company_identity_conflict") return false;
      companies.add(evidence);
      return true;
    }).slice(0, root.planned_rows);
  }
  if (rows.length !== manifest.counts[root.key]) return null;
  const billable = rows.filter((row) => !unconfirmed.has(String(row.id ?? "")) && peopleWithoutRequestedContact(plan, { [root.key]: [row] }).total === 0);
  if (billable.length !== manifest.billable_units) return null;
  return sampleProofOf(billable);
}

function storedHasStageBillable(stored: Buffer): boolean {
  try {
    const parsed: unknown = JSON.parse(stored.toString("utf8"));
    return typeof parsed === "object" && parsed !== null && Object.hasOwn(parsed, "stage_billable");
  } catch {
    return true;
  }
}

function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object" || Array.isArray(a) !== Array.isArray(b)) return false;
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every((key) => Object.hasOwn(right, key) && sameJson(left[key], right[key]));
}

/**
 * `releaseUnbound` (DT-20261203-blended-settle fix 1, the withdrawal guard on every resume path): a delivery that is not bound yet (no snapshot: only a candidate, or a manifest written but never bound)
 * is never delivered; it is turned into the journal's release-only phase (the existing `binding_mismatch` fault) and released whole, nothing charged, nothing called. A bound delivery is sealed and a
 * receipt replays: neither is touched.
 */
export async function advanceMissionDelivery(deps: RunnerDeps, mission: MissionRecord, initial?: () => Promise<DeliveryPreparation>, options: { releaseUnbound?: boolean } = {}): Promise<"parked" | "exhausted" | { receipt: DeliveryReceipt }> {
  const begin = await journal(deps, mission, "begin");
  if (begin.kind === "receipt") return { receipt: begin.receipt };
  if (begin.kind !== "progress") return begin.kind === "error" && begin.error === "unbound_money" ? "exhausted" : "parked";
  let trial = randomUUID();
  let claim = await journal(deps, mission, "claim", trial);
  if (claim.kind === "error" && claim.error === "unconfirmed") claim = await journal(deps, mission, "claim", trial);
  if (claim.kind === "receipt") return { receipt: claim.receipt };
  if (claim.kind === "exhausted") return "exhausted";

  const park = async () => {
    const result = await journal(deps, mission, "park");
    if (result.kind === "receipt") return { receipt: result.receipt };
    return result.kind === "exhausted" ? "exhausted" as const : "parked" as const;
  };
  if (claim.kind === "wait") return park();
  if (claim.kind !== "attempt") return "parked";
  if (options.releaseUnbound && claim.mode === "verify" && !claim.progress.delivery) {
    await bounded(() => ensureOwned(deps, mission.id));
    const reported = await journal(deps, mission, "unreadable", trial, { code: "binding_mismatch" });
    if (reported.kind === "receipt") return { receipt: reported.receipt };
    if (reported.kind !== "recorded") return park();
    trial = randomUUID();
    claim = await journal(deps, mission, "claim", trial);
    if (claim.kind === "receipt") return { receipt: claim.receipt };
    if (claim.kind === "exhausted") return "exhausted";
    if (claim.kind !== "attempt" || claim.mode !== "release_unsettled") return park();
  }

  let delivery: Binding | null = null;
  if (claim.mode === "verify") {
    let fault: FaultCode = "storage_unavailable";
    try {
      if (initial && begin.began && claim.progress.verify_count === 1 && !claim.progress.candidate && mission.plan) {
        const { workbook, notes } = await initial();
        const plan_sha = planDigest(mission.plan);
        const candidate: Candidate = workbook
          ? { empty: false, path: `settlement/candidate-${trial}.xlsx`, xlsx_sha: sha(workbook.xlsx), layout: workbook.billingLayout, notes, plan_sha }
          : { empty: true, notes, plan_sha };
        const bound = await journal(deps, mission, "bind_candidate", trial, candidate);
        if (bound.kind === "receipt") return { receipt: bound.receipt };
        if (bound.kind !== "bound") return park();
        claim.progress.candidate = candidate;
        if (workbook && !candidate.empty) {
          await bounded(() => deps.store.putNewStrict(mission.id, candidate.path, workbook.xlsx, XLSX));
        }
      }
      const verified = await readMissionDelivery(deps, mission, claim.progress);
      const binding = await journal(deps, mission, "bind_snapshot", trial, verified.binding);
      if (binding.kind === "receipt") return { receipt: binding.receipt };
      if (binding.kind !== "bound") return park();
      if (verified.bytes && verified.csv !== undefined && verified.binding.xlsx_sha && verified.binding.csv_sha && mission.job_id) {
        const jobId = mission.job_id;
        const { xlsx_sha: xlsxSha256, csv_sha: csvSha256 } = verified.binding;
        await bounded(() => ensureOwned(deps, mission.id));
        const published = await bounded(() => deps.store.publishResult({
          missionId: mission.id, userId: mission.user_id, jobId, xlsx: verified.bytes!, csv: verified.csv!,
          sealed: { xlsxSha256, csvSha256 },
        }));
        if (published.resultPath !== verified.binding.csv_path) throw new DeliveryFault("binding_mismatch");
      }
      delivery = verified.binding;
    } catch (error) {
      if (isOwnershipError(error)) throw error;
      if (error instanceof DeliveryFault) fault = error.code;
      await bounded(() => ensureOwned(deps, mission.id));
      const reported = await journal(deps, mission, "unreadable", trial, { code: fault });
      if (reported.kind === "receipt") return { receipt: reported.receipt };
      return park();
    }
  }

  try {
    await ensureOwned(deps, mission.id);
    const result = await bounded(() => deps.client.rpc("finalize_agent_delivery_atomic", {
      p_mission_id: mission.id, p_worker_id: deps.ownerId ?? mission.worker_id,
      p_delivery: delivery, p_mode: claim.mode === "verify" ? "deliver" : "release_unsettled", p_trial_id: trial,
    })) as { data?: { success?: boolean; receipt?: DeliveryReceipt }; error?: unknown };
    if (!result.error && result.data?.success === true && result.data.receipt) return { receipt: result.data.receipt };
  } catch (error) {
    if (isOwnershipError(error)) throw error;
  }
  const status = await inspectMissionDelivery(deps, mission);
  if (status.kind === "receipt") return { receipt: status.receipt };
  if (status.kind === "error") return "parked";
  return park();
}

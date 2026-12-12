import type { EventKind, MissionStatus } from "../../src/lib/agentMission/constants";
import type { PricedPlan } from "../../src/lib/agentMission/plan";

export interface MissionRecord {
  id: string;
  user_id: string;
  /** Who created the row: the customer, or an admin (the test account's missions and a customer's free re-run, src/lib/agentMission/freeRerun.ts). The claim returns the whole row. */
  created_by?: string | null;
  request_text: string;
  status: MissionStatus;
  /** The customer's answer to the one question the agent asked (null until answered). */
  question_ar: string | null;
  answer_text: string | null;
  plan: PricedPlan | null;
  /** What a customer may read of the plan (Arabic titles, rows, links between stages, sample rows, the price in points): no endpoint, no USD. */
  plan_public?: Record<string, unknown> | null;
  job_id: string | null;
  quote_id: string | null;
  reserved_points: number | null;
  unit_price_points: number | null;
  planning_model: string | null;
  planning_llm_usd: number;
  execution_model: string | null;
  execution_llm_usd: number;
  planning_treg_usd: number;
  execution_treg_usd: number;
  delivered_units: number | null;
  charged_points: number | null;
  summary_ar: string | null;
  error: string | null;
  files: Array<{ name: string; path: string; kind: string; sha256?: string; /** The name the customer's download carries (built from the mission). */ download_name?: string }> | null;
  worker_id: string | null;
  lease_until: string | null;
  created_at: string;
}

export interface MissionEventInput { kind: EventKind; message_ar: string; counts?: Record<string, number> }

export type CallPhase = "planning" | "execution";

import type { RecordedCallFact } from "../../src/lib/agentMission/sourceRanking";

export interface CallRow {
  id: string;
  mission_id: string;
  phase: CallPhase;
  endpoint_id: string;
  params_digest: Record<string, unknown>;
  /** ok | failed | empty | refused */
  status: "ok" | "failed" | "empty" | "refused";
  refused_reason: string | null;
  http_status: number | null;
  rows_returned: number | null;
  cost_usd: number;
  estimate_usd: number;
  provider_cost_id: number | null;
  storage_path: string | null;
  duration_ms: number | null;
}

export interface HeartbeatRow {
  worker_id: string;
  beat_at: string;
  active_missions: number;
  model: string;
  version: string;
  /** Resident memory of the worker process (MB). */
  rss_mb: number;
  /** The worker process plus the processes it started (MB), or null when it cannot be measured. */
  tree_rss_mb: number | null;
  /** DT-20261212-iran-split-p0 A: what this build can settle (["item_settlement_v1"]); valid only with caps_at = beat_at (the same beat wrote both). */
  caps?: string[];
  caps_at?: string;
}

/** Everything the worker and the tools need from storage and the database. Two implementations: Supabase (store.ts) and memory (the tests). */
export interface AgentStore {
  putFile(missionId: string, relPath: string, content: string | Buffer, contentType: string): Promise<void>;
  /**
   * CREATE-ONLY write: the object is written once and never replaced. Resolves when the object was created or already exists (a retry after a lost answer is safe: the path carries its own nonce, so the same path is the same content).
   * The item store writes ONLY through this: an overwritten object may be served stale by the storage CDN (up to 60 s, documented), a new path never is.
   */
  putNew(missionId: string, relPath: string, content: string | Buffer, contentType: string): Promise<void>;
  /**
   * CREATE-ONLY write that REPORTS whether it created the object (MONEY PR 7a, the add-on runner): `created: false` means the path already held an object, which is left exactly as it is. `putNew` treats «already exists» as done; this one tells the caller,
   * because a version path that already holds another object is the zombie case (release, no charge). Any other failure throws. Additive: `putNew` is unchanged.
   */
  putNewStrict(missionId: string, relPath: string, content: string | Buffer, contentType: string): Promise<{ created: boolean }>;
  /** The objects of ONE folder of this mission (non-recursive), names relative to the mission's folder, sorted by name. The listing reads the database, not the CDN: it is consistent right after a write. */
  listFiles(missionId: string, folder: string): Promise<Array<{ name: string; size: number }>>;
  /** A file of THIS mission only (the path is always under the mission's own prefix). Null when absent. */
  getFile(missionId: string, relPath: string): Promise<string | null>;
  getFileBytes(missionId: string, relPath: string): Promise<Buffer | null>;
  /** A note on the live panel / admin page. NEVER throws: a lost note must not break a mission. */
  addEvent(missionId: string, event: MissionEventInput): Promise<void>;
  addCall(row: CallRow): Promise<void>;
  listCalls(missionId: string): Promise<CallRow[]>;
  /** The recorded source calls of ALL missions since a moment, newest first (the measurement and the health of the sources are read from them). Read only. */
  recentCalls(sinceMs: number): Promise<RecordedCallFact[]>;
  getMission(id: string): Promise<MissionRecord | null>;
  updateMission(id: string, patch: Partial<MissionRecord> & Record<string, unknown>): Promise<void>;
  /** DT-20261204-mission-progress-2 item 4: true when at least one mission is waiting to be taken (queued or approved, no lease or an expired one). Read only, nothing is claimed; absent: not known (no early recycle). */
  hasWaitingMission?(): Promise<boolean>;
  /** Takes the next mission to plan (`queued`) or execute (`approved`), or a mission whose lease ran out; null when there is none. */
  claimMission(workerId: string, leaseSeconds: number, caps?: readonly string[]): Promise<MissionRecord | null>;
  /**
   * Extends the lease of EXACTLY these missions (the ones the worker is really running in memory) and of no other: a mission this worker no longer runs must be free to be taken over.
   * Returns the ids it really renewed (the row still names this worker and is running): a running mission missing from it may have been taken over (ownership.ts). A store that cannot tell returns nothing.
   */
  renewLeases(workerId: string, leaseSeconds: number, missionIds: string[]): Promise<string[] | void>;
  writeHeartbeat(row: HeartbeatRow): Promise<void>;
  /** The settings the owner sets from the admin page (e.g. planning_model). */
  readSettings(): Promise<Record<string, unknown>>;
  /** The account's e-mail (a read-only look at profiles), for the test-account rule of the redesign flags; null when it cannot be read. Optional: a store without it classifies by id only. */
  readUserEmail?(userId: string): Promise<string | null>;
  /**
   * Saves the result files of a settled mission: in the mission's own prefix of the private bucket, and where the website's results screen looks for a job's files
   * (results/<user>/<job>/result.xlsx|csv) with the artifact_versions row the website reads them through. Returns the path settle_job_atomic stores as the result file.
   */
  publishResult(input: { missionId: string; userId: string; jobId: string; xlsx: Buffer; csv: string; sealed?: { xlsxSha256: string; csvSha256: string } }): Promise<{ resultPath: string; files: NonNullable<MissionRecord["files"]> }>;
}

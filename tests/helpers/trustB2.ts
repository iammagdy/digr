import { expect } from "vitest";
import { createFakeDriver } from "../../agent/src/fakeDriver";
import { createMemoryStore, newMission, type MemoryStore } from "../../agent/src/memoryStore";
import { readSnapshot, type ItemSnapshot } from "../../agent/src/items/itemStore";
import { runExecution, type RunnerDeps } from "../../agent/src/runMission";
import type { MissionRecord } from "../../agent/src/types";
import type { EngineSpec, PricedPlan, PricedStage } from "../../src/lib/agentMission/plan";
import { loadTregCatalog } from "../../src/lib/treg/catalog";
import { NOT_ADMIN, fakeRecorder, tregResult } from "./agentHarness";
import { fakeMoneyClient, quoteJobId, type FakeJob } from "./agentMoney";
import { ENDPOINT, PER_PAGE } from "./engineXScenario";

/** A provider row. Extra keys (a link, a stable source reference) may ride along and are not all columns. */
export type Row = { id: string; text: string } & Record<string, string | number>;

export interface World {
  key: string;
  title: string;
  turns: string[];
  earlier: string[];
  cap: number;
  child: boolean;
  filters: NonNullable<PricedStage["filters"]>;
  columns: { key: string; title_ar: string }[];
  rows: Row[];
  transcript: ReadonlyMap<string, 0 | 1>;
  planningSample?: Row;
  /** Set only for the GB-015 same-source world. Every other world leaves the title noun to decide. */
  item_kind?: "text";
}

export interface ReviewBatch {
  user: string;
  signatures: string[];
  bits: Array<0 | 1>;
}

export const START = Date.parse("2026-06-15T12:00:00Z");
const USER = "fixture-user";
const MISSION = "msn_fixture";
const HASH = "a".repeat(64);
const HOLD = 1_000;
const UNIT = 1;
const QUOTE = "fixture-quote";
const JOB = quoteJobId(QUOTE);
const VENUE_ID = "v1";
const VENUE_QUERY = "مطاعم المدينة";
const CHILD_QUERY = "unbound-child";

const factKeysOf = (columns: { key: string }[]): string[] => columns.map((c) => c.key).filter((k) => k !== "url");

function stageOf(input: {
  key: string;
  title: string;
  cap: number;
  parent: string | null;
  deliver: boolean;
  columns: { key: string; title_ar: string }[];
  filters: NonNullable<PricedStage["filters"]>;
  query: string;
  child: boolean;
  sample: Row[];
  acceptedIds?: string[];
  itemKind?: "text";
  decorate?: boolean;
  worldKey?: string;
}): PricedStage {
  const factKeys = factKeysOf(input.columns);
  const relevance: NonNullable<PricedStage["relevance"]> & { accepted_ids?: string[] } = {
    judge: "model",
    subject_ar: input.title,
    terms: [],
    text_columns: factKeys,
    review: true,
    ...(input.acceptedIds ? { accepted_ids: input.acceptedIds } : {}),
  };
  const engine: EngineSpec = {
    endpoint_id: ENDPOINT,
    params: { query: input.query, limit: PER_PAGE },
    cursor_param: null,
    map_code: "return inputs.call_0001.output.data.items",
    map_file_id: "call_0001",
    parent_binding: input.child ? { param: "query", from: "id" } : null,
    built_by: "code",
  };
  return {
    key: input.key,
    title_ar: input.title,
    endpoint_id: ENDPOINT,
    expected_rows: input.cap,
    planned_rows: input.cap,
    parent_key: input.parent,
    ...(input.child ? { per_parent_rows: input.cap } : {}),
    deliver: input.deliver,
    ...(input.itemKind === "text" ? { item_kind: "text" as const } : {}),
    columns: input.decorate === true
      ? input.columns.map((c) => ({
          ...c,
          ...(c.key === "extra" || c.key === "shipping" ? {} : { required: true as const }),
          ...(input.worldKey === "GB-041" && c.key === "venue" ? { parent_field: "text" } : {}),
          ...(input.worldKey === "GB-041" && c.key === "city" ? { parent_field: "city" } : {}),
        }))
      : input.columns,
    sample_rows: input.sample.map((r) => ({ ...r })),
    measured_by: [],
    measured_from_calls: [],
    measured_cost_per_row_usd: 0.01,
    yield_share: 1,
    review_share: 1,
    filters: input.filters,
    relevance,
    engine,
  };
}

function planOf(w: World): PricedPlan {
  const sample = w.planningSample ? [w.planningSample] : [];
  const acceptedIds = w.planningSample ? [w.planningSample.id] : undefined;
  const items = stageOf({
    key: "items",
    title: w.title,
    cap: w.cap,
    parent: w.child ? "venue" : null,
    deliver: true,
    columns: w.columns,
    filters: w.filters,
    query: w.child ? CHILD_QUERY : w.title,
    child: w.child,
    sample,
    acceptedIds,
    itemKind: w.item_kind,
    decorate: true,
    worldKey: w.key,
  });
  const stages: PricedStage[] = [];
  if (w.child) {
    stages.push(stageOf({
      key: "venue",
      title: VENUE_QUERY,
      cap: 1,
      parent: null,
      deliver: false,
      columns: [{ key: "text", title_ar: "المطعم" }, { key: "city", title_ar: "المدينة" }],
      filters: [{ kind: "place", field: "city", fields: ["city"], values: ["الإسكندرية"], places: ["EG:alexandria"], enabled: true, by_source: false }],
      query: VENUE_QUERY,
      child: false,
      sample: [],
    }));
  }
  stages.push(items);
  const promises: NonNullable<PricedPlan["compiled"]>["promises"] = w.child
    ? { items: { type: "exact", n: w.cap }, venue: { type: "exact", n: 1 } }
    : { items: { type: "exact", n: w.cap } };
  return {
    summary_ar: "نتائج تجريبية",
    stages,
    compiled: { by: "compiler", platform: "fixture", promises, period_gate: true },
    price: {
      totalCostUsd: 0,
      deliveredRows: w.cap,
      costPerFinalRowUsd: 0,
      unitPricePoints: UNIT,
      reservePoints: HOLD,
      maxChargePoints: HOLD,
      overCap: false,
      reviewBudgetUsd: 1,
    },
  };
}

function boom(queries: unknown[], faults: string[], message: string): never {
  throw new Error(`${message} queries=${JSON.stringify(queries)} faults=${JSON.stringify(faults)}`);
}

/**
 * One in-memory execution of a synthetic compiled plan. The provider page, the review and the
 * settlement are the real worker path. Nothing here decides which rows were delivered.
 */
export async function replayRows(w: World): Promise<{
  store: MemoryStore;
  money: ReturnType<typeof fakeMoneyClient>;
  plan: PricedPlan;
  mission: MissionRecord;
  receipt: { kind: string; physical_units: number; billable_units: number; charged_credits: number; counts: Record<string, number> | null; xlsx_path: string | null; csv_path: string | null; xlsx_sha: string | null; csv_sha: string | null };
  job: FakeJob;
  snap: ItemSnapshot;
  pages: unknown[][];
  queries: unknown[];
  batches: ReviewBatch[];
  notices: Array<Parameters<NonNullable<RunnerDeps["notify"]>>[0]>;
  faults: string[];
  MISSION: string;
  JOB: string;
}> {
  const faults: string[] = [];
  const queries: unknown[] = [];
  const pages: unknown[][] = [];
  const batches: ReviewBatch[] = [];
  const notices: Array<Parameters<NonNullable<RunnerDeps["notify"]>>[0]> = [];
  const plan = planOf(w);
  if (w.child) {
    const child = plan.stages.find((s) => s.key === "items");
    if (child?.engine?.params.query !== CHILD_QUERY) boom(queries, faults, "child query placeholder was rewritten before execution");
  }
  const money = fakeMoneyClient({ balance: 2_000 });
  const store = createMemoryStore();
  await money.client.rpc("create_quote_atomic", {
    p_quote_id: QUOTE, p_user_id: USER, p_quote_hash: HASH, p_total_points: HOLD,
    p_items: [{ endpointId: "agent-mission", missionId: MISSION, unitPricePoints: UNIT, targetVolumeMin: 1, targetVolumeMax: w.cap }],
    p_output_formats: ["xlsx", "csv"], p_expires_at: new Date(START + 3_600_000).toISOString(),
  });
  const accepted = await money.client.rpc("accept_quote_atomic", { p_quote_id: QUOTE, p_user_id: USER, p_expected_quote_hash: HASH });
  if (accepted.data?.success !== true) boom(queries, faults, "the fixture quote was not accepted");
  await money.client.rpc("claim_job_chunk", { p_job_id: JOB, p_expected_step: 0, p_lease_seconds: 21600 });
  store.missions.set(MISSION, newMission({
    id: MISSION, user_id: USER, plan, status: "executing", worker_id: "first", job_id: JOB, quote_id: QUOTE,
    lease_until: new Date(START + 120_000).toISOString(), reserved_points: HOLD, unit_price_points: UNIT,
    request_text: w.turns[0] ?? "", answer_text: w.turns.slice(1).join(" ") || null,
  }));
  money.bindDeliveryMissions({
    get: (id) => store.missions.get(id),
    park: (id, due) => Object.assign(store.missions.get(id)!, { status: "approved", worker_id: null, lease_until: due }),
  });
  const catalog = loadTregCatalog();
  const rec = fakeRecorder();
  const expectedSeq = w.child ? [VENUE_QUERY, VENUE_ID] : [w.title];
  const queued: Row[][] = w.child
    ? [[{ id: VENUE_ID, text: "مطعم البحر", city: "الإسكندرية" }], w.rows.map((r) => ({ ...r }))]
    : [w.rows.map((r) => ({ ...r }))];
  let seq = 0;
  const call: NonNullable<RunnerDeps["call"]> = async (o) => {
    seq += 1;
    const actual = o.params?.query;
    queries.push(actual);
    const expected = expectedSeq[queries.length - 1];
    if (o.endpointId !== ENDPOINT || queries.length > expectedSeq.length || actual !== expected) {
      faults.push(`query actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)} endpoint=${String(o.endpointId)}`);
      expect.soft(queries).toEqual(expectedSeq);
      boom(queries, faults, "provider query did not match the stage sequence");
    }
    const batch = queued[seq - 1];
    if (!batch) {
      faults.push("extra provider request");
      boom(queries, faults, "provider request was not in the queued pages");
    }
    const sent = structuredClone(batch);
    pages.push(structuredClone(sent));
    return tregResult({ output: { data: { items: sent, nextCursor: null } } }, 0.00075, { tregCallId: `fixture${seq}` });
  };
  const reviewCall: NonNullable<RunnerDeps["reviewCall"]> = async (input) => {
    if (input.rows === undefined) return { text: "[]", usage: { input_tokens: 100, output_tokens: 10 } };
    const marker = "Rows:\n";
    const at = input.user.lastIndexOf(marker);
    if (at < 0) { faults.push("review prompt has no Rows block"); boom(queries, faults, "review prompt has no Rows block"); }
    const lines = input.user.slice(at + marker.length).split("\n").filter((l) => l.length > 0);
    if (lines.length !== input.rows) { faults.push(`review lines ${lines.length} rows ${input.rows}`); boom(queries, faults, "review prompt line count"); }
    const signatures: string[] = [];
    const bits: Array<0 | 1> = [];
    for (let i = 0; i < lines.length; i += 1) {
      const prefix = `${i + 1}. `;
      if (!lines[i].startsWith(prefix)) { faults.push(`review prefix ${i + 1}`); boom(queries, faults, "review prompt prefix"); }
      const sig = lines[i].slice(prefix.length);
      const bit = w.transcript.get(sig);
      if (bit === undefined) { faults.push(`unscripted ${sig}`); boom(queries, faults, "unscripted review row"); }
      const prior = w.transcript.get(sig);
      if (prior !== bit) { faults.push(`conflict ${sig}`); boom(queries, faults, "conflicting review bit"); }
      signatures.push(sig);
      bits.push(bit);
    }
    batches.push({ user: input.user, signatures, bits });
    return { text: JSON.stringify(bits), usage: { input_tokens: 100, output_tokens: 10 } };
  };
  const deps: RunnerDeps = {
    store,
    client: money.client,
    ownerId: "first",
    catalog,
    recorder: rec.recorder,
    commit: rec.commit,
    call,
    driver: createFakeDriver([]),
    models: { planning: "fixture", execution: "fixture" },
    resolveAccess: async () => NOT_ADMIN,
    reviewCall,
    readMissionWords: async () => ({ current: [...w.turns], earlier: [...w.earlier] }),
    notify: async (input) => { notices.push(input); },
    sleep: async () => undefined,
    fetchFn: async () => { faults.push("fetch"); throw new Error("no fetch"); },
    engine: true,
  };
  try {
    await runExecution(deps, { ...store.missions.get(MISSION)! });
  } catch (e) {
    boom(queries, faults, `execution threw ${String((e as Error)?.message ?? e)}`);
  }
  const snap = await readSnapshot(store, MISSION);
  const job = money.jobs.get(JOB);
  const receipt = money.receipts.get(JOB) as { kind: string; physical_units: number; billable_units: number; charged_credits: number; counts: Record<string, number> | null; xlsx_path: string | null; csv_path: string | null; xlsx_sha: string | null; csv_sha: string | null } | undefined;
  const mission = store.missions.get(MISSION);
  if (!job || !receipt || !mission) boom(queries, faults, "execution ended without a job, a receipt and a mission");
  return { store, money, plan, mission, receipt, job, snap, pages, queries, batches, notices, faults, MISSION, JOB };
}

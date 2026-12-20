import type { TregCallOptions, TregCallResult } from "../../src/functions/shared/tregClient";
import { classifyTregCharge, type TregCharge } from "../../src/lib/server/tregCharge";
import { getPath } from "../../src/lib/treg/shapeReader";
import { JOB_MAX_AGE_S, jobDeadlineMsOf, jobIdOf, usageUsdOf, type JobConfig } from "../../src/lib/treg/asyncJobs";

/**
 * ONE JOB, ONE PAID CALL (DT-20261208-crawl4ai-fix, D-0527 P0-1/P0-3/M12). A job-only source (src/lib/treg/asyncJobs.ts) answers its submit with a job id; this runs the submit, polls the job's
 * status endpoint straight on the transport (a poll is never an admitted call: no call row, no raw file, no second booking) and returns ONE result for the gateway to settle once:
 *   - a finished job with a `results` array: ok, the array is the data;
 *   - anything else (no job id, a refused or unreadable poll, a failed, cancelled, truncated or unusable result, the deadline): a typed failure with no data.
 * THE CHARGE (TREG, docs 2026-12-09: the submit header is a HOLD, the finished job's `usage.cost` is its TOTAL cost settled against that hold, a poll is free):
 *   - usage.cost present on the terminal answer: that, once (the headers are never added to it);
 *   - no usage, every header known: the sum of the headers (the case where TREG reports the charge per answer);
 *   - otherwise (the deadline, a cut request, a job that may still run): UNKNOWN (null), and the gateway keeps the whole reservation booked.
 */
export interface JobClock {
  sleep: (ms: number) => Promise<void>;
  now: () => number;
}

export const JOB_MAX_POLLS = 30;
export const JOB_DEFAULT_MAX_AGE_S = JOB_MAX_AGE_S;
/** No poll is sent with less than this left before the deadline. */
export const JOB_MIN_POLL_WINDOW_MS = 1_000;

/** O-GH-LIST F1.1: the most pages of one finished job read on its job id (page 1 included). */
export const JOB_MAX_PAGES = 11;
/** O-GH-LIST F1.1: paging gets at least this long after the job finished, ms. */
export const JOB_PAGE_WINDOW_MS = 60_000;

export type JobFailure = "job_id_missing" | "poll_refused" | "job_failed" | "job_truncated" | "job_unusable" | "job_timeout";

export interface JobRun {
  /** The answer the gateway records: the submit's own when it was not ok; else a finished job (data = the results array) or a typed failure (data null). */
  result: TregCallResult;
  /** The job's charge (USD) when it is known; null when it is not. Undefined when no job started (a refused submit: its own charge stands). */
  chargeUsd?: number | null;
  /** DT-20261212-crawl4ai-usage-cost F1: where `chargeUsd` came from (trace only, never changes an amount). Undefined exactly when `chargeUsd` is. */
  chargeSource?: JobChargeSource;
  failure?: JobFailure;
  polls: number;
  /** O-GH-LIST F1.2: true when a submit was sent (also when it was refused or answered without a job id); false for a resume. */
  submitted: boolean;
  /** O-GH-LIST F1.2: the job can be resumed by a later call (its job file was written, or this was a resume). Only a job_timeout carries true. */
  resumable: boolean;
  /** O-GH-LIST F1.1: a finished job whose later pages could not all be read; the rows read so far are the data. */
  partial?: true;
  pages?: number;
}

/** usage = the finished job's own usage.cost; headers = the sum of every known charge header; unknown = chargeUsd is null. */
export type JobChargeSource = "usage" | "headers" | "unknown";

const realClock: JobClock = { sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)), now: () => Date.now() };

function failed(base: TregCallResult, failure: JobFailure, httpStatus: number, message: string): TregCallResult {
  return { ...base, ok: false, httpStatus, data: null, error: failure, errorDetails: message, detail: message, isRouteMaxCost: false, isPlatformBalanceLow: false };
}

export async function runTregJob(input: {
  cfg: JobConfig;
  /** The transport (the gateway's own `call`). */
  call: (wire: TregCallOptions) => Promise<TregCallResult>;
  /** The submit, exactly as the gateway built it (header, idempotency key, token). */
  wire: TregCallOptions;
  /** The poll endpoint's scope (the transport checks it like any other). */
  pollScope?: string | null;
  /** Per-request transport time limit (the gateway's). */
  requestTimeoutMs: number;
  clock?: JobClock;
  /** O-GH-LIST F1.1: the poll endpoint's own catalog method. */
  pollMethod?: "GET" | "POST";
  /** O-GH-LIST P2-2: the poll endpoint is documented free (with charge_at_submit: polls are sent with max cost 0 and an unknown poll header counts 0). */
  pollFree?: boolean;
  /** O-GH-LIST F1.2: poll this recorded job; no submit is sent. */
  resume?: { jobId: string };
  /** O-GH-LIST F1.2: called once with the new job id before the first poll; true = the job file was created (the job can then be resumed). */
  onJobId?: (jobId: string) => Promise<boolean>;
}): Promise<JobRun> {
  const { cfg, call, wire } = input;
  const clock = input.clock ?? realClock;
  const atSubmit = cfg.charge_at_submit === true;
  // P0-3/P0-4 (Gate 2): ONE deadline covers the submit and every poll; the transport gets it as an absolute wall-clock time, so none of its own retries can pass it
  const started = clock.now();
  const deadline = started + jobDeadlineMsOf(cfg);
  const wallDeadline = (until: number = deadline): number => Date.now() + Math.max(0, until - clock.now());
  const submitted = input.resume === undefined;
  let charges: TregCharge[];
  let jobId: string;
  let resumable: boolean;
  let last: TregCallResult;
  if (input.resume !== undefined) {
    // O-GH-LIST F1.2: a resume sends no submit and books nothing of its own; only (free) polls follow
    charges = [];
    jobId = input.resume.jobId;
    resumable = true;
    last = { ok: true, httpStatus: 200, tregCallId: "", costMicro: 0, latencyMs: 0, data: null, isRouteMaxCost: false, isPlatformBalanceLow: false };
  } else {
    const submit = await call({ ...wire, timeoutMs: Math.max(1, Math.min(wire.timeoutMs ?? input.requestTimeoutMs, deadline - clock.now())), deadlineAt: wallDeadline() });
    // a refused submit: its status and charge stand, its raw error body is never passed on as data
    if (!submit.ok) return { result: { ...submit, data: null }, polls: 0, submitted, resumable: false };
    charges = [classifyTregCharge(submit)];
    const id = jobIdOf(submit.data, cfg);
    // the submit was taken (ok) but no job id can be read: a job may be running that can never be read; its cost is unknown
    if (id === null) return { result: failed(submit, "job_id_missing", 502, "the source accepted the job but its job id could not be read"), chargeUsd: null, chargeSource: "unknown", failure: "job_id_missing", polls: 0, submitted, resumable: false };
    jobId = id;
    last = submit;
    resumable = (await input.onJobId?.(jobId).catch(() => false)) ?? false;
  }
  const headerSum = (): number | null => (charges.every((c) => c.known) ? Number(charges.reduce((n, c) => n + (c.known ? c.usd : 0), 0).toFixed(9)) : null);
  // O-GH-LIST P2-2: under charge_at_submit an answered poll of a documented-free poll with no charge header adds 0, never "unknown"
  const pollCharge = (r: TregCallResult): TregCharge => {
    const c = classifyTregCharge(r);
    return !c.known && atSubmit && input.pollFree === true && r.ok === true ? { known: true, usd: 0 } : c;
  };
  // O-GH-LIST F1.1/F1.2: with charge_at_submit every exit after a job id books the headers (the submit's, plus free polls)
  const atSubmitCharge = (): { chargeUsd: number | null; chargeSource: JobChargeSource } => {
    const headers = headerSum();
    return headers === null ? { chargeUsd: null, chargeSource: "unknown" } : { chargeUsd: headers, chargeSource: "headers" };
  };
  const pollParams = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
    [cfg.poll.param.name]: jobId,
    ...(cfg.page?.size_param ? { [cfg.page.size_param]: cfg.page.size ?? 100 } : {}),
    ...extra,
  });
  const pollWire = (params: Record<string, unknown>, tag: string, timeoutMs: number, until: number): TregCallOptions => ({
    ...wire,
    endpointId: cfg.poll.endpoint,
    method: input.pollMethod ?? "GET",
    params,
    allowedParamKeys: Object.keys(params),
    ...(atSubmit && input.pollFree === true ? { routeMaxCostUsd: 0 } : {}),
    endpointScope: input.pollScope ?? undefined,
    stepId: `${wire.stepId ?? "job"}_${tag}`,
    idempotencyKey: `${wire.idempotencyKey ?? "job"}_${tag}`,
    timeoutMs,
    deadlineAt: wallDeadline(until),
    singleAttempt: true,
    skipControlProbe: true,
  });

  /**
   * O-GH-LIST F1.1: the later pages of the finished job, on the SAME job id (never a new submit). Paging has its own window (at least JOB_PAGE_WINDOW_MS after the job finished). A transient error
   * retries the same cursor inside the window; a 4xx, an unreadable page, a repeated or missing cursor while more is announced, the page cap or the window end stops with the rows read so far (partial).
   */
  const readPages = async (first: unknown, firstRows: unknown[]): Promise<{ rows: unknown[]; pages: number; partial: boolean }> => {
    const page = cfg.page!;
    const rows = [...firstRows];
    const seen = new Set<string>();
    const pageDeadline = Math.max(deadline, clock.now() + JOB_PAGE_WINDOW_MS);
    let current = first;
    let pages = 1;
    let sent = 0;
    let partial = false;
    while (getPath(current, page.has_more_from) === true) {
      const cursor = getPath(current, page.cursor_from);
      if (typeof cursor !== "string" || cursor.trim() === "" || seen.has(cursor) || pages >= JOB_MAX_PAGES) { partial = true; break; }
      seen.add(cursor);
      let next: unknown = null;
      while (next === null) {
        const left = pageDeadline - clock.now();
        if (left < JOB_MIN_POLL_WINDOW_MS || sent >= JOB_MAX_POLLS) break;
        sent += 1;
        let answer: TregCallResult;
        try {
          answer = await call(pollWire(pollParams({ [page.cursor_param]: cursor }), `page${sent}`, Math.max(1, Math.min(input.requestTimeoutMs, left)), pageDeadline));
        } catch {
          await clock.sleep(Math.min(intervalMs, Math.max(0, pageDeadline - clock.now())));
          continue;
        }
        if (clock.now() > pageDeadline) break;
        if (!answer.ok) {
          if (answer.timedOut === true || answer.httpStatus === 0 || answer.httpStatus >= 500 || answer.httpStatus === 429) {
            await clock.sleep(Math.min(intervalMs, Math.max(0, pageDeadline - clock.now())));
            continue;
          }
          break;
        }
        if (answer.data === null || typeof answer.data !== "object") break;
        charges.push(pollCharge(answer));
        const more = getPath(answer.data, cfg.result.path);
        if (!Array.isArray(more)) break;
        rows.push(...more);
        pages += 1;
        next = answer.data;
      }
      if (next === null) { partial = true; break; }
      current = next;
    }
    if (partial) console.log(JSON.stringify({ tag: "treg_job_partial", endpointId: wire.endpointId, pages, rows: rows.length }));
    return { rows, pages, partial };
  };
  const intervalMs = Math.min(Math.max(cfg.interval ?? 2, 1), 30) * 1000;
  const success = new Set(cfg.status.success ?? []);
  const failure = new Set([...(cfg.status.failure ?? []), ...(cfg.status.billed_failure ?? [])]);
  let polls = 0;
  const timeout = (): JobRun => ({ result: { ...failed(last, "job_timeout", 504, "the job did not finish in time"), timedOut: true }, ...(atSubmit ? atSubmitCharge() : { chargeUsd: null, chargeSource: "unknown" as const }), failure: "job_timeout", polls, submitted, resumable });

  while (polls < JOB_MAX_POLLS) {
    if (deadline - clock.now() < JOB_MIN_POLL_WINDOW_MS) return timeout();
    await clock.sleep(Math.min(intervalMs, deadline - clock.now()));
    // the clock is read again after the pause: a late wake never sends a poll past the deadline
    const left = deadline - clock.now();
    if (left < JOB_MIN_POLL_WINDOW_MS) return timeout();
    polls += 1;
    let poll: TregCallResult;
    try {
      poll = await call(pollWire(pollParams(), `poll${polls}`, Math.max(1, Math.min(input.requestTimeoutMs, left)), deadline));
    } catch {
      // a poll that threw may have been answered: the job is still unread, and the deadline decides
      continue;
    }
    // an answer that came back after the deadline is not read (the job's cost is then unknown)
    if (clock.now() > deadline) return timeout();
    last = poll;
    if (!poll.ok) {
      if (poll.timedOut === true || poll.httpStatus === 0 || poll.httpStatus >= 500 || poll.httpStatus === 429) continue;
      // the source refused to read this job (4xx): the job may still run and bill; its cost is unknown
      return { result: failed(poll, "poll_refused", poll.httpStatus || 502, "the source refused to read the job"), ...(atSubmit ? atSubmitCharge() : { chargeUsd: null, chargeSource: "unknown" as const }), failure: "poll_refused", polls, submitted, resumable: false };
    }
    const body = poll.data;
    if (body === null || typeof body !== "object") continue;
    charges.push(pollCharge(poll));
    const state = getPath(body, cfg.status.path);
    // F1: the amount is exactly `usageUsdOf(body, cfg) ?? headerSum()` as before; only its source is added
    const terminal = (): { chargeUsd: number | null; chargeSource: JobChargeSource } => {
      if (atSubmit) return atSubmitCharge();
      const usage = usageUsdOf(body, cfg);
      if (usage !== null) return { chargeUsd: usage, chargeSource: "usage" };
      const headers = headerSum();
      return headers === null ? { chargeUsd: null, chargeSource: "unknown" } : { chargeUsd: headers, chargeSource: "headers" };
    };
    if (failure.has(state as never)) {
      return { result: failed(poll, "job_failed", 502, "the job failed at the source"), ...terminal(), failure: "job_failed", polls, submitted, resumable: false };
    }
    if (!success.has(state as never)) continue;
    if (cfg.result.truncated_path && getPath(body, cfg.result.truncated_path) === true) {
      return { result: failed(poll, "job_truncated", 502, "the job's pages did not fit one answer"), ...terminal(), failure: "job_truncated", polls, submitted, resumable: false };
    }
    const results = getPath(body, cfg.result.path);
    if (!Array.isArray(results)) {
      return { result: failed(poll, "job_unusable", 502, "the finished job gave no readable results"), ...terminal(), failure: "job_unusable", polls, submitted, resumable: false };
    }
    const paged = cfg.page ? await readPages(body, results) : { rows: results, pages: 1, partial: false };
    const { chargeUsd, chargeSource } = terminal();
    return {
      result: { ...poll, ok: true, httpStatus: 200, data: paged.rows, costMicro: chargeUsd === null ? 0 : Math.round(chargeUsd * 1_000_000), timedOut: false },
      chargeUsd,
      chargeSource,
      polls,
      submitted,
      resumable: false,
      ...(cfg.page ? { pages: paged.pages } : {}),
      ...(paged.partial ? { partial: true as const } : {}),
    };
  }
  return timeout();
}

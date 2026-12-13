import { randomBytes } from "node:crypto";
import { COMPANY_EVIDENCE_KEY } from "../../../src/lib/agentMission/companyQuality";
import { AGENT_EXCLUDED_ROWS_KEPT } from "../../../src/lib/agentMission/constants";
import { RELEVANCE_REASON_LIST, type RelevanceReason, type RuleBasis } from "../../../src/lib/agentMission/relevance";
import { FILTER_REASONS, type FilterReason } from "../../../src/lib/agentMission/filters";
import type { AgentStore } from "../types";

/**
 * THE ONE ITEM STORE OF A MISSION: the single source of truth for every number the customer is shown or charged by (the live tracker, the completion panel, «طلباتي», the notification, the e-mail, the file's summary
 * sheet, the settlement).
 *
 * WHY IT IS BUILT THIS WAY (the live run of 2026-10-28: a tracker at 300 of 300, a charge for 192, a file of 77). The first design kept the saved items in ONE object (`rows/<stage>.json`) that every save read, extended
 * and OVERWROTE. Supabase Storage serves an overwritten object from its CDN edge nodes for up to 60 seconds with the OLD content (documented: "we advise against overwriting files ... the CDN will take some time to propagate the
 * changes to all the edge nodes leading to stale content; uploading to a new path is the recommended way"). A later save, the closing pass and the settlement each read an older version than the one just written, and wrote or
 * counted from it. An in-process lock could not help: the lost update is in the storage read, not in the process.
 *
 * So the store is an APPEND-ONLY LOG of IMMUTABLE objects: `items/seg_<seq>_<writer>.json`, each written ONCE with a create-only upload under a path nobody has ever read (a path that was never overwritten has no stale copy),
 * and read back through the LISTING (which reads the database, consistent right after a write) and then a download of exactly the names it returned. Nothing is ever read-modified-written: a commit appends one segment. The state is
 * a fold of the log in (seq, writer) order, deterministic and the same for every reader: the first appearance of an item id wins, a later `resolve` only moves a pending or unchecked item.
 *
 * Counts, by definition (one place; every screen reads these):
 *   found      = new + duplicates      (every item the source returned that had an id)
 *   new        = accepted + excluded + pending + unchecked
 *   saved      = accepted              (accepted and persisted in a segment: the commit returns only after the segment is stored)
 *   delivered  = the items in the final customer file (counted from the file itself at settlement, never from here)
 */
export type Row = Record<string, unknown>;
export type ItemState = "accepted" | "excluded" | "pending" | "unchecked";
/** Why a structurally valid item was not saved, besides the relevance reasons. */
export type StructuralReason = "unknown_parent" | "no_verified_contact" | "not_a_person" | "not_at_company" | "customer_exclusion" | "already_delivered" | "duplicate_company" | "company_identity_conflict";
export type ItemReason = RelevanceReason | StructuralReason | FilterReason | "target_reached";
export const STRUCTURAL_REASONS: ReadonlyArray<ItemReason> = ["unknown_parent", "no_verified_contact", "not_a_person", "not_at_company", "customer_exclusion", "already_delivered", "duplicate_company", "company_identity_conflict"];

/** Why a stage's collection stopped: recorded once, by code, and the only source of the shortfall sentence. */
export type StopReason = "target_reached" | "source_exhausted" | "no_new_items"
  /** P0 (15 Nov 2026): consecutive pages of a research search held nothing the review judged about the topic (engine/run.ts JUDGED_DRY_PAGES). */
  | "topic_dry" | "budget" | "daily_cap" | "refused" | "time_limit" | "review_limit" | "failed" | "page_limit" | "no_parents" | "model_stopped" | "need_new_plan"
  /** The source gave pages with items and NONE was stored: our own mapping or save failed. Never presented to the customer as an empty source: an internal failure (the hold is released whole, the admin is flagged). */
  | "internal_error";

export interface StoredItem {
  id: string;
  stage: string;
  state: ItemState;
  by?: "rule" | "model" | "legacy";
  basis?: RuleBasis;
  reason?: ItemReason;
  /** The final row. Kept for accepted, pending and unchecked items, and for the first AGENT_EXCLUDED_ROWS_KEPT excluded ones (the admin's sheet). */
  row: Row | null;
}

export type Op =
  | { t: "funded_call"; stage: string }
  | { t: "page"; stage: string; stream: string; call_id: string | null; cursor_in: string | null; cursor_next: string | null; has_more: boolean | null; ended: boolean; rows_in_page: number; /** Pages this record stands for (default 1: a source read by collect_pages writes one record for a whole call). */ pages?: number; /** The oldest moment (ms since 1970) among the source rows of this page, read from the stage's period field: where a read that walks back through date windows has got to. */ oldest_ms?: number; /** The keys of the raw rows this record added to the stream (collect_pages: a later call returns only new rows). */ keys?: string[] }
  | { t: "item"; stage: string; id: string; state: ItemState; by?: "rule" | "model" | "legacy"; basis?: RuleBasis; reason?: ItemReason; row: Row | null }
  | { t: "resolve"; stage: string; id: string; state: "accepted" | "excluded"; by?: "rule" | "model"; basis?: RuleBasis; reason?: ItemReason; /** P0 (15 Nov 2026): cells the decision writes on an accepted row (the research verdict's topic mark). Absent in older logs. */ marks?: Record<string, string> }
  | { t: "dup"; stage: string; n: number }
  /**
   * DT-20261213-dup-place C2 (D-0589): listings with FRESH listing ids that are the same business as a place accepted before (placeIdentity.ts). They are never items (no row, no unit, no charge) and count as duplicates,
   * but the page that brought them ADVANCED the source: the barren-page counter treats this op like a new item, so a run of such pages never ends the read as «no new items». The ids are remembered, so the same listing
   * read again is a plain repeated id (a true barren page). An older worker ignores the op.
   */
  | { t: "alias"; stage: string; ids: string[] }
  /** A parent that gave no child is replaced by a spare parent the stage had checked and kept beyond its volume (`target_reached`): `in` becomes accepted, `out` becomes a kept, undelivered match. The parent stage's count does not change. */
  | { t: "swap"; stage: string; out: string; in: string }
  /** Cells of an ACCEPTED item's row filled after it was stored (the contact finder steps, engine/contacts.ts): only cells that are still empty are set, so a replay of the log gives the same row. It adds no item and changes no state or count. */
  | { t: "cells"; stage: string; id: string; cells: Record<string, string> }
  /** Cells of an ACCEPTED item's row emptied (DT-20261118-03 PR-3): an address that is the company's mailbox, not the person's, is taken out of the person's e-mail cell. A replay gives the same row; an older worker ignores the op. */
  | { t: "clear"; stage: string; id: string; keys: string[] }
  | { t: "stop"; stage: string; reason: StopReason };

export interface Segment { v: 1; seq: number; writer: string; at: string; ops: Op[] }

export interface StreamState { cursor: string | null; ended: boolean; pages: number; rows: number; /** Consecutive pages that gave no new item. */ barren: number; /** Keys of the raw rows the stream has returned (collect_pages). */ seen: Set<string>; /** The oldest moment of the source rows the stream has read (a stage read in date windows), or null. */ oldest: number | null; visitedPositions: Set<string | null> }

export interface StageLog {
  items: Map<string, StoredItem>;
  fundedCalls: number;
  duplicates: number;
  pages: number;
  /** Rows of every source page read (with or without an id): what the source returned. */
  sourceRows: number;
  excludedRowsKept: number;
  streams: Map<string, StreamState>;
  stop: StopReason | null;
  /** DT-20261213-dup-place C2: the listing ids an `alias` op recorded (same business as an accepted place): never items, read again they are repeated ids. */
  aliases: Set<string>;
}
const newStageLog = (): StageLog => ({ items: new Map(), fundedCalls: 0, duplicates: 0, pages: 0, sourceRows: 0, excludedRowsKept: 0, streams: new Map(), stop: null, aliases: new Set() });

export interface StageCounts {
  found: number;
  new: number;
  duplicates: number;
  accepted: number;
  /** Items left out because they do not match the request (what the customer reads as «استُبعد»). */
  excludedRelevance: number;
  /** Every excluded item, structural ones included. */
  excluded: number;
  pending: number;
  unchecked: number;
  /** Items looked at (everything new except the unchecked): «فُحص». */
  checked: number;
  saved: number;
  pages: number;
  acceptedByRule: number;
  acceptedByModel: number;
  acceptedByRuleBasis: Partial<Record<RuleBasis, number>>;
  excludedByReason: Partial<Record<ItemReason, number>>;
}

/** The reasons that read to the customer as «استُبعد لأنه لا يخص طلبك»: the relevance reasons and what a filter of the card rejects. */
const RELEVANCE_REASONS: ReadonlyArray<string> = [...RELEVANCE_REASON_LIST, ...FILTER_REASONS];

function applyOp(logs: Map<string, StageLog>, op: Op): void {
  const log = logs.get(op.stage) ?? (logs.set(op.stage, newStageLog()), logs.get(op.stage)!);
  switch (op.t) {
    case "funded_call": log.fundedCalls += 1; return;
    case "page": {
      const n = op.pages === undefined ? 1 : Math.max(0, Math.floor(op.pages) || 0);
      log.pages += n;
      log.sourceRows += Math.max(0, Math.floor(op.rows_in_page) || 0);
      const s = log.streams.get(op.stream) ?? { cursor: null, ended: false, pages: 0, rows: 0, barren: 0, seen: new Set<string>(), oldest: null, visitedPositions: new Set<string | null>() };
      s.pages += n;
      if (typeof op.oldest_ms === "number" && Number.isFinite(op.oldest_ms)) s.oldest = s.oldest === null ? op.oldest_ms : Math.min(s.oldest, op.oldest_ms);
      for (const k of op.keys ?? []) s.seen.add(k);
      s.rows += Math.max(0, Math.floor(op.rows_in_page) || 0);
      s.cursor = op.cursor_next;
      s.ended = op.ended;
      s.visitedPositions.add(op.cursor_in ?? null);
      log.streams.set(op.stream, s);
      return;
    }
    case "item": {
      // the first appearance of an id wins (a second writer's copy, if one ever exists, is ignored the same way by every reader)
      if (log.items.has(op.id)) return;
      let row = op.row;
      if (op.state === "excluded") { if (log.excludedRowsKept >= AGENT_EXCLUDED_ROWS_KEPT) row = null; else log.excludedRowsKept += 1; }
      log.items.set(op.id, { id: op.id, stage: op.stage, state: op.state, ...(op.by ? { by: op.by } : {}), ...(op.basis ? { basis: op.basis } : {}), ...(op.reason ? { reason: op.reason } : {}), row });
      return;
    }
    case "resolve": {
      const it = log.items.get(op.id);
      if (!it || (it.state !== "pending" && it.state !== "unchecked")) return;
      it.state = op.state;
      if (op.by) it.by = op.by; else delete it.by;
      if (op.reason) it.reason = op.reason; else delete it.reason;
      if (op.basis) it.basis = op.basis; else delete it.basis;
      if (op.state === "accepted" && op.marks && it.row) it.row = { ...it.row, ...op.marks };
      if (op.state === "excluded") { if (log.excludedRowsKept >= AGENT_EXCLUDED_ROWS_KEPT) it.row = null; else log.excludedRowsKept += 1; }
      return;
    }
    case "dup": log.duplicates += Math.max(0, Math.floor(op.n) || 0); return;
    case "alias": {
      for (const id of Array.isArray(op.ids) ? op.ids : []) {
        const k = String(id);
        if (log.items.has(k) || log.aliases.has(k)) continue;
        log.aliases.add(k);
        log.duplicates += 1;
      }
      return;
    }
    case "swap": {
      const out = log.items.get(op.out);
      const inn = log.items.get(op.in);
      // both or neither: an id that is not in the state the swap needs leaves the log as it is (every reader of the log applies the same rule)
      if (!out || !inn || out.state !== "accepted" || inn.state !== "excluded" || inn.reason !== "target_reached" || !inn.row) return;
      out.state = "excluded"; out.reason = "target_reached"; delete out.by; delete out.basis;
      inn.state = "accepted"; inn.by = "rule"; delete inn.reason;
      return;
    }
    case "cells": {
      const it = log.items.get(op.id);
      if (!it || it.state !== "accepted" || !it.row) return;
      for (const [k, v] of Object.entries(op.cells)) if (typeof v === "string" && v.trim() !== "" && String(it.row[k] ?? "").trim() === "") it.row[k] = v;
      return;
    }
    case "clear": {
      const it = log.items.get(op.id);
      if (!it || it.state !== "accepted" || !it.row) return;
      for (const k of op.keys) if (k in it.row) it.row[k] = "";
      return;
    }
    case "stop": log.stop = op.reason; return;
  }
}

/**
 * THE SAVED-ROW FENCE (D-0485 item 4, amendment 1): a rule over a row that was SAVED, applied to every op that could make an item accepted, while a log is read or written, by every reader that is given the plan's fence. A row an OLDER worker saved while it
 * still only marked what the customer's condition now excludes is read as excluded (its reason is the condition's) before any count, resumed target, workbook or billable unit sees it: an `item` op that saves it accepted, a `resolve` that accepts it, and a `swap`
 * that would bring it in (that swap is then not made: the parent it would have replaced stays). Nothing is written to the log: the fence is a pure function of the row and the plan, applied op by op in log order, so every reader folds the same state and a replay equals a live writer.
 */
export type SavedRowFence = ((stageKey: string, row: Row) => ItemReason | null) & {
  /** D-0257 (#788 G2 r1 P0 1): the stage a child stage's rows belong under (the plan's `parent_key`), so a fenced parent's descendants are fenced with it. Absent: no descendant rule. */
  parentStageOf?: (stageKey: string) => string | null;
};

/**
 * D-0257 (#788 G2 r1 P0 2): HISTORY IS KEPT APART FROM VISIBILITY. Fold-local (keyed by the item objects of one fold; never written to the log, never part of a snapshot):
 *  - `slotHolder`: the items that hold a slot in the log AS WRITTEN (accepted by an item/resolve op, or brought in by a committed swap), whatever the fence makes visible;
 *  - `fenced`: the items the fence (or a fenced ancestor) excludes although the log accepted them;
 *  - `fallbackOf`: for a fenced slot holder, the compliant row that stays visible in its place (a swap whose incoming spare is fenced keeps the outgoing parent).
 * A swap is judged on the HISTORY (the outgoing item holds the slot, the incoming one was kept out at the target with its row), exactly as an unfenced reader judges it, for any chain length;
 * visibility then follows: a compliant incoming spare is accepted and ends the slot (the outgoing row, or the fallback still shown for it, is swapped out), a fenced one is not shown and the row shown so far stays.
 */
const slotHolder = new WeakSet<object>();
const fenced = new WeakSet<object>();
const fallbackOf = new WeakMap<object, StoredItem>();
/** D-0498 (#788 G2 r2 P0): the reverse of `fallbackOf`: for a row shown as a fallback, the fenced slot holder it is shown for (a live swap naming the shown row is written for the holder: `liveSwapOf`). */
const holderOfShown = new WeakMap<object, StoredItem>();

function swapOut(it: StoredItem): void { it.state = "excluded"; it.reason = "target_reached"; delete it.by; delete it.basis; }

function applyFenced(logs: Map<string, StageLog>, op: Op, fence: SavedRowFence | undefined): void {
  if (!fence) { applyOp(logs, op); return; }
  if (op.t === "swap") {
    const log = logs.get(op.stage);
    const out = log?.items.get(op.out);
    const inn = log?.items.get(op.in);
    // the HISTORIC rule (applyOp's, read on the log as written): an id not in the state the swap needs leaves the log as it is
    if (!out || !inn || !slotHolder.has(out) || inn.state !== "excluded" || inn.reason !== "target_reached" || !inn.row) return;
    slotHolder.delete(out); slotHolder.add(inn);
    // what was shown for the outgoing slot: the outgoing row itself when visible, else the fallback still shown for it
    const shown = out.state === "accepted" ? out : fallbackOf.get(out);
    fallbackOf.delete(out);
    if (shown) holderOfShown.delete(shown);
    const why = fence(inn.stage, inn.row);
    if (why !== null) {
      // a fenced spare is never shown: it holds the slot in history only (its visible state stays «kept out at the target», as before); the row shown so far stays shown as its fallback
      fenced.add(inn);
      if (shown) { fallbackOf.set(inn, shown); holderOfShown.set(shown, inn); }
      return;
    }
    inn.state = "accepted"; inn.by = "rule"; delete inn.reason; delete inn.basis;
    if (shown) swapOut(shown);
    return;
  }
  applyOp(logs, op);
  if (op.t !== "item" && op.t !== "resolve") return;
  const it = logs.get(op.stage)?.items.get(op.id);
  if (!it || it.state !== "accepted" || !it.row) return;
  slotHolder.add(it);
  const why = fence(it.stage, it.row);
  if (why === null) return;
  it.state = "excluded"; it.reason = why; delete it.by; delete it.basis;
  fenced.add(it);
}

/**
 * D-0498 (#788 G2 r2 P0): A LIVE SWAP IS WRITTEN FOR THE SLOT'S HISTORIC HOLDER. The resumed engine swaps the parent it SEES; when that row is the fallback still shown for a fenced slot holder
 * (history A → fenced B keeps A visible), the swap it writes is resolved to the holder before it is stored (A → C is written B → C), and the same op is applied to memory, so the log as written, a reopened
 * reader and an unfenced reader all bring C in. Only `ItemStore.commit` (a live write) resolves; a replayed old op keeps the history-only check, so an old duplicate A → C never refills a slot.
 */
function liveSwapOf(logs: Map<string, StageLog>, op: Op): Op {
  if (op.t !== "swap") return op;
  const out = logs.get(op.stage)?.items.get(op.out);
  if (!out || slotHolder.has(out)) return op;
  const holder = holderOfShown.get(out);
  return holder ? { ...op, out: holder.id } : op;
}

/**
 * D-0257 (#788 G2 r1 P0 1): A FENCED PARENT TAKES ITS DESCENDANTS WITH IT. A fresh ingest only saves a child under an accepted parent; a row an older worker saved under a parent the fence now excludes is read as excluded too
 * (the parent's reason), and so on down every level, before any count, resumed target, workbook or billable unit sees it. Descendants of a parent that stays visible (also a fallback) are kept. Run after a fold and after each commit.
 */
function fenceDescendants(logs: Map<string, StageLog>, fence: SavedRowFence | undefined): void {
  const parentOf = fence?.parentStageOf;
  if (!parentOf) return;
  for (let changed = true, guard = 0; changed && guard < 32; guard += 1) {
    changed = false;
    for (const [stageKey, log] of logs) {
      const parentStage = parentOf(stageKey);
      if (!parentStage) continue;
      const parents = logs.get(parentStage)?.items;
      if (!parents) continue;
      for (const it of log.items.values()) {
        if (it.state !== "accepted" || !it.row) continue;
        const pid = it.row.parent_id;
        if (pid === undefined || pid === null || pid === "") continue;
        const parent = parents.get(String(pid));
        if (!parent || !fenced.has(parent)) continue;
        it.state = "excluded"; it.reason = parent.reason ?? "filter_reply"; delete it.by; delete it.basis;
        fenced.add(it);
        changed = true;
      }
    }
  }
}

/** Every barren-page counter is derived from the log (a page that added no new item), so a resumed run counts them as the first run did. The page op carries no «new items» field: the engine writes its items in the SAME segment.
 * DT-20261213-dup-place C2: an `alias` op with ids (fresh listings of a business already accepted) in the segment is progress too, exactly as in `commit`. */
export const segmentAdvancedStages = (ops: ReadonlyArray<Op>): Set<string> =>
  new Set(ops.filter((o) => o.t === "item" || (o.t === "alias" && Array.isArray(o.ids) && o.ids.length > 0)).map((o) => o.stage));

export function foldSegments(segments: ReadonlyArray<Segment>, fence?: SavedRowFence): Map<string, StageLog> {
  const logs = new Map<string, StageLog>();
  for (const seg of segments) {
    const advanced = segmentAdvancedStages(seg.ops);
    for (const op of seg.ops) {
      applyFenced(logs, op, fence);
      if (op.t === "page") {
        const s = logs.get(op.stage)!.streams.get(op.stream)!;
        s.barren = advanced.has(op.stage) ? 0 : s.barren + 1;
      }
    }
  }
  fenceDescendants(logs, fence);
  return logs;
}

const segName = (seq: number, writer: string): string => `items/seg_${String(seq).padStart(9, "0")}_${writer}.json`;
const SEG_RE = /^items\/seg_(\d{9})_([a-z0-9]+)\.json$/;

async function mapLimit<T, R>(list: T[], limit: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(list.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, list.length) }, async () => {
    while (next < list.length) { const i = next; next += 1; out[i] = await fn(list[i]); }
  }));
  return out;
}

/** Reads EVERY segment of a mission: the listing first (consistent), then a download of exactly the names it returned (immutable objects: never stale). An unreadable segment is an error, never a silent gap. */
export async function loadSegments(store: AgentStore, missionId: string): Promise<Segment[]> {
  const listed = (await store.listFiles(missionId, "items")).filter((f) => SEG_RE.test(f.name));
  const segments = await mapLimit(listed, 6, async (f) => {
    let last: unknown = null;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const raw = await store.getFile(missionId, f.name);
        if (raw === null) { last = new Error("missing"); continue; }
        const parsed = JSON.parse(raw) as Segment;
        if (parsed && parsed.v === 1 && Array.isArray(parsed.ops) && Number.isFinite(parsed.seq)) return parsed;
        last = new Error("not a segment");
      } catch (e) { last = e; }
    }
    throw new Error(`item segment ${f.name} could not be read (${String((last as Error)?.message ?? last).slice(0, 80)})`);
  });
  return segments.sort((a, b) => (a.seq - b.seq) || (a.writer < b.writer ? -1 : a.writer > b.writer ? 1 : 0));
}

export interface ItemSnapshot {
  segments: number;
  /** Highest segment number seen. */
  lastSeq: number;
  stage(key: string): StageLog;
  counts(key: string): StageCounts;
  /** The first `limit` accepted rows of a stage, in log order: what the customer's file is built from. */
  acceptedRows(key: string, limit?: number): Row[];
  excludedItems(key: string): StoredItem[];
  pendingItems(key: string): StoredItem[];
  uncheckedItems(key: string): StoredItem[];
}

function viewOf(logs: Map<string, StageLog>, segments: number, lastSeq: number): ItemSnapshot {
  const stage = (key: string): StageLog => logs.get(key) ?? newStageLog();
  const by = (key: string, state: ItemState): StoredItem[] => [...stage(key).items.values()].filter((i) => i.state === state);
  return {
    segments, lastSeq, stage,
    counts(key) {
      const log = stage(key);
      const c: StageCounts = { found: 0, new: log.items.size, duplicates: log.duplicates, accepted: 0, excludedRelevance: 0, excluded: 0, pending: 0, unchecked: 0, checked: 0, saved: 0, pages: log.pages, acceptedByRule: 0, acceptedByModel: 0, acceptedByRuleBasis: {}, excludedByReason: {} };
      for (const it of log.items.values()) {
        if (it.state === "accepted") {
          c.accepted += 1;
          if (it.by === "model") c.acceptedByModel += 1;
          else { c.acceptedByRule += 1; if (it.basis) c.acceptedByRuleBasis[it.basis] = (c.acceptedByRuleBasis[it.basis] ?? 0) + 1; }
        } else if (it.state === "excluded") {
          c.excluded += 1;
          if (it.reason) { c.excludedByReason[it.reason] = (c.excludedByReason[it.reason] ?? 0) + 1; if (RELEVANCE_REASONS.includes(it.reason)) c.excludedRelevance += 1; }
        } else if (it.state === "pending") c.pending += 1;
        else c.unchecked += 1;
      }
      c.found = c.new + c.duplicates;
      c.checked = c.new - c.unchecked;
      c.saved = c.accepted;
      return c;
    },
    acceptedRows(key, limit = Number.POSITIVE_INFINITY) {
      const out: Row[] = [];
      for (const it of stage(key).items.values()) { if (out.length >= limit) break; if (it.state === "accepted" && it.row) out.push(it.row); }
      return out;
    },
    excludedItems: (key) => by(key, "excluded"),
    pendingItems: (key) => by(key, "pending"),
    uncheckedItems: (key) => by(key, "unchecked"),
  };
}

/** A fresh reading of the whole log from storage, independent of any writer's memory: what the settlement and the files are built from. */
export async function readSnapshot(store: AgentStore, missionId: string, fence?: SavedRowFence): Promise<ItemSnapshot> {
  const segments = await loadSegments(store, missionId);
  return viewOf(foldSegments(segments, fence), segments.length, segments.reduce((m, s) => Math.max(m, s.seq), 0));
}

export const newWriterId = (): string => randomBytes(4).toString("hex");

/**
 * The writer's handle on the log. Its memory is the fold of every segment it has read or written (it applies an op to memory only AFTER the segment holding it was stored, so memory is never ahead of storage). One
 * writer per mission at a time is the normal case; a second one (a worker that took over a mission whose old worker is still finishing) writes segments under its own name, never over anything.
 */
export class ItemStore {
  private logs = new Map<string, StageLog>();
  private seq = 0;
  private segments = 0;
  private chain: Promise<unknown> = Promise.resolve();

  private constructor(private readonly store: AgentStore, readonly missionId: string, readonly writerId: string, private readonly fence?: SavedRowFence) {}

  /** Opens the log: reads every existing segment (a resumed mission continues from them). `legacy` lists stages whose rows an older version of the worker kept in `rows/<stage>.json`: imported once, only when the stage has no item yet. */
  static async open(store: AgentStore, missionId: string, options: { writerId?: string; legacyStages?: ReadonlyArray<string>; fence?: SavedRowFence } = {}): Promise<ItemStore> {
    const s = new ItemStore(store, missionId, options.writerId ?? newWriterId(), options.fence);
    const segments = await loadSegments(store, missionId);
    s.logs = foldSegments(segments, options.fence);
    s.segments = segments.length;
    s.seq = segments.reduce((m, x) => Math.max(m, x.seq), 0);
    for (const key of options.legacyStages ?? []) {
      if ((s.logs.get(key)?.items.size ?? 0) > 0) continue;
      let rows: Row[] = [];
      try { const raw = await store.getFile(missionId, `rows/${key}.json`); rows = raw ? (JSON.parse(raw) as Row[]) : []; } catch { rows = []; }
      const ops: Op[] = rows.filter((r) => r && typeof r === "object" && String(r.id ?? "").trim()).map((row) => ({ t: "item" as const, stage: key, id: String(row.id).trim(), state: "accepted" as const, by: "legacy" as const, row }));
      if (ops.length > 0) await s.commit(ops);
    }
    return s;
  }

  /** Runs `fn` alone: the checks of a batch, the review and the commit of one stage happen one after another, so the memory a batch is checked against is the memory its commit extends. */
  exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn);
    this.chain = run.catch(() => undefined);
    return run;
  }

  /** Appends ONE segment holding `ops` (create-only, retried, idempotent by its path), then applies them to memory. Throws when the segment cannot be stored: memory is then unchanged and nothing was lost. */
  async commit(input: Op[]): Promise<void> {
    if (input.length === 0) return;
    // D-0498: a live swap that names a fallback shown for a fenced slot holder is written for the holder (the same ops are stored and applied)
    const ops = this.fence ? input.map((op) => liveSwapOf(this.logs, op)) : input;
    const seq = this.seq + 1;
    const path = segName(seq, this.writerId);
    const body = JSON.stringify({ v: 1, seq, writer: this.writerId, at: new Date().toISOString(), ops } satisfies Segment);
    let last: unknown = null;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try { await this.store.putNew(this.missionId, path, body, "application/json"); last = null; break; } catch (e) { last = e; }
    }
    if (last) throw new Error(`item segment not stored: ${String((last as Error)?.message ?? last).slice(0, 120)}`);
    this.seq = seq;
    this.segments += 1;
    for (const op of ops) applyFenced(this.logs, op, this.fence);
    fenceDescendants(this.logs, this.fence);
    // barren pages: a page whose segment added no item of its stage
    const added = segmentAdvancedStages(ops);
    for (const op of ops) if (op.t === "page") { const st = this.logs.get(op.stage)!.streams.get(op.stream)!; st.barren = added.has(op.stage) ? 0 : st.barren + 1; }
  }

  private view(): ItemSnapshot { return viewOf(this.logs, this.segments, this.seq); }
  stage(key: string): StageLog { return this.view().stage(key); }
  has(stageKey: string, id: string): boolean { return this.logs.get(stageKey)?.items.has(id) ?? false; }
  /** DT-20261213-dup-place C2: a listing id recorded as the same business as an accepted place (`alias` op). */
  isAlias(stageKey: string, id: string): boolean { return this.logs.get(stageKey)?.aliases.has(id) ?? false; }
  item(stageKey: string, id: string): StoredItem | undefined { return this.logs.get(stageKey)?.items.get(id); }
  counts(key: string): StageCounts { return this.view().counts(key); }
  acceptedRows(key: string, limit?: number): Row[] { return this.view().acceptedRows(key, limit); }
  acceptedIds(key: string): string[] { return [...(this.logs.get(key)?.items.values() ?? [])].filter((i) => i.state === "accepted").map((i) => i.id); }
  excludedItems(key: string): StoredItem[] { return this.view().excludedItems(key); }
  pendingItems(key: string): StoredItem[] { return this.view().pendingItems(key); }
  uncheckedItems(key: string): StoredItem[] { return this.view().uncheckedItems(key); }
  streamState(stageKey: string, stream: string): StreamState | null { return this.logs.get(stageKey)?.streams.get(stream) ?? null; }
  /** The streams of a stage in the order they were first read (the windows of a read that walks back through the period are «w:<day>» streams). */
  streamKeys(stageKey: string): string[] { return [...(this.logs.get(stageKey)?.streams.keys() ?? [])]; }
  stopReason(stageKey: string): StopReason | null { return this.logs.get(stageKey)?.stop ?? null; }
  segmentCount(): number { return this.segments; }
  snapshotOfMemory(): ItemSnapshot { return this.view(); }

  /** A best-effort copy of a stage's accepted rows in `rows/<stage>.json` (the admin's and the older tools' habit). Never read by this code to decide anything: it may be stale, and a failure to write it is ignored. */
  async mirror(stageKey: string): Promise<void> {
    try {
      const rows = this.acceptedRows(stageKey).map(({ [COMPANY_EVIDENCE_KEY]: _, ...rest }) => rest);
      await this.store.putFile(this.missionId, `rows/${stageKey}.json`, JSON.stringify(rows), "application/json");
    } catch { /* a mirror is a convenience, never a requirement */ }
  }
}

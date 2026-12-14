"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { adminFetch } from "@/lib/adminApi";
import { formatAr } from "@/lib/arabicDigits";
import { ConfirmDialog } from "@/components/admin/ConfirmDialog";
import { GRANT_REASONS, HARD_REFUSALS, defaultPendingStore, sendWithAdminFetch, type Answer, type PendingAttempt, type PendingStore, type Sender } from "@/components/admin/WelcomeGrantDialogs";

/**
 * DT-20261214-welcome-grant-admin / W3b: the bulk grant dialog of the «منح الترحيب» tab (UI-SPEC 3.3, PLAN-W-v2 P2-11, Q6).
 * It only CALLS the frozen W3a routes (bulk/preview, bulk/run). The server owns every rule and every sentence: a refusal shows the route's own `messageAr`, never a code.
 * - The accounts come from the tab's own read route (masked e-mail, ids): the preview answers with ids only, so the masked address of every line is looked up here by id.
 *   No full e-mail exists anywhere in this file; a value that is not in the masked form is never shown.
 * - The run route has NO request id: the one-shot token is the guard. The first send of a token starts it; EVERY later send of the same token (a lost answer, a 5xx, a stop that can be fixed)
 *   is `resume: true`, which never starts again and replays the accounts already granted (0 new ledger rows). The marker is kept at TAB level (memory + sessionStorage) per list hash
 *   and cleared only when the token is finished or useless (done, or a refusal that needs a NEW preview).
 * - A list that is not confirmed yet cannot run: the dialog shows the list hash (copy), the masked list (copy) and «بعد التأكيد اعمل معاينة جديدة».
 * This file holds the only POSTs of the bulk grant (WelcomeGrantsView.tsx stays read only and only opens this dialog).
 */

export const BULK_PREVIEW_PATH = "/api/admin/welcome-grants/bulk/preview";
export const BULK_RUN_PATH = "/api/admin/welcome-grants/bulk/run";
export const BULK_LIST_PATH = "/api/admin/welcome-grants";
export const BULK_MAX = 50;
export const BULK_DEFAULT_REASON = "eligible_old_account";
export const LIST_HASH_RE = /^[0-9a-f]{64}$/;
/** Server sentences copied word for word (drift-tested against adminWelcomeBulk.ts / UI-SPEC 3.5). */
export const NOT_CONFIRMED_AR = "هذه القائمة لم تُعتمد بعد. انسخ بصمة القائمة وأرسلها للاعتماد، وبعد التأكيد اعمل معاينة جديدة.";
export const EXPIRED_AR = "انتهت صلاحية هذه المعاينة (١٠ دقائق) أو تغيّرت القائمة؛ أعد المعاينة قبل التنفيذ.";
export const AFTER_CONFIRM_AR = "بعد وصول التأكيد اعمل معاينة جديدة، ثم نفّذ خلال ١٠ دقائق من تلك المعاينة.";
export const TOKEN_BADGE_AR = "رمز المعاينة صالح لمدة ١٠ دقائق فقط.";
const NETWORK_AR = "انقطع الاتصال بالخادم، ولا نعرف إن كانت العملية تمت. اضغط «أكمل التنفيذ» بأمان؛ المنح التي تمت لا تتكرر.";
const UNKNOWN_AR = "لم يصل رد واضح من الخادم، ولا نعرف إن كانت العملية تمت. اضغط «أكمل التنفيذ» بأمان؛ المنح التي تمت لا تتكرر.";
const PREVIEW_UNKNOWN_AR = "لم يصل رد واضح من الخادم. أعد المعاينة.";
const LOAD_FAIL_AR = "تعذّر تحميل قائمة الحسابات. أعد المحاولة.";
const EMPTY_AR = "لا توجد حسابات قديمة مؤهلة في هذا النطاق الزمني.";
const REOPEN_BULK_AR = "محاولة سابقة لهذه القائمة لم تكتمل؛ سنكمل نفس القائمة، والحسابات التي مُنحت من قبل لا تُمنح مرة ثانية.";
const UNKNOWN_ACCOUNT_AR = "حساب غير ظاهر في القائمة";
const COPY_FAIL_AR = "تعذّر النسخ تلقائيًا؛ حدّد النص يدويًا وانسخه.";

/** The refusals after which the token is finished or useless: a NEW preview is the only way on (the kept marker goes). */
export const REPREVIEW_REASONS: ReadonlySet<string> = new Set(["token_mismatch", "token_expired", "list_not_confirmed", "bad_list_hash"]);
/** Nothing the admin can change helps: «إغلاق» only. Same set as W2c plus the list-wide `disabled` already in it. */
export const isHardBulk = (reason: string): boolean => HARD_REFUSALS.has(reason);

// ---------- masked e-mail and message safety ----------
/** The masked form the server makes (first character, three stars, the domain), or the bare «***» of an unreadable address. Anything else is never shown. */
export const isMasked = (s: unknown): s is string => typeof s === "string" && (s === "***" || /^[^@\s]\*\*\*@[^@\s]+$/u.test(s));
/** One line's address: the masked one from the tab's rows, or a neutral label. Never the id, never anything that looks like a full address. */
export const maskedLabel = (email: unknown): string => (isMasked(email) ? email : UNKNOWN_ACCOUNT_AR);
const EMAIL_IN_TEXT = /[^\s@<>()"',;]+@[^\s@<>()"',;]+/g;
/** A server sentence with any address-like text replaced by «***» (defence in depth: the routes already send fixed sentences). */
export const plainMsg = (v: unknown): string => (typeof v === "string" ? v.replace(EMAIL_IN_TEXT, "***") : "");

// ---------- the accounts of the preview ----------
export interface BulkRow { id: string; email: string }
export interface RangeArgs { range: string; from?: string; to?: string }
/** The tab's read route, asked for the OLD accounts (the group «غير مؤهل: قبل تاريخ البدء») in the tab's chosen date range, one page of at most 50. */
export function candidatesUrl(r: RangeArgs): string {
  const p = new URLSearchParams({ status: "not_eligible", reason: "before_from", range: r.range || "all", dateBy: "signup", page: "1", pageSize: String(BULK_MAX), q: "" });
  if (r.range === "custom") { if (r.from) p.set("from", r.from); if (r.to) p.set("to", r.to); }
  return `${BULK_LIST_PATH}?${p}`;
}
export interface Candidates { rows: BulkRow[]; total: number }
export type LoadRows = (url: string) => Promise<unknown>;
export const defaultLoadRows: LoadRows = (url) => adminFetch(url);
/** Rows with a UUID-shaped id only; the e-mail is kept only when it is in the masked form (else a neutral label is shown later). */
export function readCandidates(body: any): Candidates | null {
  if (!body || !Array.isArray(body.rows)) return null;
  const rows: BulkRow[] = [];
  const seen = new Set<string>();
  for (const r of body.rows) {
    const id = typeof r?.id === "string" ? r.id.toLowerCase() : "";
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id) || seen.has(id)) continue;
    seen.add(id);
    rows.push({ id, email: maskedLabel(r?.email) });
  }
  return { rows: rows.slice(0, BULK_MAX), total: typeof body.total === "number" ? body.total : rows.length };
}
export const truncatedNote = (c: Candidates): string | null => (c.total > c.rows.length ? `تظهر أول ${formatAr(c.rows.length)} حسابًا فقط من ${formatAr(c.total)}؛ نفّذ هذه الدفعة ثم أعد المعاينة للدفعة التالية.` : null);

// ---------- the preview ----------
export interface SkippedView { userId: string; reason: string; messageAr: string }
export interface PreviewView { listHash: string; userIds: string[]; count: number; points: number; pointsEach: number | null; remainingToday: number | null; confirmed: boolean; expiresAt: string; skipped: SkippedView[] }
export type PreviewResult = { kind: "ok"; p: PreviewView } | { kind: "refused"; reason: string; messageAr: string; skipped: SkippedView[] } | { kind: "retry"; messageAr: string };
const readSkipped = (v: unknown): SkippedView[] => (Array.isArray(v) ? v.filter((s: any) => typeof s?.userId === "string" && typeof s?.messageAr === "string").map((s: any) => ({ userId: s.userId.toLowerCase(), reason: typeof s.reason === "string" ? s.reason : "", messageAr: plainMsg(s.messageAr) })) : []);

export function interpretPreview(a: Answer): PreviewResult {
  if (a.kind === "network") return { kind: "retry", messageAr: PREVIEW_UNKNOWN_AR };
  const b = a.body ?? {};
  if (b.ok === true) {
    const ids: unknown = b.userIds;
    const good = typeof b.listHash === "string" && LIST_HASH_RE.test(b.listHash) && Array.isArray(ids) && ids.length >= 1 && ids.length <= BULK_MAX && ids.every((x) => typeof x === "string")
      && b.count === ids.length && typeof b.points === "number" && typeof b.expiresAt === "string" && Number.isFinite(Date.parse(b.expiresAt));
    if (!good) return { kind: "retry", messageAr: PREVIEW_UNKNOWN_AR };
    return { kind: "ok", p: { listHash: b.listHash, userIds: (ids as string[]).map((x) => x.toLowerCase()), count: b.count, points: b.points, pointsEach: typeof b.pointsEach === "number" ? b.pointsEach : null, remainingToday: typeof b.remainingToday === "number" ? b.remainingToday : null, confirmed: b.confirmed === true, expiresAt: b.expiresAt, skipped: readSkipped(b.skipped) } };
  }
  if (typeof b.messageAr === "string" && b.messageAr) return { kind: "refused", reason: typeof b.reason === "string" ? b.reason : "failed", messageAr: plainMsg(b.messageAr), skipped: readSkipped(b.skipped) };
  if ((a.status === 401 || a.status === 403) && typeof b.error === "string" && b.error) return { kind: "refused", reason: "not_admin", messageAr: plainMsg(b.error), skipped: [] };
  return { kind: "retry", messageAr: PREVIEW_UNKNOWN_AR };
}
export const previewBody = (userIds: string[]) => ({ userIds });
/** The three facts the buttons depend on. `expired` is advisory (the server decides); it never blocks a token that was already started (a resume has its own 15-minute window). */
export function previewState(p: PreviewView, nowMs: number, resuming: boolean) {
  const expired = !resuming && nowMs >= Date.parse(p.expiresAt);
  const overCap = p.remainingToday !== null && p.count > p.remainingToday;
  return { expired, overCap, needsConfirmation: !p.confirmed && !resuming };
}

// ---------- the run ----------
export interface RunFields { listHash: string; userIds: string[]; reasonCode: string; note: string; overrideCap: boolean; overrideReason: string }
/** `resume` is sent only for a token that was already used. The body carries ids and the admin's choices; the admin id comes from the session on the server. */
export function runBody(f: RunFields, resume: boolean) {
  return { listHash: f.listHash, userIds: f.userIds, reasonCode: f.reasonCode, note: f.note, overrideCap: f.overrideCap, overrideReason: f.overrideCap ? f.overrideReason : "", resume };
}
const filled = (s: string) => s.trim() !== "";
export function runCanSubmit(f: { reason: string; note: string; capShown: boolean; override: boolean; overrideReason: string; blocked: boolean; working: boolean }): boolean {
  if (f.blocked || f.working || !filled(f.reason)) return false;
  if (f.reason === "other" && !filled(f.note)) return false;
  if (f.capShown && f.override && !filled(f.overrideReason)) return false;
  return true;
}
export interface RunCounts { granted: number; replayed: number; overCap: number; notAttempted: number; refused: SkippedView[] }
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0);
const readCounts = (b: any): RunCounts => ({ granted: num(b?.granted), replayed: num(b?.replayed), overCap: num(b?.overCap), notAttempted: num(b?.notAttempted), refused: readSkipped(b?.refused) });
export type RunResult =
  | { kind: "done"; messageAr: string; counts: RunCounts }
  /** The server decided (below 500) and stopped: `repreview` = a NEW preview is the only way on, `hard` = «إغلاق» only, else the admin can fix a field and press «أكمل التنفيذ». */
  | { kind: "stopped"; reason: string; messageAr: string; counts: RunCounts; repreview: boolean; hard: boolean }
  /** 5xx, network, unreadable: the outcome is unknown; the next send resumes. */
  | { kind: "unknown"; messageAr: string; counts: RunCounts | null };
export function interpretRun(a: Answer): RunResult {
  if (a.kind === "network") return { kind: "unknown", messageAr: NETWORK_AR, counts: null };
  const b = a.body ?? {};
  const hasMsg = typeof b.messageAr === "string" && b.messageAr !== "";
  const hasCounts = typeof b.granted === "number" && typeof b.notAttempted === "number";
  if (b.ok === true && hasMsg && hasCounts) return { kind: "done", messageAr: plainMsg(b.messageAr), counts: readCounts(b) };
  if (b.ok === true) return { kind: "unknown", messageAr: UNKNOWN_AR, counts: null };
  if (hasMsg && a.status < 500) {
    const reason = typeof b.reason === "string" ? b.reason : "failed";
    return { kind: "stopped", reason, messageAr: plainMsg(b.messageAr), counts: readCounts(b), repreview: REPREVIEW_REASONS.has(reason), hard: isHardBulk(reason) };
  }
  if (hasMsg) return { kind: "unknown", messageAr: plainMsg(b.messageAr), counts: hasCounts ? readCounts(b) : null };
  if ((a.status === 401 || a.status === 403) && typeof b.error === "string" && b.error) return { kind: "stopped", reason: "not_admin", messageAr: plainMsg(b.error), counts: readCounts(null), repreview: false, hard: true };
  return { kind: "unknown", messageAr: UNKNOWN_AR, counts: null };
}
export const bulkPendingKey = (listHash: string) => `wg-bulk-pending:${listHash}`;

/**
 * One token's run. `submit` returns null while a request runs (a double click is one POST). The marker is written BEFORE the first send and kept on every unknown or fixable outcome,
 * so every later send (also after closing and reopening the dialog) is `resume: true`. It is cleared when the run is done or the token needs a NEW preview.
 */
export function createBulkRunFlow(deps: { send: Sender; store?: PendingStore; key?: string }) {
  const kept = deps.store && deps.key ? deps.store.get(deps.key) : null;
  let started = kept !== null;
  let inFlight = false;
  return {
    /** The attempt found at creation (a reopened dialog), or null. */
    pending: kept,
    /** True once the token has been sent: the next send resumes. */
    isResume: () => started,
    submit(fields: RunFields): Promise<RunResult> | null {
      if (inFlight) return null;
      inFlight = true;
      const resume = started;
      started = true;
      if (deps.store && deps.key) deps.store.set(deps.key, { id: fields.listHash, body: { ...fields } });
      return deps.send(BULK_RUN_PATH, runBody(fields, resume)).then(interpretRun, () => interpretRun({ kind: "network" })).then((r) => {
        if (r.kind === "done" || (r.kind === "stopped" && r.repreview)) { started = false; if (deps.store && deps.key) deps.store.clear(deps.key); }
        return r;
      }).finally(() => { inFlight = false; });
    },
  };
}

// ---------- the text for the approval ----------
/** What the admin copies and sends for the approval: the hash (Latin characters, never converted), the count and the masked list. */
export function approvalText(p: { listHash: string; count: number }, lines: string[]): string {
  return [`بصمة القائمة: ${p.listHash}`, `عدد الحسابات: ${p.count}`, ...lines].join("\n");
}
export const defaultCopy = async (text: string): Promise<boolean> => {
  try { if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) { await navigator.clipboard.writeText(text); return true; } } catch { /* fall through */ }
  return false;
};

// ---------- the dialog ----------
export interface BulkDone { granted: number; refused: number; messageAr: string }
interface BulkDeps { send?: Sender; load?: LoadRows; store?: PendingStore; copy?: (text: string) => Promise<boolean>; now?: () => number; tickMs?: number }
type Phase =
  | { k: "loading" }
  | { k: "empty" }
  | { k: "failed"; messageAr: string }
  | { k: "refused"; messageAr: string; hard: boolean; skipped: SkippedView[] }
  | { k: "preview"; p: PreviewView }
  | { k: "report"; r: Extract<RunResult, { kind: "done" | "stopped" }>; p: PreviewView };

const FIELD = "min-h-11 w-full rounded-xl border border-ln bg-bg px-3 text-base text-ink outline-none disabled:opacity-60";
const BOX = { background: "color-mix(in oklab, var(--bad) 8%, transparent)" };
const Field = ({ label, children }: { label: string; children: ReactNode }) => <label className="flex flex-col gap-1.5"><span className="text-xs text-mut">{label}</span>{children}</label>;
const Alert = ({ children, testId }: { children: ReactNode; testId?: string }) => <p role="alert" data-testid={testId} className="m-0 rounded-[14px] border border-bad/40 px-3.5 py-3 text-[13px] leading-[1.8] text-bad" style={BOX}>{children}</p>;
const Note = ({ children, testId }: { children: ReactNode; testId?: string }) => <p role="status" data-testid={testId} className="m-0 rounded-[14px] border border-ln2 px-3.5 py-2.5 text-[13px] leading-[1.8] text-ink">{children}</p>;
const Check = ({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) => (
  <label className="flex min-h-11 items-center gap-2.5 text-[13px] text-ink"><input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} className="h-5 w-5 shrink-0" />{label}</label>
);
const LINK_BTN = "min-h-11 cursor-pointer rounded-full border border-ln2 bg-transparent px-4 text-[13px] font-semibold text-ink disabled:opacity-50";
const Stat = ({ k, v, testId }: { k: string; v: string; testId?: string }) => <div data-testid={testId} className="flex flex-col gap-1 rounded-xl bg-sf2 p-3"><span className="text-[11px] text-mut">{k}</span><span className="font-display text-[22px] leading-none text-ink">{v}</span></div>;
const Line = ({ label, msg }: { label: string; msg?: string }) => (
  <li className="flex flex-col gap-0.5 border-b border-ln px-3 py-2 text-[13px] last:border-b-0"><bdi dir="ltr" className="truncate text-start font-medium text-ink">{label}</bdi>{msg && <span className="text-xs leading-[1.7] text-mut">{msg}</span>}</li>
);
const str = (v: unknown) => (typeof v === "string" ? v : "");

/** UI-SPEC 3.3 «منح جماعي للحسابات المؤهلة». Mount it only while open (a new `key` per opening). It reads the accounts, makes the preview, shows it, runs it once and reports. */
export function BulkGrantDialog({ range, enabled = true, onClose, onChanged, send = sendWithAdminFetch, load = defaultLoadRows, store = defaultPendingStore, copy = defaultCopy, now = Date.now, tickMs = 5000 }: { range: RangeArgs; enabled?: boolean; onClose: () => void; onChanged?: (d: BulkDone) => void } & BulkDeps) {
  const [phase, setPhase] = useState<Phase>({ k: "loading" });
  const [labels, setLabels] = useState<Map<string, string>>(new Map());
  const [truncated, setTruncated] = useState<string | null>(null);
  const [reason, setReason] = useState(BULK_DEFAULT_REASON);
  const [note, setNote] = useState("");
  const [override, setOverride] = useState(false);
  const [overrideReason, setOverrideReason] = useState("");
  const [capSeen, setCapSeen] = useState(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [partial, setPartial] = useState<RunCounts | null>(null);
  const [resuming, setResuming] = useState(false);
  const [keptNotice, setKeptNotice] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const alive = useRef(true);
  const began = useRef(false);
  const busy = useRef(false);
  const flow = useRef<ReturnType<typeof createBulkRunFlow> | null>(null);
  const changed = useRef(false);

  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => { const t = setInterval(() => setTick((n) => n + 1), tickMs); return () => clearInterval(t); }, [tickMs]);

  /** Read the accounts, then ONE preview. A second press while one runs does nothing. */
  const begin = async () => {
    if (busy.current) return;
    busy.current = true;
    setPhase({ k: "loading" }); setError(null); setPartial(null); setCopied(null);
    try {
      let cands: Candidates | null = null;
      try { cands = readCandidates(await load(candidatesUrl(range))); } catch { cands = null; }
      if (!alive.current) return;
      if (!cands) { setPhase({ k: "failed", messageAr: LOAD_FAIL_AR }); return; }
      setLabels(new Map(cands.rows.map((r) => [r.id, r.email])));
      setTruncated(truncatedNote(cands));
      if (cands.rows.length === 0) { setPhase({ k: "empty" }); return; }
      const res = interpretPreview(await send(BULK_PREVIEW_PATH, previewBody(cands.rows.map((r) => r.id))).catch((): Answer => ({ kind: "network" })));
      if (!alive.current) return;
      if (res.kind === "retry") { setPhase({ k: "failed", messageAr: res.messageAr }); return; }
      if (res.kind === "refused") { setPhase({ k: "refused", messageAr: res.messageAr, hard: isHardBulk(res.reason), skipped: res.skipped }); return; }
      const f = createBulkRunFlow({ send, store, key: bulkPendingKey(res.p.listHash) });
      flow.current = f;
      setResuming(f.isResume());
      setKeptNotice(f.pending !== null);
      const kept: Record<string, unknown> | null = f.pending?.body ?? null;
      if (kept) { setReason(str(kept.reasonCode) || BULK_DEFAULT_REASON); setNote(str(kept.note)); setOverride(kept.overrideCap === true); setOverrideReason(str(kept.overrideReason)); setCapSeen(kept.overrideCap === true); }
      setPhase({ k: "preview", p: res.p });
    } finally { busy.current = false; }
  };
  useEffect(() => { if (!began.current) { began.current = true; void begin(); } }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const label = (id: string) => labels.get(id.toLowerCase()) ?? UNKNOWN_ACCOUNT_AR;
  const p = phase.k === "preview" || phase.k === "report" ? phase.p : null;
  const st = p ? previewState(p, now(), resuming) : null;
  void tick;
  const capShown = !!p && (capSeen || (st?.overCap ?? false));
  const blocked = !p || phase.k !== "preview" || !enabled || st!.expired || st!.needsConfirmation;

  const run = async () => {
    if (!p || !flow.current || phase.k !== "preview") return;
    if (previewState(p, now(), flow.current.isResume()).expired || (!p.confirmed && !flow.current.isResume())) return;
    const pr = flow.current.submit({ listHash: p.listHash, userIds: p.userIds, reasonCode: reason, note: note.trim(), overrideCap: capShown && override, overrideReason: overrideReason.trim() });
    if (!pr) return;
    setWorking(true); setError(null);
    const r = await pr;
    if (!alive.current) return;
    setWorking(false);
    setResuming(flow.current.isResume());
    if (r.kind === "unknown") { setError(r.messageAr); setPartial(r.counts); return; }
    if (r.counts.granted + r.counts.replayed > 0 && !changed.current) { changed.current = true; onChanged?.({ granted: r.counts.granted + r.counts.replayed, refused: r.counts.refused.length, messageAr: r.messageAr }); }
    if (r.kind === "done" || r.repreview || r.hard) { setPhase({ k: "report", r, p }); return; }
    if (r.reason === "daily_cap") setCapSeen(true);
    setPartial(r.counts); setError(r.messageAr);
  };

  const copyText = async (what: "hash" | "list") => {
    if (!p) return;
    const text = what === "hash" ? p.listHash : approvalText(p, p.userIds.map(label));
    const okc = await copy(text).catch(() => false);
    if (alive.current) setCopied(okc ? (what === "hash" ? "تم نسخ بصمة القائمة." : "تم نسخ بصمة القائمة والقائمة المقنّعة.") : COPY_FAIL_AR);
  };

  const closeLabel = phase.k === "preview" ? "إلغاء" : "إغلاق";
  const wrap = (body: ReactNode, extra: { confirm?: boolean; confirmLabel?: string; disabled?: boolean } = {}) => (
    <ConfirmDialog open title="منح جماعي للحسابات المؤهلة" cancelLabel={closeLabel} hideConfirm={!extra.confirm} confirmLabel={extra.confirmLabel ?? "تنفيذ"} working={working} error={phase.k === "preview" ? error : null}
      confirmDisabled={extra.disabled ?? true} onConfirm={() => { void run(); }} onCancel={onClose} body={body} />
  );
  const again = <button type="button" onClick={() => { void begin(); }} className={LINK_BTN} data-testid="wg-bulk-again">معاينة جديدة</button>;

  if (phase.k === "loading") return wrap(<p role="status" data-testid="wg-bulk-loading" className="m-0 text-[13px] text-mut">جارٍ قراءة الحسابات وتجهيز المعاينة…</p>);
  if (phase.k === "empty") return wrap(<Note testId="wg-bulk-empty">{EMPTY_AR}</Note>);
  if (phase.k === "failed") return wrap(<div className="flex flex-col gap-3"><Alert testId="wg-bulk-failed">{phase.messageAr}</Alert><div>{again}</div></div>);
  if (phase.k === "refused") {
    return wrap(
      <div className="flex flex-col gap-3">
        <Alert testId="wg-bulk-refusal">{phase.messageAr}</Alert>
        {phase.skipped.length > 0 && <ul data-testid="wg-bulk-skipped" className="m-0 max-h-48 list-none overflow-y-auto rounded-xl border border-ln p-0">{phase.skipped.map((s) => <Line key={s.userId} label={label(s.userId)} msg={s.messageAr} />)}</ul>}
        {!phase.hard && <div>{again}</div>}
      </div>,
    );
  }

  if (phase.k === "report") {
    const r = phase.r;
    const okN = r.counts.granted + r.counts.replayed;
    const failedLines = [...r.counts.refused, ...phase.p.skipped];
    return wrap(
      <div className="flex flex-col gap-3" data-testid="wg-bulk-report">
        <Note testId="wg-bulk-summary">{`تم المنح بنجاح: ${formatAr(okN)} · مرفوض/متخطى: ${formatAr(failedLines.length)}`}</Note>
        {r.kind === "stopped" && <Alert testId="wg-bulk-stop">{r.messageAr}</Alert>}
        {r.counts.notAttempted > 0 && <p className="m-0 text-[13px] text-mut" data-testid="wg-bulk-notattempted">{`لم يُنفَّذ بعد: ${formatAr(r.counts.notAttempted)} حساب.`}</p>}
        {r.counts.overCap > 0 && <p className="m-0 text-[13px] text-mut">{`منها ${formatAr(r.counts.overCap)} حساب بعد تجاوز الحد اليومي.`}</p>}
        {failedLines.length > 0 && <ul data-testid="wg-bulk-refused" className="m-0 max-h-48 list-none overflow-y-auto rounded-xl border border-ln p-0">{failedLines.map((s) => <Line key={`${s.userId}:${s.reason}`} label={label(s.userId)} msg={s.messageAr} />)}</ul>}
        {r.kind === "stopped" && r.repreview && <div>{again}</div>}
      </div>,
    );
  }

  const pv = phase.p;
  const s = st!;
  const lines = pv.userIds.map(label);
  const confirmLabel = `تنفيذ المنح الجماعي لـ ${formatAr(pv.count)} حساب`;
  return wrap(
    <div className="flex flex-col gap-3" data-testid="wg-bulk-preview">
      {keptNotice && resuming && <Note testId="wg-bulk-kept">{REOPEN_BULK_AR}</Note>}
      {!enabled && <Alert testId="wg-bulk-off">منحة الترحيب متوقفة حاليًا من الإعدادات، ولا يمكن تجاوز هذا الإيقاف.</Alert>}
      <div className="grid grid-cols-2 gap-2">
        <Stat k="حسابات مؤهلة (الحد الأقصى ٥٠)" v={formatAr(pv.count)} testId="wg-bulk-count" />
        <Stat k="إجمالي النقاط" v={formatAr(pv.points)} testId="wg-bulk-points" />
      </div>
      {pv.remainingToday !== null && (
        <div data-testid="wg-bulk-cap" className="rounded-xl bg-sf2 p-3 text-[13px] leading-[1.8] text-ink">
          {`سيستخدم ${formatAr(pv.count)} من أصل ${formatAr(pv.remainingToday)} المتبقية اليوم`}
          {s.overCap && <span className="mt-1 block text-bad" data-testid="wg-bulk-cap-warning">عدد الحسابات أكبر من المتبقي اليوم؛ سيتوقف التنفيذ عند الحد اليومي إلا إذا اخترت تجاوزه.</span>}
        </div>
      )}
      {truncated && <p className="m-0 text-xs text-mut" data-testid="wg-bulk-truncated">{truncated}</p>}
      <ul data-testid="wg-bulk-list" aria-label="الحسابات المؤهلة" className="m-0 max-h-48 list-none overflow-y-auto rounded-xl border border-ln p-0">
        {pv.userIds.map((id, i) => <Line key={id} label={lines[i]} />)}
      </ul>
      {pv.skipped.length > 0 && (
        <details data-testid="wg-bulk-skipped-box">
          <summary className="min-h-11 cursor-pointer py-2.5 text-[13px] text-mut">{`حسابات متخطاة: ${formatAr(pv.skipped.length)}`}</summary>
          <ul data-testid="wg-bulk-skipped" className="m-0 max-h-32 list-none overflow-y-auto rounded-xl border border-ln p-0">{pv.skipped.map((x) => <Line key={x.userId} label={label(x.userId)} msg={x.messageAr} />)}</ul>
        </details>
      )}
      <div className="flex flex-col gap-1.5">
        <span className="text-xs text-mut">بصمة القائمة</span>
        <bdi dir="ltr" data-testid="wg-bulk-hash" className="block select-all break-all rounded-xl bg-sf2 p-3 text-start font-mono text-[12px] text-ink">{pv.listHash}</bdi>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => { void copyText("hash"); }} className={LINK_BTN} data-testid="wg-bulk-copy-hash">نسخ البصمة</button>
          <button type="button" onClick={() => { void copyText("list"); }} className={LINK_BTN} data-testid="wg-bulk-copy-list">نسخ القائمة</button>
        </div>
        {copied && <p role="status" data-testid="wg-bulk-copied" className="m-0 text-xs text-mut">{copied}</p>}
      </div>
      {s.needsConfirmation && (
        <div className="flex flex-col gap-2" data-testid="wg-bulk-confirm-box">
          <Alert testId="wg-bulk-not-confirmed">{NOT_CONFIRMED_AR}</Alert>
          <Note>{AFTER_CONFIRM_AR}</Note>
          <div>{again}</div>
        </div>
      )}
      {s.expired && !s.needsConfirmation && (
        <div className="flex flex-col gap-2" data-testid="wg-bulk-expired">
          <Alert>{EXPIRED_AR}</Alert>
          <div>{again}</div>
        </div>
      )}
      {!s.expired && !s.needsConfirmation && <p className="m-0 text-xs text-mut" data-testid="wg-bulk-badge">{TOKEN_BADGE_AR}</p>}
      <Field label="السبب (إلزامي)">
        <select value={reason} disabled={working} onChange={(e) => setReason(e.target.value)} aria-label="سبب المنح الجماعي" className={FIELD}>
          <option value="" disabled>اختر السبب</option>
          {GRANT_REASONS.map(([code, text]) => <option key={code} value={code}>{text}</option>)}
        </select>
      </Field>
      <Field label={reason === "other" ? "ملاحظة (إلزامية)" : "ملاحظة (اختيارية)"}>
        <input type="text" value={note} disabled={working} onChange={(e) => setNote(e.target.value)} maxLength={200} aria-label="ملاحظة المنح الجماعي" autoComplete="off" className={FIELD} />
      </Field>
      {capShown && (
        <div className="flex flex-col gap-2" data-testid="wg-bulk-override-box">
          <Check checked={override} disabled={working} onChange={setOverride} label="تجاوز الحد اليومي لهذه العملية فقط" />
          {override && <Field label="سبب التجاوز (إلزامي)"><input type="text" value={overrideReason} disabled={working} onChange={(e) => setOverrideReason(e.target.value)} maxLength={200} aria-label="سبب تجاوز الحد اليومي" autoComplete="off" className={FIELD} /></Field>}
        </div>
      )}
      {working && <p role="status" data-testid="wg-bulk-working" className="m-0 text-[13px] text-ink">جارٍ تنفيذ المنح…</p>}
      {partial && (partial.granted + partial.replayed > 0 || partial.refused.length > 0) && (
        <div data-testid="wg-bulk-partial" className="flex flex-col gap-2">
          <Note>{`حتى الآن: تم منح ${formatAr(partial.granted + partial.replayed)} · مرفوض: ${formatAr(partial.refused.length)} · لم يُنفَّذ بعد: ${formatAr(partial.notAttempted)}`}</Note>
          {partial.refused.length > 0 && <ul className="m-0 max-h-32 list-none overflow-y-auto rounded-xl border border-ln p-0">{partial.refused.map((x) => <Line key={x.userId} label={label(x.userId)} msg={x.messageAr} />)}</ul>}
        </div>
      )}
    </div>,
    { confirm: true, confirmLabel: resuming ? "أكمل التنفيذ" : confirmLabel, disabled: !runCanSubmit({ reason, note, capShown, override, overrideReason, blocked, working }) },
  );
}

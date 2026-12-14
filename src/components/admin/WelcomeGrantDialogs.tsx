"use client";

import { useEffect, useState, type ReactNode } from "react";
import { adminFetch } from "@/lib/adminApi";
import { formatAr, toArabicDigits } from "@/lib/arabicDigits";
import { foldDigits, stripInvisible } from "@/lib/arabicNormalize";
import { ConfirmDialog } from "@/components/admin/ConfirmDialog";
import { newRequestId } from "@/components/admin/userSheetLogic";

/**
 * DT-20261214-welcome-grant-admin / W2c: the two admin dialogs of the «منح الترحيب» tab (UI-SPEC 3.1 and 3.2; PLAN-W-v2 Q6 and P2-11).
 * They only CALL the frozen W2b routes (grant, manual-add). The server owns every rule and every sentence: a refusal shows the route's own `messageAr`.
 * - One requestId per dialog OPEN: the dialog is mounted only while open and makes its flow once (`useState(() => createDialogFlow(...))`), so a double click is one
 *   request and a retry after a network error sends the SAME id (the routes replay it). The admin id is never sent: the server reads it from the session.
 * - A kept id per (dialog kind, user): the id and the exact body of an attempt whose outcome is UNKNOWN (network error, unreadable answer, 5xx) are kept at TAB level (memory + sessionStorage)
 *   until a DEFINITE outcome (success, or a refusal below 500). Closing and reopening the dialog reuses them, so a manual add that landed is never credited twice.
 * - The only number rule here is the show/hide of the second typed field (`needsTyped`), and it is the server's rule (copy, pinned by a drift test). Nothing else is checked.
 * This file holds the only POST of the tab (WelcomeGrantsView.tsx stays read only).
 */

export const GRANT_PATH = "/api/admin/welcome-grants/grant";
export const MANUAL_PATH = "/api/admin/welcome-grants/manual-add";
/** Same codes as the routes (WELCOME_GRANT_REASONS / MANUAL_ADD_REASONS); a drift test compares them. */
export const GRANT_REASONS: Array<[string, string]> = [["eligible_old_account", "حساب مسجّل سابقًا ومؤهل"], ["signup_glitch", "تعويض عطل تقني عند التسجيل"], ["admin_exception", "استثناء بموافقة الإدارة"], ["other", "أخرى"]];
export const MANUAL_REASONS: Array<[string, string]> = [["order_compensation", "تعويض طلب"], ["special_welcome_gift", "هدية ترحيب خاصة"], ["balance_adjustment", "تعديل رصيد إداري"], ["other", "أخرى"]];
/** The two kinds SQL allows in signup_bonus_exclusions (CHECK). The route does not return which one an account has, so the acknowledgement covers both. */
export const ACK_KINDS = ["excluded", "test"] as const;
export const MANUAL_ADD_MAX = 100000;
export const MANUAL_TYPED_ABOVE = 1000;

/** The four refusals the tab already knows from the row, shown BEFORE any call. Same words as the route (a drift test compares them). */
export type PreRefusal = "disabled" | "already_granted" | "paid_account" | "guest_or_internal";
export const PRE_REFUSAL_AR: Record<PreRefusal, string> = {
  disabled: "منحة الترحيب متوقفة حاليًا من الإعدادات، ولا يمكن تجاوز هذا الإيقاف.",
  already_granted: "سبق أن حصل هذا الحساب على منحة الترحيب من قبل، ولا يمكن منحها مرتين.",
  paid_account: "هذا الحساب سبق له الشحن، ولا تنطبق عليه منحة الترحيب. يمكنك استخدام «إضافة نقط يدويًا».",
  guest_or_internal: "هذا حساب داخلي أو حساب ضيف، ولا تنطبق عليه منحة الترحيب.",
};
export function grantPreRefusal(row: { group: string; reason: string | null }, enabled: boolean): PreRefusal | null {
  if (!enabled) return "disabled";
  if (row.group === "granted") return "already_granted";
  if (row.group === "not_eligible" && row.reason === "paying") return "paid_account";
  if (row.group === "not_eligible" && row.reason === "guest_internal") return "guest_or_internal";
  return null;
}

const NETWORK_AR = "انقطع الاتصال بالخادم، ولا نعرف إن كانت العملية تمت. اضغط «تأكيد» مرة أخرى بأمان؛ لن تُنفَّذ العملية مرتين.";
const UNKNOWN_AR = "لم يصل رد واضح من الخادم، ولا نعرف إن كانت العملية تمت. اضغط «تأكيد» مرة أخرى بأمان؛ لن تُنفَّذ العملية مرتين.";
/** Server refusals where nothing the admin can change in the dialog helps: no ack box, no confirm button, «إغلاق» only. The four row-based ones are also caught before any call (PRE_REFUSAL_AR). */
export const HARD_REFUSALS: ReadonlySet<string> = new Set([
  "disabled", "paid_account", "already_granted", "already_claimed", "guest_or_internal", "email_key_used", "disposable_domain", "unconfirmed", "suspended", "old_account",
  "no_user", "user_not_found", "not_admin", "bad_request_id", "invalid_request_id", "request_id_conflict",
]);
/** A server refusal that no edit in this dialog can fix: the dialog keeps only «إغلاق». */
export const isHardRefusal = (r: FlowResult): boolean => r.kind === "refused" && HARD_REFUSALS.has(r.reason);
/** Which extra boxes the grant dialog shows: none after a hard refusal (a stale ack box would invite a tick that can never help). */
export const grantPanels = (s: { ackNeeded: boolean; capShown: boolean; hard: boolean }) => ({ ack: s.ackNeeded && !s.hard, cap: s.capShown && !s.hard });

export const REOPEN_NOTICE = "آخر محاولة ما اتأكدتش — هنعيد نفس الطلب";

const EXTRA_INVISIBLE = /[\u061C\u180E]/g;
const FULL_WIDTH_DIGIT = /[０-９]/g;
/** The server's amount rule (normalizeAdminNumberText + parseAdminWholeNumber + the 1..100000 range) as a COPY, drift-tested: the whole number, or null. Used ONLY to decide whether the second typed field shows. */
export function amountOf(raw: string): number | null {
  const text = foldDigits(stripInvisible(raw).replace(EXTRA_INVISIBLE, "").replace(FULL_WIDTH_DIGIT, (d) => String(d.charCodeAt(0) - 0xff10))).trim();
  if (!/^[1-9][0-9]{0,8}$/.test(text)) return null;
  const n = Number(text);
  return n <= MANUAL_ADD_MAX ? n : null;
}
export function needsTyped(raw: string): boolean {
  const n = amountOf(raw);
  return n !== null && n > MANUAL_TYPED_ABOVE;
}

export function grantBody(f: { userId: string; reasonCode: string; note: string; ack: boolean; override: boolean; overrideReason: string }) {
  return { userId: f.userId, reasonCode: f.reasonCode, note: f.note, overrideCap: f.override, overrideReason: f.override ? f.overrideReason : "", ackWarnings: f.ack ? [...ACK_KINDS] : [] };
}
/** The points and the typed number go as the admin typed them: the route normalizes both with the same rule. */
export function manualBody(f: { userId: string; points: string; reasonCode: string; note: string; typed: string }) {
  return { userId: f.userId, points: f.points, reasonCode: f.reasonCode, note: f.note, ...(needsTyped(f.points) ? { typedPoints: f.typed } : {}) };
}
const filled = (s: string) => s.trim() !== "";
export function grantCanSubmit(f: { reason: string; note: string; ackNeeded: boolean; ack: boolean; capShown: boolean; override: boolean; overrideReason: string; hard: boolean }): boolean {
  if (f.hard || !filled(f.reason)) return false;
  if (f.reason === "other" && !filled(f.note)) return false;
  if (f.ackNeeded && !f.ack) return false;
  if (f.capShown && f.override && !filled(f.overrideReason)) return false;
  return true;
}
/** "Filled", never "equal": the server compares the two numbers and answers typed_mismatch in its own words. */
export function manualCanSubmit(f: { points: string; reason: string; note: string; typed: string; hard: boolean }): boolean {
  return !f.hard && filled(f.points) && filled(f.reason) && filled(f.note) && (!needsTyped(f.points) || filled(f.typed));
}

export type Answer = { kind: "answer"; status: number; body: any } | { kind: "network" };
export type Sender = (path: string, body: Record<string, unknown>) => Promise<Answer>;
/** `definite` = the server decided (a refusal below 500): the kept id can go. A 5xx may have rolled back or not, so it counts as unknown (the id is kept; the replay tells). */
export type FlowResult =
  | { kind: "ok"; messageAr: string; balance: number | null }
  | { kind: "refused"; reason: string; messageAr: string; definite: boolean }
  | { kind: "retry"; messageAr: string };

/** The attempt kept at tab level: its id and the exact body that was sent (so a reopened dialog replays the SAME request, never a changed one under the same id). */
export interface PendingAttempt { id: string; body: Record<string, unknown> }
export interface PendingStore { get(key: string): PendingAttempt | null; set(key: string, attempt: PendingAttempt): void; clear(key: string): void }
export const pendingKey = (kind: "grant" | "manual", userId: string) => `wg-pending:${kind}:${userId}`;
const memoryPending = new Map<string, PendingAttempt>();
/** Tab level: a module map (survives closing a dialog and any re-render) mirrored into sessionStorage (survives a reload of the tab). Storage errors are ignored. */
export const defaultPendingStore: PendingStore = {
  get(key) {
    const m = memoryPending.get(key);
    if (m) return m;
    try {
      const raw = typeof sessionStorage === "undefined" ? null : sessionStorage.getItem(key);
      const v = raw ? JSON.parse(raw) : null;
      return v && typeof v.id === "string" && v.id && v.body && typeof v.body === "object" ? { id: v.id, body: v.body } : null;
    } catch { return null; }
  },
  set(key, attempt) { memoryPending.set(key, attempt); try { if (typeof sessionStorage !== "undefined") sessionStorage.setItem(key, JSON.stringify(attempt)); } catch { /* storage full or blocked: the map still holds it */ } },
  clear(key) { memoryPending.delete(key); try { if (typeof sessionStorage !== "undefined") sessionStorage.removeItem(key); } catch { /* ignore */ } },
};

/** adminFetch throws on every non-2xx; the route's refusal (400/403/409/500) is in `error.body` (adminApi.ts keeps it). No `status` = the request never got an answer. */
export const sendWithAdminFetch: Sender = async (path, body) => {
  try { return { kind: "answer", status: 200, body: await adminFetch(path, { method: "POST", body: JSON.stringify(body) }) }; }
  catch (e: any) { return typeof e?.status === "number" ? { kind: "answer", status: e.status, body: e.body ?? {} } : { kind: "network" }; }
};

export function interpretAnswer(a: Answer): FlowResult {
  if (a.kind === "network") return { kind: "retry", messageAr: NETWORK_AR };
  const b = a.body ?? {};
  if (b.ok === true && typeof b.messageAr === "string" && b.messageAr) return { kind: "ok", messageAr: b.messageAr, balance: typeof b.balance === "number" ? b.balance : null };
  if (typeof b.messageAr === "string" && b.messageAr) return { kind: "refused", reason: typeof b.reason === "string" ? b.reason : "failed", messageAr: b.messageAr, definite: a.status < 500 };
  if ((a.status === 401 || a.status === 403) && typeof b.error === "string" && b.error) return { kind: "refused", reason: "not_admin", messageAr: b.error, definite: true };
  return { kind: "retry", messageAr: UNKNOWN_AR };
}

/**
 * One dialog's request. The id is made ONCE, when the dialog opens, UNLESS the tab keeps an attempt with an unknown outcome for this (kind, user): then its id and its exact body are used again.
 * `submit` returns null while a request runs (a double click is ignored: one POST). The attempt is kept BEFORE the send and cleared only on a DEFINITE outcome (success, or a refusal below 500);
 * a network error, an unreadable answer or a 5xx keeps it, and the body stays locked to the first attempt (same id + same body = the server replays the first result).
 * The id is last in the body, so no field can replace it.
 */
export function createDialogFlow(deps: { path: string; send: Sender; newId: () => string; store?: PendingStore; key?: string }) {
  const kept = deps.store && deps.key ? deps.store.get(deps.key) : null;
  const requestId = kept?.id ?? deps.newId();
  let locked: Record<string, unknown> | null = kept?.body ?? null;
  let inFlight = false;
  return {
    requestId,
    /** The attempt found at creation (a reopened dialog), or null. */
    pending: kept,
    /** True while the body is bound to an attempt whose outcome is unknown. */
    isLocked: () => locked !== null,
    submit(fields: Record<string, unknown>): Promise<FlowResult> | null {
      if (inFlight) return null;
      inFlight = true;
      const sent = locked ?? fields;
      if (deps.store && deps.key) deps.store.set(deps.key, { id: requestId, body: sent });
      return deps.send(deps.path, { ...sent, requestId }).then(interpretAnswer, () => interpretAnswer({ kind: "network" })).then((r) => {
        const definite = r.kind === "ok" || (r.kind === "refused" && r.definite);
        if (definite && deps.store && deps.key) deps.store.clear(deps.key);
        locked = definite ? null : sent;
        return r;
      }).finally(() => { inFlight = false; });
    },
  };
}

export interface DialogDone { kind: "grant" | "manual"; userId: string; messageAr: string; balance: number | null }
interface DialogRow { id: string; email: string; group: string; reason: string | null; balance: number | null }
interface DialogDeps { send?: Sender; newId?: () => string; store?: PendingStore }

const FIELD = "min-h-11 w-full rounded-xl border border-ln bg-bg px-3 text-base text-ink outline-none disabled:opacity-60";
const BOX = { background: "color-mix(in oklab, var(--bad) 8%, transparent)" };
const Field = ({ label, children }: { label: string; children: ReactNode }) => <label className="flex flex-col gap-1.5"><span className="text-xs text-mut">{label}</span>{children}</label>;
const Alert = ({ children, testId }: { children: ReactNode; testId?: string }) => <p role="alert" data-testid={testId} className="m-0 rounded-[14px] border border-bad/40 px-3.5 py-3 text-[13px] leading-[1.8] text-bad" style={BOX}>{children}</p>;
const Check = ({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) => (
  <label className="flex min-h-11 items-center gap-2.5 text-[13px] text-ink"><input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} className="h-5 w-5 shrink-0" />{label}</label>
);
const Who = ({ email }: { email: string }) => <p className="m-0"><bdi dir="ltr" className="font-semibold text-ink">{email}</bdi></p>;
const Notice = () => <p role="status" data-testid="wg-pending-notice" className="m-0 rounded-[14px] border border-ln2 px-3.5 py-2.5 text-[13px] leading-[1.8] text-ink">{REOPEN_NOTICE}</p>;
const str = (v: unknown) => (typeof v === "string" ? v : "");

/** UI-SPEC 3.1 «منح ٣٠٠ نقطة». Mount it only while open. */
export function GrantDialog({ row, settings, grantsToday, onClose, onDone, send = sendWithAdminFetch, newId = newRequestId, store = defaultPendingStore }: { row: DialogRow; settings: { enabled: boolean; points: number; dailyCap: number }; grantsToday: number; onClose: () => void; onDone: (d: DialogDone) => void } & DialogDeps) {
  const key = pendingKey("grant", row.id);
  const [flow] = useState(() => createDialogFlow({ path: GRANT_PATH, send, newId, store, key }));
  const kept: Record<string, unknown> | null = flow.pending?.body ?? null;
  const [reason, setReason] = useState(str(kept?.reasonCode));
  const [note, setNote] = useState(str(kept?.note));
  const [ack, setAck] = useState(Array.isArray(kept?.ackWarnings) && kept.ackWarnings.length > 0);
  const [ackNeeded, setAckNeeded] = useState(ack);
  const [override, setOverride] = useState(kept?.overrideCap === true);
  const [capSeen, setCapSeen] = useState(override);
  const [overrideReason, setOverrideReason] = useState(str(kept?.overrideReason));
  const [working, setWorking] = useState(false);
  const [hard, setHard] = useState(false);
  const [locked, setLocked] = useState(flow.isLocked());
  const [error, setError] = useState<string | null>(null);
  const pre = grantPreRefusal(row, settings.enabled);
  const capShown = capSeen || (settings.dailyCap > 0 && grantsToday >= settings.dailyCap);
  const title = `منح ${formatAr(settings.points)} نقطة`;
  // a row the tab already knows cannot be granted: a kept attempt for it is moot (its first try landed, or it can never be sent again)
  useEffect(() => { if (pre) store.clear(key); }, [pre, store, key]);

  if (pre) {
    return <ConfirmDialog open title={title} cancelLabel="إغلاق" hideConfirm confirmLabel={title} onConfirm={() => {}} onCancel={onClose}
      body={<div className="flex flex-col gap-3"><Who email={row.email} /><Alert testId="wg-refusal">{PRE_REFUSAL_AR[pre]}</Alert></div>} />;
  }

  const confirm = async () => {
    const p = flow.submit(grantBody({ userId: row.id, reasonCode: reason, note, ack, override: capShown && override, overrideReason }));
    if (!p) return;
    setWorking(true); setError(null);
    const r = await p;
    setWorking(false);
    setLocked(flow.isLocked());
    if (r.kind === "ok") { onDone({ kind: "grant", userId: row.id, messageAr: r.messageAr, balance: r.balance }); return; }
    if (isHardRefusal(r)) setHard(true);
    if (r.kind === "refused") {
      if (r.reason === "needs_ack") setAckNeeded(true);
      if (r.reason === "daily_cap") setCapSeen(true);
    }
    setError(r.messageAr);
  };
  const off = locked || hard;
  const panels = grantPanels({ ackNeeded, capShown, hard });

  return (
    <ConfirmDialog open title={title} cancelLabel={hard ? "إغلاق" : "إلغاء"} hideConfirm={hard} confirmLabel={`تأكيد ${title}`} working={working} error={error}
      confirmDisabled={!grantCanSubmit({ reason, note, ackNeeded, ack, capShown, override, overrideReason, hard })} onConfirm={() => { void confirm(); }} onCancel={onClose}
      body={(
        <div className="flex flex-col gap-3">
          {flow.pending && <Notice />}
          <Who email={row.email} />
          <p className="m-0 text-[13px] text-mut">{`ستُضاف ${formatAr(settings.points)} نقطة كمنحة ترحيب وتُحتسب ضمن الحد اليومي (${formatAr(settings.dailyCap)}).`}</p>
          <Field label="السبب (إلزامي)">
            <select value={reason} disabled={off} onChange={(e) => setReason(e.target.value)} aria-label="سبب المنح" className={FIELD}>
              <option value="" disabled>اختر السبب</option>
              {GRANT_REASONS.map(([code, label]) => <option key={code} value={code}>{label}</option>)}
            </select>
          </Field>
          <Field label={reason === "other" ? "ملاحظة (إلزامية)" : "ملاحظة (اختيارية)"}>
            <input type="text" value={note} disabled={off} onChange={(e) => setNote(e.target.value)} maxLength={200} aria-label="ملاحظة المنح" autoComplete="off" className={FIELD} />
          </Field>
          {panels.ack && (
            <div className="flex flex-col gap-1" data-testid="wg-ack-box">
              <Check checked={ack} disabled={locked} onChange={setAck} label="أقرّ بهذا التحذير وأؤكد رغبتي في منح الحساب." />
            </div>
          )}
          {panels.cap && (
            <div className="flex flex-col gap-2" data-testid="wg-cap-box">
              {!capSeen && <Alert>{`تم استنفاد الحد اليومي لمنح الترحيب (${formatAr(grantsToday)}/${formatAr(settings.dailyCap)}).`}</Alert>}
              <Check checked={override} disabled={locked} onChange={setOverride} label="تجاوز الحد اليومي لهذه العملية فقط" />
              {override && <Field label="سبب التجاوز (إلزامي)"><input type="text" value={overrideReason} disabled={locked} onChange={(e) => setOverrideReason(e.target.value)} maxLength={200} aria-label="سبب تجاوز الحد اليومي" autoComplete="off" className={FIELD} /></Field>}
            </div>
          )}
        </div>
      )} />
  );
}

/** UI-SPEC 3.2 «إضافة نقط يدويًا». Mount it only while open. */
export function ManualAddDialog({ row, dailyCap, onClose, onDone, initialPoints = "٣٠٠", send = sendWithAdminFetch, newId = newRequestId, store = defaultPendingStore }: { row: DialogRow; dailyCap: number; onClose: () => void; onDone: (d: DialogDone) => void; initialPoints?: string } & DialogDeps) {
  const key = pendingKey("manual", row.id);
  const [flow] = useState(() => createDialogFlow({ path: MANUAL_PATH, send, newId, store, key }));
  const kept: Record<string, unknown> | null = flow.pending?.body ?? null;
  const [points, setPoints] = useState(kept ? str(kept.points) : initialPoints);
  const [reason, setReason] = useState(str(kept?.reasonCode));
  const [note, setNote] = useState(str(kept?.note));
  const [typed, setTyped] = useState(str(kept?.typedPoints));
  const [working, setWorking] = useState(false);
  const [hard, setHard] = useState(false);
  const [locked, setLocked] = useState(flow.isLocked());
  const [error, setError] = useState<string | null>(null);
  const amount = amountOf(points);
  const typedShown = needsTyped(points);
  const off = locked || hard;

  const confirm = async () => {
    const p = flow.submit(manualBody({ userId: row.id, points, reasonCode: reason, note, typed }));
    if (!p) return;
    setWorking(true); setError(null);
    const r = await p;
    setWorking(false);
    setLocked(flow.isLocked());
    if (r.kind === "ok") { onDone({ kind: "manual", userId: row.id, messageAr: r.messageAr, balance: r.balance }); return; }
    if (isHardRefusal(r)) setHard(true);
    setError(r.messageAr);
  };

  return (
    <ConfirmDialog open title="إضافة نقط يدويًا" cancelLabel={hard ? "إغلاق" : "إلغاء"} hideConfirm={hard} confirmLabel={amount === null ? "تأكيد الإضافة" : `تأكيد إضافة ${toArabicDigits(amount)} نقطة`} working={working} error={error}
      confirmDisabled={!manualCanSubmit({ points, reason, note, typed, hard })} onConfirm={() => { void confirm(); }} onCancel={onClose}
      body={(
        <div className="flex flex-col gap-3">
          {flow.pending && <Notice />}
          <p className="m-0 text-[13px] text-mut">{`إضافة رصيد يدوية مستقلة عن منحة الترحيب؛ لا تتأثر بإيقاف المنحة ولا تُحتسب ضمن الحد اليومي (${formatAr(dailyCap)}).`}</p>
          <Who email={row.email} />
          {row.balance !== null && <p className="m-0 text-[13px] text-mut">{`الرصيد الحالي: ${formatAr(row.balance)} نقطة`}</p>}
          <Field label="عدد النقاط">
            <input type="text" inputMode="numeric" dir="ltr" value={points} disabled={off} onChange={(e) => setPoints(e.target.value)} aria-label="عدد النقاط" autoComplete="off" className={`${FIELD} text-start`} />
          </Field>
          <p className="m-0 text-[11px] text-mut">{`أرقام فقط بدون فواصل أو مسافات. الحد الأقصى ${formatAr(MANUAL_ADD_MAX)} نقطة.`}</p>
          <Field label="السبب (إلزامي)">
            <select value={reason} disabled={off} onChange={(e) => setReason(e.target.value)} aria-label="سبب الإضافة" className={FIELD}>
              <option value="" disabled>اختر السبب</option>
              {MANUAL_REASONS.map(([code, label]) => <option key={code} value={code}>{label}</option>)}
            </select>
          </Field>
          <Field label="ملاحظة (إلزامية)">
            <input type="text" value={note} disabled={off} onChange={(e) => setNote(e.target.value)} maxLength={200} aria-label="ملاحظة الإضافة" autoComplete="off" className={FIELD} />
          </Field>
          {typedShown && amount !== null && (
            <Field label={`للتأكيد اكتب الرقم ${toArabicDigits(amount)}`}>
              <input type="text" inputMode="numeric" dir="ltr" value={typed} disabled={off} onChange={(e) => setTyped(e.target.value)} aria-label="تأكيد الرقم" data-testid="wg-typed" autoComplete="off" className={`${FIELD} text-start`} />
            </Field>
          )}
        </div>
      )} />
  );
}

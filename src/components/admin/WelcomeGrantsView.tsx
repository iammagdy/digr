"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { adminFetch } from "@/lib/adminApi";
import { formatAr } from "@/lib/arabicDigits";
import { useAdmin } from "@/components/admin/AdminShell";
import { Sheet, SheetHandle, KV } from "@/components/admin/Sheet";
import { ADMIN_IC, AIcon } from "@/components/admin/icons";
import { SegmentChips, StatusBadge, type BadgeTone } from "@/components/admin/ui";
import { dateTimeAr } from "@/components/admin/format";
import { GrantDialog, ManualAddDialog, type DialogDone } from "@/components/admin/WelcomeGrantDialogs";
import { BulkGrantDialog } from "@/components/admin/WelcomeGrantBulk";

/**
 * «منح الترحيب» (DT-20261214-welcome-grant-admin / W1 + W2c). This file never sends a write: the two W2c buttons only open the dialogs of WelcomeGrantDialogs.tsx, which own the requests.
 * W3b fills the toolbar slot with ONE button that only opens the bulk dialog of WelcomeGrantBulk.tsx (it owns the requests). The slot of W4 (resend) stays EMPTY (`data-slot`). The e-mail shown is always the server's masked one.
 */
type Group = "all" | "granted" | "eligible_pending" | "blocked" | "not_eligible";
type Range = "all" | "today" | "7d" | "30d" | "custom";
interface Filter { group?: Group; reason?: string; range?: Range; dateBy?: "signup" | "grant"; firstRequest?: boolean; toppedUp?: boolean; counted?: boolean }
interface Row { id: string; email: string; createdAt: string; confirmed: boolean; group: Exclude<Group, "all">; reason: string | null; statusKey: string; grantedAt: string | null; source: string | null; sourceLabel: "auto" | "admin" | "bulk" | "other"; balance: number | null; firstRequestAt: string | null; toppedUpAt: string | null }
interface Card { count: number; filter: Filter }
interface Resp {
  cards: { signupsToday: Card; grantsToday: Card & { cap: number }; eligibleNotGranted: Card; blocked: Card & { byReason: Record<string, number> }; firstRequest: Card; toppedUp: Card };
  chips: Record<Group, number>; rows: Row[]; total: number; page: number; pageSize: number; scanLimited: boolean; failed: string[];
  settings: { enabled: boolean; points: number; dailyCap: number; from: string | null; emailsMode: "test_only" | "off" | "on" | null }; capReset: { cairoTime: string };
}
interface Detail { row: Row; events: Array<{ reason: string; source: string | null; detail: string; createdAt: string }>; ledger: Array<{ id: string; type: string; delta: number; note: string; createdAt: string }> }

const GROUP_CHIPS: Array<[Group, string]> = [["all", "الكل"], ["granted", "تم المنح"], ["eligible_pending", "مؤهل بالانتظار"], ["blocked", "ممنوع"], ["not_eligible", "غير مؤهل"]];
export const REASON_AR: Record<string, string> = {
  daily_cap: "الحد اليومي", disabled: "المنحة متوقفة", grant_error: "خطأ في المنح", email_key_used: "مكرر", disposable_domain: "بريد مؤقت",
  paying: "حساب شاحن", guest_internal: "حساب زائر أو داخلي", before_from: "قبل تاريخ البدء", no_start_date: "تاريخ البدء غير مضبوط", excluded: "مستبعد", unconfirmed: "بريد غير مؤكد", suspended: "حساب موقوف",
};
const SOURCE_AR = { auto: "تلقائي", admin: "إدارة", bulk: "جماعي", other: "أخرى" } as const;
const RANGES: Array<[Range, string]> = [["all", "كل الفترات"], ["today", "اليوم"], ["7d", "آخر ٧ أيام"], ["30d", "آخر ٣٠ يومًا"], ["custom", "نطاق مخصص"]];
const COLS = "minmax(0,1.6fr) minmax(0,1fr) minmax(0,.8fr) minmax(0,1.8fr) minmax(0,.7fr) minmax(0,1fr) minmax(0,1fr) minmax(0,.8fr)";

const reasonAr = (r: string | null) => (r ? REASON_AR[r] ?? r : "");
/** The badge of one status: the word carries the meaning, the tone only helps. */
export function statusBadge(g: Row["group"], reason: string | null): { tone: BadgeTone; text: string } {
  if (g === "granted") return { tone: "ok", text: "تم المنح" };
  if (g === "eligible_pending") return { tone: "warn", text: "مؤهل بالانتظار" };
  if (g === "blocked") return { tone: "bad", text: `ممنوع: ${reasonAr(reason)}` };
  return { tone: "mute", text: `غير مؤهل: ${reasonAr(reason)}` };
}
const capTone = (n: number, cap: number) => (n >= cap ? "var(--bad)" : n >= Math.ceil(cap * 0.5) ? "var(--warn)" : "var(--ink)");
const cairoClockAr = (hhmm: string) => { const [h, m] = hhmm.split(":").map(Number); return `${formatAr(h % 12 === 0 ? 12 : h % 12).padStart(2, "٠")}:${formatAr(m).padStart(2, "٠")} ${h < 12 ? "ص" : "م"}`; };

/** The six cards. A card is a button: pressing it sets the table's filters to the card's own filter, so the number on it is the table's total. */
export function GrantCards({ data, onPick }: { data: Resp | null; onPick: (f: Filter) => void }) {
  const cards = data?.cards;
  const cap = data?.settings.dailyCap ?? 0;
  const blockedSub = cards ? Object.entries(cards.blocked.byReason).sort((a, b) => b[1] - a[1]).slice(0, 2).map(([k, n]) => `${reasonAr(k)}: ${formatAr(n)}`).join(" · ") || "—" : "";
  const tiles: Array<{ k: string; v: number | null; sub: string; filter?: Filter; color?: string; extra?: string }> = [
    { k: "تسجيلات اليوم", v: cards?.signupsToday.count ?? null, sub: "بتوقيت UTC", filter: cards?.signupsToday.filter },
    { k: "منح اليوم / الحد", v: cards?.grantsToday.count ?? null, sub: data ? `يتجدد ${cairoClockAr(data.capReset.cairoTime)} بتوقيت القاهرة` : "", filter: cards?.grantsToday.filter, color: cards ? capTone(cards.grantsToday.count, cap) : undefined, extra: data ? ` / ${formatAr(cap)}` : "" },
    { k: "مؤهلون لم يُمنحوا", v: cards?.eligibleNotGranted.count ?? null, sub: "في انتظار المراجعة أو المنح", filter: cards?.eligibleNotGranted.filter },
    { k: "ممنوعون", v: cards?.blocked.count ?? null, sub: blockedSub, filter: cards?.blocked.filter },
    { k: "أول طلب", v: cards?.firstRequest.count ?? null, sub: "بعد استلام المنحة", filter: cards?.firstRequest.filter },
    { k: "شحنوا بعد المنحة", v: cards?.toppedUp.count ?? null, sub: "أول شحن معتمد بعد المنحة", filter: cards?.toppedUp.filter },
  ];
  return (
    <div className="grid gap-2.5" style={{ gridTemplateColumns: "repeat(auto-fill,minmax(min(100%,160px),1fr))" }}>
      {tiles.map((t) => (
        <button key={t.k} type="button" disabled={!t.filter} onClick={() => t.filter && onPick(t.filter)} data-testid="wg-card" className="flex min-h-11 cursor-pointer flex-col rounded-[18px] border border-ln bg-sf p-3.5 text-start">
          <span className="text-xs text-mut">{t.k}</span>
          <span className="mt-1.5 font-display text-[30px] leading-none" style={{ color: t.color ?? "var(--ink)" }}>{t.v == null ? "…" : `${formatAr(t.v)}${t.extra ?? ""}`}</span>
          <span className="mt-1 text-[11px] text-mut">{t.sub}</span>
        </button>
      ))}
    </div>
  );
}

const Badge = ({ r }: { r: Row }) => { const b = statusBadge(r.group, r.reason); return <StatusBadge tone={b.tone}>{b.text}</StatusBadge>; };
const when = (r: Row) => (r.grantedAt ? `${dateTimeAr(r.grantedAt)} · ${SOURCE_AR[r.sourceLabel]}` : "");

/** The table (a card list on a phone). `rows === null` is the first load. The action cells are slots: empty unless `renderActions` is given (W2c fills them; W3/W4 later). */
export function GrantList({ rows, isMobile, onOpen, renderActions }: { rows: Row[] | null; isMobile: boolean; onOpen: (id: string) => void; renderActions?: (row: Row) => ReactNode }) {
  return (
    <>
      {!isMobile && (
        <div className="overflow-hidden rounded-[20px] border border-ln bg-sf">
          <div className="grid gap-3 bg-sf2 px-[18px] py-3 text-[11px] font-semibold text-mut" style={{ gridTemplateColumns: COLS }}>
            <span>البريد الإلكتروني</span><span>تاريخ التسجيل</span><span>تأكيد البريد</span><span>حالة المنحة والوقت</span><span>الرصيد</span><span>أول طلب</span><span>أول شحن بعد المنحة</span><span>إجراءات</span>
          </div>
          {!rows && [0, 1, 2, 3].map((i) => <div key={i} className="h-[60px] border-t border-ln bg-sf2 motion-safe:animate-pulse motion-reduce:animate-none" />)}
          {(rows ?? []).map((r) => (
            <div key={r.id} data-testid="wg-row" className="grid min-h-14 items-center gap-3 border-t border-ln px-[18px] py-3 text-[13px] text-ink2" style={{ gridTemplateColumns: COLS }}>
              <button type="button" onClick={() => onOpen(r.id)} className="min-h-11 cursor-pointer border-0 bg-transparent p-0 text-start"><bdi dir="ltr" className="block truncate font-medium text-ink">{r.email}</bdi></button>
              <span className="text-mut">{dateTimeAr(r.createdAt).split("،")[0]}</span>
              <span><StatusBadge tone={r.confirmed ? "ok" : "mute"}>{r.confirmed ? "مؤكد" : "غير مؤكد"}</StatusBadge></span>
              <span className="flex flex-col gap-1"><Badge r={r} /><span className="text-[11px] text-mut">{when(r)}</span></span>
              <span className="font-semibold text-ink">{r.balance == null ? "—" : formatAr(r.balance)}</span>
              <span className="text-mut">{r.firstRequestAt ? dateTimeAr(r.firstRequestAt) : "—"}</span>
              <span className="text-mut">{r.toppedUpAt ? dateTimeAr(r.toppedUpAt) : "—"}</span>
              <span data-slot="wg-row-actions" data-user={r.id} className="flex flex-wrap gap-1.5">{renderActions?.(r)}</span>
            </div>
          ))}
          {rows && rows.length === 0 && <p className="m-0 p-10 text-center text-[13px] text-fnt">لا توجد حسابات مطابقة.</p>}
        </div>
      )}

      {isMobile && (
        <div className="flex flex-col gap-2">
          {(rows ?? []).map((r) => (
            <div key={r.id} data-testid="wg-row" className="flex flex-col gap-2.5 rounded-[18px] border border-ln bg-sf p-3.5">
              <span className="flex items-center justify-between gap-2"><bdi dir="ltr" className="min-w-0 truncate text-sm font-semibold text-ink">{r.email}</bdi><Badge r={r} /></span>
              {r.grantedAt && <span className="text-[11px] text-mut">{when(r)}</span>}
              <span className="grid grid-cols-2 gap-2 text-xs text-mut">
                <span>تاريخ التسجيل<br /><strong className="font-semibold text-ink">{dateTimeAr(r.createdAt).split("،")[0]}</strong></span>
                <span>تأكيد البريد<br /><strong className="font-semibold text-ink">{r.confirmed ? "مؤكد" : "غير مؤكد"}</strong></span>
                <span>الرصيد<br /><strong className="font-semibold text-ink">{r.balance == null ? "—" : formatAr(r.balance)}</strong></span>
                <span>أول طلب<br /><strong className="font-semibold text-ink">{r.firstRequestAt ? dateTimeAr(r.firstRequestAt) : "—"}</strong></span>
                <span>أول شحن<br /><strong className="font-semibold text-ink">{r.toppedUpAt ? dateTimeAr(r.toppedUpAt) : "—"}</strong></span>
              </span>
              <span className="flex flex-wrap gap-2">
                <button type="button" onClick={() => onOpen(r.id)} className="min-h-11 cursor-pointer rounded-xl border border-ln2 bg-transparent px-4 text-xs text-ink">التفاصيل</button>
                <span data-slot="wg-row-actions" data-user={r.id} className="flex flex-wrap gap-2">{renderActions?.(r)}</span>
              </span>
            </div>
          ))}
          {rows && rows.length === 0 && <p className="m-0 p-8 text-center text-[13px] text-fnt">لا توجد حسابات مطابقة.</p>}
        </div>
      )}
    </>
  );
}

/** The two top banners: the switch is off, and the start date is missing (then no account is shown as eligible: fail closed, like the grant itself). */
export function GrantBanners({ data }: { data: Resp | null }) {
  if (!data) return null;
  const box = { background: "color-mix(in oklab, var(--bad) 8%, transparent)" };
  return (
    <>
      {!data.settings.enabled && (
        <p role="alert" data-testid="wg-off-banner" className="m-0 rounded-[14px] border border-bad/40 px-3.5 py-3 text-[13px] text-bad" style={box}>
          منحة الترحيب متوقفة حاليًا من الإعدادات؛ يُرفض المنح التلقائي ومنح الترحيب من الإدارة. «إضافة نقط يدويًا» متاحة بشكل طبيعي.
        </p>
      )}
      {!data.settings.from && (
        <p role="alert" data-testid="wg-no-from-banner" className="m-0 rounded-[14px] border border-bad/40 px-3.5 py-3 text-[13px] text-bad" style={box}>
          إعداد بداية المنحة ناقص: لا يظهر أي حساب كمؤهل حتى يُضبط تاريخ البدء.
        </p>
      )}
    </>
  );
}

export function WelcomeGrantsScreen() {
  const { isMobile, toast } = useAdmin();
  const [q, setQ] = useState("");
  const [applied, setApplied] = useState("");
  const [f, setF] = useState<Filter>({ group: "all", range: "all", dateBy: "signup" });
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<Resp | null>(null);
  const [error, setError] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [dialog, setDialog] = useState<{ kind: "grant" | "manual"; row: Row; seq: number } | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [bulk, setBulk] = useState<{ seq: number } | null>(null);

  useEffect(() => { const t = setTimeout(() => { setApplied(q.trim()); setPage(1); }, 350); return () => clearTimeout(t); }, [q]);
  const load = useCallback(async () => {
    const p = new URLSearchParams({ status: f.group ?? "all", range: f.range ?? "all", dateBy: f.dateBy ?? "signup", page: String(page), pageSize: String(isMobile ? 20 : 25), q: applied });
    if (f.reason) p.set("reason", f.reason);
    if (f.firstRequest) p.set("firstRequest", "1");
    if (f.toppedUp) p.set("toppedUp", "1");
    if (f.counted) p.set("counted", "1");
    if (f.range === "custom") { if (from) p.set("from", from); if (to) p.set("to", to); }
    try { setData(await adminFetch<Resp>(`/api/admin/welcome-grants?${p}`)); setError(""); } catch (e) { setError(e instanceof Error ? e.message : "تعذّر تحميل منح الترحيب"); }
  }, [f, from, to, page, applied, isMobile]);
  useEffect(() => { void load(); }, [load]);

  const applyCard = (c: Filter) => { setF({ group: c.group ?? "all", reason: c.reason, range: c.range ?? "all", dateBy: c.dateBy ?? "signup", firstRequest: c.firstRequest, toppedUp: c.toppedUp, counted: c.counted }); setQ(""); setApplied(""); setPage(1); };
  const rows = data?.rows ?? [];
  const lastPage = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const from1 = data ? (data.page - 1) * data.pageSize + 1 : 0;
  const mode = data?.settings.emailsMode;
  /** A new `seq` per opening: the dialog is mounted with it as its key, so its requestId is made per OPEN. */
  const openDialog = (kind: "grant" | "manual", row: Row) => setDialog((cur) => ({ kind, row, seq: (cur?.seq ?? 0) + 1 }));
  const dialogDone = (d: DialogDone) => { toast(d.messageAr); setDialog(null); setReloadKey((k) => k + 1); void load(); };
  const extraFilter = f.firstRequest || f.toppedUp || f.counted || f.reason;

  return (
    <div data-screen-label="WelcomeGrants" className="flex flex-col gap-3.5">
      <GrantBanners data={data} />
      <div className="flex flex-wrap items-center gap-2">
        {mode && <StatusBadge tone={mode === "on" ? "ok" : mode === "off" ? "bad" : "warn"} testId="wg-mode">{mode === "on" ? "وضع الإيميلات: مفعّل للجميع" : mode === "off" ? "وضع الإيميلات: متوقف" : "وضع الإيميلات: تجريبي (يُرسل لقائمة الاختبار فقط)"}</StatusBadge>}
        <span data-slot="wg-toolbar-actions" className="ms-auto flex flex-wrap gap-2">
          {data && <button type="button" data-testid="wg-bulk-open" disabled={!data.settings.enabled} title={data.settings.enabled ? undefined : "منحة الترحيب متوقفة حاليًا من الإعدادات"} onClick={() => setBulk((cur) => ({ seq: (cur?.seq ?? 0) + 1 }))} className="min-h-[46px] cursor-pointer rounded-full border-0 bg-ac px-4 text-[13px] font-semibold text-onac disabled:opacity-50">منح جماعي للحسابات المؤهلة</button>}
        </span>
      </div>

      <GrantCards data={data} onPick={applyCard} />

      <div className="flex flex-wrap items-center gap-2">
        <label className="flex min-h-[46px] min-w-[min(100%,240px)] flex-1 items-center gap-2 rounded-[14px] border border-ln bg-sf px-3.5 text-fnt">
          <AIcon d={ADMIN_IC.search} size={16} stroke={1.8} />
          <input type="text" value={q} onChange={(e) => setQ(e.target.value)} placeholder="ابحث بالبريد الإلكتروني (تظهر النتائج مقنّعة)" aria-label="بحث في منح الترحيب" className="min-w-0 flex-1 border-0 bg-transparent text-base text-ink outline-none" />
        </label>
        <label className="flex min-h-[46px] items-center gap-2 rounded-[14px] border border-ln2 bg-sf px-3.5 text-[13px] text-mut">
          <select value={f.range ?? "all"} onChange={(e) => { setF({ ...f, range: e.target.value as Range }); setPage(1); }} aria-label="النطاق الزمني" className="min-h-11 cursor-pointer border-0 bg-transparent text-[13px] font-semibold text-ink outline-none">
            {RANGES.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </select>
        </label>
        {f.range === "custom" && (
          <>
            <input type="date" value={from} onChange={(e) => { setFrom(e.target.value); setPage(1); }} aria-label="من" className="min-h-11 rounded-[14px] border border-ln2 bg-sf px-3 text-[13px] text-ink" />
            <input type="date" value={to} onChange={(e) => { setTo(e.target.value); setPage(1); }} aria-label="إلى" className="min-h-11 rounded-[14px] border border-ln2 bg-sf px-3 text-[13px] text-ink" />
          </>
        )}
      </div>

      <SegmentChips label="حالات منح الترحيب" items={GROUP_CHIPS} value={f.group ?? "all"} counts={data?.chips} onChange={(id) => { setF({ ...f, group: id, reason: undefined }); setPage(1); }} />
      {extraFilter && <button type="button" onClick={() => { setF({ group: f.group, range: f.range, dateBy: "signup" }); setPage(1); }} className="min-h-11 w-fit cursor-pointer rounded-full border border-ln2 bg-sf px-4 text-xs text-ink">فلتر البطاقة مفعّل — إلغاؤه ✕</button>}
      {data?.scanLimited && <p className="m-0 text-xs text-mut">تمت قراءة أحدث ٥٠٠٠ حساب فقط؛ ضيّق البحث أو النطاق الزمني.</p>}
      {data && data.failed.length > 0 && <p role="alert" className="m-0 text-xs text-bad">تعذّرت قراءة بعض البيانات، وقد تكون الأرقام ناقصة.</p>}
      {error && <p role="alert" className="m-0 text-[13px] text-bad">{error}</p>}

      <GrantList rows={data ? rows : null} isMobile={isMobile} onOpen={setOpen} renderActions={(r) => <RowActions row={r} points={data?.settings.points ?? 300} onGrant={() => openDialog("grant", r)} onManual={() => openDialog("manual", r)} />} />

      {data && data.total > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2.5 text-xs text-mut">
          <span>عرض {formatAr(from1)}–{formatAr(from1 + rows.length - 1)} من {formatAr(data.total)} حساب</span>
          <span className="flex gap-1.5">
            <button type="button" onClick={() => setPage((p) => Math.max(1, p - 1))} disabled={page <= 1} className="min-h-11 cursor-pointer rounded-xl border border-ln2 bg-sf px-3.5 text-xs text-ink disabled:opacity-40">→ السابق</button>
            <button type="button" onClick={() => setPage((p) => Math.min(lastPage, p + 1))} disabled={page >= lastPage} className="min-h-11 cursor-pointer rounded-xl border border-ln2 bg-sf px-3.5 text-xs text-ink disabled:opacity-40">التالي ←</button>
          </span>
        </div>
      )}
      {open && <GrantDrawer id={open} reloadKey={reloadKey} onClose={() => setOpen(null)} points={data?.settings.points ?? 300} onGrant={(r) => openDialog("grant", r)} onManual={(r) => openDialog("manual", r)} />}
      {dialog?.kind === "grant" && data && <GrantDialog key={dialog.seq} row={dialog.row} settings={data.settings} grantsToday={data.cards.grantsToday.count} onClose={() => setDialog(null)} onDone={dialogDone} />}
      {bulk && data && <BulkGrantDialog key={bulk.seq} range={{ range: f.range ?? "all", from, to }} enabled={data.settings.enabled} onClose={() => setBulk(null)} onChanged={() => { setReloadKey((k) => k + 1); void load(); }} />}
      {dialog?.kind === "manual" && data && <ManualAddDialog key={dialog.seq} row={dialog.row} dailyCap={data.settings.dailyCap} onClose={() => setDialog(null)} onDone={dialogDone} />}
    </div>
  );
}

const BTN = "min-h-11 cursor-pointer rounded-xl border border-ln2 bg-transparent px-4 text-xs text-ink";
/** The two W2c buttons of one row. They only open the dialogs; the dialogs own the requests. */
export function RowActions({ row, points, onGrant, onManual }: { row: Row; points: number; onGrant: () => void; onManual: () => void }) {
  return (
    <>
      <button type="button" onClick={onGrant} aria-label={`منح ${formatAr(points)} نقطة لهذا الحساب`} className={BTN}>{`منح ${formatAr(points)}`}</button>
      <button type="button" onClick={onManual} aria-label="إضافة نقط يدويًا لهذا الحساب" className={BTN}>نقط يدويًا</button>
    </>
  );
}

/** The drawer's content: the summary, the grant events and the ledger rows. The action area is a slot: empty unless `actions` is given (W2c fills it; W4 later). */
export function GrantDrawerBody({ d, actions }: { d: Detail; actions?: ReactNode }) {
  const r = d.row;
  return (
    <>
            <div><StatusBadge tone={statusBadge(r.group, r.reason).tone}>{statusBadge(r.group, r.reason).text}</StatusBadge></div>
            <div>
              <KV k="تاريخ التسجيل" v={dateTimeAr(r.createdAt)} />
              <KV k="تأكيد البريد" v={r.confirmed ? "مؤكد" : "غير مؤكد"} />
              <KV k="حالة المنحة" v={statusBadge(r.group, r.reason).text} />
              <KV k="مصدر المنحة ووقتها" v={r.grantedAt ? `${SOURCE_AR[r.sourceLabel]} · ${dateTimeAr(r.grantedAt)}` : "—"} />
              <KV k="أول طلب" v={r.firstRequestAt ? dateTimeAr(r.firstRequestAt) : "—"} />
              <KV k="أول شحن بعد المنحة" v={r.toppedUpAt ? dateTimeAr(r.toppedUpAt) : "—"} />
              <div data-slot="wg-drawer-email-status" />
            </div>
            <div data-slot="wg-drawer-actions" className="flex flex-wrap gap-2">{actions}</div>
            <h3 className="m-0 text-sm font-semibold text-ink">أحداث المنحة</h3>
            {d.events.length === 0 && <p className="m-0 text-xs text-mut">لا توجد أحداث.</p>}
            {d.events.map((e, i) => <p key={i} className="m-0 flex justify-between gap-2 text-xs text-ink2"><span>{reasonAr(e.reason)}{e.detail ? ` · ${e.detail}` : ""}</span><span className="text-mut">{dateTimeAr(e.createdAt)}</span></p>)}
            <h3 className="m-0 text-sm font-semibold text-ink">سجل النقاط</h3>
            {d.ledger.map((l) => (
              <p key={l.id} className="m-0 flex items-center justify-between gap-2 border-b border-ln py-2 text-xs text-ink2">
                <span className="min-w-0 truncate">{l.note || l.type}</span>
                <span className="flex shrink-0 gap-2"><strong style={{ color: l.delta > 0 ? "var(--ok)" : "var(--mut)" }}>{`${l.delta > 0 ? "+" : "-"}${formatAr(Math.abs(l.delta))}`}</strong><span className="text-mut">{dateTimeAr(l.createdAt)}</span></span>
              </p>
            ))}
    </>
  );
}

function GrantDrawer({ id, reloadKey, points, onClose, onGrant, onManual }: { id: string; reloadKey: number; points: number; onClose: () => void; onGrant: (r: Row) => void; onManual: (r: Row) => void }) {
  const [d, setD] = useState<Detail | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => { let live = true; adminFetch<Detail>(`/api/admin/welcome-grants/${id}`).then((x) => live && setD(x)).catch((e) => live && setErr(e instanceof Error ? e.message : "تعذّر تحميل التفاصيل")); return () => { live = false; }; }, [id, reloadKey]);
  const r = d?.row;
  return (
    <Sheet label="تفاصيل منحة الترحيب" onClose={onClose}>
      <div className="flex flex-col gap-3 overflow-y-auto p-4">
        <SheetHandle />
        <div className="flex items-center justify-between gap-2">
          <span className="min-w-0"><bdi dir="ltr" className="block truncate text-sm font-semibold text-ink">{r?.email ?? "…"}</bdi>{r && <span className="font-display text-xl text-ink">{formatAr(r.balance ?? 0)} نقطة</span>}</span>
          <button type="button" onClick={onClose} aria-label="إغلاق" className="min-h-11 cursor-pointer rounded-full border border-ln2 bg-transparent px-4 text-xs text-ink">إغلاق</button>
        </div>
        {err && <p role="alert" className="m-0 text-[13px] text-bad">{err}</p>}
        {d && <GrantDrawerBody d={d} actions={(
          <>
            <button type="button" onClick={() => onGrant(d.row)} className={BTN}>{`منح ${formatAr(points)} نقطة`}</button>
            <button type="button" onClick={() => onManual(d.row)} className={BTN}>إضافة نقط يدويًا</button>
          </>
        )} />}
      </div>
    </Sheet>
  );
}

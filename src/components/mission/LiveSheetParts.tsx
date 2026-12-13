"use client";

import { formatAr } from "@/lib/arabicDigits";
import { LIVE_PROGRESS_LABEL_AR, counterPartsAr, type LiveTone, type StatusLine } from "@/lib/agentMission/stage2/liveSheetView";
import type { HiddenEdges } from "@/lib/agentMission/stage2/liveSheetFit";

/**
 * THE SMALL PARTS THE DESKTOP SHEET AND THE PHONE CARD SHARE (handoff «Diger live sheet»): the live dot, the counter, the progress bar and the status line. Pure drawing.
 */

/** The dot: breathing green while rows land, still grey when quiet, gold while reconnecting, still green once done. */
export function LiveSheetDot({ tone }: { tone: LiveTone }) {
  const color = tone === "retry" ? "var(--gold)" : tone === "quiet" ? "var(--fnt)" : "var(--ok)";
  const breathing = tone === "live" || tone === "waiting";
  return <span aria-hidden="true" data-testid="live-dot" data-tone={tone} className={`h-2 w-2 shrink-0 rounded-full ${breathing ? "ls-breathe" : ""}`} style={{ background: color }} />;
}

/** «٨٠ من ١٢٠»: the number in the display face, the words after it quieter; before the first row only the words (never a lone «٠»). */
export function LiveSheetCounter({ delivered, promised, size = "desk" }: { delivered: number; promised: number | null; size?: "desk" | "phone" }) {
  const c = counterPartsAr(delivered, promised);
  return (
    <p role="status" aria-live="polite" aria-label={c.label} className="m-0 flex min-w-0 items-baseline gap-[5px] whitespace-nowrap" data-testid="live-grid-counter">
      {c.num ? <span className="font-display text-[22px] font-semibold leading-none text-ink [font-variant-numeric:tabular-nums]" data-testid="live-counter-num">{c.num}</span> : null}
      <span className={`min-w-0 truncate text-mut ${size === "phone" ? "text-[12px]" : "text-[12.5px]"}`} data-testid="live-counter-rest">{c.rest}</span>
    </p>
  );
}

/** The bar: delivered of promised (full above the promise; the counter says why). With no promised total a hairline instead (`rule`), or nothing. */
export function LiveSheetBar({ delivered, promised, thick = 3, rule = true }: { delivered: number; promised: number | null; thick?: number; rule?: boolean }) {
  if (promised === null || !(promised > 0)) return rule ? <div aria-hidden="true" className="h-px bg-ln" /> : null;
  const pct = Math.min(100, (delivered / promised) * 100);
  return (
    <div role="progressbar" aria-label={LIVE_PROGRESS_LABEL_AR} aria-valuemin={0} aria-valuemax={promised} aria-valuenow={Math.min(delivered, promised)} data-testid="live-progress" className="overflow-hidden bg-ln" style={{ height: thick, borderRadius: thick > 3 ? 2 : 0 }}>
      <div className="h-full transition-[width] duration-[600ms] [transition-timing-function:cubic-bezier(.2,.7,.2,1)] motion-reduce:transition-none" style={{ width: `${pct}%`, background: "var(--bar)" }} />
    </div>
  );
}

/** The status line: the time of the newest work-log line, its text, and how long ago the last row landed. */
export function LiveStatusLine({ line, wrap = false }: { line: StatusLine; wrap?: boolean }) {
  return (
    <p className={`m-0 flex min-w-0 gap-2 text-[12px] ${wrap ? "items-start leading-[1.55]" : "items-center"}`} style={{ color: line.tone === "retry" ? "var(--goldT)" : "var(--mut)" }} data-testid="live-status" data-tone={line.tone}>
      {line.timeAr ? <span className="shrink-0 text-fnt [font-variant-numeric:tabular-nums]">{line.timeAr}</span> : null}
      <span className={`min-w-0 flex-1 ${wrap ? "" : "truncate"}`} data-testid="live-status-text">{line.textAr}{wrap && line.agoAr ? <span className="text-fnt"> · {line.agoAr === "الآن" ? "آخر إضافة الآن" : line.agoAr}</span> : null}</span>
      {!wrap && line.agoAr ? <span className="shrink-0 text-fnt">{line.agoAr}</span> : null}
    </p>
  );
}

/** The overflow cue's two buttons (a mouse has no sideways wheel): reach the columns the panel is too narrow for, and come back. */
export const LIVE_COLS_MORE_AR = "أعمدة أكثر";
export const LIVE_COLS_BACK_AR = "الأعمدة السابقة";
export interface GridEdges extends HiddenEdges { sbw: number; sbh: number }
export const NO_EDGES: GridEdges = { left: false, right: false, sbw: 0, sbh: 0 };

/** THE OVERFLOW CUE, the fade: while columns wait at the grid's left edge, a soft fade there says «there is more» (it also softens a column cut by the edge). It never takes a click. Nothing when everything fits. */
export function LiveSheetEdgeFade({ edges }: { edges: GridEdges }) {
  if (!edges.left) return null;
  return <div aria-hidden="true" data-testid="live-cols-fade" className="pointer-events-none absolute z-[5] w-9" style={{ left: edges.sbw, top: 0, bottom: edges.sbh, background: "linear-gradient(to right, color-mix(in oklab, var(--sf) 94%, transparent), transparent)" }} />;
}

function NavChevron({ dir }: { dir: "left" | "right" }) {
  return (
    <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d={dir === "left" ? "M10 3.5L5.5 8L10 12.5" : "M6 3.5L10.5 8L6 12.5"} />
    </svg>
  );
}

/** THE OVERFLOW CUE, the buttons: in the grid's footer, only while the grid hides columns on some side; the one that has nowhere to go is disabled. Nothing when everything fits. */
export function LiveSheetColsNav({ edges, onMore, onBack }: { edges: GridEdges; onMore: () => void; onBack: () => void }) {
  if (!edges.left && !edges.right) return null;
  const btn = "inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border bg-sf p-0 text-ink enabled:border-ink2/40 enabled:hover:bg-sf2 disabled:border-ln disabled:opacity-30";
  return (
    <div className="flex shrink-0 flex-row-reverse items-center gap-1.5 py-1 pe-2" data-testid="live-cols-nav">
      <button type="button" onClick={onMore} disabled={!edges.left} aria-label={LIVE_COLS_MORE_AR} title={LIVE_COLS_MORE_AR} data-testid="live-cols-more" className={btn}><NavChevron dir="left" /></button>
      <button type="button" onClick={onBack} disabled={!edges.right} aria-label={LIVE_COLS_BACK_AR} title={LIVE_COLS_BACK_AR} data-testid="live-cols-back" className={btn}><NavChevron dir="right" /></button>
    </div>
  );
}

export const countAr = (n: number): string => formatAr(n);

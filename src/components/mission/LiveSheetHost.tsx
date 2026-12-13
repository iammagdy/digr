"use client";

import { createContext, useContext, useEffect, useRef } from "react";
import { LIVE_EMPTY_DATA, LiveSheetView } from "./LiveSheetPanel";
import { LiveSheetBar, LiveSheetDot } from "./LiveSheetParts";
import type { LiveReach } from "@/hooks/useLiveSheet";
import type { LiveData, LiveWindow } from "@/lib/agentMission/stage2/livePoller";
import { LIVE_FINAL_TITLE_AR, LIVE_GRID_TITLE_AR, LIVE_HIDE_AR, counterPartsAr, statusLineOf } from "@/lib/agentMission/stage2/liveSheetView";

export interface LiveSheetHostEntry {
  missionId: string;
  missionLive: boolean;
  rowsHint: number;
  onData: (data: LiveData | null) => void;
  excelName: string | null;
  onDownload: ((name: string) => void) | null;
}

export interface LiveSheetHostValue {
  register: (entry: LiveSheetHostEntry) => void;
  unregister: (missionId: string) => void;
}

export const LiveSheetHostContext = createContext<LiveSheetHostValue | null>(null);
export const useLiveSheetHost = (): LiveSheetHostValue | null => useContext(LiveSheetHostContext);

/** Mounts inside AgentMissionCard when hosted by the chat split-view, syncing the mission's live sheet state to the host without rendering inline. */
export function LiveSheetHostBridge({ missionId, missionLive, rowsHint, onData, excelName, onDownload }: LiveSheetHostEntry) {
  const host = useLiveSheetHost();
  const onDataRef = useRef(onData);
  onDataRef.current = onData;
  const onDownloadRef = useRef(onDownload);
  onDownloadRef.current = onDownload;

  useEffect(() => {
    if (!host) return undefined;
    host.register({
      missionId,
      missionLive,
      rowsHint,
      onData: (d) => onDataRef.current(d),
      excelName,
      onDownload: onDownloadRef.current ? (name) => onDownloadRef.current?.(name) : null,
    });
  }, [host, missionId, missionLive, rowsHint, excelName]);

  useEffect(() => {
    if (!host) return undefined;
    return () => {
      onDataRef.current(null);
      host.unregister(missionId);
    };
  }, [host, missionId]);

  return null;
}

export const LIVE_REOPEN_AR = "اعرض الجدول";
export const LIVE_DOWNLOAD_EXCEL_AR = "تنزيل إكسل";
export const LIVE_FULLSCREEN_AR = "ملء الشاشة";
export const LIVE_EXIT_FULLSCREEN_AR = "تصغير الشاشة";
export const LIVE_MOBILE_TAB_CHAT_AR = "المحادثة";
export const LIVE_MOBILE_TAB_SHEET_AR = "الجدول";

export function sheetCounterText(data: LiveData | null): string {
  if (!data || data.delivered <= 0) return "";
  return counterPartsAr(data.delivered, data.promised).label;
}

function dotToneOf(data: LiveData | null, failing = false) {
  if (!data) return "waiting" as const;
  const now = Date.now();
  return statusLineOf({ status: data.status, failing, shown: data.delivered, pending: 0, workLog: data.workLog, lastRowAt: null, sinceMs: now, nowMs: now }).tone;
}

/** Mobile/tablet (< 1024 px) top switch bar: «المحادثة | الجدول (٩ من ٣٠)». */
export function LiveSheetMobileSwitch({
  tab,
  onTab,
  data,
}: {
  tab: "chat" | "sheet";
  onTab: (next: "chat" | "sheet") => void;
  data: LiveData | null;
}) {
  const counter = sheetCounterText(data);
  const tone = dotToneOf(data);
  return (
    <div role="tablist" aria-label="عرض المحادثة والجدول" data-testid="live-mobile-switch" dir="rtl" className="grid h-11 shrink-0 grid-cols-2 border-b border-ln bg-sf lg:hidden">
      <button
        type="button"
        role="tab"
        aria-selected={tab === "chat"}
        data-testid="live-mobile-tab-chat"
        onClick={() => onTab("chat")}
        className={`min-h-11 cursor-pointer border-0 bg-transparent text-[13.5px] transition-colors ${tab === "chat" ? "border-b-2 border-ac font-semibold text-ink" : "font-medium text-mut"}`}
      >
        {LIVE_MOBILE_TAB_CHAT_AR}
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={tab === "sheet"}
        data-testid="live-mobile-tab-sheet"
        onClick={() => onTab("sheet")}
        className={`flex min-h-11 cursor-pointer items-center justify-center gap-1.5 border-0 bg-transparent text-[13.5px] transition-colors ${tab === "sheet" ? "border-b-2 border-ac font-semibold text-ink" : "font-medium text-mut"}`}
      >
        <LiveSheetDot tone={tone} />
        <span>{counter ? `${LIVE_MOBILE_TAB_SHEET_AR} (${counter})` : LIVE_MOBILE_TAB_SHEET_AR}</span>
      </button>
    </div>
  );
}

/** Mobile/tablet (< 1024 px) sticky bar directly above the composer on the chat tab. */
export function LiveSheetMobileBar({ data, onOpen }: { data: LiveData | null; onOpen: () => void }) {
  const counter = sheetCounterText(data);
  const tone = dotToneOf(data);
  const label = counter ? `${LIVE_MOBILE_TAB_SHEET_AR}: ${counter} — افتح` : `${LIVE_MOBILE_TAB_SHEET_AR} — افتح`;
  return (
    <div className="shrink-0 px-3 pb-2 lg:hidden">
      <button
        type="button"
        onClick={onOpen}
        data-testid="live-mobile-sticky-bar"
        dir="rtl"
        className="flex min-h-11 w-full cursor-pointer items-center justify-between gap-2 rounded-xl border border-ln bg-sf2 px-3 text-start text-[13px] font-medium text-ink"
      >
        <span className="flex min-w-0 items-center gap-2">
          <LiveSheetDot tone={tone} />
          <span className="truncate">{label}</span>
        </span>
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="shrink-0 text-mut">
          <path d="m15 18-6-6 6-6" />
        </svg>
      </button>
    </div>
  );
}

/** Desktop (≥ 1024 px) compact reopen pill shown when the customer hid the split sheet panel. */
export function LiveSheetReopenBar({ data, onReopen }: { data: LiveData | null; onReopen: () => void }) {
  const counter = sheetCounterText(data);
  const tone = dotToneOf(data);
  return (
    <div className="hidden shrink-0 items-center justify-end border-b border-ln bg-sf/90 px-4 py-2 lg:flex" dir="rtl">
      <button
        type="button"
        onClick={onReopen}
        data-testid="live-sheet-reopen"
        className="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-full border border-ln2 bg-sf px-3.5 text-[12.5px] font-semibold text-ink hover:bg-sf2"
      >
        <LiveSheetDot tone={tone} />
        <span>{counter ? `${LIVE_REOPEN_AR}: ${counter}` : LIVE_REOPEN_AR}</span>
      </button>
    </div>
  );
}

/** Dedicated split-view / mobile full-screen Live Sheet panel with sticky header, actions, and full-height grid/cards. */
export function LiveSheetSplitPanel({
  data,
  waiting,
  missionLive,
  reach,
  setWindow,
  excelName,
  onDownload,
  fullScreen,
  onToggleFullScreen,
  onHide,
  mobileVisible,
  missionId,
}: {
  data: LiveData | null;
  waiting: boolean;
  missionLive: boolean;
  reach: LiveReach;
  setWindow: (w: Partial<LiveWindow>) => void;
  excelName: string | null;
  onDownload: ((name: string) => void) | null;
  fullScreen: boolean;
  onToggleFullScreen: () => void;
  onHide: () => void;
  mobileVisible: boolean;
  missionId?: string;
}) {
  useEffect(() => {
    if (!fullScreen) return undefined;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onToggleFullScreen(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [fullScreen, onToggleFullScreen]);

  const view = data ?? (waiting && missionLive ? LIVE_EMPTY_DATA : null);
  if (!view) return null;

  const done = view.status !== "running";
  const title = done ? LIVE_FINAL_TITLE_AR : LIVE_GRID_TITLE_AR;
  const counter = counterPartsAr(view.delivered, view.promised).label;
  const tone = dotToneOf(view, reach === "failing");

  const desktopClass = fullScreen
    ? "fixed inset-0 z-50 flex flex-col bg-sf"
    : `${mobileVisible ? "flex flex-1" : "hidden lg:flex lg:flex-1"} min-w-0 h-full flex-col bg-sf lg:border-s lg:border-ln`;

  return (
    <section
      dir="rtl"
      lang="ar"
      aria-label={title}
      data-testid="live-split-panel"
      data-fullscreen={fullScreen ? "true" : "false"}
      className={desktopClass}
    >
      <header data-testid="live-split-header" className="flex min-h-12 shrink-0 items-center justify-between gap-2 border-b border-ln bg-sf px-4">
        <div className="flex min-w-0 items-center gap-2.5">
          <LiveSheetDot tone={tone} />
          <h2 className="m-0 truncate text-[14px] font-semibold text-ink">{title}</h2>
          <span className="shrink-0 text-[13px] font-semibold text-ink2 [font-variant-numeric:tabular-nums]" data-testid="live-split-counter">
            {counter}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {done && excelName && onDownload ? (
            <button
              type="button"
              onClick={() => onDownload(excelName)}
              data-testid="live-split-download"
              className="min-h-11 cursor-pointer rounded-full border-0 bg-ac px-3.5 text-[12.5px] font-semibold text-onac hover:opacity-90"
            >
              {LIVE_DOWNLOAD_EXCEL_AR}
            </button>
          ) : null}
          <button
            type="button"
            onClick={onHide}
            data-testid="live-split-hide"
            className="hidden min-h-11 cursor-pointer items-center rounded-full border border-ln2 bg-transparent px-3 text-[12.5px] text-ink hover:bg-sf2 lg:inline-flex"
          >
            {LIVE_HIDE_AR}
          </button>
          <button
            type="button"
            onClick={onToggleFullScreen}
            aria-label={fullScreen ? LIVE_EXIT_FULLSCREEN_AR : LIVE_FULLSCREEN_AR}
            aria-pressed={fullScreen}
            data-testid="live-split-fullscreen"
            className="hidden min-h-11 min-w-11 cursor-pointer items-center justify-center rounded-lg border border-ln bg-transparent text-ink2 hover:bg-sf2 hover:text-ink lg:inline-flex"
          >
            {fullScreen ? (
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M8 3v3a2 2 0 0 1-2 2H3m18 0h-3a2 2 0 0 1-2-2V3m0 18v-3a2 2 0 0 1 2-2h3M3 16h3a2 2 0 0 1 2 2v3" />
              </svg>
            ) : (
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" />
              </svg>
            )}
          </button>
        </div>
      </header>
      <LiveSheetBar delivered={view.delivered} promised={view.promised} />
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <LiveSheetView data={view} onWindow={setWindow} reach={reach} panelMode fullHeight maxCards={50} missionId={missionId} />
      </div>
    </section>
  );
}

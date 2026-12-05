import { toArabicDigits } from "../../src/lib/arabicDigits";
import type { MissionEventInput } from "./types";
import type { ToolSpec } from "./tools";

/**
 * DT-20261204-mission-progress-2, item 1. The model-planned path (the agent that searches the catalog and reads samples with tools, ~2 minutes and ~30 model turns) wrote NO customer line
 * of its own unless the model happened to call `report_progress`: live msn_c84f5e02b02d9c52484d sat silent for 2 minutes. Here CODE writes the line, from what really happened: after a
 * source tool call that WORKED, one Arabic line from a closed set of two sentences with the running number («الفحص ٣», «القراءة ٢») and the same number in `counts`. The text never names
 * a source, a provider or an endpoint; the number is the only thing that changes, so every line is a real step. A call that failed or was refused writes nothing (nothing was done).
 * Planning only: the execution phase and the listed path (the LLM planner, which writes its own lines) are untouched.
 */
export type SourceToolRole = "search" | "read";

/** The role of each source tool, by the tool's own name in tools.ts. A tool that is not here (collect_pages writes its own page lines; propose_plan, ask_question, save_rows, run_code, report_progress …) writes nothing. */
export const SOURCE_TOOL_ROLE: Readonly<Record<string, SourceToolRole>> = {
  catalog_search: "search",
  describe_endpoint: "search",
  web_search: "search",
  treg_call: "read",
  web_scrape: "read",
  parse_page: "read",
  people_search: "read",
};

export interface SourceProgressState { searches: number; reads: number }
export const newSourceProgressState = (): SourceProgressState => ({ searches: 0, reads: 0 });

export const searchLineAr = (n: number): string => `نفحص المصادر المتاحة لطلبك · الفحص ${toArabicDigits(n)}`;
/** The read line says «نجرّب»: a call that returned without an error does not prove the sample had rows, so the line describes an attempt (Designer copy, COPY.md). */
export const readLineAr = (n: number): string => `نجرّب قراءة عينة من المصدر · القراءة ${toArabicDigits(n)}`;

/** The mark of these lines in `counts` (the card shows the newest marked line as its live line, customerView.ts `LIVE_LINE_COUNT_KEY`; it has no customer wording, so it is never printed). */
export const LIVE_LINE_KEY = "live_line";

/**
 * DT-20261204-mission-progress-3, item 1, FIXED by DT-20261205-thinking-line-fix. The first design counted the quiet from the last SOURCE call and was cancelled by any tool, so the closing minute
 * of a planning run (the model's turns every 1-9 s with tools that are not source reads) never reached its 10 s: live msn_1f07a3aaf4b946ae8e93 and msn_bf7b5f1b06948b1fd807 showed no new line for 40 s and 33 s.
 * Now the clock is the CUSTOMER's: the time since the last line that CHANGED THE HEADLINE the card shows while planning, by the very rule customerView.ts uses (`discoveryLine`: the newest progress event carrying the live_line mark): a source line or this watch's own line.
 * An event without the mark (the model's report_progress, a page line, a system event) does not restart the clock, and neither does anything a tool does in between.
 * After THINKING_GAP_MS of that, the next sentence of a short ladder (three sentences, never repeated); a real line starts the ladder again; after the third sentence nothing more until a real line (the card's own tick goes on).
 * N1 stays: while a SOURCE call is in flight no line is written (the model is not the one that is slow); when that call ends without writing a line, the due line is written at once.
 * No number, no time, no source name, no promise.
 */
export const THINKING_GAP_MS = 12_000;
export const THINKING_MAX_LINES = 3;
const THINKING_LINES_AR = [
  "نراجع ما وصلنا إليه ونحدد الخطوة التالية",
  "ما زلنا نراجع ما وصلنا إليه قبل الخطوة التالية",
  "نرتّب تفاصيل طلبك لنجهّز ردّنا عليك",
] as const;
export const thinkingLineAr = (n: 1 | 2 | 3): string => THINKING_LINES_AR[n - 1];

export interface ThinkingWatch {
  /** A line that changes the card's headline was written (a source line; or any marked line written through the run's store): the quiet and the ladder start again from here. */
  noteVisible(): void;
  /** A source call started / ended (N1: while one is in flight no thinking line is written; a call that ends without a line of its own releases the line that fell due). */
  sourceStarted(): void;
  sourceEnded(): void;
  /** The run ended: nothing is written after this. */
  dispose(): void;
}

export function createThinkingWatch(deps: { addEvent: (event: MissionEventInput) => Promise<void>; setTimer?: (fn: () => void, ms: number) => unknown; clearTimer?: (handle: unknown) => void }): ThinkingWatch {
  const setTimer = deps.setTimer ?? ((fn, ms) => { const h = setTimeout(fn, ms); (h as { unref?: () => void }).unref?.(); return h; });
  const clearTimer = deps.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  let handle: unknown = null;
  let generation = 0;
  let disposed = false;
  let level = 0;
  let inFlight = 0;
  let waiting = false;
  const cancel = (): void => { generation += 1; if (handle !== null) { clearTimer(handle); handle = null; } };
  const schedule = (ms: number): void => {
    const mine = generation;
    handle = setTimer(() => {
      handle = null;
      if (disposed || mine !== generation) return;
      fire(mine);
    }, ms);
  };
  const fire = (mine: number): void => {
    if (inFlight > 0) { waiting = true; return; }
    level += 1;
    const n = level as 1 | 2 | 3;
    void (async () => {
      try { await deps.addEvent({ kind: "progress", message_ar: thinkingLineAr(n), counts: { thinking: n, [LIVE_LINE_KEY]: 1 } }); } catch { /* a line that could not be written is not worth anything */ }
      if (!disposed && mine === generation && level < THINKING_MAX_LINES) schedule(THINKING_GAP_MS);
    })();
  };
  return {
    noteVisible() { if (disposed) return; level = 0; waiting = false; cancel(); schedule(THINKING_GAP_MS); },
    sourceStarted() { inFlight += 1; },
    sourceEnded() { inFlight = Math.max(0, inFlight - 1); if (inFlight === 0 && waiting && !disposed) { waiting = false; cancel(); schedule(0); } },
    dispose() { disposed = true; cancel(); },
  };
}

/** Does this event change the headline the card shows while planning? The same selection rule as customerView.ts `discoveryLine` (the mark is `LIVE_LINE_KEY`, never the words): a progress event with the live_line mark. */
export const changesHeadline = (event: MissionEventInput): boolean => event.kind === "progress" && event.counts?.[LIVE_LINE_KEY] === 1;

/** Symbol under which `observeVisibleLines` exposes the unwrapped store so identity-keyed caches (`runState`) share one key across proxies. */
export const RAW_STORE: unique symbol = Symbol("diger.rawStore");

/** The store of the run, seen through the customer's eyes: an event written through it that changes the headline (`changesHeadline`) tells the watch that the customer has something new; every other event (unmarked progress, system, call, result) does not. */
export function observeVisibleLines<T extends { addEvent(missionId: string, event: MissionEventInput): Promise<void> }>(store: T, onLine: () => void): T {
  const raw = ((store as unknown as Record<symbol, unknown>)[RAW_STORE] as T | undefined) ?? store;
  return new Proxy(store, {
    get(target, prop) {
      if (prop === RAW_STORE) return raw;
      if (prop === "addEvent") return async (missionId: string, event: MissionEventInput) => { await target.addEvent(missionId, event); if (changesHeadline(event)) onLine(); };
      const value = Reflect.get(target, prop, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

/**
 * The same tools, each wrapped so that a call whose result is not `ok: false` writes its line after it. The result of the call is returned unchanged; a failure to write is swallowed
 * (the mission never waits on, or fails because of, a progress line).
 */
export function withSourceProgress(
  tools: ToolSpec[],
  deps: { addEvent: (event: MissionEventInput) => Promise<void>; state: SourceProgressState; stagesTotal?: number; /** the customer's quiet clock (absent: no thinking line) */ watch?: ThinkingWatch },
): ToolSpec[] {
  return tools.map((tool) => {
    const role = SOURCE_TOOL_ROLE[tool.name];
    // a tool that is not a source read needs no wrapper: the watch is keyed on the customer's lines, not on tool types
    if (!role) return tool;
    return {
      ...tool,
      handler: async (args: Record<string, any>) => {
        deps.watch?.sourceStarted();
        try {
          const result = await tool.handler(args);
          if (result && (result as { ok?: unknown }).ok !== false) {
            try {
              if (role === "search") {
                deps.state.searches += 1;
                await deps.addEvent({ kind: "progress", message_ar: searchLineAr(deps.state.searches), counts: { sources: deps.state.searches, [LIVE_LINE_KEY]: 1 } });
              } else {
                deps.state.reads += 1;
                await deps.addEvent({ kind: "progress", message_ar: readLineAr(deps.state.reads), counts: { samples: deps.state.reads, ...(deps.stagesTotal && deps.stagesTotal > 0 ? { stages: deps.stagesTotal } : {}), [LIVE_LINE_KEY]: 1 } });
              }
              deps.watch?.noteVisible();
            } catch { /* a line that could not be written is not worth a failed tool call */ }
          }
          return result;
        } finally {
          deps.watch?.sourceEnded();
        }
      },
    };
  });
}

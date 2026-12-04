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
 * DT-20261204-mission-progress-3, item 1. The model THINKS between two tool calls (live 5/5 run 3: 35 s on «القراءة ٣» with only the «منذ N ثانية» tick). The honest line for that time is
 * written by code from the one fact it knows: a source call has returned and no tool has started since, so the model is deciding. After THINKING_FIRST_AFTER_MS of that, line 1; THINKING_SECOND_AFTER_MS
 * later, line 2 (a different sentence, so it is a real change); then nothing more until the next tool call (the card's own tick and one-minute sentence go on). No number, no time, no source name.
 * The timer is cancelled by the next tool call and by the end of the run, so a line is never written about a gap that is over.
 */
export const THINKING_FIRST_AFTER_MS = 10_000;
export const THINKING_SECOND_AFTER_MS = 15_000;
export const thinkingLineAr = (n: 1 | 2): string => (n === 1 ? "نراجع ما وصلنا إليه ونحدد الخطوة التالية" : "ما زلنا نراجع ما وصلنا إليه قبل الخطوة التالية");

export interface ThinkingWatch {
  /** A source call returned: start counting the model's quiet. */
  arm(): void;
  /** A tool call started: the gap is over. */
  disarm(): void;
  /** The run ended: nothing is written after this. */
  dispose(): void;
}

export function createThinkingWatch(deps: { addEvent: (event: MissionEventInput) => Promise<void>; setTimer?: (fn: () => void, ms: number) => unknown; clearTimer?: (handle: unknown) => void }): ThinkingWatch {
  const setTimer = deps.setTimer ?? ((fn, ms) => { const h = setTimeout(fn, ms); (h as { unref?: () => void }).unref?.(); return h; });
  const clearTimer = deps.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  let handle: unknown = null;
  let generation = 0;
  let disposed = false;
  const cancel = (): void => { generation += 1; if (handle !== null) { clearTimer(handle); handle = null; } };
  const schedule = (n: 1 | 2, mine: number): void => {
    handle = setTimer(() => {
      handle = null;
      if (disposed || mine !== generation) return;
      void (async () => {
        try { await deps.addEvent({ kind: "progress", message_ar: thinkingLineAr(n), counts: { thinking: n, [LIVE_LINE_KEY]: 1 } }); } catch { /* a line that could not be written is not worth anything */ }
        if (n === 1 && !disposed && mine === generation) schedule(2, mine);
      })();
    }, n === 1 ? THINKING_FIRST_AFTER_MS : THINKING_SECOND_AFTER_MS);
  };
  return {
    arm() { if (disposed) return; cancel(); schedule(1, generation); },
    disarm() { cancel(); },
    dispose() { disposed = true; cancel(); },
  };
}

/**
 * The same tools, each wrapped so that a call whose result is not `ok: false` writes its line after it. The result of the call is returned unchanged; a failure to write is swallowed
 * (the mission never waits on, or fails because of, a progress line).
 */
export function withSourceProgress(
  tools: ToolSpec[],
  deps: { addEvent: (event: MissionEventInput) => Promise<void>; state: SourceProgressState; stagesTotal?: number; /** item 1 of mission-progress-3: the quiet between two tool calls (absent: no thinking line, as before) */ watch?: ThinkingWatch },
): ToolSpec[] {
  // amendment 1 (N1): the calls in flight at this moment (any wrapped tool); the thinking timer is armed only when a call returns and NONE is left running (a fast call that returns while a slow read goes on is not a thinking gap)
  let inFlight = 0;
  return tools.map((tool) => {
    const role = SOURCE_TOOL_ROLE[tool.name];
    if (!role && !deps.watch) return tool;
    return {
      ...tool,
      handler: async (args: Record<string, any>) => {
        deps.watch?.disarm();
        inFlight += 1;
        let result: Awaited<ReturnType<ToolSpec["handler"]>>;
        try { result = await tool.handler(args); } finally { inFlight -= 1; }
        if (!role) return result;
        if (result && (result as { ok?: unknown }).ok !== false) {
          try {
            if (role === "search") {
              deps.state.searches += 1;
              await deps.addEvent({ kind: "progress", message_ar: searchLineAr(deps.state.searches), counts: { sources: deps.state.searches, [LIVE_LINE_KEY]: 1 } });
            } else {
              deps.state.reads += 1;
              await deps.addEvent({ kind: "progress", message_ar: readLineAr(deps.state.reads), counts: { samples: deps.state.reads, ...(deps.stagesTotal && deps.stagesTotal > 0 ? { stages: deps.stagesTotal } : {}), [LIVE_LINE_KEY]: 1 } });
            }
          } catch { /* a line that could not be written is not worth a failed tool call */ }
        }
        if (inFlight === 0) deps.watch?.arm();
        return result;
      },
    };
  });
}

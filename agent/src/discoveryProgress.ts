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
 * The same tools, each wrapped so that a call whose result is not `ok: false` writes its line after it. The result of the call is returned unchanged; a failure to write is swallowed
 * (the mission never waits on, or fails because of, a progress line).
 */
export function withSourceProgress(
  tools: ToolSpec[],
  deps: { addEvent: (event: MissionEventInput) => Promise<void>; state: SourceProgressState; stagesTotal?: number },
): ToolSpec[] {
  return tools.map((tool) => {
    const role = SOURCE_TOOL_ROLE[tool.name];
    if (!role) return tool;
    return {
      ...tool,
      handler: async (args: Record<string, any>) => {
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
          } catch { /* a line that could not be written is not worth a failed tool call */ }
        }
        return result;
      },
    };
  });
}

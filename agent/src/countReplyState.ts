import type { AgentStore, MissionRecord } from "./types";

// Literal path matching LLM_PLANNER_STATE_FILE in ./llmPlanner/run (avoids tools -> countReplyState -> run -> planner -> tools import cycle; tested in tests/np17b-count-reply-flag.test.ts).
export const COUNT_REPLY_STATE_FILE = "state/llm_planner.json";

/** Is the customer's current answer the answer to our COUNT question? The truth is the stored planner state: the LAST asked question carries the confirmed count ask and holds this very answer. A newer topic question is a newer entry without `count`, so a real topic answer is never a count reply. State, not wording. */
export function answerIsCountReplyIn(stateText: string | null | undefined, answerText: string | null | undefined): boolean {
  const answer = String(answerText ?? "").trim();
  if (answer === "" || !stateText) return false;
  try {
    const asked = (JSON.parse(stateText) as { asked?: unknown }).asked;
    if (!Array.isArray(asked) || asked.length === 0) return false;
    const last = asked[asked.length - 1] as { answer?: unknown; count?: { confirmed?: unknown } | null } | null;
    return (
      typeof last?.answer === "string" &&
      last.answer.trim() === answer &&
      typeof last.count === "object" &&
      last.count !== null &&
      Boolean(last.count.confirmed)
    );
  } catch {
    return false;
  }
}

export async function answerIsCountReply(store: AgentStore, mission: Pick<MissionRecord, "id" | "answer_text">): Promise<boolean> {
  if (!mission.answer_text) return false;
  return answerIsCountReplyIn(await store.getFile(mission.id, COUNT_REPLY_STATE_FILE).catch(() => null), mission.answer_text);
}

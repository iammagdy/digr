import type { CatalogEndpoint, TregCatalog } from "../../../src/lib/treg/catalog";
import { AGENT_EXECUTION_BUDGET_SHARE } from "../../../src/lib/agentMission/constants";
import { FREE_SOURCE_UNIT_POINTS } from "../../../src/lib/missionPricing";
import { holdValueUsd } from "../../../src/lib/server/callBudget";
import { missionPageOf } from "../../../src/lib/treg/shapeReader";
import { computedNext, isComputedPosition } from "../engine/nextPosition";
import { estimateCallUsd } from "../gateway";

/**
 * The next page of a source that takes a page or an offset and named no next one. `next` is the position to ask, or null.
 * `unread` is true when a next position exists but one call costs more than the rows of such a page can pay, or `room` is false (the samples left belong to the later steps): the source is not asked, and it is not called finished either.
 */
export function countedPage(
  endpoint: CatalogEndpoint,
  cursorKey: string | null | undefined,
  params: Record<string, unknown>,
  result: { rows_in_page: number; has_more?: boolean | null; next_cursor?: string | null },
  catalog: TregCatalog,
  room = true,
): { next: string | null; unread: boolean } {
  const none = { next: null, unread: false };
  if ((typeof result.next_cursor === "string" && result.next_cursor !== "") || !cursorKey) return none;
  if (missionPageOf(endpoint.id) || !isComputedPosition(endpoint, cursorKey)) return none;
  const step = computedNext({ endpoint, cursorParam: cursorKey, params, cursor: null, rowsBeforeFilter: result.rows_in_page, answerNext: null, hasMore: result.has_more ?? null, sizeDropped: false });
  if (step.next === null) return none;
  if (!room) return { next: null, unread: true };
  const nextUsd = estimateCallUsd(endpoint, { ...params, [cursorKey]: step.next }, catalog);
  if (nextUsd > holdValueUsd(result.rows_in_page * FREE_SOURCE_UNIT_POINTS) * AGENT_EXECUTION_BUDGET_SHARE + 1e-9) return { next: null, unread: true };
  return { next: String(step.next), unread: false };
}

/** A counted position goes out in the type the input has. */
export function countedInput(endpoint: CatalogEndpoint, cursorKey: string, cursor: string): string | number {
  const type = String(endpoint.inputs.find((i) => i.name === cursorKey)?.type);
  return /^(integer|number)$/.test(type) ? Number(cursor) : cursor;
}

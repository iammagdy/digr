import { llmDailyCapState, SPEND_CAP_REASON_AR } from "../../functions/shared/rateLimits";

/**
 * DT-20261206-unified-llm-cap (D-0492): THE daily model-spend admission of a research approval (customer, test account, free re-run), asked BEFORE any money
 * function. The strict read: the day's `llm_usage` sum read fresh against the cap from the strict resolver. ANY read error (the usage sum or the settings row)
 * is a refusal: an approval is never admitted on a figure that could not be read. A value that is simply missing keeps the usual fallback (D-0491 Q4).
 */
export async function llmCapAllowsApproval(client: unknown): Promise<boolean> {
  try {
    return (await llmDailyCapState(client, { strict: true })).allowed;
  } catch {
    return false;
  }
}

export { SPEND_CAP_REASON_AR };

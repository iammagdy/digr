import type { CatalogEndpoint } from "./catalog";

/** A value a tool cannot be called with: absent, or text of blank space only. */
export const inputMissing = (v: unknown): boolean => v === undefined || v === null || (typeof v === "string" && v.trim() === "");

/** The required inputs of a tool that `params` does not give. */
export const missingRequiredInputs = (endpoint: Pick<CatalogEndpoint, "inputs">, params: Record<string, unknown>): string[] =>
  endpoint.inputs.filter((i) => i.required && inputMissing(params[i.name])).map((i) => i.name);

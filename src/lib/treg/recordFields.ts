import type { CatalogEndpoint } from "./catalog";
import { getPath, WRAPPER_KEYS } from "./shapeReader";

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const typeWord = (v: unknown): string => (v === null ? "null" : Array.isArray(v) ? "array" : typeof v);

/**
 * Keys and types of a tool's declared record, in the example's own order, at most 40.
 * Null when the tool declares no record, or the example has no object at that path.
 * Wrapper keys are skipped only when the record is the whole answer; a nested record is already inside its wrapper.
 */
export function recordFieldsOf(endpoint: Pick<CatalogEndpoint, "record_path" | "example_response_trimmed">): Record<string, string> | null {
  const path = endpoint.record_path;
  if (typeof path !== "string" || path === "") return null;
  const node = path === "root" ? endpoint.example_response_trimmed : getPath(endpoint.example_response_trimmed, path);
  if (!isObject(node)) return null;
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(node)) {
    if (path === "root" && WRAPPER_KEYS.has(key.toLowerCase())) continue;
    out[key] = typeWord(value);
    if (Object.keys(out).length === 40) break;
  }
  return out;
}

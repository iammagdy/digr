import { classOfField, type FieldClass } from "../../../src/lib/agentMission/fields";
import { isPlaceSource } from "../../../src/lib/agentMission/taskContracts";
import { trustedPlaceFieldsOf } from "../../../src/lib/treg/placeFields";

export const PLACE_NAME_TITLE_AR = "الاسم";
/** A place's name is short: a text column whose values average longer than this is not a name (same threshold as the live sheet's «long» column kind). */
export const PLACE_NAME_MAX_AVG_LEN = 40;
const CLASS_RANK: ReadonlyArray<FieldClass> = ["phone", "rating", "review_count", "address"];

/** The class of each EXTRA column, by the field's path and its first filled sample value (fields.ts, no header words). */
export function placeClassOfKey(extra: ReadonlyArray<{ key: string; path: string[] }>, sampleRows: ReadonlyArray<Record<string, unknown>>): (key: string) => FieldClass | null {
  return (key) => {
    const e = extra.find((x) => x.key === key);
    if (!e) return null;
    const v = sampleRows.map((r) => r[key]).find((x) => x !== null && x !== undefined && String(x).trim() !== "");
    return classOfField(e.path.join("."), v);
  };
}

/**
 * IS THIS STAGE A LIST OF PLACES (not the reviews, posts or photos OF a place)? The source must be a maps source AND the data must prove the rows ARE places: the catalog's reviewed list says the row's own entity has a street address
 * (data/treg/endpoint_place_fields.json), or the stage reads a phone number; AND the text column holds names (short). A source that proves neither keeps today's columns.
 */
export function isPlaceListStage(i: { endpointId: string; capability: string | null; columns: ReadonlyArray<{ key: string }>; classOfKey: (key: string) => FieldClass | null; textSamples: ReadonlyArray<string> }): boolean {
  if (!isPlaceSource(i.endpointId, () => i.capability)) return false;
  if (!i.columns.some((c) => c.key === "text")) return false;
  const rowsArePlaces = trustedPlaceFieldsOf(i.endpointId).some((f) => f.kind === "address") || i.columns.some((c) => i.classOfKey(c.key) === "phone");
  if (!rowsArePlaces) return false;
  const texts = i.textSamples.map((t) => t.trim()).filter(Boolean);
  return texts.length > 0 && texts.reduce((n, t) => n + t.length, 0) / texts.length <= PLACE_NAME_MAX_AVG_LEN;
}

/** THE CUSTOMER'S ORDER FOR A LIST OF PLACES: the name first (titled «الاسم»), then phone, rating, reviews, address, then the rest as they were, then the link and the country. Any other stage is returned as it is. Pure; keys never change. */
export function placeStageColumnsOf<C extends { key: string; title_ar: string }>(i: { endpointId: string; capability: string | null; columns: ReadonlyArray<C>; classOfKey: (key: string) => FieldClass | null; textSamples: ReadonlyArray<string> }): C[] {
  const columns = i.columns;
  if (!isPlaceListStage(i)) return [...columns];
  const name = columns.find((c) => c.key === "text")!;
  const twin = columns.some((c) => c !== name && c.title_ar === PLACE_NAME_TITLE_AR);
  const head: C[] = [twin ? name : { ...name, title_ar: PLACE_NAME_TITLE_AR }];
  const classed: C[] = [];
  for (const cls of CLASS_RANK) for (const c of columns) if (c !== name && c.key !== "link" && c.key !== "country" && i.classOfKey(c.key) === cls && !classed.includes(c)) classed.push(c);
  const tail = ["link", "country"].flatMap((k) => columns.filter((c) => c.key === k));
  const rest = columns.filter((c) => c !== name && !classed.includes(c) && !tail.includes(c));
  return [...head, ...classed, ...rest, ...tail];
}

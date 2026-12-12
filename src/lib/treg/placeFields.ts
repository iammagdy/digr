import placeFieldsData from "../../../data/treg/endpoint_place_fields.json";

/**
 * DT-20261209-place-filter-v3 (D-0522): THE PLACE FIELDS CODE MAY TRUST, AS DATA (data/treg/endpoint_place_fields.json, built from the catalog's own example item by the reviewed script; no endpoint or provider name is in code).
 * A trusted field is the place of the ROW'S OWN ENTITY (the listing, the job, the event, the profile, the video): never an author's, a user's or a fallback's field. A path is dot-joined, with no array hop.
 * An endpoint that is not here carries no trusted place: a place asked on it is not enforced and the card says so (the honest gap line).
 */
export type PlaceFieldKind = "country_code" | "country" | "city" | "address" | "location";
export interface TrustedPlaceField { path: string; kind: PlaceFieldKind }

const KINDS: ReadonlyArray<PlaceFieldKind> = ["country_code", "country", "city", "address", "location"];

/** Reads the data file tolerantly: an entry that is not an item-owned list of {path, kind} (or a path with an array hop or an empty segment) is dropped, never trusted. */
export function validatePlaceFields(raw: unknown): Record<string, ReadonlyArray<TrustedPlaceField>> {
  const out: Record<string, ReadonlyArray<TrustedPlaceField>> = {};
  const endpoints = (raw as { endpoints?: unknown } | null)?.endpoints;
  if (!endpoints || typeof endpoints !== "object") return out;
  for (const [id, entry] of Object.entries(endpoints as Record<string, unknown>)) {
    const e = entry as { owner?: unknown; fields?: unknown } | null;
    if (!e || e.owner !== "item" || !Array.isArray(e.fields)) continue;
    const fields = e.fields.flatMap((f): TrustedPlaceField[] => {
      const p = f as { path?: unknown; kind?: unknown } | null;
      if (!p || typeof p.path !== "string" || typeof p.kind !== "string") return [];
      const segs = p.path.split(".");
      if (segs.some((s) => s === "" || s === "[]" || /^\d+$/.test(s)) || !KINDS.includes(p.kind as PlaceFieldKind)) return [];
      return [{ path: p.path, kind: p.kind as PlaceFieldKind }];
    });
    if (fields.length > 0) out[id] = fields;
  }
  return out;
}

export const TRUSTED_PLACE_FIELDS: Readonly<Record<string, ReadonlyArray<TrustedPlaceField>>> = validatePlaceFields(placeFieldsData);
export const trustedPlaceFieldsOf = (endpointId: string): ReadonlyArray<TrustedPlaceField> => TRUSTED_PLACE_FIELDS[endpointId] ?? [];

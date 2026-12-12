import { trustedPlaceFieldsOf, type PlaceFieldKind } from "../../../src/lib/treg/placeFields";
import type { FieldMap } from "./planner";

/**
 * DT-20261209-place-filter-v3 (D-0522): THE ROW'S OWN PLACE, bound by CODE from the catalog's place-field data, never by the model's choice of path.
 * When the customer asked for a place and the recipe's endpoint has trusted place fields (data/treg/endpoint_place_fields.json: the place of the row's own entity), the mapping READS THEM under fixed keys
 * (`country`, `city`, `address`, `location`), replacing whatever the model mapped under those keys (a model may have taken an author's place for `country`). The keys returned are the recipe's trusted place keys,
 * recorded on the recipe: a recipe whose endpoint has none (a web search, an endpoint outside the data) returns `[]`, and the place is then not enforced for the stage.
 * No place is asked: the map is returned exactly as it was (no column is added). Pure.
 */
const KEY_OF_KIND: Record<PlaceFieldKind, { key: string; title_ar: string }> = {
  country_code: { key: "country", title_ar: "الدولة" },
  country: { key: "country", title_ar: "الدولة" },
  city: { key: "city", title_ar: "المدينة" },
  address: { key: "address", title_ar: "العنوان" },
  location: { key: "location", title_ar: "الموقع" },
};
/** The ISO code reads best for a country key (a code names a country exactly): `country_code` before `country`. */
const PRIORITY: ReadonlyArray<PlaceFieldKind> = ["country_code", "country", "city", "address", "location"];

export function withTrustedPlace(endpointId: string, map: FieldMap, placeAsked: boolean): { map: FieldMap; placeKeys: string[] } {
  if (!placeAsked) return { map, placeKeys: [] };
  const trusted = trustedPlaceFieldsOf(endpointId);
  if (trusted.length === 0) return { map, placeKeys: [] };
  const chosen = new Map<string, { path: string[]; title_ar: string }>();
  for (const kind of PRIORITY) {
    const f = trusted.find((x) => x.kind === kind);
    const slot = KEY_OF_KIND[kind];
    if (f && !chosen.has(slot.key)) chosen.set(slot.key, { path: f.path.split("."), title_ar: slot.title_ar });
  }
  // a trusted path another column of the model's map already reads (the place's name column on an address field, say) is left to that column: no twin column is made, and the key is not trusted
  const readByOther = (path: string[], key: string): boolean => Object.entries(map.fields).some(([k, p]) => k !== key && p.join(".") === path.join(".")) || map.extra.some((e) => e.key !== key && e.path.join(".") === path.join("."));
  for (const [key, c] of [...chosen]) if (readByOther(c.path, key)) chosen.delete(key);
  const fields = { ...map.fields };
  const extra = map.extra.filter((e) => !chosen.has(e.key));
  for (const [key, c] of chosen) {
    if (key === "country") fields.country = c.path;
    else extra.push({ key, title_ar: c.title_ar, path: c.path });
  }
  return { map: { ...map, fields, extra }, placeKeys: [...chosen.keys()] };
}

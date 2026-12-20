import endpointMetadataOverlay from "../../../data/treg/endpoint_metadata_overlay.json";

/**
 * DT-20261220-fiber-both-price: INPUT VALUES THIS PLATFORM SELLS (`input_overrides.<input>.enum` in data/treg/endpoint_metadata_overlay.json).
 * An endpoint priced at ONE per-record rate whose input switches TREG to a different rate (fiber-ai github→linkedin `outputType`: both = 8 credits, linkedin = 5)
 * is narrowed to the values its price covers: the catalog shows only these (catalog.ts `applyEndpointMetadataOverlay`), the agent gateway refuses any other value
 * before any reserve (agent/src/gateway.ts step 4) and the TREG client refuses it before any request (src/functions/shared/tregClient.ts `executeTregCall`).
 * Kept apart from catalog.ts so the TREG client can read it without loading the catalog.
 */
export function readDeclaredInputEnums(overlay: Record<string, any>): Record<string, Readonly<Record<string, ReadonlyArray<string>>>> {
  const map: Record<string, Record<string, ReadonlyArray<string>>> = {};
  for (const [id, meta] of Object.entries(overlay)) {
    if (meta?.input_overrides === undefined) continue;
    if (!meta.input_overrides || typeof meta.input_overrides !== "object") throw new Error(`endpoint metadata overlay for ${id}: input_overrides must be an object`);
    for (const [name, override] of Object.entries(meta.input_overrides as Record<string, any>)) {
      const values = override?.enum;
      if (!Array.isArray(values) || values.length === 0 || !values.every((v: unknown) => typeof v === "string" && v !== "")) {
        throw new Error(`endpoint metadata overlay for ${id}: input_overrides.${name}.enum must be a non-empty list of strings`);
      }
      (map[id] ??= {})[name] = Object.freeze([...values]);
    }
  }
  return map;
}

export const DECLARED_INPUT_ENUMS: Readonly<Record<string, Readonly<Record<string, ReadonlyArray<string>>>>> = readDeclaredInputEnums(endpointMetadataOverlay as Record<string, any>);

/** The reviewed note that replaces the snapshot's note of a narrowed input, or null. */
export function declaredInputNoteOf(endpointId: string, input: string): string | null {
  const note = (endpointMetadataOverlay as Record<string, any>)[endpointId]?.input_overrides?.[input]?.note;
  return typeof note === "string" && note.trim() !== "" ? note : null;
}

/**
 * The first request key whose value is outside its input's declared values, or null. An absent value (undefined / null) passes: TREG then uses its own default.
 * Keys are matched case-insensitively (HoCR G2 r1 P2-1): the TREG client serializes a declared input under any casing (tregClient.ts `serializeProviderParams`), so "OutputType": "both" is checked like "outputType".
 * The key returned is the key as sent.
 */
export function declaredEnumViolation(endpointId: string, params: Record<string, unknown> | null | undefined): string | null {
  const enums = Object.prototype.hasOwnProperty.call(DECLARED_INPUT_ENUMS, endpointId) ? DECLARED_INPUT_ENUMS[endpointId] : null;
  if (!enums || !params) return null;
  const byLower = new Map(Object.entries(enums).map(([name, allowed]) => [name.toLowerCase(), allowed]));
  for (const key of Object.keys(params)) {
    const allowed = byLower.get(key.toLowerCase());
    if (!allowed) continue;
    const value = params[key];
    if (value === undefined || value === null) continue;
    if (typeof value !== "string" || !allowed.includes(value)) return key;
  }
  return null;
}

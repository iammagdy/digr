export const SCHEMA_META_KEYS: ReadonlySet<string> = new Set([
  "type", "required", "properties", "note", "additionalProperties", "items", "description",
  "$schema", "definitions", "oneOf", "anyOf", "allOf", "$ref", "title", "examples", "example",
  "default", "minLength", "maxLength", "minimum", "maximum", "min", "max", "enum", "format", "nullable",
]);

/**
 * A group whose keys are all schema keys, whose `type` is the string "object", and whose `properties` is an object, is a JSON schema.
 * Return the properties. A real field named `type` or `properties` stays. A mixed object stays, so nothing is invented.
 * A flat pair that looks exactly like a wrapper (`type` "object" and a `properties` object, and no other key) is read as a wrapper.
 * Parent membership or the field's own boolean true makes the field required, even over an explicit false.
 * An array on the field describes its children and never makes the field required.
 * A string shorthand the parent requires becomes `{ type, required: true }`.
 */
export function fieldsOfSchemaGroup(group: unknown): Array<[string, unknown]> {
  if (!group || typeof group !== "object" || Array.isArray(group)) return [];
  const obj = group as Record<string, unknown>;
  const keys = Object.keys(obj);
  const props = obj.properties;
  const wrapped = typeof obj.type === "string" && obj.type === "object"
    && props !== null && typeof props === "object" && !Array.isArray(props)
    && keys.length > 0 && keys.every((key) => SCHEMA_META_KEYS.has(key));
  const requiredNames = new Set(wrapped && Array.isArray(obj.required) ? obj.required.filter((item): item is string => typeof item === "string") : []);
  const source = (wrapped ? props : obj) as Record<string, unknown>;
  return Object.entries(source).map(([name, spec]) => {
    const listed = requiredNames.has(name);
    if (typeof spec === "string" && listed) return [name, { type: spec, required: true }];
    if (!spec || typeof spec !== "object" || Array.isArray(spec)) return [name, spec];
    const field = spec as Record<string, unknown>;
    return [name, { ...field, required: listed || field.required === true }];
  });
}

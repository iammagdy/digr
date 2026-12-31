import { describe, expect, it } from "vitest";
import { catalogInputFields } from "../src/lib/agentMission/capabilities/providerDrift";

/** DT-20261230-catalog-input-schema, the providerDrift half (D-1021): a schema-wrapped input group reads as its fields, a flat group is unchanged. No real id. */
const user = { type: "string", required: true };
const loose = { type: "string" };
const read = (input: unknown) => catalogInputFields(input).map(([group, name, spec]) => [group, name, (spec as { required?: unknown } | null)?.required === true]);

describe("catalogInputFields", () => {
  it.each([
    ["a wrapped body reads as its properties", { body: { type: "object", required: true, properties: { user_id: user } } }, [["body", "user_id", true]]],
    ["the required list marks a field that omits the flag", { body: { type: "object", required: ["user_id"], properties: { user_id: loose } } }, [["body", "user_id", true]]],
    ["a real field named type stays beside its sibling", { body: { type: { type: "string", required: false }, user_id: user } }, [["body", "type", false], ["body", "user_id", true]]],
    ["a group whose only field is type stays", { body: { type: { type: "string", required: false } } }, [["body", "type", false]]],
    ["a mixed object is not unwrapped", { body: { type: "object", properties: { user_id: loose }, user_id: loose } }, [["body", "type", false], ["body", "properties", false], ["body", "user_id", false]]],
    ["a field named properties is not unwrapped", { body: { properties: { type: "string", required: true } } }, [["body", "properties", true]]],
    ["a required object does not mark every field", { body: { type: "object", required: true, properties: { user_id: user, note: loose } } }, [["body", "user_id", true], ["body", "note", false]]],
    ["a wrapped query keeps its group, a flat path group is unchanged", { query: { type: "object", properties: { user_id: user } }, pathParams: { id: user } }, [["query", "user_id", true], ["pathParams", "id", true]]],
  ])("%s", (_name, input, want) => {
    expect(read(input)).toEqual(want);
  });
});

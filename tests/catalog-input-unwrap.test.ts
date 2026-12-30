import { describe, expect, it } from "vitest";
import { buildNormalizedParamsSchema } from "../src/functions/shared/catalogClient";
import { fieldsOfSchemaGroup } from "../src/lib/treg/schemaFields";

/** Names and required flags the normalized schema keeps. */
function read(input: unknown): { names: string[]; required: string[] } {
  const schema = buildNormalizedParamsSchema(input);
  return {
    names: Object.keys(schema.properties),
    required: schema.required,
  };
}

describe("buildNormalizedParamsSchema reads a schema wrapper as fields (O-CATALOG-INPUT-SCHEMA S3)", () => {
  it("a wrapper's properties are the fields, and a parent required list marks the named field", () => {
    expect(read({ body: { type: "object", properties: { a: { type: "string" } }, required: ["a"] } })).toEqual({ names: ["a"], required: ["a"] });
    expect(read({ body: { type: "object", required: ["user_id"], properties: { user_id: { type: "string" } } } })).toEqual({ names: ["user_id"], required: ["user_id"] });
  });

  it("a real field named type stays, and a flat group of typed fields is not a wrapper", () => {
    expect(read({ queryParams: { type: { type: "string" }, properties: { type: "string" }, required: { type: "boolean" } } }).names).toEqual(["type", "properties", "required"]);
    expect(read({ queryParams: { type: { type: "string", required: false }, user_id: { type: "string", required: true } } })).toEqual({ names: ["type", "user_id"], required: ["user_id"] });
    expect(read({ queryParams: { type: { type: "string", required: false } } }).names).toEqual(["type"]);
  });

  it("an empty properties object yields no fields", () => {
    expect(read({ body: { type: "object", properties: {} } }).names).toEqual([]);
  });

  it("a mixed sibling is not unwrapped", () => {
    expect(read({ body: { type: "object", properties: { a: {} }, b: {} } }).names).toEqual(["type", "properties", "b"]);
  });

  it("a child required array does not make its parent required, and parent membership wins over an explicit false", () => {
    const nested = read({
      body: {
        type: "object",
        required: ["obj"],
        properties: {
          obj: { type: "object", properties: { item: { type: "string" } }, required: ["item"] },
          other: { type: "object", required: ["inner"], properties: { inner: {} } },
        },
      },
    });
    expect(nested.required).toEqual(["obj"]);
    expect(read({ body: { type: "object", required: ["a"], properties: { a: { type: "string", required: false } } } }).required).toEqual(["a"]);
    expect(read({ queryParams: { other: { type: "object", required: ["inner"], properties: { inner: { type: "integer" } } } } }).required).toEqual([]);
  });

  it("a string shorthand the parent requires keeps its type and is required", () => {
    const shorthand = buildNormalizedParamsSchema({ body: { type: "object", properties: { a: "integer" }, required: ["a"] } });
    expect(shorthand.required).toEqual(["a"]);
    expect(shorthand.properties.a.type).toBe("integer");
  });

  it("a flat pair that looks exactly like a wrapper is read as a wrapper, so the names are type and required", () => {
    expect(read({ body: { type: "object", properties: { type: "string", required: true } } }).names).toEqual(["type", "required"]);
  });

  it("a boolean required on the wrapper does not mark every field", () => {
    expect(read({
      body: { type: "object", required: true, properties: { user_id: { type: "string", required: true }, note: { type: "string" } } },
    })).toEqual({ names: ["user_id", "note"], required: ["user_id"] });
  });

  it("the query group is read by the field function only; this normalizer still walks queryParams and body", () => {
    const schema = { type: "object", required: ["user_id"], properties: { user_id: { type: "string" } } };
    expect(fieldsOfSchemaGroup(schema).map(([name]) => name)).toEqual(["user_id"]);
    expect(fieldsOfSchemaGroup(schema).map(([, spec]) => (spec as { required?: boolean }).required)).toEqual([true]);
    expect(read({ query: schema }).names).toEqual([]);
  });
});

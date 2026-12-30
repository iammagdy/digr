/**
 * DT-20261230-linkedin-record-shape: the worker reads the same one record the sample read. 0 USD: the real catalog and validator; every answer is a fake.
 */
import { describe, expect, it } from "vitest";
import { loadTregCatalog } from "../src/lib/treg/catalog";
import { buildShapeDigest } from "../src/lib/modelPlanner/digest";
import { readStepRows } from "../src/lib/modelPlanner/reader";
import { alternateStep } from "../src/lib/modelPlanner/stageCall";
import { validatePlan } from "../src/lib/modelPlanner/validate";
import { ProposePlanSchema } from "../src/lib/modelPlanner/types";

const catalog = loadTregCatalog();
const access = { isAdmin: false, verifiedBusiness: false };
const endpoint = (id: string) => catalog.byId.get(id) as any;

const three = [0, 1, 2].map((i) => ({ city: `city ${i}`, country: "EG", line1: `street ${i}` }));
const COMPANY = "harvestapi.linkedin.company.profile";
const COMPANY_BODY = { element: { id: "c1", name: "Acme", website: "https://acme.example", locations: three } };

/** One validated one-step plan; `body` is the sample answer. None: a reviewed recipe prices the step, so no sample was made. */
function factsFor(id: string, input: string, value: string, column: string, body?: unknown, rowsPath?: string) {
  const sample = body === undefined ? undefined : buildShapeDigest(body, endpoint(id));
  const result = validatePlan(
    ProposePlanSchema.parse({ summaryAr: "بيانات", topic: "بيانات", steps: [{ endpointId: id, volume: 1, params: [{ name: input, value, source: "customer_text", quote: value }], fieldMap: { columns: [{ field: column, headerAr: "الاسم" }], pagination: { kind: "single" }, ...(rowsPath ? { rowsPath } : {}) }, filters: [] }] }),
    { customerText: `هات بيانات 1 من ${value}`, access, catalog, samples: new Map(sample ? [[id, { endpointId: id, rows: sample.reading.rows, digest: sample.digest, costUsd: 0.01, body }]] : []), ...(sample ? {} : { recipes: new Map([[id, { slug: "s", status: "reviewed" as const, endpointIds: [id], knownFields: [column], measured: [{ rowsPerCall: 1, passRate: 1 }], steps: [] }]]) }) },
  );
  if (!result.ok) throw new Error(JSON.stringify(result.issues));
  return { plan: result.plan.stored, facts: result.plan.stored.steps[0].facts as any };
}
const companyFacts = (body?: unknown, rowsPath?: string) => factsFor(COMPANY, "url", "https://www.linkedin.com/company/acme", "name", body, rowsPath);

describe("the stored facts read the declared record", () => {
  it("a nested record: its path is the list path, and the worker reads that one row", () => {
    const { facts } = companyFacts(COMPANY_BODY);
    expect(facts).toMatchObject({ listPath: "element", recordPath: "element" });
    expect(facts).not.toHaveProperty("rootObjectIsRow");
    const rows = readStepRows(COMPANY_BODY, facts).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: "c1", name: "Acme" });
  });

  it("a record that is the whole answer: no list path, the answer is the row", () => {
    const id = "scrapecreators.x.v1-linkedin-post";
    const body = { url: "https://www.linkedin.com/posts/p1", name: "Post", headline: "h", comments: [{ text: "a" }, { text: "b" }, { text: "c" }] };
    const { facts } = factsFor(id, "url", "https://www.linkedin.com/posts/p1", "name", body);
    expect(facts).toMatchObject({ listPath: null, recordPath: "root", rootObjectIsRow: true });
    expect(readStepRows(body, facts).rows).toHaveLength(1);
  });

  it("the model's own rowsPath cannot point the worker back at the side list", () => {
    expect(() => companyFacts(COMPANY_BODY, "element.locations")).toThrow(/bad_rows_path/);
    expect(companyFacts(undefined, "element.locations").facts).toMatchObject({ listPath: "element", recordPath: "element" });
  });

  it("without a sample the catalog's side list is not copied", () => {
    expect(endpoint(COMPANY).list_path).toBe("element.locations");
    expect(companyFacts().facts).toMatchObject({ listPath: "element", recordPath: "element" });
  });

  it("a tool without a declared record keeps today's facts", () => {
    const id = "anyapi.instagram.post.comments";
    const body = { output: { data: { comments: [{ id: "k1", text: "a" }, { id: "k2", text: "b" }] } } };
    const { facts } = factsFor(id, "url", "https://www.instagram.com/p/abc/", "text", body);
    expect(facts.listPath).toBe("output.data.comments");
    expect(facts).not.toHaveProperty("recordPath");
  });
});

describe("the other sources of a step read their own record", () => {
  const profile = { element: { id: "u1", firstName: "Sara", lastName: "Adel", publicIdentifier: "sara", experience: [{ position: "a" }, { position: "b" }] } };
  const primary = () => factsFor("harvestapi.linkedin.user.profile", "url", "https://www.linkedin.com/in/someone", "firstName", profile);

  it("each alternate carries its own path, never the catalog side list and never the first source's", () => {
    const alternates = primary().facts.alternates as any[];
    expect(alternates.some((a) => endpoint(a.endpointId).record_path)).toBe(true);
    for (const a of alternates) {
      const own = endpoint(a.endpointId).record_path as string | undefined;
      expect(a.recordPath).toBe(own);
      if (own) expect(a.listPath).toBe(own === "root" ? null : own);
    }
  });

  it("switching to an alternate replaces the record path, and drops it when the alternate has none", () => {
    const { plan, facts } = primary();
    const step = plan.steps[0] as any;
    const own = facts.alternates.find((a: any) => a.recordPath);
    expect(alternateStep(step, own).facts.recordPath).toBe(own.recordPath);
    const { recordPath: _dropped, ...plain } = own;
    expect(alternateStep(step, plain).facts.recordPath).toBeUndefined();
  });
});

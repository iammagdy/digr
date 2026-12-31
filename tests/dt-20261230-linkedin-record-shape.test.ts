/**
 * DT-20261230-linkedin-record-shape: a tool that answers ONE record (a post, a person, a company) delivers and counts that one record, never its side list; an error, empty or
 * echo-only answer is never a charged row. 0 USD: the real catalog, the real reader, engine and planner card; every answer is the stored example or a fake built from it.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadTregCatalog } from "../src/lib/treg/catalog";
import { hintsOf, readShape } from "../src/lib/treg/shapeReader";
import { buildShapeDigest } from "../src/lib/modelPlanner/digest";
import { readStepRows } from "../src/lib/modelPlanner/reader";
import { validatePlan } from "../src/lib/modelPlanner/validate";
import { ProposePlanSchema } from "../src/lib/modelPlanner/types";
import { priceMissionByCode } from "../src/lib/agentMission/price";
import { stagePriceInputs } from "../src/lib/agentMission/plan";
import { cardMapCode } from "../src/lib/agentMission/foundation/toolCards/mapCode";
import { createMemoryStore } from "../agent/src/memoryStore";
import { ItemStore } from "../agent/src/items/itemStore";
import { runEngine } from "../agent/src/engine/run";
import { RAW_PATH } from "../agent/src/gateway";
import { pseudoCard } from "../agent/src/llmPlanner/planner";

const catalog = loadTregCatalog();
const clone = (x: any) => JSON.parse(JSON.stringify(x));
const at = (b: any, p: string) => (p === "root" ? b : p.split(".").reduce((o: any, k) => o?.[k], b));
const put = (p: string, v: any) => (p === "root" ? v : p.split(".").reverse().reduce((a: any, k) => ({ [k]: a }), v));
const setAt = (b: any, p: string, v: any) => { const k = p.split("."); let o = b; for (const x of k.slice(0, -1)) o = o[x]; o[k[k.length - 1]] = v; return b; };
const endpoint = (id: string) => catalog.byId.get(id) as any;
const read = (id: string, body: unknown, over: Record<string, unknown> = {}) => readShape(body, { ...hintsOf(endpoint(id)), isReplay: true, ...over });

const undo: Array<() => void> = [];
afterEach(() => { while (undo.length) undo.pop()!(); });
/** Changes one catalog field in memory for one test; `undefined` removes it. Restored after the test. */
const patch = (id: string, key: string, value: unknown) => {
  const e = endpoint(id);
  const had = key in e;
  const old = e[key];
  undo.push(() => { if (had) e[key] = old; else delete e[key]; });
  if (value === undefined) delete e[key]; else e[key] = value;
};

/** id, the declared record, and two names that are on that record. */
const RECORDS: Array<[string, string, string, string]> = [
  ["scrapecreators.x.v1-linkedin-post", "root", "url", "name"],
  ["fetchinio.linkedin.user.profile", "root", "id", "firstName"],
  ["anyapi.linkedin.user.profile", "output.data", "name", "avatarUrl"],
  ["anyapi.linkedin.user.profile.full", "output.data", "url", "firstName"],
  ["harvestapi.linkedin.user.profile", "element", "id", "firstName"],
  ["harvestapi.linkedin.user.profile.main", "element", "id", "firstName"],
  ["fiber-ai.linkedin.user.profile", "output.profile", "url", "first_name"],
  ["justoneapi.x.linkedin-get-user-detail-v1", "data", "id", "first_name"],
  ["harvestapi.linkedin.post.get", "element", "id", "content"],
  ["harvestapi.linkedin.company.profile", "element", "id", "name"],
  ["fiber-ai.linkedin.company.profile", "output.company", "name", "linkedin_url"],
  ["harvestapi.linkedin.job.get", "element", "id", "title"],
  ["enrichlayer.school.profile", "root", "name", "universal_name_id"],
  ["enrichlayer.company.profile", "root", "name", "universal_name_id"],
  ["oceanio.companies.enrich", "root", "name", "domain"],
  ["enrichlayer.person.profile", "root", "first_name", "public_identifier"],
  ["leadmagic.people.enrich", "root", "first_name", "profile_url"],
  ["icypeas.people.enrich", "result", "url", "firstname"],
  ["branddev.brand.retrieve", "brand", "domain", "title"],
  ["branddev.brand.retrieve-by-email", "brand", "domain", "title"],
  ["branddev.brand.retrieve-by-isin", "brand", "domain", "title"],
  ["branddev.brand.retrieve-by-name", "brand", "domain", "title"],
  ["branddev.brand.retrieve-by-ticker", "brand", "domain", "title"],
  ["branddev.brand.transaction-identifier", "brand", "domain", "title"],
  ["scrapecreators.x.v1-kwai-post", "root", "id", "url"],
  ["scrapecreators.x.v1-google-ad", "root", "creativeId", "url"],
  ["influencersclub.creators.enrich.full", "result", "first_name", "instagram_link"],
  ["anyapi.tiktok_shop.creator", "output.data", "handle", "nickname"],
  ["justoneapi.x.taobao-get-item-detail-v4", "data", "itemId", "title"],
  ["tikhub.tiktok.video.detail", "data.itemInfo.itemStruct", "id", "desc"],
  ["scrapecreators.x.v1-facebook-marketplace-item", "root", "id", "title"],
];

describe("the reader takes the declared record", () => {
  it("exactly these 31 tools declare one", () => {
    const declared = [...catalog.byId.values()].filter((e) => e.record_path).map((e) => e.id).sort();
    expect(declared).toEqual(RECORDS.map(([id]) => id).sort());
  });

  it.each(RECORDS)("%s answers one row: the record at «%s»", (id, path, a, b) => {
    const reading = buildShapeDigest(endpoint(id).example_response_trimmed, endpoint(id), { isReplay: true }).reading;
    expect(reading.rows).toHaveLength(1);
    expect(reading.listPath).toBe(path);
    expect(reading.listStrategy).toBe(path === "root" ? "root_object" : "single_object");
    expect(Object.keys(reading.rows[0])).toEqual(expect.arrayContaining([a, b]));
    // the stored catalog fact is not rewritten
    expect(endpoint(id).list_path).not.toBe(path);
  });

  it.each([
    ["scrapecreators.x.v1-linkedin-post", "comments"],
    ["enrichlayer.company.profile", "locations"],
  ])("%s with three «%s» is still one row, and three without the declaration", (id, side) => {
    const body = clone(endpoint(id).example_response_trimmed);
    body[side] = [0, 1, 2].map((i) => ({ text: `side ${i}`, name: "x" }));
    expect(read(id, body).rows).toHaveLength(1);
    patch(id, "record_path", undefined);
    expect(read(id, body).rows).toHaveLength(3);
  });

  it("a missing record gives no row: the side list is never read in its place", () => {
    const reading = read("harvestapi.linkedin.company.profile", { element: null, locations: [{ city: "a" }], comments: [{ text: "x" }] });
    expect(reading).toMatchObject({ rows: [], listStrategy: "declared_missing", listPath: "element" });
  });

  it("the tools whose stored answer already is the record keep their reading", () => {
    for (const [id, path] of [["tikhub.x.linkedin-web-v2-get-post-detail", "data"], ["brightdata.linkedin.user.profile", "root"], ["crawl4ai.linkedin.user.profile", "rows"]]) {
      expect(endpoint(id).record_path).toBeUndefined();
      expect(read(id, endpoint(id).example_response_trimmed).listPath).toBe(path);
    }
    const whole = "scrapecreators.linkedin.user.profile";
    expect(endpoint(whole).record_path).toBeUndefined();
    expect(buildShapeDigest(endpoint(whole).example_response_trimmed, endpoint(whole), { isReplay: true }).reading.listStrategy).toBe("root_object");
  });
});

/** One stage through the real engine: the gateway counts the page with the real digest, the recipe runs on the raw page, the accepted (= charged) rows come back. */
async function deliver(id: string, mapCode: string, body: unknown): Promise<number> {
  const e = endpoint(id);
  const store = createMemoryStore();
  const stage: any = { key: "s", title_ar: "س", endpoint_id: id, expected_rows: 5, planned_rows: 5, parent_key: null, deliver: true, sample_rows: [], measured_by: [], measured_from_calls: [], measured_cost_per_row_usd: 0.01, columns: [{ key: "text", title_ar: "ن" }], engine: { endpoint_id: id, params: {}, cursor_param: null, map_code: mapCode, map_file_id: "page", parent_binding: null, built_by: "code" } };
  const plan: any = { summary_ar: "س", stages: [stage], price: priceMissionByCode(stagePriceInputs([stage], undefined as any), {} as any) };
  let calls = 0;
  const gateway: any = {
    async tregCall() {
      calls += 1;
      const reading = buildShapeDigest(body, e).reading;
      const callId = `call_${String(calls).padStart(4, "0")}`;
      await store.putFile("m", RAW_PATH(callId), JSON.stringify(body), "application/json");
      return { ok: true, call_id: callId, http_status: 200, rows_in_page: reading.rows.length, has_more: reading.hasMore, next_cursor: reading.nextCursor, shape: { list_path: reading.listPath, rows_in_page: reading.rows.length }, cost_usd: 0.01 };
    },
  };
  const items = await ItemStore.open(store, "m");
  await runEngine({ items, store, plan, missionId: "m", gateway, sandbox: async (code: string, inputs: any) => ({ ok: true, resultJson: JSON.stringify(new Function("inputs", code)(inputs)), logs: [] }), addEvent: async () => undefined, deadlineMs: Date.now() + 3.6e6, sleep: async () => undefined, redesignStages: new Set(["s"]) } as any);
  return items.acceptedRows("s").length;
}

/** The recipe the planner builds for a step that reads `listPath` and takes `key` as the row's identity. */
const recipe = (id: string, listPath: string, key: string, row: any) => cardMapCode(pseudoCard(endpoint(id), listPath, { fields: { id: [key], text: [key] }, linkTemplate: null, extra: [] } as any, 1, {} as any, [row] as any) as any);
const textKeyOf = (row: any) => Object.keys(row).find((k) => typeof row[k] === "string" && row[k].trim() && !["message", "status", "code"].includes(k))!;

describe("an error, empty or echo-only answer is never a charged row", () => {
  it.each([
    ["a record that is the whole answer", "enrichlayer.person.profile", "root", false],
    ["a nested record", "harvestapi.linkedin.company.profile", "element", false],
    ["a routed tool (kind set for this test only)", "anyapi.linkedin.user.profile", "output.data", true],
  ])("%s", async (_label, id, path, routed) => {
    if (routed) patch(id, "kind", "routed");
    const example = clone(endpoint(id).example_response_trimmed);
    const record = at(example, path);
    const key = textKeyOf(record);
    const echo = { [key]: "ghost" };
    const code = recipe(id, path, key, record);
    const bodies: Record<string, unknown> = {
      good: example,
      errorBodyEcho: path === "root" ? { success: false, message: "not found", ...echo } : { ...put(path, echo), success: false },
      errorBodyFullRecord: { ...clone(example), success: false },
      errorRecordEcho: put(path, { error: "not found", ...echo }),
      errorRecordFullRecord: put(path, { ...clone(record), success: false }),
      echoAndMessage: put(path, { ...echo, message: "nf" }),
      echoAndFalse: put(path, { ...echo, deleted: false, skills: [] }),
      emptyObject: put(path, {}),
      nullRecord: put(path, null),
      ...(routed ? { outputNullRecordUnderRaw: { output: null, raw: { data: record } } } : {}),
    };
    const got: Record<string, number> = {};
    for (const [name, body] of Object.entries(bodies)) got[name] = await deliver(id, code, body);
    expect(got).toEqual({ ...Object.fromEntries(Object.keys(bodies).map((n) => [n, 0])), good: 1 });
  });
});

describe("a card approved before the release keeps what it was approved with", () => {
  const ID = "harvestapi.linkedin.company.profile";
  const example = () => clone(endpoint(ID).example_response_trimmed);
  const sideRows = () => {
    const side = at(example(), endpoint(ID).list_path);
    const key = textKeyOf(side[0]);
    return { key, row: side[0], three: [0, 1, 2].map((i) => ({ ...clone(side[0]), [key]: `x${i}` })) };
  };

  it("its recipe is the same code and still delivers the side list", async () => {
    const { key, row, three } = sideRows();
    const path = endpoint(ID).list_path as string;
    const code = recipe(ID, path, key, row);
    patch(ID, "record_path", undefined);
    expect(recipe(ID, path, key, row)).toBe(code);
    undo.pop()!();
    expect(await deliver(ID, code, setAt(example(), path, three))).toBe(3);
    expect(await deliver(ID, code, setAt(example(), path, []))).toBe(0);
    // the record is too thin to count (the reader says 0) but the three side rows are there: the old card still gives them
    expect(await deliver(ID, code, { element: { locations: three } })).toBe(3);
  });

  it("an edit after the release keeps no recordPath, reads the same rows at the same price", () => {
    const { key, three } = sideRows();
    const e = endpoint(ID);
    const recordPath = e.record_path as string;
    const body = setAt(example(), e.list_path, three);
    const url = "https://www.linkedin.com/company/acme";
    const step = (volume: number) => ({ summaryAr: "فروع الشركة", topic: "فروع الشركة", steps: [{ endpointId: ID, volume, params: [{ name: "url", value: url, source: "customer_text", quote: url }], fieldMap: { columns: [{ field: key, headerAr: "الفرع" }], pagination: { kind: "single" } }, filters: [] }] });
    const access = { isAdmin: false, verifiedBusiness: false };
    patch(ID, "record_path", undefined);
    const sample = buildShapeDigest(body, e);
    const before = validatePlan(ProposePlanSchema.parse(step(3)), { customerText: `هات 3 فروع للشركة ${url}`, access, catalog, samples: new Map([[ID, { endpointId: ID, rows: sample.reading.rows, digest: sample.digest, costUsd: 0.01, body }]]) });
    if (!before.ok) throw new Error(JSON.stringify(before.issues));
    const approved = before.plan.stored;
    const rowsBefore = readStepRows(body, approved.steps[0].facts as any).rows;
    expect(rowsBefore).toHaveLength(3);
    undo.pop()!();
    expect(e.record_path).toBe(recordPath);
    const after = validatePlan(ProposePlanSchema.parse(step(6)), { customerText: `هات 6 فروع للشركة ${url}`, access, catalog, samples: new Map(), approved: clone(approved) });
    if (!after.ok) throw new Error(JSON.stringify(after.issues));
    const facts = after.plan.stored.steps[0].facts as any;
    expect("recordPath" in facts).toBe(false);
    expect(readStepRows(body, facts).rows).toEqual(rowsBefore);
    expect(after.plan.price.unitPricePoints).toBe(before.plan.price.unitPricePoints);
  });
});

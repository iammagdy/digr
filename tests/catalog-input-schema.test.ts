import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { createGateway } from "../agent/src/gateway";
import { describeForModel, usableEndpoint } from "../agent/src/llmPlanner/catalogView";
import { checkOptions } from "../agent/src/llmPlanner/planner";
import { createMemoryStore, newMission } from "../agent/src/memoryStore";
import { createJobCallBudget } from "../src/lib/server/callBudget";
import { rankSiblings, mapParamsToSibling } from "../src/lib/modelPlanner/siblings";
import { callEstimateUsd, unitCost } from "../src/lib/modelPlanner/pricing";
import type { AccountAccess } from "../src/lib/treg/dataPolicy";
import { categoryOf, isListableOnServices, policyRuleOf, policyVerdict } from "../src/lib/treg/dataPolicy";
import { isSellable, loadTregCatalog } from "../src/lib/treg/catalog";
import { executeTregCall, serializeProviderParams, type TregCallOptions, type TregCallResult } from "../src/functions/shared/tregClient";
import { fakeRecorder, NOT_ADMIN, USER_ID, tregResult } from "./helpers/agentHarness";
import {
  B5_IDS,
  COOKIE_LEFT_OUT_IDS,
  CORRECTED_INPUTS,
  FROZEN_ORIGINAL_INPUTS,
  KEYWORD_REQUIRED_IDS,
  LOGIN_HELD_IDS,
} from "./helpers/catalogInputSchema";

/**
 * O-CATALOG-INPUT-SCHEMA. The 129 stored a schema wrapper as their inputs. The corrected arrays are frozen in
 * tests/fixtures/catalog-input-schema-129.json (originals from 366e849d, every key and null). The evidence table's
 * before arrays are not used.
 */
const SNAPSHOT = "data/treg/treg_catalog_sellable.json";
const MARKER = "blue-orchard";
const SEARCH = "tikhub.x.douyin-search-fetch-general-search-v2";
const WECHAT = "tikhub.x.wechat-channels-v2-fetch-video-detail";
const HOME_FEEDS = ["tikhub.x.douyin-web-fetch-home-feed", "tikhub.x.tiktok-web-fetch-home-feed"] as const;
const HOLD_REASON = "Asks for the customer's login cookie or a password, or answers only for the account of that cookie. Never offered.";

type InputRow = { name: string; type?: string | null; required?: boolean; enum?: unknown[] | null };

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value as object).sort().map((key) => `${JSON.stringify(key)}:${stable((value as Record<string, unknown>)[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

const shaLines = (rows: string[]) => createHash("sha256").update(rows.join("\n")).digest("hex");

function sampleOf(input: InputRow): string | number | boolean | unknown[] {
  if (Array.isArray(input.enum) && input.enum.length > 0) {
    const first = input.enum[0];
    if (typeof first === "string" || typeof first === "number" || typeof first === "boolean") return first;
  }
  const type = input.type ?? "";
  if (type === "integer" || type === "number" || type.startsWith("integer") || type.startsWith("number")) return 1;
  if (type === "boolean" || type.startsWith("boolean")) return true;
  if (type.startsWith("array")) return [];
  return "abc";
}

const raw = JSON.parse(readFileSync(SNAPSHOT, "utf8")) as { endpoints: Array<{ id: string; inputs: InputRow[] }> };
const byId = new Map(raw.endpoints.map((e) => [e.id, e]));
const changedIds = new Set(Object.keys(FROZEN_ORIGINAL_INPUTS));
const catalog = loadTregCatalog();

describe("O-CATALOG-INPUT-SCHEMA: the 129 corrected inputs", () => {
  it("the snapshot stores the corrected arrays, 458 fields, and the untouched inputs digest stays", () => {
    expect(changedIds.size).toBe(129);
    const untouched = raw.endpoints.filter((e) => !changedIds.has(e.id));
    const changed = raw.endpoints.filter((e) => changedIds.has(e.id));
    expect(untouched).toHaveLength(3148);
    expect(changed).toHaveLength(129);
    expect(changed.flatMap((e) => e.inputs)).toHaveLength(458);
    expect(shaLines(untouched.map((e) => stable([e.id, e.inputs])))).toBe("66778b117168d9217e9e3db2f7ddc97f2af8227081ad7d819ad9c43f305fb2c9");
    expect(shaLines(changed.map((e) => stable([e.id, e.inputs])))).toBe("cacf21e3f1c1e56b6057fa554c803befdaca043d89586f7ded0e2fea9a872a4a");
    for (const endpoint of changed) {
      expect(endpoint.inputs, endpoint.id).toEqual(CORRECTED_INPUTS[endpoint.id]);
      expect(endpoint.inputs, endpoint.id).not.toEqual(FROZEN_ORIGINAL_INPUTS[endpoint.id]);
    }
  });

  it("M6: renaming a real type field of an untouched tool changes the untouched digest", () => {
    const untouched = raw.endpoints.filter((e) => !changedIds.has(e.id)).map((e) => structuredClone(e));
    const before = shaLines(untouched.map((e) => stable([e.id, e.inputs])));
    const tool = untouched.find((e) => e.id === "litescrape.app_store.product");
    expect(tool, "litescrape.app_store.product").toBeTruthy();
    const field = tool!.inputs.find((input) => input.name === "type");
    expect(field, "the real type field").toBeTruthy();
    field!.name = "renamed";
    expect(shaLines(untouched.map((e) => stable([e.id, e.inputs])))).not.toBe(before);
  });

  it("the 16 search tools require keyword, and putting one back to optional changes the corrected digest", () => {
    expect([...KEYWORD_REQUIRED_IDS]).toHaveLength(16);
    for (const id of KEYWORD_REQUIRED_IDS) {
      const keyword = byId.get(id)!.inputs.find((input) => input.name === "keyword");
      expect(keyword?.required, id).toBe(true);
    }
    const changed = raw.endpoints.filter((e) => changedIds.has(e.id)).map((e) => structuredClone(e));
    const before = shaLines(changed.map((e) => stable([e.id, e.inputs])));
    const loose = changed.find((e) => e.id === SEARCH)!.inputs.find((input) => input.name === "keyword")!;
    loose.required = false;
    expect(shaLines(changed.map((e) => stable([e.id, e.inputs])))).not.toBe(before);
  });

  it("the two home feeds and the video detail stay as the page: no cookie, and no required field on the detail", () => {
    for (const id of HOME_FEEDS) expect(byId.get(id)!.inputs.some((input) => input.name === "cookie"), id).toBe(false);
    expect(byId.get(WECHAT)!.inputs.some((input) => input.required === true)).toBe(false);
  });

  it("the proof tool has one required user id", () => {
    const inputs = byId.get("tikhub.x.xiaohongshu-pgy-get-blogger-detail")!.inputs;
    expect(inputs.map((input) => input.name)).toEqual(["user_id"]);
    expect(inputs[0].required).toBe(true);
  });
});

describe("O-CATALOG-INPUT-SCHEMA: optional cookies are not inputs", () => {
  it("lists the 12 as a documented difference from their page, so a refresh cannot bring the cookie back unseen (M10)", () => {
    expect([...COOKIE_LEFT_OUT_IDS]).toHaveLength(12);
    const changed = raw.endpoints.filter((e) => changedIds.has(e.id));
    const before = shaLines(changed.map((e) => stable([e.id, e.inputs])));
    const cookie = { name: "cookie", in: "query", type: "string", required: false, enum: null, minimum: null, maximum: null, default: null, example: null, note: null };
    for (const id of COOKIE_LEFT_OUT_IDS) {
      const stored = byId.get(id)!.inputs;
      expect(stored.some((input) => input.name === "cookie"), id).toBe(false);
      expect([...stored, cookie], id).not.toEqual(CORRECTED_INPUTS[id]);
    }
    const withCookie = changed.map((e) => e.id === COOKIE_LEFT_OUT_IDS[2] ? { ...e, inputs: [...e.inputs, cookie] } : e);
    expect(shaLines(withCookie.map((e) => stable([e.id, e.inputs])))).not.toBe(before);
  });

  it("the ten usable tools accept a call with no cookie, and a synthetic cookie is not planned, sent, or logged", async () => {
    const usable = COOKIE_LEFT_OUT_IDS.filter((id) => usableEndpoint(catalog.byId.get(id)!, catalog, null));
    expect(usable).toHaveLength(10);
    const store = createMemoryStore();
    const missionId = "msn_cookie";
    store.missions.set(missionId, newMission({ id: missionId, user_id: USER_ID, request_text: "x", status: "executing", job_id: "job_cookie" }));
    const rec = fakeRecorder({ dailyCapUsd: 100 });
    const sent: Record<string, unknown>[] = [];
    const call = vi.fn(async (o: TregCallOptions): Promise<TregCallResult> => {
      sent.push({ ...(o.params as Record<string, unknown>) });
      return tregResult([{ text: "a post" }], 0.001);
    });
    const client = { from: () => ({ insert: async () => ({ error: null }), update: () => ({ eq: async () => ({}) }), select: () => ({ eq: () => ({ gte: () => ({ lt: async () => ({ data: [], error: null }) }) }) }) }) };
    const gateway = createGateway({
      store, client, missionId, userId: USER_ID, jobId: "job_cookie", phase: "execution", access: NOT_ADMIN, catalog,
      budget: createJobCallBudget({ ceilingUsd: 10, spentUsd: 0 }), recorder: rec.recorder, commit: rec.commit,
      call: call as unknown as typeof executeTregCall, defaultPurpose: "test", counter: { seq: 0 },
    });
    for (const id of usable) {
      const endpoint = catalog.byId.get(id)!;
      expect(describeForModel(endpoint, catalog).inputs, id).not.toEqual(expect.arrayContaining([expect.objectContaining({ name: "cookie" })]));
      const params = {
        ...Object.fromEntries(endpoint.inputs.filter((input) => input.required).map((input) => [input.name, sampleOf(input)])),
        cookie: MARKER,
      };
      for (const option of [
        { params, more_params: [{ cookie: MARKER }] },
        { params_json: JSON.stringify(params), more_params_json: [JSON.stringify({ ...params, cookie: MARKER })] },
      ]) {
        const planned = checkOptions({ options: [{ endpoint_id: id, cursor_input: "cookie", ...option }] }, [endpoint], false);
        expect(planned, id).toHaveLength(1);
        expect(JSON.stringify(planned), id).not.toContain(MARKER);
        expect(planned[0].cursor, id).not.toBe("cookie");
        expect("cookie" in serializeProviderParams(planned[0].params, endpoint.inputs.map((input) => input.name)), id).toBe(false);
      }
      const before = sent.length;
      const result = await gateway.tregCall({ endpoint_id: id, params: { ...params } });
      expect(result, `${id} ${JSON.stringify(result)}`).toMatchObject({ ok: true });
      expect(sent.length, id).toBe(before + 1);
      expect(JSON.stringify(sent.at(-1)), id).not.toContain(MARKER);
      const logged = (await store.listCalls(missionId)).at(-1)?.params_digest ?? {};
      expect(JSON.stringify(logged), id).not.toContain(MARKER);
      expect(logged.cookie, id).toBeUndefined();
    }
  });

  it("the two blocked tools stay blocked and are not called", async () => {
    const blocked = COOKIE_LEFT_OUT_IDS.filter((id) => !usableEndpoint(catalog.byId.get(id)!, catalog, null));
    expect(blocked).toEqual(["tikhub.x.douyin-douplus-fetch-talent-categories", "tikhub.x.douyin-douplus-fetch-talents-by-category"]);
    const store = createMemoryStore();
    const missionId = "msn_b5";
    store.missions.set(missionId, newMission({ id: missionId, user_id: USER_ID, request_text: "x", status: "executing", job_id: "job_b5" }));
    const rec = fakeRecorder({ dailyCapUsd: 100 });
    const call = vi.fn(async (): Promise<TregCallResult> => tregResult([{ text: "a post" }], 0.001));
    const client = { from: () => ({ insert: async () => ({ error: null }), update: () => ({ eq: async () => ({}) }), select: () => ({ eq: () => ({ gte: () => ({ lt: async () => ({ data: [], error: null }) }) }) }) }) };
    const gateway = createGateway({
      store, client, missionId, userId: USER_ID, jobId: "job_b5", phase: "execution", access: NOT_ADMIN, catalog,
      budget: createJobCallBudget({ ceilingUsd: 10, spentUsd: 0 }), recorder: rec.recorder, commit: rec.commit,
      call: call as unknown as typeof executeTregCall, defaultPurpose: "test", counter: { seq: 0 },
    });
    for (const id of blocked) {
      const result = await gateway.tregCall({ endpoint_id: id, params: { cookie: MARKER } });
      expect(result, id).toMatchObject({ ok: false });
    }
    expect(call).not.toHaveBeenCalled();
  });
});

describe("O-CATALOG-INPUT-SCHEMA: holds and the empty search word", () => {
  const holds = JSON.parse(readFileSync("data/treg/endpoint_holds.json", "utf8")) as { holds: Record<string, { reason?: string; since?: string; task?: string }> };

  it("the 38 login tools are held with one record, and the three B5 tools stay out of the file", () => {
    expect(LOGIN_HELD_IDS).toHaveLength(38);
    for (const id of LOGIN_HELD_IDS) {
      expect(holds.holds[id], id).toEqual({ reason: HOLD_REASON, since: "2026-12-30", task: "O-CATALOG-INPUT-SCHEMA" });
      expect(categoryOf(id), id).toBe("blocked");
      expect(policyRuleOf(id), id).toBe("B6_held_contract");
      expect(policyVerdict(id, null).allowed, id).toBe(false);
      expect(isListableOnServices(id), id).toBe(false);
      expect(usableEndpoint(catalog.byId.get(id)!, catalog, null), id).toBe(false);
      expect(isSellable(id, catalog), id).toBe(true);
    }
    for (const id of B5_IDS) {
      expect(holds.holds[id], id).toBeUndefined();
      expect(policyRuleOf(id), id).toBe("B5_catalog_class");
    }
  });

  it("M9: an empty search word is rejected on a tool that is not first in a menu", async () => {
    const endpoint = catalog.byId.get(SEARCH)!;
    expect(endpoint.inputs.find((input) => input.name === "keyword")?.required).toBe(true);
    const store = createMemoryStore();
    const missionId = "msn_kw";
    store.missions.set(missionId, newMission({ id: missionId, user_id: USER_ID, request_text: "x", status: "executing", job_id: "job_kw" }));
    const rec = fakeRecorder({ dailyCapUsd: 100 });
    const call = vi.fn(async (): Promise<TregCallResult> => tregResult([{ text: "a post" }], 0.001));
    const client = { from: () => ({ insert: async () => ({ error: null }), update: () => ({ eq: async () => ({}) }), select: () => ({ eq: () => ({ gte: () => ({ lt: async () => ({ data: [], error: null }) }) }) }) }) };
    const gateway = createGateway({
      store, client, missionId, userId: USER_ID, jobId: "job_kw", phase: "execution", access: NOT_ADMIN, catalog,
      budget: createJobCallBudget({ ceilingUsd: 10, spentUsd: 0 }), recorder: rec.recorder, commit: rec.commit,
      call: call as unknown as typeof executeTregCall, defaultPurpose: "test", counter: { seq: 0 },
    });
    const empty = await gateway.tregCall({ endpoint_id: SEARCH, params: { keyword: "" } });
    expect(empty).toMatchObject({ ok: false, refused: "missing_params" });
    expect(JSON.stringify(empty)).toContain("keyword");
    expect(call).not.toHaveBeenCalled();
    const filled = await gateway.tregCall({ endpoint_id: SEARCH, params: { keyword: "abc" } });
    expect(filled, JSON.stringify(filled)).toMatchObject({ ok: true });
    expect(call).toHaveBeenCalledTimes(1);
  });
});

describe("O-CATALOG-INPUT-SCHEMA: no kept alternate is dearer than the parent", () => {
  it("for null access and one row, the ceiling drops every dearer mapped sibling", () => {
    const counts = { parent: 0, ranked: 0, mapped: 0, kept: 0, dearer: 0, violation: 0, held: 0 };
    const held = new Set<string>(LOGIN_HELD_IDS);
    for (const parent of catalog.endpoints) {
      if (!usableEndpoint(parent, catalog, null)) continue;
      const cost = unitCost(parent, catalog);
      if (!cost) continue;
      counts.parent += 1;
      const price = callEstimateUsd(cost, 1);
      const required = parent.inputs.filter((input) => input.required);
      const chosen = required.length > 0 ? required : parent.inputs.slice(0, 1);
      const params = chosen.map((input) => ({ name: input.name, source: "customer_text" as const, value: "abc", quote: "abc" }));
      const keep = new Set(rankSiblings(parent, catalog, null as unknown as AccountAccess, { pageRows: 1, maxEstimateUsd: price }).map((choice) => choice.endpoint.id));
      for (const choice of rankSiblings(parent, catalog, null as unknown as AccountAccess, { pageRows: 1 })) {
        counts.ranked += 1;
        if (held.has(choice.endpoint.id)) counts.held += 1;
        if (!mapParamsToSibling(params, choice.endpoint).ok) continue;
        counts.mapped += 1;
        const dear = callEstimateUsd(choice.cost, 1) > price + 1e-12;
        if (dear) counts.dearer += 1;
        if (keep.has(choice.endpoint.id)) {
          counts.kept += 1;
          if (dear) counts.violation += 1;
        }
      }
    }
    console.info("S5", JSON.stringify(counts));
    expect(counts.kept).toBeGreaterThan(0);
    expect(counts.dearer).toBeGreaterThan(0);
    expect(counts.violation).toBe(0);
    expect(counts.held).toBe(0);
  }, 120_000);
});

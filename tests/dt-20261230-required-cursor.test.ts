import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { checkOptions, needsMissingSession, probeStep, sourceParamValueOf, assemblePlan, scoutYield, planWithLlm, type ToolOption } from "../agent/src/llmPlanner/planner";
import { estimateCallUsd, getContractPagination } from "../agent/src/gateway";
import { holdUsdOf, loadTregCatalog, type CatalogEndpoint, type CatalogInput, type TregCatalog } from "../src/lib/treg/catalog";
import { missionPageOf } from "../src/lib/treg/shapeReader";
import { inputMissing } from "../src/lib/treg/requiredInputs";
import { validateInputShape } from "../src/lib/treg/inputShape";
import { toolProfile, CURSOR_NAMES } from "../src/lib/agentMission/toolProfile";
import { repriceStoredPlan } from "../src/lib/agentMission/lifecycle";

const catalog = loadTregCatalog();
const ORDINARY: Array<[string, string]> = [
  ["anyapi.facebook.page_contact", "page"],
  ["crawl4ai.facebook.user.posts", "page"],
  ["crawl4ai.meta-ads.library.advertiser", "page"],
  ["branddev.brand.screenshot", "page"],
  ["litescrape.google.serp.local", "device"],
];
const PAGE_ORDINARY = ORDINARY.filter(([, name]) => name === "page").map(([id]) => id);

function filled(v: unknown): boolean {
  return v !== null && v !== undefined && v !== "" && !(Array.isArray(v) && v.length === 0);
}
function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}
function dummy(input: CatalogInput): unknown {
  if (Array.isArray(input.enum) && input.enum.length > 0) return input.enum[0];
  const t = String(input.type ?? "");
  if (t === "integer" || t === "number") {
    if (typeof input.minimum === "number" && input.minimum > 0) return input.minimum;
    if (typeof input.default === "number" && input.default > 0) return input.default;
    return 1;
  }
  if (t === "boolean") return false;
  if (/^array/i.test(t)) return ["x"];
  if (t === "object") return {};
  return "x";
}
function defaultPick(endpoint: CatalogEndpoint): string | null {
  const cfg = missionPageOf(endpoint.id);
  if (cfg) {
    if (!endpoint.pagination?.includes(cfg.cursorParam) || !endpoint.inputs.some((input) => input.name === cfg.cursorParam && input.type === cfg.cursorType)) return null;
    return cfg.cursorParam;
  }
  return endpoint.pagination?.find((p) => endpoint.inputs.some((i) => i.name === p)) ?? null;
}
function paramsFor(endpoint: CatalogEndpoint, skip: ReadonlySet<string>, extra: Record<string, unknown> = {}): Record<string, unknown> {
  const params: Record<string, unknown> = {};
  for (const input of endpoint.inputs) {
    if (!input.required || skip.has(input.name)) continue;
    params[input.name] = dummy(input);
  }
  return { ...params, ...extra };
}
function one(endpoint: CatalogEndpoint, params: Record<string, unknown>, cursorInput?: string): ToolOption | undefined {
  return checkOptions({ options: [{ endpoint_id: endpoint.id, params, ...(cursorInput ? { cursor_input: cursorInput } : {}) }] }, [endpoint], false)[0];
}
function requiredChosen(catalogIn: TregCatalog = catalog): CatalogEndpoint[] {
  return catalogIn.endpoints.filter((endpoint) => {
    const chosen = defaultPick(endpoint);
    return Boolean(chosen && endpoint.inputs.some((input) => input.name === chosen && input.required));
  });
}
function digest(params: Record<string, unknown> | undefined, cursor: string | null | undefined): string {
  const keys = Object.keys(params ?? {}).sort();
  return JSON.stringify({ cursor: cursor ?? null, params: Object.fromEntries(keys.map((k) => [k, params?.[k]])) });
}
/** Today's checkOptions, before a required page or size is filled. */
function mainOne(endpoint: CatalogEndpoint, raw: { params?: Record<string, unknown>; cursor_input?: string }): { params: Record<string, unknown>; cursor: string | null } | null {
  const names = new Set([...endpoint.inputs.map((i) => i.name), ...(endpoint.pagination ?? [])]);
  let cursor = str(raw.cursor_input) && names.has(str(raw.cursor_input)) ? str(raw.cursor_input) : null;
  const cfg = missionPageOf(endpoint.id);
  if (cfg) {
    if (!endpoint.pagination?.includes(cfg.cursorParam) || !endpoint.inputs.some((input) => input.name === cfg.cursorParam && input.type === cfg.cursorType)) return null;
    cursor = cfg.cursorParam;
  }
  if (!cursor && Array.isArray(endpoint.pagination) && endpoint.pagination.length > 0) {
    const candidate = endpoint.pagination.find((p) => endpoint.inputs.some((i) => i.name === p));
    if (candidate) cursor = candidate;
  }
  const clean = (p: unknown): Record<string, unknown> => {
    const res: Record<string, unknown> = {};
    if (!p || typeof p !== "object" || Array.isArray(p)) return res;
    for (const [k, v] of Object.entries(p)) {
      if (!names.has(k) || k === cursor || !filled(v)) continue;
      const input = endpoint.inputs.find((i) => i.name === k);
      if (input && Array.isArray(input.enum) && input.enum.length > 0 && !input.enum.map(String).includes(String(v))) continue;
      let value = v;
      if (input && (input.type === "integer" || input.type === "number") && typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) value = Number(v);
      if (input && input.type === "boolean" && typeof v === "string") {
        if (v.trim().toLowerCase() === "true" || v.trim() === "1") value = true;
        else if (v.trim().toLowerCase() === "false" || v.trim() === "0") value = false;
      }
      if (input && typeof value === "number") {
        if (typeof input.maximum === "number" && value > input.maximum) value = input.maximum;
        else if (typeof input.minimum === "number" && value < input.minimum) value = input.minimum;
      }
      res[k] = value;
    }
    return res;
  };
  const params = clean(raw.params ?? {});
  if (cursor) delete params[cursor];
  const missing = endpoint.inputs.filter((i) => i.required && (!filled(params[i.name]) || inputMissing(params[i.name])) && i.name !== cursor);
  if (missing.length > 0) return null;
  if (validateInputShape(endpoint, params) !== null) return null;
  if (needsMissingSession(endpoint, params)) return null;
  return { params, cursor };
}
function statementAt(file: string, start: string, label = "S4"): string {
  const text = readFileSync(file, "utf8");
  const at = text.indexOf(start);
  if (at < 0) throw new Error(`${label} missing ${start} in ${file}`);
  const end = text.indexOf(";", at);
  if (end < 0) throw new Error(`unterminated ${start}`);
  return text.slice(at, end + 1);
}

describe("required page or size", () => {
  it("FAIL first: the tools that need a page or size are not all accepted with that field absent", () => {
    const required = requiredChosen();
    const accepted = required.filter((endpoint) => {
      const chosen = defaultPick(endpoint)!;
      return Boolean(one(endpoint, paramsFor(endpoint, new Set([chosen]))));
    }).map((endpoint) => endpoint.id);
    expect(required, "required default picks").toHaveLength(44);
    expect(accepted, "accepted with the required field absent").toHaveLength(36);
    expect(accepted, "page_contact is offered with page absent").not.toContain("anyapi.facebook.page_contact");
  });

  it("M1 M2 M3: first values, true cursors, and the customer's own page", async () => {
    const { firstPagingValue, isOrdinaryPagingInput, pagingAdvanceKey, pagingKind } = await import("../src/lib/treg/pagingRole");
    const search = catalog.byId.get("firecrawl.web.search")!;
    const searchOpt = one(search, { query: "example" });
    expect(searchOpt?.params.limit, "FAIL M1").toBe(10);
    expect(searchOpt?.cursor).toBeNull();
    const fb = catalog.byId.get("anyapi.facebook.page_contact")!;
    const url = "https://www.facebook.com/joesstonecrab";
    expect(one(fb, { page: url })?.params.page, "FAIL M3").toBe(url);
    expect(one(fb, {})).toBeUndefined();
    const trueCursors = [
      "tikhub.x.douyin-billboard-fetch-hot-account-search-list",
      "tikhub.x.reddit-app-fetch-comment-replies",
      "justoneapi.x.youtube-get-video-sub-comment-v1",
      "scrapecreators.x.v1-youtube-video-comment-replies",
      "anyapi.youtube.comment_replies",
      "tikhub.x.youtube-web-v2-get-post-comment-replies",
      "tikhub.x.youtube-web-v2-get-video-comment-replies",
    ];
    for (const id of trueCursors) {
      const endpoint = catalog.byId.get(id)!;
      const chosen = defaultPick(endpoint)!;
      const withToken = one(endpoint, paramsFor(endpoint, new Set([chosen]), { [chosen]: "token-1" }));
      expect(withToken, `FAIL M2 ${id}`).toBeUndefined();
    }

    const required = requiredChosen();
    const fills = required.filter((endpoint) => {
      const chosen = defaultPick(endpoint)!;
      return Boolean(one(endpoint, paramsFor(endpoint, new Set([chosen]))));
    });
    expect(fills).toHaveLength(36);
    const refused = required.filter((endpoint) => !fills.includes(endpoint));
    expect(refused).toHaveLength(8);
    const ordinaryRefused = refused.filter((endpoint) => isOrdinaryPagingInput(endpoint, defaultPick(endpoint)!));
    expect(ordinaryRefused.map((endpoint) => endpoint.id)).toEqual(["anyapi.facebook.page_contact"]);
    const cursors = refused.filter((endpoint) => !ordinaryRefused.includes(endpoint));
    expect(cursors).toHaveLength(7);
    for (const endpoint of cursors) {
      const chosen = defaultPick(endpoint)!;
      const withToken = one(endpoint, paramsFor(endpoint, new Set([chosen]), { [chosen]: "token-1" }));
      expect(withToken, `FAIL M2 ${endpoint.id}`).toBeUndefined();
    }
    const two = required.filter((endpoint) => endpoint.inputs.filter((input) => input.required && (endpoint.pagination ?? []).includes(input.name)).length >= 2);
    expect(two).toHaveLength(13);
    for (const endpoint of two) {
      const paging = new Set((endpoint.pagination ?? []).filter((name) => endpoint.inputs.some((input) => input.name === name && input.required)));
      expect(one(endpoint, paramsFor(endpoint, paging)), endpoint.id).toBeUndefined();
    }

    const kept = one(fb, { page: url });
    expect(kept?.params.page, "FAIL M3").toBe(url);
    expect(kept?.cursor).toBeNull();
    expect(estimateCallUsd(fb, kept!.params, catalog)).toBeCloseTo(0.002, 6);
    expect(one(fb, {})).toBeUndefined();
    expect(JSON.stringify(one(fb, {})?.params ?? {})).not.toContain("\"1\"");

    const posts = catalog.byId.get("crawl4ai.facebook.user.posts")!;
    expect(one(posts, { page: "nasa" })?.params.page).toBe("nasa");
    expect(pagingAdvanceKey(posts)).toBeNull();
    expect(one(posts, {})).toBeUndefined();
    const ads = catalog.byId.get("crawl4ai.meta-ads.library.advertiser")!;
    expect(one(ads, { page: "15087023444" })?.params.page, "FAIL M3").toBe("15087023444");
    expect(pagingKind(ads, "page")).not.toBe("page");
    expect(pagingAdvanceKey(ads)).toBeNull();
    expect(one(ads, {})).toBeUndefined();
    const shot = catalog.byId.get("branddev.brand.screenshot")!;
    expect(one(shot, { domain: "stripe.com", page: "pricing" })?.params.page).toBe("pricing");
    expect(one(shot, { domain: "stripe.com", page: "pricing" })?.cursor).toBeNull();
    const shotBare = one(shot, { domain: "stripe.com" });
    expect(shotBare).toBeTruthy();
    expect(shotBare?.params.page).toBeUndefined();
    const serp = catalog.byId.get("litescrape.google.serp.local")!;
    const serpOpt = one(serp, { q: "coffee", device: "tablet" });
    expect(serpOpt?.params.device).toBe("tablet");
    expect(serpOpt?.cursor).toBe("start");
    const bili = catalog.byId.get("tikhub.x.bilibili-web-fetch-user-dynamic")!;
    expect(isOrdinaryPagingInput(bili, "offset"), "FAIL S6c").toBe(false);
    expect(one(bili, { uid: "16015678", offset: "953154282154098691" })?.cursor).toBe("offset");

    const employees = catalog.byId.get("aviato.companies.employees")!;
    const emp = one(employees, { page: 0 });
    expect(emp?.params.perPage).toBe(10);
    expect(emp?.cursor).toBe("page");
    const leads = catalog.byId.get("leadsforge.people.enrich.job.results")!;
    const lead = one(leads, { jobID: "4cf14582-3878-4438-9797-e0b7919256bb" });
    expect(lead?.params.limit).toBe(10);
    expect(lead?.cursor).toBe("offset");
    const toutiao = catalog.byId.get("tikhub.x.toutiao-app-get-comments")!;
    expect(one(toutiao, { group_id: "7453372680222523931" })?.params.offset).toBe("0");
    const series = catalog.byId.get("tikhub.x.douyin-web-fetch-series-aweme")!;
    const seriesOpt = one(series, paramsFor(series, new Set(["offset"])));
    expect(seriesOpt?.params.offset).toBe(0);
    expect(seriesOpt?.cursor).toBe("offset");
    for (const id of ["aiark.companies.search", "aiark.people.preview", "aiark.people.search"]) {
      const endpoint = catalog.byId.get(id)!;
      expect(one(endpoint, paramsFor(endpoint, new Set(["page"])))?.params.page).toBe(0);
    }
    const pageOne = [
      "tikhub.x.bilibili-web-fetch-general-search",
      "tikhub.x.douyin-billboard-fetch-hot-challenge-list",
      "tikhub.x.douyin-billboard-fetch-hot-city-list",
      "tikhub.x.douyin-billboard-fetch-hot-rise-list",
      "tikhub.x.douyin-billboard-fetch-hot-total-list",
      "tikhub.x.douyin-xingtu-kol-convert-video-display-v1",
      "tikhub.x.douyin-xingtu-search-kol-v1",
      "aviato.people.search.simple",
    ];
    for (const id of pageOne) {
      const endpoint = catalog.byId.get(id)!;
      expect(one(endpoint, paramsFor(endpoint, new Set(["page"])))?.params.page, `FAIL page1 ${id}`).toBe(1);
    }
    for (const endpoint of fills) {
      const chosen = defaultPick(endpoint)!;
      const opt = one(endpoint, paramsFor(endpoint, new Set([chosen])))!;
      const input = endpoint.inputs.find((i) => i.name === chosen)!;
      const kind = pagingKind(endpoint, chosen);
      expect(opt.params[chosen], endpoint.id).toEqual(firstPagingValue(kind, input));
      expect(pagingKind(endpoint, opt.cursor ?? "")).not.toBe("page_size");
      const bare = { ...opt.params };
      delete bare[chosen];
      expect(estimateCallUsd(endpoint, opt.params, catalog), endpoint.id).toBeCloseTo(estimateCallUsd(endpoint, bare, catalog), 8);
    }
  });

  it("M4 M5 S6d: a long digit is not a page index, and a required string with no metadata is kept", async () => {
    const role = await import("../src/lib/treg/pagingRole");
    for (const value of [0, 1, "0", "1"]) expect(role.smallPageIndex(value), "FAIL M4").toBe(true);
    for (const value of ["953154282154098691", "15087023444", "nasa", true]) expect(role.smallPageIndex(value), "FAIL M4").toBe(false);
    const source = readFileSync("src/lib/treg/pagingRole.ts", "utf8");
    expect(source.includes("LIMIT_PARAM_NAMES"), "FAIL M5").toBe(false);
    expect(catalog.endpoints.some((endpoint) => source.includes(endpoint.id)), "FAIL M5").toBe(false);
    expect(source.includes("://")).toBe(false);
    const fb = catalog.byId.get("anyapi.facebook.page_contact")!;
    const synthetic = {
      ...fb,
      id: "synthetic.page",
      adapter_contract: { pagination: { style: "page" } },
      inputs: fb.inputs.map((input) => ({ ...input, example: " ", enum: null, default: null })),
    } as unknown as CatalogEndpoint;
    expect(one(synthetic, {}), "FAIL S6d").toBeUndefined();
    expect(one(synthetic, { page: "abc" })?.params.page).toBe("abc");
    expect(one(synthetic, { page: "abc" })?.cursor).toBeNull();
    const ordinary = catalog.endpoints.flatMap((endpoint) => (endpoint.pagination ?? []).filter((name) => role.isOrdinaryPagingInput(endpoint, name)).map((name) => [endpoint.id, name] as [string, string]));
    expect(ordinary.sort((a, b) => `${a[0]}.${a[1]}`.localeCompare(`${b[0]}.${b[1]}`))).toEqual([...ORDINARY].sort((a, b) => `${a[0]}.${a[1]}`.localeCompare(`${b[0]}.${b[1]}`)));
  });

  it("S4 S6a S6b: each reader matches today except the ordinary inputs", async () => {
    const { isOrdinaryPagingInput, pagingAdvanceKey, pagingKind } = await import("../src/lib/treg/pagingRole");
    const LIMIT_INPUT = /^(limit|count|page_size|pagesize|per_page|perpage|size|num|max_results|maxresults|max_items|maxitems|n)$/i;
    const specLine = statementAt("agent/src/engine/spec.ts", "const cursorParam = (endpoint.pagination", "FAIL S6a");
    const specCursor = new Function("endpoint", "LIMIT_INPUT", "isOrdinaryPagingInput", "pagingAdvanceKey", `${specLine}\nreturn cursorParam;`) as (endpoint: CatalogEndpoint, limit: RegExp, ordinary: typeof isOrdinaryPagingInput, advance: typeof pagingAdvanceKey) => string | null;
    const toolsLine = statementAt("agent/src/tools.ts", "const cursorParam = String(");
    const toolsCursor = new Function("a", "endpoint", "isOrdinaryPagingInput", `${toolsLine}\nreturn cursorParam;`) as (a: { cursor_param?: string }, endpoint: CatalogEndpoint, ordinary: typeof isOrdinaryPagingInput) => string;
    const replyLine = statementAt("src/lib/agentMission/replies.ts", "const cursorParam = (e.pagination");
    const replyCursor = new Function("e", "LIMIT_INPUT", "isOrdinaryPagingInput", `${replyLine}\nreturn cursorParam;`) as (e: CatalogEndpoint, limit: RegExp, ordinary: typeof isOrdinaryPagingInput) => string | null;
    const pageBlock = [
      statementAt("agent/src/engine/run.ts", "const pageEndpoint = loadTregCatalog().byId.get(spec.endpoint_id)", "FAIL S6b"),
      statementAt("agent/src/engine/run.ts", "const pageIsIndex = ", "FAIL S6b"),
      statementAt("agent/src/engine/run.ts", "const pageMode = spec.cursor_param === \"page\"", "FAIL S6b"),
    ].join("\n");
    const pageMode = new Function("spec", "params", "loadTregCatalog", "isOrdinaryPagingInput", "pagingKind", `${pageBlock}\nreturn pageMode;`) as (spec: { endpoint_id: string; cursor_param: string }, params: Record<string, unknown>, load: typeof loadTregCatalog, ordinary: typeof isOrdinaryPagingInput, kind: typeof pagingKind) => boolean;
    const b2bLine = statementAt("src/lib/agentMission/stage3/b2bPlan.ts", "const pageInputOf = ", "FAIL b2b");
    if (!b2bLine.includes("!isOrdinaryPagingInput(")) throw new Error("FAIL b2b page reader");
    const runnableB2b = b2bLine
      .replace(': B2BPlanInput["catalog"]', "")
      .replace(": string | null", "")
      .replace(": string", "")
      .replace(" as string[]", "")
      .replace(/\.get\(endpointId\)!/g, ".get(endpointId)");
    const pageInputOf = new Function("isOrdinaryPagingInput", `${runnableB2b}\nreturn pageInputOf;`)(isOrdinaryPagingInput) as (catalogIn: TregCatalog, endpointId: string) => string | null;
    const norm = (name: string) => name.replace(/[_\-\s]/g, "").toLowerCase();
    const countRe = /^(limit|count|pagesize|perpage|size|num|maxresults|maxitems|n|numresults|resultsperpage)$/;
    const oldProfile = (endpoint: CatalogEndpoint): string | null => {
      const inputs = endpoint.inputs ?? [];
      const declared = (endpoint.pagination ?? []).map((p) => inputs.find((i) => i.name === p)).find((i) => i && !countRe.test(norm(i.name)));
      const byName = CURSOR_NAMES.map((n) => inputs.find((i) => i.name.toLowerCase() === n.toLowerCase())).find(Boolean);
      return (declared ?? byName)?.name ?? null;
    };
    const specDiff: string[] = [];
    const toolsDiff: string[] = [];
    const replyDiff: string[] = [];
    const profileDiff: string[] = [];
    const b2bDiff: string[] = [];
    const modeDiff: string[] = [];
    const explicitDiff: string[] = [];
    for (const endpoint of catalog.endpoints) {
      const oldSpec = (endpoint.pagination ?? []).find((p) => !LIMIT_INPUT.test(p)) ?? null;
      const nowSpec = specCursor(endpoint, LIMIT_INPUT, isOrdinaryPagingInput, pagingAdvanceKey);
      if (nowSpec !== oldSpec) specDiff.push(endpoint.id);
      const oldTools = String((endpoint.pagination ?? []).find((p) => !/^(limit|count|page_size|per_page|size|num|max_results|n)$/i.test(p)) || "");
      if (toolsCursor({}, endpoint, isOrdinaryPagingInput) !== oldTools) toolsDiff.push(endpoint.id);
      for (const name of endpoint.pagination ?? []) {
        const oldExplicit = String(name || oldTools);
        if (toolsCursor({ cursor_param: name }, endpoint, isOrdinaryPagingInput) !== oldExplicit && isOrdinaryPagingInput(endpoint, name)) explicitDiff.push(`${endpoint.id}.${name}`);
        else if (toolsCursor({ cursor_param: name }, endpoint, isOrdinaryPagingInput) !== oldExplicit) explicitDiff.push(`UNEXPECTED ${endpoint.id}.${name}`);
      }
      const oldReply = (endpoint.pagination ?? []).find((p) => !LIMIT_INPUT.test(p)) ?? null;
      if (replyCursor(endpoint, LIMIT_INPUT, isOrdinaryPagingInput) !== oldReply) replyDiff.push(endpoint.id);
      if ((toolProfile(endpoint).cursor?.field ?? null) !== oldProfile(endpoint)) profileDiff.push(endpoint.id);
      const oldPage = (endpoint.pagination ?? []).includes("page") ? "page" : null;
      if (pageInputOf(catalog, endpoint.id) !== oldPage) b2bDiff.push(endpoint.id);
      const before = Number.isFinite(Number(1));
      const after = pageMode({ endpoint_id: endpoint.id, cursor_param: "page" }, { page: 1 }, loadTregCatalog, isOrdinaryPagingInput, pagingKind);
      if (after !== before) modeDiff.push(endpoint.id);
    }
    expect(
      [pageInputOf(catalog, "harvestapi.linkedin.company.posts"), [...b2bDiff].sort()],
      "FAIL b2b",
    ).toEqual(["page", [...PAGE_ORDINARY].sort()]);
    const same = (got: string[], label: string) => expect([...got].sort(), label).toEqual([...PAGE_ORDINARY].sort());
    same(specDiff, "FAIL S6a");
    same(toolsDiff, "FAIL S6a");
    same(replyDiff, "S4 replies");
    same(profileDiff, "S4 profile");
    same(modeDiff, "FAIL S6b");
    expect(explicitDiff.filter((id) => id.startsWith("UNEXPECTED"))).toEqual([]);
    expect(explicitDiff).toContain("litescrape.google.serp.local.device");
    for (const id of ["harvestapi.linkedin.company.posts", "quickenrich.people.search", "quickenrich.companies.search"]) {
      expect(pageMode({ endpoint_id: id, cursor_param: "page" }, { page: 1 }, loadTregCatalog, isOrdinaryPagingInput, pagingKind), "FAIL S6b").toBe(true);
    }
    expect(pageMode({ endpoint_id: "unknown", cursor_param: "page" }, { page: 1 }, loadTregCatalog, isOrdinaryPagingInput, pagingKind)).toBe(true);
    expect(specCursor(catalog.byId.get("tikhub.x.bilibili-web-fetch-user-post-videos")!, LIMIT_INPUT, isOrdinaryPagingInput, pagingAdvanceKey), "FAIL S6a").toBe("pn");
    const sourceDiff: string[] = [];
    for (const endpoint of catalog.endpoints) {
      const params: Record<string, unknown> = {};
      for (const name of endpoint.pagination ?? []) {
        const input = endpoint.inputs.find((i) => i.name === name);
        if (input?.type === "string") params[name] = "tablet";
      }
      if (Object.keys(params).length === 0) continue;
      const opt = { endpoint, params, cursor: null, parent: null, more: [], notCarried: [] };
      const step = { source: { kind: "param", value: "tablet" } };
      const oldKeys = new Set<string>([...(endpoint.pagination ?? [])]);
      const old = sourceWith(opt, oldKeys, "tablet");
      if (sourceParamValueOf(opt, step) !== old) sourceDiff.push(endpoint.id);
    }
    expect(sourceDiff.every((id) => ORDINARY.some(([ordinaryId]) => ordinaryId === id))).toBe(true);
    expect(sourceDiff).toContain("litescrape.google.serp.local");
  });

  it("optional digest changes only the brand screenshot, and an explicit other cursor stays", async () => {
    const { advanceKey, isOrdinaryPagingInput, pagingKind } = await import("../src/lib/treg/pagingRole");
    const { createHash } = await import("node:crypto");
    const optionalDiff: string[] = [];
    // DT-20261231-size-not-cursor: the one approved change. A page size is never the next-page key; the inputs sent are unchanged.
    const sizeDiff: string[] = [];
    let optional = 0;
    let newSizeTargets = 0;
    let ordinaryTargets = 0;
    for (const endpoint of catalog.endpoints) {
      const chosen = defaultPick(endpoint);
      const input = chosen ? endpoint.inputs.find((i) => i.name === chosen) : undefined;
      if (!(chosen && input?.required)) {
        optional += 1;
        const params = paramsFor(endpoint, new Set());
        const now = one(endpoint, params);
        const before = mainOne(endpoint, { params });
        if (digest(now?.params, now?.cursor) !== digest(before?.params, before?.cursor)) {
          const size = before?.cursor && pagingKind(endpoint, before.cursor) === "page_size" && !isOrdinaryPagingInput(endpoint, before.cursor) ? before.cursor : null;
          if (size && now && digest(now.params, now.cursor) === digest(before!.params, advanceKey(endpoint, size, "page_size"))) sizeDiff.push(endpoint.id);
          else optionalDiff.push(endpoint.id);
        }
        if (now?.cursor && isOrdinaryPagingInput(endpoint, now.cursor)) ordinaryTargets += 1;
        const kindNow = now?.cursor ? pagingKind(endpoint, now.cursor) : null;
        const kindBefore = before?.cursor ? pagingKind(endpoint, before.cursor) : null;
        if (kindNow === "page_size" && kindBefore !== "page_size") newSizeTargets += 1;
      }
    }
    expect(optional).toBe(3237);
    expect(optionalDiff).toEqual(["branddev.brand.screenshot"]);
    expect(sizeDiff.length).toBe(363);
    expect(createHash("sha256").update([...sizeDiff].sort().join("\n")).digest("hex")).toBe("ab122784f039b6e87fb3c51467baf8bfe8ca997d94bb09ee2fec28629bfeade5");
    expect(ordinaryTargets).toBe(0);
    expect(newSizeTargets).toBe(0);
    const fills = requiredChosen().filter((endpoint) => one(endpoint, paramsFor(endpoint, new Set([defaultPick(endpoint)!]))));
    for (const endpoint of fills) {
      const cursor = one(endpoint, paramsFor(endpoint, new Set([defaultPick(endpoint)!])))?.cursor;
      expect(cursor ? pagingKind(endpoint, cursor) : null, endpoint.id).not.toBe("page_size");
    }
    const reveal = catalog.byId.get("contactout.people.search.reveal")!;
    const explicit = one(reveal, { reveal_info: true, page_size: 25 }, "page_size");
    const bare = estimateCallUsd(reveal, { reveal_info: true }, catalog);
    const sized = estimateCallUsd(reveal, { reveal_info: true, page_size: 25 }, catalog);
    expect(explicit?.params.page_size, "FAIL explicit").toBeUndefined();
    expect(explicit?.cursor).toBe("page_size");
    expect(estimateCallUsd(reveal, explicit!.params, catalog), "FAIL explicit").toBeCloseTo(6.7, 6);
    expect(estimateCallUsd(reveal, explicit!.params, catalog)).toBeCloseTo(bare, 6);
    expect(sized).toBeCloseTo(16.75, 6);
    const omitted = one(reveal, { reveal_info: true }, "page_size");
    expect(estimateCallUsd(reveal, omitted!.params, catalog)).toBeCloseTo(6.7, 6);
    const mismatches: string[] = [];
    for (const endpoint of catalog.endpoints) {
      const names = new Set([...endpoint.inputs.map((i) => i.name), ...(endpoint.pagination ?? [])]);
      const pick = defaultPick(endpoint);
      for (const name of names) {
        if (name === pick) continue;
        const input = endpoint.inputs.find((i) => i.name === name);
        const params = paramsFor(endpoint, new Set(), { [name]: input ? dummy(input) : "x" });
        const now = one(endpoint, params, name);
        const before = mainOne(endpoint, { params, cursor_input: name });
        if (isOrdinaryPagingInput(endpoint, name)) continue;
        const nowEst = now ? estimateCallUsd(endpoint, now.params, catalog) : null;
        const beforeEst = before ? estimateCallUsd(endpoint, before.params, catalog) : null;
        if (digest(now?.params, now?.cursor) !== digest(before?.params, before?.cursor) || nowEst !== beforeEst) mismatches.push(`${endpoint.id}:${name}`);
      }
    }
    expect(mismatches, "FAIL explicit").toEqual([]);
  }, 120_000);

  it("U2: an empty alternative does not spend the second probe", async () => {
    const endpoint = catalog.byId.get("firecrawl.web.search")!;
    const option = checkOptions({ options: [{ endpoint_id: endpoint.id, params: { query: "example" }, more_params: [{}, { q: "other" }, { query: "second" }] }] }, [endpoint], false)[0];
    const calls: Array<Record<string, unknown>> = [];
    await probeStep({ key: "s", count: { total: 10 } } as never, [option], null, {
      probe: async (_id: string, params: Record<string, unknown>) => {
        calls.push(params);
        return { ok: true, rows_in_page: 0, call_id: "call_0001", has_more: false };
      },
      readPage: async () => [],
    } as never, { left: 2 });
    expect(calls, "FAIL empty").toHaveLength(2);
    expect(calls[0]).toMatchObject({ query: "example", limit: 10 });
    expect(calls[1], "FAIL empty").toMatchObject({ query: "second", limit: 10 });
  });

  it("a fake next token on an option with no cursor does not make a second call", async () => {
    const endpoint = catalog.byId.get("firecrawl.web.search")!;
    const option = one(endpoint, { query: "example" })!;
    expect(option.cursor, "FAIL fallback 3657").toBeNull();
    const scoutCalls: Array<Record<string, unknown>> = [];
    await scoutYield(
      {
        option,
        mapCode: "return (page) => page.rows ?? [];",
        firstRows: [{ id: "1", title: "one", url: "https://ex.example/1" }],
        hasMore: true,
        nextCursor: "T2",
        requested: 20,
      },
      {
        probe: async (_id, params) => {
          scoutCalls.push(params);
          return { ok: true, rows_in_page: 1, call_id: "scout_1", http_status: 200, has_more: false, next_cursor: null, shape: null, first_rows: [], warnings: [], saved: "scout_1" };
        },
        readPage: async () => ({ rows: [{ id: "2", title: "two", url: "https://ex.example/2" }] }),
      },
    );
    expect(scoutCalls, "FAIL fallback 3657").toEqual([]);

    const page = { rows: [{ title: "t", url: "https://ex.example/a", description: "d" }] };
    const run = async (plan: unknown, choice: unknown, maps: unknown[], judges: unknown[] = []) => {
      const calls: Array<{ id: string; params: Record<string, unknown> }> = [];
      const pages = new Map<string, unknown>();
      const answers: Record<string, unknown[]> = { request_plan: [plan], tool_choice: [choice], field_map: [...maps], judge_sample: [...judges] };
      let n = 0;
      await planWithLlm({ words: ["example"], request: "", scoutAllowed: false }, {
        model: async (call) => {
          const next = (answers[call.tool.name] ?? []).shift();
          return next === undefined ? null : { input: next, costUsd: 0 };
        },
        catalog,
        access: null,
        today: "2026-12-30",
        probe: async (id, params) => {
          n += 1;
          const call_id = `c${n}`;
          calls.push({ id, params });
          pages.set(call_id, page);
          const follow = JSON.stringify(params).includes("T2");
          const food = id === "tikhub.x.douyin-web-fetch-food-aweme";
          const search = id === "firecrawl.web.search";
          return {
            ok: true, call_id, http_status: 200, rows_in_page: 1,
            has_more: food ? true : search ? !follow : false,
            next_cursor: food || (search && !follow) ? "T2" : null,
            shape: null, first_rows: [], warnings: [], saved: call_id,
          };
        },
        readPage: async (id) => pages.get(id) ?? null,
        log: () => undefined,
      });
      return calls;
    };
    const map = { fields: { id: ["url"], title: ["title"], link: ["url"], text: ["description"] }, extra: [] };
    const web = await run(
      { decision: "plan", understanding_ar: "بحث.", assumptions_ar: [], accepts_available: false, steps: [{ key: "s", title_ar: "بحث", platform: "web", capability: "web.search", parent: null, deliver: true, count: { total: 5, all: false }, search_terms: [] }] },
      { options: [{ endpoint_id: "firecrawl.web.search", params_json: JSON.stringify({ query: "example" }) }] },
      [map],
    );
    expect(web.map((c) => c.id), "FAIL fallback 2563").toEqual(["firecrawl.web.search"]);
    expect(JSON.stringify(web), "FAIL fallback 2563").not.toContain("T2");
    const feed = await run(
      { decision: "plan", understanding_ar: "مقاطع.", assumptions_ar: [], accepts_available: false, steps: [{ key: "feed", title_ar: "المقاطع", platform: "douyin", capability: "douyin.feed.channel", parent: null, deliver: true, count: { total: 5, all: false }, topic: "رسوم", search_terms: [] }] },
      { options: [{ endpoint_id: "tikhub.x.douyin-web-fetch-cartoon-aweme", params_json: "{}" }, { endpoint_id: "tikhub.x.douyin-web-fetch-food-aweme", params_json: "{}" }] },
      [map, map],
      [{ matching_indices: [0] }, { matching_indices: [0] }],
    );
    expect(feed.map((c) => c.id), "FAIL fallback 2759").toEqual(["tikhub.x.douyin-web-fetch-cartoon-aweme", "tikhub.x.douyin-web-fetch-food-aweme"]);
    expect(JSON.stringify(feed), "FAIL fallback 2759").not.toContain("T2");
  }, 120_000);

  it("R1 R2: an enum size stays on the declared value, and a sent size is priced at least at its bill", async () => {
    for (const id of ["sixtyfour.companies.search", "sixtyfour.people.search"]) {
      const endpoint = catalog.byId.get(id)!;
      const sent = one(endpoint, paramsFor(endpoint, new Set(["page_size"]), { page_size: 1 }));
      expect(sent?.params.page_size).toBe(10);
      const bare = one(endpoint, paramsFor(endpoint, new Set(["page_size"])));
      expect(estimateCallUsd(endpoint, sent!.params, catalog)).toBeCloseTo(estimateCallUsd(endpoint, bare!.params, catalog), 8);
    }
    const { firstPagingValue } = await import("../src/lib/treg/pagingRole");
    const input = { type: "integer", minimum: 4, maximum: 20, enum: ["x", 1, 6, 8] } as CatalogInput;
    expect(firstPagingValue("page_size", input)).toBe(6);
    expect(firstPagingValue("page_size", { ...input, enum: [1, 21] })).toBeNull();
    const cases: Array<[string, string, number, number[]]> = [
      ["companyenrich.companies.search.async.start", "count", 0.0098, [1, 10, 50]],
      ["companyenrich.people.search.async.start", "count", 0.0196, [1, 10, 50]],
      ["leadsforge.linkedin.company.followers.search", "limit", 0.0245, [1, 10, 50]],
    ];
    for (const [id, field, unit, sizes] of cases) {
      const endpoint = catalog.byId.get(id)!;
      expect(holdUsdOf(endpoint)).toBe(0);
      for (const size of sizes) {
        const opt = one(endpoint, paramsFor(endpoint, new Set([field]), { [field]: size }));
        expect(opt?.params[field], id).toBe(size);
        const estimate = estimateCallUsd(endpoint, opt!.params, catalog);
        expect(estimate, id).toBeCloseTo(unit * size, 6);
        expect(estimate).toBeGreaterThanOrEqual(unit * size - 1e-9);
      }
    }
    for (const [id, expected] of [["firecrawl.web.crawl", 0.01], ["firecrawl.web.search", 0.002]] as const) {
      const endpoint = catalog.byId.get(id)!;
      expect(holdUsdOf(endpoint)).toBe(0);
      for (const size of [1, 10]) {
        const opt = one(endpoint, paramsFor(endpoint, new Set(["limit"]), { limit: size }));
        expect(opt?.params.limit).toBe(size);
        const estimate = estimateCallUsd(endpoint, opt!.params, catalog);
        expect(estimate, id).toBeCloseTo(expected, 6);
        expect(estimate).toBeGreaterThanOrEqual(expected - 1e-9);
      }
    }
    const cards: Array<[string, Record<string, unknown>, number]> = [
      ["firecrawl.web.search", { query: "example", limit: 10 }, 132],
      ["companyenrich.companies.search.async.start", { count: 10 }, 2500],
      ["leadsforge.linkedin.company.followers.search", { linkedinUrl: "https://www.linkedin.com/company/stripe", limit: 10 }, 6126],
      ["sixtyfour.companies.search", paramsFor(catalog.byId.get("sixtyfour.companies.search")!, new Set()), 7483],
    ];
    for (const [id, params, reserve] of cards) {
      const endpoint = catalog.byId.get(id)!;
      const step = { key: "items", title_ar: "نتائج", platform: endpoint.platform, capability: endpoint.capability, parent: null, deliver: true, count: { total: 30, per_parent: null, all: false }, source: null, topic: null, search_terms: [], period: null };
      const built = {
        step, option: { endpoint, params, cursor: null, parent: null, more: [], notCarried: [] },
        mapCode: "return []", columns: [{ key: "name", title_ar: "الاسم" }], carryKeys: [], sampleRows: [{ name: "a" }],
        rowsPerPage: 10, callIds: ["call_0001"], hasMore: false,
        sample: { rowsPerPage: 10, chargedUsd: estimateCallUsd(endpoint, params, catalog), checkedParams: params },
      };
      const plan = assemblePlan({ understanding_ar: "طلب عدد", assumptions_ar: [], steps: [step] } as never, [built] as never, [], undefined, [], undefined, catalog);
      expect(repriceStoredPlan(plan).reservePoints, id).toBe(plan.price.reservePoints);
      expect(plan.price.reservePoints, id).toBe(reserve);
    }
    const { advanceKey, isOrdinaryPagingInput, mergedContractPaging, pagingKind } = await import("../src/lib/treg/pagingRole");
    let bareMeta = 0;
    let bareSize = 0;
    for (const endpoint of catalog.endpoints) {
      const contract = mergedContractPaging(endpoint);
      for (const input of endpoint.inputs) {
        if (input.type !== "string" || input.required || !(endpoint.pagination ?? []).includes(input.name)) continue;
        if (missionPageOf(endpoint.id)?.cursorParam === input.name) continue;
        if (!contract || contract.cursor_param === input.name || contract.page_size_param === input.name || (contract.style !== "page" && contract.style !== "offset")) continue;
        const values = [input.example, input.default, ...(input.enum ?? [])].filter((value) => value != null && String(value).trim() !== "");
        if (values.length > 0) continue;
        bareMeta += 1;
        const params = paramsFor(endpoint, new Set());
        const now = one(endpoint, params);
        const before = mainOne(endpoint, { params });
        const size = before?.cursor && pagingKind(endpoint, before.cursor) === "page_size" && !isOrdinaryPagingInput(endpoint, before.cursor) ? before.cursor : null;
        if (size) bareSize += 1;
        expect(digest(now?.params, now?.cursor), endpoint.id).toBe(digest(before?.params, size ? advanceKey(endpoint, size, "page_size") : before?.cursor));
      }
    }
    expect(bareMeta).toBe(32);
    expect(bareSize).toBe(4);
    for (const endpoint of catalog.endpoints) {
      const merged = (await import("../src/lib/treg/pagingRole")).mergedContractPaging(endpoint);
      const contract = getContractPagination(endpoint);
      if (!merged && !contract) continue;
      expect(merged?.max_page_size ?? null, endpoint.id).toBe(contract?.max_page_size ?? null);
      expect(merged?.page_size_param ?? null, endpoint.id).toBe(contract?.page_size_param ?? null);
      expect(merged?.style ?? null, endpoint.id).toBe(contract?.style ?? null);
    }
  });
});

function sourceWith(opt: ToolOption, paginationKeys: Set<string>, stepValue?: string): string | null {
  const normFeed = (v: unknown) => String(v ?? "").trim().toLowerCase().replace(/^@/, "");
  const search = /(^|\.)(search|serp|news|organic|articles?)(\.|$)/i.test(String(opt.endpoint.capability ?? ""));
  const entries: Array<[string, string]> = [];
  for (const [k, v] of Object.entries(opt.params ?? {})) {
    if (paginationKeys.has(k) || typeof v !== "string" || !v.trim()) continue;
    const input = opt.endpoint.inputs.find((i) => i.name === k);
    if (input && (input.type === "integer" || input.type === "number" || input.type === "boolean")) continue;
    const norm = normFeed(v);
    if (norm) entries.push([k, norm]);
  }
  const stepSrc = normFeed(stepValue);
  if (stepSrc) {
    const exact = entries.find(([, v]) => v === stepSrc);
    if (exact) return exact[1];
  }
  if (!search && entries.length > 0) {
    const req = opt.endpoint.inputs.find((i) => i.required && entries.some(([k]) => k === i.name));
    if (req) return entries.find(([k]) => k === req.name)?.[1] ?? null;
    return entries[0][1];
  }
  return null;
}

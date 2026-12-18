import { describe, expect, it } from "vitest";
import { contextDevAdapter, queryWithCountry } from "../src/lib/server/multiProvider/adapters/contextdev";
import { capabilityById } from "../src/lib/multiProvider/catalog";
import type { AdapterContext } from "../src/lib/server/multiProvider/adapterTypes";
import { createMemoryRecorder } from "./helpers/multiProviderFakes";
import { firecrawlAdapter } from "../src/lib/server/multiProvider/adapters/firecrawl";
import { mapHttpError, runRecordedCall } from "../src/lib/server/multiProvider/httpCall";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

/** DT-20261216-contextdev-search-path: web search moves from POST /v1/web/search to POST /v1/search (index "web"); what the customer gets and what a call costs stay the same. */
const cap = capabilityById("contextdev.search")!;
const row = (n: number) => ({ url: `https://r${n}.example/`, title: `t${n}`, description: `d${n}`, published_at: null, entities: [] });

function harness(answer: (body: any, url: string) => { status?: number; json: unknown }, chainStrict = false) {
  const calls: Array<{ url: string; method: string; body: any }> = [];
  const reserved: number[] = [];
  const { recorder, rows } = createMemoryRecorder();
  const reserve = recorder.reserve.bind(recorder);
  recorder.reserve = async (r: any) => { reserved.push(r.estimatedUsd); return reserve(r); };
  const fetchFn = (async (url: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    calls.push({ url, method: String(init?.method), body });
    const a = answer(body, url);
    return new Response(JSON.stringify(a.json), { status: a.status ?? 200, headers: { "content-type": "application/json" } });
  }) as any;
  const ctx: AdapterContext = { apiKey: "K-123456789", fetchFn, recorder, jobId: "job_1", ...(chainStrict ? { chainStrict: true } : {}) } as AdapterContext;
  return { calls, reserved, rows, ctx };
}
/** a /v1/search answer with `n` hits; key_metadata.credits_consumed = 1 per 10 (the documented web-index price). */
const answerN = (n: number) => ({ results: Array.from({ length: n }, (_, i) => row(i)), next_cursor: null, key_metadata: { credits_consumed: Math.ceil(n / 10), credits_remaining: 900 }, request_id: "r" });

describe("contextdev web search on POST /v1/search", () => {
  it("sends the documented body to /v1/search: query, limit, index web, timeoutOpts. No numResults, no top-level country or excludeDomains", async () => {
    const h = harness(() => ({ json: answerN(10) }));
    await contextDevAdapter.run("discover.web_search", { query: "coffee roasters", limit: 10 }, h.ctx);
    expect(h.calls).toHaveLength(1);
    expect(`${h.calls[0].method} ${h.calls[0].url}`).toBe("POST https://api.context.dev/v1/search");
    expect(h.calls[0].body).toEqual({ query: "coffee roasters", limit: 10, index: { id: "web" }, timeoutOpts: { milliseconds: 20000, behavior: "fail" } });
  });

  it.each([[1, 10, 1], [10, 10, 1], [11, 20, 2], [20, 20, 2], [21, 30, 3], [30, 30, 3]])("limit %i is sent as %i; chain mode reserves and the call charges %i credit(s), exactly as before", async (asked, sent, blocks) => {
    const h = harness((b) => ({ json: answerN(b.limit) }), true);
    const r: any = await contextDevAdapter.run("discover.web_search", { query: "q", limit: asked }, h.ctx);
    expect(h.calls[0].body.limit).toBe(sent);
    expect(h.reserved).toEqual([Math.round((cap.costPerCallUsd ?? 0) * blocks * 1e6) / 1e6]);
    expect(r).toMatchObject({ ok: true, status: "success", units: sent, credits: blocks });
    expect(h.rows[0].costUsd).toBeCloseTo(blocks * (cap.costPerCallUsd ?? 0), 9);
  });

  it("outside chain mode the reservation is the single-call price, as before (the charge is still what the answer reports)", async () => {
    const h = harness((b) => ({ json: answerN(b.limit) }));
    const r: any = await contextDevAdapter.run("discover.web_search", { query: "q", limit: 30 }, h.ctx);
    expect(h.reserved).toEqual([Math.round((cap.costPerCallUsd ?? 0) * 1e6) / 1e6]);
    expect(r).toMatchObject({ ok: true, credits: 3 });
  });

  it("answers in the same shape: url, title, description only (extra provider fields are dropped); a row without a url is skipped; credits come from key_metadata", async () => {
    const h = harness(() => ({ json: { results: [row(1), { title: "no url" }, { url: "https://x.example/", title: 5, description: null, highlights: ["h"], entities: [{}] }], next_cursor: null, key_metadata: { credits_consumed: 1, credits_remaining: 9 } } }));
    const r: any = await contextDevAdapter.run("discover.web_search", { query: "q", limit: 10 }, h.ctx);
    expect(r.data).toEqual([{ url: "https://r1.example/", title: "t1", description: "d1" }, { url: "https://x.example/", title: "", description: "" }]);
    expect(r.credits).toBe(1);
  });

  it("an empty answer is empty and free; a missing key_metadata falls back to the documented price (1 per 10 returned)", async () => {
    const empty = harness(() => ({ json: { results: [], next_cursor: null, key_metadata: { credits_consumed: 0, credits_remaining: 9 } } }));
    expect(await contextDevAdapter.run("discover.web_search", { query: "q", limit: 10 }, empty.ctx)).toMatchObject({ ok: true, status: "empty", units: 0, costUsd: 0 });
    const nometa = harness(() => ({ json: { results: Array.from({ length: 12 }, (_, i) => row(i)), next_cursor: null } }));
    expect(await contextDevAdapter.run("discover.web_search", { query: "q", limit: 20 }, nometa.ctx)).toMatchObject({ ok: true, status: "success", credits: 2 });
  });

  it("an answer without a results list is a failed call (unexpected_shape), never an empty success", async () => {
    const h = harness(() => ({ json: { data: { web: [row(1)] } } }));
    expect(await contextDevAdapter.run("discover.web_search", { query: "q", limit: 10 }, h.ctx)).toMatchObject({ ok: false, status: "failed", errorCode: "unexpected_shape", costUsd: 0 });
  });

  it.each([[500, "server_error", true], [429, "rate_limited", true], [402, "insufficient_credits", true], [401, "auth_rejected", true], [400, "bad_request", false], [404, "server_error", true], [410, "server_error", true]])("a provider error %i is a failed call mapped to %s (retryable on another provider: %s), cost 0", async (status, code, retryable) => {
    const h = harness(() => ({ status, json: { message: "x", error_code: "X", request_id: "r" } }));
    const r: any = await contextDevAdapter.run("discover.web_search", { query: "q", limit: 10 }, h.ctx);
    expect(r).toMatchObject({ ok: false, status: "failed", errorCode: code, retryable, costUsd: 0 });
  });

  it("excludeDomains go inside index (max 100); the country is not a field but the region's name joins the query", async () => {
    const h = harness(() => ({ json: answerN(10) }));
    await contextDevAdapter.run("discover.web_search", { query: "dental clinic", limit: 10, country: "sa", excludeDomains: Array.from({ length: 120 }, (_, i) => `d${i}.com`) }, h.ctx);
    const b = h.calls[0].body;
    expect(b.index).toEqual({ id: "web", excludeDomains: Array.from({ length: 100 }, (_, i) => `d${i}.com`) });
    expect(b).not.toHaveProperty("country");
    expect(b).not.toHaveProperty("excludeDomains");
    expect(b).not.toHaveProperty("numResults");
    expect(b.query).toBe("dental clinic Saudi Arabia");
  });

  it("queryWithCountry: adds the English region name once, skips it when the query already names the country (English or Arabic), keeps 500 chars, ignores unknown codes", () => {
    expect(queryWithCountry("coffee roasters", "EG")).toBe("coffee roasters Egypt");
    expect(queryWithCountry("coffee roasters", "eg")).toBe("coffee roasters Egypt");
    expect(queryWithCountry("coffee roasters in egypt", "EG")).toBe("coffee roasters in egypt");
    expect(queryWithCountry("محامي في مصر", "EG")).toBe("محامي في مصر");
    expect(queryWithCountry("coffee", undefined)).toBe("coffee");
    expect(queryWithCountry("coffee", "")).toBe("coffee");
    expect(queryWithCountry("coffee", "ZZ")).toBe("coffee");
    expect(queryWithCountry("coffee", "XX")).toBe("coffee");
    expect(queryWithCountry("coffee", "1!")).toBe("coffee");
    const long = queryWithCountry("a".repeat(900), "EG");
    expect(long).toHaveLength(500);
    expect(long.endsWith(" Egypt")).toBe(true);
    expect(queryWithCountry("b".repeat(900), undefined)).toHaveLength(500);
  });

  it.each([
    // a country name inside another word is not "named": the region is added
    ["jobs in romania", "OM", "jobs in romania Oman"],
    ["jobs in nigeria", "NE", "jobs in nigeria Niger"],
    ["hotels in somalia", "ML", "hotels in somalia Mali"],
    ["مصرف الراجحي", "EG", "مصرف الراجحي Egypt"],
    ["مصرِف الراجحي", "EG", "مصرِف الراجحي Egypt"],
    ["woman dress shop", "OM", "woman dress shop Oman"],
    ["oman2 hotel", "OM", "oman2 hotel Oman"],
    // COUNTER-CASES: already named as a whole word (any case, any punctuation, English or Arabic): unchanged
    ["dental clinic Saudi Arabia", "SA", "dental clinic Saudi Arabia"],
    ["DENTAL CLINIC SAUDI ARABIA", "SA", "DENTAL CLINIC SAUDI ARABIA"],
    ["hotels (Oman), Muscat", "OM", "hotels (Oman), Muscat"],
    ["محامي في مصر، القاهرة", "EG", "محامي في مصر، القاهرة"],
    ["hotels Myanmar (Burma)", "MM", "hotels Myanmar (Burma)"],
    ["hotels Co\u0302te d’Ivoire", "CI", "hotels Co\u0302te d’Ivoire"],
    // only a two-letter code is a code: a full name is never cut to another country's code (Iraq is not IR, Iran)
    ["dental clinic", "Iraq", "dental clinic"],
    ["dental clinic", " iq ", "dental clinic Iraq"],
  ])("queryWithCountry matches whole words only: %s + %s", (query, country, expected) => {
    expect(queryWithCountry(query, country)).toBe(expected);
  });

  it("a country name past the 500 characters that are sent does not count as named", () => {
    const sent = queryWithCountry(`${"a".repeat(520)} Oman`, "OM");
    expect(sent).toHaveLength(500);
    expect(sent.endsWith(" Oman")).toBe(true);
  });

  it("COUNTER-CASE: map, scrape and people calls still use their own paths and bodies", async () => {
    const h = harness((_b, url) => ({ json: url.includes("/web/urls") ? { urls: [], key_metadata: { credits_consumed: 1, credits_remaining: 9 } } : { markdown: { requested: true, success: true, data: "x" }, url: "https://a.example/", key_metadata: { credits_consumed: 1, credits_remaining: 9 } } }));
    await contextDevAdapter.run("site.map", { url: "https://a.example/" }, h.ctx);
    await contextDevAdapter.run("page.read", { url: "https://a.example/" }, h.ctx);
    expect(h.calls.map((c) => `${c.method} ${c.url.split("?")[0]}`)).toEqual(["GET https://api.context.dev/v1/web/urls", "POST https://api.context.dev/v1/web/scrape"]);
    expect(h.calls[1].body).toMatchObject({ url: "https://a.example/", formats: { markdown: true } });
    expect(h.calls[1].body).not.toHaveProperty("index");
    expect(h.calls[1].body).not.toHaveProperty("limit");
  });
});

/**
 * DT-20261218-contextdev-r1 (PR-1): a 404 or 410 from a SEARCH endpoint means the endpoint is gone (a search has no page to miss). Without WEBSITE_NOT_FOUND it is a provider failure
 * (server_error, retryable, endpointGone) instead of not_found; with it, as for every non-search call, nothing changes. Money (reservation, charge, record) is identical either way.
 */
describe("a search endpoint that answers 404 or 410 is gone, not 'not found'", () => {
  const GONE = [404, 410] as const;
  it.each(GONE)("Context.dev search %i without WEBSITE_NOT_FOUND: server_error, retryable, endpointGone, free, one call", async (status) => {
    const h = harness(() => ({ status, json: { message: "Not Found", request_id: "r" } }));
    const r: any = await contextDevAdapter.run("discover.web_search", { query: "q", limit: 20 }, h.ctx);
    expect(r).toMatchObject({ ok: false, status: "failed", errorCode: "server_error", retryable: true, endpointGone: true, httpStatus: status, costUsd: 0, credits: 0 });
    expect(h.calls).toHaveLength(1);
    expect(h.rows).toHaveLength(1);
  });
  it.each(GONE)("Firecrawl search %i without WEBSITE_NOT_FOUND: the same", async (status) => {
    const h = harness(() => ({ status, json: { success: false, error: "Not Found" } }));
    const r: any = await firecrawlAdapter.run("discover.web_search", { query: "q", limit: 10 }, h.ctx);
    expect(r).toMatchObject({ ok: false, errorCode: "server_error", retryable: true, endpointGone: true, httpStatus: status, costUsd: 0 });
    expect(h.calls).toHaveLength(1);
  });
  it.each([[404, { error_code: "WEBSITE_NOT_FOUND" }], [410, { error_code: "WEBSITE_NOT_FOUND" }], [404, { code: "website_not_found" }], [500, { error_code: "WEBSITE_NOT_FOUND" }]])("COUNTER-CASE: search %i WITH WEBSITE_NOT_FOUND stays not_found, not retryable, no endpointGone", async (status, body) => {
    const h = harness(() => ({ status, json: body }));
    const r: any = await contextDevAdapter.run("discover.web_search", { query: "q", limit: 10 }, h.ctx);
    expect(r).toMatchObject({ ok: false, errorCode: "not_found", retryable: false });
    expect("endpointGone" in r).toBe(false);
  });
  it("COUNTER-CASE: a 404 with another provider code keeps that code (REQUEST_TIMEOUT is a timeout), and carries no endpointGone", async () => {
    const h = harness(() => ({ status: 404, json: { error_code: "REQUEST_TIMEOUT" } }));
    const r: any = await contextDevAdapter.run("discover.web_search", { query: "q", limit: 10 }, h.ctx);
    expect(r).toMatchObject({ errorCode: "timeout", retryable: true });
    expect("endpointGone" in r).toBe(false);
  });
  it("a gone search that reports credits is still charged exactly what it reports (the billing read is not touched)", async () => {
    const h = harness(() => ({ status: 404, json: { key_metadata: { credits_consumed: 2, credits_remaining: 9 } } }));
    const r: any = await contextDevAdapter.run("discover.web_search", { query: "q", limit: 10 }, h.ctx);
    expect(r).toMatchObject({ errorCode: "server_error", endpointGone: true, credits: 2 });
    expect(r.costUsd).toBeCloseTo(2 * 0.00254, 6);
  });
  it("COUNTER-CASE: map and scrape on Context.dev, 404 and 410, are still not_found and not retryable", async () => {
    for (const status of GONE) {
      for (const operation of ["site.map", "page.read", "page.read_structured"] as const) {
        const h = harness(() => ({ status, json: { message: "x" } }));
        const input = operation === "site.map" ? { url: "https://acme.example" } : operation === "page.read" ? { url: "https://acme.example/c" } : { url: "https://acme.example/c", prompt: "p", schema: {} };
        const r: any = await contextDevAdapter.run(operation, input as any, h.ctx);
        expect(r, `${operation} ${status}`).toMatchObject({ ok: false, errorCode: "not_found", retryable: false });
        expect("endpointGone" in r).toBe(false);
      }
    }
  });
  it("COUNTER-CASE: Firecrawl map and scrape, 404 and 410, are still not_found and not retryable", async () => {
    for (const status of GONE) {
      for (const operation of ["site.map", "page.read"] as const) {
        const h = harness(() => ({ status, json: { success: false, error: "x" } }));
        const r: any = await firecrawlAdapter.run(operation, { url: "https://acme.example" } as any, h.ctx);
        expect(r, `${operation} ${status}`).toMatchObject({ ok: false, errorCode: "not_found", retryable: false });
        expect("endpointGone" in r).toBe(false);
      }
    }
  });
  it("mapHttpError: the flag changes only a 404/410 without a provider code; everything else is identical with and without it", () => {
    const bodies = [null, {}, { error_code: "WEBSITE_NOT_FOUND" }, { code: "website_blocked" }, { error_code: "REQUEST_TIMEOUT" }, { error_code: "USAGE_EXCEEDED" }, { error_code: "X" }];
    for (const status of [0, 200, 400, 401, 402, 403, 404, 408, 409, 410, 422, 429, 500, 502, 503]) {
      for (const body of bodies) {
        const plain = mapHttpError(status, body);
        const flagged = mapHttpError(status, body, { endpointGone: true });
        const changes = (status === 404 || status === 410) && plain === "not_found" && !/WEBSITE_NOT_FOUND/i.test(JSON.stringify(body ?? {}));
        expect(flagged, `${status} ${JSON.stringify(body)}`).toBe(changes ? "server_error" : plain);
        expect(mapHttpError(status, body, { endpointGone: false })).toBe(plain);
      }
    }
    expect(mapHttpError(404, null)).toBe("not_found");
    expect(mapHttpError(410, null)).toBe("not_found");
  });
  it("MONEY: with and without the flag, every status gives the same reservation, the same recorded row and the same cost, credits and status; only errorCode, retryable and endpointGone may differ, and only on 404/410", async () => {
    const capability = capabilityById("contextdev.search")!;
    for (const chainStrict of [false, true]) {
      for (const credits of [undefined, 0, 1, 3]) {
        for (const status of [200, 400, 401, 402, 403, 404, 408, 410, 422, 429, 500, 503]) {
          const run = async (endpointGone: boolean) => {
            const h = harness(() => ({ status, json: { results: status === 200 ? [row(1)] : undefined, ...(credits === undefined ? {} : { key_metadata: { credits_consumed: credits } }) } }), chainStrict);
            const r: any = await runRecordedCall({ ctx: { ...h.ctx, now: () => 7 }, capability, reserveUsd: 0.01, request: { url: "https://api.context.dev/v1/search", method: "POST", headers: {}, body: { query: "q" } }, interpret: (a) => ({ status: "success", data: a.json, units: 1, credits: null }), endpointGone });
            return { r, reserved: h.reserved, rows: h.rows, calls: h.calls.length };
          };
          const [off, on] = [await run(false), await run(true)];
          const { errorCode: e1, retryable: t1, endpointGone: g1, ...rest1 } = off.r;
          const { errorCode: e2, retryable: t2, endpointGone: g2, ...rest2 } = on.r;
          const label = `${chainStrict} ${credits} ${status}`;
          expect(rest2, label).toEqual(rest1);
          expect(on.reserved, label).toEqual(off.reserved);
          expect(on.rows, label).toEqual(off.rows);
          expect(on.calls, label).toBe(1);
          expect(off.calls, label).toBe(1);
          if (status === 404 || status === 410) expect({ e2, t2, g2 }, label).toEqual({ e2: "server_error", t2: true, g2: true });
          else expect({ e2, t2, g2 }, label).toEqual({ e2: e1, t2: t1, g2: undefined });
          expect(g1, label).toBeUndefined();
        }
      }
    }
  });
  it("GUARD: only the two web-search calls set the flag; the shared call code names no provider", () => {
    const dir = join(process.cwd(), "src/lib/server/multiProvider");
    const setters = readdirSync(join(dir, "adapters")).filter((f) => f.endsWith(".ts")).filter((f) => /endpointGone: true/.test(readFileSync(join(dir, "adapters", f), "utf8")));
    expect(setters.sort()).toEqual(["contextdev.ts", "firecrawl.ts"]);
    for (const f of ["contextdev.ts", "firecrawl.ts"]) {
      const text = readFileSync(join(dir, "adapters", f), "utf8");
      expect(text.match(/endpointGone: true/g)).toHaveLength(1);
      expect(text.split("\n").find((l) => /endpointGone: true/.test(l))).toMatch(/\.search"\) as CapabilityDef/);
    }
    expect(readFileSync(join(dir, "httpCall.ts"), "utf8")).not.toMatch(/contextdev|firecrawl|treg/i);
    expect(readFileSync(join(dir, "adapterTypes.ts"), "utf8")).toMatch(/endpointGone\?: true/);
  });
});

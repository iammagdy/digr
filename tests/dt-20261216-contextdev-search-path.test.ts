import { describe, expect, it } from "vitest";
import { contextDevAdapter, queryWithCountry } from "../src/lib/server/multiProvider/adapters/contextdev";
import { capabilityById } from "../src/lib/multiProvider/catalog";
import type { AdapterContext } from "../src/lib/server/multiProvider/adapterTypes";
import { createMemoryRecorder } from "./helpers/multiProviderFakes";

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

  it.each([[500, "server_error", true], [429, "rate_limited", true], [402, "insufficient_credits", true], [401, "auth_rejected", true], [400, "bad_request", false], [404, "not_found", false], [410, "not_found", false]])("a provider error %i is a failed call mapped to %s (retryable on another provider: %s), cost 0", async (status, code, retryable) => {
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

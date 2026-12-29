/** DT-20261229-nightly-drift-names: a tool TREG publishes under another name is still looked at; our ids never change; an unread tool is never silent. Fakes only, no network. */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadTregPriceBaseline } from "../src/lib/treg/catalog";
import { main } from "../scripts/capabilities/sync-prices";
import { runProviderSync } from "../scripts/capabilities/sync-providers";

const date = "2026-12-29";
// the baseline loader applies the committed price corrections, so the fake tools are added to the real snapshot and the run is scoped to them
const real = JSON.parse(readFileSync(path.join(process.cwd(), "data/treg/treg_catalog_sellable.json"), "utf8")).endpoints as Tool[];

type Tool = Record<string, any>;
const tool = (id: string, over: Tool = {}): Tool => ({
  id, provider: id.split(".")[0], method: "GET", path: `/${id.split(".").at(-1)}`, kind: "direct", scope: "public", inputs: [], siblings: [],
  cost: { usd: 0.001, unit: "call", per: 1, type: "per_call" }, ...over,
});
/** TREG's answer for `ours`, published under `name`, with the stored price times `factor`. */
const theirs = (ours: Tool, name: string, factor = 1, over: Tool = {}): Tool => ({
  id: name, provider: ours.provider, method: ours.method, path: ours.path, input: {}, cost: { ...ours.cost, usd: ours.cost.usd * factor }, ...over,
});
const found = (endpoint: Tool) => ({ ok: true as const, status: 200, text: JSON.stringify({ endpoint }) });
const unknown = { ok: true as const, status: 404, text: '{"detail":{"error":"unknown endpoint x"}}' };

type Answers = Record<string, { ok: true; status: number; text: string }>;

async function run(tools: Tool[], answers: Answers, options: { apply?: boolean; declared?: Record<string, string>; entries?: Tool[] } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "drift-names-"));
  try {
    const priceFile = JSON.stringify({ revision: 1, entries: options.entries ?? [] });
    writeFileSync(path.join(dir, "treg_catalog_sellable.json"), JSON.stringify({ endpoints: [...real, ...tools] }));
    writeFileSync(path.join(dir, "treg_write_actions.json"), "[]");
    writeFileSync(path.join(dir, "price_sync.json"), priceFile);
    const out = path.join(dir, "report.md");
    const json = path.join(dir, "report.json");
    const asked: string[] = [];
    const argv = ["--dir", dir, "--date", date, "--scope", tools.map((t) => t.id).join(","), "--out", out, "--json", json, ...(options.apply ? ["--apply"] : [])];
    await main(argv, async (url) => {
      if (url.endsWith("/meta")) return { ok: true, status: 200, text: '{"treg_version":"test"}' };
      const name = decodeURIComponent(url.split("/").pop()!);
      asked.push(name);
      return answers[name] ?? unknown;
    }, options.declared ?? {});
    const text = readFileSync(out, "utf8");
    const decision = (id: string) => text.split("\n").find((line) => line.startsWith(`| ${id} |`))!.split("|").at(-2)!.trim();
    return { data: JSON.parse(readFileSync(json, "utf8")), text, asked, decision, unchanged: readFileSync(path.join(dir, "price_sync.json"), "utf8") === priceFile };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const marked = tool("vendor.x.search");

describe("a published name of the same tool counts as its answer", () => {
  it("MUST: `.x.` id at the same price is read and silent", async () => {
    const r = await run([marked], { "vendor.x.search": found(theirs(marked, "vendor.search")) });
    expect(r.decision("vendor.x.search")).toBe("same/same");
    expect(r.data.unverified).toEqual([]);
    expect(r.data.drift).toEqual([]);
    expect(r.data.price_rises).toEqual([]);
    expect(r.data.coverage).toEqual({ checked: 1, read: 1, published: 1, gone: 0, retired: [] });
  });

  it("MUST: `.x.` id 10% dearer is reported and --apply writes nothing", async () => {
    const r = await run([marked], { "vendor.x.search": found(theirs(marked, "vendor.search", 1.1)) }, { apply: true });
    expect(r.decision("vendor.x.search")).toBe("held/published_name");
    expect(r.data.price_rises).toEqual([{ id: "vendor.x.search", before: 0.001, observed: 0.0011 }]);
    expect(r.text).toContain("## Dearer than our stored price (report only)\n\n- vendor.x.search: 0.001 → 0.0011 (held/published_name).");
    expect(r.unchanged).toBe(true);
  });

  it.each([
    ["changed before", { now: { unit: "call", usd: 0.0012 } }],
    ["withdrawn before", { withdrawn: true }],
  ])("MUST: a tool %s is not written from a published name either", async (_case, state) => {
    const entries = [{ id: marked.id, was: { unit: "call", usd: 0.001 }, since: "2026-12-01", ...state }];
    const under = (name: string) => run([marked], { [marked.id]: found(theirs(marked, name, 1.1)) }, { apply: true, entries });
    const published = await under("vendor.search");
    expect(published.decision(marked.id)).toBe("held/published_name");
    expect(published.unchanged).toBe(true);
    expect((await under(marked.id)).unchanged).toBe(false);
  });

  it("MUST: `.x.` id 60% dearer is a cost_rise drift row under OUR id", async () => {
    const r = await run([marked], { "vendor.x.search": found(theirs(marked, "vendor.search", 1.6)) });
    expect(r.data.drift.map((row: Tool) => [row.id, row.reasons])).toEqual([["vendor.x.search", ["cost_rise"]]]);
  });

  it("MUST: a declared rename is read under the new name", async () => {
    const old = tool("oldco.lookup");
    const r = await run([old], { "oldco.lookup": found(theirs(old, "newco.lookup")) }, { declared: { "oldco.lookup": "newco.lookup" } });
    expect(r.decision("oldco.lookup")).toBe("same/same");
    expect(r.data.coverage.published).toBe(1);
  });

  it("MUST: «unknown endpoint» for our id falls back to the published name before saying gone", async () => {
    const r = await run([marked], { "vendor.search": found(theirs(marked, "vendor.search")) });
    expect(r.decision("vendor.x.search")).toBe("same/same");
    expect(r.data.coverage.gone).toBe(0);
    expect(r.asked).toEqual(["vendor.x.search", "vendor.search"]);
  });

  it("MUST: two of our ids that map to one published name are both compared", async () => {
    const plain = tool("vendor.search");
    const r = await run([marked, plain], {
      "vendor.x.search": found(theirs(marked, "vendor.search")),
      "vendor.search": found(theirs(plain, "vendor.search")),
    });
    expect([r.decision("vendor.search"), r.decision("vendor.x.search")]).toEqual(["same/same", "same/same"]);
  });
});

describe("another tool is never accepted and never counted as gone", () => {
  it("MUST: an unknown new name is reported for review", async () => {
    const old = tool("oldco.lookup");
    const r = await run([old], { "oldco.lookup": found(theirs(old, "newco.lookup", 9)) });
    expect(r.decision("oldco.lookup")).toBe("unverified/unverified");
    expect(r.data.renamed).toEqual([{ id: "oldco.lookup", to: "newco.lookup", why: "unknown_name" }]);
    expect(r.data.coverage.gone).toBe(0);
    expect(r.data.price_rises).toEqual([]);
    expect(r.text).toContain("- renamed: oldco.lookup -> newco.lookup, needs review (unknown_name).");
  });

  it.each([
    ["path", { path: "/other" }],
    ["method", { method: "POST" }],
    ["provider", { provider: "elsewhere" }],
  ])("MUST: a candidate name with a different %s is not the same tool", async (_field, over) => {
    const r = await run([marked], { "vendor.x.search": found(theirs(marked, "vendor.search", 9, over)) });
    expect(r.data.renamed).toEqual([{ id: "vendor.x.search", to: "vendor.search", why: "contract_differs" }]);
    expect(r.data.unverified).toEqual(["vendor.x.search"]);
    expect(r.data.price_rises).toEqual([]);
  });

  it("MUST: two live names for one id are ambiguous", async () => {
    const r = await run([marked], {
      "vendor.x.search": found(theirs(marked, "vendor.search")),
      "newco.search": found(theirs(marked, "newco.search")),
    }, { declared: { "vendor.x.search": "newco.search" } });
    expect(r.data.renamed).toEqual([{ id: "vendor.x.search", to: "newco.search | vendor.search", why: "ambiguous" }]);
  });
});

describe("controls: outages, units and coverage", () => {
  it("every id unknown under every name, in a mass, is unhealthy and not gone", async () => {
    const tools = Array.from({ length: 8 }, (_, i) => tool(`vendor.x.t${i}`));
    const r = await run(tools, {});
    expect(r.data.healthy).toBe(false);
    expect(r.data.states).toEqual({ unverified: 8 });
    expect(r.data.unverified).toHaveLength(8);
  });

  it("one id unknown under every name is gone", async () => {
    const tools = [marked, ...Array.from({ length: 6 }, (_, i) => tool(`vendor.t${i}`))];
    const r = await run(tools, Object.fromEntries(tools.slice(1).map((t) => [t.id, found(theirs(t, t.id))])));
    expect(r.decision("vendor.x.search")).toBe("gone/withdrawn");
  });

  it("MUST: unknown under our id and unread under the published name is unread, never gone", async () => {
    const tools = [marked, ...Array.from({ length: 6 }, (_, i) => tool(`vendor.t${i}`))];
    const answers = Object.fromEntries(tools.slice(1).map((t) => [t.id, found(theirs(t, t.id))]));
    const r = await run(tools, { ...answers, "vendor.search": { ok: true, status: 503, text: "{}" } }, { apply: true });
    expect(r.decision("vendor.x.search")).toBe("unverified/unverified");
    expect(r.data.coverage.gone).toBe(0);
    expect(r.unchanged).toBe(true);
  });

  it("a 503 is unread: no second name is tried", async () => {
    const r = await run([marked], { "vendor.x.search": { ok: true, status: 503, text: "{}" } });
    expect(r.asked).toEqual(["vendor.x.search"]);
    expect(r.data.unverified).toEqual(["vendor.x.search"]);
    expect(r.data.healthy).toBe(false);
  });

  it("MUST: a per-second price under a published name is never compared as per-call", async () => {
    const r = await run([marked], { "vendor.x.search": found(theirs(marked, "vendor.search", 1, { cost: { ...marked.cost, unit: "second", usd: 0.5 } })) });
    expect(r.decision("vendor.x.search")).toBe("held/billing_unit_changed");
    expect(r.unchanged).toBe(true);
  });

  it("MUST: a report-only tool that was not read is still counted and listed", async () => {
    const routed = tool("vendor.routed", { kind: "routed" });
    const r = await run([routed, tool("vendor.t0")], { "vendor.routed": { ok: true, status: 500, text: "{}" }, "vendor.t0": found(theirs(tool("vendor.t0"), "vendor.t0")) });
    expect(r.data.unverified).toEqual(["vendor.routed"]);
    expect(r.text).toContain("Coverage: checked 2, read 1 (0 under a published name), unknown to TREG 0, NOT READ 1.");
  });

  it("MUST: a live answer marked retired is listed by name", async () => {
    const tools = [tool("vendor.t0"), tool("vendor.t1")];
    const r = await run(tools, { "vendor.t0": found(theirs(tools[0], "vendor.t0", 1, { status: "retired" })), "vendor.t1": found(theirs(tools[1], "vendor.t1")) });
    expect(r.data.coverage.retired).toEqual(["vendor.t0"]);
    expect(r.text).toContain("Read, but marked retired by TREG: 1: vendor.t0.");
  });

  it("an answer under our own id is applied as before", async () => {
    const own = tool("vendor.t0", { path: "/old" });
    const r = await run([own], { "vendor.t0": found(theirs(own, "vendor.t0", 1.1, { path: "/new" })) }, { apply: true });
    expect(r.decision("vendor.t0")).toBe("applied/apply");
    expect(r.unchanged).toBe(false);
    expect(r.text).toContain("Read under our own id, but TREG shows another path than ours: 1.");
  });
});

describe("the shipped rename list", () => {
  it("MUST: every left side is one of our ids and no right side is", () => {
    const names: Record<string, string> = JSON.parse(readFileSync(path.join(process.cwd(), "data/treg/published_names.json"), "utf8")).names;
    const ours = loadTregPriceBaseline({ dir: path.join(process.cwd(), "data/treg") }).byId;
    expect(names["branddev.brand.retrieve"]).toBe("contextdev.brand.retrieve");
    expect(Object.keys(names).filter((id) => !ours.has(id))).toEqual([]);
    expect(Object.values(names).filter((name) => ours.has(name))).toEqual([]);
  });
});

describe("provider drift run", () => {
  const snapshot = [tool("vendor.x.search"), tool("vendor.x.other")];
  const registry: any = { _about: "t", version: 1, catalog_source: "t", sources: {}, counts: {}, thresholds: {}, advertised_only: [], capabilities: snapshot.map((t) => ({ id: t.id, provider: "treg", capability: "companies.search", verification: { level: "documented", evidence: [], notes: [] } })) };

  it("MUST: reads the published name, and names an unknown one instead of dropping it", async () => {
    const answers: Answers = { "vendor.x.search": found(theirs(snapshot[0], "vendor.search")), "vendor.x.other": found(theirs(snapshot[1], "newco.other")) };
    const report = await runProviderSync({
      registry, snapshot, writeIds: new Set(), baseline: null, date,
      fetchText: async (url) => answers[decodeURIComponent(url.split("/").pop()!)] ?? (url.endsWith("/meta") ? { ok: true, status: 200, text: "{}" } : { ok: false, error: "not faked" }),
    });
    expect(report.treg.live).toBe(1);
    expect(report.treg.gone).toEqual([]);
    expect(report.treg.failed).toEqual([{ id: "vendor.x.other", why: "renamed: vendor.x.other -> newco.other, needs review (the answer is for another id: unknown_name)" }]);
  });
});

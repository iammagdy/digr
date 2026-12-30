/**
 * DT-20261230-linkedin-record-shape: the agent's page loop (collect_pages) keeps the one record of a record tool, and nothing else changes for the others. 0 USD: the real gateway
 * and reader over memory, every TREG answer is a fake.
 */
import { describe, expect, it, vi } from "vitest";
import { makeHarness, tregResult } from "./helpers/agentHarness";
import { buildTools } from "../agent/src/tools";

vi.stubGlobal("fetch", () => { throw new Error("a real network call was attempted"); });

async function collect(endpointId: string, params: Record<string, unknown>, body: unknown) {
  const h = makeHarness({ phase: "execution", budgetUsd: 1, responses: [tregResult(body, 0.001)] });
  const tools = Object.fromEntries(buildTools(h.ctx).map((t) => [t.name, t]));
  const result: any = await tools.collect_pages.handler({ endpoint_id: endpointId, params, cursor_param: "cursor", target_rows: 10 });
  const rows = result.output_id ? (JSON.parse((await h.store.getFile(h.mission.id, `out/${result.output_id}.json`))!) as unknown[]) : [];
  return { result, rows };
}
const locations = [0, 1, 2].map((i) => ({ city: `city ${i}`, country: "EG", line1: `street ${i}` }));

describe("collect_pages and a declared record", () => {
  it("a nested record is one row", async () => {
    const element = { id: "c1", name: "Acme", website: "https://acme.example", locations };
    const { rows } = await collect("harvestapi.linkedin.company.profile", { url: "https://www.linkedin.com/company/acme" }, { element });
    expect(rows).toEqual([element]);
  });

  it("a record that is the whole answer is one row", async () => {
    const body = { url: "https://www.linkedin.com/posts/p1", name: "Post", headline: "h", comments: [{ text: "a" }] };
    const { rows } = await collect("scrapecreators.x.v1-linkedin-post", { url: body.url }, body);
    expect(rows).toEqual([body]);
  });

  it("an error answer on a record tool gives no row", async () => {
    const { result, rows } = await collect("harvestapi.linkedin.company.profile", { url: "https://www.linkedin.com/company/acme" }, { element: { id: "c1", name: "Acme", website: "w", success: false } });
    expect(rows).toEqual([]);
    expect(result.ok).toBe(false);
  });

  it("another tool: a list is its rows, and an object with no list is still nothing", async () => {
    const url = "https://www.instagram.com/p/abc/";
    const comments = [{ id: "k1", text: "a" }, { id: "k2", text: "b" }, { id: "k3", text: "c" }];
    expect((await collect("anyapi.instagram.post.comments", { url }, { output: { data: { comments } } })).rows).toEqual(comments);
    expect((await collect("anyapi.instagram.post.comments", { url }, { output: { data: { id: "p1", owner: "o", text: "t" } } })).rows).toEqual([]);
  });
});

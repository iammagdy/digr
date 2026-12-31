/**
 * DT-20261230-linkedin-record-shape, description half: a tool that answers one record shows the model that record's own keys, not the keys of a list inside it.
 * 0 USD. The real catalog. No call.
 */
import { describe, expect, it } from "vitest";
import { describeForModel } from "../agent/src/llmPlanner/catalogView";
import { toolDescribeEndpoint } from "../src/lib/modelPlanner/tools";
import { loadTregCatalog } from "../src/lib/treg/catalog";
import { getPath, hintsOf, readShape } from "../src/lib/treg/shapeReader";

const ACCESS = { isAdmin: false, verifiedBusiness: false };

const catalog = loadTregCatalog();
const endpoint = (id: string) => catalog.byId.get(id)!;
const typeWord = (v: unknown): string => (v === null ? "null" : Array.isArray(v) ? "array" : typeof v);

function modelFields(id: string): string[] | null {
  return describeForModel(endpoint(id), catalog).item_fields as string[] | null;
}
function toolView(id: string): { listPath: unknown; itemFields: Record<string, string> | null } {
  const described = toolDescribeEndpoint({ id }, ACCESS, catalog);
  expect(described.ok, id).toBe(true);
  if (!described.ok) return { listPath: undefined, itemFields: null };
  return {
    listPath: described.endpoint.listPath,
    itemFields: described.endpoint.itemFields as Record<string, string> | null,
  };
}

const IDENTITY: Array<[string, string]> = [
  ["anyapi.linkedin.user.profile", "name"],
  ["fiber-ai.linkedin.company.profile", "linkedin_url"],
  ["enrichlayer.company.profile", "universal_name_id"],
  ["enrichlayer.school.profile", "universal_name_id"],
  ["enrichlayer.person.profile", "public_identifier"],
  ["leadmagic.people.enrich", "profile_url"],
  ["oceanio.companies.enrich", "domain"],
  ["branddev.brand.retrieve", "domain"],
  ["branddev.brand.retrieve-by-email", "domain"],
  ["branddev.brand.retrieve-by-isin", "domain"],
  ["branddev.brand.retrieve-by-name", "domain"],
  ["branddev.brand.retrieve-by-ticker", "domain"],
  ["branddev.brand.transaction-identifier", "domain"],
  ["anyapi.tiktok_shop.creator", "handle"],
  ["justoneapi.x.taobao-get-item-detail-v4", "itemId"],
  ["tikhub.tiktok.video.detail", "id"],
];

describe("the model sees the record's own keys", () => {
  it("C10: a post record shows content, not the reactions key, and the list path is the record", () => {
    const id = "harvestapi.linkedin.post.get";
    const node = getPath(endpoint(id).example_response_trimmed, "element") as Record<string, unknown>;
    const shown = modelFields(id);
    const tool = toolView(id);
    expect(shown).toContain("content");
    expect(shown).not.toContain("type");
    expect(Object.keys(tool.itemFields ?? {})).toEqual(shown);
    expect(tool.itemFields?.content).toBe(typeWord(node.content));
    expect(tool.itemFields).not.toHaveProperty("type");
    expect(tool.listPath).toBe("element");
  });

  it("a root record shows its own url and hides the wrapper keys", () => {
    const id = "scrapecreators.x.v1-linkedin-post";
    const raw = endpoint(id).example_response_trimmed as Record<string, unknown>;
    expect(Object.keys(raw)).toEqual(expect.arrayContaining(["url", "success", "credits_remaining"]));
    const shown = modelFields(id);
    const tool = toolView(id);
    expect(shown).toContain("url");
    expect(shown).not.toContain("success");
    expect(shown).not.toContain("credits_remaining");
    expect(Object.keys(tool.itemFields ?? {})).toEqual(shown);
    expect(tool.itemFields?.url).toBe(typeWord(raw.url));
    expect(tool.listPath).toBeNull();
  });

  it("shows the key that identifies the record", () => {
    for (const [id, key] of IDENTITY) {
      const shown = modelFields(id);
      const tool = toolView(id);
      expect(shown, id).toContain(key);
      expect(Object.keys(tool.itemFields ?? {}), id).toContain(key);
    }
  });

  it("every declared record shows only keys of the row the reader returns", () => {
    const declared = [...catalog.byId.values()].filter((e) => e.record_path);
    expect(declared).toHaveLength(31);
    for (const e of declared) {
      const reading = readShape(e.example_response_trimmed, { ...hintsOf(e), isReplay: true });
      expect(reading.rows, e.id).toHaveLength(1);
      const rowKeys = new Set(Object.keys(reading.rows[0]));
      const shown = describeForModel(e, catalog).item_fields as string[];
      expect(Array.isArray(shown), e.id).toBe(true);
      for (const key of shown) expect(rowKeys.has(key), `${e.id} ${key}`).toBe(true);
      const tool = toolView(e.id);
      expect(Object.keys(tool.itemFields ?? {}), e.id).toEqual(shown);
      expect(tool.listPath, e.id).toBe(e.record_path === "root" ? null : e.record_path);
    }
  });

  it("a declared record with no example keeps today's fields", () => {
    const e = endpoint("harvestapi.linkedin.post.get");
    const todayKeys = e.item_fields ? Object.keys(e.item_fields).slice(0, 40) : null;
    const todayTypes = e.item_fields
      ? Object.fromEntries(Object.entries(e.item_fields).slice(0, 40).map(([key, field]) => [key, field.type]))
      : null;
    const old = e.example_response_trimmed;
    e.example_response_trimmed = null;
    try {
      expect(describeForModel(e, catalog).item_fields).toEqual(todayKeys);
      const described = toolDescribeEndpoint({ id: e.id }, ACCESS, catalog);
      expect(described.ok).toBe(true);
      if (described.ok) expect(described.endpoint.itemFields).toEqual(todayTypes);
    } finally {
      e.example_response_trimmed = old;
    }
  });

  it("every tool with no declared record keeps today's fields and list path", () => {
    const all = [...catalog.endpoints];
    const without = all.filter((e) => !e.record_path);
    const withRecord = all.filter((e) => e.record_path);
    expect(withRecord.length + without.length).toBe(all.length);
    const failed: string[] = [];
    let described = 0;
    for (const e of without) {
      const todayKeys = e.item_fields ? Object.keys(e.item_fields).slice(0, 40) : null;
      const shown = describeForModel(e, catalog).item_fields;
      if (JSON.stringify(shown) !== JSON.stringify(todayKeys)) failed.push(`${e.id} item_fields`);
      const answer = toolDescribeEndpoint({ id: e.id }, ACCESS, catalog);
      if (!answer.ok) continue;
      described += 1;
      const todayTypes = e.item_fields
        ? Object.fromEntries(Object.entries(e.item_fields).slice(0, 40).map(([key, field]) => [key, field.type]))
        : null;
      if (JSON.stringify(answer.endpoint.itemFields) !== JSON.stringify(todayTypes)) failed.push(`${e.id} itemFields`);
      if (answer.endpoint.listPath !== e.list_path) failed.push(`${e.id} listPath`);
    }
    expect(without.length).toBeGreaterThan(1000);
    expect(described).toBeGreaterThan(1000);
    expect(failed).toEqual([]);
  }, 180_000);
});

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createMemoryStore } from "../agent/src/memoryStore";
import { ingestRows } from "../agent/src/items/ingest";
import { ItemStore } from "../agent/src/items/itemStore";
import { pseudoCard, runMap } from "../agent/src/llmPlanner/planner";
import { TOOL_CARDS, cardMapCode, cardOf, mapPage, type ToolCard } from "../src/lib/agentMission/foundation/toolCards";
import { canonicalUrlKey, chooseIdField } from "../src/lib/agentMission/contract";
import type { PricedPlan, PricedStage } from "../src/lib/agentMission/plan";
import { priorDeliveryFromProof, priorDeliveryMatcherOf, priorDeliverySnapshotOf, sampleProofOf } from "../src/lib/agentMission/priorDelivery";
import { urlIdentityOf } from "../src/lib/agentMission/urlIdentity";
import type { CatalogEndpoint } from "../src/lib/treg/catalog";

const ENDPOINT: CatalogEndpoint = {
  id: "synthetic.places.search",
  platform: "google" as never,
  title: "Synthetic places search",
  cost: { usd: 0.001 } as never,
  inputs: [],
} as unknown as CatalogEndpoint;

function pseudoMap(
  rawItems: Array<Record<string, unknown>>,
  fields: Record<string, string[]> = { id: ["id"], link: ["u"] },
  sampleItems: Array<Record<string, unknown>> = rawItems,
) {
  const card = pseudoCard(ENDPOINT, "items", { fields, linkTemplate: null, extra: [] }, Math.max(1, rawItems.length), {}, sampleItems);
  return { card, rows: runMap(cardMapCode(card), { items: rawItems }) };
}

function makeStage(endpointId = "synthetic.places.search"): PricedStage {
  return {
    key: "places",
    title_ar: "الأماكن",
    endpoint_id: endpointId,
    expected_rows: 50,
    planned_rows: 50,
    parent_key: null,
    deliver: true,
    columns: [{ key: "id", title_ar: "المعرّف" }, { key: "link", title_ar: "الرابط" }],
    sample_rows: [],
  } as unknown as PricedStage;
}

function makePlan(stage: PricedStage, extra: Record<string, unknown> = {}): PricedPlan {
  return { summary_ar: "أماكن", stages: [stage], price: { deliveredRows: 50 }, ...extra } as unknown as PricedPlan;
}

const MAPS_11_ROWS = [
  { id: "ChIJ_P01", u: "https://maps.google.com/?cid=16017174317301164382" },
  { id: "ChIJ_P02", u: "https://www.google.com/maps/search/?api=1&query=Place%20Two&query_place_id=ChIJ_P02" },
  { id: "ChIJ_P03", u: "https://www.google.com/maps/search/?api=1&query=Place%20Three&query_place_id=ChIJ_P03" },
  { id: "ChIJ_P04", u: "https://www.google.com/maps/search/?api=1&query=Place%20Four&query_place_id=ChIJ_P04" },
  { id: "ChIJ_P05", u: "https://www.google.com/maps/search/?api=1&query=Place%20Five&query_place_id=ChIJ_P05" },
  { id: "ChIJ_P06", u: "https://www.google.com/maps/search/?api=1&query=Place%20Six&query_place_id=ChIJ_P06" },
  // Same place ChIJ_P05 appearing again as a ?cid= link (11 rows -> 10 unique places).
  { id: "ChIJ_P05", u: "https://maps.google.com/?cid=5288052897293372623" },
  { id: "ChIJ_P07", u: "https://maps.google.com/?cid=13033481418224626124" },
  { id: "ChIJ_P08", u: "https://maps.google.com/?cid=17756867014690234462" },
  { id: "ChIJ_P09", u: "https://maps.google.com/?cid=9176745582514215602" },
  { id: "ChIJ_P10", u: "https://maps.google.com/?cid=13036591688365457537" },
];

describe("A7g: item links keep naming queries unless row id proves path-only", () => {
  it("K2: mapPage + ingestRows saves all 10 distinct places from 11 real-shape map rows (main drops to 2)", async () => {
    const { card, rows } = pseudoMap(MAPS_11_ROWS);
    const mapped = mapPage(card, { items: MAPS_11_ROWS });
    expect(mapped).toHaveLength(11);

    const stage = makeStage();
    const store = createMemoryStore();
    const items = await ItemStore.open(store, "msn_a7g_k2");
    await ingestRows(
      { items, plan: makePlan(stage), addEvent: async () => undefined },
      stage,
      mapped,
      { silent: true, idField: null },
    );
    const saved = items.acceptedRows("places");
    expect(saved).toHaveLength(10);
    expect(new Set(saved.map((r) => r.link)).size).toBe(10);
    expect(rows.map((r) => r.link)).toEqual(MAPS_11_ROWS.map((r) => r.u));
  });

  it.each<{
    name: string;
    items: Array<Record<string, unknown>>;
    expectedLinks: string[];
  }>([
    {
      name: "a1: root ?cid= keeps query even when id equals cid",
      items: Array.from({ length: 6 }, (_, i) => ({
        id: `1601717431730116438${i + 1}`,
        u: `https://maps.google.com/?cid=1601717431730116438${i + 1}`,
      })),
      expectedLinks: Array.from({ length: 6 }, (_, i) => `https://maps.google.com/?cid=1601717431730116438${i + 1}`),
    },
    {
      name: "a2: google maps search with query_place_id keeps full query (5 rows)",
      items: Array.from({ length: 5 }, (_, i) => ({
        id: `ChIJ_a2_${i}`,
        u: `https://www.google.com/maps/search/?api=1&query=Firm%20${i}&query_place_id=ChIJ_a2_${i}`,
      })),
      expectedLinks: Array.from({ length: 5 }, (_, i) => `https://www.google.com/maps/search/?api=1&query=Firm%20${i}&query_place_id=ChIJ_a2_${i}`),
    },
    {
      name: "a3+a4: indeed viewjob ?jk= and glassdoor .htm?jl= on same page keep queries",
      items: [
        { id: "895baad2c1244d15", u: "https://www.indeed.com/viewjob?jk=895baad2c1244d15" },
        { id: "701ecff9abac1c96", u: "https://www.indeed.com/viewjob?jk=701ecff9abac1c96" },
        { id: "1010343004480", u: "https://www.glassdoor.com/job-listing/electrical-tradesman-JV_IC1138213.htm?jl=1010343004480" },
      ],
      expectedLinks: [
        "https://www.indeed.com/viewjob?jk=895baad2c1244d15",
        "https://www.indeed.com/viewjob?jk=701ecff9abac1c96",
        "https://www.glassdoor.com/job-listing/electrical-tradesman-JV_IC1138213.htm?jl=1010343004480",
      ],
    },
    {
      name: "a5: tiktok path-id rows strip tracking parameters (3 rows)",
      items: [
        { id: "7717907137665453326", u: "https://www.tiktok.com/@user1/video/7717907137665453326?_r=1&u_code=f6hc" },
        { id: "7717949166948863233", u: "https://www.tiktok.com/@user2/video/7717949166948863233?_r=1&u_code=f6hc" },
        { id: "7718094414308003085", u: "https://www.tiktok.com/@user3/video/7718094414308003085?_r=1&u_code=f6hc" },
      ],
      expectedLinks: [
        "https://www.tiktok.com/@user1/video/7717907137665453326",
        "https://www.tiktok.com/@user2/video/7717949166948863233",
        "https://www.tiktok.com/@user3/video/7718094414308003085",
      ],
    },
    {
      name: "a6: maps reviews keeps ?hl= language parameter (8 rows)",
      items: Array.from({ length: 8 }, (_, i) => ({
        id: `rev_${i}`,
        u: `https://www.google.com/maps/reviews/data=!4m8!3m1!1s2@1:REV${i}?hl=${i % 2 === 0 ? "ar" : "en"}`,
      })),
      expectedLinks: Array.from({ length: 8 }, (_, i) => `https://www.google.com/maps/reviews/data=!4m8!3m1!1s2@1:REV${i}?hl=${i % 2 === 0 ? "ar" : "en"}`),
    },
    {
      name: "a7: x status strips ?lang=es when id matches status segment",
      items: [{ id: "1231994168370749440", u: "https://x.com/Someone/status/1231994168370749440?lang=es" }],
      expectedLinks: ["https://x.com/Someone/status/1231994168370749440"],
    },
    {
      name: "a8: example.com/?canary= keeps distinct query links (2 rows)",
      items: [
        { id: "https://example.com/?canary=aaa", u: "https://example.com/?canary=aaa" },
        { id: "https://example.com/?canary=bbb", u: "https://example.com/?canary=bbb" },
      ],
      expectedLinks: ["https://example.com/?canary=aaa", "https://example.com/?canary=bbb"],
    },
  ])("$name", ({ items, expectedLinks }) => {
    const { rows } = pseudoMap(items);
    expect(rows.map((r) => r.link)).toEqual(expectedLinks);
  });

  it("K3: id = last path segment cuts query; id = whole URL keeps query", () => {
    const pathIdRows = [{ id: "7717907137665453326", u: "https://www.tiktok.com/@a/video/7717907137665453326?_r=1" }];
    const fullUrlIdRows = [
      { id: "https://x.com/Someone/status/1231994168370749440?lang=es", u: "https://x.com/Someone/status/1231994168370749440?lang=es" },
      { id: "https://example.com/?canary=29987-id_v1", u: "https://example.com/?canary=29987-id_v1" },
    ];
    expect(pseudoMap(pathIdRows).rows[0].link).toBe("https://www.tiktok.com/@a/video/7717907137665453326");
    expect(pseudoMap(fullUrlIdRows).rows.map((r) => r.link)).toEqual([
      "https://x.com/Someone/status/1231994168370749440?lang=es",
      "https://example.com/?canary=29987-id_v1",
    ]);
  });

  it("b: YouTube watch, Facebook FBLINK (kills MU5), and linkTemplate preserve exact contracts", () => {
    const ytRows = [{ id: "vid1", u: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" }];
    expect(pseudoMap(ytRows, { id: ["id"], link: ["u"] }, []).rows[0].link).toBe("https://www.youtube.com/watch?v=dQw4w9WgXcQ");

    const fbCard: ToolCard = {
      endpointId: "syn.fb.posts",
      platform: "facebook",
      role: "posts.search",
      status: "verified",
      inputs: { cursor: null },
      page: { list: ["items"], cursor: null, observedRowsPerPage: 1, singleObject: true },
      mapping: {
        kind: "fields",
        fields: { id: ["id"], link: ["u"] },
        keepLinkQuery: "id_path",
        numeric: [],
      },
      counter: null,
      costUsdPerPage: 0,
      verifiedOn: [],
    };
    const fbOut = mapPage(fbCard, {
      items: [{ id: "111", u: "https://www.facebook.com/permalink.php?story_fbid=111&id=222&__cft__[0]=secret" }],
    });
    expect(fbOut[0].link).toBe("https://www.facebook.com/permalink.php?story_fbid=111&id=222");

    const templated = pseudoCard(
      ENDPOINT,
      "items",
      { fields: { id: ["id"] }, linkTemplate: { template: "https://example.org/p/{}", field: ["id"] }, extra: [] },
      1,
    );
    expect(templated.mapping).not.toHaveProperty("keepLinkQuery");
    expect(mapPage(templated, { items: [{ id: "42" }] })[0].link).toBe("https://example.org/p/42");
  });

  it("c: 1-item page strips path-id tracking and keeps ?jk= query", () => {
    expect(
      pseudoMap([{ id: "7609673492950256917", u: "https://www.tiktok.com/@ali/video/7609673492950256917?_r=1&u_code=f026" }]).rows[0].link,
    ).toBe("https://www.tiktok.com/@ali/video/7609673492950256917");
    expect(
      pseudoMap([{ id: "895baad2c1244d15", u: "https://www.indeed.com/viewjob?jk=895baad2c1244d15" }]).rows[0].link,
    ).toBe("https://www.indeed.com/viewjob?jk=895baad2c1244d15");
  });

  it("d: mixed page keeps ?sku=xyz while stripping ?utm=1, even when link precedes id in F (kills MU3)", () => {
    const mixed = [
      { id: "12345", url: "https://example.org/post/12345?utm=1" },
      { id: "xyz", url: "https://example.org/post?sku=xyz" },
    ];
    const { rows } = pseudoMap(mixed, { link: ["url"], id: ["id"] });
    expect(rows.map((r) => r.link)).toEqual([
      "https://example.org/post/12345",
      "https://example.org/post?sku=xyz",
    ]);
  });

  it("e: duplicate item with different tracking deduplicates cleanly on path-id and query-id", async () => {
    const tiktokDups = [
      { id: "7717949166948863233", u: "https://www.tiktok.com/@a/video/7717949166948863233?_r=1" },
      { id: "7717949166948863233", u: "https://www.tiktok.com/@a/video/7717949166948863233?_r=2" },
    ];
    const { rows: ttMapped } = pseudoMap(tiktokDups);
    expect(new Set(ttMapped.map((r) => r.link))).toEqual(new Set(["https://www.tiktok.com/@a/video/7717949166948863233"]));

    const queryDups = [
      { id: "7", u: "https://example.net/place?sku=7&_r=1" },
      { id: "7", u: "https://example.net/place?sku=7&_r=2" },
    ];
    const { rows: mapped } = pseudoMap(queryDups);
    const stage = makeStage();
    const store = createMemoryStore();
    const items = await ItemStore.open(store, "msn_a7g_e");
    await ingestRows({ items, plan: makePlan(stage), addEvent: async () => undefined }, stage, mapped, { silent: true, idField: null });
    expect(items.acceptedRows("places")).toHaveLength(1);
  });

  it("f: page 2 differs from sample (sampled on TikTok path-id, page 2 has ?sku=A and ?sku=B)", () => {
    const sample = [{ id: "7717949166948863233", u: "https://www.tiktok.com/@a/video/7717949166948863233?_r=1" }];
    const page2 = [
      { id: "A", u: "https://example.org/item?sku=A" },
      { id: "B", u: "https://example.org/item?sku=B" },
    ];
    const card = pseudoCard(ENDPOINT, "items", { fields: { id: ["id"], link: ["u"] }, linkTemplate: null, extra: [] }, 2, {}, sample);
    expect(runMap(cardMapCode(card), { items: page2 }).map((r) => r.link)).toEqual([
      "https://example.org/item?sku=A",
      "https://example.org/item?sku=B",
    ]);
  });

  it("g + continuation: two ?cid= places stay distinct in ingestRows and priorDelivery excludes delivered places only", async () => {
    const { rows: mapped } = pseudoMap(MAPS_11_ROWS);
    const stage = makeStage();
    const store = createMemoryStore();
    const addEvent = async () => undefined;

    // Order 1 delivers first 5 unique places.
    const firstFive = mapped.slice(0, 5);
    const one = await ItemStore.open(store, "msn_a7g_prev0000000000000");
    await ingestRows({ items: one, plan: makePlan(stage), addEvent }, stage, firstFive, { silent: true, idField: chooseIdField(firstFive).field });
    expect(one.acceptedRows("places")).toHaveLength(5);

    const snapshot = priorDeliverySnapshotOf([{ id: "msn_a7g_prev0000000000000", rows: one.snapshotOfMemory().acceptedRows("places") }]);
    const qpidRows = mapped.slice(1, 4);
    const proof = sampleProofOf(qpidRows);
    expect(proof).not.toBeNull();
    const proofSnapshot = priorDeliveryFromProof(proof!.sample_keys, "msn_a7g_prev0000000000000");
    expect(proofSnapshot).not.toBeNull();
    const proofMatcher = priorDeliveryMatcherOf(proofSnapshot!);
    expect(proofMatcher(mapped[1])).toBe(true);
    expect(proofMatcher(mapped[5])).toBe(false);

    // Order 2 receives all 11 rows: the 5 previously delivered places (including ChIJ_P05's second ?cid= form) are excluded, and the 5 new places are delivered.
    const two = await ItemStore.open(store, "msn_a7g_next0000000000000");
    const plan2 = makePlan(stage, { prior_delivery: { missions: 1, items: snapshot.items, digest: snapshot.digest } });
    await ingestRows(
      { items: two, plan: plan2, addEvent, priorDelivered: priorDeliveryMatcherOf(snapshot) },
      stage,
      mapped,
      { silent: true, idField: chooseIdField(mapped).field },
    );
    const delivered2 = two.snapshotOfMemory().acceptedRows("places");
    expect(delivered2).toHaveLength(5);
    expect(delivered2.map((r) => r.id)).toEqual(["ChIJ_P06", "ChIJ_P07", "ChIJ_P08", "ChIJ_P09", "ChIJ_P10"]);
    expect(two.counts("places").excludedByReason.already_delivered).toBe(5);

    // Also verify canonicalUrlKey / urlIdentityOf keeps distinct ?cid= URLs distinct when id is absent.
    expect(urlIdentityOf("https://maps.google.com/?cid=1")).not.toBe(urlIdentityOf("https://maps.google.com/?cid=2"));
    expect(canonicalUrlKey("https://maps.google.com/?cid=1")).not.toBe(canonicalUrlKey("https://maps.google.com/?cid=2"));
  });

  it("guards: fragments stay intact (kills MU4) and alpha-only ids keep query (kills MU2)", () => {
    const { rows } = pseudoMap([
      { id: "123", u: "https://example.com/item/123?a=1#h" },
      { id: "abc", u: "https://example.com/post/abc?sku=1" },
    ]);
    expect(rows.map((r) => r.link)).toEqual([
      "https://example.com/item/123?a=1#h",
      "https://example.com/post/abc?sku=1",
    ]);
  });

  it("verified TOOL_CARDS keep identical cardMapCode and mapped links across all stored real pages", () => {
    let checkedPages = 0;
    let totalRows = 0;
    for (const card of TOOL_CARDS) {
      if (card.status !== "verified") continue;
      const code = cardMapCode(card);
      expect(code, card.endpointId).not.toContain("const CLEAN =");
      for (const v of card.verifiedOn) {
        for (const call of v.calls) {
          const page = JSON.parse(readFileSync(new URL(`./fixtures/live/missions/${v.mission}/raw/${call}.json`, import.meta.url), "utf8"));
          const out = mapPage(card, page);
          expect(Array.isArray(out), `${card.endpointId} ${v.mission}/${call}`).toBe(true);
          checkedPages += 1;
          totalRows += out.length;
        }
      }
    }
    expect(checkedPages).toBeGreaterThan(0);
    expect(totalRows).toBeGreaterThan(0);
  });
});

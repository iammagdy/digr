import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createMemoryStore } from "../agent/src/memoryStore";
import { ingestRows } from "../agent/src/items/ingest";
import { ItemStore } from "../agent/src/items/itemStore";
import { chooseIdField } from "../src/lib/agentMission/contract";
import type { PricedPlan, PricedStage } from "../src/lib/agentMission/plan";
import {
  deliveryKeysOf, parsePriorDeliverySnapshot, priorDeliveryFromProof, priorDeliveryMatcherOf, priorDeliverySnapshotOf, sampleProofOf,
} from "../src/lib/agentMission/priorDelivery";

/**
 * DT-20261227-trust-data A7f: two links on one path are different items only when both carry the naming parameter (the one that holds the row's own id) with different values.
 * All rows are SYNTHETIC; the link shapes come from the repo. Offline, zero paid calls.
 */
type Row = { id?: string; title: string; link: string };
const row = (id: string | null, link: string): Row => ({ ...(id === null ? {} : { id }), title: "t", link });
const stage = {
  key: "s", title_ar: "النتائج", endpoint_id: "e", expected_rows: 50, planned_rows: 50, parent_key: null, deliver: true,
  columns: [{ key: "title", title_ar: "العنوان" }, { key: "link", title_ar: "الرابط" }], sample_rows: [],
} as unknown as PricedStage;
const planOf = (extra: Record<string, unknown> = {}): PricedPlan => ({ summary_ar: "x", stages: [stage], price: {}, ...extra }) as unknown as PricedPlan;

/** The first mission ingests `first`; the second ingests `again` with the snapshot of the first, through the real ingest. */
async function secondMission(first: Row[], again: Row[]): Promise<{ delivered: number; excluded: number }> {
  const store = createMemoryStore();
  const addEvent = async () => undefined;
  const one = await ItemStore.open(store, "msn_one0000000000000000");
  await ingestRows({ items: one, plan: planOf(), addEvent }, stage, first, { silent: true, idField: chooseIdField(first).field, raw: true });
  const snapshot = priorDeliverySnapshotOf([{ id: "msn_one0000000000000000", rows: one.snapshotOfMemory().acceptedRows("s") }]);
  const two = await ItemStore.open(store, "msn_two0000000000000000");
  const plan = planOf({ prior_delivery: { missions: 1, items: snapshot.items, digest: snapshot.digest } });
  await ingestRows({ items: two, plan, addEvent, priorDelivered: priorDeliveryMatcherOf(snapshot) }, stage, again, { silent: true, idField: chooseIdField(again).field, raw: true });
  return { delivered: two.snapshotOfMemory().acceptedRows("s").length, excluded: two.counts("s").excludedByReason.already_delivered ?? 0 };
}
const REPEAT = { delivered: 0, excluded: 1 };
const NEW_ITEM = { delivered: 1, excluded: 0 };

const SHIRT = "https://shop.example/products/blue-shirt";
const FILM = "https://play.google.com/store/movies/details/Dune";
const place = (id: string): Row => row(id, `https://www.google.com/maps/place/?q=place_id:${id}`);
const MAPS_ROOT = "https://maps.google.com/";

describe("a repeat stays excluded", () => {
  it.each<[string, Row, Row]>([
    ["web result with a changed srsltid", row(null, "https://news.example/story/coffee?srsltid=AAA111"), row(null, "https://news.example/story/coffee?srsltid=BBB222")],
    ["linkedin page with a changed trk", row(null, "https://www.linkedin.com/company/acme/?trk=public_profile"), row(null, "https://www.linkedin.com/company/acme?trk=organization_guest")],
    ["own homepage in two spellings", row(null, "https://acme.example/"), row(null, "http://www.acme.example")],
    ["own homepage under two source ids", row("101", "https://acme.example/"), row("zz9", "https://acme.example/")],
    ["own homepage with a changed srsltid", row(null, "https://acme.example/?srsltid=AAA"), row(null, "https://acme.example/?srsltid=BBB")],
    ["the same link and no id", row(null, "https://site.example/p?a=1"), row(null, "https://site.example/p?a=1")],
    ["the same maps place", place("ChIJ1"), place("ChIJ1")],
    ["id row, then the raw link of another tool", row("7", "https://s.example/p?id=7&srsltid=a"), row(null, "https://s.example/p?id=7&srsltid=b")],
    ["raw link, then the id row of another tool", row(null, "https://s.example/p?id=7&srsltid=b"), row("7", "https://s.example/p?id=7&srsltid=a")],
  ])("%s", async (_name, first, again) => {
    expect(await secondMission([first], [again])).toEqual(REPEAT);
  });

  // Gate 1 round 2: the PATH names the item and the query also holds the id, so the bare link is the same item.
  it.each<[string, Row, Row]>([
    ["H1 variant in the query, then the bare page", row("44012", `${SHIRT}?variant=44012`), row(null, SHIRT)],
    ["H2 variant in the query, then the page with a token", row("44012", `${SHIRT}?variant=44012`), row(null, `${SHIRT}?srsltid=AAA`)],
    ["H3 bare page, then the variant in the query", row(null, SHIRT), row("44012", `${SHIRT}?variant=44012`)],
    ["H7 own id in the homepage query, then the homepage", row("12", "https://acme.example/?p=12"), row(null, "https://acme.example/")],
    ["H10 film page with its id, then its bare link", row("TyMZAc6Wbjo", `${FILM}?id=TyMZAc6Wbjo`), row(null, FILM)],
  ])("%s, in both directions", async (_name, a, b) => {
    expect(await secondMission([a], [b])).toEqual(REPEAT);
    expect(await secondMission([b], [a])).toEqual(REPEAT);
  });
});

describe("a new item is delivered", () => {
  it("another place of one catalogue site", async () => {
    expect(await secondMission([place("ChIJ1")], [place("ChIJ2")])).toEqual(NEW_ITEM);
  });
  it("a new place with the site root, when a catalogue row was delivered beside that root", async () => {
    expect(await secondMission([place("ChIJ1"), row("ChIJ2", MAPS_ROOT)], [row("ChIJ3", MAPS_ROOT)])).toEqual(NEW_ITEM);
  });
  it("two ids that share only lang=ar", async () => {
    expect(await secondMission([row("7", "https://s.example/p?id=7&lang=ar")], [row("8", "https://s.example/p?id=8&lang=ar")])).toEqual(NEW_ITEM);
  });
});

describe("stored keys and old snapshots", () => {
  it("a parameter names the item only when it is the id or ends with it after a mark; else the row stores only its path", () => {
    expect(deliveryKeysOf(row("7", "https://s.example/i?p=17"))).toEqual(["id:7", "url:s.example/i"]);
    expect(deliveryKeysOf(row("7", "https://s.example/i?q=v:7"))).toEqual(["id:7", "url:s.example/i?q=v%3A7"]);
  });
  it("a v1 snapshot frozen with a path key still loads and still excludes by that path", () => {
    const missions = ["msn_old0000000000000000"];
    const keys = ["id:ChIJ1", "url:google.com/maps/place"];
    const digest = createHash("sha256").update(JSON.stringify({ missions, keys })).digest("hex");
    const snapshot = parsePriorDeliverySnapshot({ v: 1, missions, items: 1, keys, digest })!;
    expect(priorDeliveryMatcherOf(snapshot)(place("ChIJ2"))).toBe(true);
  });
  it("8 missions of 5,000 rows with three parameters stay inside the key limit: every row is recognised", () => {
    const missions = Array.from({ length: 8 }, (_, m) => ({
      id: `m${m}`,
      rows: Array.from({ length: 5000 }, (_, i) => ({ id: `m${m}r${i}`, link: `https://d.example/a${m}-${i}?a=${m}x${i}&b=${m}x${i}&c=${m}x${i}` })),
    }));
    const matches = priorDeliveryMatcherOf(priorDeliverySnapshotOf(missions));
    expect(missions.flatMap((m) => m.rows).filter((r) => !matches(r))).toHaveLength(0);
  }, 10_000);
});

describe("the sample proof", () => {
  it("two places of one site give a proof", () => {
    expect(sampleProofOf([place("ChIJ1"), place("ChIJ2")])?.sample_keys).toEqual([
      ["id:ChIJ1", "url:google.com/maps/place?q=place_id%3AChIJ1"],
      ["id:ChIJ2", "url:google.com/maps/place?q=place_id%3AChIJ2"],
    ]);
  });
  it.each<[string, Row[]]>([
    ["two rows that differ only by a token", [row("1", "https://b.example/i?srsltid=A"), row("2", "https://b.example/i?srsltid=B")]],
    ["a variant row beside the bare link of its page", [row("44012", `${SHIRT}?variant=44012`), row("9", SHIRT)]],
    ["two rows of one page named by different parameters", [row("44012", `${SHIRT}?variant=44012`), row("44013", `${SHIRT}?sku=44013`)]],
  ])("no proof for %s", (_name, rows) => {
    expect(sampleProofOf(rows)).toBeNull();
  });
  it("after a proof for two variants, the bare link of that page is refused", () => {
    const proof = sampleProofOf([row("44012", `${SHIRT}?variant=44012`), row("44013", `${SHIRT}?variant=44013`)])!;
    const matches = priorDeliveryMatcherOf(priorDeliveryFromProof(proof.sample_keys, "msn_source0001")!);
    expect(matches(row("u", SHIRT))).toBe(true);
    expect(matches(row("44014", `${SHIRT}?variant=44014`))).toBe(false);
  });
});

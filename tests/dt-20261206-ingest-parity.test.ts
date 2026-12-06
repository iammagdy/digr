import { describe, expect, it } from "vitest";
import { createMemoryStore } from "../agent/src/memoryStore";
import { ingestRows } from "../agent/src/items/ingest";
import { ItemStore } from "../agent/src/items/itemStore";
import { priceMissionByCode } from "../src/lib/agentMission/price";
import { stagePriceInputs, type PricedPlan } from "../src/lib/agentMission/plan";

const planOf = (stages: any[]): PricedPlan =>
  ({ summary_ar: "خطة.", stages, compiled: { by: "compiler" }, price: priceMissionByCode(stagePriceInputs(stages)) }) as PricedPlan;

const stageOf = (key: string, parent_key: string | null, filters: any[], cols: Array<{ key: string; title_ar: string }>): any => ({
  key,
  parent_key,
  title_ar: "جمع",
  endpoint_id: "synthetic.posts",
  planned_rows: 10,
  expected_rows: 10,
  measured_cost_per_row_usd: 0.01,
  deliver: true,
  yield_share: 1,
  review_share: 0,
  columns: cols,
  sample_rows: [],
  filters,
});

const tmpStore = () => new ItemStore(createMemoryStore(), "msn_1");

const NOW = Date.parse("2026-12-06T12:00:00Z");

describe("D-3: raw root place, raw child replies/period, en require_tag, and child language control", () => {
  it("T2a: raw root place filter excludes non-Egypt row", async () => {
    const items = tmpStore();
    const stage = stageOf("posts", null, [{ kind: "place", values: ["مصر"], places: ["EG"], fields: ["country"], level: "full" }], [
      { key: "text", title_ar: "النص" },
      { key: "country", title_ar: "الدولة" },
    ]);
    const plan = planOf([stage]);
    const r = await ingestRows(
      { items, plan, missionId: "msn_1", addEvent: async () => undefined },
      stage,
      [
        { id: "1", text: "منشور في القاهرة", country: "EG" },
        { id: "2", text: "Paris post", country: "FR" },
      ],
      { raw: true, now: NOW, targetRows: 10 },
    );
    expect(r.counts.accepted).toBe(1);
    expect(r.counts.excluded).toBe(1);
    expect(items.view().acceptedRows("posts").map((x) => x.id)).toEqual(["1"]);
  });

  it("T2b: raw child enforces replies and period", async () => {
    const items = tmpStore();
    const parent = stageOf("posts", null, [], [{ key: "text", title_ar: "النص" }]);
    const child = stageOf(
      "comments",
      "posts",
      [
        { kind: "exclude_replies", field: "is_reply", level: "full" },
        { kind: "period", field: "created_at", from: "2026-12-01", to: "2026-12-06", level: "full" },
      ],
      [
        { key: "text", title_ar: "النص" },
        { key: "is_reply", title_ar: "رد" },
        { key: "created_at", title_ar: "التاريخ" },
      ],
    );
    const plan = planOf([parent, child]);
    await ingestRows({ items, plan, missionId: "msn_1", addEvent: async () => undefined }, parent, [{ id: "p1", text: "parent" }], { raw: true, now: NOW, targetRows: 10 });
    const r = await ingestRows(
      { items, plan, missionId: "msn_1", addEvent: async () => undefined },
      child,
      [
        { id: "c1", parent_id: "p1", text: "ok comment", is_reply: false, created_at: "2026-12-03T10:00:00Z" },
        { id: "c2", parent_id: "p1", text: "reply comment", is_reply: true, created_at: "2026-12-03T10:00:00Z" },
        { id: "c3", parent_id: "p1", text: "old comment", is_reply: false, created_at: "2026-11-20T10:00:00Z" },
      ],
      { raw: true, now: NOW, targetRows: 10 },
    );
    expect(r.counts.accepted).toBe(1);
    expect(r.counts.excluded).toBe(2);
    expect(items.view().acceptedRows("comments").map((x) => x.id)).toEqual(["c1"]);
  });

  it("T2d: en with require_tag=true excludes French text with no tag", async () => {
    const items = tmpStore();
    const stage = stageOf(
      "posts",
      null,
      [{ kind: "language", lang: "en", field: "lang", require_tag: true, level: "full" }],
      [
        { key: "text", title_ar: "النص" },
        { key: "lang", title_ar: "اللغة" },
      ],
    );
    const plan = planOf([stage]);
    const r = await ingestRows(
      { items, plan, missionId: "msn_1", addEvent: async () => undefined },
      stage,
      [
        { id: "1", text: "English text here", lang: "en" },
        { id: "2", text: "Bonjour le monde", lang: null },
        { id: "3", text: "Bonjour le monde", lang: "fr" },
      ],
      { raw: true, now: NOW, targetRows: 10 },
    );
    expect(r.counts.accepted).toBe(1);
    expect(r.counts.excluded).toBe(2);
    expect(items.view().acceptedRows("posts").map((x) => x.id)).toEqual(["1"]);
  });

  it("control: raw child with a language filter does NOT apply it (CHILD_RAW_FILTER_KINDS)", async () => {
    const items = tmpStore();
    const parent = stageOf("posts", null, [], [{ key: "text", title_ar: "النص" }]);
    const child = stageOf(
      "comments",
      "posts",
      [{ kind: "language", lang: "en", field: "lang" }],
      [
        { key: "text", title_ar: "النص" },
        { key: "lang", title_ar: "اللغة" },
      ],
    );
    const plan = planOf([parent, child]);
    await ingestRows({ items, plan, missionId: "msn_1", addEvent: async () => undefined }, parent, [{ id: "p1", text: "parent" }], { raw: true, now: NOW, targetRows: 10 });
    const r = await ingestRows(
      { items, plan, missionId: "msn_1", addEvent: async () => undefined },
      child,
      [{ id: "c1", parent_id: "p1", text: "تعليق عربي", lang: "ar" }],
      { raw: true, now: NOW, targetRows: 10 },
    );
    expect(r.counts.accepted).toBe(1);
    expect(r.counts.excluded).toBe(0);
  });
});

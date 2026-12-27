import { describe, expect, it } from "vitest";
import { personPlaceVerdict } from "../src/lib/agentMission/places";
import { createMemoryStore } from "../agent/src/memoryStore";
import { ItemStore } from "../agent/src/items/itemStore";
import { ingestRows } from "../agent/src/items/ingest";
import type { PricedPlan } from "../src/lib/agentMission/plan";

/**
 * DT-20261220-np17 part (a): a PERSON of a company the customer asked for IN A PLACE inherits that ask, in its COUNTRIES only, read on the person's OWN place columns.
 * The people stage's own `place` filter is stripped on purpose (`CHILD_RAW_FILTER_KINDS`), so before this a source that placed a person in another country («Tehran, Tehran, Iran») put that person under an Egypt company list (live `msn_6bcb68a1`, Fata Ozbak).
 * Only `other_place` is a rejection, and only as `filter_place` (a reason the customer note already has). No evidence is not a rejection.
 * Offline, fake rows only: no provider call, no money, no SQL.
 */
const stage = (over: Record<string, unknown>) => ({ endpoint_id: "e", expected_rows: 10, planned_rows: 10, deliver: true, sample_rows: [], measured_by: [], ...over });

/** A plan with a companies stage that asks for a place, and a people stage under it. */
const plan = (parentPlace: unknown) => ({
  summary_ar: "شركات في مصر ومسؤولوها",
  price: { deliveredRows: 10 },
  stages: [
    stage({
      key: "companies",
      title_ar: "شركات",
      parent_key: null,
      columns: [{ key: "name", title_ar: "اسم الشركة" }, { key: "city", title_ar: "المدينة" }],
      filters: parentPlace === null ? [] : [parentPlace],
    }),
    stage({
      key: "people",
      title_ar: "مسؤولو الشركات",
      parent_key: "companies",
      per_parent_rows: 2,
      role_preference: "person",
      columns: [
        { key: "name", title_ar: "الاسم" },
        { key: "title", title_ar: "المسمى الوظيفي" },
        { key: "email", title_ar: "الإيميل", kind: "work_email" as const },
        { key: "location", title_ar: "الموقع" },
      ],
    }),
  ],
}) as unknown as PricedPlan;

const placeFilter = (over: Record<string, unknown> = {}) => ({ kind: "place", places: ["EG"], values: ["مصر"], fields: ["city"], by_source: true, ...over });

const run = async (parentPlace: unknown, people: Record<string, unknown>[]) => {
  const store = createMemoryStore();
  const items = await ItemStore.open(store, "msn_np17a");
  const p = plan(parentPlace);
  const deps = { items, plan: p, addEvent: async () => undefined };
  await ingestRows(deps, p.stages[0], [{ id: "c1", name: "Orascom", city: "Cairo" }], { silent: true, idField: null });
  const result = await ingestRows(deps, p.stages[1], people, { silent: true, idField: null });
  return { result, items };
};

const FATA = { id: "p1", parent_id: "c1", name: "Fata Ozbak", title: "Manager", email: "fata@orascom.example", location: "Tehran, Tehran, Iran" };
const MOHAMMED = { id: "p2", parent_id: "c1", name: "Mohammed Ezzat", title: "Manager", email: "mohammed@orascom.example", location: "القاهرة, Al Qahirah, Egypt" };

describe("personPlaceVerdict: the person's own place columns, the asked COUNTRIES only", () => {
  it("a person of an Egypt company who the source placed in another country is elsewhere", () => {
    expect(personPlaceVerdict(["EG"], { location: "Tehran, Tehran, Iran" }, ["location"])).toBe("other_place");
    expect(personPlaceVerdict(["EG"], { location: "Karaj, Alborz, Iran" }, ["location"])).toBe("other_place");
    expect(personPlaceVerdict(["EG"], { location: "Berlin, Berlin, Germany" }, ["location"])).toBe("other_place");
  });
  it("a person in Egypt passes, whatever the asked place is: a country or a CITY of that country", () => {
    for (const keys of [["EG"], ["EG:cairo"], ["EG:giza"]]) {
      expect(personPlaceVerdict(keys, { location: "القاهرة, Al Qahirah, Egypt" }, ["location"])).toBe("pass");
      expect(personPlaceVerdict(keys, { location: "Giza, Al Jizah, Egypt" }, ["location"])).toBe("pass");
      expect(personPlaceVerdict(keys, { location: "Alexandria, Egypt" }, ["location"])).toBe("pass");
      expect(personPlaceVerdict(keys, { location: "Mansoura, Ad Daqahliyah, Egypt" }, ["location"])).toBe("pass");
      expect(personPlaceVerdict(keys, { location: "6th of October City, Giza, Egypt" }, ["location"])).toBe("pass");
    }
  });
  it("no evidence is not a rejection: an empty location and «Remote» stay; a two-part text whose last part is a foreign region is other_place", () => {
    expect(personPlaceVerdict(["EG"], { location: "" }, ["location"])).toBe("no_evidence");
    expect(personPlaceVerdict(["EG"], { location: "Remote" }, ["location"])).toBe("no_evidence");
    expect(personPlaceVerdict(["EG"], { location: "Tehran, Iran" }, ["location"])).toBe("other_place");
  });
});

describe("ingest: a person of a company asked for a place inherits that ask", () => {
  it("the incident row (Fata Ozbak, Tehran) is left out with filter_place", async () => {
    const { result, items } = await run(placeFilter(), [FATA]);
    expect(result.rejected_by_filter).toBe(1);
    expect(items.counts("people").accepted).toBe(0);
    expect(items.counts("people").excludedByReason.filter_place).toBe(1);
  });
  it("a person in Cairo is delivered", async () => {
    const { result, items } = await run(placeFilter(), [MOHAMMED]);
    expect(result.rejected_by_filter).toBe(0);
    expect(items.counts("people").accepted).toBe(1);
  });
  it("a company asked for Cairo keeps its people in Giza (the ask is a company ask, not a person's)", async () => {
    const { result, items } = await run(placeFilter({ places: ["EG:cairo"], fields: ["city"] }), [
      { ...MOHAMMED, id: "p3", location: "Giza, Al Jizah, Egypt" },
    ]);
    expect(result.rejected_by_filter).toBe(0);
    expect(items.counts("people").accepted).toBe(1);
  });
  it("a person with no location at all is delivered", async () => {
    const { result, items } = await run(placeFilter(), [{ ...MOHAMMED, id: "p4", location: "" }]);
    expect(result.rejected_by_filter).toBe(0);
    expect(items.counts("people").accepted).toBe(1);
  });
  it("a parent filter the customer switched off rejects nobody", async () => {
    const { result, items } = await run(placeFilter({ enabled: false }), [FATA]);
    expect(result.rejected_by_filter).toBe(0);
    expect(items.counts("people").accepted).toBe(1);
  });
  it("a parent with no place filter rejects nobody", async () => {
    const { result, items } = await run(null, [FATA]);
    expect(result.rejected_by_filter).toBe(0);
    expect(items.counts("people").accepted).toBe(1);
  });
});

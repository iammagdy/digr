import { describe, expect, it } from "vitest";
import { loadTregCatalog } from "../src/lib/treg/catalog";
import { stageIsPeopleByCatalog } from "../agent/src/tools";
import { sizeCountOf } from "../agent/src/sizeEnforce";

const catalog = loadTregCatalog();
describe("EXC-1 b1: a stage is a people stage only by its CATALOG capability", () => {
  it.each([["blitzapi.people.employee-finder"], ["leadmagic.x.employee-finder"], ["aviato.companies.employees"], ["blitzapi.people.waterfall-icp"], ["tomba.companies.emails.list"]])("%s → people", (id) => {
    expect(catalog.byId.get(id)).toBeTruthy();
    expect(stageIsPeopleByCatalog(catalog, id)).toBe(true);
  });
  it.each([["crawl4ai.glassdoor.company.reviews"], ["aiark.companies.search"], ["contextdev.parse.google-maps-reviews"], ["not.in.catalog"]])("%s → not people (a reviews child, a company source, an unknown id)", (id) => {
    expect(stageIsPeopleByCatalog(catalog, id)).toBe(false);
  });
});
describe("size-next3 (1): sizeCountOf.quotes / perParentWords (the typed turns with every LOCATED size-quote span blanked)", () => {
  const SZ = { key: "company_size", names: ["company_size"] };
  it("an open bound «الحد الأقصى ٢٠٠ موظف» with the reviewed buckets → quotes [it]; only its span leaves the turn; numbers and refuse unchanged (K1)", () => {
    const r = sizeCountOf([{ ...SZ, said: "الحد الأقصى ٢٠٠ موظف", said_values: ["1 to 10", "11 to 50", "51 to 200"] }], ["عايز ١٠ شركات ومدير من كل شركة", "ويكون الحد الأقصى ٢٠٠ موظف"])!;
    expect(r.quotes).toEqual(["الحد الأقصى ٢٠٠ موظف"]);
    expect(r.perParentWords[0]).toBe("عايز ١٠ شركات ومدير من كل شركة");
    expect(r.perParentWords[1].trim()).toBe("ويكون");
    expect([...r.numbers].sort((a, b) => a - b)).toEqual([1, 10, 11, 50, 51, 200]);
    expect(r.refuse).toEqual([1, 10, 11, 50, 51, 200]);
  });
  it("a quote located in no typed turn → perParentWords [] (no word evidence)", () => {
    expect(sizeCountOf([{ ...SZ, said: "الحد الأقصى ٢٠٠ موظف" }], ["عايز ١٠ شركات وحجم كل شركة لا يتجاوز ٢٠٠ موظف"])!.perParentWords).toEqual([]);
  });
  it("«من ٣ إلى ٢٠ موظف، و٣ مدير من كل شركة»: the size span leaves, the second three stays", () => {
    const w = sizeCountOf([{ ...SZ, said: "من ٣ إلى ٢٠ موظف" }], ["عايز ١٠ شركات برمجيات في مصر من ٣ إلى ٢٠ موظف، و٣ مدير من كل شركة"])!.perParentWords[0];
    expect(w).not.toContain("٢٠");
    expect(w).toContain("و٣ مدير من كل شركة");
  });
});

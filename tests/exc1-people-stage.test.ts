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
describe("EXC-1 a3: sizeCountOf.quoteNumbers = the digits of the stored size quotes only", () => {
  const SZ = { key: "company_size", names: ["company_size"] };
  it("an open bound «الحد الأقصى ٢٠٠ موظف» with the reviewed buckets → quoteNumbers [200]; numbers still carry the bounds (K1 unchanged)", () => {
    const r = sizeCountOf([{ ...SZ, said: "الحد الأقصى ٢٠٠ موظف", said_values: ["1 to 10", "11 to 50", "51 to 200"] }], ["عايز ١٠ شركات ومدير من كل شركة", "ويكون الحد الأقصى ٢٠٠ موظف"])!;
    expect(r.quoteNumbers).toEqual([200]);
    expect([...r.numbers].sort((a, b) => a - b)).toEqual([1, 10, 11, 50, 51, 200]);
    expect(r.refuse).toEqual([1, 10, 11, 50, 51, 200]);
  });
  it("a two-number quote → quoteNumbers [51, 200]", () => {
    expect(sizeCountOf([{ ...SZ, said: "من ٥١ لـ٢٠٠ موظف" }], ["عايز ١٠ شركات برمجيات في مصر من ٥١ لـ٢٠٠ موظف"])!.quoteNumbers).toEqual([51, 200]);
  });
});

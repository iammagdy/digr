import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("../src/functions/shared/catalogClient", () => ({
  searchCatalog: vi.fn(async () => []),
  getCachedCatalogEndpoints: vi.fn(() => []),
  getEndpointDetails: vi.fn(async (id: string) => ({ id, catalogPriceUsd: 0.005, pointsPerUnit: 28 })),
}));

import { ChatHandler, getDeterministicDiscoveryQuestion } from "../src/functions/shared/chatHandler";
import { clearBriefCacheForTesting } from "../src/functions/shared/briefManager";
import { CONTACT_BILLING_NOTE_AR, CONTACT_EXPECTATION_AR } from "../src/lib/contactExpectation";
import { isPeopleSearchRequest, PEOPLE_ROLE_PATTERN, requiredProfessionalContactFields } from "../src/lib/planParameters";

function makeMockTables() {
  const store = new Map<string, Map<string, any>>();
  const table = (name: string) => {
    if (!store.has(name)) store.set(name, new Map());
    return store.get(name)!;
  };
  const parseEqual = (q: string): [string, string[]] | null => {
    const m = /^equal\("([^"]+)",\s*(\[.*\]|".*")\)$/.exec(q.trim());
    if (!m) return null;
    try {
      const parsed = JSON.parse(m[2]);
      const vals = Array.isArray(parsed) ? parsed : [parsed];
      return [m[1], vals.map(String)];
    } catch {
      return null;
    }
  };
  const parseLimit = (q: string): number | null => {
    const m = /^limit\((\d+)\)$/.exec(q.trim());
    return m ? parseInt(m[1], 10) : null;
  };
  return {
    async rpc(name: string, args: any) {
      return name === "settle_people_job_atomic"
        ? { data: null, error: { code: "P0001", message: `Job ${args.p_job_id} not found` } }
        : { data: null, error: { code: "PGRST202", message: `function ${name} not found` } };
    },
    async createRow({ tableId, rowId, data }: any) {
      const id = rowId || `row_${Math.random().toString(36).slice(2)}`;
      const doc = { $id: id, ...data };
      table(tableId).set(id, doc);
      return doc;
    },
    async getRow({ tableId, rowId }: any) {
      const doc = table(tableId).get(rowId);
      if (!doc) throw new Error("row not found");
      return doc;
    },
    async listRows({ tableId, queries = [] }: any) {
      let rows = [...table(tableId).values()];
      let limit: number | null = null;
      for (const q of queries) {
        const eq = typeof q === "string" ? parseEqual(q) : null;
        if (eq) {
          const [attr, vals] = eq;
          rows = rows.filter((r) => vals.includes(String(r[attr])));
          continue;
        }
        const lim = typeof q === "string" ? parseLimit(q) : null;
        if (lim !== null) limit = lim;
      }
      if (limit !== null) rows = rows.slice(0, limit);
      return { total: rows.length, rows };
    },
    async updateRow({ tableId, rowId, data }: any) {
      const prev = table(tableId).get(rowId);
      if (!prev) throw new Error("row not found");
      const doc = { ...prev, ...data };
      table(tableId).set(rowId, doc);
      return doc;
    },
    __store: store,
  };
}

const brief: any = { platforms: [], topics: [] };

describe("decision makers are normal B2B work (owner decision D3)", () => {
  beforeEach(() => clearBriefCacheForTesting());
  afterEach(() => { vi.unstubAllEnvs(); });

  it("the generic phrase already names who is wanted, so the roles question is not asked", () => {
    for (const text of ["5 شركات كهروميكانيكية في مصر مع صناع القرار وإيميلاتهم وأرقامهم", "٥ مدراء تنفيذيين لشركات برمجيات في السعودية", "five decision makers at solar companies in Germany"]) {
      expect(PEOPLE_ROLE_PATTERN.test(text), text).toBe(true);
      expect(getDeterministicDiscoveryQuestion(text, brief)?.id, text).not.toBe("people_roles_required");
    }
  });

  it("routes the owner's exact Egyptian Arabic wording to people search with default email and phone fields", async () => {
    // the suites run with the cap lowered to 600 (vitest.config.mts): three people cost 3 x 258 = 774, which that cap would cut to two
    vi.stubEnv("JOB_MAX_POINTS_CAP", "");
    const text = "أنا عايز تلاتة صناع قرار في شركات الكهرباء والميكانيكا في مصر.";
    expect(isPeopleSearchRequest(text)).toBe(true);
    expect(requiredProfessionalContactFields(text)).toEqual(["work_email", "phone"]);
    expect(getDeterministicDiscoveryQuestion(text, brief)).toBeNull();

    const res = await new ChatHandler(makeMockTables() as any).handleUserMessage({
      userId: "user_dm_exact_ar",
      message: text,
      userBalance: 5000,
    });

    expect(res.outputType).toBe("propose_plan");
    expect(res.planQuote.items[0].capabilitySlug).toBe("professional-people-search");
    expect(res.planQuote.items[0].params.requiredContactFields).toEqual(["work_email", "phone"]);
    expect(res.planQuote.targetVolumeMax).toBe(3);
    expect(res.contentAr).toContain(CONTACT_EXPECTATION_AR);
  });

  it("recognizes role intent without contact words across dialect and English variants", () => {
    for (const text of [
      "أنا عايز تلاتة صناع قرار في شركات الكهرباء والميكانيكا في مصر.",
      "عايز مديرين أو أعلى في شركات مقاولات في مصر",
      "أريد صناع القرار في شركات البرمجيات في ألمانيا",
      "Find decision makers at software companies in Germany",
    ]) {
      expect(isPeopleSearchRequest(text), text).toBe(true);
      expect(requiredProfessionalContactFields(text), text).toEqual(["work_email", "phone"]);
    }
  });

  it("without a country the only question is the country", () => {
    expect(getDeterministicDiscoveryQuestion("5 شركات كهروميكانيكية مع صناع القرار وإيميلاتهم وأرقامهم", brief)?.id).toBe("people_country_required");
  });

  it("does not ask for a company scope that is already named in plural Egyptian Arabic", () => {
    const text = "عايز ٣ مديرين في شركات الطاقة في السعودية مع إيميلاتهم وأرقام مكاتبهم";
    expect(getDeterministicDiscoveryQuestion(text, brief)).toBeNull();
  });

  it("the plan card is created (never a refusal) and states which contact fields are expected and what is billed", async () => {
    const res = await new ChatHandler(makeMockTables() as any).handleUserMessage({
      userId: "user_dm",
      message: "5 شركات كهروميكانيكية في مصر مع صناع القرار وإيميلاتهم وأرقامهم",
      userBalance: 5000,
    });

    expect(res.outputType).toBe("propose_plan");
    expect(res.outputType).not.toBe("refuse");
    expect(res.contentAr).toContain(CONTACT_EXPECTATION_AR);
    expect(res.contentAr).toContain(CONTACT_BILLING_NOTE_AR);
    expect(res.contentAr).not.toMatch(/حالة التحقق|حالة مستقلة للبريد/);
    expect(res.contentAr).not.toContain("مؤكداً في المصادر المتاحة");
    expect(res.contentAr).not.toMatch(/لا أستطيع|غير متاحة حالياً/);
    expect(res.planQuote.items[0].capabilitySlug).toBe("professional-people-search");
    expect(res.planQuote.items[0].targetVolumeMax).toBeLessThanOrEqual(5);
    expect(res.planQuote.items[0].contactUnitPricesPoints).toEqual({ basePerson: 83, workEmail: 120, phone: 55 });
    expect(res.planQuote.items[0].unitPricePoints).toBe(258);
    expect(res.planQuote.items[0].params.country).toBe("EG");
    expect(res.planQuote.methodologyNotes).toContain(CONTACT_EXPECTATION_AR);
    // Customer text never names a provider, an endpoint, a currency in dollars or an English word.
    expect(res.contentAr).not.toMatch(/[A-Za-z]/);
    expect(res.contentAr).not.toMatch(/treg|icypeas|usd|\$/i);
  });

  it("the price is per delivered person record: quoted points equal records x unit price plus the 15% hold only", async () => {
    const res = await new ChatHandler(makeMockTables() as any).handleUserMessage({
      userId: "user_dm2",
      message: "5 شركات كهروميكانيكية في مصر مع صناع القرار وإيميلاتهم وأرقامهم",
      userBalance: 5000,
    });
    const q = res.planQuote;
    expect(q.expectedPoints).toBe(q.unitPricePoints * q.targetVolumeMax);
    expect(q.quotedPoints).toBe(Math.min(600, Math.ceil(q.expectedPoints * 1.15)));
  });
});

import { columnsOf, COMPANIES, why } from "./a1World";
import { dispatcher, SECTOR_WORLD } from "./g1World";
import { callIds, lastOutputId } from "./agentFakeWorld";
import type { Results } from "./agentFakeWorld";
import type { FakeStep } from "../../agent/src/fakeDriver";

/** Shared by the two route/card end-to-end test files: the worker's old planning path scripted for a companies request (the model's mapping, its propose_plan with a claim line on the card). */
export const REQUEST = "عايز ٣ شركات كهروميكانيكا في مصر إيراداتها بين ١٠ و٥٠ مليون";
export const QUOTE = "إيراداتها بين ١٠ و٥٠ مليون";
export const CLAIM = "الشركات التي إيراداتها خارج هذا النطاق تُستبعد";
const world = SECTOR_WORLD.electromechanical;

export function planFlow(): FakeStep[] {
  const cols = columnsOf(["name", "اسم الشركة"], ["activity", "القطاع"], ["city", "المدينة"], ["website", "الموقع الإلكتروني"], ["phone", "التليفون"], ["address", "العنوان"], ["linkedin", "الرابط"], ["revenue", "الإيرادات"]);
  return [
    { tool: "report_progress", args: { message_ar: "أبحث عن الشركات", counts: { sources: 1 } } },
    { tool: "catalog_search", args: { words: ["companies", "search"], limit: 5 } },
    { tool: "describe_endpoint", args: { id: COMPANIES } },
    { tool: "treg_call", args: { endpoint_id: COMPANIES, params: { query: "electromechanical", page: 1 }, why } },
    { tool: "run_code", args: (r: Results) => ({ code: `return inputs.${callIds(r)[0]}.data.companies.map(r => ({ id: r.linkedin_url, name: r.name, activity: r.industry || '', city: r.city || '', website: r.website_url || '', phone: r.phone_number || '', address: r.street_address || '', linkedin: r.linkedin_url || '', revenue: 3 }));`, files: [callIds(r)[0]] }) },
    { tool: "propose_plan", args: (res: Results) => ({
      summary_ar: "ستحصل على الشركات.",
      assumptions_ar: ["الهدف في مصر", CLAIM],
      stages: [{ key: "companies", title_ar: "شركات الكهروميكانيكا في مصر", endpoint_id: COMPANIES, expected_rows: 3, parent_key: null, deliver: true, columns: cols,
        measured_by: [callIds(res)[0]], yield_from: lastOutputId(res) }],
    }) },
  ];
}
export const answers = () => Array.from({ length: 50 }, () => dispatcher({}));

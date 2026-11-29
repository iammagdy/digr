import type { PricedPlan } from "../../src/lib/agentMission/plan";
import type { RangeCondition } from "../../agent/src/cardAudit";

/** Shared by tests/dt-20261129-route-card-truth.test.ts and scripts/capabilities/replay-route-card.ts: the REAL card of the live replay that failed (verbatim lines) as a plan, and its request. */
export const SIZE_REQUEST = "عايز ٢٥ شركة برمجيات في مصر من ٥١ لـ٢٠٠ موظف";
export const SIZE_QUOTE = "من ٥١ لـ٢٠٠ موظف";
export const SIZE: RangeCondition = { quote: SIZE_QUOTE, column: "employees", kind: "between", min: 51, max: 200 };
/** The REAL card of the live replay that failed (#737 OP1 #1, last accepted propose_plan, verbatim lines), with the real sample call's inputs (the source ignored the headcount range: 15, 22, 29). */
export const OP1_SUMMARY = "قائمة بشركات برمجيات في مصر بحجم الموظفين المطلوب، مع اسم الشركة وموقعها والمدينة وعدد الموظفين.";
export const OP1_ASSUMPTIONS = ["الشركات: مصر، قطاع البرمجيات، والمستهدف عدد الشركات المطلوب فقط", "الشركات خارج نطاق حجم الموظفين المطلوب تُستبعد بعد الجلب"];
export const OP1_PARAMS = { account: { location: { include: ["Egypt"] }, industry: { include: ["software development"] }, employee_count: { range: { min: 51, max: 200 } } }, page: 0, size: 1 };
export const COLS = ["name", "website", "city", "country", "employees", "description"].map((key) => ({ key, title_ar: key }));
export const row = (i: number, employees: unknown) => ({ id: `c${i}`, name: `n${i}`, website: `w${i}`, city: "c", country: "EG", employees, description: "d" });
export function planOf(over: { employees?: unknown[]; params?: unknown; mapCode?: string; columns?: Array<{ key: string; title_ar: string }>; endpoint?: string; summary?: string; assumptions?: string[]; notes?: string[]; code?: string[] } = {}): PricedPlan {
  return {
    summary_ar: over.summary ?? OP1_SUMMARY, assumptions_ar: [...(over.assumptions ?? OP1_ASSUMPTIONS), ...(over.code ?? [])], model_assumptions_ar: [...(over.assumptions ?? OP1_ASSUMPTIONS)], ...(over.notes ? { notes_ar: over.notes } : {}),
    stages: [{ key: "companies", title_ar: "شركات البرمجيات في مصر", endpoint_id: over.endpoint ?? "aiark.companies.search", expected_rows: 25, parent_key: null, deliver: true, columns: over.columns ?? COLS,
      sample_rows: (over.employees ?? [15, 22, 29]).map((e, i) => row(i, e)), measured_by: ["call_0001"],
      engine: { endpoint_id: over.endpoint ?? "aiark.companies.search", params: over.params ?? OP1_PARAMS, cursor_param: null, map_code: over.mapCode ?? "const rows = inputs.call_0001.items.map(r => ({ id: String(r.company_id), name: r.name, employees: r.employees })); return rows;", map_file_id: "call_0001" },
    }],
    price: {},
  } as unknown as PricedPlan;
}

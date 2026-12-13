import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * DT-20261213 PR-B6 (HoCR Gate 2 B5, C4; CTO D-0621): the static entry guard for the test seam's blind spot.
 *
 * The suites run with the no-caller seam ON (tests/setup/paidCallerLegacy.ts), so a NEW website entry that reaches a gated sender without `withPaidCaller` would pass CI
 * and then be refused in production (fail-closed: no charge, but a paying customer refused). This guard reads the run-time import graph of every src/app entry
 * (route, page, layout, server actions). Each entry that reaches a gated sender (a src file that calls `paidModelFetch(` / `paidProviderCall(`) must be either
 *  - a CALLER entry: it sets a caller with `withPaidCaller(` and is on the reviewed list below, or
 *  - a REVIEWED no-caller entry: its value imports that lead to a sender are pinned NAME BY NAME (a reviewed pure-helper import, or a sender whose own no-caller
 *    mode is "plain"). A new import name on such a path (for example `getRowAdvisor` in a jobs route) is RED until someone reviews it and adds it here.
 * A new entry that reaches a sender and is on neither list is RED.
 */
const ROOT = process.cwd();
const IMPORT = /(?:^|\n)\s*(import|export)\s+(type\s+)?(?:([^;'"]*?)\s+from\s+)?["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)|require\(\s*["']([^"']+)["']\s*\)/g;

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = path.join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : /\.(ts|tsx)$/.test(n) ? [p] : [];
  });
}
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/[^\n]*/g, "$1");
}
type Imp = { spec: string; names: string[] };
/** The run-time imports of a file with the names they bind (`import type` is erased; `* as ns`, a default, a side-effect import and a dynamic import are named too). */
function valueImports(file: string): Imp[] {
  const src = stripComments(readFileSync(file, "utf8"));
  const out: Imp[] = [];
  for (const m of src.matchAll(IMPORT)) {
    if (m[2]) continue;
    const spec = m[4] ?? m[5] ?? m[6];
    if (m[5] || m[6]) { out.push({ spec, names: ["<dynamic>"] }); continue; }
    const clause = (m[3] ?? "").trim();
    if (!clause) { out.push({ spec, names: [m[1] === "export" ? "<re-export>" : "<side-effect>"] }); continue; }
    const names: string[] = [];
    const braces = clause.match(/\{([\s\S]*)\}/);
    const head = clause.replace(/\{[\s\S]*\}/, "").replace(/,/g, " ").trim();
    if (head.startsWith("*")) names.push("*");
    else if (head) names.push(m[1] === "export" ? "<re-export>" : "default");
    if (braces) {
      for (const part of braces[1].split(",")) {
        const p = part.trim();
        if (!p || /^type\s/.test(p)) continue;
        names.push(p.split(/\s+as\s+/)[0].trim());
      }
    }
    if (names.length) out.push({ spec, names });
  }
  return out;
}
function resolve(from: string, spec: string): string | null {
  const base = spec.startsWith("@/") ? path.join(ROOT, "src", spec.slice(2)) : spec.startsWith(".") ? path.resolve(path.dirname(from), spec) : null;
  if (!base) return null;
  for (const c of [base, `${base}.ts`, `${base}.tsx`, path.join(base, "index.ts"), path.join(base, "index.tsx")]) if (existsSync(c) && statSync(c).isFile()) return c;
  return null;
}
const closureCache = new Map<string, Set<string>>();
function closure(file: string): Set<string> {
  const hit = closureCache.get(file);
  if (hit) return hit;
  const seen = new Set<string>();
  const stack = [file];
  while (stack.length) {
    const f = stack.pop() as string;
    if (seen.has(f)) continue;
    seen.add(f);
    for (const { spec } of valueImports(f)) { const r = resolve(f, spec); if (r) stack.push(r); }
  }
  closureCache.set(file, seen);
  return seen;
}
const rel = (f: string) => path.relative(ROOT, f);

const PAID_CALLER = path.join(ROOT, "src/lib/server/spendGate/paidCaller.ts");
const SRC_FILES = walk(path.join(ROOT, "src"));
/** A gated sender: a source file that sends through the gate. */
const SENDERS = SRC_FILES.filter((f) => f !== PAID_CALLER && /\b(paidModelFetch|paidProviderCall)\(/.test(stripComments(readFileSync(f, "utf8"))));
const ENTRIES = walk(path.join(ROOT, "src/app")).filter((f) => /(^|\/)(route\.tsx?|page\.tsx|layout\.tsx|[^/]*actions\.ts)$/.test(f) || /^\s*["']use server["']/.test(readFileSync(f, "utf8")));

/** The 8 gated senders after PR-B6 (5 from PR-B5, 3 from PR-B6). A new sender must be added here, which re-runs the review of every entry below. */
const EXPECTED_SENDERS = [
  "src/functions/shared/llmClient.ts",
  "src/functions/shared/tregClient.ts",
  "src/lib/agentMission/chatModel.ts",
  "src/lib/modelPlanner/transport.ts",
  "src/lib/server/companyRelevanceReview.ts",
  "src/lib/server/invoices/assist.ts",
  "src/lib/server/multiProvider/planRouting.ts",
  "src/lib/server/rowReviewAdvisor.ts",
];

/** Entries that reach a sender and set a caller (the same entries as R62_ENTRY_ROUTES in tests/spend-gate-r61.test.ts that reach a sender). */
const CALLER_ENTRIES: Record<string, string> = {
  "src/app/api/chat/route.ts": "customer or guest caller around the chat handler (PR-B4)",
  "src/app/api/worker/chunk/route.ts": "the job owner from the claim row (PR-B5)",
  "src/app/api/admin/invoices/agent/route.ts": "admin caller (PR-B5)",
  "src/app/api/admin/invoices/assist/route.ts": "admin caller (PR-B5)",
  "src/app/api/admin/messages/draft/route.ts": "admin caller (PR-B6)",
  "src/app/api/admin/failures/retry/route.ts": "admin caller (PR-B6)",
};

/**
 * Reviewed no-caller entries: entry -> the exact `spec:name` value imports whose import graph reaches a sender, and why none of them sends.
 * Filled from the review in handoff ENTRIES.md (PR-B6).
 */
const REVIEWED: Record<string, { why: string; imports: string[] }> = {
  "src/app/api/admin/failures/route.ts": {
    why: "admin read: failureBoard imports only table/endpoint names from exploration.ts (its TREG send is tregClient, no-caller plain); loadFailureBoard reads rows, no send",
    imports: [
      "@/lib/server/failureBoard:KIND_LABEL_AR",
      "@/lib/server/failureBoard:loadFailureBoard",
    ],
  },
  "src/app/api/admin/llm-status/route.ts": {
    why: "admin read: getLlmStatusSnapshot reads env and settings, no send",
    imports: [
      "../../../../functions/shared/llmClient:getLlmStatusSnapshot",
    ],
  },
  "src/app/api/admin/providers/route.ts": {
    why: "admin read: getLlmStatusSnapshot reads env and settings, no send",
    imports: [
      "@/functions/shared/llmClient:getLlmStatusSnapshot",
    ],
  },
  "src/app/api/admin/reverse-lookup/route.ts": {
    why: "admin paid screen: sends only through tregClient.executeTregCall, whose no-caller mode is \"plain\" (PR-B5, D-0614(1)); never refused",
    imports: [
      "../../../../lib/server/adminLookup:ADMIN_LOOKUP_DAILY_CAP_USD",
      "../../../../lib/server/adminLookup:classifyLookupInput",
      "../../../../lib/server/adminLookup:lookupPlan",
      "../../../../lib/server/adminLookup:readAdminLookupSpendToday",
      "../../../../lib/server/adminLookup:runAdminLookup",
      "../../../../lib/server/adminLookup:runLookupAttempt",
      "../../../../lib/server/adminLookupHistory:loadLookupHistory",
      "../../../../lib/server/adminLookupHistory:sanitizeEntry",
      "../../../../lib/server/adminLookupHistory:saveLookupHistory",
    ],
  },
  "src/app/api/admin/review-spend/route.ts": {
    why: "admin read: summarizeReviewSpendByDay imports only REVIEW_JOB_CEILING_USD from rowReviewAdvisor, no send",
    imports: [
      "../../../../lib/server/reviewSpendDaily:summarizeReviewSpendByDay",
    ],
  },
  "src/app/api/admin/smoke/route.ts": {
    why: "admin paid screen: runSmokeTests sends only through tregClient.executeTregCall (no-caller \"plain\", D-0614(1)); never refused",
    imports: [
      "../../../../functions/shared/smokeTest:runSmokeTests",
    ],
  },
  "src/app/api/admin/treg-keys/route.ts": {
    why: "admin paid screen: the key check sends only through tregClient.executeTregCall (no-caller \"plain\", D-0614(1)); never refused",
    imports: [
      "@/lib/server/tregPoolAdmin:addPoolKey",
      "@/lib/server/tregPoolAdmin:adoptMainKey",
      "@/lib/server/tregPoolAdmin:checkPastedKey",
      "@/lib/server/tregPoolAdmin:checkPoolKeyNow",
      "@/lib/server/tregPoolAdmin:loadPoolOverview",
      "@/lib/server/tregPoolAdmin:refreshPoolKeys",
      "@/lib/server/tregPoolAdmin:removePoolKey",
      "@/lib/server/tregPoolAdmin:replacePoolKey",
      "@/lib/server/tregPoolAdmin:setActivePoolKey",
      "@/lib/server/tregPoolAdmin:setPoolChain",
      "@/lib/server/tregPoolAdmin:setPoolRollout",
      "@/lib/server/tregPoolAdmin:setPoolSettings",
    ],
  },
  "src/app/api/jobs/[id]/artifacts/route.ts": {
    why: "customer download: file generators (csv/xlsx/pdf) only, no send",
    imports: [
      "@/functions/shared/fileGenerators:generateCsvReport",
      "@/functions/shared/fileGenerators:generateExcelReport",
      "@/functions/shared/fileGenerators:generatePdfReport",
    ],
  },
  "src/app/api/jobs/[id]/download/route.ts": {
    why: "customer download: file generators and the delivered-workbook shaper only, no send",
    imports: [
      "@/functions/shared/fileGenerators:FileShapeError",
      "@/functions/shared/fileGenerators:generateCsvReport",
      "@/functions/shared/fileGenerators:generateExcelReport",
      "@/functions/shared/fileGenerators:generatePdfReport",
      "@/functions/shared/fileGenerators:generateShapedExcelReport",
      "@/functions/shared/fileGenerators:shapedPayload",
      "@/lib/server/shapeDeliveredDownload:shapedDeliveryResponse",
    ],
  },
  "src/app/api/jobs/[id]/methodology/route.ts": {
    why: "customer download: methodology text and pdf generators only, no send",
    imports: [
      "@/functions/shared/fileGenerators:generateMethodologyText",
      "@/functions/shared/fileGenerators:generatePdfReport",
      "@/lib/agentMission/methodology/pdf:renderMethodologyPdf",
    ],
  },
  "src/app/api/llm-enabled/route.ts": {
    why: "flag read: isLlmEnabledRuntime reads env and settings, no send",
    imports: [
      "@/functions/shared/llmClient:isLlmEnabledRuntime",
    ],
  },
};

function senderImports(entry: string): string[] {
  const senders = new Set(SENDERS);
  const out: string[] = [];
  for (const { spec, names } of valueImports(entry)) {
    const r = resolve(entry, spec);
    if (!r) continue;
    if (![...closure(r)].some((f) => senders.has(f))) continue;
    for (const n of names) out.push(`${spec}:${n}`);
  }
  return [...new Set(out)].sort();
}
function reaching(): string[] {
  const senders = new Set(SENDERS);
  return ENTRIES.filter((e) => [...closure(e)].some((f) => senders.has(f))).map(rel).sort();
}

describe("PR-B6 / HoCR C4: every website entry that reaches a gated sender has a caller or a reviewed no-caller import list", () => {
  it("the gated senders are exactly the 8 reviewed files", () => {
    expect(SENDERS.map(rel).sort()).toEqual([...EXPECTED_SENDERS].sort());
  });

  it("every entry that reaches a sender is a reviewed caller entry or a reviewed no-caller entry; no list entry is stale", () => {
    expect(reaching()).toEqual([...Object.keys(CALLER_ENTRIES), ...Object.keys(REVIEWED)].sort());
  });

  it("each caller entry sets a caller with withPaidCaller(, and no reviewed no-caller entry does (move it to the caller list instead)", () => {
    for (const e of Object.keys(CALLER_ENTRIES)) expect(stripComments(readFileSync(path.join(ROOT, e), "utf8")), e).toMatch(/\bwithPaidCaller\(/);
    for (const e of Object.keys(REVIEWED)) expect(stripComments(readFileSync(path.join(ROOT, e), "utf8")), e).not.toMatch(/\bwithPaidCaller\(/);
  });

  it.each(Object.entries(REVIEWED))("%s: its value imports that lead to a sender are exactly the reviewed names (a new name needs a review)", (entry, { imports }) => {
    expect(senderImports(path.join(ROOT, entry))).toEqual([...imports].sort());
  });
});

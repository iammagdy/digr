import { randomUUID } from "node:crypto";
import providerMetadata from "../../../data/capabilities/provider-metadata.json";
import { executeTregCall, maxTregAttempts, type TregCallOptions, type TregCallResult } from "../../functions/shared/tregClient";
import { callMoney, createJobCallBudget } from "./callBudget";
import { billRequestCapUsd } from "../treg/billRows";
import { classifyTregCharge } from "./tregCharge";
import { runSensitiveCall } from "./sensitiveAccess";
import { blockedEndpointReason } from "../treg/blockList";
import { loadTregCatalog, type CatalogEndpoint, type TregCatalog } from "../treg/catalog";
import { categoryOf, policyRuleOf } from "../treg/dataPolicy";
import { hintsOf, readShape } from "../treg/shapeReader";
import { callEstimateUsd, unitCost } from "../modelPlanner/pricing";
import { COMPANY_DOMAIN_ONLY_ENDPOINTS, EMAIL_REVERSE_ORDER, NO_WATERFALL_ENDPOINTS, PHONE_REVERSE_ORDER, US_ONLY_PHONE_ENDPOINTS, isCompanyDomainEmail } from "../treg/reverseOrder";
import { emptyIdentity, isUsefulIdentity, mergeFields, type LookupFields, type LookupIdentity } from "../adminLookupResult";

/**
 * The ADMIN REVERSE LOOKUP: the admin types a phone number or an email address. The order of the endpoints comes from live evidence (src/lib/treg/reverseOrder.ts): an e-mail goes through
 * the e-mail list in order and stops at the first USEFUL answer («بحث أعمق» continues and merges the fields of the next answers, each field keeping its source); a phone number runs only
 * the FREE endpoints by default, and a paid one only after the admin confirmed its price (with a warning when its coverage of the number's country is unproven). It shows name, company,
 * title, profile link and country, and the real cost in USD (this screen is admin-only). No customer points are used. Every lookup is written to the same audit log as every sensitive call,
 * and a daily cost cap stops the day's spending.
 */
export const ADMIN_LOOKUP_DAILY_CAP_USD = 2;
export const ADMIN_LOOKUP_COST_MARKER = "admin_lookup";
export const ADMIN_LOOKUP_JOB_PREFIX = "adminlookup_";
/** The purpose every admin lookup carries in the audit log (the day's admin spend is read back from the rows that carry it). */
export const ADMIN_LOOKUP_PURPOSE = "admin reverse lookup";

export type LookupKind = "phone" | "email" | "social_url";

interface AdminOnlyInputSpec {
  param: string;
  hosts?: string[];
  pathPrefixes?: string[];
}

interface AdminOnlyLookupSpec {
  id: string;
  inputs: Partial<Record<LookupKind, AdminOnlyInputSpec>>;
  maxUsdPerCall: number;
  waterfall?: boolean;
}

function readAdminOnlySpecs(): AdminOnlyLookupSpec[] {
  const block = (providerMetadata as { treg?: { reverseLookup?: { adminOnly?: AdminOnlyLookupSpec[] } } })?.treg?.reverseLookup?.adminOnly;
  return Array.isArray(block) ? block : [];
}

function socialUrlMatchesSpec(rawUrl: string, spec: AdminOnlyInputSpec | undefined): string | null {
  if (!spec?.hosts?.length || !spec.pathPrefixes?.length) return null;
  let u: URL;
  try { u = new URL(rawUrl.trim()); } catch { return null; }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  const host = u.hostname.toLowerCase();
  const allowedHosts = new Set(spec.hosts.map((h) => h.toLowerCase()));
  if (!allowedHosts.has(host)) return null;
  const pathname = u.pathname.replace(/\/+$/, "");
  const matched = spec.pathPrefixes.find((p) => {
    const clean = p.endsWith("/") ? p : `${p}/`;
    return pathname.toLowerCase().startsWith(clean.toLowerCase()) && pathname.length > clean.length;
  });
  if (!matched) return null;
  return `https://${host}${pathname}`;
}

export function classifyLookupInput(raw: unknown): { kind: LookupKind; value: string } | null {
  const text = String(raw ?? "").trim();
  if (/^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/.test(text)) return { kind: "email", value: text.toLowerCase() };
  const digits = text.replace(/[^\d]/g, "");
  if (/^[+\d\s().-]{7,20}$/.test(text) && digits.length >= 7 && digits.length <= 15) return { kind: "phone", value: `${text.startsWith("+") ? "+" : ""}${digits}` };
  for (const spec of readAdminOnlySpecs()) {
    const normalized = socialUrlMatchesSpec(text, spec.inputs.social_url);
    if (normalized) return { kind: "social_url", value: normalized };
  }
  return null;
}

export interface LookupCandidate { id: string; paramName: string; costUsd: number; estimateUsd: number; okRate: number | null; /** The countries the catalog's own text limits this endpoint to (["US"] for «a US phone number»), or null when it states none. */ countries: string[] | null; /** Costs money (a free endpoint costs nothing and may run without a confirmation). */ paid: boolean; confirm?: boolean; waterfall?: boolean; hosts?: string[]; pathPrefixes?: string[] }

/** Calling codes of the countries the admin is likely to look up (longest match first); «US» covers +1. */
const CALLING_CODES: Array<[string, string]> = [["971", "AE"], ["966", "SA"], ["962", "JO"], ["965", "KW"], ["974", "QA"], ["973", "BH"], ["968", "OM"], ["961", "LB"], ["964", "IQ"], ["963", "SY"], ["967", "YE"], ["970", "PS"], ["212", "MA"], ["213", "DZ"], ["216", "TN"], ["218", "LY"], ["249", "SD"], ["20", "EG"], ["44", "GB"], ["33", "FR"], ["49", "DE"], ["91", "IN"], ["90", "TR"], ["39", "IT"], ["34", "ES"], ["1", "US"]];

/** The country of a phone number written with its international prefix («+20…», «0020…»); null when the number carries none (a local number: the country is not guessed). */
export function phoneCountry(value: string): string | null {
  const digits = String(value ?? "").replace(/[^\d]/g, "");
  const international = String(value ?? "").trim().startsWith("+") ? digits : digits.startsWith("00") ? digits.slice(2) : null;
  if (!international) return null;
  for (const [code, country] of CALLING_CODES) if (international.startsWith(code)) return country;
  return null;
}

/** The countries a catalog endpoint is limited to, read from its own words («Look up a professional profile from a US phone number»). Null when its text names no limit. */
export function endpointCountries(e: Pick<CatalogEndpoint, "name" | "summary" | "inputs">): string[] | null {
  const text = [e.name, e.summary, ...e.inputs.map((i) => i.note)].filter(Boolean).join(" . ");
  if (/\b(?:US|U\.S\.|USA|United States)(?:-based)?\s+(?:phone|mobile|number|numbers|only)\b|\b(?:phone|mobile)\s+numbers?\s+(?:in|of|from)\s+the\s+(?:US|United States)\b|\bUS(?:\/Canada)?\s+(?:and Canada\s+)?only\b/i.test(text)) return ["US"];
  return null;
}

/** Can this endpoint serve a number of this country? Unknown country (a local number) or no stated limit: yes. */
export function coversCountry(countries: string[] | null, country: string | null): boolean {
  if (!countries || !country) return true;
  return countries.includes(country) || (countries.includes("US") && country === "CA");
}

const REVERSE_RULES = new Set(["S2_reverse_lookup", "S3_identity_resolve", "S5_enrich_by_email", "S4_person_lookup"]);

function paramFor(endpoint: CatalogEndpoint, kind: LookupKind): string | null {
  const strings = endpoint.inputs.filter((i) => /^(string|str|url|any)?$/i.test(String(i.type ?? "")) || i.type === null);
  const required = strings.filter((i) => i.required);
  const byName = (re: RegExp) => (required.length > 0 ? required : strings).find((i) => re.test(i.name));
  const hit = kind === "phone" ? byName(/phone|mobile|number|msisdn/i) : byName(/e-?mail/i);
  if (hit) return hit.name;
  // PHASE 5, INPUT COMPATIBILITY: the one required input of another endpoint takes the typed value only when its name is a GENERIC search input (search, query, q, input, value, …). An input that names
  // another kind of value (a person's name, a profile link, a domain, a handle, the other of phone/e-mail) would be sent a value it does not take: a paid call with the wrong input, never made.
  if (required.length !== 1) return null;
  const only = required[0].name;
  if (OTHER_VALUE_INPUT.test(only) || (kind === "phone" ? /e-?mail/i.test(only) : /phone|mobile|msisdn/i.test(only))) return null;
  return only;
}

/** Input names that carry a value of another kind than the phone or e-mail the admin typed. */
const OTHER_VALUE_INPUT = /(^|_)(name|full_?name|first_?name|last_?name|given_?name|family_?name|linkedin|profile|url|link|domain|website|company|username|handle|id|uuid|slug)($|_)/i;

/**
 * The reverse-lookup endpoints for this kind of input IN THE ORDER LIVE EVIDENCE GAVE (src/lib/treg/reverseOrder.ts): the listed ones first, in their order; any other priceable reverse-lookup
 * endpoint the catalog gained since comes after them, cheapest first. Only the endpoints that need nothing but the one value the admin typed are listed.
 */
export function lookupCandidates(kind: LookupKind, catalog: TregCatalog = loadTregCatalog(), policyRule: (id: string) => string | null = policyRuleOf): LookupCandidate[] {
  const build = (e: CatalogEndpoint): LookupCandidate | null => {
    // a catalog price of exactly 0 (a free endpoint, which the planner cannot SELL) is fine for the admin's own lookup
    const free = e.cost?.usd === 0 && e.cost?.failed_or_empty_billed !== undefined && !(e.kind === "routed");
    const cost = free ? { usd: 0, unit: "call" as const, basis: "catalog" as const } : unitCost(e, catalog);
    const param = paramFor(e, kind);
    if (!cost || !param) return null;
    if (e.inputs.some((i) => i.required && i.name !== param)) return null; // needs more than the one value the admin typed
    const ok = (e.observed as { ok_rate?: number } | null)?.ok_rate;
    return { id: e.id, paramName: param, costUsd: cost.usd, estimateUsd: free ? 0 : callEstimateUsd(cost, 1), okRate: typeof ok === "number" ? ok : null, countries: kind === "phone" ? endpointCountries(e) : null, paid: cost.usd > 0 };
  };
  const listed = kind === "phone" ? PHONE_REVERSE_ORDER : kind === "email" ? EMAIL_REVERSE_ORDER : [];
  const out: LookupCandidate[] = [];
  for (const id of listed) { const e = catalog.byId.get(id); const c = e ? build(e) : null; if (c) out.push(c); }

  const adminOnly: LookupCandidate[] = [];
  const adminOnlyIds = new Set<string>();
  for (const spec of readAdminOnlySpecs()) {
    const inSpec = spec.inputs[kind];
    if (!inSpec?.param || listed.includes(spec.id) || adminOnlyIds.has(spec.id)) continue;
    const e = catalog.byId.get(spec.id);
    if (!e || blockedEndpointReason(e.id, e.scope ?? null)) continue;
    if (!e.inputs.some((i) => i.name === inSpec.param)) continue;
    if (e.inputs.some((i) => i.required && i.name !== inSpec.param)) continue;
    const costUsd = Number(spec.maxUsdPerCall);
    if (!Number.isFinite(costUsd) || !(costUsd > 0)) continue;
    const ok = (e.observed as { ok_rate?: number } | null)?.ok_rate;
    adminOnlyIds.add(spec.id);
    adminOnly.push({
      id: e.id,
      paramName: inSpec.param,
      costUsd,
      estimateUsd: costUsd,
      okRate: typeof ok === "number" ? ok : null,
      countries: null,
      paid: true,
      confirm: true,
      waterfall: spec.waterfall ?? true,
      ...(inSpec.hosts ? { hosts: inSpec.hosts } : {}),
      ...(inSpec.pathPrefixes ? { pathPrefixes: inSpec.pathPrefixes } : {}),
    });
  }
  if (kind === "social_url") return adminOnly;

  const others: LookupCandidate[] = [];
  for (const e of catalog.endpoints) {
    if (listed.includes(e.id) || adminOnlyIds.has(e.id) || categoryOf(e.id) !== "sensitive") continue;
    const rule = policyRule(e.id);
    if (!rule || !REVERSE_RULES.has(rule)) continue;
    const phoneEndpoint = /phone|mobile/i.test(e.id);
    if (kind === "phone" ? !phoneEndpoint : phoneEndpoint) continue;
    const c = build(e);
    if (c) others.push(c);
  }
  others.sort((a, b) => a.costUsd - b.costUsd || (b.okRate ?? 0) - (a.okRate ?? 0) || a.id.localeCompare(b.id));
  return [...out, ...adminOnly, ...others];
}

/** What the screen shows for one candidate before anything runs. */
export interface LookupPlanEntry {
  id: string; paramName: string; usd: number; paid: boolean;
  /** auto: runs by itself; confirm: runs only after the admin confirmed its price; skipped: not for this input. */
  state: "auto" | "confirm" | "skipped";
  /** Arabic, for the screen: why it is skipped. */
  skipReasonAr?: string;
  /** Arabic: the warning shown with the price (coverage of the number's country unproven, or a US-only service for a number elsewhere). */
  warningAr?: string;
}

/** The plan for one input: every candidate in order with its state. A free-mailbox address skips the company-only endpoint; a paid phone or admin-only endpoint waits for the admin's confirmation; the US-only one is never automatic. */
export function lookupPlan(kind: LookupKind, value: string, catalog: TregCatalog = loadTregCatalog(), policyRule: (id: string) => string | null = policyRuleOf): LookupPlanEntry[] {
  const country = kind === "phone" ? phoneCountry(value) : null;
  const candidates = kind === "social_url"
    ? lookupCandidates(kind, catalog, policyRule).filter((c) => socialUrlMatchesSpec(value, { param: c.paramName, hosts: c.hosts, pathPrefixes: c.pathPrefixes }) !== null)
    : lookupCandidates(kind, catalog, policyRule);
  return candidates.map((c): LookupPlanEntry => {
    const base = { id: c.id, paramName: c.paramName, usd: c.estimateUsd, paid: c.paid };
    if (kind === "social_url") return { ...base, state: "confirm" };
    if (kind === "email") {
      if (COMPANY_DOMAIN_ONLY_ENDPOINTS.includes(c.id) && !isCompanyDomainEmail(value)) return { ...base, state: "skipped", skipReasonAr: "يجيب عن الشركات فقط، وهذا بريد على نطاق عام (outlook وgmail وأمثالهما)" };
      if (c.confirm) return { ...base, state: "confirm" };
      return { ...base, state: "auto" };
    }
    if (!coversCountry(c.countries, country)) return { ...base, state: "skipped", skipReasonAr: `هذه الخدمة محدودة بحسب كتالوجها بأرقام ${c.countries?.join("/")}` };
    const usOnly = US_ONLY_PHONE_ENDPOINTS.includes(c.id);
    const proven = Boolean(country && c.countries?.includes(country)) || (usOnly && country === "US");
    const warningAr = usOnly && country !== "US"
      ? "هذه الخدمة للأرقام الأمريكية، ولا تُشغَّل تلقائيًا لرقم من خارج أمريكا؛ تغطيتها لدولة هذا الرقم غير مثبتة"
      : !proven && c.paid ? "تغطية هذه الخدمة لدولة هذا الرقم غير مثبتة" : undefined;
    if (!c.paid) return { ...base, state: "auto" };
    return { ...base, state: "confirm", ...(warningAr ? { warningAr } : {}) };
  });
}

const pick = (row: Record<string, unknown>, re: RegExp, valid: (v: unknown) => boolean): string => {
  const walk = (value: unknown, depth: number): string => {
    if (depth > 3 || value === null || typeof value !== "object") return "";
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (re.test(k) && valid(v)) return String(v).slice(0, 160);
    }
    for (const v of Object.values(value as Record<string, unknown>)) { const found = walk(v, depth + 1); if (found) return found; }
    return "";
  };
  return walk(row, 0);
};
const isText = (v: unknown) => typeof v === "string" && v.trim().length > 0;
const isLink = (v: unknown) => typeof v === "string" && /^https?:\/\//i.test(v.trim());
const isEmailText = (v: unknown) => typeof v === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v.trim());
const isPhoneText = (v: unknown) => typeof v === "string" && /^[+\d][\d\s().-]{5,24}$/.test(v.trim()) && v.replace(/\D/g, "").length >= 7;

function extractContacts(row: Record<string, unknown>): { workEmail: string; personalEmail: string; phone: string } {
  let workEmail = pick(row, /^(work_?e-?mail|business_?e-?mail|corporate_?e-?mail|professional_?e-?mail|company_?e-?mail)$/i, isEmailText).trim().toLowerCase();
  let personalEmail = pick(row, /^(personal_?e-?mail|private_?e-?mail|home_?e-?mail)$/i, isEmailText).trim().toLowerCase();
  const assignEmail = (raw: string, hintType = "") => {
    const clean = raw.trim().toLowerCase();
    if (!isEmailText(clean)) return;
    if (/personal|private|home/i.test(hintType)) { if (!personalEmail) personalEmail = clean; return; }
    if (/work|business|corporate|professional/i.test(hintType)) { if (!workEmail) workEmail = clean; return; }
    if (isCompanyDomainEmail(clean)) { if (!workEmail) workEmail = clean; }
    else if (!personalEmail) personalEmail = clean;
  };
  let phone = pick(row, /^(phone|phone_?number|mobile|mobile_?number|direct_?phone|work_?phone|cell)$/i, isPhoneText).trim();
  const scan = (node: unknown, depth: number) => {
    if (depth > 3 || !node || typeof node !== "object") return;
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      if (/^e-?mails?$/i.test(k)) {
        if (typeof v === "string") assignEmail(v);
        else if (Array.isArray(v)) {
          for (const item of v) {
            if (typeof item === "string") assignEmail(item);
            else if (item && typeof item === "object") {
              const rec = item as Record<string, unknown>;
              const addr = [rec.email, rec.value, rec.address].find(isEmailText);
              if (typeof addr === "string") assignEmail(addr, String(rec.type ?? rec.kind ?? ""));
            }
          }
        }
      } else if (/^phones?$/i.test(k) && !phone && Array.isArray(v)) {
        for (const item of v) {
          if (isPhoneText(item)) { phone = String(item).trim().slice(0, 160); break; }
          if (item && typeof item === "object") {
            const rec = item as Record<string, unknown>;
            const num = [rec.phone, rec.number, rec.phone_number, rec.value].find(isPhoneText);
            if (typeof num === "string") { phone = num.trim().slice(0, 160); break; }
          }
        }
      } else if (v && typeof v === "object") scan(v, depth + 1);
    }
  };
  scan(row, 0);
  if (!workEmail || !personalEmail) {
    const generic = pick(row, /^(e-?mail|e-?mail_?address|primary_?e-?mail)$/i, isEmailText);
    if (generic) assignEmail(generic);
  }
  return { workEmail: workEmail.slice(0, 160), personalEmail: personalEmail.slice(0, 160), phone: phone.slice(0, 160) };
}

/** Name, company, title, contact fields, profile link and country read from the first row of an answer (admin screen only). A brand record (branddev) is about the COMPANY: its title is the company's name, never a job title. */
export function extractIdentity(row: Record<string, unknown> | undefined, endpointId = ""): LookupIdentity {
  if (!row) return emptyIdentity();
  const country = pick(row, /^(country|country_?name|country_?code|location_?country)$/i, isText) || pick(row, /^location$/i, isText);
  if (/^branddev\./.test(endpointId)) {
    return { ...emptyIdentity(), company: pick(row, /^(title|name|brand_?name|company_?name|company)$/i, isText), profileUrl: pick(row, /^(linkedin|linkedin_?url|url|domain)$/i, isLink), country };
  }
  const first = pick(row, /^(first_?name|given_?name)$/i, isText), last = pick(row, /^(last_?name|family_?name|surname)$/i, isText);
  const contacts = extractContacts(row);
  return {
    name: pick(row, /^(full_?name|name|display_?name|person_?name)$/i, isText) || [first, last].filter(Boolean).join(" "),
    company: pick(row, /^(company|company_?name|employer|organi[sz]ation|current_?company)$/i, isText),
    title: pick(row, /^(title|job_?title|headline|position|current_?title|role)$/i, isText),
    ...contacts,
    profileUrl: pick(row, /(linkedin|profile)_?(url|link)?$|^url$|^link$/i, isLink),
    country,
  };
}

/** What one attempt did, for the admin screen only. */
export interface LookupAttempt {
  endpointId: string;
  outcome: "found" | "no_data" | "failed" | "skipped_country" | "skipped" | "needs_confirmation" | "cap";
  costUsd: number;
  /** English, internal: why it was skipped or what went wrong. */
  note: string;
  /** PHASE 5: the answer held SEVERAL different people (by name): the first is shown, and it is NOT a confirmed match. */
  ambiguous?: boolean;
  /** TREG call id (`x-treg-call-id`) when TREG answered. */
  tregCallId?: string;
}

/** PHASE 5: how many DIFFERENT people (by normalized name) the rows of one answer describe. A brand record is about a company, never counted. */
export function distinctPeopleIn(rows: ReadonlyArray<Record<string, unknown>>, endpointId = ""): number {
  if (/^branddev\./.test(endpointId)) return 0;
  const names = new Set<string>();
  for (const r of rows.slice(0, 20)) { const n = extractIdentity(r, endpointId).name.toLowerCase().replace(/\s+/g, " ").trim(); if (n) names.add(n); }
  return names.size;
}

type Identity = ReturnType<typeof extractIdentity>;

export type AdminLookupOutcome =
  | { ok: true; endpointId: string; costUsd: number; identity: Identity; fields: LookupFields; found: boolean; depth: number; hasDeeper: boolean; spentTodayUsd: number; capUsd: number; attempts: LookupAttempt[] }
  | { ok: false; reason: "bad_input" | "no_endpoint" | "daily_cap" | "no_deeper" | "failed" | "audit_unavailable"; spentTodayUsd: number; capUsd: number; costUsd?: number; hasDeeper?: boolean; attempts?: LookupAttempt[] };

const utcDayStart = (now: Date): string => `${now.toISOString().slice(0, 10)}T00:00:00.000Z`;

/**
 * What the admin lookups spent today (UTC), from the audit log: every lookup writes its real cost there (provider_costs cannot hold it: its job id must be a real job). Null when the
 * log cannot be read.
 */
export async function readAdminLookupSpendToday(client: any, now: Date = new Date()): Promise<number | null> {
  if (typeof client?.from !== "function") return null;
  try {
    const { data, error } = await client.from("sensitive_lookup_audit").select("cost_usd,purpose,is_admin,created_at").eq("purpose", ADMIN_LOOKUP_PURPOSE).gte("created_at", utcDayStart(now)).lt("created_at", new Date(new Date(utcDayStart(now)).getTime() + 86_400_000).toISOString());
    if (error || !Array.isArray(data)) return null;
    return data.reduce((s: number, r: any) => s + Math.max(0, Number(r.cost_usd) || 0), 0);
  } catch { return null; }
}

/**
 * PHASE 5: the day's cap is read ONLY from the audit log, never from the memory of one process (a second Vercel instance, a cold start or a restart had its own memory and could spend the
 * cap again). The function stays exported for the tests that reset state between cases; there is nothing left to reset.
 */
export function resetAdminLookupMemoryForTesting(): void { /* no process-local spend state */ }

/** A floor for the audit reservation of an attempt whose money is not yet known (kept for callers that name the amount); the attempt itself reserves `callMoney`'s hold (DT-20261119-11 D4). */
export const lookupReserveUsd = (entryUsd: number): number => Number(Math.max(entryUsd, 0.001).toFixed(6));

type CallFn = (o: TregCallOptions) => Promise<TregCallResult>;

export type AttemptResult =
  | { ok: true; attempt: LookupAttempt; identity: Identity; fields: LookupFields; found: boolean; spentTodayUsd: number; capUsd: number }
  | { ok: false; reason: "bad_input" | "unknown_endpoint" | "skipped" | "needs_confirmation" | "daily_cap" | "audit_unavailable" | "refused"; attempt?: LookupAttempt; priceUsd?: number; warningAr?: string; spentTodayUsd: number; capUsd: number };

/**
 * ONE attempt: one endpoint of the plan for this input. A skipped endpoint is never called; a paid phone endpoint is called only when `confirmedUsd` is at least its catalog price (the admin
 * saw the price and the warning); the day's cap, the audit row and the sensitive-access checks all apply. The fields of the answer are merged INTO `previous` (an earlier field is never replaced).
 */
export async function runLookupAttempt(input: {
  client: any; adminId: string; text: string; endpointId: string; confirmedUsd?: number; previous?: LookupFields; catalog?: TregCatalog; call?: CallFn; now?: Date; policyRule?: (id: string) => string | null;
}): Promise<AttemptResult> {
  const now = input.now ?? new Date();
  const capUsd = ADMIN_LOOKUP_DAILY_CAP_USD;
  const parsed = classifyLookupInput(input.text);
  if (!parsed) return { ok: false, reason: "bad_input", spentTodayUsd: 0, capUsd };
  // FAIL CLOSED (Phase 5): a day whose spend cannot be read from the audit log is a day nothing is called
  const fromDb = await readAdminLookupSpendToday(input.client, now);
  if (fromDb === null) return { ok: false, reason: "audit_unavailable", spentTodayUsd: 0, capUsd };
  const spent = fromDb;
  const catalog = input.catalog ?? loadTregCatalog();
  const policyFn = input.policyRule ?? policyRuleOf;
  const candidates = lookupCandidates(parsed.kind, catalog, policyFn);
  const candidate = candidates.find((c) => c.id === input.endpointId);
  const plan = lookupPlan(parsed.kind, parsed.value, catalog, policyFn);
  const entry = plan.find((p) => p.id === input.endpointId);
  const endpoint = catalog.byId.get(input.endpointId);
  if (!entry || !endpoint) return { ok: false, reason: "unknown_endpoint", spentTodayUsd: spent, capUsd };
  const skippedAttempt = (outcome: LookupAttempt["outcome"], note: string): LookupAttempt => ({ endpointId: entry.id, outcome, costUsd: 0, note });
  if (entry.state === "skipped") return { ok: false, reason: "skipped", attempt: skippedAttempt(/US|limited/.test(entry.skipReasonAr ?? "") ? "skipped_country" : "skipped", entry.skipReasonAr ?? "skipped"), spentTodayUsd: spent, capUsd };
  if (entry.state === "confirm" && !(Number(input.confirmedUsd) >= entry.usd - 1e-9)) return { ok: false, reason: "needs_confirmation", attempt: skippedAttempt("needs_confirmation", "a paid phone endpoint runs only after the admin confirmed its price"), priceUsd: entry.usd, ...(entry.warningAr ? { warningAr: entry.warningAr } : {}), spentTodayUsd: spent, capUsd };
  // THE MONEY OF THIS ATTEMPT (DT-20261119-11 D4): the day's money that is left, never above the amount the admin CONFIRMED for a paid phone endpoint (a higher amount needs a new confirmation), split over the requests the call can make. It is the header
  // AND the amount the audit row reserves before the call, so the day's cap holds across concurrent requests; no positive amount that covers the endpoint's price, no request.
  const dayLeft = capUsd - spent;
  // DT-20261219-treg-undercharge-sweep C6: a lookup is one call, so its unit price IS the call's estimate; a declared request cap (bill.request_cap_x) caps the header at that many times it (x >= 1 and the estimate >= 0.001, so the cap is never below the call's own bound)
  const est = Math.max(entry.usd, 0.001);
  const capped = billRequestCapUsd(endpoint, est);
  const money = callMoney(entry.state === "confirm" ? Math.min(Math.max(0, Number(input.confirmedUsd) || 0), dayLeft) : dayLeft, est, maxTregAttempts({}), capped !== null ? { perRequestCapUsd: capped } : {});
  if (!money) return { ok: false, reason: "daily_cap", attempt: skippedAttempt("cap", "the day's cap would be passed"), spentTodayUsd: spent, capUsd };
  const reserveUsd = money.holdUsd;

  const call = input.call ?? executeTregCall;
  const jobId = `${ADMIN_LOOKUP_JOB_PREFIX}${randomUUID().replace(/-/g, "")}`;
  const budget = createJobCallBudget({ ceilingUsd: Math.max(0, capUsd - spent), spentUsd: 0 });
  const value = parsed.value;
  let unknownCharge = false;
  let knownUsd = 0;
  let tregCallId = "";
  /**
   * THE HARD CAP, across processes and concurrent requests (Phase 5): the pending audit row is written WITH the reservation (`reserveUsd`), then the day's sum is read again. That sum
   * holds this row and every reservation or cost written before the read; if it passes the cap the row is marked refused and nothing is called. Of two requests racing, at least one
   * reads the other's row, so the cap holds (both may refuse: that errs on the side of no spend). An unreadable sum refuses too.
   */
  const afterAudit = async (): Promise<"daily_limit" | "audit_unavailable" | null> => {
    const total = await readAdminLookupSpendToday(input.client, now);
    if (total === null) return "audit_unavailable";
    return total > capUsd + 1e-9 ? "daily_limit" : null;
  };
  const out = await runSensitiveCall<TregCallResult>({
    client: input.client, account: { userId: input.adminId, access: { isAdmin: true, verifiedBusiness: false } }, endpointId: entry.id, params: { [entry.paramName]: value }, purpose: ADMIN_LOOKUP_PURPOSE, jobId, now,
    reserveUsd, requireAudit: true, afterAudit,
    call: async () => {
      const r = await call({ endpointId: entry.id, method: endpoint.method === "GET" ? "GET" : "POST", params: { [entry.paramName]: value }, userId: input.adminId, jobId, stepId: "lookup", page: 1,
        routeMaxCostUsd: money.perRequestUsd, ...(money.attempts === 1 ? { singleAttempt: true } : {}), timeoutMs: 15_000, endpointScope: endpoint.scope, callBudget: budget, callEstimateUsd: money.holdUsd, sensitiveAccess: { allowed: true },
        ...(NO_WATERFALL_ENDPOINTS.includes(entry.id) || candidate?.waterfall === false ? { routeWaterfall: false } : {}) });
      // A CUT OR UNREACHABLE CALL may have been billed after we stopped waiting: its charge is unknown and counts at the reservation, never 0
      // DT-20261119-11 F3: the shared reading of the charge (tregCharge.ts)
      const charge = classifyTregCharge(r);
      unknownCharge = !charge.known;
      knownUsd = charge.known ? charge.usd : 0;
      const rawCallId = typeof r.tregCallId === "string" ? r.tregCallId.trim() : "";
      tregCallId = rawCallId && !/^err_\d+$/.test(rawCallId) ? rawCallId.slice(0, 120) : "";
      return { result: r, costUsd: charge.known ? charge.usd : null, ok: r.ok, ...(tregCallId ? { jobId: `${jobId}:${tregCallId}` } : {}) };
    },
  });
  if (!out.ok) {
    if (out.refused === "audit_unavailable") return { ok: false, reason: "audit_unavailable", spentTodayUsd: spent, capUsd };
    if (out.refused === "daily_limit") return { ok: false, reason: "daily_cap", attempt: skippedAttempt("cap", "the day's cap would be passed (reservations included)"), spentTodayUsd: spent, capUsd };
    return { ok: false, reason: "refused", attempt: skippedAttempt("failed", `refused: ${String(out.refused)}`), spentTodayUsd: spent, capUsd };
  }
  const result = out.result;
  const costUsd = unknownCharge ? reserveUsd : knownUsd;
  const spentAfter = spent + costUsd;
  if (!result.ok) {
    const attempt: LookupAttempt = { endpointId: entry.id, outcome: "failed", costUsd, note: result.budgetStopped ? "stopped by the day's cap" : unknownCharge ? "no answer: the charge is unknown and is counted at its cap" : `HTTP ${result.httpStatus}${result.errorDetails ? `: ${String(result.errorDetails).slice(0, 100)}` : ""}`, ...(tregCallId ? { tregCallId } : {}) };
    return { ok: true, attempt, identity: extractIdentity(undefined), fields: input.previous ?? {}, found: false, spentTodayUsd: spentAfter, capUsd };
  }
  const reading = readShape(result.data, hintsOf(endpoint));
  const identity = extractIdentity(reading.rows[0], entry.id);
  const found = isUsefulIdentity(identity);
  const people = distinctPeopleIn(reading.rows, entry.id);
  const ambiguous = found && people > 1;
  const attempt: LookupAttempt = { endpointId: entry.id, outcome: found ? "found" : "no_data", costUsd, note: !found ? "the source answered with no data" : ambiguous ? `ambiguous: ${people} different people answered; the first is shown, not a confirmed match` : "", ...(ambiguous ? { ambiguous: true } : {}), ...(tregCallId ? { tregCallId } : {}) };
  return { ok: true, attempt, identity, fields: found ? mergeFields(input.previous, entry.id, identity) : input.previous ?? {}, found, spentTodayUsd: spentAfter, capUsd };
}

/**
 * The whole lookup in one call (the route's default when the screen does not drive the attempts one by one). The automatic candidates of the plan are tried IN ORDER, starting at the `depth`-th,
 * until one gives a USEFUL answer; the paid phone endpoints and the skipped ones are never tried here (they need the admin's confirmation, which only the attempt-by-attempt screen can give).
 * A «بحث أعمق» passes the fields found so far: the answers that follow are merged into them.
 */
export async function runAdminLookup(input: {
  client: any; adminId: string; text: string; depth?: number; previous?: LookupFields; catalog?: TregCatalog; call?: CallFn; now?: Date; policyRule?: (id: string) => string | null;
}): Promise<AdminLookupOutcome> {
  const now = input.now ?? new Date();
  const capUsd = ADMIN_LOOKUP_DAILY_CAP_USD;
  const parsed = classifyLookupInput(input.text);
  if (!parsed) return { ok: false, reason: "bad_input", spentTodayUsd: 0, capUsd };
  const fromDb = await readAdminLookupSpendToday(input.client, now);
  if (fromDb === null) return { ok: false, reason: "audit_unavailable", spentTodayUsd: 0, capUsd };
  const spentBefore = fromDb;
  const catalog = input.catalog ?? loadTregCatalog();
  const policyRule = input.policyRule ?? policyRuleOf;
  const all = lookupPlan(parsed.kind, parsed.value, catalog, policyRule);
  if (all.length === 0) return { ok: false, reason: "no_endpoint", spentTodayUsd: spentBefore, capUsd };
  const depth = Math.max(0, Math.floor(input.depth ?? 0));
  if (depth >= all.length) return { ok: false, reason: "no_deeper", spentTodayUsd: spentBefore, capUsd, hasDeeper: false };
  const attempts: LookupAttempt[] = [];
  let fields: LookupFields = input.previous ?? {};
  let total = 0;
  let spent = spentBefore;
  let lastIndex = depth - 1;
  let found = false;
  let lastIdentity: Identity = extractIdentity(undefined);
  let lastEndpoint = all[depth].id;
  let sawAnswer = false;
  for (let index = depth; index < all.length; index += 1) {
    const entry = all[index];
    lastIndex = index;
    if (entry.state === "skipped") { attempts.push({ endpointId: entry.id, outcome: /خدمة محدودة/.test(entry.skipReasonAr ?? "") ? "skipped_country" : "skipped", costUsd: 0, note: entry.skipReasonAr ?? "skipped" }); continue; }
    if (entry.state === "confirm") { attempts.push({ endpointId: entry.id, outcome: "needs_confirmation", costUsd: 0, note: "paid: runs only after the admin confirmed its price" }); continue; }
    const r = await runLookupAttempt({ client: input.client, adminId: input.adminId, text: input.text, endpointId: entry.id, previous: fields, catalog, call: input.call, now, policyRule });
    if (!r.ok) {
      if (r.reason === "audit_unavailable") return { ok: false, reason: "audit_unavailable", spentTodayUsd: spent, capUsd, attempts };
      if (r.attempt) attempts.push(r.attempt);
      if (r.reason === "daily_cap") break;
      continue;
    }
    attempts.push(r.attempt);
    total += r.attempt.costUsd;
    spent = r.spentTodayUsd;
    if (r.attempt.outcome !== "failed") sawAnswer = true;
    lastEndpoint = entry.id; lastIdentity = r.found ? r.identity : lastIdentity;
    fields = r.fields;
    if (r.found) { found = true; break; }
  }
  if (!sawAnswer) {
    const capped = attempts.some((a) => a.outcome === "cap");
    if (capped && !attempts.some((a) => a.outcome === "failed")) return { ok: false, reason: "daily_cap", spentTodayUsd: spent, capUsd, costUsd: total, hasDeeper: false, attempts };
    if (attempts.every((a) => a.outcome === "skipped" || a.outcome === "skipped_country" || a.outcome === "needs_confirmation")) return { ok: false, reason: "no_endpoint", spentTodayUsd: spent, capUsd, attempts };
    return { ok: false, reason: attempts.some((a) => a.outcome === "failed") ? "failed" : "no_endpoint", spentTodayUsd: spent, capUsd, costUsd: total, hasDeeper: false, attempts };
  }
  const hasDeeper = all.slice(lastIndex + 1).some((e) => e.state === "auto");
  return { ok: true, endpointId: lastEndpoint, costUsd: total, identity: lastIdentity, fields, found: found || Object.keys(fields).length > 0, depth: lastIndex, hasDeeper, spentTodayUsd: spent, capUsd, attempts };
}

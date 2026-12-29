import { linkIdentityOf, platformOfHost } from "./platformFacts";
import { createHash } from "node:crypto";
import { toArabicDigits } from "../arabicDigits";

/**
 * P0 (15 Nov 2026, msn_8824508f840f703dee69): «WITHOUT REPEATING WHAT YOU ALREADY GAVE ME» IS ENFORCED, NOT PROMISED.
 *
 * The customer asked «هل ممكن تتوسع اكتر في استخراج التغريدات من دون تكرار»: more of the SAME research, and nothing already delivered again. The chat model reads that intent (the brief's `exclude_delivered`, written by the model
 * from the whole conversation, never from a keyword list) and the chat SERVER records, on the new mission's card (`messages.plan.priorDelivery`, server-written: customers cannot write an assistant message's plan), the earlier missions
 * of this conversation. The worker then:
 *   1. at planning, verifies those missions are this customer's and delivered something, reads THEIR item stores, and builds the identities of every item they delivered (`deliveryKeysOf`: the item id and what the item's link names);
 *      the snapshot is written to the mission's private folder and pinned by its digest on the plan the customer approves, with one sentence on the card saying how many items are excluded;
 *   2. never chooses a previously delivered row as a planning sample, and never counts one as available;
 *   3. at execution loads exactly the approved snapshot (a missing or altered copy stops the mission before any call: fail closed) and refuses every row whose identity is in it: never delivered, never counted, never charged
 *      (the item store's reason `already_delivered`).
 * Nothing here changes a price or a balance: an excluded row is simply not a delivered row.
 */
export const PRIOR_DELIVERY_PATH = "inputs/prior-delivered.json";
export const PRIOR_DELIVERY_REASON = "already_delivered" as const;
/** The earlier missions one continuation may exclude (a conversation's own history; a safety bound, never reached in normal use). */
export const PRIOR_DELIVERY_MAX_MISSIONS = 20;
/** The identities kept (normally two per item: id and link). */
export const PRIOR_DELIVERY_MAX_KEYS = 100_000;

/**
 * `running`: earlier missions still executing (what they collected so far is excluded; what they collect later is not known yet). `unreadable`: earlier missions that delivered but whose items could not be read (an older storage).
 * Both are said on the card, so the customer never reads «nothing to exclude» when that is not known.
 */
export interface PriorDeliverySnapshot { v: 1; missions: string[]; items: number; keys: string[]; digest: string; running?: number; unreadable?: number }
/** What the APPROVED plan records: the digest of the exact snapshot, the missions and the items it excludes. Never the identities themselves (the plan text reaches models). */
export interface PlanPriorDelivery { digest: string; missions: number; items: number; running?: number; unreadable?: number }


/** The canonical identity of a link, or null. A post has one identity however its link is written (x.com or twitter.com, with or without www, a query string, a trailing slash, another spelling of the author's handle).
 * Any other link gives its PAGE (host and path); whether the query also names the item is decided per row (`linkReadOf`), never here. */
export function canonicalLinkOf(value: unknown): string | null {
  if (typeof value !== "string" || value.trim() === "") return null;
  let u: URL;
  try { u = new URL(value.trim()); } catch { return null; }
  const host = u.hostname.toLowerCase().replace(/^(?:www|m|mobile|web)\./, "");
  const platform = platformOfHost(host);
  const path = u.pathname.replace(/\/+$/, "");
  // how a link of this platform names ONE item (data/treg/platform_facts.json: its link rules); any other link is its host and path
  if (platform !== null) { const identity = linkIdentityOf(platform, u, host, path); if (identity !== null) return identity; }
  return `url:${host}${path}`;
}

/*
 * DT-20261227-trust-data A7f: TWO LINKS ON ONE PATH ARE DIFFERENT ITEMS ONLY WHEN BOTH CARRY THE NAMING PARAMETER WITH DIFFERENT VALUES. Some sites use one path for every item and name the item in the query,
 * so the path alone excluded every item of that site. No parameter, site or provider is known by name here: the only proof is the row itself (its own id is in its link's query).
 */
const paramKey = (page: string, p: [string, string]): string => `${page}?${new URLSearchParams([p]).toString()}`;

/** What one row's link says. `page` is null for a platform item link (its identity is exact) and for a row without a link; `namesId`: the keys are parameters that hold the row's own id. */
interface LinkRead { keys: string[]; page: string | null; params: Array<[string, string]>; site: string | null; namesId: boolean }
const NO_LINK: LinkRead = { keys: [], page: null, params: [], site: null, namesId: false };

/** A query value names the item when it is the row's own id, or ends with it after a mark that is no letter or digit («place_id:ID»). */
const valueNamesId = (value: string, id: string): boolean => value === id || (value.endsWith(id) && !/[\p{L}\p{N}]/u.test(value.charAt(value.length - id.length - 1)));
const ownIdOf = (row: Record<string, unknown>): string => String(row.id ?? "").trim();

/** How a row's first usable link names its item. A platform's own item rule wins. Else a query that holds the row's own id gives the page with THAT parameter only; else the page is the key (a changed tracking token is still the same page). */
function linkReadOf(row: Record<string, unknown>, id: string): LinkRead {
  for (const k of ["link", "url", "permalink"]) {
    const page = canonicalLinkOf(row[k]);
    if (!page) continue;
    if (!page.startsWith("url:")) return { ...NO_LINK, keys: [page] };
    const params = [...new URL(String(row[k]).trim()).searchParams.entries()];
    const site = page.slice(4).split("/")[0];
    const naming = id ? params.filter(([, value]) => valueNamesId(value, id)) : [];
    return { keys: naming.length > 0 ? naming.map((p) => paramKey(page, p)) : [page], page, params, site, namesId: naming.length > 0 };
  }
  return NO_LINK;
}

interface RowRead { keys: string[]; link: LinkRead }
function rowReadOf(row: Record<string, unknown>): RowRead {
  const id = ownIdOf(row);
  const link = linkReadOf(row, id);
  return { keys: [...new Set([...(id ? [`id:${id}`] : []), ...link.keys])], link };
}

/** The identities of one item: its id and what its link names (any one matching is the same item). */
export function deliveryKeysOf(row: Record<string, unknown>): string[] {
  return rowReadOf(row).keys;
}

const sameSite = (a: string, b: string): boolean => a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`);
/** The site roots of ONE mission that name no item: another row of it proves by its own id that the site is a catalogue. A company's own homepage stays an identity. */
function catalogueRootsOf(reads: ReadonlyArray<RowRead>): Set<string> {
  const catalogues = [...new Set(reads.filter((r) => r.link.namesId).map((r) => r.link.site!))];
  const roots = reads.filter(({ link }) => !link.namesId && link.page === `url:${link.site}` && catalogues.some((c) => sameSite(c, link.site!)));
  return new Set(roots.map((r) => r.link.page!));
}

const digestOf = (missions: ReadonlyArray<string>, keys: ReadonlyArray<string>): string => createHash("sha256").update(JSON.stringify({ missions, keys })).digest("hex");

/** The snapshot of what earlier missions delivered (their accepted items), deterministic: the same missions and items give the same digest. */
export function priorDeliverySnapshotOf(missions: ReadonlyArray<{ id: string; rows: ReadonlyArray<Record<string, unknown>> }>, caveats: { running?: number; unreadable?: number } = {}): PriorDeliverySnapshot {
  const ids = [...new Set(missions.map((m) => m.id))].sort();
  const keys = new Set<string>();
  let items = 0;
  for (const m of missions) {
    const reads = m.rows.map(rowReadOf);
    const roots = catalogueRootsOf(reads);
    for (const { keys: all } of reads) {
      if (all.length === 0) continue;
      const kept = all.filter((k) => !roots.has(k));
      items += 1;
      // a row that would lose every identity keeps them all
      for (const k of kept.length > 0 ? kept : all) if (keys.size < PRIOR_DELIVERY_MAX_KEYS) keys.add(k);
    }
  }
  const sorted = [...keys].sort();
  return { v: 1, missions: ids, items, keys: sorted, digest: digestOf(ids, sorted), ...(caveats.running ? { running: caveats.running } : {}), ...(caveats.unreadable ? { unreadable: caveats.unreadable } : {}) };
}

/** The stored snapshot, read back; null when it is malformed or its digest does not match its content. */
export function parsePriorDeliverySnapshot(raw: unknown): PriorDeliverySnapshot | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  if (o.v !== 1 || !Array.isArray(o.missions) || !Array.isArray(o.keys) || typeof o.digest !== "string" || typeof o.items !== "number") return null;
  if (!o.missions.every((m) => typeof m === "string") || !o.keys.every((k) => typeof k === "string")) return null;
  const missions = o.missions as string[];
  const keys = o.keys as string[];
  if (digestOf(missions, keys) !== o.digest) return null;
  const n = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);
  return { v: 1, missions, items: o.items, keys, digest: o.digest, ...(n(o.running) ? { running: n(o.running) } : {}), ...(n(o.unreadable) ? { unreadable: n(o.unreadable) } : {}) };
}

export type PriorDeliveryMatcher = (row: Record<string, unknown>) => boolean;
/**
 * A row is excluded when its id, one of its keys, its page or any one of its parameters is stored, or when an earlier item on its page is named by a parameter its link does not carry
 * (the two cannot be told apart, so it is not delivered twice).
 */
export function priorDeliveryMatcherOf(snapshot: Pick<PriorDeliverySnapshot, "keys">): PriorDeliveryMatcher {
  const set = new Set(snapshot.keys);
  const named = new Map<string, Set<string>>();
  for (const k of set) {
    const at = k.startsWith("url:") ? k.indexOf("?") : -1;
    if (at < 0) continue;
    const page = k.slice(0, at);
    const name = [...new URLSearchParams(k.slice(at + 1)).keys()][0] ?? "";
    named.set(page, (named.get(page) ?? new Set<string>()).add(name));
  }
  return (row) => {
    const { keys, link: { page, params } } = rowReadOf(row);
    if (keys.some((k) => set.has(k))) return true;
    if (page === null) return false;
    if (set.has(page) || params.some((p) => set.has(paramKey(page, p)))) return true;
    return [...(named.get(page) ?? [])].some((n) => !params.some(([name]) => name === n));
  };
}

export const planPriorDeliveryOf = (s: PriorDeliverySnapshot): PlanPriorDelivery => ({ digest: s.digest, missions: s.missions.length, items: s.items, ...(s.running ? { running: s.running } : {}), ...(s.unreadable ? { unreadable: s.unreadable } : {}) });

const missionsAr = (n: number): string => `${toArabicDigits(n)} ${n === 1 ? "مهمة سابقة" : "مهام سابقة"}`;
/** The card's sentence (said once, with the numbers the snapshot holds; what is not known is said, never «nothing to exclude»). */
export function priorDeliveryLineAr(p: Pick<PlanPriorDelivery, "missions" | "items" | "running" | "unreadable">): string {
  const caveats = [
    ...(p.running ? [`${missionsAr(p.running)} ما زالت قيد التنفيذ: استبعدنا ما جُمع منها حتى الآن فقط، وما تجمعه بعد ذلك قد يتكرر`] : []),
    ...(p.unreadable ? [`تعذّر علينا قراءة ما سُلّم في ${missionsAr(p.unreadable)}، فلا نضمن عدم تكرار ما سُلّم فيها`] : []),
  ];
  const tail = caveats.length > 0 ? ` ${caveats.join("، و")}.` : "";
  if (p.items <= 0) return caveats.length > 0 ? `طلبت ألا يتكرر ما سلّمناه لك من قبل:${tail}` : "طلبت ألا يتكرر ما سلّمناه لك من قبل: لم نجد في هذه المحادثة عناصر سُلّمت لك سابقًا، فلا شيء يُستبعد.";
  return `طلبت ألا يتكرر ما سلّمناه لك من قبل: نستبعد ${toArabicDigits(p.items)} عنصرًا سُلّم لك في ${missionsAr(p.missions)} في هذه المحادثة، فلا يُسلَّم مرة أخرى ولا يُحتسب، وقد يكون الجديد أقل من العدد المطلوب.${tail}`;
}
/** The planning sample's sentence when some of what was read had been delivered before. */
export const priorDeliverySampleAr = (n: number): string => `من العينة التي قرأناها ${toArabicDigits(n)} سبق أن سلّمناه لك، فلم نختره ولم نحسبه.`;
/** The file's methodology / the closing sentence: why such an item is not in the file. */
export const PRIOR_DELIVERY_REASON_TEXT_AR = "سُلّم لك في مهمة سابقة";

/**
 * DT-20261213-trial-points C3 (PLAN §C5): THE SAMPLE'S PROOF. A trial sample's receipt binds the identities of each BILLABLE row it delivered (`sample_keys`: one sorted `deliveryKeysOf` list per row,
 * rows sorted by their first key) and their sha (`sample_keys_sha`: sha256 of that exact JSON). SQL `sample_terms` reads them; the continuation excludes exactly those items (`priorDeliveryFromProof`).
 * Deterministic: the same rows in any order give the same bytes. Fail closed: a row without an identity, one identity in two rows, two rows of one page that the matcher cannot tell apart, or more than 5,000 rows gives no proof (no continuation is offered).
 */
export const SAMPLE_PROOF_MAX_ROWS = 5_000;
export interface SampleProof { sample_keys: string[][]; sample_keys_sha: string }

const firstKeyOrder = (a: ReadonlyArray<string>, b: ReadonlyArray<string>): number => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
export const sampleKeysSha = (keys: ReadonlyArray<ReadonlyArray<string>>): string => createHash("sha256").update(JSON.stringify(keys)).digest("hex");

/** True when two rows of one page cannot be told apart by the matcher's own rule: every parameter that names one of them must be on each other row of the page, with another value. */
function samePageUnclear(reads: ReadonlyArray<RowRead>): boolean {
  const pages = new Map<string, LinkRead[]>();
  for (const { link } of reads) {
    if (link.page === null) continue;
    const rows = pages.get(link.page);
    if (rows) rows.push(link); else pages.set(link.page, [link]);
  }
  for (const [page, rows] of pages) {
    if (rows.length < 2) continue;
    if (rows.some((l) => !l.namesId)) return true;
    const naming = new Set(rows.flatMap((l) => l.keys));
    const names = new Set(rows.flatMap((l) => l.params.filter((p) => l.keys.includes(paramKey(page, p))).map(([name]) => name)));
    const carried = new Map<string, number>();
    for (const l of rows) {
      if ([...names].some((n) => !l.params.some(([name]) => name === n))) return true;
      for (const k of new Set(l.params.map((p) => paramKey(page, p)))) carried.set(k, (carried.get(k) ?? 0) + 1);
    }
    if ([...naming].some((k) => (carried.get(k) ?? 0) > 1)) return true;
  }
  return false;
}

/** The proof of these billable rows, or null (fail closed). */
export function sampleProofOf(rows: ReadonlyArray<Record<string, unknown>>): SampleProof | null {
  if (rows.length > SAMPLE_PROOF_MAX_ROWS) return null;
  const reads = rows.map(rowReadOf);
  const keys = reads.map((r) => [...r.keys].sort());
  const seen = new Set<string>();
  for (const k of keys) {
    if (k.length === 0) return null;
    for (const x of k) { if (seen.has(x)) return null; seen.add(x); }
  }
  if (samePageUnclear(reads)) return null;
  keys.sort(firstKeyOrder);
  return { sample_keys: keys, sample_keys_sha: sampleKeysSha(keys) };
}

/**
 * The prior-delivery snapshot of a sample's proof: what its continuation excludes. The same format and digest as `priorDeliverySnapshotOf` (digestOf: the missions and the sorted keys), so the existing
 * execution path loads and checks it unchanged. Null when the keys are not a proof's shape.
 */
export function priorDeliveryFromProof(keys: unknown, sourceId: string): PriorDeliverySnapshot | null {
  if (typeof sourceId !== "string" || sourceId === "" || !Array.isArray(keys) || keys.length > SAMPLE_PROOF_MAX_ROWS) return null;
  const flat = new Set<string>();
  for (const row of keys) {
    if (!Array.isArray(row) || row.length === 0 || !row.every((k) => typeof k === "string" && k !== "")) return null;
    for (const k of row as string[]) flat.add(k);
  }
  const missions = [sourceId];
  const sorted = [...flat].sort();
  return { v: 1, missions, items: keys.length, keys: sorted, digest: digestOf(missions, sorted) };
}

/**
 * Builds src/lib/servicesCatalog.ts (the ONE data module behind /services, the landing page and the chat's catalog map) from
 *   scripts/catalog/classification.json  one row per catalog line: the source's English label (never shown), its class and the Arabic name
 *   scripts/catalog/platforms.json       Arabic names and one-line descriptions of the sectors and platforms
 * Only the classes `read` and `core` are written to this module. `write`, `own`, `private` and `helper` lines are counted in
 * docs/services-catalog-classes.md and are not written here. The live /services page (src/lib/liveServicesCatalog.ts) reads the catalog itself: since D-0430 it
 * also lists a `private` line when the data policy marks its rule `listed` (src/lib/treg/dataPolicy.ts, isListableOnServices); `write`, `own` and `helper` never reach it.
 * Service slugs are opaque hashes (the source's endpoint names never leave this script).
 *
 * Run: npx tsx scripts/build-services-catalog.ts
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PROVEN_REGISTRY_SLUGS, REGISTRY_SERVICE_MAP, hasCodeExecutor, isProven } from "../src/lib/servicesAvailability";

type Cls = "read" | "core" | "write" | "own" | "private" | "helper";
interface Row { idx: number; sector: string; platform: string; key: string; en: string; cls: Cls; group: string; nameAr: string }
interface PlatformsFile { sectors: Record<string, { nameAr: string; descAr: string }>; platforms: Record<string, { nameAr: string; descAr: string }> }

const root = join(__dirname, "..");
const rows: Row[] = JSON.parse(readFileSync(join(root, "scripts/catalog/classification.json"), "utf8"));
const meta: PlatformsFile = JSON.parse(readFileSync(join(root, "scripts/catalog/platforms.json"), "utf8"));
/** One plain-Arabic sentence per shown service, keyed by `platform|nameAr` (scripts/catalog/explanations.json). A shown service without one fails the build. */
const explanations: Record<string, string> = JSON.parse(readFileSync(join(root, "scripts/catalog/explanations.json"), "utf8"));

/** The order groups are shown in inside a platform. */
const GROUP_ORDER = [
  "الأشخاص وصناع القرار", "بيانات التواصل المهنية", "الحسابات والملفات الشخصية", "المنشورات والمحتوى", "الفيديوهات والبث", "التعليقات والردود", "المتابعون والتفاعل",
  "البحث والاستكشاف", "الترندات والأكثر رواجًا", "الإعلانات والحملات", "المنتجات والأسعار", "التقييمات والمراجعات", "الشركات", "الأماكن والأنشطة التجارية",
  "المواقع وتحليل الويب", "الكلمات المفتاحية ونتائج البحث", "الأسواق والأسعار المالية", "الأبحاث والمعرفة", "المطورون والأكواد", "توليد الوسائط", "الإدارة والإعدادات",
];
const SECTOR_IDS: Record<string, string> = {};
const sectorOrder: string[] = [];
for (const row of rows) if (!(row.sector in SECTOR_IDS)) { sectorOrder.push(row.sector); SECTOR_IDS[row.sector] = `s${sectorOrder.length}`; }

const slugOf = (row: Row) => `${createHash("sha1").update(`${row.platform}|${row.key}|${row.idx}`).digest("hex").slice(0, 7)}`;

interface OutService { slug: string; nameAr: string; explainAr: string; group: string; core?: true }
interface OutPlatform { slug: string; nameAr: string; descAr: string; services: OutService[] }
interface OutSector { id: string; nameAr: string; descAr: string; platforms: OutPlatform[] }

const sectors: OutSector[] = [];
for (const sectorKey of sectorOrder) {
  const sectorMeta = meta.sectors[sectorKey];
  if (!sectorMeta) throw new Error(`no Arabic name for sector ${sectorKey}`);
  const platforms: OutPlatform[] = [];
  const platformOrder: string[] = [];
  for (const row of rows) if (row.sector === sectorKey && !platformOrder.includes(row.platform)) platformOrder.push(row.platform);
  for (const platformKey of platformOrder) {
    const platformMeta = meta.platforms[platformKey];
    if (!platformMeta) throw new Error(`no Arabic name for platform ${platformKey}`);
    const included = rows.filter((row) => row.platform === platformKey && (row.cls === "read" || row.cls === "core"));
    if (included.length === 0) continue;
    const byName = new Map<string, OutService>();
    for (const row of included) {
      const existing = byName.get(row.nameAr);
      if (existing) { if (row.cls === "core") existing.core = true; continue; }
      const explainAr = explanations[`${platformKey}|${row.nameAr}`];
      if (!explainAr) throw new Error(`no explanation for ${platformKey} | ${row.nameAr}`);
      byName.set(row.nameAr, { slug: slugOf(row), nameAr: row.nameAr, explainAr, group: row.group, ...(row.cls === "core" ? { core: true as const } : {}) });
    }
    const services = [...byName.values()].sort((a, b) => GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group));
    platforms.push({ slug: platformKey, nameAr: platformMeta.nameAr, descAr: platformMeta.descAr, services });
  }
  sectors.push({ id: SECTOR_IDS[sectorKey], nameAr: sectorMeta.nameAr, descAr: sectorMeta.descAr, platforms });
}

const q = (value: string) => JSON.stringify(value);
const lines: string[] = [];
lines.push(`/**
 * GENERATED by scripts/build-services-catalog.ts. Do not edit by hand: change scripts/catalog/*.json and run the script again.
 * The one data module of the public catalog: sector -> platform -> services. Arabic only; slugs are opaque and never shown.
 * Every number the pages show is computed from this data (see the helpers at the end); no count is typed by hand anywhere.
 */

export interface CatalogService {
  /** Opaque and stable; never shown. */
  slug: string;
  nameAr: string;
  /** One plain-Arabic sentence: what the service does and what it helps the customer do. No promise, number or status. */
  explainAr: string;
  group: string;
  /** Core B2B: decision makers and professional contact data. */
  core?: true;
}
export interface CatalogPlatform { slug: string; nameAr: string; descAr: string; services: CatalogService[] }
export interface CatalogSector { id: string; nameAr: string; descAr: string; platforms: CatalogPlatform[] }

export const SERVICES_CATALOG: CatalogSector[] = [`);
for (const sector of sectors) {
  lines.push(`  {`, `    id: ${q(sector.id)}, nameAr: ${q(sector.nameAr)}, descAr: ${q(sector.descAr)},`, `    platforms: [`);
  for (const platform of sector.platforms) {
    lines.push(`      {`, `        slug: ${q(platform.slug)}, nameAr: ${q(platform.nameAr)}, descAr: ${q(platform.descAr)},`, `        services: [`);
    for (const service of platform.services) lines.push(`          { slug: ${q(service.slug)}, nameAr: ${q(service.nameAr)}, explainAr: ${q(service.explainAr)}, group: ${q(service.group)}${service.core ? ", core: true" : ""} },`);
    lines.push(`        ],`, `      },`);
  }
  lines.push(`    ],`, `  },`);
}
lines.push(`];

/** The one honest line shown wherever a service is offered. */
export const SERVICE_STATUS_LINE_AR = "نعرض لك الخطة والسعر قبل أي خصم، ولا تدفع إلا على ما يُسلَّم فعلًا";
// The two statuses and the list that decides them live in src/lib/servicesAvailability.ts.

export interface CatalogCounts { sectors: number; platforms: number; services: number; coreServices: number }

export function catalogCounts(catalog: CatalogSector[] = SERVICES_CATALOG): CatalogCounts {
  let platforms = 0, services = 0, coreServices = 0;
  for (const sector of catalog) {
    platforms += sector.platforms.length;
    for (const platform of sector.platforms) {
      services += platform.services.length;
      coreServices += platform.services.filter((service) => service.core).length;
    }
  }
  return { sectors: catalog.length, platforms, services, coreServices };
}

export const platformServiceCount = (platform: CatalogPlatform): number => platform.services.length;

/** The core B2B services of the whole catalog, de-duplicated by name, in catalog order. */
export function coreServices(catalog: CatalogSector[] = SERVICES_CATALOG): Array<CatalogService & { platformAr: string; platformSlug: string }> {
  const seen = new Set<string>();
  const result: Array<CatalogService & { platformAr: string; platformSlug: string }> = [];
  for (const sector of catalog) for (const platform of sector.platforms) for (const service of platform.services) {
    if (!service.core || seen.has(service.nameAr)) continue;
    seen.add(service.nameAr);
    result.push({ ...service, platformAr: platform.nameAr, platformSlug: platform.slug });
  }
  return result;
}

/** The services of a platform, grouped (groups in catalog order). */
export function servicesByGroup(platform: CatalogPlatform): Array<{ group: string; services: CatalogService[] }> {
  const groups: Array<{ group: string; services: CatalogService[] }> = [];
  for (const service of platform.services) {
    const last = groups[groups.length - 1];
    if (last && last.group === service.group) last.services.push(service);
    else groups.push({ group: service.group, services: [service] });
  }
  return groups;
}
`);
writeFileSync(join(root, "src/lib/servicesCatalog.ts"), lines.join("\n"));

// the class report (English labels: for the owner, never rendered)
const byCls: Record<string, Row[]> = {};
for (const row of rows) (byCls[row.cls] ||= []).push(row);
const report: string[] = ["# Services catalog: what each line was classed as", "", "Generated by `scripts/build-services-catalog.ts`. The English labels are the source's; they are never shown on the site. `read` and `core` are shown on /services; `private` is shown only where the data policy lists it (D-0430); `write`, `own` and `helper` are not.", ""];
report.push("| class | meaning | lines |", "|---|---|---|");
const meaning: Record<string, string> = { read: "data collection or analysis (shown)", core: "core B2B: decision makers and professional contacts (shown, featured)", write: "publishing, deleting, messaging, scheduling, monitors, managing own assets (not shown)", own: "reads that only work on the customer's own account or property (not shown; a sub-kind of write)", private: "personal contact data, identifier resolution, profiling (shown only where the data policy lists it, D-0430)", helper: "lookup tables, job status, internal helpers; not a customer-facing service (not shown)" };
for (const cls of ["read", "core", "write", "own", "private", "helper"]) report.push(`| ${cls} | ${meaning[cls]} | ${(byCls[cls] || []).length} |`);
report.push("", `Total lines: ${rows.length}. Shown after merging lines that carry the same Arabic name inside one platform: see /services.`, "");
for (const cls of ["core", "private", "helper", "write", "own", "read"]) {
  report.push(`## ${cls} (${(byCls[cls] || []).length})`, "");
  for (const row of byCls[cls] || []) report.push(`- ${row.platform}: ${row.en}`);
  report.push("");
}
writeFileSync(join(root, "docs/services-catalog-classes.md"), report.join("\n"));

// ---------------------------------------------------------------------------------------------------------------- docs/FUTURE_SERVICES.md
/** What kind of service a group is, for the prerequisites table (the kind decides which step is the risky one). */
const GROUP_KIND: Record<string, string> = {
  "البحث والاستكشاف": "keyword-search",
  "الكلمات المفتاحية ونتائج البحث": "keyword-search",
  "الترندات والأكثر رواجًا": "feed",
  "التعليقات والردود": "children-of-known",
  "المتابعون والتفاعل": "children-of-known",
  "المنشورات والمحتوى": "children-of-known",
  "الفيديوهات والبث": "children-of-known",
  "الحسابات والملفات الشخصية": "lookup-one",
  "الشركات": "b2b",
  "الأشخاص وصناع القرار": "b2b",
  "بيانات التواصل المهنية": "b2b-contact",
  "المنتجات والأسعار": "lookup-one",
  "التقييمات والمراجعات": "children-of-known",
  "الأماكن والأنشطة التجارية": "lookup-one",
  "المواقع وتحليل الويب": "lookup-one",
  "الأسواق والأسعار المالية": "lookup-one",
  "الأبحاث والمعرفة": "lookup-one",
  "المطورون والأكواد": "lookup-one",
  "الإعلانات والحملات": "feed",
  "توليد الوسائط": "generation",
  "الإدارة والإعدادات": "lookup-one",
};
const KIND_NOTE: Record<string, { title: string; risk: string }> = {
  "keyword-search": { title: "search by keyword or topic", risk: "the row gate matches the query words against text keys (text, title, description, ...): rows without such keys are rejected, so a search on a non-text endpoint delivers nothing (hold released). UNKNOWN which endpoints return text-bearing rows." },
  feed: { title: "trending, feed, ranking, ad library", risk: "usually needs only a country or nothing; rows have no topic, so every row passes the gate. UNKNOWN: pagination support and rows per call." },
  "children-of-known": { title: "list of children of a known object (comments, followers, posts, reviews)", risk: "needs a link or id the chat cannot extract today for non-social platforms (input mapping). UNKNOWN: rows per call, ceiling per object." },
  "lookup-one": { title: "one object by id, url or name (profile, details, stats)", risk: "single-object answers are read only when they sit under data, user or profile; otherwise the job fails and the hold is released. One row is one unit. UNKNOWN: answer shape per endpoint." },
  b2b: { title: "companies and decision makers", risk: "company and people search already have executors; the other lines are different endpoints with their own inputs. UNKNOWN: inputs and cost per line." },
  "b2b-contact": { title: "professional contact data (work e-mail, work phone, verification)", risk: "priced per contact field; the multi-provider chain and the decision-maker phone have executors that were not proven live. UNKNOWN: yield and cost per delivered contact." },
  generation: { title: "AI media generation", risk: "not data collection: no delivered record to count; the unit and price basis are UNKNOWN. Candidate to leave off the page." },
};

const shownRows = rows.filter((row) => row.cls === "read" || row.cls === "core");
const uniqueShown = new Map<string, Row>();
for (const row of shownRows) if (!uniqueShown.has(`${row.platform}|${row.nameAr}`)) uniqueShown.set(`${row.platform}|${row.nameAr}`, row);
const uniqueSoon = [...uniqueShown.values()].filter((row) => !isProven(row.platform, row.nameAr));
const uniqueAvailable = [...uniqueShown.values()].filter((row) => isProven(row.platform, row.nameAr));
const execSoon = uniqueSoon.filter((row) => hasCodeExecutor(row.platform, row.nameAr));

const doc: string[] = [];
doc.push("# Future services («قريبًا»)", "",
  "INTERNAL, not shown to customers. Generated by `scripts/build-services-catalog.ts` from the same data as the public catalog page; do not edit by hand. English labels are the source's and are never shown on the site. The public page shows NO per-service status; this document is the owner's list of what is proven and what is next.", "",
  "The status of every service comes from ONE constant: `PROVEN_REGISTRY_SLUGS` in `src/lib/servicesAvailability.ts`. To flip a service to «متاح الآن» after a live test, add its registry slug there (one line).", "");
doc.push("## Counts (computed from the data)", "", "| status | services |", "|---|---|",
  `| متاح الآن | ${uniqueAvailable.length} |`, `| قريبًا | ${uniqueSoon.length} |`, `| of which have a code executor that was NOT proven live | ${execSoon.length} |`, `| total shown | ${uniqueShown.size} |`, "");
doc.push("«متاح الآن» today (registry slugs: " + PROVEN_REGISTRY_SLUGS.map((slug) => "`" + slug + "`").join(", ") + "):", "");
for (const row of uniqueAvailable) doc.push(`- ${row.platform}: ${row.en} [${row.cls}]`);
doc.push("", "## Prerequisites (from the read-only report of 2026-10-24; every item marked UNKNOWN was not read)", "",
  "A service needs ALL of these before it can be flipped. Today the generic path exists in outline (live catalog search, plan, quote, generic worker call, generic row reader, gate, settlement) but was never shown on a live service.", "",
  "| step | state today | what is missing |", "|---|---|---|",
  "| 1 discovery | partial | the Arabic-to-English catalog query knows 7 platform words, so most platforms are found only if the model issues its own English search; the join from these services to catalog endpoints is UNKNOWN |",
  "| 2 entry persistence | missing | the live catalog entry is cached 5 minutes in one server instance's memory; plan edit and re-quote cannot see it. The entry (inputs, unit, price, pagination) must be stored in the quote item |",
  "| 3 input mapping | partial | only the presence of required inputs is checked; no type or enum check; no deterministic extraction of an id, a username or a link outside social platforms; no card that asks for a missing input |",
  "| 4 row reading | partial | a list of objects is read from common envelopes; a single object only under data, user or profile; unknown fields reach the file as «بيانات إضافية»; answer shape per endpoint UNKNOWN |",
  "| 5 unit counting | partial | the unit is an accepted row; the gate needs text keys for keyword searches; a date window drops rows with no date; the meaning of one unit per service is UNKNOWN |",
  "| 6 price basis | wrong scale | the catalog cost is per call but the quote prices per row (overcharges when a call returns many rows); only 8 services have a cost per delivered record; rows per call UNKNOWN |",
  "| 7 safety | missing | no allow-list or kill switch for live endpoints, no per-endpoint failure tracking, no fake-provider test per input class |", "");
doc.push("### Risk by kind of service", "", "| kind | groups | main risk |", "|---|---|---|");
const kindGroups = new Map<string, string[]>();
for (const [group, kind] of Object.entries(GROUP_KIND)) (kindGroups.get(kind) ?? kindGroups.set(kind, []).get(kind)!).push(group);
for (const [kind, note] of Object.entries(KIND_NOTE)) doc.push(`| ${note.title} | ${(kindGroups.get(kind) || []).join(", ")} | ${note.risk} |`);
doc.push("");
doc.push("## Proposed rollout order", "",
  "One small live test per service BEFORE it is flipped (owner-approved, a few rows, the cost per delivered record written down; fake provider in every automated test). Nothing below is scheduled.", "",
  "0. Services with a code executor that was not proven live (listed below as «executor»): one live test each, then flip. No new executor work.",
  "1. Keyword-search services on text-bearing endpoints: the gate already fits them. Needs steps 1, 2, 3 (query only), 6.",
  "2. Trending, feeds, rankings and ad libraries with a country or no input: steps 1, 2, 6.",
  "3. Lists of children of a link (comments, replies, followers, reviews): adds the link and id extraction of step 3.",
  "4. Lookups of one object by id, url or username: adds the single-object reader of step 4.",
  "5. Details, statistics and other single objects; professional contact lines beyond the executors above: per-endpoint answer shapes.",
  "6. AI media generation: decide first whether it belongs on a data platform at all.", "");
doc.push("## ما يجب قياسه", "",
  "Before any service is flipped, measure per service (all UNKNOWN today unless stated):", "",
  "- cost per DELIVERED record in USD: the catalog call price divided by the rows a call really returns, worst source path (only 8 services have this figure today);",
  "- rows returned per call and the real page ceiling;",
  "- the share of rows the gate accepts (text-bearing or not);",
  "- the input classes the customer must supply and how often the chat extracts them correctly;",
  "- success rate over a handful of calls, and the time per chunk;",
  "- whether the answer shape is a list, a single object or nested.", "");
doc.push("## «قريبًا» services by sector and platform", "", `Total: ${uniqueSoon.length}. «executor» = a code executor exists in the registry (not proven live).`, "");
for (const sectorKey of sectorOrder) {
  const sectorRows = uniqueSoon.filter((row) => row.sector === sectorKey);
  if (sectorRows.length === 0) continue;
  doc.push(`### ${meta.sectors[sectorKey].nameAr} (${sectorRows.length})`, "");
  const platformsInSector = [...new Set(sectorRows.map((row) => row.platform))];
  for (const platformKey of platformsInSector) {
    const list = sectorRows.filter((row) => row.platform === platformKey);
    doc.push(`#### ${meta.platforms[platformKey].nameAr} (${platformKey}) - ${list.length}`, "");
    for (const row of list) doc.push(`- ${row.en} [${row.cls}] kind: ${GROUP_KIND[row.group] || "UNKNOWN"}${hasCodeExecutor(row.platform, row.nameAr) ? " - executor" : ""}`);
    doc.push("");
  }
}
writeFileSync(join(root, "docs/FUTURE_SERVICES.md"), doc.join("\n"));
// the registry map must only name services that exist in the catalog
for (const entry of REGISTRY_SERVICE_MAP) if (!uniqueShown.has(`${entry.platform}|${entry.nameAr}`)) throw new Error(`registry map names a service that is not in the catalog: ${entry.id}`);

console.log(JSON.stringify({ sectors: sectors.length, platforms: sectors.reduce((s, x) => s + x.platforms.length, 0), services: sectors.reduce((s, x) => s + x.platforms.reduce((t, p) => t + p.services.length, 0), 0) }));

import rawSourceDisplay from "../../../data/treg/source_display.json";
import rawWebSources from "../../../data/capabilities/web-sources.json";

/**
 * THE CODE'S OWN TABLE OF SOURCE LABELS (moved out of the planner, DT-20261118-09 FIX1, so that the planner AND the customer view apply the same rule): a label of this table is shown to the customer only when the customer wrote it
 * (shownWords.ts). The table is the code's own, it is not a list of providers.
 */
/** The platforms' Arabic names for the code-written sentences (a platform not listed is «المنصة»). */
export const PLATFORM_AR: Record<string, string> = {
  x: "إكس", tiktok: "تيك توك", instagram: "إنستجرام", facebook: "فيسبوك", youtube: "يوتيوب", reddit: "ريديت", linkedin: "لينكدإن", threads: "ثريدز", telegram: "تليجرام", google: "جوجل", pinterest: "بنترست",
  tripadvisor: "تريب أدفايزر", trustpilot: "ترست بايلوت", yelp: "يلب", "app-store": "متجر آبل", "google-play": "متجر جوجل بلاي", amazon: "أمازون", web: "الويب", webpage: "صفحات الويب", bing: "الويب", rumble: "رمبل", spotify: "سبوتيفاي", github: "جيت هب", imdb: "آي إم دي بي",
};

/** The labels that name a source: a text that names one the customer did not write has it replaced by «المصدر». The two generic words («الويب», «مواقع الأخبار») name no source and are left as written. */
export const OWN_SOURCE_LABELS: ReadonlyArray<string> = [...new Set([...Object.values(PLATFORM_AR), "أخبار جوجل", "بحث جوجل", "خرائط جوجل"])].filter((l) => l !== "الويب" && l !== "مواقع الأخبار").sort((a, b) => b.split(" ").length - a.split(" ").length);

export interface SourceDisplayEntry {
  label_ar: string;
  scope: string | null;
}

const DISPLAY_PAIRS: ReadonlyMap<string, ReadonlyMap<string, SourceDisplayEntry>> = new Map(
  Object.entries(rawSourceDisplay.pairs).map(([platform, caps]) => [
    platform.toLowerCase(),
    new Map(Object.entries(caps).map(([cap, entry]) => [cap.toLowerCase(), entry])),
  ])
);

const PLATFORM_DEFAULTS: ReadonlyMap<string, SourceDisplayEntry> = new Map(
  Object.entries(rawSourceDisplay.platform_defaults).map(([platform, entry]) => [platform.toLowerCase(), entry])
);

const ENDPOINT_OVERRIDES: ReadonlyMap<string, SourceDisplayEntry> = new Map(
  Object.entries(rawSourceDisplay.endpoint_overrides).map(([id, entry]) => [id.toLowerCase(), entry])
);

const WEB_SOURCE_META: ReadonlyMap<string, { platform: string; capability: string | null }> = (() => {
  const map = new Map<string, { platform: string; capability: string | null }>();
  const parsers = (rawWebSources as { parsers?: Array<{ id?: string; platform?: string; capability?: string | null }> })?.parsers ?? [];
  for (const p of parsers) {
    if (p.id && p.platform) map.set(p.id.toLowerCase(), { platform: p.platform.toLowerCase(), capability: p.capability ? p.capability.toLowerCase() : null });
  }
  const sources = (rawWebSources as { webSources?: Array<{ id?: string; platform?: string; capability?: string | null }> })?.webSources ?? [];
  for (const s of sources) {
    if (s.id && s.platform) map.set(s.id.toLowerCase(), { platform: s.platform.toLowerCase(), capability: s.capability ? s.capability.toLowerCase() : null });
  }
  return map;
})();

export function webSourceMetaOf(endpointId: string): { platform: string; capability: string | null } | null {
  return WEB_SOURCE_META.get(String(endpointId ?? "").trim().toLowerCase()) ?? null;
}

export function isMultiKindPlatform(platform: string): boolean {
  return DISPLAY_PAIRS.has(String(platform ?? "").trim().toLowerCase());
}

export function platformFamilyKey(platform: string): string {
  const p = String(platform ?? "").trim().toLowerCase();
  if (p === "google" || p === "google_maps" || p === "maps") return "google";
  if (p === "twitter") return "twitter";
  return p;
}

export function displayFamilyLabels(platform: string): ReadonlySet<string> {
  const fam = platformFamilyKey(platform);
  const labels = new Set<string>();
  const allKeys = new Set<string>([
    ...DISPLAY_PAIRS.keys(),
    ...PLATFORM_DEFAULTS.keys(),
    ...Object.keys(PLATFORM_AR),
  ]);
  for (const p of allKeys) {
    if (platformFamilyKey(p) !== fam) continue;
    const pairMap = DISPLAY_PAIRS.get(p);
    if (pairMap) for (const entry of pairMap.values()) labels.add(entry.label_ar);
    const def = PLATFORM_DEFAULTS.get(p);
    if (def) labels.add(def.label_ar);
    if (Object.hasOwn(PLATFORM_AR, p)) labels.add(PLATFORM_AR[p]);
  }
  if (fam === "google") {
    for (const entry of ENDPOINT_OVERRIDES.values()) labels.add(entry.label_ar);
  }
  return labels;
}

export const ALL_DISPLAY_LABELS: ReadonlyArray<string> = [
  ...new Set([
    ...Array.from(DISPLAY_PAIRS.values()).flatMap((m) => Array.from(m.values()).map((e) => e.label_ar)),
    ...Array.from(PLATFORM_DEFAULTS.values()).map((e) => e.label_ar),
    ...Array.from(ENDPOINT_OVERRIDES.values()).map((e) => e.label_ar),
    ...Object.values(PLATFORM_AR),
    ...OWN_SOURCE_LABELS,
  ]),
].sort((a, b) => b.length - a.length);

/**
 * Resolves customer-safe Arabic display label and semantic scope from exact (platform, capability) metadata,
 * missing-capability endpoint overrides, platform defaults, and the neutral platform table.
 */
export function sourceDisplay(platform: string, capability?: string | null, endpointId?: string): SourceDisplayEntry | null {
  const p = String(platform ?? "").trim().toLowerCase();
  const cap = typeof capability === "string" ? capability.trim().toLowerCase() : "";
  const eid = typeof endpointId === "string" ? endpointId.trim().toLowerCase() : "";
  if (p && cap) {
    const pair = DISPLAY_PAIRS.get(p)?.get(cap);
    if (pair) return pair;
  }
  if (!cap && eid) {
    const override = ENDPOINT_OVERRIDES.get(eid);
    if (override) return override;
  }
  if (p) {
    const def = PLATFORM_DEFAULTS.get(p);
    if (def) return def;
    if (Object.hasOwn(PLATFORM_AR, p)) return { label_ar: PLATFORM_AR[p], scope: null };
  }
  return null;
}

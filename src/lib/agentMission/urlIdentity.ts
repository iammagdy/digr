import { normalizeText } from "./relevance";

/** One URL identity, decided by structure only. Scheme, port, userinfo, fragment, www/m/mobile and repeated slashes are ignored. Tracking params use the existing predicate. No site name, no provider list. */
const isTracking = (k: string): boolean => (/^(utm_|ref|fbclid|gclid|source|origin)/i.test(k) && !/^(refresh|source_id)$/i.test(k)) || /^(mc_cid|mc_eid|_ga)$/i.test(k);
const LEADING_ALIAS = /^(?:www|m|mobile)\./;

export function urlIdentityOf(url: unknown): string | null {
  const u = String(url ?? "").trim();
  if (!u || !/^https?:\/\//i.test(u)) return null;
  try {
    const parsed = new URL(u);
    let host = parsed.hostname.toLowerCase().replace(/\.$/, "");
    const stripped = host.replace(LEADING_ALIAS, "");
    if (stripped.includes(".")) host = stripped;
    const path = parsed.pathname.replace(/\/{2,}/g, "/").replace(/\/+$/, "");
    const kept = [...parsed.searchParams.entries()].filter(([k]) => !isTracking(k)).sort(([a, av], [b, bv]) => (a < b ? -1 : a > b ? 1 : av < bv ? -1 : av > bv ? 1 : 0));
    const q = new URLSearchParams(kept).toString();
    return `${host}${path}${q ? `?${q}` : ""}`;
  } catch {
    return u.toLowerCase().replace(/\/+$/, "");
  }
}

const BARE_HOST = /^(?:www\.)?[^\s/?#@:]+\.[a-z]{2,}(?:[/?#]\S*)?$/i;
const urlLike = (v: unknown): string | null => {
  const t = String(v ?? "").trim();
  if (!t) return null;
  if (/^https?:\/\//i.test(t)) return urlIdentityOf(t);
  return BARE_HOST.test(t) ? urlIdentityOf(`https://${t}`) : null;
};

/** The old text compare, widened by URL identity. A different path does not bind. */
export function sameBoundValue(child: unknown, parent: unknown): boolean {
  if (normalizeText(String(child)) === normalizeText(String(parent))) return true;
  const a = urlLike(child);
  const b = urlLike(parent);
  return a !== null && b !== null && a === b;
}

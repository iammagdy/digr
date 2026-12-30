/**
 * DT-20261229-RETIRED-41: the 41 tools TREG marks `retired`, withdrawn on 2026-12-30. Pins measured before that day are checked on the data with the
 * withdrawal UNDONE (the 40 new entries dropped, `withdrawn` taken off the one that already had an entry, the 41 out of the withdrawn set), never on a
 * filtered copy: an undone value equal to the old pin proves that nothing else moved.
 */
import path from "node:path";
import { loadTregCatalog, type TregCatalog } from "../../src/lib/treg/catalog";

export const RETIRED_41: readonly string[] = [
  "cloro.ai-search.copilot.scrape",
  "cloro.ai-search.perplexity.answer",
  "dataforseo.x.business-data-social-media-pinterest-live",
  "diffbot.x.account",
  "exa.web.similar",
  "justoneapi.x.beike-community-list-v1",
  "justoneapi.x.beike-ershoufang-detail-v1",
  "justoneapi.x.beike-get-ershoufang-list-v1",
  "justoneapi.x.dewu-search-item-list-v1",
  "justoneapi.x.douyin-get-user-video-list-v3",
  "justoneapi.x.jd-get-item-comments-v2",
  "justoneapi.x.jd-get-item-detail-v2",
  "justoneapi.x.jd-get-item-price-v1",
  "justoneapi.x.jd-search-item-list-v2",
  "justoneapi.x.linkedin-get-company-employees-v1",
  "justoneapi.x.linkedin-get-post-comments-v1",
  "justoneapi.x.linkedin-get-post-reactions-v1",
  "justoneapi.x.linkedin-get-user-posts-v1",
  "justoneapi.x.linkedin-search-user-v1",
  "justoneapi.x.llm-doubao-answer-v1",
  "justoneapi.x.taobao-get-shop-item-list-v4",
  "justoneapi.x.tiktok-search-user-v1",
  "justoneapi.x.weixin-get-account-today-articles-v1",
  "openrouter.x.alibaba-wan-2-6",
  "openrouter.x.alibaba-wan-2-7",
  "openrouter.x.bytedance-seedance-1-5-pro",
  "openrouter.x.kwaivgi-kling-v3-0-pro",
  "openrouter.x.kwaivgi-kling-v3-0-std",
  "openrouter.x.kwaivgi-kling-video-o1",
  "openrouter.x.openai-sora-2-pro",
  "tikhub.x.douyin-xingtu-search-kol-v1",
  "tikhub.x.douyin-xingtu-v2-get-author-touch-distribution",
  "tikhub.x.douyin-xingtu-v2-get-excellent-case-category-list",
  "tikhub.x.instagram-v1-fetch-comment-replies",
  "tikhub.x.instagram-v1-fetch-post-comments-v2",
  "tikhub.x.instagram-v1-fetch-section-posts",
  "tikhub.x.instagram-v1-fetch-user-about-info",
  "tikhub.x.tiktok-web-fetch-general-search",
  "tikhub.x.tiktok-web-fetch-search-user",
  "tikhub.x.tiktok-web-fetch-search-video",
  "valyu.web.answer",
];
const RETIRED = new Set(RETIRED_41);

/** price_sync entries as they were before the withdrawal. */
export function undoRetired41<E extends { id: string }>(entries: readonly E[]): E[] {
  return entries
    .filter((e) => !(RETIRED.has(e.id) && !("now" in e)))
    .map((e) => {
      if (!RETIRED.has(e.id)) return e;
      const { withdrawn: _off, ...rest } = e as E & { withdrawn?: boolean };
      return rest as unknown as E;
    });
}

/** Takes the 41 out of a loaded catalog's withdrawn set, in place: for a catalog that a freshly reset module will read (the /services page). */
export function undoRetired41InPlace(catalog: { withdrawnIds?: ReadonlySet<string> }): void {
  for (const id of RETIRED_41) (catalog.withdrawnIds as Set<string> | undefined)?.delete(id);
}

/** A FRESH (uncached) load of the committed catalog with the withdrawal undone. The 40 new entries carry no rate, so no price differs from the day before. */
export function catalogWithoutRetired41(): TregCatalog {
  const catalog = loadTregCatalog({ syncFile: path.join(process.cwd(), "data/treg/price_sync.json") });
  undoRetired41InPlace(catalog);
  return catalog;
}

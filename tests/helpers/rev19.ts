/**
 * DT-20261230-TREG-DRIFT (catalog revision 19): 20 ids priced per result, 21 ids that now send a row size, 51 ids TREG retired. Pins measured before that revision are checked on the data with
 * revision 19 UNDONE (the old entry of the 20 put back, the 21 new entries dropped, `retired` and its `sinceRev` removed, the 2 LeadMagic `limit` inputs removed), never on a filtered copy:
 * an undone value equal to the old pin proves that nothing else moved. Literal lists on purpose: nothing here is read from the file under test.
 */
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadTregCatalog, type TregCatalog } from "../../src/lib/treg/catalog";
import { undoRev20, undoRev20InPlace } from "./rev20";

export const R19_A: readonly string[] = [
  "dataforseo.x.ai-optimization-ai-keyword-data-keywords-search-volume-live",
  "dataforseo.x.backlinks-bulk-pages-summary-live",
  "dataforseo.x.backlinks-bulk-referring-domains-live",
  "dataforseo.x.backlinks-bulk-spam-score-live",
  "dataforseo.x.backlinks-domain-intersection-live",
  "dataforseo.x.backlinks-domain-pages-summary-live",
  "dataforseo.x.backlinks-page-intersection-live",
  "dataforseo.x.business-data-google-reviews-task-post",
  "dataforseo.x.business-data-trustpilot-reviews-task-post",
  "dataforseo.x.dataforseo-labs-amazon-bulk-search-volume-live",
  "dataforseo.x.dataforseo-labs-amazon-related-keywords-live",
  "dataforseo.x.dataforseo-labs-google-bulk-keyword-difficulty-live",
  "dataforseo.x.dataforseo-labs-google-bulk-traffic-estimation-live",
  "dataforseo.x.dataforseo-labs-google-historical-bulk-traffic-estimation-live",
  "dataforseo.x.dataforseo-labs-google-historical-keyword-data-live",
  "dataforseo.x.dataforseo-labs-google-keyword-overview-live",
  "dataforseo.x.dataforseo-labs-google-keywords-for-app-live",
  "dataforseo.x.dataforseo-labs-google-search-intent-live",
  "dataforseo.x.keywords-data-clickstream-data-bulk-search-volume-live",
  "hunter.x.multi-domain-search-reveal",
];

/** The 21 ids that get their first price_sync entry. */
export const R19_B: readonly string[] = [
  "leadmagic.x.google-ads-search",
  "leadmagic.x.jobs-finder",
  "leadmagic.x.meta-ads-search",
  "x.x.get-activity-subscriptions",
  "x.x.get-lists-followers",
  "x.x.get-lists-members",
  "x.x.get-lists-posts",
  "x.x.get-posts-liking-users",
  "x.x.get-posts-reposted-by",
  "x.x.get-posts-reposts",
  "x.x.get-rules",
  "x.x.get-spaces-posts",
  "x.x.get-users-affiliates",
  "x.x.get-users-followed-lists",
  "x.x.get-users-followers",
  "x.x.get-users-following",
  "x.x.get-users-liked-posts",
  "x.x.get-users-list-memberships",
  "x.x.get-users-owned-lists",
  "x.x.search-spaces",
  "x.x.search-users",
];

/** Withdrawn tools TREG marks `retired` (read 2026-12-30 and again on the ship day). */
export const R19_RETIRED: readonly string[] = [
  "cloro.ai-search.copilot.scrape",
  "cloro.ai-search.perplexity.answer",
  "companyenrich.companies.enrich.bulk.status",
  "companyenrich.companies.search.async.status",
  "companyenrich.companies.search.scroll",
  "companyenrich.companies.similar.count",
  "companyenrich.companies.similar.scroll",
  "companyenrich.people.email.bulk.start",
  "companyenrich.people.email.bulk.status",
  "companyenrich.people.search.async.start",
  "companyenrich.people.search.async.status",
  "companyenrich.people.search.scroll",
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

export const R19_LIMIT_INPUT_IDS: readonly string[] = ["leadmagic.x.google-ads-search", "leadmagic.x.meta-ads-search"];

/** The entries of the 20 ids as they were on main before revision 19. */
export const R19_OLD_A: Readonly<Record<string, Record<string, unknown>>> = {
  "dataforseo.x.ai-optimization-ai-keyword-data-keywords-search-volume-live": {"id":"dataforseo.x.ai-optimization-ai-keyword-data-keywords-search-volume-live","was":{"unit":"call","usd":0.0102},"now":{"unit":"call","usd":0.0102,"bill":{"request_cap_x":1.2}},"since":"2026-12-19"},
  "dataforseo.x.backlinks-bulk-pages-summary-live": {"id":"dataforseo.x.backlinks-bulk-pages-summary-live","was":{"unit":"call","usd":0.024072},"now":{"unit":"call","usd":0.024072,"bill":{"request_cap_x":1.2}},"since":"2026-12-19"},
  "dataforseo.x.backlinks-bulk-referring-domains-live": {"id":"dataforseo.x.backlinks-bulk-referring-domains-live","was":{"unit":"call","usd":0.02436},"now":{"unit":"call","usd":0.02436,"bill":{"request_cap_x":1.2}},"since":"2026-12-19"},
  "dataforseo.x.backlinks-bulk-spam-score-live": {"id":"dataforseo.x.backlinks-bulk-spam-score-live","was":{"unit":"call","usd":0.02436},"now":{"unit":"call","usd":0.02436,"bill":{"request_cap_x":1.2}},"since":"2026-12-19"},
  "dataforseo.x.backlinks-domain-intersection-live": {"id":"dataforseo.x.backlinks-domain-intersection-live","was":{"unit":"call","usd":0.02418},"now":{"unit":"call","usd":0.02418,"bill":{"request_cap_x":1.2}},"since":"2026-12-19"},
  "dataforseo.x.backlinks-domain-pages-summary-live": {"id":"dataforseo.x.backlinks-domain-pages-summary-live","was":{"unit":"call","usd":0.024144},"now":{"unit":"call","usd":0.024144,"bill":{"request_cap_x":1.2}},"since":"2026-12-19"},
  "dataforseo.x.backlinks-page-intersection-live": {"id":"dataforseo.x.backlinks-page-intersection-live","was":{"unit":"call","usd":0.02418},"now":{"unit":"call","usd":0.02418,"bill":{"request_cap_x":1.2}},"since":"2026-12-19"},
  "dataforseo.x.business-data-google-reviews-task-post": {"id":"dataforseo.x.business-data-google-reviews-task-post","was":{"unit":"call","usd":0.00375},"now":{"unit":"call","usd":0.00375,"bill":{"request_cap_x":1.2}},"since":"2026-12-19"},
  "dataforseo.x.business-data-trustpilot-reviews-task-post": {"id":"dataforseo.x.business-data-trustpilot-reviews-task-post","was":{"unit":"call","usd":0.0015},"now":{"unit":"call","usd":0.0015,"bill":{"request_cap_x":1.2}},"since":"2026-12-19"},
  "dataforseo.x.dataforseo-labs-amazon-bulk-search-volume-live": {"id":"dataforseo.x.dataforseo-labs-amazon-bulk-search-volume-live","was":{"unit":"call","usd":0.01236},"now":{"unit":"call","usd":0.01236,"bill":{"request_cap_x":1.2}},"since":"2026-12-19"},
  "dataforseo.x.dataforseo-labs-amazon-related-keywords-live": {"id":"dataforseo.x.dataforseo-labs-amazon-related-keywords-live","was":{"unit":"call","usd":0.0126},"now":{"unit":"call","usd":0.0126,"bill":{"request_cap_x":1.2}},"since":"2026-12-19"},
  "dataforseo.x.dataforseo-labs-google-bulk-keyword-difficulty-live": {"id":"dataforseo.x.dataforseo-labs-google-bulk-keyword-difficulty-live","was":{"unit":"call","usd":0.01236},"now":{"unit":"call","usd":0.01236,"bill":{"request_cap_x":1.2}},"since":"2026-12-19"},
  "dataforseo.x.dataforseo-labs-google-bulk-traffic-estimation-live": {"id":"dataforseo.x.dataforseo-labs-google-bulk-traffic-estimation-live","was":{"unit":"call","usd":0.01236},"now":{"unit":"call","usd":0.01236,"bill":{"request_cap_x":1.2}},"since":"2026-12-19"},
  "dataforseo.x.dataforseo-labs-google-historical-bulk-traffic-estimation-live": {"id":"dataforseo.x.dataforseo-labs-google-historical-bulk-traffic-estimation-live","was":{"unit":"call","usd":0.1236},"now":{"unit":"call","usd":0.1236,"bill":{"request_cap_x":1.2}},"since":"2026-12-19"},
  "dataforseo.x.dataforseo-labs-google-historical-keyword-data-live": {"id":"dataforseo.x.dataforseo-labs-google-historical-keyword-data-live","was":{"unit":"call","usd":0.01212},"now":{"unit":"call","usd":0.01212,"bill":{"request_cap_x":1.2}},"since":"2026-12-19"},
  "dataforseo.x.dataforseo-labs-google-keyword-overview-live": {"id":"dataforseo.x.dataforseo-labs-google-keyword-overview-live","was":{"unit":"call","usd":0.02412},"now":{"unit":"call","usd":0.02412,"bill":{"request_cap_x":1.2}},"since":"2026-12-19"},
  "dataforseo.x.dataforseo-labs-google-keywords-for-app-live": {"id":"dataforseo.x.dataforseo-labs-google-keywords-for-app-live","was":{"unit":"call","usd":0.0132},"now":{"unit":"call","usd":0.0132,"bill":{"request_cap_x":1.2},"hold_usd":0.132},"since":"2026-12-21","sinceRev":12},
  "dataforseo.x.dataforseo-labs-google-search-intent-live": {"id":"dataforseo.x.dataforseo-labs-google-search-intent-live","was":{"unit":"call","usd":0.01248},"now":{"unit":"call","usd":0.01248,"bill":{"request_cap_x":1.2}},"since":"2026-12-19"},
  "dataforseo.x.keywords-data-clickstream-data-bulk-search-volume-live": {"id":"dataforseo.x.keywords-data-clickstream-data-bulk-search-volume-live","was":{"unit":"call","usd":0.01236},"now":{"unit":"call","usd":0.01236,"bill":{"request_cap_x":1.2}},"since":"2026-12-19"},
  "hunter.x.multi-domain-search-reveal": {"id":"hunter.x.multi-domain-search-reveal","was":{"unit":"call","usd":0.0245},"now":{"unit":"call","usd":0.0245,"bill":{"request_cap_x":1.2}},"since":"2026-12-19"},
};

const A_SET = new Set(R19_A);
const B_SET = new Set(R19_B);
const RETIRED = new Set(R19_RETIRED);

/** price_sync entries as they were before revision 19, in the same order. DT-20270101-PRICE-REV20: "before revision 19" is also before revision 20, so that one is undone first. */
export function undoRev19<E extends { id: string }>(entries: readonly E[]): E[] {
  return undoRev20(entries)
    .filter((e) => !B_SET.has(e.id))
    .map((e) => {
      if (A_SET.has(e.id)) return structuredClone(R19_OLD_A[e.id]) as unknown as E;
      if (!RETIRED.has(e.id)) return e;
      const { retired: _mark, sinceRev: _rev, ...rest } = e as E & { retired?: boolean; sinceRev?: number };
      return rest as unknown as E;
    });
}

/**
 * A FRESH (uncached) load of the committed catalog with revision 19 undone. `keepLimitInputs` undoes price_sync.json only: for a comparison with a baseline that is itself
 * loaded with today's overlay (the 2 `limit` inputs live there, not in price_sync.json).
 */
export function catalogWithoutRev19(options: { keepLimitInputs?: boolean } = {}): TregCatalog {
  const file = JSON.parse(readFileSync(path.join(process.cwd(), "data/treg/price_sync.json"), "utf8")) as { revision: number; entries: { id: string }[] };
  const undone = path.join(mkdtempSync(path.join(os.tmpdir(), "rev19-undo-")), "price_sync.json");
  writeFileSync(undone, `${JSON.stringify({ revision: 18, entries: undoRev19(file.entries) }, null, 2)}\n`);
  const catalog = loadTregCatalog({ syncFile: undone });
  for (const id of options.keepLimitInputs ? [] : R19_LIMIT_INPUT_IDS) {
    const endpoint = catalog.byId.get(id)!;
    endpoint.inputs = (endpoint.inputs ?? []).filter((input) => input.name !== "limit");
  }
  return catalog;
}

/** The same, written into a catalog that is already loaded: for a freshly reset module that will read it (the /services page). */
export function undoRev19InPlace(catalog: TregCatalog): void {
  undoRev20InPlace(catalog);
  const before = catalogWithoutRev19();
  for (const id of [...R19_A, ...R19_B]) catalog.byId.get(id)!.cost = before.byId.get(id)!.cost;
  for (const id of R19_LIMIT_INPUT_IDS) catalog.byId.get(id)!.inputs = before.byId.get(id)!.inputs;
  (catalog.retiredIds as Set<string> | undefined)?.clear();
}

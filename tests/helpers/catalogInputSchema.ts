import { readFileSync } from "node:fs";

/** The 38 ids held because the page asks for a login cookie, a password, or the account of that cookie. Literals, not read from the hold file. */
export const LOGIN_HELD_IDS = [
  "tikhub.x.bilibili-web-fetch-vip-video-playurl",
  "tikhub.x.douyin-creator-v2-fetch-author-diagnosis",
  "tikhub.x.douyin-creator-v2-fetch-item-analysis-involved-vertical",
  "tikhub.x.douyin-creator-v2-fetch-item-analysis-item-performance",
  "tikhub.x.douyin-creator-v2-fetch-item-analysis-overview",
  "tikhub.x.douyin-creator-v2-fetch-item-audience-others",
  "tikhub.x.douyin-creator-v2-fetch-item-audience-portrait",
  "tikhub.x.douyin-creator-v2-fetch-item-danmaku-analysis",
  "tikhub.x.douyin-creator-v2-fetch-item-list",
  "tikhub.x.douyin-creator-v2-fetch-item-list-download",
  "tikhub.x.douyin-creator-v2-fetch-item-overview-data",
  "tikhub.x.douyin-creator-v2-fetch-item-play-source",
  "tikhub.x.douyin-creator-v2-fetch-item-search-keyword",
  "tikhub.x.douyin-creator-v2-fetch-item-watch-trend",
  "tikhub.x.douyin-creator-v2-fetch-live-room-history-list",
  "tikhub.x.douyin-douplus-calculate-cost",
  "tikhub.x.douyin-douplus-fetch-analyse-detail",
  "tikhub.x.douyin-douplus-fetch-analyse-graph",
  "tikhub.x.douyin-douplus-fetch-analyse-overview",
  "tikhub.x.douyin-douplus-fetch-promoted-accounts",
  "tikhub.x.douyin-douplus-fetch-sec-token",
  "tikhub.x.douyin-web-fetch-user-collection-videos",
  "tikhub.x.douyin-web-fetch-user-collects",
  "tikhub.x.tiktok-app-v3-encrypt-decrypt-login-request",
  "tikhub.x.tiktok-creator-get-account-health-status",
  "tikhub.x.tiktok-creator-get-account-insights-overview",
  "tikhub.x.tiktok-creator-get-account-violation-list",
  "tikhub.x.tiktok-creator-get-creator-account-info",
  "tikhub.x.tiktok-creator-get-live-analytics-summary",
  "tikhub.x.tiktok-creator-get-product-analytics-list",
  "tikhub.x.tiktok-creator-get-product-related-videos",
  "tikhub.x.tiktok-creator-get-showcase-product-list",
  "tikhub.x.tiktok-creator-get-video-analytics-summary",
  "tikhub.x.tiktok-creator-get-video-associated-product-list",
  "tikhub.x.tiktok-creator-get-video-audience-stats",
  "tikhub.x.tiktok-creator-get-video-detailed-stats",
  "tikhub.x.tiktok-creator-get-video-list-analytics",
  "tikhub.x.tiktok-creator-get-video-to-product-stats",
] as const;

/** Optional cookie fields left out of executable inputs. A documented difference from the page, so a refresh cannot bring the field back unseen. */
export const COOKIE_LEFT_OUT_IDS = [
  "tikhub.x.douyin-douplus-fetch-talent-categories",
  "tikhub.x.douyin-douplus-fetch-talents-by-category",
  "tikhub.x.douyin-web-fetch-home-feed",
  "tikhub.x.douyin-douplus-search-live-room",
  "tikhub.x.douyin-douplus-search-user-v2",
  "tikhub.x.douyin-douplus-search-video",
  "tikhub.x.douyin-douplus-fetch-user-posts",
  "tikhub.x.douyin-douplus-fetch-video-detail",
  "tikhub.x.douyin-web-fetch-challenge-posts",
  "tikhub.x.douyin-web-fetch-user-like-videos",
  "tikhub.x.tiktok-web-fetch-home-feed",
  "tikhub.x.tiktok-app-v3-fetch-home-feed",
] as const;

/** Search tools whose page marks `keyword` optional. An empty search word is a paid page nobody asked for, so the field is required. */
export const KEYWORD_REQUIRED_IDS = [
  "tikhub.x.douyin-search-fetch-challenge-search-v1",
  "tikhub.x.douyin-search-fetch-challenge-search-v2",
  "tikhub.x.douyin-search-fetch-challenge-suggest",
  "tikhub.x.douyin-search-fetch-discuss-search",
  "tikhub.x.douyin-search-fetch-experience-search",
  "tikhub.x.douyin-search-fetch-general-search-v1",
  "tikhub.x.douyin-search-fetch-general-search-v2",
  "tikhub.x.douyin-search-fetch-image-search",
  "tikhub.x.douyin-search-fetch-multi-search",
  "tikhub.x.douyin-search-fetch-music-search",
  "tikhub.x.douyin-search-fetch-school-search",
  "tikhub.x.douyin-search-fetch-search-suggest",
  "tikhub.x.douyin-search-fetch-user-search",
  "tikhub.x.douyin-search-fetch-user-search-v2",
  "tikhub.x.douyin-search-fetch-video-search-v1",
  "tikhub.x.douyin-search-fetch-video-search-v2",
] as const;

/** Already blocked by B5. They stay out of the hold file, because B5 matches first. */
export const B5_IDS = [
  "tikhub.x.douyin-douplus-fetch-promotable-item-list",
  "tikhub.x.douyin-douplus-fetch-talent-categories",
  "tikhub.x.douyin-douplus-fetch-talents-by-category",
] as const;

const frozen = JSON.parse(readFileSync(new URL("../fixtures/catalog-input-schema-129.json", import.meta.url), "utf8")) as {
  original: Record<string, unknown>;
  corrected: Record<string, unknown>;
};

/** The 129 original `inputs` arrays from 366e849d, every key, null and order. Not the evidence table's `before` arrays. */
export const FROZEN_ORIGINAL_INPUTS = frozen.original;
export const CORRECTED_INPUTS = frozen.corrected;

export function historicalInputs(id: string, inputs: unknown): unknown {
  return Object.prototype.hasOwnProperty.call(FROZEN_ORIGINAL_INPUTS, id) ? FROZEN_ORIGINAL_INPUTS[id] : inputs;
}

export const NEW_CATALOG_SOURCE = "85c851389743c8f5";
export const NEW_POLICY_SOURCE = "80f59dc303e4aae9";
const OLD_CATALOG_SOURCE = "000bae2c8ecce937";
const OLD_POLICY_SOURCE = "3daa34ba28248102";

const ONE_PAGE_ROW = '{"key":"crawl4ai.facebook.user.posts#social.parents",';

/** DT-20261230-required-cursor-dropped: this one row reads a named page in one call, so it is no longer pageable. Confirm the new value, then put the previous one back. */
function putBackOnePageRow(text: string): string {
  const lines = text.split("\n");
  const at = lines.flatMap((line, i) => (line.trimStart().startsWith(ONE_PAGE_ROW) ? [i] : []));
  if (at.length !== 1 || lines[at[0]].split('"pagination":false').length !== 2) {
    throw new Error("the one-page row is not the required-cursor value");
  }
  lines[at[0]] = lines[at[0]].replace('"pagination":false', '"pagination":true');
  return lines.join("\n");
}

/** Confirm the two new source digests, then put the previous ones back so an older registry pin still holds. */
export function restoreRegistrySources(text: string): string {
  if (!text.includes(`"catalog": "${NEW_CATALOG_SOURCE}"`) || !text.includes(`"policy": "${NEW_POLICY_SOURCE}"`)) {
    throw new Error("registry source digests are not the catalog-input-schema values");
  }
  return putBackOnePageRow(text)
    .replace(`"catalog": "${NEW_CATALOG_SOURCE}"`, `"catalog": "${OLD_CATALOG_SOURCE}"`)
    .replace(`"policy": "${NEW_POLICY_SOURCE}"`, `"policy": "${OLD_POLICY_SOURCE}"`);
}

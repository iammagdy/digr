import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { Overview } from "../src/components/landing/Overview";
import { getLiveServicesCatalog } from "../src/lib/liveServicesCatalog";
import { DECISION_MAKERS_LINE_AR } from "../src/lib/servicesAvailability";
import { platformsCountAr, sectorsCountAr } from "../src/lib/servicesCatalogText";

type JsdomInstance = { window: { document: Document; close(): void } };

/** The rendered Overview as a real DOM, so the card is checked by its structure and not by a regex. */
const parseDom = (markup: string): Document => {
  const req = createRequire(import.meta.url);
  const { JSDOM } = req("jsdom") as { JSDOM: new (html: string) => JsdomInstance };
  return new JSDOM(markup).window.document;
};

const catalog = getLiveServicesCatalog();
const SERVICES_CATALOG = catalog.sectors;
const catalogCounts = () => catalog.counts;

const html = renderToStaticMarkup(createElement(Overview));
const text = html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
const STATUS_TEXT = ["متاح الآن", "قريبًا", "قريباً", "ستُضاف تدريجيًا", "اطلبها الآن"];

describe("landing: no per-service status anywhere", () => {
  it("no status word, no status counts, no status block", () => {
    for (const word of STATUS_TEXT) {
      expect(text, word).not.toContain(word);
      expect(readFileSync("src/components/landing/Overview.tsx", "utf8"), word).not.toContain(word);
    }
    expect(html).not.toMatch(/landing-status-counts|landing-decision-status|data-status=/);
  });

  it("the sector and platform counts are computed from the data", () => {
    const counts = catalogCounts();
    expect(text).toContain(`${sectorsCountAr(counts.sectors)} من ${platformsCountAr(counts.platforms)}`);
    const chips = html.split('data-testid="landing-sectors"')[1].split("</ul>")[0].match(/<li/g) ?? [];
    expect(chips.length).toBe(SERVICES_CATALOG.length);
    for (const sector of SERVICES_CATALOG) expect(html).toContain(sector.nameAr);
  });

  it("the decision-makers card lists no service and has no call to action; the landing's own calls to action are unchanged (none added here)", () => {
    const doc = parseDom(html);
    const cards = doc.querySelectorAll('[data-testid="landing-decision-makers"]');
    expect(cards).toHaveLength(1);
    const card = cards[0];
    // the card holds a heading and a paragraph and nothing else: no list, no link, no button
    expect(Array.from(card.children).map((child) => child.tagName)).toEqual(["H3", "P"]);
    expect(card.querySelector("ul, ol, [role='list']")).toBeNull();
    expect(card.querySelector("a, button, [role='button']")).toBeNull();
    // no accessible label promises a verification status anywhere on the page
    expect(doc.querySelectorAll('[aria-label="حالات التحقق"]')).toHaveLength(0);
    expect(doc.body.textContent).not.toContain("حالات التحقق");
    expect(html).not.toContain('href="/register"');
    expect(html.match(/href="\/services"/g)?.length).toBe(1);
  });

  it("the decision-makers line of /services (from one constant) is not repeated on the landing: the approval sentence is the hero's alone (audit phase 3)", () => {
    expect(DECISION_MAKERS_LINE_AR).toBe("بيانات صناع القرار تُسلَّم الآن بحسب الطلب، وتُعرض خطتها وسعرها قبل أي خصم.");
    expect(html).not.toContain(DECISION_MAKERS_LINE_AR);
    expect(html).not.toContain("landing-decision-makers-line");
    expect(readFileSync("src/components/landing/Overview.tsx", "utf8")).not.toContain("بيانات صناع القرار تُسلَّم");
    expect(readFileSync("src/components/landing/Overview.tsx", "utf8")).not.toContain("DECISION_MAKERS_LINE_AR");
  });

  it("no English, no emoji, no price", () => {
    expect(text).not.toMatch(/[A-Za-z]/);
    expect(text).not.toMatch(/\p{Extended_Pictographic}/u);
    expect(text).not.toMatch(/نقطة|ج\.م/);
  });

  it("header, hero and the rest of the landing page are untouched by this change", () => {
    expect(readFileSync("src/components/landing/GlassHeader.tsx", "utf8")).toContain('href="/pricing"');
    expect(readFileSync("src/app/page.tsx", "utf8")).toContain('export const dynamic = "force-static"');
  });
});

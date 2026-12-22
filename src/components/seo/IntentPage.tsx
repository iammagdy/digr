import Link from "next/link";
import type { ReactNode } from "react";

import { formatAr } from "@/lib/arabicDigits";
import {
  INTENT_PAGES,
  intentLinkLabel,
  type IntentItem,
  type IntentLink,
  type IntentPage as IntentPageData,
  type IntentSection,
} from "@/lib/intentPages";
import { JsonLd, absUrl, breadcrumbs, service, type Fact } from "@/components/seo/JsonLd";

/**
 * The renderer of one E5 buying-intent page (DT-20261220-sec-seo-audit, PR-C).
 *
 * The page is DATA (the frozen copy of `src/lib/intentPages.ts`) plus the points number of its example, and the points
 * number is INJECTED: the component never reads the calculator, never fetches and never guesses. The caller passes the
 * build-time map; a path without a valid number in it fails the render instead of showing a page without a price.
 *
 * The component is a server component: it renders one Arabic RTL `<main>`, one `<h1>`, the logical heading levels of the
 * copy and every visible link. The structured data is one graph with exactly two nodes (the breadcrumbs and the page).
 */

export interface IntentPageProps {
  /** The frozen record of the page. */
  page: IntentPageData;
  /** The points number of every path, read at build time. */
  pointsByPath: ReadonlyMap<string, number>;
}

/** The home link of the breadcrumb (R110). */
const HOME_LABEL = "ديجر";
const HOME_PATH = "/";
/** Every start button opens the registration, like the other public pages. */
const START_BUTTON_PATH = "/register";
/** The two cards of a sector (the fields and the price) sit side by side from the landing's own breakpoint. */
const CARDS_FROM = "min-[860px]";
/** The two standard links the copy puts under the price of the hub and the sectors (R81, R117, R395). They repeat in
 * the CTA on purpose: the copy allows the same destination in two different navigation blocks (BUILD-PLAN R71). */
const PRICE_LINK_HREFS: ReadonlySet<string> = new Set(["/pricing", "/calculator"]);

/** The points number of a path, or a failure: a page never renders without a price. */
function pointsFor(pointsByPath: ReadonlyMap<string, number>, path: string): number {
  const value = pointsByPath.get(path);
  if (value === undefined) throw new Error(`IntentPage: no points for ${path}`);
  if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`IntentPage: invalid points for ${path}`);
  return value;
}

/** The price sentence of a record: the two immutable fragments around the slot, with the number in the middle. */
function priceSentence(page: IntentPageData, points: number): string {
  return `${page.example.priceBefore}${formatAr(points)}${page.example.priceAfter}`;
}

/** The sections in the order the customer reads them: the copy fixes the order per family, the wireframes move two. */
function orderedSections(page: IntentPageData): IntentSection[] {
  const order = page.sections.map((section) => section.id);
  const byId = new Map(page.sections.map((section) => [section.id, section]));
  if (page.kind === "hub") {
    // The hub shows its five sector lines right after the intro (R490–492); it keeps the fields, the notes and the
    // questions of its own skeleton and carries no second sector list.
    const at = order.indexOf("sectors");
    if (at >= 0) {
      order.splice(at, 1);
      order.splice(order.indexOf("intro") + 1, 0, "sectors");
    }
  }
  if (page.kind === "sector") {
    // A sector shows the fields and the price side by side, before the example (R375–484).
    const priceAt = order.indexOf("price");
    const exampleAt = order.indexOf("example");
    if (priceAt >= 0 && exampleAt >= 0 && priceAt > exampleAt) {
      order.splice(priceAt, 1);
      order.splice(exampleAt, 0, "price");
    }
  }
  return order.map((id) => byId.get(id)).filter((section): section is IntentSection => Boolean(section));
}

/** The breadcrumb of a page: home → hub → sector for the sectors, home → page everywhere else. */
function breadcrumbItems(page: IntentPageData): (readonly [string, string])[] {
  if (page.kind === "sector") {
    const hub = INTENT_PAGES.find((record) => record.kind === "hub");
    if (hub) {
      return [
        [HOME_LABEL, HOME_PATH],
        [page.place, hub.path],
        [page.sectorTitle, page.path],
      ];
    }
  }
  return [
    [HOME_LABEL, HOME_PATH],
    [page.h1, page.path],
  ];
}

/** The page node of the structured data: no author, no date, no identity, no count, no rating, no offer, no price. */
function pageFact(page: IntentPageData): Fact {
  const url = absUrl(page.path);
  switch (page.kind) {
    case "hub":
      return { "@type": "CollectionPage", name: page.h1, url, description: page.description };
    case "sector":
      return service(page.path, page.h1, page.description);
    case "leads":
      return service(page.path, page.h1, page.description);
    case "guide":
      return { "@type": "Article", headline: page.h1, url, description: page.description };
    case "about":
      return { "@type": "AboutPage", name: page.h1, url, description: page.description };
  }
}

/** The links of one context, in order, with the first occurrence of a destination only. */
function uniqueLinks(links: readonly IntentLink[]): IntentLink[] {
  const seen = new Set<string>();
  const out: IntentLink[] = [];
  for (const link of links) {
    if (seen.has(link.href)) continue;
    seen.add(link.href);
    out.push(link);
  }
  return out;
}

export function IntentPage({ page, pointsByPath }: IntentPageProps) {
  const sections = orderedSections(page);
  const navLinks = uniqueLinks(page.links.filter((link) => link.context === "nav"));
  const exampleLinks = page.links.filter((link) => link.context === "example");
  const ctaLinks = uniqueLinks(page.links.filter((link) => link.context === "cta"));

  const sectorSection = sections.find((section) => section.id === "sectors");
  const siblingSection = sections.find((section) => section.id === "siblings");
  // The hub and the five sectors show the two standard price links under the price itself (R81, R117).
  const priceLinks =
    page.kind === "hub" || page.kind === "sector"
      ? ctaLinks.filter((link) => PRICE_LINK_HREFS.has(link.href))
      : [];
  // The family list is the hub and the five sectors only: the guides and the leads page are destinations, not siblings.
  const isFamilyLink = (href: string) => {
    const record = INTENT_PAGES.find((page) => page.path === href);
    return record?.kind === "hub" || record?.kind === "sector";
  };

  // The sector family (the hub's five lines, or a sector's hub and four siblings) has its own section; every other
  // contextual destination of the page renders as the related-links row, never a dummy anchor and never twice.
  const familyHrefs = new Set<string>(sectorSection?.sectorRefs ?? []);
  if (siblingSection) {
    for (const link of navLinks) {
      if (link.href !== page.path && isFamilyLink(link.href)) familyHrefs.add(link.href);
    }
  }
  const relatedLinks = navLinks.filter((link) => !familyHrefs.has(link.href));

  const items = breadcrumbItems(page);

  const paragraph = (text: string, key: string, muted = false) => (
    <p key={key} className={`m-0 text-[15px] font-light leading-[1.9] ${muted ? "text-mut" : "text-ink2"}`}>
      {text}
    </p>
  );

  const linkRow = (links: readonly IntentLink[], className: string) => (
    <ul className={className}>
      {links.map((link) => (
        <li key={link.href}>
          <Link href={link.href} className="text-mut underline underline-offset-4">
            {intentLinkLabel(link)}
          </Link>
        </li>
      ))}
    </ul>
  );

  const item = (value: IntentItem, key: string): ReactNode => {
    if (value.priceSlot) {
      const sentence = priceSentence(page, pointsFor(pointsByPath, page.path));
      return (
        <div key={key} data-item={key} data-slot="true" className="flex flex-col gap-2">
          <p data-testid="intent-points" className="m-0 text-[17px] font-medium text-ink">
            {sentence}
          </p>
          {exampleLinks.map((link) => (
            <Link
              key={link.href}
              href={link.href}
              className="w-fit text-[14px] font-light text-ink underline underline-offset-4"
            >
              {intentLinkLabel(link)}
            </Link>
          ))}
        </div>
      );
    }
    if (value.heading) {
      return (
        <div key={key} data-item={key} className="flex flex-col gap-1">
          <h3 className="m-0 text-[16px] font-medium text-ink">{value.heading}</h3>
          {value.text ? paragraph(value.text, `${key}-text`) : null}
        </div>
      );
    }
    return (
      <p key={key} data-item={key} className="m-0 text-[15px] font-light leading-[1.9] text-ink2">
        {value.text ?? ""}
      </p>
    );
  };

  const section = (value: IntentSection): ReactNode => {
    if (value.id === "cta") {
      const button = value.items[0];
      return (
        <section
          key={value.id}
          data-section={value.id}
          className="mx-auto flex w-full max-w-[720px] flex-col items-center gap-3 text-center"
        >
          {value.heading ? <h2 className="m-0 text-[20px] font-medium text-ink">{value.heading}</h2> : null}
          {button?.text ? (
            <Link
              href={START_BUTTON_PATH}
              className="inline-flex min-h-12 items-center rounded-full bg-ac px-7 text-[15px] text-onac no-underline"
            >
              {button.text}
            </Link>
          ) : null}
          {value.paragraphs.map((text) => paragraph(text, `cta-${text}`, true))}
          {linkRow(
            ctaLinks,
            "m-0 flex list-none flex-wrap items-center justify-center gap-x-4 gap-y-2 p-0 text-[14px] text-mut",
          )}
        </section>
      );
    }

    if (value.id === "sectors") {
      return (
        <section key={value.id} data-section={value.id} className="flex flex-col gap-3">
          {value.heading ? <h2 className="m-0 text-[20px] font-medium text-ink">{value.heading}</h2> : null}
          <ul className="m-0 flex list-none flex-col gap-3 p-0">
            {value.sectorRefs.map((path) => {
              const sector = INTENT_PAGES.find((record) => record.path === path);
              if (!sector) throw new Error(`IntentPage: unknown sector ${path}`);
              return (
                <li
                  key={path}
                  className="flex flex-wrap items-baseline justify-between gap-2 border-b border-ln pb-2"
                >
                  <Link href={path} className="text-[15px] font-medium text-ink underline underline-offset-4">
                    {sector.hubLine}
                  </Link>
                  <span data-testid="intent-sector-price" className="text-[13px] font-light text-mut">
                    {priceSentence(sector, pointsFor(pointsByPath, path))}
                  </span>
                </li>
              );
            })}
          </ul>
        </section>
      );
    }

    if (value.id === "siblings") {
      const siblings = navLinks.filter((link) => link.href !== page.path && isFamilyLink(link.href));
      return (
        <section key={value.id} data-section={value.id} className="flex flex-col gap-3">
          {value.heading ? <h2 className="m-0 text-[20px] font-medium text-ink">{value.heading}</h2> : null}
          {linkRow(siblings, "m-0 flex list-none flex-wrap gap-x-5 gap-y-2 p-0 text-[14px] text-mut")}
        </section>
      );
    }

    if (value.id === "questions") {
      return (
        <section key={value.id} data-section={value.id} className="flex flex-col gap-3">
          {value.heading ? <h2 className="m-0 text-[20px] font-medium text-ink">{value.heading}</h2> : null}
          <div className={`grid gap-4 ${CARDS_FROM}:grid-cols-2`}>
            {value.items.map((entry, index) => item(entry, `${value.id}-item-${index}`))}
          </div>
        </section>
      );
    }

    if (value.id === "lines") {
      // A guide's three lines are the three H3 blocks of the copy; the third carries the example price.
      return (
        <section key={value.id} data-section={value.id} className="flex flex-col gap-3">
          {value.heading ? <h2 className="m-0 text-[20px] font-medium text-ink">{value.heading}</h2> : null}
          {value.paragraphs.map((text) => paragraph(text, `${value.id}-${text}`))}
          {value.items.map((entry, index) =>
            entry.priceSlot ? (
              <h3
                key={`${value.id}-item-${index}`}
                data-item={`${value.id}-item-${index}`}
                data-slot="true"
                className="m-0 text-[16px] font-medium leading-[1.9] text-ink"
              >
                <span data-testid="intent-points">
                  {priceSentence(page, pointsFor(pointsByPath, page.path))}
                </span>
              </h3>
            ) : (
              <h3
                key={`${value.id}-item-${index}`}
                data-item={`${value.id}-item-${index}`}
                className="m-0 text-[16px] font-medium leading-[1.9] text-ink"
              >
                {entry.text ?? ""}
              </h3>
            ),
          )}
        </section>
      );
    }

    const card = value.id === "fields" || value.id === "price";
    return (
      <section
        key={value.id}
        data-section={value.id}
        className={`flex flex-col gap-3 ${card ? "rounded-[22px] border border-ln bg-sf p-6" : ""}`}
      >
        {value.heading ? <h2 className="m-0 text-[20px] font-medium text-ink">{value.heading}</h2> : null}
        {value.paragraphs.map((text) =>
          paragraph(text, `${value.id}-${text}`, value.id === "limits" || value.id === "example"),
        )}
        {value.items.map((entry, index) => item(entry, `${value.id}-item-${index}`))}
        {value.id === "price" && priceLinks.length > 0
          ? linkRow(priceLinks, "m-0 flex list-none flex-wrap gap-x-5 gap-y-2 p-0 text-[14px] text-mut")
          : null}
      </section>
    );
  };

  const body: IntentSection[] = sections.filter((value) => value.id !== "cta");
  const cta = sections.find((value) => value.id === "cta");

  const bodyNodes: ReactNode[] = [];
  for (let index = 0; index < body.length; index += 1) {
    const current = body[index];
    const next = body[index + 1];
    if (current.id === "fields" && next && next.id === "price") {
      bodyNodes.push(
        <div key="fields-price" className={`grid gap-6 ${CARDS_FROM}:grid-cols-2`}>
          {section(current)}
          {section(next)}
        </div>,
      );
      index += 1;
      continue;
    }
    bodyNodes.push(section(current));
  }

  return (
    <main dir="rtl" lang="ar" className="min-h-full bg-bg px-5 py-12 font-sans text-ink">
      <div className="mx-auto flex max-w-[1000px] flex-col gap-9">
        <nav aria-label="مسار التصفح" className="flex flex-wrap items-center gap-2 text-[13px] text-mut">
          {items.map(([name, href], index) => (
            <span key={`${href}-${index}`} className="flex items-center gap-2">
              {index > 0 ? <span aria-hidden="true">›</span> : null}
              <Link href={href} className="text-mut underline underline-offset-4">
                {name}
              </Link>
            </span>
          ))}
        </nav>

        <header className="border-b border-ln pb-6">
          <h1 className="mb-0 mt-0 font-display text-[36px] font-medium leading-[1.25] text-ink">{page.h1}</h1>
          <h2 className="mb-0 mt-3 text-[20px] font-medium leading-[1.6] text-ink2">{page.intent}</h2>
        </header>

        {bodyNodes}

        {relatedLinks.length > 0 ? (
          <nav
            aria-label="روابط ذات صلة"
            className="flex flex-wrap gap-x-5 gap-y-2 border-t border-ln pt-5 text-[14px] text-mut"
          >
            {relatedLinks.map((link) => (
              <Link key={link.href} href={link.href} className="text-mut underline underline-offset-4">
                {intentLinkLabel(link)}
              </Link>
            ))}
          </nav>
        ) : null}

        {cta ? section(cta) : null}
      </div>

      <JsonLd nodes={[breadcrumbs(items), pageFact(page)]} />
    </main>
  );
}

export default IntentPage;

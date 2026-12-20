import { createRequire } from "node:module";

interface JsdomNodeLocation {
  startOffset: number;
  endOffset: number;
  endTag?: { startOffset: number; endOffset: number };
}

interface JsdomWithLocations {
  window: { document: Document; close(): void };
  nodeLocation(node: Node): JsdomNodeLocation | null;
}

type JsdomCtor = new (
  html: string,
  options?: { includeNodeLocations?: boolean }
) => JsdomWithLocations;

/**
 * Strips only `<script type="application/ld+json">...</script>` elements from raw HTML
 * by slicing their exact source offsets (right-to-left) without reserializing the markup.
 */
export function withoutJsonLd(html: string): string {
  if (!/<script\b/i.test(html)) return html;

  const req = createRequire(import.meta.url);
  const { JSDOM } = req("jsdom") as { JSDOM: JsdomCtor };
  const dom = new JSDOM(html, { includeNodeLocations: true });

  try {
    const scripts = Array.from(
      dom.window.document.querySelectorAll('script[type="application/ld+json"]')
    ).filter((el) => el.getAttribute("type") === "application/ld+json");

    if (scripts.length === 0) return html;

    const ranges: Array<{ start: number; end: number }> = [];
    for (const script of scripts) {
      const loc = dom.nodeLocation(script);
      if (!loc || !loc.endTag || loc.startOffset < 0 || loc.endOffset < loc.startOffset) {
        throw new Error("withoutJsonLd: incomplete script[type=\"application/ld+json\"] range");
      }
      ranges.push({ start: loc.startOffset, end: loc.endOffset });
    }

    ranges.sort((a, b) => b.start - a.start);
    let out = html;
    for (const { start, end } of ranges) {
      out = `${out.slice(0, start)} ${out.slice(end)}`;
    }
    return out;
  } finally {
    dom.window.close();
  }
}

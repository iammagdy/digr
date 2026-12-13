import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { LiveSheetCards } from "../src/components/mission/LiveSheetCards";
import { cardLinesOf, colKindOf, phoneColsOf, telHrefOf, type ColKind } from "../src/lib/agentMission/stage2/liveSheetView";
import type { LiveCell } from "../src/lib/agentMission/stage2/liveSheet";
import { liveAnswer } from "./helpers/stage2Live";

// DT-20261213-sheet-next PR-7: the phone number on the phone cards, found BY VALUE (never by header words), whole and tappable.
const T = (v: string): LiveCell => ({ k: "text", v });
const HEADERS = ["الاسم", "المدينة", "العنوان", "رقم التليفون", "التقييم"];
const KINDS: ColKind[] = ["short", "short", "long", "latin", "number"];
const rowOf = (name: string, phone: string): LiveCell[] => [T(name), T("الرياض"), T("طريق الملك فهد، حي العليا، الرياض ١٢٣٤٣ المملكة العربية السعودية"), T(phone), { k: "number", v: "4.5" }];
const ROWS = [rowOf("مطعم النخيل", "+966501234567"), rowOf("مطعم الورد", "+966551112233"), rowOf("مطعم الياسمين", "+966561112244")];

async function render(headers: string[], rows: LiveCell[][]): Promise<string> {
  const base = await liveAnswer({ sheet: "comments", offset: 0, limit: 2 });
  const data = {
    ...base,
    sheets: [{ stageKey: "places", nameAr: "الأماكن", headers, total: rows.length, shown: rows.length }],
    window: { stageKey: "places", offset: 0, rows: rows.map((cells, i) => ({ id: `r${i + 1}`, parentId: null, cells })) },
  };
  return renderToStaticMarkup(createElement(LiveSheetCards, { data: data as never, panelMode: true, fullHeight: true, maxCards: 50 }));
}

describe("PR-7 card phone: cardLinesOf + phoneColsOf + telHrefOf", () => {
  it("1. telHrefOf folds Arabic-Indic and Persian digits, keeps one leading +, drops spaces and dashes", () => {
    expect(telHrefOf("+966 50 123 4567")).toBe("tel:+966501234567");
    expect(telHrefOf("٠٥٠١٢٣٤٥٦٧٨")).toBe("tel:05012345678");
    expect(telHrefOf("۰۵۰۱۲۳۴۵۶۷۸")).toBe("tel:05012345678");
    expect(telHrefOf("(011) 456-7890")).toBe("tel:0114567890");
  });

  it("2. a phone column is found by its VALUES over the shown rows (latin or short only; 80% share)", () => {
    expect([...phoneColsOf(ROWS, KINDS)]).toEqual([3]);
    const arabic = ROWS.map((r) => [r[0], r[1], r[2], T("٠٥٠١٢٣٤٥٦٧٨"), r[4]]);
    expect([...phoneColsOf(arabic, ["short", "short", "long", "short", "number"])]).toEqual([3]);
    // COUNTER: a column of names, or of numbers, is never a phone column
    expect(phoneColsOf(ROWS, KINDS).has(0)).toBe(false);
    expect(phoneColsOf(ROWS, KINDS).has(4)).toBe(false);
    // COUNTER: no rows -> no phone column
    expect(phoneColsOf([], KINDS).size).toBe(0);
  });

  it("3. cardLinesOf adds `phone` ONLY when the row holds a phone in a phone column; otherwise the object is byte-for-byte what it was", () => {
    const cols = phoneColsOf(ROWS, KINDS);
    expect(cardLinesOf(ROWS[0], HEADERS, KINDS, undefined, cols)).toEqual({
      title: "مطعم النخيل",
      address: "طريق الملك فهد، حي العليا، الرياض ١٢٣٤٣ المملكة العربية السعودية",
      city: "الرياض",
      linkHost: null,
      phone: { text: "+966501234567", href: "tel:+966501234567" },
    });
    // COUNTER: no phoneCols argument (the old call) -> no `phone` key at all
    expect("phone" in cardLinesOf(ROWS[0], HEADERS, KINDS)).toBe(false);
    // COUNTER: a row whose phone cell is empty -> no `phone` key
    const noPhone = [...ROWS[0]]; noPhone[3] = { k: "empty", v: "" };
    expect("phone" in cardLinesOf(noPhone, HEADERS, KINDS, undefined, cols)).toBe(false);
    // COUNTER: a non-phone text in the phone column of one row -> no `phone` key
    const junk = [...ROWS[0]]; junk[3] = T("غير متوفر");
    expect("phone" in cardLinesOf(junk, HEADERS, KINDS, undefined, cols)).toBe(false);
  });

  it("4. an Arabic-digit phone (a `short` column) is never taken as the city or as the title", () => {
    const rows = ROWS.map((r) => [T("٠٥٠١٢٣٤٥٦٧٨"), r[0], r[2], r[4]]);
    const headers = ["رقم", "الاسم", "العنوان", "التقييم"];
    const kinds: ColKind[] = ["short", "short", "long", "number"];
    const cols = phoneColsOf(rows, kinds);
    expect([...cols]).toEqual([0]);
    const lines = cardLinesOf(rows[0], headers, kinds, undefined, cols);
    expect(lines.title).toBe("مطعم النخيل");
    expect(lines.city).toBeNull();
    expect(lines.phone).toEqual({ text: "٠٥٠١٢٣٤٥٦٧٨", href: "tel:05012345678" });
    // the same row WITHOUT the phone knowledge is the old behaviour (the number is the title): the new argument is what fixes it
    expect(cardLinesOf(rows[0], headers, kinds).title).toBe("٠٥٠١٢٣٤٥٦٧٨");
  });

  it("5. no header word is read: x1..x5 headers give the same lines", () => {
    const cols = phoneColsOf(ROWS, KINDS);
    expect(cardLinesOf(ROWS[0], ["x1", "x2", "x3", "x4", "x5"], KINDS, undefined, cols)).toEqual(cardLinesOf(ROWS[0], HEADERS, KINDS, undefined, cols));
  });
});

describe("PR-7 card phone: rendered cards", () => {
  it("6. a card shows the phone whole, as a tel: link that is a SIBLING of the card button (never inside it)", async () => {
    const kinds = HEADERS.map((h, i) => colKindOf(h, [ROWS[0][i]]));
    expect(kinds[3]).toBe("latin");
    const html = await render(HEADERS, ROWS);
    expect((html.match(/data-testid="live-card"/g) ?? []).length).toBe(3);
    expect((html.match(/data-testid="live-card-phone"/g) ?? []).length).toBe(3);
    expect(html).toContain('href="tel:+966501234567"');
    expect(html).toContain('dir="ltr" data-testid="live-card-phone"');
    expect(html).toContain(">+966501234567</a>");
    expect(html).toContain("whitespace-nowrap");
    for (const block of html.match(/<button[\s\S]*?<\/button>/g) ?? []) expect(block).not.toContain("<a ");
    // the card root is no longer a button, but it keeps its role and test id, and one open-the-row button
    expect(html).toContain('role="listitem" data-testid="live-card"');
    expect(html).not.toContain('<button type="button" role="listitem"');
    expect((html.match(/<button/g) ?? []).length).toBe(3);
    // name first, the phone after the card button
    expect(html.indexOf('data-testid="live-card-title"')).toBeLessThan(html.indexOf('data-testid="live-card-phone"'));
  });

  it("7. a long phone with spaces stays whole (no clamp class around it)", async () => {
    const rows = ROWS.map((r) => rowOf("مطعم", "+966 (50) 123-4567"));
    const html = await render(HEADERS, rows);
    expect(html).toContain(">+966 (50) 123-4567</a>");
    expect(html).toContain('href="tel:+966501234567"');
    const anchor = html.match(/<a [^>]*data-testid="live-card-phone"[^>]*>/)![0];
    expect(anchor).not.toContain("line-clamp");
    expect(anchor).not.toContain("truncate");
  });

  it("8. COUNTER: a sheet with no phone column renders its cards exactly as before: card IS the button, no anchor, no live-card-phone", async () => {
    const headers = ["الاسم", "المدينة", "العنوان", "التقييم"];
    const rows = ROWS.map((r) => [r[0], r[1], r[2], r[4]]);
    const html = await render(headers, rows);
    expect(html).not.toContain("live-card-phone");
    expect(html).not.toContain("<a ");
    expect(html).not.toContain("tel:");
    expect((html.match(/<button type="button" role="listitem" data-testid="live-card"/g) ?? []).length).toBe(3);
  });

  it("9. COUNTER: a reviews/posts sheet (long-first «النص», numbers) is unchanged: no phone, card is the button", async () => {
    const headers = ["النص", "الحساب", "الإعجابات"];
    const rows = [[T("إعلان رسمي عن فتح باب التقديم للمنحة الدراسية في الرياض هذا الأسبوع لجميع الطلاب."), T("saudimoh"), { k: "number", v: "12" } as LiveCell]];
    const html = await render(headers, rows);
    expect(html).not.toContain("live-card-phone");
    expect((html.match(/<button type="button" role="listitem"/g) ?? []).length).toBe(1);
  });

  it("10. COUNTER: a card whose own phone cell is empty (the sheet has a phone column) has no anchor, but still renders", async () => {
    const rows = [ROWS[0], ROWS[1].map((c, i) => (i === 3 ? ({ k: "empty", v: "" } as LiveCell) : c)), ROWS[2]];
    const html = await render(HEADERS, rows);
    expect((html.match(/data-testid="live-card-phone"/g) ?? []).length).toBe(2);
    expect((html.match(/data-testid="live-card"/g) ?? []).length).toBe(3);
  });
});

describe("PR-7 listener-path pins on LiveSheetPanel.tsx (#837 Code Reviewer P2: M9/M10)", () => {
  const src = readFileSync(resolve(process.cwd(), "src/components/mission/LiveSheetPanel.tsx"), "utf8");
  const add = src.indexOf('window.addEventListener("resize", measure);');
  const early = src.indexOf('if (typeof ResizeObserver === "undefined") return () => window.removeEventListener("resize", measure);');
  const ro = src.indexOf("new ResizeObserver(measure)");

  it("11. M9: the window listener is registered BEFORE the ResizeObserver early return, so no-observer browsers still re-measure", () => {
    expect(add).toBeGreaterThan(-1);
    expect(early).toBeGreaterThan(add);
    expect(ro).toBeGreaterThan(early);
  });

  it("12. M10: BOTH exits remove the listener, and the observer exit also disconnects the observer", () => {
    expect(early).toBeGreaterThan(-1);
    const cleanup = src.slice(ro, src.indexOf("}, []);", ro));
    expect(cleanup).toContain("ro.disconnect();");
    expect(cleanup).toContain('window.removeEventListener("resize", measure);');
    expect(src.split('window.removeEventListener("resize", measure)').length - 1).toBe(2);
    expect(src.split('window.addEventListener("resize", measure)').length - 1).toBe(1);
  });
});

describe("PR-7 card phone: G8 pin (the card opens the row, the number only dials) and the 44px target", () => {
  // no DOM environment is installed (no jsdom / testing-library), so a literal click cannot run: the event wiring is pinned on the card's own JSX and its rendered markup
  const src = readFileSync(resolve(process.cwd(), "src/components/mission/LiveSheetCards.tsx"), "utf8");
  const start = src.indexOf("return lines.phone ? (");
  const end = src.indexOf(") : (", start);
  const block = src.slice(start, end);
  it("G8: the phone card is a div with NO handler, ONE open-row button, and a sibling anchor with NO handler", () => {
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const openTag = block.slice(0, block.indexOf(">") + 1);
    expect(openTag).toContain('role="listitem"');
    expect(openTag).not.toContain("onClick");
    expect(block.match(/onClick=/g)?.length ?? 0).toBe(1);
    const btn = block.slice(block.indexOf("<button"), block.indexOf("</button>") + 9);
    expect(btn).toContain("onClick={() => setDetail(i)}");
    const anchor = block.slice(block.indexOf("<a "), block.indexOf("</a>") + 4);
    expect(anchor).not.toContain("onClick");
    expect(anchor).toContain("href={lines.phone.href}");
    expect(block.indexOf("</button>")).toBeLessThan(block.indexOf("<a "));
  });
  it("G8: rendered, each phone card holds exactly one button and its anchor is outside it", async () => {
    const html = await render(HEADERS, ROWS);
    expect((html.match(/<button/g) ?? []).length).toBe(3);
    expect((html.match(/<a href="tel:/g) ?? []).length).toBe(3);
    for (const block of html.match(/<button[\s\S]*?<\/button>/g) ?? []) expect(block).not.toContain("<a ");
  });
  it("the phone anchor is a 44px touch target (audit-phase4-mobile), not 32px", () => {
    const anchor = block.slice(block.indexOf("<a "), block.indexOf("</a>") + 4);
    expect(anchor).toContain("min-h-[44px]");
    expect(anchor).not.toContain("min-h-[32px]");
  });
});


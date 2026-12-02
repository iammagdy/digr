/** DT-20261202-size-next3 (D-0389): the shared quote locator, moved verbatim from agent/src/llmPlanner/planner.ts (foldForSpan, spansOf) and agent/src/sizeEnforce.ts (maskedSizeTurns, one turn), so the
 * plan check (src/lib) locates a size quote exactly as the agent does. Pure; no words are read. */

/** Arabic letters, digits and spaces folded the same way on both sides, so a quote is located in the customer's text whatever its spelling variant; positions are positions in the folded text. */
export function foldForSpan(text: string): string {
  let out = "";
  let space = false;
  for (const ch of String(text ?? "")) {
    const code = ch.codePointAt(0)!;
    if ((code >= 0x064b && code <= 0x065f) || code === 0x0670 || code === 0x0640 || (code >= 0x200b && code <= 0x200f) || code === 0xfeff) continue;
    let c = ch;
    if (code >= 0x0660 && code <= 0x0669) c = String(code - 0x0660);
    else if (code >= 0x06f0 && code <= 0x06f9) c = String(code - 0x06f0);
    else if ("أإآٱ".includes(ch)) c = "ا";
    else if (ch === "ى") c = "ي";
    else if (ch === "ة") c = "ه";
    c = c.toLowerCase();
    if (/\s/.test(c)) { if (!space && out !== "") out += " "; space = true; continue; }
    space = false;
    out += c;
  }
  return out.trimEnd();
}

/** Every [start, end) of a quote in the folded customer text; none for a quote of fewer than two letters.
 * D-0371 FIX-1 (F2): a match never cuts into a digit run: a quote that starts (ends) with a digit is not located where the text has a digit just before (after) it, so «٥١» is never found inside «١٥١» and «٢٠٠» never inside «٢٠٠٠» (the fold turns Arabic-Indic and Persian digits into ASCII first). */
const DIGIT = /[0-9]/;
export function spansOf(text: string, quote: string): Array<[number, number]> {
  const q = foldForSpan(quote).trim();
  if (q.length < 2) return [];
  const out: Array<[number, number]> = [];
  for (let at = text.indexOf(q); at >= 0; at = text.indexOf(q, at + 1)) {
    if (DIGIT.test(q[0]) && at > 0 && DIGIT.test(text[at - 1])) continue;
    if (DIGIT.test(q[q.length - 1]) && at + q.length < text.length && DIGIT.test(text[at + q.length])) continue;
    out.push([at, at + q.length]);
  }
  return out;
}

/** `text` with every located span of `quotes` blanked (spaces of the same length): the span is located on the folded text by the digit-boundary locator and mapped back to the raw text by folding
 * prefixes (the fold drops marks and collapses spaces, so it is not length-preserving). The body of agent/src/sizeEnforce.ts maskedSizeTurns for one turn. */
export function blankQuoteSpans(text: string, quotes: ReadonlyArray<string>): string {
  const firstIndex = (lo: number, hi: number, hit: (i: number) => boolean): number => {
    while (lo < hi) { const mid = (lo + hi) >> 1; if (hit(mid)) hi = mid; else lo = mid + 1; }
    return lo;
  };
  const raw = String(text ?? "");
  const chars = Array.from(raw);
  const folded = foldForSpan(raw);
  const foldedLen = (n: number): number => foldForSpan(chars.slice(0, n).join("")).length;
  const out = [...chars];
  for (const quote of quotes) {
    for (const [s, e] of spansOf(folded, quote)) {
      const from = firstIndex(0, chars.length, (i) => foldedLen(i + 1) > s);
      const to = firstIndex(0, chars.length, (j) => foldedLen(j) >= e);
      for (let k = from; k < Math.max(from, to); k += 1) out[k] = " ";
    }
  }
  return out.join("");
}

/** true when EVERY quote is located in `text` (a quote of fewer than two folded letters is never located). */
export function quotesLocated(text: string, quotes: ReadonlyArray<string>): boolean {
  const folded = foldForSpan(String(text ?? ""));
  return quotes.every((q) => spansOf(folded, q).length > 0);
}

/** size-next3 A1 (D-0389): what a stored size quote counts, read from the customer's own located words: the word right after its LAST number (the size unit, «موظف» in «من ٣ إلى ٢٠ موظف» and in
 * «حجم كل شركة لا يتجاوز ٢٠٠ موظف») and its last two numbers (the range). No unit word after the last number → null. No word list. */
export function sizeUnitOf(quote: string): { unit: string | null; numbers: number[] } {
  const folded = foldForSpan(String(quote ?? ""));
  const runs = [...folded.matchAll(/[0-9]+/g)];
  const numbers = runs.slice(-2).map((m) => Number(m[0])).filter((n) => Number.isSafeInteger(n) && n > 0);
  const last = runs[runs.length - 1];
  const next = last ? (folded.slice((last.index ?? 0) + last[0].length).trim().split(" ")[0] ?? "") : "";
  return { unit: next !== "" && !/[0-9]/.test(next) ? next : null, numbers };
}

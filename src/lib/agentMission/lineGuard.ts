import { toArabicDigits } from "../arabicDigits";
import { hasArabicScript } from "../arabicNormalize";
import { foreignLatinIn, latinWordsOf, writtenLatinWords } from "./shownWords";
import { customerSafeText } from "./text";

/**
 * THE ONE LINE GUARD of the customer's texts (moved whole out of `guardViewText`, DT-20261209-partial-delivery-r3, same steps; the Arabic-script test is the shared `hasArabicScript`, the same U+0600–U+06FF test as the regex it replaces: no Arabic regex here): 1. an internal phrase becomes its Arabic meaning (customerSafeText);
 * 2. a Latin word the customer did not write removes the line (a word the customer wrote is theirs to see); 3. a technical name becomes the neutral words; 4. digits are Arabic-Indic.
 * `guardViewText` (the card), the orders page and the e-mail all read a stored line through THIS function, so one stored line is the same text on every surface.
 */
export function customerLineGuardOf(requestText: string): (s: string) => string {
  const written = writtenLatinWords([requestText]);
  return (s: string): string => {
    const t0 = String(s ?? "").trim();
    if (!t0) return "";
    const t = t0;
    if (latinWordsOf(t).length === 0) return customerSafeText(t);
    if (foreignLatinIn(t, written).length > 0) return hasArabicScript(t) ? "" : customerSafeText(t, "");
    return /[A-Za-z0-9]+_[A-Za-z0-9_]+/.test(t) ? customerSafeText(t) : toArabicDigits(t);
  };
}

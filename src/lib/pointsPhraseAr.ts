import { formatAr } from "./arabicDigits";

/**
 * A POINTS PHRASE (DT-20261204-free-route-price C0, Designer-approved): the value in Arabic-Indic digits and the unit chosen from that same displayed value —
 * 1 → «١ نقطة», 2 → «٢ من النقاط», an integer 3 to 10 → «نقاط», an integer 11 or more → «نقطة», a fraction or zero → «نقطة». Pure; the number is shown as given, never computed here.
 */
export function pointsPhraseAr(value: number): string {
  const shown = formatAr(value);
  if (!Number.isInteger(value) || value === 0 || value > 10 || value < 0) return `${shown} نقطة`;
  if (value === 1) return `${shown} نقطة`;
  if (value === 2) return `${shown} من النقاط`;
  return `${shown} نقاط`;
}

/** C0 (COPY.md): the clause of an ESTIMATE price line that tells the customer when the final price appears. Client-safe: the card splits the line on it. */
export const FINAL_PRICE_CLAUSE_AR = "السعر النهائي يظهر في خطتك قبل أن توافق";

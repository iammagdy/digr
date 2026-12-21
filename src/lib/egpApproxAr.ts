import { formatAr } from "./arabicDigits";
import { DEFAULT_CREDIT_VALUE_EGP } from "./creditValue";
import { CURRENCY_UNIT } from "./calculator/copy";

/**
 * DT-20261221-sunzu-ux (D-0692): THE APPROXIMATE EGP OF A SHOWN POINTS FIGURE, display only («(≈ ١٤٫٥ جنيه)»). Pure and client-safe; it never changes a points number.
 * The credit value is the calculator's own fallback (creditValue.ts DEFAULT_CREDIT_VALUE_EGP), the value a static page can read; a caller may pass another.
 * Rounding (stated rule, PLAN §3 + HoCR G1 C1): EGP = points x credit value, in whole micro-pounds; then 100 EGP and up -> whole pounds,
 * 1 to under 100 -> one decimal, under 1 -> two decimals; the step is never finer than the power of ten at or below
 * (the points figure's last shown digit x the credit value), so the EGP never claims more precision than the points; rounding that cap DOWN
 * keeps step <= value, so a priced row never shows «≈ ٠». Half rounds up; trailing zeros dropped. Under one piastre -> «(≈ أقل من ٠٫٠١ جنيه)».
 * No points, zero, a negative or a non-finite value -> "" (no «≈ ٠»).
 */
/** U+00A0 inside the chunk (O-SUNZU2-FIX1): «(≈ X جنيه)» never breaks across lines; the line may break only before «(». */
const NBSP = "\u00A0";
export const EGP_UNDER_PIASTRE_AR = `(≈${NBSP}أقل${NBSP}من${NBSP}${formatAr(0.01)}${NBSP}${CURRENCY_UNIT})`;
const MICRO = 1_000_000;
const decimalsOf = (x: number): number => { const s = String(x); const i = s.indexOf("."); return s.includes("e") ? 6 : i < 0 ? 0 : s.length - i - 1; };

export function egpApproxAr(points: number, creditValueEgp: number = DEFAULT_CREDIT_VALUE_EGP): string {
  if (!Number.isFinite(points) || points <= 0 || !Number.isFinite(creditValueEgp) || creditValueEgp <= 0) return "";
  const micro = Math.round(points * creditValueEgp * MICRO);
  if (micro < 10_000) return EGP_UNDER_PIASTRE_AR;
  const ruleStep = micro >= 100 * MICRO ? MICRO : micro >= MICRO ? MICRO / 10 : MICRO / 100;
  const pointsStepMicro = Math.round(10 ** -Math.min(decimalsOf(points), 6) * creditValueEgp * MICRO);
  const capStep = pointsStepMicro <= 1 ? 1 : 10 ** Math.floor(Math.log10(pointsStepMicro) + 1e-9);
  const step = Math.max(ruleStep, capStep);
  const q = Math.floor((micro + step / 2) / step) * step;
  const dec = Math.max(0, Math.round(Math.log10(MICRO / step)));
  return `(≈${NBSP}${formatAr(Number((q / MICRO).toFixed(dec)))}${NBSP}${CURRENCY_UNIT})`;
}

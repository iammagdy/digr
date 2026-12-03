"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useOptionalUser } from "@/hooks/useUser";
import { formatAr, toArabicDigits } from "@/lib/arabicDigits";
import {
  BUDGET_LABEL,
  BUDGET_ZERO_HINT,
  CALC_FOOTER_HONEST_LINE,
  CATALOG_EMPTY,
  CHAT_LINK,
  CURRENCY_UNIT,
  LIST_COL_CAP_V32,
  LIST_COL_KIND,
  MIN_UNAVAILABLE_LINE,
  MODE_BUDGET,
  MODE_TARGET,
  ROW_CEILING_VALUE,
  ROW_MIN_REQUESTS_LABEL,
  TARGET_COUNT_LABEL,
  TARGET_DECREASE,
  TARGET_INCREASE,
  TARGET_KIND_LABEL,
  minTopupAr,
  overCapAr,
  packageFitAr,
  pointsEgpAr,
  rowAr,
  targetResultAr,
} from "@/lib/calculator/copy";
import type { CalculatorPresetPayload, CalculatorValuePayload } from "@/lib/calculator/rates";
import { egpToPoints, parseTopupPointsInput, pointsToEgp, validateSubmittedEgp } from "@/lib/topupAmount";

export type CalculatorMode = "budget" | "target";

export interface CalculatorBudgetPriceResponse {
  points: number;
  egp: number;
  minRequests: number | null;
  counts: Record<string, number>;
}

export interface CalculatorTargetPriceResponse {
  row: string;
  count: number;
  maxChargePoints: number;
  maxChargeEgp: number;
  reservePoints: number;
  overCap: boolean;
  aboveCeiling: boolean;
  largestAllowed: number;
  package: { egp: number; times: number } | null;
}

export interface CalculatorProps {
  initialRates?: CalculatorValuePayload | null;
  signedIn?: boolean;
}

const FETCH_TIMEOUT_MS = 8000;
const PRICE_DEBOUNCE_MS = 150;
const LIMIT_NO_CHAT_CHARGE = "لا يُخصم أي رصيد أثناء المحادثة أو إعداد الخطة؛ مفيش أي خصم على الشات أو تجهيز الخطة.";
const LIMIT_PAY_DELIVERED = "بتدفع بس للي يوصلك، والباقي رجع لمحفظتك.";

function parseInputInt(raw: string): number {
  return parseTopupPointsInput(raw) ?? 0;
}

export default function Calculator({ initialRates = null, signedIn }: CalculatorProps) {
  const user = useOptionalUser();
  const isSignedIn = typeof signedIn === "boolean" ? signedIn : Boolean(user);

  const [mode, setMode] = useState<CalculatorMode>("budget");
  const [rates, setRates] = useState<CalculatorValuePayload | null>(initialRates);
  const [loadFailed, setLoadFailed] = useState<boolean>(false);

  const firstPresetEgp = initialRates?.presets?.[0]?.egp ?? 100;
  const [amountInput, setAmountInput] = useState<string>(toArabicDigits(firstPresetEgp));
  const [budgetPrice, setBudgetPrice] = useState<CalculatorBudgetPriceResponse | null>(null);
  const [budgetPending, setBudgetPending] = useState<boolean>(false);
  const [budgetFailed, setBudgetFailed] = useState<boolean>(false);

  const [selectedKindId, setSelectedKindId] = useState<string>(initialRates?.rows?.[0]?.id ?? "");
  const [targetCountInput, setTargetCountInput] = useState<string>(toArabicDigits(20));
  const [targetPrice, setTargetPrice] = useState<CalculatorTargetPriceResponse | null>(null);
  const [targetPending, setTargetPending] = useState<boolean>(false);
  const [targetFailed, setTargetFailed] = useState<boolean>(false);

  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const priceSeqRef = useRef<number>(0);

  // Load rates once with 1 automatic retry and manual AbortController timeout (Safari 15 safe).
  useEffect(() => {
    if (initialRates) {
      setRates(initialRates);
      if (!selectedKindId && initialRates.rows.length > 0) {
        setSelectedKindId(initialRates.rows[0].id);
      }
      return;
    }

    let active = true;
    let activeController: AbortController | null = null;
    let activeTimer: ReturnType<typeof setTimeout> | null = null;

    const loadValue = async (attempt: number) => {
      const controller = new AbortController();
      activeController = controller;
      const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
      activeTimer = timer;
      try {
        const res = await fetch("/api/calculator/value", { signal: controller.signal });
        if (!res.ok) throw new Error("rates_unavailable");
        const data = (await res.json()) as CalculatorValuePayload;
        if (!active) return;
        setRates(data);
        setLoadFailed(false);
        if (data.presets.length > 0) {
          setAmountInput(toArabicDigits(data.presets[0].egp));
        }
        if (data.rows.length > 0) {
          setSelectedKindId((prev) => prev || data.rows[0].id);
        }
      } catch {
        if (!active) return;
        if (attempt < 1) {
          clearTimeout(timer);
          await loadValue(attempt + 1);
          return;
        }
        setLoadFailed(true);
      } finally {
        clearTimeout(timer);
      }
    };

    void loadValue(0);

    return () => {
      active = false;
      if (activeTimer) clearTimeout(activeTimer);
      if (activeController) activeController.abort();
    };
  }, [initialRates]);

  const parsedEgp = parseInputInt(amountInput);
  const matchingPreset: CalculatorPresetPayload | null =
    rates?.presets.find((p) => p.egp === parsedEgp) ?? null;
  const computedPoints = rates ? (matchingPreset ? matchingPreset.points : egpToPoints(parsedEgp, rates.cv)) : 0;
  const parsedCount = Math.max(1, parseInputInt(targetCountInput) || 1);

  // Debounced server price fetch for free-input Direction A or Direction B, with sequence guard (N-C).
  useEffect(() => {
    if (!rates) return;
    if (debounceRef.current) clearTimeout(debounceRef.current);

    if (mode === "budget") {
      if (matchingPreset || parsedEgp <= 0) {
        setBudgetPending(false);
        setBudgetFailed(false);
        return;
      }
      const seq = ++priceSeqRef.current;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
      setBudgetPending(true);
      debounceRef.current = setTimeout(() => {
        fetch(`/api/calculator/price?points=${encodeURIComponent(String(computedPoints))}`, {
          signal: controller.signal,
        })
          .then((res) => (res.ok ? res.json() : Promise.reject(new Error("price_unavailable"))))
          .then((data: CalculatorBudgetPriceResponse) => {
            if (seq !== priceSeqRef.current) return;
            setBudgetPrice(data);
            setBudgetFailed(false);
          })
          .catch(() => {
            if (seq !== priceSeqRef.current) return;
            setBudgetFailed(true);
          })
          .finally(() => {
            clearTimeout(timer);
            if (seq === priceSeqRef.current) setBudgetPending(false);
          });
      }, PRICE_DEBOUNCE_MS);

      return () => {
        if (debounceRef.current) clearTimeout(debounceRef.current);
        clearTimeout(timer);
        controller.abort();
      };
    }

    if (!selectedKindId) return;
    const seq = ++priceSeqRef.current;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    setTargetPending(true);
    debounceRef.current = setTimeout(() => {
      fetch(
        `/api/calculator/price?row=${encodeURIComponent(selectedKindId)}&count=${encodeURIComponent(String(parsedCount))}`,
        { signal: controller.signal },
      )
        .then((res) => (res.ok ? res.json() : Promise.reject(new Error("price_unavailable"))))
        .then((data: CalculatorTargetPriceResponse) => {
          if (seq !== priceSeqRef.current) return;
          setTargetPrice(data);
          setTargetFailed(false);
        })
        .catch(() => {
          if (seq !== priceSeqRef.current) return;
          setTargetFailed(true);
        })
        .finally(() => {
          clearTimeout(timer);
          if (seq === priceSeqRef.current) setTargetPending(false);
        });
    }, PRICE_DEBOUNCE_MS);

    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
      clearTimeout(timer);
      controller.abort();
    };
  }, [rates, mode, parsedEgp, computedPoints, matchingPreset, selectedKindId, parsedCount]);

  const chatHref = isSignedIn ? "/dashboard/chat" : "/register";
  const minOverCap = rates ? rates.minChargePoints > rates.capPoints : false;
  const minRowAvailable = rates ? rates.minChargePoints > 0 && !minOverCap : false;

  const activeCounts: Record<string, number> | null = matchingPreset
    ? matchingPreset.counts
    : budgetPrice && budgetPrice.points === computedPoints
      ? budgetPrice.counts
      : null;
  const activeMinRequests: number | null = matchingPreset
    ? matchingPreset.minRequests
    : budgetPrice && budgetPrice.points === computedPoints
      ? budgetPrice.minRequests
      : null;

  const showMinTopupWarn =
    Boolean(rates) &&
    parsedEgp > 0 &&
    !matchingPreset &&
    (() => {
      const check = validateSubmittedEgp(parsedEgp, rates!.cv);
      return !check.ok && (check.problem === "below_min" || check.problem === "invalid");
    })();

  const selectedRow = rates?.rows.find((r) => r.id === selectedKindId) ?? null;
  const maxPresetEgp = rates?.presets.length ? rates.presets[rates.presets.length - 1].egp : 1000;

  return (
    <section
      data-testid="calculator-root"
      dir="rtl"
      lang="ar"
      className="flex flex-col gap-5 rounded-[20px] border border-ln bg-sf p-5"
    >
      {/* Mode switch */}
      <div role="tablist" aria-label="اتجاه الحاسبة" className="inline-flex self-start rounded-full border border-ln bg-bg p-1">
        <button
          type="button"
          role="tab"
          aria-selected={mode === "budget"}
          onClick={() => setMode("budget")}
          className={`min-h-11 rounded-full px-4 text-sm font-medium transition-colors ${
            mode === "budget" ? "bg-ac text-onac" : "text-ink2"
          }`}
        >
          {MODE_BUDGET}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === "target"}
          onClick={() => setMode("target")}
          className={`min-h-11 rounded-full px-4 text-sm font-medium transition-colors ${
            mode === "target" ? "bg-ac text-onac" : "text-ink2"
          }`}
        >
          {MODE_TARGET}
        </button>
      </div>

      {/* Direction A: Budget */}
      {mode === "budget" ? (
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-2">
            <label htmlFor="calc-budget-input" className="text-sm font-medium text-ink">
              {BUDGET_LABEL}
            </label>
            <div className="flex min-h-12 w-full items-center rounded-[14px] border border-ln2 bg-bg px-3.5 transition-colors focus-within:border-ac">
              <input
                id="calc-budget-input"
                type="text"
                inputMode="numeric"
                value={amountInput}
                onChange={(e) => setAmountInput(toArabicDigits(e.target.value))}
                placeholder="١٠٠"
                className="min-w-0 flex-1 bg-transparent py-3 text-[15px] tabular-nums text-ink outline-none placeholder:text-mut"
              />
              <span className="ms-2 shrink-0 select-none text-sm font-medium text-ink2">
                {CURRENCY_UNIT}
              </span>
            </div>
          </div>

          {rates?.presets.length ? (
            <div className="grid grid-cols-2 gap-2 min-[560px]:grid-cols-4" data-testid="calculator-chips">
              {rates.presets.map((preset) => {
                const active = parsedEgp === preset.egp;
                return (
                  <button
                    key={preset.egp}
                    type="button"
                    onClick={() => setAmountInput(toArabicDigits(preset.egp))}
                    className={`min-h-11 w-full whitespace-nowrap rounded-full border px-3 text-center text-sm tabular-nums transition-colors ${
                      active ? "border-ac bg-ac text-onac" : "border-ln2 bg-bg text-ink"
                    }`}
                  >
                    {formatAr(preset.egp)}{"\u00A0"}{CURRENCY_UNIT}
                  </button>
                );
              })}
            </div>
          ) : null}

          <div
            data-testid="calculator-result"
            aria-busy={!rates && !loadFailed ? true : undefined}
            className="rounded-[14px] border border-ln bg-bg px-4 py-3.5"
          >
            {!rates && !loadFailed ? (
              <div
                data-testid="calculator-skeleton"
                role="status"
                aria-label="جارٍ تحميل الأسعار"
                className="flex flex-col gap-2 min-[560px]:flex-row min-[560px]:items-center min-[560px]:justify-between"
              >
                <div
                  aria-hidden="true"
                  className="h-[34px] w-40 max-w-full rounded-lg bg-sf2 motion-safe:animate-pulse motion-reduce:animate-none"
                />
                <div
                  aria-hidden="true"
                  className="h-4 w-36 max-w-full rounded bg-sf2 motion-safe:animate-pulse motion-reduce:animate-none"
                />
                <span className="sr-only">جارٍ تحميل الأسعار</span>
              </div>
            ) : loadFailed ? (
              <p className="m-0 text-sm text-ink2">{CATALOG_EMPTY}</p>
            ) : parsedEgp <= 0 ? (
              <p className="m-0 text-sm text-ink2">{BUDGET_ZERO_HINT}</p>
            ) : (
              <div className="flex flex-col gap-2 min-[560px]:flex-row min-[560px]:items-center min-[560px]:justify-between">
                <p className="m-0 flex items-baseline gap-2 font-display text-[28px] font-semibold leading-[1.2] tabular-nums text-ink">
                  <span>= {formatAr(computedPoints)}</span>
                  <span className="text-base font-medium text-ink2">نقطة</span>
                </p>
                <div className="flex flex-col gap-1 min-[560px]:items-end min-[560px]:text-end">
                  <p className="m-0 text-xs leading-[1.6] text-ink2">
                    النقطة = {formatAr(rates!.cv)}{"\u00A0"}{CURRENCY_UNIT}
                    {minOverCap ? ` · ${MIN_UNAVAILABLE_LINE}` : ""}
                  </p>
                  {showMinTopupWarn ? (
                    <p className="m-0 text-xs leading-[1.6] text-goldT">{minTopupAr(rates!.minTopupPoints, rates!.cv)}</p>
                  ) : null}
                  {budgetFailed ? <p className="m-0 text-xs leading-[1.6] text-ink2">{CATALOG_EMPTY}</p> : null}
                </div>
              </div>
            )}
          </div>

          {!minOverCap ? (
            <div
              data-testid="calculator-rows"
              aria-busy={!rates && !loadFailed ? true : undefined}
              className="flex flex-col border-t border-ln pt-3"
            >
              <div className="flex items-center justify-between pb-2 text-xs text-mut">
                <span>{LIST_COL_KIND}</span>
                <span>{LIST_COL_CAP_V32}</span>
              </div>
              {!rates && !loadFailed
                ? Array.from({ length: 8 }).map((_, idx) => (
                    <div
                      key={idx}
                      aria-hidden="true"
                      data-testid="calculator-row-skeleton"
                      className="flex items-center justify-between border-t border-ln py-2.5"
                    >
                      <div className="flex flex-col gap-1">
                        <div className="h-[18px] w-28 rounded bg-sf2 motion-safe:animate-pulse motion-reduce:animate-none" />
                        <div className="h-4 w-40 rounded bg-sf2 motion-safe:animate-pulse motion-reduce:animate-none" />
                      </div>
                      <div className="h-[18px] w-20 rounded bg-sf2 motion-safe:animate-pulse motion-reduce:animate-none" />
                    </div>
                  ))
                : rates?.rows.map((row) => {
                    const count = activeCounts ? activeCounts[row.id] ?? 0 : null;
                    return (
                      <div key={row.id} className="flex items-center justify-between border-t border-ln py-2.5 text-sm">
                        <div className="flex flex-col">
                          <span className="text-ink">{row.labelAr}</span>
                          <span className="text-[12px] text-mut">{row.scopeAr}</span>
                        </div>
                        <span className="tabular-nums text-ink2">
                          {budgetPending && !matchingPreset ? (
                            <span
                              role="status"
                              aria-label="جارٍ حساب السعر"
                              className="inline-block h-4 w-20 rounded bg-sf2 align-middle motion-safe:animate-pulse motion-reduce:animate-none"
                            />
                          ) : count === null ? (
                            "—"
                          ) : (
                            rowAr(count, row.noun, rates.ceilingRows)
                          )}
                        </span>
                      </div>
                    );
                  })}
              {rates && activeMinRequests !== null && minRowAvailable ? (
                <div className="flex items-center justify-between border-t border-ln py-2.5 text-sm">
                  <span className="text-ink">{ROW_MIN_REQUESTS_LABEL}</span>
                  <span className="tabular-nums text-ink2">{formatAr(activeMinRequests)}</span>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : (
        /* Direction B: Target */
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-2">
            <span className="text-sm font-medium text-ink">{TARGET_KIND_LABEL}</span>
            <div className="grid grid-cols-2 gap-2 min-[640px]:grid-cols-4" data-testid="calculator-target-kinds">
              {(rates?.rows ?? []).map((row) => (
                <button
                  key={row.id}
                  type="button"
                  onClick={() => setSelectedKindId(row.id)}
                  className={`min-h-11 w-full whitespace-nowrap rounded-full border px-3 text-center text-sm transition-colors ${
                    selectedKindId === row.id ? "border-ac bg-ac text-onac" : "border-ln2 bg-bg text-ink"
                  }`}
                >
                  {row.labelAr}
                </button>
              ))}
            </div>
            {selectedRow ? <p className="m-0 text-xs text-mut">{selectedRow.scopeAr}</p> : null}
          </div>

          <div className="flex flex-col gap-2">
            <label htmlFor="calc-target-count" className="text-sm font-medium text-ink">
              {TARGET_COUNT_LABEL}
            </label>
            <div className="flex items-center gap-2">
              <button
                type="button"
                aria-label={TARGET_DECREASE}
                onClick={() => setTargetCountInput(toArabicDigits(Math.max(1, parsedCount - 1)))}
                className="min-h-11 min-w-11 rounded-full border border-ln2 bg-bg text-base text-ink"
              >
                -
              </button>
              <input
                id="calc-target-count"
                type="text"
                inputMode="numeric"
                value={targetCountInput}
                onChange={(e) => setTargetCountInput(toArabicDigits(e.target.value))}
                className="min-h-11 w-24 rounded-[14px] border border-ln2 bg-bg px-3 text-center text-[15px] text-ink outline-none focus:border-ac"
              />
              <button
                type="button"
                aria-label={TARGET_INCREASE}
                onClick={() => setTargetCountInput(toArabicDigits(parsedCount + 1))}
                className="min-h-11 min-w-11 rounded-full border border-ln2 bg-bg text-base text-ink"
              >
                +
              </button>
            </div>
          </div>

          <div
            data-testid="calculator-result"
            aria-busy={(!rates && !loadFailed) || targetPending || !targetPrice ? true : undefined}
            className="rounded-[14px] border border-ln bg-bg px-4 py-3.5"
          >
            {!rates && !loadFailed ? (
              <div
                data-testid="calculator-skeleton"
                role="status"
                aria-label="جارٍ تحميل الأسعار"
                className="flex flex-col gap-2 min-[640px]:flex-row min-[640px]:items-center min-[640px]:justify-between min-[640px]:gap-4"
              >
                <div
                  aria-hidden="true"
                  className="h-7 w-56 max-w-full rounded-lg bg-sf2 motion-safe:animate-pulse motion-reduce:animate-none"
                />
                <div
                  aria-hidden="true"
                  className="h-4 w-48 max-w-full rounded bg-sf2 motion-safe:animate-pulse motion-reduce:animate-none"
                />
                <span className="sr-only">جارٍ تحميل الأسعار</span>
              </div>
            ) : minOverCap ? (
              <p className="m-0 text-sm text-ink2">{MIN_UNAVAILABLE_LINE}</p>
            ) : loadFailed || targetFailed ? (
              <p className="m-0 text-sm text-ink2">{CATALOG_EMPTY}</p>
            ) : targetPending || !targetPrice ? (
              <div
                data-testid="calculator-skeleton"
                role="status"
                aria-label="جارٍ حساب السعر"
                className="flex flex-col gap-2 min-[640px]:flex-row min-[640px]:items-center min-[640px]:justify-between min-[640px]:gap-4"
              >
                <div
                  aria-hidden="true"
                  className="h-7 w-56 max-w-full rounded-lg bg-sf2 motion-safe:animate-pulse motion-reduce:animate-none"
                />
                <div
                  aria-hidden="true"
                  className="h-4 w-48 max-w-full rounded bg-sf2 motion-safe:animate-pulse motion-reduce:animate-none"
                />
                <span className="sr-only">جارٍ حساب السعر</span>
              </div>
            ) : targetPrice.overCap || targetPrice.aboveCeiling ? (
              <div className="flex flex-col gap-1">
                {selectedRow ? (
                  <p className="m-0 text-sm font-medium text-ink">
                    {overCapAr(rates!.capPoints, rates!.cv, targetPrice.largestAllowed, selectedRow.noun)}
                  </p>
                ) : null}
                {targetPrice.aboveCeiling ? <p className="m-0 text-xs text-ink2">{ROW_CEILING_VALUE}</p> : null}
              </div>
            ) : (
              <div className="flex flex-col gap-2 min-[640px]:flex-row min-[640px]:items-center min-[640px]:justify-between min-[640px]:gap-4">
                <p className="m-0 text-xl font-semibold leading-[1.4] tabular-nums text-ink">
                  {targetResultAr(targetPrice.maxChargePoints, targetPrice.maxChargeEgp)}
                </p>
                <p className="m-0 shrink-0 text-xs leading-[1.6] text-ink2 min-[640px]:text-end">
                  {targetPrice.package
                    ? packageFitAr(targetPrice.package.egp, targetPrice.package.times)
                    : `أكبر من باقة ${formatAr(maxPresetEgp)}\u00A0جنيه؛ اشحن أكتر من باقة أو قلّل العدد.`}
                </p>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Limits block + honest footer (SPEC-v3.2) */}
      <div data-testid="calculator-limits" className="flex flex-col gap-1.5 border-t border-ln pt-4 text-sm leading-[1.8] text-ink2">
        {rates ? (
          <p className="m-0">{`أقصى حد للطلب الواحد: ${pointsEgpAr(rates.capPoints, rates.cv)}.`}</p>
        ) : null}
        {rates && rates.minChargePoints > 0 ? (
          <p className="m-0">
            {`أقل طلب يُحسب: ${formatAr(rates.minChargePoints)}\u00A0نقطة · ${formatAr(pointsToEgp(rates.minChargePoints, rates.cv))}\u00A0${CURRENCY_UNIT} عند التسليم.`}
          </p>
        ) : null}
        <p className="m-0">{LIMIT_NO_CHAT_CHARGE}</p>
        <p className="m-0">{LIMIT_PAY_DELIVERED}</p>
      </div>
      <p data-testid="calculator-footer" className="m-0 text-xs leading-[1.7] text-mut">
        {CALC_FOOTER_HONEST_LINE}
      </p>

      {/* Single chat link */}
      <div className="border-t border-ln pt-3">
        <Link href={chatHref} className="text-sm font-medium text-ac underline-offset-4 hover:underline">
          {CHAT_LINK}
        </Link>
      </div>
    </section>
  );
}

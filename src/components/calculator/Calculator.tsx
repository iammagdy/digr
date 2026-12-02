"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useOptionalUser } from "@/hooks/useUser";

/**
 * Placeholder types and copy until Developer's CONTRACT.ts and copy.ts land (DT-20261202-calc-value).
 * No price math runs here; the server computes presets and debounced GET /api/calculator/price responses.
 */
export type CalculatorMode = "budget" | "target";

export interface CalculatorKindPlaceholder {
  id: string;
  labelAr: string;
  scopeAr?: string;
  nounAr: string;
}

export interface CalculatorRatesPlaceholder {
  presetsEgp: readonly number[];
  kinds: readonly CalculatorKindPlaceholder[];
}

export interface CalculatorProps {
  initialRates?: CalculatorRatesPlaceholder | null;
  signedIn?: boolean;
}

// Placeholder copy structure; will be replaced by imports from @/lib/calculator/copy.
const SKELETON_COPY = {
  modeBudget: "معايا كام؟",
  modeTarget: "عايز كام؟",
  budgetLabel: "معاك كام جنيه؟",
  currencyUnit: "جنيه",
  listColKind: "النوع",
  listColCap: "تقريبًا لطلب زي ده",
  targetKindLabel: "اختار نوع البيانات",
  targetCountLabel: "العدد المطلوب",
  targetDecrease: "تقليل العدد",
  targetIncrease: "زيادة العدد",
  loadingLine: "جاري تحميل الأسعار...",
  fallbackLine: "تعذّر تحميل أنواع البيانات حاليًا؛ جرّب التحديث بعد لحظات.",
  limitNoChatCharge: "لا يُخصم أي رصيد أثناء المحادثة أو إعداد الخطة؛ مفيش أي خصم على الشات أو تجهيز الخطة.",
  limitPayDelivered: "بتدفع بس للي يوصلك، والباقي رجع لمحفظتك.",
  honestFooter: "الأرقام دي محسوبة بنفس معادلة السعر على طلبات حقيقية؛ السعر النهائي لطلبك بيظهر في الخطة قبل ما توافق، وبتدفع بس للي يوصلك.",
  chatLink: "عندك طلب معيّن؟ اكتبه في المحادثة وهنجهّزلك خطة بسعرها",
} as const;

const FETCH_TIMEOUT_MS = 8000;
const PRICE_DEBOUNCE_MS = 150;

export default function Calculator({ initialRates = null, signedIn }: CalculatorProps) {
  const user = useOptionalUser();
  const isSignedIn = typeof signedIn === "boolean" ? signedIn : Boolean(user);

  const [mode, setMode] = useState<CalculatorMode>("budget");
  const [amountInput, setAmountInput] = useState<string>("");
  const [selectedKindId, setSelectedKindId] = useState<string>(initialRates?.kinds[0]?.id ?? "");
  const [targetCount, setTargetCount] = useState<number>(20);
  const [rates, setRates] = useState<CalculatorRatesPlaceholder | null>(initialRates);
  const [loadFailed, setLoadFailed] = useState<boolean>(false);
  const [pricePending, setPricePending] = useState<boolean>(false);

  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const priceSeqRef = useRef<number>(0);

  useEffect(() => {
    if (initialRates) {
      setRates(initialRates);
      return;
    }
    let active = true;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

    fetch("/api/calculator/value", { signal: controller.signal })
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error("rates_unavailable"))))
      .then((data: CalculatorRatesPlaceholder) => {
        if (!active) return;
        setRates(data);
        setLoadFailed(false);
        if (!selectedKindId && data?.kinds?.length) {
          setSelectedKindId(data.kinds[0].id);
        }
      })
      .catch(() => {
        if (!active) return;
        setLoadFailed(true);
      })
      .finally(() => {
        clearTimeout(timer);
      });

    return () => {
      active = false;
      clearTimeout(timer);
      controller.abort();
    };
  }, [initialRates, selectedKindId]);

  useEffect(() => {
    if (!rates) return;
    if (debounceRef.current) clearTimeout(debounceRef.current);

    const seq = ++priceSeqRef.current;
    const controller = new AbortController();
    debounceRef.current = setTimeout(() => {
      const query =
        mode === "budget"
          ? `egp=${encodeURIComponent(amountInput)}`
          : `row=${encodeURIComponent(selectedKindId)}&count=${encodeURIComponent(String(targetCount))}`;
      setPricePending(true);
      fetch(`/api/calculator/price?${query}`, { signal: controller.signal })
        .then((res) => (res.ok ? res.json() : Promise.reject(new Error("price_unavailable"))))
        .then(() => {
          if (seq !== priceSeqRef.current) return;
        })
        .catch(() => {
          if (seq !== priceSeqRef.current) return;
        })
        .finally(() => {
          if (seq === priceSeqRef.current) setPricePending(false);
        });
    }, PRICE_DEBOUNCE_MS);

    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
      controller.abort();
    };
  }, [rates, mode, amountInput, selectedKindId, targetCount]);

  const chatHref = isSignedIn ? "/dashboard/chat" : "/register";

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
          className={`min-h-10 rounded-full px-4 text-sm font-medium transition-colors ${
            mode === "budget" ? "bg-ac text-onac" : "text-ink2"
          }`}
        >
          {SKELETON_COPY.modeBudget}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === "target"}
          onClick={() => setMode("target")}
          className={`min-h-10 rounded-full px-4 text-sm font-medium transition-colors ${
            mode === "target" ? "bg-ac text-onac" : "text-ink2"
          }`}
        >
          {SKELETON_COPY.modeTarget}
        </button>
      </div>

      {/* Direction A: Budget */}
      {mode === "budget" ? (
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-2">
            <label htmlFor="calc-budget-input" className="text-sm font-medium text-ink">
              {SKELETON_COPY.budgetLabel}
            </label>
            <div className="flex items-center gap-2">
              <input
                id="calc-budget-input"
                type="text"
                inputMode="numeric"
                value={amountInput}
                onChange={(e) => setAmountInput(e.target.value)}
                placeholder="١٠٠"
                className="min-h-12 w-full rounded-[14px] border border-ln2 bg-bg px-3.5 py-3 text-[15px] text-ink outline-none focus:border-ac"
              />
              <span className="shrink-0 text-sm text-ink2">{SKELETON_COPY.currencyUnit}</span>
            </div>
          </div>

          {rates?.presetsEgp?.length ? (
            <div className="flex flex-wrap gap-2" data-testid="calculator-chips">
              {rates.presetsEgp.map((egp) => (
                <button
                  key={egp}
                  type="button"
                  onClick={() => setAmountInput(String(egp))}
                  className="min-h-9 rounded-full border border-ln2 bg-bg px-3.5 text-sm text-ink"
                >
                  {egp} {SKELETON_COPY.currencyUnit}
                </button>
              ))}
            </div>
          ) : null}

          <div data-testid="calculator-result" className="rounded-[14px] border border-ln bg-bg p-4">
            {!rates && !loadFailed ? (
              <p data-testid="calculator-skeleton" className="m-0 text-sm text-mut">
                {SKELETON_COPY.loadingLine}
              </p>
            ) : loadFailed ? (
              <p className="m-0 text-sm text-ink2">{SKELETON_COPY.fallbackLine}</p>
            ) : (
              <p className="m-0 text-sm text-ink2">{pricePending ? SKELETON_COPY.loadingLine : "—"}</p>
            )}
          </div>

          <div data-testid="calculator-rows" className="flex flex-col border-t border-ln pt-3">
            <div className="flex items-center justify-between pb-2 text-xs text-mut">
              <span>{SKELETON_COPY.listColKind}</span>
              <span>{SKELETON_COPY.listColCap}</span>
            </div>
            {(rates?.kinds ?? []).map((kind) => (
              <div key={kind.id} className="flex items-center justify-between border-t border-ln py-2.5 text-sm">
                <div className="flex flex-col">
                  <span className="text-ink">{kind.labelAr}</span>
                  {kind.scopeAr ? <span className="text-[12px] text-mut">{kind.scopeAr}</span> : null}
                </div>
                <span className="text-ink2">—</span>
              </div>
            ))}
          </div>
        </div>
      ) : (
        /* Direction B: Target */
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-2">
            <span className="text-sm font-medium text-ink">{SKELETON_COPY.targetKindLabel}</span>
            <div className="flex flex-wrap gap-2">
              {(rates?.kinds ?? []).map((kind) => (
                <button
                  key={kind.id}
                  type="button"
                  onClick={() => setSelectedKindId(kind.id)}
                  className={`min-h-9 rounded-full border px-3.5 text-sm ${
                    selectedKindId === kind.id ? "border-ac bg-ac text-onac" : "border-ln2 bg-bg text-ink"
                  }`}
                >
                  {kind.labelAr}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-col gap-2">
            <label htmlFor="calc-target-count" className="text-sm font-medium text-ink">
              {SKELETON_COPY.targetCountLabel}
            </label>
            <div className="flex items-center gap-2">
              <button
                type="button"
                aria-label={SKELETON_COPY.targetDecrease}
                onClick={() => setTargetCount((c) => Math.max(1, c - 1))}
                className="min-h-11 min-w-11 rounded-full border border-ln2 bg-bg text-base text-ink"
              >
                -
              </button>
              <input
                id="calc-target-count"
                type="text"
                inputMode="numeric"
                value={String(targetCount)}
                onChange={(e) => {
                  const n = Number(e.target.value);
                  if (Number.isFinite(n) && n >= 1) setTargetCount(Math.floor(n));
                }}
                className="min-h-11 w-24 rounded-[14px] border border-ln2 bg-bg px-3 text-center text-[15px] text-ink outline-none focus:border-ac"
              />
              <button
                type="button"
                aria-label={SKELETON_COPY.targetIncrease}
                onClick={() => setTargetCount((c) => c + 1)}
                className="min-h-11 min-w-11 rounded-full border border-ln2 bg-bg text-base text-ink"
              >
                +
              </button>
            </div>
          </div>

          <div data-testid="calculator-result" className="rounded-[14px] border border-ln bg-bg p-4">
            <p className="m-0 text-sm text-ink2">{pricePending ? SKELETON_COPY.loadingLine : "—"}</p>
          </div>
        </div>
      )}

      {/* Limits block + honest footer (SPEC-v3.2) */}
      <div data-testid="calculator-limits" className="flex flex-col gap-1.5 border-t border-ln pt-4 text-sm leading-[1.8] text-ink2">
        <p className="m-0">{SKELETON_COPY.limitNoChatCharge}</p>
        <p className="m-0">{SKELETON_COPY.limitPayDelivered}</p>
      </div>
      <p data-testid="calculator-footer" className="m-0 text-xs leading-[1.7] text-mut">
        {SKELETON_COPY.honestFooter}
      </p>

      {/* Single chat link */}
      <div className="border-t border-ln pt-3">
        <Link href={chatHref} className="text-sm font-medium text-ac underline-offset-4 hover:underline">
          {SKELETON_COPY.chatLink}
        </Link>
      </div>
    </section>
  );
}

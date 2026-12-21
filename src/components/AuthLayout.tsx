"use client";

import Link from "next/link";
import { authFailureMessageAr } from "@/lib/authHelp";
import { useEffect, useState, type ReactNode } from "react";
import { Logo } from "@/components/Brand";
import { ThemeToggle } from "@/components/ThemeToggle";
import { readPendingQuestion } from "@/lib/pendingQuestion";

export const authInput =
  "w-full min-h-[60px] rounded-[20px] border border-ln bg-sf px-[22px] text-base font-light text-ink outline-none transition-[border-color,box-shadow] focus:border-ln2 focus:shadow-[var(--shadow)]";
export const authPrimaryBtn =
  "flex min-h-[60px] w-full cursor-pointer items-center justify-center rounded-full border-0 bg-ac text-base text-onac transition-opacity disabled:cursor-not-allowed disabled:opacity-45";
export const authLink = "cursor-pointer border-0 bg-transparent p-0 text-mut";
/** The persistent label above a field (DT-20261204-launch-ui-fixes row 7): a placeholder disappears on entry, a label does not. */
export const authLabel = "text-[13px] font-medium text-mut";
/** A 44px tap target for a text link on a phone (row 12); the visual weight stays a text link. */
export const authTapLink = "inline-flex min-h-11 items-center px-2";

/** Centered single column (max 440) shared by login, verify, forgot and reset; two-column RTL grid when `registerPanel` is supplied. */
export function AuthLayout({
  title,
  subtitle,
  children,
  footer,
  showPending = true,
  registerPanel,
  registerIntro,
  noPendingText,
}: {
  title: string;
  subtitle: string;
  children: ReactNode;
  footer?: ReactNode;
  showPending?: boolean;
  registerPanel?: ReactNode;
  registerIntro?: ReactNode;
  noPendingText?: string;
}) {
  const [pending, setPending] = useState<string | null>(null);
  useEffect(() => { setPending(readPendingQuestion()); }, []);

  const content = (
    <>
      {showPending && pending && (
        <div
          tabIndex={registerPanel ? 0 : undefined}
          className={`mb-8 rounded-[22px] bg-sf2 px-[18px] py-4 ${registerPanel ? "max-h-32 overflow-y-auto [overflow-wrap:anywhere]" : ""}`}
          style={{ animation: "up .6s both" }}
        >
          <p className="m-0 text-xs text-fnt">سؤالك محفوظ — نكمل بعد التسجيل</p>
          <p className="mb-0 mt-1.5 text-[15px] leading-[1.85] text-ink">«{pending}»</p>
        </div>
      )}
      <h1 className="m-0 text-[44px] font-extralight leading-[1.2] text-ink" style={{ animation: "up .8s both" }}>{title}</h1>
      <p className="mb-0 mt-3 text-[15px] font-light leading-[1.9] text-mut">{subtitle}</p>
      {registerIntro}
      {registerPanel && showPending && pending === "" && noPendingText && (
        <p data-testid="register-no-pending" className="mb-0 mt-3 text-[13px] font-light leading-[1.8] text-mut">
          {noPendingText}
        </p>
      )}
      {children}
      {footer}
    </>
  );

  return (
    <main className={`flex min-h-dvh flex-col items-center bg-bg px-5 pb-10 pt-7 text-ink2 ${registerPanel ? "lg:px-8" : ""}`}>
      <div className={`flex w-full max-w-[440px] items-center justify-between ${registerPanel ? "lg:max-w-[1000px]" : ""}`}>
        <Link href="/" aria-label="ديجر" className="flex min-h-11 items-center"><Logo height={30} /></Link>
        <ThemeToggle className="!text-mut" />
      </div>
      {registerPanel ? (
        <div className="w-full max-w-[440px] flex-1 py-12 lg:grid lg:max-w-[1000px] lg:grid-cols-[440px_480px] lg:items-start lg:justify-center lg:gap-10">
          <div className="flex min-w-0 flex-col">{content}</div>
          <div className="mt-7 min-w-0 lg:sticky lg:top-6 lg:mt-0">{registerPanel}</div>
        </div>
      ) : (
        <div className="flex w-full max-w-[440px] flex-1 flex-col justify-center py-12">{content}</div>
      )}
    </main>
  );
}

export function AuthToast({ tone = "ok", children }: { tone?: "ok" | "bad"; children: ReactNode }) {
  return (
    <p
      role={tone === "bad" ? "alert" : "status"}
      className={`mb-0 mt-4 rounded-2xl px-4 py-3 text-[13px] ${tone === "bad" ? "text-bad" : "text-ok"}`}
      style={{ background: `color-mix(in oklab, var(--${tone}) 12%, transparent)`, animation: "up .3s both" }}
    >
      {children}
    </p>
  );
}

export function PasswordInput({
  value, onChange, placeholder = "كلمة المرور · ٨ خانات على الأقل", autoComplete, id, label, hint,
}: { value: string; onChange: (v: string) => void; placeholder?: string; autoComplete: string; /** With `label`: a persistent label above the field, no placeholder, and `hint` as separate help text. Without it: exactly the old field (reset page). */ id?: string; label?: string; hint?: string }) {
  const [show, setShow] = useState(false);
  const isValueEntered = Boolean(value && value.length > 0);

  const field = (
    // row 4 (Gate 1 r1 P0): the wrapper is ALWAYS right-to-left, so the toggle (`end-2`) is always on the physical LEFT. The input flips to left-to-right on its first character, which moves its logical
    // end to the right; the 80px reserve must stay on the toggle's physical side, so the two logical paddings swap with the input's direction (A4b pins both states).
    <div dir="rtl" className="relative w-full">
      <input
        id={id}
        type={show ? "text" : "password"}
        dir={isValueEntered ? "ltr" : "rtl"}
        required
        autoComplete={autoComplete}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={label ? undefined : placeholder}
        aria-describedby={id && hint ? `${id}-hint` : undefined}
        className={`${authInput} ${isValueEntered ? "ps-[80px] pe-4" : "ps-4 pe-[80px]"} text-start transition-all`}
      />
      {/* row 4: no `.hit` here: that unlayered rule sets position:relative and beat `absolute`, so the button fell out of the field. The button itself is the 44px target. */}
      <button
        type="button"
        onClick={() => setShow((v) => !v)}
        aria-pressed={show}
        className="absolute end-2 top-1/2 inline-flex h-11 min-w-11 -translate-y-1/2 cursor-pointer items-center justify-center rounded-[12px] border-0 bg-sf2 px-3 text-[12px] font-medium text-mut hover:text-ink hover:bg-ln transition-colors"
      >
        {show ? "إخفاء" : "إظهار"}
      </button>
    </div>
  );
  if (!label) return field;
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className={authLabel}>{label}</label>
      {field}
      {hint && <p id={`${id}-hint`} className="m-0 text-xs font-light text-fnt">{hint}</p>}
    </div>
  );
}

/** Auth errors are English; show the design's Arabic tone instead. */
export function authErrorMessage(err: unknown, fallback: string): string {
  return authFailureMessageAr(err, fallback);
}

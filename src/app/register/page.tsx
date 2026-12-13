"use client";

import { Suspense, useEffect, useState, type FormEvent } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { useUser } from "@/hooks/useUser";
import { Spinner } from "@/components/ui";
import { normalizePromoCode, savePendingPromo } from "@/lib/signupPromo";
import { AuthLayout, AuthToast, PasswordInput, authInput, authLabel, authPrimaryBtn, authTapLink } from "@/components/AuthLayout";
import { CaptchaWidget, useCaptcha } from "@/components/CaptchaWidget";
import { captchaAwareMessage, withCaptcha } from "@/lib/captcha";

function RegisterForm() {
  const { user, loading: authLoading, register } = useUser();
  const searchParams = useSearchParams();
  const router = useRouter();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [promo, setPromo] = useState(() => normalizePromoCode(searchParams?.get("promo")) ?? "");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const captcha = useCaptcha();

  useEffect(() => {
    if (!authLoading && user) router.replace(user.emailVerification ? "/dashboard/chat" : "/verify");
  }, [user, authLoading, router]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!navigator.onLine) { setError("أنت غير متصل بالإنترنت."); return; }
    setError("");
    if (password.length < 8) { setError("كلمة المرور يجب ألا تقل عن ٨ خانات"); return; }
    setBusy(true);
    try {
      await withCaptcha(captcha.controller, (captchaToken) => register(email.trim(), password, name.trim(), captchaToken));
      // The invitation code waits in this browser until the e-mail is confirmed (often in another app), then is redeemed once.
      if (promo.trim()) savePendingPromo(typeof window === "undefined" ? null : window.localStorage, promo);
      router.replace("/verify");
    } catch (err) {
      setError(captchaAwareMessage(err, "حدث خطأ غير متوقع أثناء إنشاء الحساب"));
    } finally {
      setBusy(false);
    }
  }

  if (authLoading || user) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-bg">
        <Spinner label="جارٍ التحقق من الجلسة" />
      </div>
    );
  }

  return (
    <AuthLayout title="أنشئ حسابك" subtitle="ابدأ في تصميم خطط بحثك والحصول على عروض أسعار شفافة بالنقاط.">
      <form onSubmit={handleSubmit} className="mt-8 flex flex-col gap-3">
        <div className="flex flex-col gap-1.5">
          <label htmlFor="register-name" className={authLabel}>الاسم</label>
          <input
            id="register-name" type="text" required autoComplete="name" value={name}
            onChange={(e) => setName(e.target.value)} className={authInput}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="register-email" className={authLabel}>البريد الإلكتروني</label>
          <input
            id="register-email" type="email" dir="ltr" required autoComplete="email"
            value={email} onChange={(e) => setEmail(e.target.value)} className={`${authInput} text-left`}
          />
        </div>
        <PasswordInput id="register-password" label="كلمة المرور" hint="٨ خانات على الأقل" value={password} onChange={setPassword} autoComplete="new-password" />
        <input
          type="text" dir="ltr" autoComplete="off" autoCapitalize="characters" spellCheck={false} maxLength={40} placeholder="كود الدعوة (اختياري)"
          aria-label="كود الدعوة" data-testid="signup-promo" value={promo} onChange={(e) => setPromo(e.target.value.toUpperCase())} className={`${authInput} text-left`}
        />
        <CaptchaWidget captcha={captcha} />
        <button type="submit" disabled={busy || authLoading} className={`${authPrimaryBtn} mt-2.5`}>{busy ? "جارٍ إنشاء الحساب..." : "إنشاء الحساب"}</button>
      </form>
      {error && <AuthToast tone="bad">{error}</AuthToast>}
      <p className="mb-0 mt-[34px] flex flex-wrap items-center justify-center text-center text-sm font-light text-mut">
        لديك حساب بالفعل؟{" "}
        <Link href="/login" className={`${authTapLink} text-sm font-medium text-ink underline decoration-gold underline-offset-[5px]`}>سجّل الدخول</Link>
      </p>
      <p className="mb-0 mt-3.5 text-center text-xs font-light leading-[1.8] text-fnt">
        بإنشائك الحساب أنت توافق على جمع البيانات من المصادر المتاحة وفق ضوابط الخصوصية والاستخدام المقبول.
      </p>
      <div data-testid="signup-legal-links" className="mt-1 flex items-center justify-center gap-1">
        <Link href="/legal/terms" className={`${authTapLink} min-w-11 justify-center text-xs text-mut underline`}>الشروط</Link>
        <span aria-hidden="true" className="text-xs text-fnt">·</span>
        <Link href="/legal/privacy" className={`${authTapLink} min-w-11 justify-center text-xs text-mut underline`}>الخصوصية</Link>
      </div>
    </AuthLayout>
  );
}

export default function RegisterPage() {
  return (
    <Suspense fallback={null}>
      <RegisterForm />
    </Suspense>
  );
}

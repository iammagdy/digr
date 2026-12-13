"use client";

import { useEffect, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { useUser } from "@/hooks/useUser";
import { Spinner } from "@/components/ui";
import { AuthLayout, AuthToast, PasswordInput, authInput, authLabel, authPrimaryBtn, authTapLink } from "@/components/AuthLayout";
import { CaptchaWidget, useCaptcha } from "@/components/CaptchaWidget";
import { captchaAwareMessage, withCaptcha } from "@/lib/captcha";

export default function LoginPage() {
  const { user, loading: authLoading, login } = useUser();
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [toast, setToast] = useState("");
  const [busy, setBusy] = useState(false);
  const captcha = useCaptcha();

  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("reset") === "1") {
      setToast("تم تغيير كلمة المرور. سجّل الدخول بها الآن.");
      const t = setTimeout(() => setToast(""), 4000);
      return () => clearTimeout(t);
    }
  }, []);

  useEffect(() => {
    if (!authLoading && user) router.replace(user.emailVerification ? afterLogin() : "/verify");
  }, [user, authLoading, router]);

  const afterLogin = () => { const c = new URLSearchParams(window.location.search).get("c"); return c && /^[A-Za-z0-9_-]{1,64}$/.test(c) ? `/dashboard/chat?c=${c}` : "/dashboard/chat"; };

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!navigator.onLine) { setError("أنت غير متصل بالإنترنت."); return; }
    setError("");
    setBusy(true);
    try {
      const u = await withCaptcha(captcha.controller, (captchaToken) => login(email.trim(), password, captchaToken));
      router.replace(u && !u.emailVerification ? "/verify" : afterLogin());
    } catch (err) {
      setError(captchaAwareMessage(err, "حدث خطأ غير متوقع أثناء تسجيل الدخول"));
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
    <AuthLayout title="مرحبًا بعودتك" subtitle="سجّل الدخول لمتابعة أبحاثك وملفاتك ورصيدك.">
      <form onSubmit={handleSubmit} className="mt-8 flex flex-col gap-3">
        <div className="flex flex-col gap-1.5">
          <label htmlFor="login-email" className={authLabel}>البريد الإلكتروني</label>
          <input
            id="login-email" type="email" dir="ltr" required autoComplete="email"
            value={email} onChange={(e) => setEmail(e.target.value)} className={`${authInput} text-left`}
          />
        </div>
        <PasswordInput id="login-password" label="كلمة المرور" value={password} onChange={setPassword} autoComplete="current-password" />
        <Link href="/forgot" className={`${authTapLink} self-start text-[13px] text-mut underline decoration-ln2 underline-offset-[5px]`}>نسيت كلمة المرور؟</Link>
        <CaptchaWidget captcha={captcha} />
        <button type="submit" disabled={busy || authLoading} className={`${authPrimaryBtn} mt-2.5`}>{busy ? "جارٍ التحقق..." : "تسجيل الدخول"}</button>
      </form>
      {error && <AuthToast tone="bad">{error}</AuthToast>}
      {toast && <AuthToast>{toast}</AuthToast>}
      <p className="mb-0 mt-[34px] flex flex-wrap items-center justify-center text-center text-sm font-light text-mut">
        ليس لديك حساب؟{" "}
        <Link href="/register" className={`${authTapLink} text-sm font-medium text-ink underline decoration-gold underline-offset-[5px]`}>أنشئ حسابًا</Link>
      </p>
    </AuthLayout>
  );
}


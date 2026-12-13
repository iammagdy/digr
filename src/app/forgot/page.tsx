"use client";

import { appBaseUrl } from "@/lib/site";
import { useState, type FormEvent } from "react";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";
import { AuthLayout, AuthToast, authInput, authPrimaryBtn } from "@/components/AuthLayout";
import { CaptchaWidget, useCaptcha } from "@/components/CaptchaWidget";
import { runResetRequest } from "@/lib/authCaptchaFlows";

export default function ForgotPage() {
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const captcha = useCaptcha();

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!navigator.onLine) { setError("أنت غير متصل بالإنترنت."); return; }
    await runResetRequest({
      controller: captcha.controller,
      send: (captchaToken) => createClient().auth.resetPasswordForEmail(email.trim(), { redirectTo: `${appBaseUrl()}/reset`, captchaToken }),
      ui: { setError, setBusy, setSent },
    });
  }

  return (
    <AuthLayout
      title={sent ? "راجع بريدك" : "نسيت كلمة المرور؟"}
      subtitle={sent ? "أرسلنا رابط إعادة التعيين إن كان البريد مسجلًا." : "اكتب بريدك وسنرسل لك رابطًا لتعيين كلمة مرور جديدة."}
      showPending={false}
    >
      {!sent ? (
        <form onSubmit={submit} className="mt-7 flex flex-col gap-3" style={{ animation: "up .5s both" }}>
          <input type="email" dir="ltr" required autoComplete="email" placeholder="name@example.com" value={email} onChange={(e) => setEmail(e.target.value)} className={`${authInput} text-left`} />
          <CaptchaWidget captcha={captcha} />
          <button type="submit" disabled={busy} className={`${authPrimaryBtn} mt-1.5`}>إرسال رابط إعادة التعيين</button>
          {error && <AuthToast tone="bad">{error}</AuthToast>}
          <Link href="/login" className="flex min-h-11 items-center justify-center text-sm text-mut">→ العودة لتسجيل الدخول</Link>
        </form>
      ) : (
        <div className="mt-7 flex flex-col gap-3.5" style={{ animation: "up .5s both" }}>
          <p className="m-0 rounded-[18px] bg-sf2 px-[18px] py-3.5 text-sm leading-[1.9] text-ink">إذا كان البريد مسجلًا لدينا، ستصلك رسالة خلال دقائق برابط صالح لمدة ساعة.</p>
          <Link href="/reset" className={`${authPrimaryBtn} min-h-[58px] text-[15px]`}>فتحت الرابط — تعيين كلمة مرور جديدة</Link>
          <Link href="/login" className="flex min-h-11 items-center justify-center text-sm text-mut">→ العودة لتسجيل الدخول</Link>
        </div>
      )}
    </AuthLayout>
  );
}

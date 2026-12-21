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
import { buildLandingDemos, DEMO_LABEL_AR } from "@/lib/landingDemos";
import { toArabicDigits } from "@/lib/arabicDigits";

const EXAMPLE_DEMO = buildLandingDemos().find((demo) => demo.id === "companies");

function RegisterExample() {
  if (!EXAMPLE_DEMO) return null;
  return (
    <section id="register-example" aria-labelledby="register-example-title" tabIndex={-1} className="flex scroll-mt-6 flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="register-example-title" className="m-0 text-[17px] font-medium text-ink">مثال من الطلب إلى الملف</h2>
        <span className="rounded-full border border-ln2 bg-sf2 px-3 py-1 text-xs font-medium text-ink2">{DEMO_LABEL_AR}</span>
      </div>
      <p className="m-0 text-xs leading-[1.9] text-mut">هذا مثال توضيحي من طلبات أخرى وليس طلبك؛ خطتك وسعرك يظهران لك قبل أن توافق.</p>
      <article data-testid="register-demo" className="flex min-w-0 flex-col gap-3 rounded-[22px] border border-ln bg-sf p-6 text-right [overflow-wrap:anywhere]">
        <h3 className="m-0 text-[17px] font-medium text-ink">{EXAMPLE_DEMO.titleAr}</h3>
        <p className="m-0 rounded-[14px] bg-sf2 p-3.5 text-[14px] font-light leading-[1.9] text-ink">{EXAMPLE_DEMO.requestAr}</p>
        {EXAMPLE_DEMO.understoodAr ? <p className="m-0 text-[14px] font-light leading-[1.9] text-ink2">{EXAMPLE_DEMO.understoodAr}</p> : null}
        <ul className="m-0 flex list-none flex-col gap-1 p-0 text-[13px] font-light text-mut">
          {EXAMPLE_DEMO.planAr.map((line) => <li key={line}>— {line}</li>)}
        </ul>
        <p className="m-0 text-[16px] font-medium text-ink">{EXAMPLE_DEMO.priceAr}</p>
        <p className="m-0 text-[13px] font-light leading-[1.9] text-mut">{EXAMPLE_DEMO.outputAr}</p>
      </article>
      <p className="m-0 text-xs leading-[1.9] text-mut">السعر المعروض تقدير من نفس حاسبة التكلفة، والسعر النهائي يظهر في خطتك قبل الموافقة.</p>
    </section>
  );
}

function RegisterGift() {
  const [points, setPoints] = useState<number | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 2500);
    fetch("/api/register/gift", {
      method: "GET",
      cache: "no-store",
      credentials: "omit",
      referrerPolicy: "no-referrer",
      signal: controller.signal,
    })
      .then(async (res) => {
        if (res.status !== 200) return;
        const data = (await res.json()) as { enabled?: unknown; points?: unknown } | null;
        if (
          !controller.signal.aborted &&
          data &&
          typeof data === "object" &&
          data.enabled === true &&
          typeof data.points === "number" &&
          Number.isSafeInteger(data.points) &&
          data.points > 0
        ) {
          setPoints(data.points);
        }
      })
      .catch(() => {})
      .finally(() => window.clearTimeout(timer));
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, []);

  if (points === null) return null;
  return (
    <p data-testid="register-gift" className="m-0 rounded-2xl bg-sf2 px-3.5 py-3 text-sm font-medium leading-[1.8] text-ink">
      {`هدية ${toArabicDigits(points)} نقطة لما تأكد بريدك`}
    </p>
  );
}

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
    <AuthLayout
      title="أنشئ حسابك"
      subtitle="ابدأ في تصميم خطط بحثك والحصول على عروض أسعار شفافة بالنقاط."
      registerPanel={<RegisterExample />}
      noPendingText="بعد التسجيل تكتب سؤالك مباشرة، ونبدأ بالتخطيط."
      registerIntro={
        <div data-testid="register-intro" className="mt-3 flex min-w-0 flex-col gap-2 max-sm:min-h-[212px]">
          <p data-testid="register-free" className="m-0 rounded-2xl bg-sf2 px-3.5 py-3 text-sm font-medium leading-[1.8] text-ink max-sm:flex max-sm:grow max-sm:items-center">
            التسجيل مجاني، من غير كارت، ومفيش خصم قبل موافقتك
          </p>
          <RegisterGift />
          <a href="#register-example" className="inline-flex min-h-11 items-center self-start text-sm text-ink underline underline-offset-4 max-sm:grow">
            شوف مثال توضيحي على خطة كاملة وسعرها
          </a>
        </div>
      }
    >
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

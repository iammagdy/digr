"use client";

import { useEffect, useRef, useSyncExternalStore } from "react";
import { authTapLink } from "@/components/AuthLayout";
import { CAPTCHA_RETRY_AR, CAPTCHA_UNAVAILABLE_AR, captchaSiteKey, createCaptchaController, loadTurnstileApi, type CaptchaController } from "@/lib/captcha";

/** One captcha per form: `const captcha = useCaptcha();` then `<CaptchaWidget captcha={captcha} />`, and wrap each sign-in-service call in withCaptcha(captcha.controller, …). */
export function useCaptcha() {
  const ref = useRef<CaptchaController | null>(null);
  if (!ref.current) ref.current = createCaptchaController({ siteKey: captchaSiteKey(), loadApi: loadTurnstileApi });
  const controller = ref.current;
  const state = useSyncExternalStore(controller.subscribe, controller.getState, controller.getState);
  return { controller, status: state.status };
}

/** Nothing at all when the site key is not set. Otherwise Cloudflare's widget (it shows itself only when it needs the customer) and, when it failed, a plain message with a retry button. */
export function CaptchaWidget({ captcha }: { captcha: ReturnType<typeof useCaptcha> }) {
  const boxRef = useRef<HTMLDivElement>(null);
  const { controller, status } = captcha;
  useEffect(() => {
    if (!boxRef.current) return;
    controller.mount(boxRef.current);
    return () => controller.destroy();
  }, [controller]);
  if (status === "off") return null;
  return (
    <div data-testid="captcha" dir="rtl" className="flex flex-col items-center gap-2">
      <div ref={boxRef} data-testid="captcha-box" className="flex w-full justify-center" />
      {status === "error" && (
        <div role="alert" data-testid="captcha-error" className="flex flex-col items-center gap-1 text-center text-[13px] leading-[1.9] text-bad">
          <span>{CAPTCHA_UNAVAILABLE_AR}</span>
          <button type="button" onClick={() => controller.retry()} className={`${authTapLink} cursor-pointer border-0 bg-transparent text-ink underline`}>{CAPTCHA_RETRY_AR}</button>
        </div>
      )}
    </div>
  );
}

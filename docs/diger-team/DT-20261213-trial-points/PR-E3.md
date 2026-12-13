# DT-20261213-trial-points · PR-E3: Turnstile captcha on resend, reset, and guest proof

- **Plan:** `/srv/diger-team/commander/tasks/DT-20261213-trial-points/PLAN-E-captcha-v2.md` (Gate 1 round 2 GREEN).
- **What:** Wires Cloudflare Turnstile captcha into `/verify` (`auth.resend`) and `/forgot` (`resetPasswordForEmail`) via `src/lib/authCaptchaFlows.ts`, with `<CaptchaWidget>` above the submit buttons and no change for customers while `NEXT_PUBLIC_TURNSTILE_SITE_KEY` is unset.
- **Claim-at-dispatch & give-back (`runResend`):** Resend allowance (`writeSends`, `setSendsLeft`, `setWait`) is claimed inside `withCaptcha` at dispatch, protected by an in-flight guard, and given back only when captcha stops the call (`CaptchaUnavailableError`, `captcha_failed`, or verifier 500); real mail/rate-limit/network errors stay counted.
- **Forgot never lies (`runResetRequest`):** Refused captcha or verifier error shows the captcha error line and never shows «sent»; 429 keeps its rate-limit message; other errors keep the existing anti-enumeration «sent» response.
- **Scan & limit:** `tests/dt-20261213-captcha-verify-forgot-guest.test.ts` scans browser files for `.auth` usage (allowing only the 4 guarded calls and known unguarded calls) and `auth/v1` strings; it does not cover wrapper libraries, computed property names, third-party code, or server files.
- **Guest proof:** Guest creation (`createAdminClient().auth.admin.createUser`) uses the service-role bearer and `/admin/users`, and no server/API/middleware file imports captcha.
- **Note:** `src/app/verify/page.tsx` hunk #1 (imports) was merged by hand after PR-A3 (#851), preserving `await postTrialGrant();` and the `useEffect` `void postTrialGrant().finally(...)` unchanged.

# PR E: human check (captcha) on the auth forms

- Plan: PLAN-E-captcha.md v2.1, sha256 110a960a8b89adc7c65dc5c20d67f4250c93da45b0dfa05a715180c23e6d23cd
- Gate 1 verdict: CR-G1-E-r2.md (GREEN)
- Patch: E1.patch sha256 c8b59807b2772fedb6e8ae518af7a4fe05a7dbd9f4de7894bcf195e26c2149ad

## E1 (core)
Adds `src/lib/captcha.ts`, `src/components/CaptchaWidget.tsx` and the core tests. No page uses it yet.

Key unset = no change for customers.

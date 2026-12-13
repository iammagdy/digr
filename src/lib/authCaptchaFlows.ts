import { CaptchaUnavailableError, captchaAwareMessage, isCaptchaFailure, isCaptchaVerifierError, withCaptcha, type CaptchaController } from "@/lib/captcha";
import { RESEND_LIMIT_REACHED_AR, resendState, resendWaitAr } from "@/lib/authHelp";

/**
 * The two pages whose captcha handling has real rules, as plain code so it can be tested without a browser (there is no DOM test environment).
 *
 * runResend: one press of «send the e-mail again» on /verify, as plain code so it can be tested without a browser.
 *  - one press at a time (the gate): a second tap while one is running does nothing;
 *  - the press is COUNTED at the moment the call is dispatched, not before the local wait for a token, so leaving the page during that wait costs nothing;
 *  - a call the captcha stopped (not ticked yet, or refused by the server: «captcha_failed») gives the press back;
 *  - a real mail or rate-limit failure stays counted, exactly as today (tapping cannot flood the e-mail service).
 */
export type Sends = { count: number; last: number };
export type ResendOutcome = "busy" | "blocked" | "sent" | "failed" | "given_back" | "pending";
export type ResendDeps = {
  controller: Pick<CaptchaController, "getState" | "takeToken">;
  gate: { current: boolean };
  readSends: () => Sends;
  writeSends: (value: Sends) => void;
  now: () => number;
  send: (captchaToken?: string) => Promise<{ error?: unknown } | null | undefined>;
  messages: { ok: string; fallback: string };
  ui: {
    setSendsLeft: (n: number) => void;
    setWait: (n: number) => void;
    setSending: (b: boolean) => void;
    toast: (t: { tone: "ok" | "bad"; text: string }) => void;
  };
};

export async function runResend(d: ResendDeps): Promise<ResendOutcome> {
  if (d.gate.current) return "busy";
  d.gate.current = true;
  d.ui.setSending(true);
  try {
    const sends = d.readSends();
    const state = resendState(sends.count, (d.now() - sends.last) / 1000);
    if (!state.allowed) {
      d.ui.toast({ tone: "bad", text: state.sendsLeft === 0 ? RESEND_LIMIT_REACHED_AR : resendWaitAr(state.waitSeconds) });
      d.ui.setWait(state.waitSeconds);
      return "blocked";
    }
    let claimed = false;
    try {
      const result = await withCaptcha(d.controller, (captchaToken) => {
        claimed = true; // dispatch: from here the press is used
        d.writeSends({ count: sends.count + 1, last: d.now() });
        const next = resendState(sends.count + 1, 0);
        d.ui.setSendsLeft(next.sendsLeft);
        d.ui.setWait(next.waitSeconds);
        return d.send(captchaToken);
      });
      if (result?.error) throw result.error;
      d.ui.toast({ tone: "ok", text: d.messages.ok });
      return "sent";
    } catch (err) {
      // only a refusal that came from the captcha step (before any mail work) gives the press back; a mail or rate-limit failure stays counted
      const stoppedByCaptcha = err instanceof CaptchaUnavailableError || isCaptchaFailure(err) || isCaptchaVerifierError(err);
      if (claimed && stoppedByCaptcha) {
        d.writeSends(sends);
        d.ui.setSendsLeft(state.sendsLeft);
        d.ui.setWait(state.waitSeconds);
      }
      d.ui.toast({ tone: "bad", text: captchaAwareMessage(err, d.messages.fallback) });
      return stoppedByCaptcha ? (claimed ? "given_back" : "pending") : "failed";
    }
  } finally {
    d.gate.current = false;
    d.ui.setSending(false);
  }
}

/**
 * «Forgot password»: the same feedback for a known and an unknown address (the captcha runs before the service looks the address up, and nothing here reads
 * the answer for existence). A refused or broken captcha is NEVER shown as «sent»; a rate limit says so; every other failure stays the silent «sent» it is today.
 */
export type ResetDeps = {
  controller: Pick<CaptchaController, "getState" | "takeToken">;
  send: (captchaToken?: string) => Promise<{ error?: unknown } | null | undefined>;
  ui: { setError: (s: string) => void; setBusy: (b: boolean) => void; setSent: (b: boolean) => void };
};
export const RESET_RATE_LIMIT_AR = "محاولات كثيرة. انتظر قليلًا ثم حاول مجددًا.";
// the two tests are copied from the page as it was (a returned error and a thrown one were checked differently): behaviour unchanged
const isReturnedRateLimit = (e: unknown) => { const x = e as { status?: unknown; code?: unknown } | undefined; return x?.status === 429 || x?.code === "over_request_rate_limit"; };
const isThrownRateLimit = (e: unknown) => { const x = e as { status?: unknown; code?: unknown } | undefined; return x?.code === 429 || x?.status === 429; };

export async function runResetRequest(d: ResetDeps): Promise<"sent" | "error"> {
  d.ui.setError("");
  d.ui.setBusy(true);
  try {
    const result = await withCaptcha(d.controller, d.send);
    const resetErr = result?.error;
    if (resetErr) {
      if (isCaptchaFailure(resetErr) || isCaptchaVerifierError(resetErr)) { d.ui.setError(captchaAwareMessage(resetErr, "")); d.ui.setBusy(false); return "error"; }
      if (isReturnedRateLimit(resetErr)) { d.ui.setError(RESET_RATE_LIMIT_AR); d.ui.setBusy(false); return "error"; }
    }
  } catch (err) {
    if (err instanceof CaptchaUnavailableError) { d.ui.setError(captchaAwareMessage(err, "")); d.ui.setBusy(false); return "error"; }
    if (isCaptchaFailure(err) || isCaptchaVerifierError(err)) { d.ui.setError(captchaAwareMessage(err, "")); d.ui.setBusy(false); return "error"; }
    if (isThrownRateLimit(err)) { d.ui.setError(RESET_RATE_LIMIT_AR); d.ui.setBusy(false); return "error"; }
  }
  d.ui.setBusy(false);
  d.ui.setSent(true);
  return "sent";
}

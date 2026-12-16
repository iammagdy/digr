/**
 * send-email Edge Function (Supabase / Deno).
 *
 * Renders one of the approved Arabic platform email templates (six, plus the compact job-update and the owner's admin-topup-alert) and sends it
 * via the Resend API. This replaces the cancelled Appwrite Messaging path —
 * no Appwrite code is used anywhere here.
 *
 * POST /send-email
 *   Headers: Authorization: Bearer <SUPABASE_SERVICE_ROLE_KEY>
 *   Body:    { "template": "welcome" | "topup-received" | "topup-approved"
 *                        | "topup-rejected" | "job-done" | "refund"
 *                        | "job-update" | "admin-topup-alert",
 *              "to": "customer@example.com",
 *              "vars": { "Name": "...", ... } }
 *   Returns: { "ok": true, "id": "<resend message id>" }
 *
 * Env (Supabase secrets):
 *   RESEND_API_KEY            — Resend API key (send-only).
 *   SUPABASE_SERVICE_ROLE_KEY — authorizes server-to-server callers (standard
 *                               Supabase pattern; the key never goes to clients).
 *                               A caller whose key differs as a string (another valid key format) is
 *                               verified against SUPABASE_URL's admin API instead (authorize.ts).
 *   SITE_URL                  — optional override for {{ .SiteURL }}.
 *   WELCOME_TRIGGER_KEY       — the dedicated key of the database's welcome trigger (header `x-welcome-key`, body {"welcomeUserId": "<uuid>"}): a
 *                               welcome-only path (welcomeTrigger.ts) that looks the user up itself and sends the welcome to that confirmed
 *                               user once. It can do nothing else and never reaches the service-role path. Missing/empty = that path says 401.
 *
 * Sender is fixed: Diger <noreply@diger.tech> (domain verified on Resend), except a template that has its own entry in PLATFORM_EMAIL_SENDERS
 * (templates.ts): the personal grant letter, sent from and answered at the founder's address.
 * Templates are verbatim (see templates.ts). Values are HTML-escaped by the
 * renderer; the subject is plain text.
 */

import {
  PLATFORM_EMAIL_SENDERS,
  type PlatformEmailTemplateId,
  renderEmailTemplate,
} from "./templates.ts";
import { buildResendHeaders } from "./resendHeaders.ts";
import { isAuthorizedCaller } from "./authorize.ts";
import { handleWelcomeRequest, WELCOME_KEY_HEADER } from "./welcomeTrigger.ts";

const FROM = "Diger <noreply@diger.tech>";
const RESEND_URL = "https://api.resend.com/emails";

const TEMPLATE_IDS: readonly PlatformEmailTemplateId[] = [
  "welcome",
  "topup-received",
  "topup-approved",
  "topup-rejected",
  "job-done",
  "refund",
  "job-update",
  "admin-topup-alert",
  "grant-welcome-gift",
  "grant-personal",
];

export type SendEmailRequest = {
  template: PlatformEmailTemplateId;
  to: string;
  vars?: Record<string, string | number | undefined | null>;
  idempotencyKey?: string;
};

/** Build the Resend API payload for a template. Pure — no network, no secrets. */
export function buildResendPayload(req: SendEmailRequest) {
  const { subject, html } = renderEmailTemplate(req.template, req.vars ?? {});
  // a template with its own sender (the personal grant letter) is sent from, and answered at, that address; every other template keeps the fixed sender
  const sender = PLATFORM_EMAIL_SENDERS[req.template];
  return {
    from: sender?.from ?? FROM,
    to: [req.to],
    subject,
    html,
    ...(sender ? { reply_to: sender.replyTo } : {}),
  };
}

function json(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

export async function handle(req: Request): Promise<Response> {
  if (req.method !== "POST") {
    return json({ ok: false, error: "method_not_allowed" }, 405);
  }

  // The database trigger's welcome-only path: it carries ONLY the dedicated x-welcome-key and {welcomeUserId}; it never reaches the service-role path below.
  if (req.headers.has(WELCOME_KEY_HEADER)) {
    const resendKey = Deno.env.get("RESEND_API_KEY") ?? "";
    return handleWelcomeRequest(
      req,
      { welcomeKey: Deno.env.get("WELCOME_TRIGGER_KEY") ?? "", supabaseUrl: Deno.env.get("SUPABASE_URL") ?? "", serviceKey: Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "" },
      {
        send: async ({ to, name, idempotencyKey }) => {
          if (!resendKey) return { status: "rejected" as const }; // nothing was sent at all
          let res: Response;
          try {
            res = await fetch(RESEND_URL, {
              method: "POST",
              headers: buildResendHeaders(resendKey, idempotencyKey),
              body: JSON.stringify(buildResendPayload({ template: "welcome", to, vars: { Name: name } })),
              signal: AbortSignal.timeout(10_000),
            });
          } catch {
            return { status: "unknown" as const }; // network error or timeout: the mail may have gone out
          }
          if (res.status >= 400) { await res.body?.cancel().catch(() => undefined); return { status: "rejected" as const }; } // a definite refusal was received
          if (!res.ok) { await res.body?.cancel().catch(() => undefined); return { status: "unknown" as const }; }
          try {
            const data = (await res.json()) as { id?: unknown };
            return { status: "sent" as const, id: typeof data?.id === "string" ? data.id : null };
          } catch {
            return { status: "unknown" as const }; // accepted-looking but unreadable: unknown
          }
        },
      },
    );
  }

  // Server-to-server only: caller must present a service-role key of this project (exact match, else verified by a real call; see authorize.ts).
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  const auth = req.headers.get("Authorization") ?? "";
  if (!(await isAuthorizedCaller(auth, serviceRoleKey, Deno.env.get("SUPABASE_URL") ?? ""))) {
    return json({ ok: false, error: "unauthorized" }, 401);
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return json({ ok: false, error: "invalid_json" }, 400);
  }

  const input = body as Partial<SendEmailRequest>;
  if (
    typeof input.template !== "string" ||
    !(TEMPLATE_IDS as readonly string[]).includes(input.template)
  ) {
    return json({ ok: false, error: "invalid_template" }, 400);
  }
  if (typeof input.to !== "string" || !input.to.includes("@")) {
    return json({ ok: false, error: "invalid_to" }, 400);
  }
  if (input.vars !== undefined && (typeof input.vars !== "object" || input.vars === null)) {
    return json({ ok: false, error: "invalid_vars" }, 400);
  }
  if (input.idempotencyKey !== undefined &&
      (typeof input.idempotencyKey !== "string" || !/^[A-Za-z0-9._:-]{1,256}$/.test(input.idempotencyKey))) {
    return json({ ok: false, error: "invalid_idempotency_key" }, 400);
  }

  const resendKey = Deno.env.get("RESEND_API_KEY") ?? "";
  if (!resendKey) {
    return json({ ok: false, error: "resend_not_configured" }, 500);
  }

  const payload = buildResendPayload({
    template: input.template,
    to: input.to,
    vars: input.vars ?? {},
  });

  let res: Response;
  try {
    res = await fetch(RESEND_URL, {
      method: "POST",
      headers: buildResendHeaders(resendKey, input.idempotencyKey),
      body: JSON.stringify(payload),
    });
  } catch {
    return json({ ok: false, error: "resend_unreachable" }, 502);
  }

  if (!res.ok) {
    // Do not leak the provider's raw error body (it may contain key material).
    return json({ ok: false, error: "resend_rejected", status: res.status }, 502);
  }

  const data = (await res.json()) as { id?: string };
  return json({ ok: true, id: data.id ?? null });
}

// Only start the server when run as the function entrypoint (not when imported by tests).
if (import.meta.main) {
  Deno.serve(handle);
}

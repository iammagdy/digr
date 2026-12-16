import { afterEach, describe, expect, it, vi } from "vitest";
import { COPY, PLATFORM_EMAIL_SENDERS, PLATFORM_EMAIL_SUBJECTS, renderEmailTemplate } from "../supabase/functions/send-email/templates";

/**
 * The Edge Function entrypoint is Deno code (Deno.env, .ts import paths): the repo's tsc cannot type it, so it is loaded at run time, not imported (the same reason the other
 * send-email tests read index.ts as text). Under Node `import.meta.main` is undefined, so loading it starts no server.
 */
const loadEdge = async () => (await import(/* @vite-ignore */ ["../supabase/functions/send-email", "index"].join("/"))) as { buildResendPayload: (r: { template: string; to: string; vars?: Record<string, string> }) => Record<string, unknown>; handle: (req: Request) => Promise<Response> };

/**
 * DT-20261214-welcome-grant-admin W4b (T4.10, templates part): the TWO grant templates, their senders, and the Edge Function accepting them.
 * The sender (claim → send → finish) is tested in dt-20261214-grant-emails.test.ts. Everything is a fake: no real send, no real address.
 */
const ADDRESS = "someone@example.test";

/* ───────────── the templates ───────────── */

const sample = { Points: "٣٠٠", Balance: "٦٥١", SiteURL: "https://diger.tech" };
const visibleText = (html: string) => html.replace(/<style[\s\S]*?<\/style>/g, " ").replace(/<!--[\s\S]*?-->/g, " ").replace(/<[^>]+>/g, " ").replace(/&[#\w]+;/g, " ").replace(/\s+/g, " ").trim();
const GRANT_IDS = ["grant-personal", "grant-welcome-gift"] as const;

describe("grant-personal: the APPROVED copy (draft B), byte for byte", () => {
  const named = () => renderEmailTemplate("grant-personal", { ...sample, Name: "أحمد" });
  const unnamed = () => renderEmailTemplate("grant-personal", sample);

  it("subject, preheader, chip, heading, both paragraphs, the two facts, the button, the signature", () => {
    const { subject, html } = named();
    expect(subject).toBe("حبيت تجرّبها بنفسك — ٣٠٠ نقطة في حسابك");
    expect(html).toContain("رسالة من مجدي مؤسس ديجر: أضفنا ٣٠٠ نقطة إلى رصيدك لتجربة المنصة.");
    const text = visibleText(html);
    expect(text).toContain("هدية من مؤسس ديجر");
    expect(text).toContain("حبيت تجرّبها بنفسك");
    expect(text).toContain("أهلًا أحمد، لاحظت أنك سجّلت في ديجر من قبل، وحبيت أتيح لك تجربة المنصة بنفسك بدون أي التزام.");
    expect(text).toContain("أضفت لك ٣٠٠ نقطة في رصيدك لتجرب بها أول طلب وتشوف جودة النتائج على أرض الواقع، ويسعدني سماع رأيك في أي وقت.");
    expect(text).toContain("النقاط المضافة: ٣٠٠ نقطة");
    expect(text).toContain("رصيدك الحالي: ٦٥١ نقطة");
    expect(text).toContain("ابدأ أول طلبك الآن");
    expect(html).toContain('href="https://diger.tech/dashboard"');
    expect(text).toContain("مع خالص الشكر، مجدي — مؤسس ديجر");
    // the order on the page: heading, two paragraphs, facts, button, signature
    const at = ["حبيت تجرّبها بنفسك</h1>", "لاحظت أنك سجّلت", "أضفت لك", "النقاط المضافة:", "ابدأ أول طلبك الآن", "مع خالص الشكر"].map((s) => html.indexOf(s));
    expect(at.every((n) => n > 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
  });

  it("the words come from the separate COPY object (a final text replaces a string, not the HTML)", () => {
    expect(COPY["grant-personal"].subject).toBe(PLATFORM_EMAIL_SUBJECTS["grant-personal"]);
    expect(COPY["grant-welcome-gift"].subject).toBe(PLATFORM_EMAIL_SUBJECTS["grant-welcome-gift"]);
  });

  it("the footer is ONLY the platform line: the preferences line and the settings link are NOT there", () => {
    const { html } = named();
    const text = visibleText(html);
    expect(text).toContain("ديجر (Diger) — مصادر متاحة جاهزة للتحليل · القاهرة، مصر · support@diger.tech");
    for (const banned of ["تصلك هذه الرسالة", "فعّلت إشعارات البريد", "غيّر تفضيلاتك", "تفضيلات"]) expect(text, banned).not.toContain(banned);
    expect(html).not.toContain("/dashboard/settings");
  });

  it("no name → the greeting is «أهلًا،» (never «أهلًا ،», never an empty name, never a placeholder); blank and space-only names too", () => {
    for (const r of [unnamed(), renderEmailTemplate("grant-personal", { ...sample, Name: "" }), renderEmailTemplate("grant-personal", { ...sample, Name: "   " }), renderEmailTemplate("grant-personal", { ...sample, Name: null })]) {
      const text = visibleText(r.html);
      expect(text).toContain("أهلًا، لاحظت أنك سجّلت في ديجر من قبل، وحبيت أتيح لك تجربة المنصة بنفسك بدون أي التزام.");
      expect(text).not.toContain("أهلًا ،");
      expect(text).not.toContain("أهلًا  ");
      expect(text).not.toMatch(/\{\{|undefined|null|عزيزنا/);
    }
  });

  it("the facts and the subject carry the points and the balance in Arabic-Indic digits for 300 / 651", () => {
    const { subject, html } = unnamed();
    const text = visibleText(html);
    expect(subject).toContain("٣٠٠");
    expect(text).toContain("٣٠٠ نقطة");
    expect(text).toContain("٦٥١ نقطة");
    expect(subject + text).not.toMatch(/[0-9]/);
  });

  it("a name with markup is escaped in the body", () => {
    const { html } = renderEmailTemplate("grant-personal", { ...sample, Name: "<script>alert(1)</script>" });
    expect(html).not.toContain("<script>alert(1)");
    expect(html).toContain("&lt;script&gt;");
  });
});

describe("grant-welcome-gift: draft (A), NOT approved", () => {
  it("renders its draft copy with the customer footer; no-name variant greets «أهلًا،»", () => {
    const named = renderEmailTemplate("grant-welcome-gift", { ...sample, Name: "أحمد" });
    expect(named.subject).toBe("هدية ترحيب ليك: ٣٠٠ نقطة في حسابك على ديجر");
    const text = visibleText(named.html);
    expect(text).toContain("أهلًا أحمد، يسعدنا انضمامك إلى ديجر.");
    expect(text).toContain("مجدي — مؤسس ديجر");
    expect(text).toContain("غيّر تفضيلاتك");
    const bare = visibleText(renderEmailTemplate("grant-welcome-gift", sample).html);
    expect(bare).toContain("أهلًا، يسعدنا انضمامك إلى ديجر.");
    expect(bare).not.toContain("أهلًا ،");
    expect(renderEmailTemplate("grant-welcome-gift", sample).html).toContain("أهلًا، أضفنا ٣٠٠ نقطة إلى رصيدك لتجربة أول طلب.");
  });
});

describe("no expiry wording in either e-mail (Megz's edit 4)", () => {
  const EXPIRY = /انتهاء|صلاحية|تنتهي|ينتهي|ستنتهي|expire|expiry|expiration|valid until/i;
  it.each(GRANT_IDS)("%s: the COPY strings, the subject, and every rendered variant", (id) => {
    expect(JSON.stringify(COPY[id])).not.toMatch(EXPIRY);
    for (const vars of [{ ...sample, Name: "أحمد" }, sample, {}]) {
      const { subject, html } = renderEmailTemplate(id, vars);
      expect(subject).not.toMatch(EXPIRY);
      expect(html).not.toMatch(EXPIRY);
    }
  });
});

describe("the sender of each template", () => {
  it("only grant-personal has its own sender: From and Reply-To are the founder's address", () => {
    expect(PLATFORM_EMAIL_SENDERS).toEqual({ "grant-personal": { from: "مجدي من ديجر <magdy@diger.tech>", replyTo: "magdy@diger.tech" } });
  });
  it("the Arabic display name carries the plain address inside <> and nothing else", () => {
    const from = PLATFORM_EMAIL_SENDERS["grant-personal"]!.from;
    const match = from.match(/^(.*) <(.+)>$/);
    expect(match, from).not.toBeNull();
    expect(match![2], from).toBe("magdy@diger.tech");
    expect(match![1], from).toBe("مجدي من ديجر");
  });
  it("buildResendPayload: personal → from + reply_to the founder; the gift and every older template → Diger <noreply@diger.tech>, NO reply_to", async () => {
    const { buildResendPayload } = await loadEdge();
    const personal = buildResendPayload({ template: "grant-personal", to: ADDRESS, vars: sample });
    expect(personal.from).toBe("مجدي من ديجر <magdy@diger.tech>");
    expect(personal.reply_to).toBe("magdy@diger.tech");
    for (const template of ["grant-welcome-gift", "welcome", "topup-approved", "refund", "job-update"] as const) {
      const payload = buildResendPayload({ template, to: ADDRESS, vars: sample });
      expect(payload.from, template).toBe("Diger <noreply@diger.tech>");
      expect("reply_to" in payload, template).toBe(false);
      expect(Object.keys(payload).sort(), template).toEqual(["from", "html", "subject", "to"]);
    }
  });
});

describe("the Edge Function accepts both templates (the whole request, a fake provider)", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = realFetch; delete (globalThis as any).Deno; });
  async function call(template: string, key = "grant-ref1-0") {
    (globalThis as any).Deno = { env: { get: (n: string) => ({ SUPABASE_SERVICE_ROLE_KEY: "service-key-for-test", RESEND_API_KEY: "provider-key-for-test" } as Record<string, string>)[n] } };
    const sent: Array<{ url: string; headers: any; body: any }> = [];
    globalThis.fetch = vi.fn(async (url: any, init: any) => { sent.push({ url: String(url), headers: init.headers, body: JSON.parse(init.body) }); return new Response(JSON.stringify({ id: "re_fake_1" }), { status: 200 }); }) as any;
    const { handle } = await loadEdge();
    const res = await handle(new Request("https://fn.example.test/send-email", { method: "POST", headers: { Authorization: "Bearer service-key-for-test", "Content-Type": "application/json" }, body: JSON.stringify({ template, to: ADDRESS, vars: { ...sample, Name: "أحمد" }, idempotencyKey: key }) }));
    return { res, body: await res.json(), sent };
  }
  it.each(GRANT_IDS)("%s: 200 with the provider id, one provider call, the claim's key as the provider's idempotency key", async (id) => {
    const { res, body, sent } = await call(id);
    expect(res.status).toBe(200);
    expect(body).toEqual({ ok: true, id: "re_fake_1" });
    expect(sent).toHaveLength(1);
    expect(JSON.stringify(sent[0].headers)).toContain("grant-ref1-0");
    expect(sent[0].body.from).toBe(id === "grant-personal" ? "مجدي من ديجر <magdy@diger.tech>" : "Diger <noreply@diger.tech>");
    expect(sent[0].body.reply_to).toBe(id === "grant-personal" ? "magdy@diger.tech" : undefined);
  });
  it("an unknown template is still refused", async () => {
    const { res, body, sent } = await call("grant-nothing");
    expect(res.status).toBe(400);
    expect(body.error).toBe("invalid_template");
    expect(sent).toHaveLength(0);
  });
});

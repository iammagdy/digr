const DEFAULT_NEXT = "/dashboard/chat";

/** The address customers use: the configured site address when set, else the origin of this request (previews, localhost). Behind the Heroku wrapper the request URL is the dyno's own address. */
export function publicOrigin(requestUrl: string): string {
  const pinned = (process.env.NEXT_PUBLIC_SITE_URL || "").trim();
  if (pinned) {
    try { return new URL(pinned).origin; } catch { /* a malformed value is as good as none */ }
  }
  return new URL(requestUrl).origin;
}

/** `next` is followed only when it is a path on this site: one leading "/", never "//" or "/\", also after decoding. Anything else goes to the default page. */
export function safeNextPath(next: string | null, origin: string): string {
  if (!next) return DEFAULT_NEXT;
  const forms = [next];
  try { forms.push(decodeURIComponent(next)); } catch { return DEFAULT_NEXT; }
  for (const form of forms) {
    if (!form.startsWith("/") || form.startsWith("//") || form.startsWith("/\\")) return DEFAULT_NEXT;
    if (/[\u0000-\u001f\u007f\\]/.test(form.split("?")[0].split("#")[0])) return DEFAULT_NEXT;
  }
  try { if (new URL(next, origin).origin !== origin) return DEFAULT_NEXT; } catch { return DEFAULT_NEXT; }
  return next;
}

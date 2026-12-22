import crypto from "crypto";
import { clientKey } from "./publicRateLimit";

/**
 * DT-20261222-S4 B: what a guest (no account) can start and spend, per connection and in total. Before this, the only guard was a per-account message count, and a new guest account cost nothing to make.
 *
 *  - every NEW guest account (`start`) and every guest message (`turn`) is admitted by ONE database function (`admit_guest_event`, under one lock, recorded only when allowed): per connection address and in total, over a rolling 24 hours;
 *  - the guests' own model spend has its own daily budget (`guest_llm_spend_today`), apart from the platform's cap, so a crowd of guests can never use the day's whole model budget;
 *  - the address is never stored: only `sha256("guest-ip-v1:" + address)`. The rows are kept about 25 hours (the 24 hour window plus an hour), pruned inside `admit_guest_event`;
 *  - the limits are numbers a person can change by environment (no deploy of code): a bad value falls back to the start numbers below.
 * Signed-in customers never enter any of this.
 */

export const GUEST_IP_START_LIMIT_DEFAULT = 3;
export const GUEST_IP_TURN_LIMIT_DEFAULT = 12;
export const GUEST_GLOBAL_START_LIMIT_DEFAULT = 150;
export const GUEST_DAILY_BUDGET_USD_DEFAULT = 1.0;
/** INTEGER maximum: the `turn` event is limited per address; its platform-wide count is not limited (the guest spend budget is). */
export const GUEST_TURN_GLOBAL_COUNT_UNLIMITED = 2147483647;

function envInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 0 ? n : fallback;
}
function envUsd(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}
export const guestIpStartLimit = (): number => envInt("GUEST_IP_START_LIMIT", GUEST_IP_START_LIMIT_DEFAULT);
export const guestIpTurnLimit = (): number => envInt("GUEST_IP_TURN_LIMIT", GUEST_IP_TURN_LIMIT_DEFAULT);
export const guestGlobalStartLimit = (): number => envInt("GUEST_GLOBAL_START_LIMIT", GUEST_GLOBAL_START_LIMIT_DEFAULT);
export const guestDailyBudgetUsd = (): number => envUsd("GUEST_DAILY_BUDGET_USD", GUEST_DAILY_BUDGET_USD_DEFAULT);

/** Customer texts (Arabic, no amount, no digit, no provider name): the same limits, the same way out (a free account), and no charge before the customer agrees. */
export const GUEST_IP_LIMIT_AR = "وصلت إلى حد التجربة المجانية من هذا الاتصال لليوم. سجّل حسابك المجاني لتكمل، ولن يُخصم منك شيء قبل موافقتك.";
export const GUEST_BUSY_AR = "التجربة المجانية مشغولة الآن. سجّل حسابك المجاني وتابع طلبك، ولن يُخصم منك شيء قبل موافقتك.";
export const GUEST_UNAVAILABLE_AR = "تعذّر بدء التجربة المجانية الآن. جرّب بعد قليل، أو سجّل حسابك المجاني.";

/** An IPv6 address as its first 64 bits (a home or an office is given a whole /64), else the IPv4 form of a mapped address, else the text as it is. */
export function normalizeAddress(raw: string): string {
  let ip = raw.trim().toLowerCase();
  if (ip.startsWith("[") && ip.includes("]")) ip = ip.slice(1, ip.indexOf("]"));
  const zone = ip.indexOf("%");
  if (zone >= 0) ip = ip.slice(0, zone);
  // IPv4 with a port
  if (/^\d{1,3}(\.\d{1,3}){3}:\d{1,5}$/.test(ip)) ip = ip.slice(0, ip.lastIndexOf(":"));
  if (!ip.includes(":")) return ip;
  const mapped = /^(?:0{0,4}:){0,5}:?ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(ip);
  if (mapped) return mapped[1];
  const [head, tail] = ip.split("::");
  const headParts = head ? head.split(":") : [];
  const tailParts = ip.includes("::") && tail ? tail.split(":") : [];
  if (ip.includes("::")) {
    const missing = 8 - headParts.length - tailParts.length;
    if (missing < 0) return ip;
    const groups = [...headParts, ...Array(missing).fill("0"), ...tailParts];
    return `v6:${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "")).join(":")}`;
  }
  const groups = ip.split(":");
  if (groups.length !== 8) return ip;
  return `v6:${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "")).join(":")}`;
}

/**
 * The one-way key of a caller's connection: the address the platform reported (`clientKey`: first hop of x-forwarded-for, else x-real-ip, else "unknown"), IPv6 cut to its /64, then a hash.
 * A request with no address is hashed too ("unknown" is a bucket like any other: a bare word would be refused by the database as bad input for EVERY such guest).
 * `clientKey` takes the FIRST hop: that is safe only behind the Heroku wrapper (heroku/requestHeaders.mjs keeps the LAST hop, the one the router wrote); tests pin both ends.
 */
export function guestIpKey(headers: { get(name: string): string | null }): string {
  const address = normalizeAddress(clientKey(headers));
  return crypto.createHash("sha256").update(`guest-ip-v1:${address}`).digest("hex");
}

export type GuestAdmit = "allowed" | "ip" | "global" | "unavailable";

/** Asks the database to admit one guest event. Anything but a clean, explicit answer is `unavailable` (fail closed). */
export async function admitGuestEvent(client: any, kind: "start" | "turn", ipHash: string): Promise<GuestAdmit> {
  try {
    if (!client || typeof client.rpc !== "function") return "unavailable";
    const { data, error } = await client.rpc("admit_guest_event", {
      p_kind: kind,
      p_ip_hash: ipHash,
      p_ip_limit: kind === "start" ? guestIpStartLimit() : guestIpTurnLimit(),
      // a turn has no platform-wide count of its own (the guests' spend budget is the platform-wide guard for turns): the largest value the database column holds
      p_global_limit: kind === "start" ? guestGlobalStartLimit() : GUEST_TURN_GLOBAL_COUNT_UNLIMITED,
    });
    if (error || !data || typeof data !== "object") return "unavailable";
    if (data.allowed === true) return "allowed";
    if (data.reason === "ip") return "ip";
    if (data.reason === "global") return "global";
    return "unavailable";
  } catch {
    return "unavailable";
  }
}

/** The guests' own model spend for the UTC day against their own budget. `ok` while it is below the budget; a read that fails is `unavailable` (fail closed). */
export async function guestBudgetAllows(client: any): Promise<"ok" | "over" | "unavailable"> {
  try {
    if (!client || typeof client.rpc !== "function") return "unavailable";
    const { data, error } = await client.rpc("guest_llm_spend_today");
    if (error) return "unavailable";
    const spent = Number(data);
    if (data === null || data === undefined || !Number.isFinite(spent) || spent < 0) return "unavailable";
    return spent < guestDailyBudgetUsd() ? "ok" : "over";
  } catch {
    return "unavailable";
  }
}

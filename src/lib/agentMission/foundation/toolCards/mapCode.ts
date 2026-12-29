import { buildReplyMapCode, replyColumnKeysOf } from "../../replies";
import type { ToolCard } from "./types";

/** The Arabic name of the countries a row may carry as a code (the file is read by the customer: Arabic only). Any other code stays as it is. */
export const COUNTRY_AR: Readonly<Record<string, string>> = {
  EG: "مصر", SA: "السعودية", AE: "الإمارات", KW: "الكويت", QA: "قطر", BH: "البحرين", OM: "عمان", JO: "الأردن", LB: "لبنان", IQ: "العراق", SY: "سوريا", LY: "ليبيا",
  TN: "تونس", DZ: "الجزائر", MA: "المغرب", SD: "السودان", PS: "فلسطين", YE: "اليمن",
};

/** The columns of a comments or replies stage (their keys are what the code-built replies mapping fills). */
export const CHILD_COLUMNS = [
  { key: "text", title_ar: "نص التعليق" },
  { key: "author", title_ar: "صاحب التعليق" },
  { key: "posted_at", title_ar: "تاريخ ووقت التعليق" },
  { key: "likes", title_ar: "الإعجابات" },
  { key: "replies_count", title_ar: "عدد الردود" },
  // the language of the comment or reply, named as the parent sheet's mark (live D2: the comments sheet had none): the source's own code when it gives one, else the text's script (the file builder fills it); nothing is removed for it
  { key: "language", title_ar: "لغة النص" },
] as const;

/**
 * THE MAPPING CODE OF A CARD: the body of a function over `inputs` (the page is its first value), as the engine runs it in the sandbox. Generated from the card's data only:
 * a parent card maps its fields; a comments or replies card uses the code-built replies mapping (`buildReplyMapCode`, already proven on every provider's comment shape).
 * An item with no id is not a row.
 */
export function cardMapCode(card: ToolCard): string {
  if (card.mapping.kind === "replies") {
    const tokens = (card.mapping.tokens ?? []).map((t) => ({ param: "", key: t.key }));
    // A COMMENTS CARD THAT CARRIES NO REPLY COUNTER (Instagram's two) never reads one: a field the source fills with 0, [] or nothing is not a counter, and a 0 written for it says «no replies» when the source does not say so (live round 11)
    const keys = replyColumnKeysOf(CHILD_COLUMNS);
    const noCounter = card.counter === null && (card.role === "post.comments" || card.role === "video.comments");
    const base = buildReplyMapCode(noCounter ? { ...keys, replies: null } : keys, tokens, card.mapping.relativeDates === true).replace("const P = inputs.page;", "const P = Object.values(inputs)[0];");
    // ROUND 20: a card that names the number field of its comment's reactions (`likesFrom`) gets a post-pass over the same page, by the comment's id; every other card's code is returned unchanged
    const from = card.mapping.likesFrom;
    if (!from || !keys.likes) return base;
    return `const __rows = (() => {\n${base}\n})();
const __at = (o, path) => { let v = o; for (const k of path) { if (v === null || v === undefined || typeof v !== 'object') return undefined; v = v[k]; } return v; };
const __list = __at(Object.values(inputs)[0], ${JSON.stringify(card.page.list)});
const __likes = new Map();
if (Array.isArray(__list)) for (const r of __list) { if (!r || typeof r !== 'object' || r.id === undefined || r.id === null) continue; const n = Number(r[${JSON.stringify(from)}]); __likes.set(String(r.id), typeof r[${JSON.stringify(from)}] !== 'object' && r[${JSON.stringify(from)}] !== null && r[${JSON.stringify(from)}] !== '' && Number.isFinite(n) ? n : null); }
return __rows.map((r) => (r && typeof r === 'object' && __likes.has(String(r.id)) ? Object.assign({}, r, { [${JSON.stringify(keys.likes)}]: __likes.get(String(r.id)) }) : r));`;
  }
  const link = card.mapping.linkTemplate;
  const numeric = card.mapping.numeric ?? [];
  // FACEBOOK (live round 10): a post that has no readable path is named by its query («permalink.php?story_fbid=..&id=..»): the query is kept for those links only, without the tracking parameters. Every other card's code is what it was.
  const fb = card.platform === "facebook";
  const idPath = !fb && card.mapping.keepLinkQuery === "id_path";
  const CLEAN = `\nconst CLEAN = (v, it) => { const n = v.indexOf('?'); if (n < 0 || v.includes('#') || !F.id) return v; const id = String(at(it, F.id) ?? ''); const base = v.slice(0, n); const m = /^https?:[/][/][^/?#@\\s]+[/](?:[^/?#\\s]+[/])*([a-zA-Z0-9_-]+)[/]?$/i.exec(base); return m && m[1] === id && /[0-9]/.test(id) ? base : v; };`;
  const FBLINK = `\nconst FBLINK = (u) => { const i = u.indexOf('?'); if (i < 0) return u; const base = u.slice(0, i); if (!/\\/(permalink|story|photo)\\.php$|\\/watch\\/?$/.test(base)) return base; const keep = ['story_fbid', 'id', 'fbid', 'set', 'v']; const q = u.slice(i + 1).split('#')[0].split('&').filter((p) => keep.includes(p.split('=')[0])); return q.length > 0 ? base + '?' + q.join('&') : base; };`;
  return `const P = Object.values(inputs)[0];
const LIST = ${JSON.stringify(card.page.list)};
const ITEM = ${JSON.stringify(card.page.item ?? [])};
const F = ${JSON.stringify(card.mapping.fields)};
const AR = ${JSON.stringify(COUNTRY_AR)};${numeric.length > 0 ? `\nconst NUM = ${JSON.stringify(numeric)};` : ""}${fb ? FBLINK : ""}${idPath ? CLEAN : ""}
const at = (o, path) => { let v = o; for (const k of path) { if (v === null || v === undefined || typeof v !== 'object') return undefined; v = v[k]; } return v; };
const iso = (v) => { if (v === null || v === undefined || v === '') return null; if (typeof v === 'number' || /^\\d{9,13}$/.test(String(v))) { const n = Number(v); const d = new Date(n < 1e12 ? n * 1000 : n); return Number.isNaN(d.getTime()) ? null : d.toISOString(); } const d = new Date(String(v)); return Number.isNaN(d.getTime()) ? String(v) : d.toISOString(); };
${card.page.singleObject ? `let list = at(P, LIST);\nif (list && typeof list === 'object' && !Array.isArray(list)) list = [list];` : `const list = at(P, LIST);`}
if (!Array.isArray(list)) return [];
return list.map((w) => {
  const it = ITEM.length > 0 ? at(w, ITEM) : w;
  if (!it || typeof it !== 'object') return null;
  const out = {};
  for (const k of Object.keys(F)) {
    let v = at(it, F[k]);
    if (v === undefined) v = null;
    if (k === 'posted_at') v = iso(v);
    else if (k === 'link' && typeof v === 'string') v = ${fb ? "FBLINK(v)" : card.mapping.keepLinkQuery === true ? "v" : idPath ? "CLEAN(v, it)" : "v.split('?')[0]"};
    else if (k === 'country' && typeof v === 'string' && v !== '') v = AR[v.toUpperCase()] || v;
    ${numeric.length > 0 ? "if (NUM.includes(k)) { const n = typeof v === 'string' && /^\\d+$/.test(v) ? Number(v) : typeof v === 'number' ? v : null; v = n; }\n    " : ""}out[k] = v;
  }${link ? `
  { const part = at(it, ${JSON.stringify(link.field)}); out.link = typeof part === 'string' && part !== '' ? ${JSON.stringify(link.template)}.replace('{}', part) : null; }` : ""}
  if (out.id === null || out.id === undefined || out.id === '') return null;
  out.id = String(out.id);
  return out;
}).filter((r) => r !== null);`;
}

/** The rows a card's mapping gives for one page, run here the way the sandbox runs it (pure: the code reads only its input). */
export function mapPage(card: ToolCard, page: unknown): Array<Record<string, unknown>> {
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  const fn = new Function("inputs", cardMapCode(card)) as (inputs: Record<string, unknown>) => unknown;
  const out = fn({ page });
  return Array.isArray(out) ? (out.filter((r) => r && typeof r === "object") as Array<Record<string, unknown>>) : [];
}

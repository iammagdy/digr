import { FIELD_LABEL_AR } from "./fields";

export const PHONE_COPY_AR = "أرقام تليفون";
export const contactPhraseTokens = (phrase: string): string[] =>
  phrase.split(/\s+/).map((token) => token.replace(/[\p{P}]+/gu, "").toLowerCase()).filter(Boolean);

/** The singular and plural renderings at the start of the phone label name the same ask. */
export function contactAskKey(ask: string): string {
  const tokens = contactPhraseTokens(ask);
  const leads = [contactPhraseTokens(FIELD_LABEL_AR.phone)[0], contactPhraseTokens(PHONE_COPY_AR)[0]];
  return tokens.length > 1 && leads.includes(tokens[0]) ? ["#", ...tokens.slice(1)].join(" ") : tokens.join(" ");
}

export function contactResultLineAr(asks: readonly string[]): string | null {
  const unique = new Map<string, string>();
  for (const ask of asks) {
    const key = contactAskKey(ask);
    if (key && !unique.has(key)) unique.set(key, ask);
  }
  return unique.size > 0 ? `ما نقدرش نضمن ${[...unique.values()].join(" ولا ")}.` : null;
}

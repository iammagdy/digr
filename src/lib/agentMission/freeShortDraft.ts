import { countAr, type ItemNoun } from "./itemNoun";

/**
 * DT-20261204-mission-progress-3 (C3 from free-route-price): the draft the card offers when a free-only mission delivered LESS than requested, never sent by itself (it only fills the composer):
 * «أريد جمع ٢٤٠ تغريدة من المتبقي في طلبي، بمصادر مدفوعة. التفاصيل: إكس · لقاح.» Built from the STORED counts (requested, delivered) and the plan's own stored request parts, NOT by replacing a number inside
 * the customer's text (that replace hit a date or a longer number before the count). A SAFE draft needs both: a remaining count and at least one stored part. With no part (an older plan) there is NO draft
 * (amendment 1: the old fallback that quoted the customer's whole request is removed): the card then offers no paid-sources button (its line and the generic «عدّل الطلب» link stay). Pure.
 */
export function freeShortDraftAr(input: { requested: number; delivered: number; noun: ItemNoun; partsAr: ReadonlyArray<string> }): string | null {
  const requested = Math.max(0, Math.floor(Number(input.requested) || 0));
  const delivered = Math.max(0, Math.floor(Number(input.delivered) || 0));
  const remaining = requested - delivered;
  if (requested <= 0 || remaining < 1) return null;
  const parts = input.partsAr.map((p) => String(p ?? "").trim()).filter(Boolean);
  if (parts.length === 0) return null;
  return `أريد جمع ${countAr(remaining, input.noun)} من المتبقي في طلبي، بمصادر مدفوعة. التفاصيل: ${parts.join(" · ")}.`;
}

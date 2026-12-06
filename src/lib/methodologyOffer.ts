import { pointsAr } from "./pointsFormat";

/** The methodology add-on's price in points, as shown to the customer. The charge itself is made by the server (`/api/jobs/[id]/methodology`). */
export const METHODOLOGY_POINTS = 50;

/**
 * DT-20261206-launch-safety-1 (D-0485): THE ONE SWITCH of the methodology PURCHASE. OFF (false) = the purchase is not offered anywhere (no button, no price line, no
 * chat offer) and the purchase route refuses before it reads or writes anything. A customer who ALREADY bought keeps the download (the GET path never reads this).
 * The fix PR of the paid-PDF defect (chg_meth_ committed while the file is removed) flips it to true; nothing else changes then.
 */
export const METHODOLOGY_PURCHASE_OPEN = false;

let purchaseOpenForTests: boolean | null = null;
/** Test seam ONLY (never called by product code; a test pins that): lets the existing purchase tests run with the switch open. null restores the constant. */
export function setMethodologyPurchaseOpenForTests(open: boolean | null): void { purchaseOpenForTests = open; }
/** What every screen, message and the route read: the one switch (the constant above; the test seam only overrides it inside a test). */
export const methodologyPurchaseOpen = (): boolean => purchaseOpenForTests ?? METHODOLOGY_PURCHASE_OPEN;

/** Whether a text speaks of the methodology document (one pattern, shared by the chat guard and the message reader; it is applied to text our own system writes while the purchase is closed, never to understand a request). */
export const METHODOLOGY_MENTION_RE = /منهجي|methodolog/i;

/** What the customer reads when the purchase is closed (the route's refusal and the chat's answer): nothing was charged, and a bought file stays downloadable. */
export const METHODOLOGY_PURCHASE_CLOSED_AR = "شراء ملف المنهجية غير متاح حاليًا، ولم يُخصم منك شيء الآن. إذا سبق أن اشتريت الملف، افتح الطلب واضغط «تحميل المنهجية».";
/** What the customer reads when a bought file cannot be downloaded (Designer's final copy). */
export const METHODOLOGY_DOWNLOAD_FAILED_AR = "تعذّر تنزيل المنهجية الآن. حاول مرة أخرى.";

/**
 * D-0488 / D-0493: shared single closure rule for EVERY chat writer (`chatTurn.ts` `writeAnswer` + `chatHandler.ts` save & return).
 * While METHODOLOGY_PURCHASE_OPEN=false, any turn whose decision type is `methodology_request`, or whose customer message or
 * unguarded reply names the document, resolves to `METHODOLOGY_PURCHASE_CLOSED_AR` (preserving `serviceAnswerAr` on general price questions).
 */
export function enforceClosedMethodology(message: string, contentAr: string, decisionType?: string, fixedServiceAnswer = false): string {
  if (methodologyPurchaseOpen()) return contentAr;
  const msgMentions = METHODOLOGY_MENTION_RE.test(plain(message));
  if (decisionType === "methodology_request" || msgMentions) return METHODOLOGY_PURCHASE_CLOSED_AR;
  if (fixedServiceAnswer) return contentAr;
  if (METHODOLOGY_MENTION_RE.test(plain(contentAr))) {
    return METHODOLOGY_PURCHASE_CLOSED_AR;
  }
  return contentAr;
}

/**
 * Whether the methodology add-on is offered for a job: it needs at least one delivered record (a partial delivery counts) and a
 * finished job; a request that delivered nothing has nothing to document, and a running one is not complete yet. The offer does
 * not depend on which files the job produced: the document is generated from the saved data on request.
 */
export function methodologyOffered(job: { status?: unknown; delivered?: unknown; savedRows?: unknown; purchased?: unknown } | null | undefined): boolean {
  // the purchase switch: closed = only a request whose methodology is ALREADY bought shows it (its download)
  if (!methodologyPurchaseOpen() && job?.purchased !== true) return false;
  const status = String(job?.status || "").toLowerCase();
  if (!(["done", "completed"].includes(status) && Number(job?.delivered) > 0)) return false;
  // `savedRows`: the rows the results panel loaded from the job's saved data (`/api/jobs/<id>/data`, which reads the very file the purchase reads). The document is written from that saved data, so a job with
  // none (a mission-era job keeps its results in the workbook, not in that file) would get «لم يتم خصم أي نقاط» after the customer confirmed: the offer is then not shown at all. Left out = not checked.
  if (job && "savedRows" in job && !(Number(job.savedRows) > 0)) return false;
  return true;
}

const ASKS_FOR_METHODOLOGY = /(?:منهجي[هة]|methodology)/i;
const ASKS_FOR_A_DOCUMENT = /(?:ملف|تقرير|مستند|وثيق[هة]|pdf|بي\s*دي\s*اف|اكتب|اكتبي|صياغ[هة]|اطلب|حمل|نزل|هات|عايز|عاوز|اريد|ابغى|ابي|محتاج|اعمل|جهز)/i;

function plain(text: string): string {
  return String(text || "").replace(/[ً-ٰٟـ]/g, "").replace(/[أإآ]/g, "ا").replace(/ى/g, "ي").toLowerCase();
}

/** A message that asks for the methodology document («ملف المنهجية», «تقرير المنهجية PDF», «اكتب المنهجية»…). */
export function asksForMethodology(message: string): boolean {
  const text = plain(message);
  return ASKS_FOR_METHODOLOGY.test(text) && ASKS_FOR_A_DOCUMENT.test(text);
}

/** The answer when the conversation has no delivered result yet: there is nothing to document, and no plan or price is started. */
export function methodologyUnavailableAr(): string {
  if (!methodologyPurchaseOpen()) return METHODOLOGY_PURCHASE_CLOSED_AR;
  return "ملف المنهجية يُكتب لنتائج طلب سُلّم لك؛ بعد أن يصلك سجل واحد على الأقل ستجد زر «اكتب المنهجية الرسمية» في تبويب «الملفات» بلوحة النتائج.";
}

/** The answer to that request, by code: where to press and what it costs. */
export function methodologyAnswerAr(): string {
  if (!methodologyPurchaseOpen()) return METHODOLOGY_PURCHASE_CLOSED_AR;
  return `ملف المنهجية متاح من لوحة النتائج: افتح تبويب «الملفات» ثم اضغط «اكتب المنهجية الرسمية»، وتكلفته ${pointsAr(METHODOLOGY_POINTS)} ولا تُخصم إلا بعد تأكيدك داخل الصفحة.`;
}

/** The answer when the delivered job has no saved data to write the document from (the offer button is not shown for it either): nothing to press, nothing charged, and where what was delivered is summarised. */
export function methodologyNoDataAr(): string {
  if (!methodologyPurchaseOpen()) return METHODOLOGY_PURCHASE_CLOSED_AR;
  return "ملف المنهجية الرسمية غير متاح لهذا الطلب لأن بياناته المحفوظة غير موجودة، ولذلك لا يظهر زر شرائه ولن يُخصم منك شيء. ستجد في الورقة الأولى من ملف الإكسل ملخصًا لما سُلّم لك.";
}

/** The ledger row that records a methodology purchase for a job: the single source of truth for "already purchased". */
export function methodologyChargeId(jobId: string): string {
  return `chg_meth_${jobId}`;
}

/** The answer when the methodology was already bought for the delivered job: where the download button is, and that nothing is charged again. */
export function methodologyPurchasedAr(): string {
  return "اشتريت ملف المنهجية لهذا الطلب من قبل؛ ستجد زر «تحميل المنهجية» في تبويب «الملفات» بلوحة النتائج، ولن يُخصم شيء مرة أخرى.";
}

/**
 * What a plan card says about the PDF, in one sentence: whether it is part of this plan's files at no extra charge, or not part of it, and in both
 * cases that the full official methodology document is a separate, optional purchase after delivery (the same price the results panel shows).
 */
export function planPdfLineAr(outputFormats: string[] | undefined | null): string {
  const points = pointsAr(METHODOLOGY_POINTS);
  const hasPdf = !outputFormats || outputFormats.length === 0 || outputFormats.includes("pdf");
  if (!methodologyPurchaseOpen()) return hasPdf ? "ملف بي دي إف مشمول في سعر هذه الخطة بلا رسوم إضافية." : "هذه الخطة بلا ملف بي دي إف.";
  return hasPdf
    ? `ملف بي دي إف مشمول في سعر هذه الخطة بلا رسوم إضافية؛ أما المنهجية الرسمية المفصّلة فاختيارية بعد التسليم مقابل ${points} نقاط.`
    : `هذه الخطة بلا ملف بي دي إف؛ ويمكنك بعد التسليم طلب المنهجية الرسمية بي دي إف مقابل ${points} نقاط.`;
}

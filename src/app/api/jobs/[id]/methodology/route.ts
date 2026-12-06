import { NextRequest, NextResponse } from "next/server";
import { createServerSideClient, createAdminClient } from "@/lib/supabase/server";
import { suspensionBlock } from "@/lib/server/accountSuspension";
import { generateMethodologyText, generatePdfReport } from "@/functions/shared/fileGenerators";
import { isMethodologyPurchased } from "@/lib/server/methodologyPurchase";
import { METHODOLOGY_PURCHASE_CLOSED_AR, methodologyPurchaseOpen } from "@/lib/methodologyOffer";
import { AGENT_BUCKET } from "@/lib/agentMission/constants";
import { methodologyMissionOfJob, type MethodologyMission } from "@/lib/agentMission/methodology/missions";
import { readWorkbookMethodology } from "@/lib/agentMission/methodology/readWorkbook";
import { buildMethodologyDocument, METHODOLOGY_DOC_TITLE_AR } from "@/lib/agentMission/methodology/document";
import { renderMethodologyPdf } from "@/lib/agentMission/methodology/pdf";
import { fileResponseFromUrl } from "@/lib/server/fileResponse";
import { groupPartDataset } from "@/lib/server/multiProvider/groupPartDataset";
import { isRemovedReportPayload, REMOVED_REPORT_NO_CHARGE_ERROR_AR, REMOVED_REPORT_STATUS } from "@/lib/removedReportJob";

export const dynamic = "force-dynamic";

/** The methodology's price in points (round 21: ٥٠; it was ١٠). The screens show it from `METHODOLOGY_POINTS` (src/lib/methodologyOffer.ts), a test pins the two equal, and a request that names another price is refused (see `expectedPoints`). */
const METHODOLOGY_DEFAULT_POINTS = 50;

const PRICE_CHANGED_AR = "تغيّر سعر المنهجية. حدّث الصفحة ثم أعد المحاولة؛ لم يتم خصم أي نقاط.";

/** The name the customer saves the methodology under: a mission's is «منهجية جمع البيانات - <what was collected>.pdf»; an older job keeps its own. */
function methodologyDownloadName(jobId: string, mission: MethodologyMission | null): string {
  return mission ? `${METHODOLOGY_DOC_TITLE_AR} - ${mission.titleAr}.pdf` : `منهجية البحث - ${jobId.slice(0, 8)}.pdf`;
}

/** D-0496: the answer when the purchase call failed and the ledger could not be read back either (whether the charge was written is unknown; the file is kept). Final words: Designer. */
const METHODOLOGY_PURCHASE_UNCONFIRMED_AR = "تعذّر التأكد من إتمام شراء المنهجية الآن. ملف المنهجية محفوظ ولن تدفع مرتين؛ قد يستغرق ظهور نتيجة الشراء قليلًا من الوقت، فإن ظهر الخصم فستجد الملف جاهزًا للتحميل، وإن لم يظهر بعد قليل فيمكنك المحاولة مرة أخرى بأمان دون أي خصم إضافي.";

/** D-0496: whether the stored methodology file is there and readable (a storage read; any error = not readable). Just written: it reads back byte for byte as `written`. Kept from an earlier purchase: it reads back as a PDF. */
async function storedPdfReadable(bucket: any, path: string, written?: Buffer): Promise<boolean> {
  try {
    const { data: blob, error } = await bucket.download(path);
    if (error || !blob) return false;
    const bytes = Buffer.from(typeof blob.arrayBuffer === "function" ? await blob.arrayBuffer() : blob);
    if (written) return written.length > 0 && bytes.equals(written);
    return bytes.length > 5 && bytes.subarray(0, 5).toString("latin1") === "%PDF-";
  } catch {
    return false;
  }
}

/**
 * D-0497 (G1 r2 P0 4): whether a failed purchase call PROVES that nothing was charged. Proven: the function answered and refused
 * (`success: false`, no transport error), or the database returned a PostgreSQL error (a SQLSTATE code), which means the
 * transaction rolled back, except the classes that do not prove a rollback to this caller (08 connection, 53 resources,
 * 57 cancel/timeout/shutdown, 58 system). A thrown call, an error without a SQLSTATE (fetch/timeout) or an empty answer is not proof.
 */
function purchaseOutcomeProvenNotCharged(res: any, err: unknown): boolean {
  if (!err) return Boolean(res && typeof res === "object" && res.success === false);
  if (err instanceof Error) return false;
  const code = typeof (err as { code?: unknown })?.code === "string" ? String((err as { code: string }).code) : "";
  if (!/^[0-9A-Z]{5}$/.test(code)) return false;
  return !["08", "53", "57", "58"].includes(code.slice(0, 2));
}

/** D-0496: the ledger row `chg_meth_<jobId>` read back after a failed purchase call (read only): written, not written, or unknown (the read failed). */
async function methodologyChargeRow(admin: any, chargeId: string): Promise<{ state: "charged"; delta: number } | { state: "none" } | { state: "unknown" }> {
  try {
    const { data, error } = await admin.from("credit_ledger").select("id,delta").eq("id", chargeId).maybeSingle();
    if (error) return { state: "unknown" };
    if (!data?.id) return { state: "none" };
    const delta = Number(data.delta);
    return { state: "charged", delta: Number.isFinite(delta) ? delta : -METHODOLOGY_DEFAULT_POINTS };
  } catch {
    return { state: "unknown" };
  }
}

/** The customer's balance from the ledger (display only; a failed read shows 0, as before). */
async function ledgerBalance(admin: any, userId: string): Promise<number> {
  try {
    const { data: ledgerRows } = await admin.from("credit_ledger").select("delta").eq("user_id", userId);
    return (ledgerRows || []).reduce((sum: number, row: { delta: unknown }) => sum + (Number(row.delta) || 0), 0);
  } catch {
    return 0;
  }
}

/**
 * THE METHODOLOGY OF A MISSION (round 21): written from the Excel file the customer received (its «المنهجية» section and its sheets), by code. A failed read of the file, a file with no such section or a failed render says why, and the caller charges nothing then.
 */
async function missionMethodologyPdf(admin: any, mission: MethodologyMission): Promise<{ ok: true; pdf: Buffer; statement: string } | { ok: false; status: number; error: string }> {
  try {
    const { data: blob, error } = await admin.storage.from(AGENT_BUCKET).download(`${mission.missionId}/${mission.xlsx.path}`);
    if (error || !blob) return { ok: false, status: 409, error: "تعذر العثور على ملف النتائج؛ لم يتم خصم أي نقاط." };
    const bytes = Buffer.from(typeof blob.arrayBuffer === "function" ? await blob.arrayBuffer() : blob);
    const methodology = await readWorkbookMethodology(bytes);
    if (!methodology) return { ok: false, status: 409, error: "ملف هذا الطلب لا يحمل قسم المنهجية المسجّل؛ لم يتم خصم أي نقاط." };
    const doc = buildMethodologyDocument({ methodology, subtitleAr: mission.titleAr });
    const pdf = await renderMethodologyPdf(doc);
    const citation = methodology.items.find((i) => i.label === "صيغة الاستشهاد المقترحة")?.values[0];
    return { ok: true, pdf, statement: citation ?? `${METHODOLOGY_DOC_TITLE_AR}: ${mission.titleAr}` };
  } catch {
    return { ok: false, status: 503, error: "تعذر تجهيز ملف المنهجية؛ لم يتم خصم أي نقاط." };
  }
}

/**
 * Whether the signed-in owner already bought the methodology file for this job, read from the ledger row `chg_meth_<jobId>` (read-only).
 * With `?file=1` it SERVES the bought file itself (round 20's rule: the site writes the download name in its own header, never the storage service's percent-encoded one): nothing is charged here, and a job that was not bought is refused.
 */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id: jobId } = await params;
    if (!jobId) return NextResponse.json({ success: false, error: "معرف الطلب مطلوب" }, { status: 400 });
    const supabase = await createServerSideClient();
    const authHeader = req.headers.get("authorization");
    const { data } = authHeader?.startsWith("Bearer ")
      ? await supabase.auth.getUser(authHeader.substring(7).trim())
      : await supabase.auth.getUser();
    const user = data?.user;
    if (!user) return NextResponse.json({ success: false, error: "غير مصرح. يرجى تسجيل الدخول أولاً." }, { status: 401 });
    const adminClient = createAdminClient();
    const { data: jobDoc } = await adminClient.from("jobs").select("id,user_id").eq("id", jobId).maybeSingle();
    if (!jobDoc) return NextResponse.json({ success: false, error: "الطلب غير موجود." }, { status: 404 });
    if (jobDoc.user_id !== user.id) return NextResponse.json({ success: false, error: "غير مصرح بالوصول لهذا الطلب." }, { status: 403 });
    const purchased = await isMethodologyPurchased(adminClient, { userId: user.id, jobId });
    if (req.nextUrl?.searchParams?.get("file") !== "1") return NextResponse.json({ success: true, purchased });
    if (!purchased) return NextResponse.json({ success: false, error: "لم تشترِ منهجية هذا الطلب بعد." }, { status: 402 });
    const bucket = adminClient.storage.from("results");
    const { data: signed, error: signError } = await bucket.createSignedUrl(`${user.id}/${jobId}/methodology-addon.pdf`, 120);
    if (signError || !signed?.signedUrl) return NextResponse.json({ success: false, error: "تعذر تجهيز رابط تحميل المنهجية." }, { status: 503 });
    const mission = await methodologyMissionOfJob(adminClient, { jobId, userId: user.id });
    return await fileResponseFromUrl(signed.signedUrl, methodologyDownloadName(jobId, mission));
  } catch {
    return NextResponse.json({ success: false, error: "تعذر التحقق من حالة المنهجية حالياً." }, { status: 500 });
  }
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  // DT-20261206-launch-safety-1 (D-0485): THE PURCHASE IS CLOSED (src/lib/methodologyOffer.ts). Refused FIRST: before the body is read, before any sign-in call, and before any ledger, storage or database call, so nothing is charged, uploaded or deleted (not even an already-bought file). The GET above is not touched: a bought file stays downloadable.
  if (!methodologyPurchaseOpen()) {
    return NextResponse.json({ success: false, purchaseClosed: true, error: METHODOLOGY_PURCHASE_CLOSED_AR }, { status: 403 });
  }
  try {
    const { id: jobId } = await params;
    if (!jobId) {
      return NextResponse.json({ success: false, error: "معرف الطلب مطلوب" }, { status: 400 });
    }
    const confirmation = await req.json().catch(() => null);
    if (confirmation?.confirmed !== true) {
      return NextResponse.json({ success: false, error: "يلزم تأكيد الطلب داخل الصفحة قبل الخصم." }, { status: 400 });
    }
    // ROUND 21: THE CHARGE IS NEVER ABOVE WHAT THE CUSTOMER SAW. The page names the price it showed; a page that shows another one (an old tab that still says ١٠) is refused here, before anything is read or charged.
    if (Number(confirmation?.expectedPoints) !== METHODOLOGY_DEFAULT_POINTS) {
      return NextResponse.json({ success: false, priceChanged: true, required: METHODOLOGY_DEFAULT_POINTS, error: PRICE_CHANGED_AR }, { status: 409 });
    }

    // 1. Authenticate caller strictly via Supabase JWT or session
    const supabase = await createServerSideClient();
    const authHeader = req.headers.get("authorization");
    let user = null;

    if (authHeader?.startsWith("Bearer ")) {
      const bearerJwt = authHeader.substring(7).trim();
      const { data } = await supabase.auth.getUser(bearerJwt);
      user = data?.user;
    } else {
      const { data } = await supabase.auth.getUser();
      user = data?.user;
    }

    if (!user) {
      return NextResponse.json({ success: false, error: "غير مصرح. يرجى تسجيل الدخول أولاً." }, { status: 401 });
    }
    // A SUSPENDED ACCOUNT (DT-20261118-06 phase 1C, Gate 1 P1-1): the methodology purchase spends points, so the ban is asked of the sign-in service before anything is charged
    { const blocked = await suspensionBlock(() => createAdminClient(), user as { id: string; banned_until?: string | null }); if (blocked) return blocked; }

    const verifiedUserId = user.id;
    const adminClient = createAdminClient();

    // 2. Fetch Job Document & verify ownership
    const { data: jobDoc, error: jobErr } = await adminClient
      .from("jobs")
      .select("*")
      .eq("id", jobId)
      .single();

    if (jobErr || !jobDoc) {
      return NextResponse.json({ success: false, error: "الطلب غير موجود." }, { status: 404 });
    }

    const isAdmin = user.app_metadata?.role === "admin";
    if (jobDoc.user_id !== verifiedUserId && !isAdmin) {
      return NextResponse.json({ success: false, error: "غير مصرح بالوصول لهذا الطلب." }, { status: 403 });
    }
    if (!["done", "completed"].includes(String(jobDoc.status).toLowerCase())) {
      return NextResponse.json({ success: false, error: "ستتاح صياغة المنهجية بعد اكتمال تسليم نتائج الطلب." }, { status: 409 });
    }

    // 3. A delivered COMPILED MISSION writes its methodology from the file it delivered (round 21); every other job keeps the saved-data path below, unchanged.
    const mission = await methodologyMissionOfJob(adminClient, { jobId, userId: jobDoc.user_id });

    // Read the completed dataset and render the add-on before charging. A
    // failed read or generation therefore never changes the customer's balance.
    let rawParsed: any = null;
    let methodologyStatement = "";
    let methodologyPdf: Buffer;
    let groupDataset: Awaited<ReturnType<typeof groupPartDataset>> = { kind: "not_group" };
    const methodologyPath = `${verifiedUserId}/${jobId}/methodology-addon.pdf`;
    const methodologyBucket = adminClient.storage.from("results");

    if (mission) {
      const built = await missionMethodologyPdf(adminClient, mission);
      if (!built.ok) return NextResponse.json({ success: false, error: built.error }, { status: built.status });
      methodologyPdf = built.pdf;
      methodologyStatement = built.statement;
    } else {
      groupDataset = await groupPartDataset(adminClient, jobDoc);
      if (groupDataset.kind === "refuse") return NextResponse.json({ success: false, error: groupDataset.errorAr }, { status: groupDataset.status });
      if (groupDataset.kind === "frozen") {
        try { rawParsed = JSON.parse(groupDataset.text); } catch { return NextResponse.json({ success: false, error: "تعذر العثور على بيانات الطلب المكتملة؛ لم يتم خصم أي نقاط." }, { status: 409 }); }
      }
      try {
        const candidatePaths = [
          `${verifiedUserId}/${jobId}/data.json`,
          `${jobDoc.user_id}/${jobId}/data.json`,
          `${jobId}/data.json`,
          `json_${jobId}`,
        ];

        for (const bucketName of groupDataset.kind === "frozen" ? [] : ["results", "partials"]) {
          if (rawParsed) break;
          const bucket = adminClient.storage?.from?.(bucketName);
          if (!bucket || typeof bucket.download !== "function") continue;
          for (const path of candidatePaths) {
            const { data: blob, error: dlErr } = await bucket.download(path);
            if (!dlErr && blob) {
              rawParsed = JSON.parse(await blob.text());
              break;
            }
          }
        }
      } catch {
        // Fallback
      }

      // A saved result of the removed Facebook topic report has no methodology file to write: refused here, BEFORE anything is built, saved or charged.
      if (isRemovedReportPayload(rawParsed)) return NextResponse.json({ success: false, error: REMOVED_REPORT_NO_CHARGE_ERROR_AR }, { status: REMOVED_REPORT_STATUS });

      const reportPayload = rawParsed && typeof rawParsed === "object"
        ? {
            ...rawParsed,
            metadata: {
              ...(rawParsed.metadata || {}),
              collectedAt: rawParsed.metadata?.collectedAt || jobDoc.finished_at || jobDoc.created_at,
              methodology: generateMethodologyText(rawParsed),
            },
          }
        : {
            metadata: { collectedAt: jobDoc.finished_at || jobDoc.created_at },
            rows: [],
          };
      methodologyStatement = generateMethodologyText(reportPayload);

      if (!rawParsed || !Array.isArray(rawParsed.rows) || rawParsed.rows.length === 0) {
        return NextResponse.json({ success: false, error: "تعذر العثور على بيانات الطلب المكتملة؛ لم يتم خصم أي نقاط." }, { status: 409 });
      }

      try {
        methodologyPdf = await generatePdfReport({
          ...reportPayload,
          metadata: { ...(reportPayload.metadata || {}), methodology: methodologyStatement },
        });
      } catch {
        return NextResponse.json({ success: false, error: "تعذر تجهيز ملف المنهجية؛ لم يتم خصم أي نقاط." }, { status: 503 });
      }
    }

    // 4. D-0496 (charge-without-PDF): THE CUSTOMER IS CHARGED ONLY FOR A FILE THAT IS STORED, READABLE AND SIGNED IN THIS SAME ANSWER.
    // Order: purchase lookup (read only) → a stored, read-back PDF → its signed link → the charge. Nothing after the charge can fail
    // the answer, and no failure path removes the stored file (a concurrent request may already have bought it; an unbought file
    // is never served: the GET refuses without the ledger row). Every failure before the charge therefore charges nothing, and a
    // charge whose answer was lost is read back from the ledger so a charged customer always gets the file.
    const downloadName = methodologyDownloadName(jobId, mission);
    const methChgId = `chg_meth_${jobId}`;
    const { data: existingMeth, error: existingErr } = await adminClient
      .from("credit_ledger")
      .select("id")
      .eq("id", methChgId)
      .maybeSingle();
    if (existingErr) {
      return NextResponse.json({ success: false, error: "تعذر التحقق من عملية الشراء؛ لم يتم خصم أي نقاط." }, { status: 503 });
    }

    // A buyer's stored file is kept as it is when it still reads back as a PDF; a missing or broken one is rebuilt (no second charge).
    const keptFile = existingMeth ? await storedPdfReadable(methodologyBucket, methodologyPath) : false;
    if (!keptFile) {
      const { error: saveError } = await methodologyBucket.upload(
        methodologyPath,
        methodologyPdf,
        { contentType: "application/pdf", upsert: true },
      );
      if (saveError || !(await storedPdfReadable(methodologyBucket, methodologyPath, methodologyPdf))) {
        return NextResponse.json({ success: false, error: "تعذر تجهيز ملف المنهجية؛ لم يتم خصم أي نقاط." }, { status: 503 });
      }
    }
    const { data: methodologySigned, error: signError } = await methodologyBucket.createSignedUrl(methodologyPath, 60 * 60 * 24 * 90, {
      download: downloadName,
    });
    if (signError || !methodologySigned?.signedUrl) {
      return NextResponse.json({ success: false, error: "تعذر تجهيز رابط تحميل المنهجية؛ لم يتم خصم أي نقاط." }, { status: 503 });
    }

    let chargedPoints = 0;
    let currentBalance = 0;
    if (!existingMeth) {
      let purchaseRes: any = null;
      let purchaseErr: unknown = null;
      try {
        ({ data: purchaseRes, error: purchaseErr } = await adminClient.rpc("purchase_methodology_atomic", {
          p_user_id: verifiedUserId,
          p_job_id: jobId,
          p_amount: METHODOLOGY_DEFAULT_POINTS,
          p_note: `شراء صياغة المنهجية الأكاديمية للطلب ${jobId}`,
        }));
      } catch (rpcThrow) {
        purchaseErr = rpcThrow ?? new Error("purchase_methodology_atomic threw");
      }
      if (!purchaseErr && purchaseRes?.success) {
        chargedPoints = Number(purchaseRes.charged ?? METHODOLOGY_DEFAULT_POINTS);
        currentBalance = Number(purchaseRes.balance ?? 0);
      } else if (!purchaseErr && purchaseRes?.error === "insufficient_balance") {
        return NextResponse.json({ success: false, insufficient_balance: true, balance: purchaseRes.balance ?? 0, required: METHODOLOGY_DEFAULT_POINTS, error: "رصيد النقاط غير كافٍ؛ لم يتم الخصم." }, { status: 402 });
      } else {
        // D-0497 (G1 r2 P0 4): the zero-charge answer is given ONLY when the outcome is PROVEN: the function's own refusal
        // (an answer with success=false) or a database error that rolled the transaction back. A timeout, a network error, a
        // throw or an empty answer is AMBIGUOUS: the charge may still commit after a ledger read that sees no row yet, so a
        // visible row is a purchase and anything else is «unconfirmed» (the file is kept; the GET serves it once the row lands).
        const settled = await methodologyChargeRow(adminClient, methChgId);
        if (settled.state !== "charged") {
          if (purchaseOutcomeProvenNotCharged(purchaseRes, purchaseErr)) {
            return NextResponse.json({ success: false, error: "تعذر إتمام طلب صياغة المنهجية؛ لم يتم خصم أي نقاط." }, { status: 503 });
          }
          return NextResponse.json({ success: false, purchaseUnconfirmed: true, error: METHODOLOGY_PURCHASE_UNCONFIRMED_AR }, { status: 503 });
        }
        chargedPoints = Math.abs(settled.delta);
        currentBalance = await ledgerBalance(adminClient, verifiedUserId);
      }
    } else {
      currentBalance = await ledgerBalance(adminClient, verifiedUserId);
    }

    return NextResponse.json({
      success: true,
      jobId,
      chargedPoints,
      remainingBalance: currentBalance,
      methodologyText: methodologyStatement,
      downloadPath: methodologyPath,
      downloadUrl: methodologySigned.signedUrl,
      downloadName,
    });
  } catch (err: any) {
    console.error("Error in /api/jobs/[id]/methodology:", err);
    return NextResponse.json(
      { success: false, error: "تعذر إعداد التوثيق المنهجي حالياً. يرجى المحاولة لاحقاً." },
      { status: 500 }
    );
  }
}

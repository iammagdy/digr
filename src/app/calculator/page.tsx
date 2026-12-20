import Link from "next/link";
import Calculator from "@/components/calculator/Calculator";
import { JsonLd, absUrl, breadcrumbs } from "@/components/seo/JsonLd";

/** THE CALCULATOR PAGE: sync shell with title and <Calculator />. */
export default function PublicCalculatorPage() {
  return (
    <main dir="rtl" lang="ar" data-screen-label="Calculator" className="min-h-full bg-bg px-5 py-10 font-sans text-ink min-[760px]:py-12">
      <div className="mx-auto flex max-w-[820px] flex-col gap-6">
        <header className="flex flex-wrap items-end justify-between gap-4 border-b border-ln pb-5">
          <div className="flex min-w-0 flex-col gap-2">
            <h1 className="m-0 font-display text-[34px] font-medium leading-[1.2] text-ink">حاسبة التكلفة</h1>
            <p className="m-0 text-[15px] font-light leading-[2] text-ink2">
              الحاسبة لها وضعان: «معايا كام؟» فتكتب مبلغًا بالجنيه وتشوف كم نتيجة يشتريه لكل نوع بيانات، و«عايز كام؟» فتختر النوع والعدد وتشوف النقاط والجنيه.
            </p>
            <p className="m-0 text-sm font-light leading-[1.9] text-mut">
              — الأرقام محسوبة بنفس معادلة السعر على طلبات حقيقية، والسعر النهائي لطلبك يظهر في الخطة قبل الموافقة، وتدفع فقط مقابل ما وصلك.
            </p>
            <p className="m-0 text-sm font-light leading-[1.9] text-mut">
              — راجع صفحة <Link href="/pricing" className="text-ink underline">الأسعار</Link> و<Link href="/help" className="text-ink underline">مركز المساعدة</Link> لو محتاج تفسيرًا للسعر.
            </p>
          </div>
        </header>

        <Calculator />
      </div>
      <JsonLd
        nodes={[
          breadcrumbs([
            ["الرئيسية", "/"],
            ["حاسبة التكلفة", "/calculator"],
          ]),
          { "@type": "WebPage", name: "حاسبة التكلفة", url: absUrl("/calculator") },
        ]}
      />
    </main>
  );
}

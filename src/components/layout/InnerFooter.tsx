import Link from "next/link";

export function InnerFooter() {
  return (
    <footer className="mt-auto border-t border-ln bg-sf px-5 py-8 text-ink2">
      <div className="mx-auto flex max-w-[1000px] flex-col items-center justify-between gap-4 text-center sm:flex-row sm:text-start">
        <div className="flex flex-wrap items-center justify-center gap-x-6 gap-y-0 text-[13px] text-mut sm:justify-start sm:gap-y-2">
          <Link href="/" className="inline-flex min-h-11 min-w-11 items-center justify-center text-ink2 transition-colors hover:text-ink sm:min-h-0 sm:min-w-0 sm:justify-start">الرئيسية</Link>
          <Link href="/services" className="inline-flex min-h-11 min-w-11 items-center justify-center text-ink2 transition-colors hover:text-ink sm:min-h-0 sm:min-w-0 sm:justify-start">خدماتنا</Link>
          <Link href="/for/marketing-agencies" className="inline-flex min-h-11 min-w-11 items-center justify-center text-ink2 transition-colors hover:text-ink sm:min-h-0 sm:min-w-0 sm:justify-start">لمن نخدم</Link>
          <Link href="/for/researchers" className="inline-flex min-h-11 min-w-11 items-center justify-center text-ink2 transition-colors hover:text-ink sm:min-h-0 sm:min-w-0 sm:justify-start">للباحثين</Link>
          <Link href="/for/journalists" className="inline-flex min-h-11 min-w-11 items-center justify-center text-ink2 transition-colors hover:text-ink sm:min-h-0 sm:min-w-0 sm:justify-start">للصحفيين</Link>
          <Link href="/for/sales-teams" className="inline-flex min-h-11 min-w-11 items-center justify-center text-ink2 transition-colors hover:text-ink sm:min-h-0 sm:min-w-0 sm:justify-start">لفرق المبيعات</Link>
          <Link href="/pricing" className="inline-flex min-h-11 min-w-11 items-center justify-center text-ink2 transition-colors hover:text-ink sm:min-h-0 sm:min-w-0 sm:justify-start">الأسعار</Link>
          <Link href="/calculator" className="inline-flex min-h-11 min-w-11 items-center justify-center text-ink2 transition-colors hover:text-ink sm:min-h-0 sm:min-w-0 sm:justify-start">احسب طلبك</Link>
          <Link href="/help" className="inline-flex min-h-11 min-w-11 items-center justify-center text-ink2 transition-colors hover:text-ink sm:min-h-0 sm:min-w-0 sm:justify-start">مركز المساعدة</Link>
          <Link href="/contact" className="inline-flex min-h-11 min-w-11 items-center justify-center text-ink2 transition-colors hover:text-ink sm:min-h-0 sm:min-w-0 sm:justify-start">اتصل بنا</Link>
          <Link href="/legal/terms" className="inline-flex min-h-11 min-w-11 items-center justify-center text-ink2 transition-colors hover:text-ink sm:min-h-0 sm:min-w-0 sm:justify-start">الشروط والأحكام</Link>
          <Link href="/legal/privacy" className="inline-flex min-h-11 min-w-11 items-center justify-center text-ink2 transition-colors hover:text-ink sm:min-h-0 sm:min-w-0 sm:justify-start">سياسة الخصوصية</Link>
          <Link href="/legal/refunds" className="inline-flex min-h-11 min-w-11 items-center justify-center text-ink2 transition-colors hover:text-ink sm:min-h-0 sm:min-w-0 sm:justify-start">سياسة الرصيد</Link>
          <Link href="/legal/acceptable-use" className="inline-flex min-h-11 min-w-11 items-center justify-center text-ink2 transition-colors hover:text-ink sm:min-h-0 sm:min-w-0 sm:justify-start">الاستخدام المقبول</Link>
          <Link href="/legal/cookies" className="inline-flex min-h-11 min-w-11 items-center justify-center text-ink2 transition-colors hover:text-ink sm:min-h-0 sm:min-w-0 sm:justify-start">ملفات تعريف الارتباط</Link>
        </div>
        <p className="m-0 text-[12px] text-mut dir-rtl">
          ديجر © ٢٠٢٦ · مصادر متاحة فقط
        </p>
      </div>
    </footer>
  );
}

export default InnerFooter;

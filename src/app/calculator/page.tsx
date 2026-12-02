import Calculator from "@/components/calculator/Calculator";

/** THE CALCULATOR PAGE: sync shell with title and <Calculator />. */
export default function PublicCalculatorPage() {
  return (
    <main dir="rtl" lang="ar" data-screen-label="Calculator" className="min-h-full bg-bg px-5 py-10 font-sans text-ink min-[760px]:py-12">
      <div className="mx-auto flex max-w-[820px] flex-col gap-6">
        <header className="flex flex-wrap items-end justify-between gap-4 border-b border-ln pb-5">
          <div className="flex min-w-0 flex-col gap-2">
            <h1 className="m-0 font-display text-[34px] font-medium leading-[1.2] text-ink">حاسبة التكلفة</h1>
          </div>
        </header>

        <Calculator />
      </div>
    </main>
  );
}

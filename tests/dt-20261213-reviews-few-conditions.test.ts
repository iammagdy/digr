import { describe, expect, it } from "vitest";
import { checkBodyAnswer, checkItemConditions, trustedBodyPath, type StepTypedFields } from "../agent/src/llmPlanner/itemConditions";

/** DT-20261213-reviews-few PR-2 §3.4-A: the pure trust decision. Anything that is not proven is null (today's path). */
const W = "هاتلي التقييمات المكتوبة عن الخدمة فقط في مطعم ماما نورة";
const W2 = "هاتلي آخر تقييمات مطعم ماما نورة بالرياض على جوجل ماب";
const none: StepTypedFields = { order: false, count: false, period: false, language: false };
const sp = (quote: string, role: string) => ({ quote, role });
const fullW = [sp("هاتلي", "filler"), sp("التقييمات", "item_kind"), sp("المكتوبة", "text_only"), sp("عن الخدمة", "about"), sp("فقط", "filler"), sp("في", "filler"), sp("مطعم ماما نورة", "thing")];
const T = (asked: boolean, quote = "") => ({ asked, quote });
const A = (value: string, quote: string) => ({ value, quote });
const why = (r: ReturnType<typeof checkItemConditions>) => (r.ok ? "ok" : r.why);

describe("checkItemConditions", () => {
  it("C1 all empty → uncovered", () => expect(why(checkItemConditions({ spans: [], about: [], text_only: T(false) }, [W], none))).toBe("uncovered"));
  it("C2 about value outside its quote → null", () => {
    const r = checkItemConditions({ spans: fullW, about: [A("السعر", "عن الخدمة")], text_only: T(true, "المكتوبة") }, [W], none);
    expect(["about_quote_not_an_about_span", "about_value_not_in_its_quote"]).toContain(why(r));
  });
  it("C3 a word left out of the spans → uncovered", () => expect(why(checkItemConditions({ spans: fullW.filter((s) => s.quote !== "المكتوبة"), about: [A("الخدمة", "عن الخدمة")], text_only: T(false) }, [W], none))).toBe("uncovered"));
  it("C4 text word as filler but asked:true → contradiction", () => expect(why(checkItemConditions({ spans: fullW.map((s) => (s.quote === "المكتوبة" ? sp("المكتوبة", "filler") : s)), about: [A("الخدمة", "عن الخدمة")], text_only: T(true, "المكتوبة") }, [W], none))).toBe("text_only_contradiction"));
  it("C5 a text_only span but asked:false → null", () => expect(checkItemConditions({ spans: fullW, about: [A("الخدمة", "عن الخدمة")], text_only: T(false) }, [W], none).ok).toBe(false));
  it("C6 an about span with no about value", () => expect(why(checkItemConditions({ spans: fullW, about: [], text_only: T(true, "المكتوبة") }, [W], none))).toBe("about_span_without_value"));
  it("C7 role other / an unknown role → null", () => {
    expect(checkItemConditions({ spans: fullW.map((s) => (s.quote === "فقط" ? sp("فقط", "other") : s)), about: [A("الخدمة", "عن الخدمة")], text_only: T(true, "المكتوبة") }, [W], none).ok).toBe(false);
    expect(checkItemConditions({ spans: fullW.map((s) => (s.quote === "فقط" ? sp("فقط", "zzz") : s)), about: [A("الخدمة", "عن الخدمة")], text_only: T(true, "المكتوبة") }, [W], none).ok).toBe(false);
  });
  it("C8 a quote that is not in the words → null", () => expect(why(checkItemConditions({ spans: [...fullW.filter((s) => s.role !== "about"), sp("عن الأسعار", "about")], about: [A("الأسعار", "عن الأسعار")], text_only: T(true, "المكتوبة") }, [W], none))).toBe("quote_not_in_words"));
  it("C9 an order span when the step has no order → null", () => expect(why(checkItemConditions({ spans: [sp("هاتلي", "filler"), sp("آخر", "order"), sp("تقييمات", "item_kind"), sp("مطعم ماما نورة", "thing"), sp("بالرياض", "place"), sp("على", "filler"), sp("جوجل ماب", "platform")], about: [], text_only: T(false) }, [W2], none))).toBe("order_not_typed"));
  const full2 = [sp("هاتلي", "filler"), sp("آخر", "order"), sp("تقييمات", "item_kind"), sp("مطعم ماما نورة", "thing"), sp("بالرياض", "place"), sp("على", "filler"), sp("جوجل ماب", "platform")];
  it("C10 plain words, order typed → ok with no conditions", () => {
    const r = checkItemConditions({ spans: full2, about: [], text_only: T(false) }, [W2], { ...none, order: true });
    expect(r).toEqual({ ok: true, value: { about: [], textOnly: false } });
  });
  it("C11 subject and written-only → ok", () => {
    const r = checkItemConditions({ spans: fullW, about: [A("الخدمة", "عن الخدمة")], text_only: T(true, "المكتوبة") }, [W], none);
    expect(r).toEqual({ ok: true, value: { about: ["الخدمة"], textOnly: true } });
  });
  it("C12 a repeated word needs a span per occurrence", () => {
    const said = `${W} الخدمة الخدمة`;
    const two = [...fullW, sp("الخدمة", "filler"), sp("الخدمة", "filler")];
    expect(checkItemConditions({ spans: two, about: [A("الخدمة", "عن الخدمة")], text_only: T(true, "المكتوبة") }, [said], none).ok).toBe(true);
    expect(why(checkItemConditions({ spans: [...fullW, sp("الخدمة", "filler")], about: [A("الخدمة", "عن الخدمة")], text_only: T(true, "المكتوبة") }, [said], none))).toBe("uncovered");
  });
  it("C13 an earlier button answer that no span covers → null", () => expect(checkItemConditions({ spans: full2, about: [], text_only: T(false) }, [W2, "سلّمني الموجود"], { ...none, order: true }).ok).toBe(false));
});

describe("checkBodyAnswer (B2)", () => {
  const rows = ["الخدمة ممتازة", "المكان نظيف"];
  it("true + a real quote → proven", () => expect(checkBodyAnswer({ author_written: true, quote: "المكان نظيف" }, rows)).toBe(true));
  it("false, null, a quote not in the sample, or a blank quote → not proven", () => {
    expect(checkBodyAnswer({ author_written: false, quote: "المكان نظيف" }, rows)).toBe(false);
    expect(checkBodyAnswer(null, rows)).toBe(false);
    expect(checkBodyAnswer({ author_written: true, quote: "رد صاحب المكان" }, rows)).toBe(false);
    expect(checkBodyAnswer({ author_written: true, quote: "  " }, rows)).toBe(false);
  });
});

describe("F3: authorship proof comes only from the trusted schema (a model flag is never proof)", () => {
  it("a string field documented at the body key is trusted", () => {
    expect(trustedBodyPath({ text: { type: "string" }, ownerResponse: { type: "string" } })).toEqual(["text"]);
  });
  it("no documented body key, a non-string one, or no schema at all: not trusted", () => {
    expect(trustedBodyPath({ ownerResponse: { type: "string" } })).toBeNull();
    expect(trustedBodyPath({ text: { type: "number" } })).toBeNull();
    expect(trustedBodyPath({})).toBeNull();
    expect(trustedBodyPath(null)).toBeNull();
    expect(trustedBodyPath(undefined)).toBeNull();
  });
});

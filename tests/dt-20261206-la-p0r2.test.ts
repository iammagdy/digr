import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { cardParityIssues, sealCardParity } from "../src/lib/agentMission/cardParity";
import { conditionLayoutOf } from "../src/lib/agentMission/conditionLayout";
import { applyPlanEdits } from "../src/lib/agentMission/planEdit";
import { priceMissionByCode } from "../src/lib/agentMission/price";
import { assumptionLinesOf, customerPlanView, stagePriceInputs, type PricedPlan } from "../src/lib/agentMission/plan";
import type { StageFilter } from "../src/lib/agentMission/filters";
import type { StageConstraint } from "../src/lib/agentMission/stageConstraints";

/**
 * D-0506 (PR #790 G2 r1), Lead Architect's P0-3 and P0-4. Synthetic plans only.
 * P0-3: an unscoped condition line is a promise about EVERY delivered stage; it is allowed only when every delivered stage has the same kind, full, not waived, same value.
 * P0-4: an understood step with no stage is accepted only when its exact key has an unavailable-step entry the public card shows.
 */
const NOW = Date.parse("2026-12-06T12:00:00Z");
const REPLIES_LINE = "دون الردود.";
const KEYS = ["id", "text", "is_reply", "lang", "created_at"];

const stage = (key: string, parent: string | null, filters: StageFilter[], unit: string): any => ({
  key, parent_key: parent, title_ar: unit, unit_noun_ar: unit, endpoint_id: "synthetic.items", planned_rows: 10, expected_rows: 10,
  measured_cost_per_row_usd: 0.01, deliver: true, yield_share: 1, review_share: 0,
  columns: [{ key: "text", title_ar: "النص" }, { key: "is_reply", title_ar: "رد" }, { key: "created_at", title_ar: "تاريخ النشر" }],
  sample_rows: [], filters, engine: { endpoint_id: "synthetic.items", params: { q: key }, map_code: `m_${key}`, mapped_keys: KEYS, alternatives: [] },
});
const REPLY_FULL: StageFilter = { kind: "exclude_replies", field: "is_reply", level: "full" };
const C_REPLY: StageConstraint = { kind: "exclude_replies", value: true, level: "full", recipes: 1 };
const step = (key: string, extra: Record<string, unknown> = {}) => ({ key, platform: "x", capability: "search", source: null, topic: "", period: null, terms: [], language: null, country: null, exclude: [], ...extra });

const plan = (stages: any[], constraints: Record<string, StageConstraint[]>, steps: any[], extra: Record<string, unknown> = {}): PricedPlan =>
  ({
    summary_ar: "خطة.", notes_ar: [], stages, price: priceMissionByCode(stagePriceInputs(stages)),
    compiled: { by: "compiler", platform: "x", platform_ar: "إكس", promises: {}, conditions: { named: false, topic: false, period: false, language: false, country: false, replies: false, reposts: false }, constraints, llm: { understanding_ar: "—", request_parts_ar: [], steps } },
    ...extra,
  }) as unknown as PricedPlan;

/** posts (root) + comments (child), both delivered */
const tree = (postsF: StageFilter[], commentsF: StageFilter[], postsC: StageConstraint[], commentsC: StageConstraint[]) =>
  plan([stage("posts", null, postsF, "منشورات"), stage("comments", "posts", commentsF, "تعليقات")], { posts: postsC, comments: commentsC }, [step("posts", { exclude: postsC.some((c) => c.kind === "exclude_replies") ? ["replies"] : [] }), step("comments", { exclude: commentsC.some((c) => c.kind === "exclude_replies" && !c.waived) ? ["replies"] : [] })]);

const card = (p: PricedPlan) => ({ lines: assumptionLinesOf(p), notes: p.notes_ar ?? [], view: customerPlanView(p, { now: NOW }) });
const scopedOf = (notes: string[]) => notes.filter((l) => l.includes("نستبعد ما لا يطابق"));

describe("D-0506 P0-3: one structured layout; a shared line only when every delivered stage has the same full kind and value", () => {
  it("full/absent: posts exclude replies, comments do not → no unscoped «دون الردود.», one scoped line naming the posts stage", () => {
    const { plan: sealed, issues } = sealCardParity(tree([REPLY_FULL], [], [C_REPLY], []));
    expect(issues).toEqual([]);
    const c = card(sealed);
    expect(c.lines).not.toContain(REPLIES_LINE);
    // the public card (the editor's per-stage switch keeps its own label inside that stage's block)
    const { edit: _editor, ...publicCard } = c.view as Record<string, unknown>;
    expect(JSON.stringify(publicCard)).not.toContain(REPLIES_LINE);
    const scoped = scopedOf(c.notes);
    expect(scoped).toHaveLength(1);
    expect(scoped[0]).toContain("منشورات");
    expect(scoped[0]).not.toContain("تعليقات");
  });

  it("full/waived: the comments switched it off → scoped, not shared", () => {
    const { plan: sealed, issues } = sealCardParity(tree([REPLY_FULL], [{ ...REPLY_FULL, enabled: false }], [C_REPLY], [{ ...C_REPLY, waived: true }]));
    expect(issues).toEqual([]);
    expect(card(sealed).lines).not.toContain(REPLIES_LINE);
    expect(scopedOf(card(sealed).notes)).toHaveLength(1);
    // the waiver itself decides: a waived constraint is never full, even while its filter object still reads «on»
    const stillOn = sealCardParity(tree([REPLY_FULL], [REPLY_FULL], [C_REPLY], [{ ...C_REPLY, waived: true }])).plan;
    expect(card(stillOn).lines).not.toContain(REPLIES_LINE);
    expect(conditionLayoutOf(stillOn)!.shared).toEqual([]);
  });

  it("full/full with DIFFERENT values → one scoped line per stage, each with its own bound value; no unscoped period line", () => {
    const pA: StageFilter = { kind: "period", field: "created_at", from: "2026-11-29", to: "2026-12-06", level: "full" };
    const pB: StageFilter = { kind: "period", field: "created_at", from: "2026-12-01", to: "2026-12-06", level: "full" };
    const p = tree([pA], [pB], [{ kind: "period", value: { from: "2026-11-29", to: "2026-12-06" }, level: "full", recipes: 1 }], [{ kind: "period", value: { from: "2026-12-01", to: "2026-12-06" }, level: "full", recipes: 1 }]);
    const { plan: sealed, issues } = sealCardParity(p);
    expect(issues).toEqual([]);
    const lines = card(sealed).lines;
    expect(lines.some((l) => l.includes("٢٠٢٦-١١-٢٩") || l.includes("٢٠٢٦-١٢-٠١"))).toBe(false);
    const scoped = scopedOf(card(sealed).notes);
    expect(scoped).toHaveLength(2);
    expect(scoped.find((l) => l.includes("منشورات"))).toContain("٢٠٢٦-١١-٢٩");
    expect(scoped.find((l) => l.includes("تعليقات"))).toContain("٢٠٢٦-١٢-٠١");
  });

  it("full/full with the SAME value → one shared unscoped line, no scoped line", () => {
    const { plan: sealed, issues } = sealCardParity(tree([REPLY_FULL], [REPLY_FULL], [C_REPLY], [C_REPLY]));
    expect(issues).toEqual([]);
    expect(card(sealed).lines).toContain(REPLIES_LINE);
    expect(scopedOf(card(sealed).notes)).toEqual([]);
    expect(conditionLayoutOf(sealed)!.shared.map((e) => e.kind)).toEqual(["exclude_replies"]);
  });

  it("two root stages with different languages → scoped lines name «العربية» and «الإنجليزية»", () => {
    const ar: StageFilter = { kind: "language", field: "lang", lang: "ar", level: "full" };
    const en: StageFilter = { kind: "language", field: "lang", lang: "en", level: "full", require_tag: true };
    const p = plan([stage("a", null, [ar], "منشورات"), stage("b", null, [en], "مقالات")], { a: [{ kind: "language", value: "ar", level: "full", recipes: 1 }], b: [{ kind: "language", value: "en", level: "full", recipes: 1 }] }, [step("a", { language: "ar" }), step("b", { language: "en" })]);
    const { plan: sealed, issues } = sealCardParity(p);
    expect(issues).toEqual([]);
    expect(card(sealed).lines.filter((l) => l.startsWith("باللغة"))).toEqual([]);
    const scoped = scopedOf(card(sealed).notes);
    expect(scoped.find((l) => l.includes("منشورات"))).toContain("العربية");
    expect(scoped.find((l) => l.includes("مقالات"))).toContain("الإنجليزية");
  });

  it("a requested but unproved constraint keeps its gap line (none on comments, full on posts)", () => {
    const { plan: sealed, issues } = sealCardParity(tree([REPLY_FULL], [], [C_REPLY], [{ ...C_REPLY, level: "none" }]));
    expect(issues).toEqual([]);
    expect(card(sealed).lines).not.toContain(REPLIES_LINE);
    expect(sealed.notes_ar!.some((l) => l.includes("تعليقات") && !l.includes("نستبعد ما لا يطابق"))).toBe(true);
  });

  it("ready-card edit path: shared → toggle the comments off → scoped (old shared gone); toggle back on → shared again and the scoped line leaves", () => {
    const start = sealCardParity(tree([REPLY_FULL], [REPLY_FULL], [C_REPLY], [C_REPLY])).plan;
    const off = applyPlanEdits(start, { stages: [{ key: "comments", filters: [{ kind: "exclude_replies", enabled: false }] }] }, { now: NOW });
    expect(off.ok).toBe(true);
    if (!off.ok) return;
    const offSealed = sealCardParity(off.plan);
    expect(offSealed.issues).toEqual([]);
    expect(card(offSealed.plan).lines).not.toContain(REPLIES_LINE);
    expect(scopedOf(card(offSealed.plan).notes)).toHaveLength(1);
    const on = applyPlanEdits(offSealed.plan, { stages: [{ key: "comments", filters: [{ kind: "exclude_replies", enabled: true }] }] }, { now: NOW });
    expect(on.ok).toBe(true);
    if (!on.ok) return;
    const onSealed = sealCardParity(on.plan);
    expect(onSealed.issues).toEqual([]);
    expect(card(onSealed.plan).lines).toContain(REPLIES_LINE);
    expect(scopedOf(card(onSealed.plan).notes)).toEqual([]);
  });

  it("validator: a stale scoped line left on the card is an issue", () => {
    const sealed = sealCardParity(tree([REPLY_FULL], [], [C_REPLY], [])).plan;
    const shared = sealCardParity(tree([REPLY_FULL], [REPLY_FULL], [C_REPLY], [C_REPLY])).plan;
    const stale = { ...shared, notes_ar: [...(shared.notes_ar ?? []), ...scopedOf(sealed.notes_ar ?? [])] } as PricedPlan;
    expect(cardParityIssues(stale)).toContain("stale_scoped_enforced_line");
  });

  it("control: a plan without compiled.llm keeps today's unscoped line", () => {
    const p = { ...tree([REPLY_FULL], [], [C_REPLY], []), compiled: { by: "compiler" } } as unknown as PricedPlan;
    expect(assumptionLinesOf(p)).toContain(REPLIES_LINE);
  });
});

describe("D-0506 P0-4: a disclosed unavailable step does not reject its valid sibling", () => {
  const posts = () => [stage("posts", null, [], "منشورات")];
  const steps = [step("posts"), step("comments", { exclude: ["replies"] })];
  const unserved = (key?: string) => ({ unserved_steps: [{ ...(key ? { key } : {}), what_ar: "تعليقات المنشورات", reason_ar: "لا توجد لدينا أداة متاحة لهذه الخطوة الآن، فلن تُضاف ولن تُحسب في السعر." }] });

  it("must-pass: a valid parent plus an unavailable filtered child (typed key, shown on the card) publishes a partial card", () => {
    const p = plan(posts(), { posts: [] }, steps, unserved("comments"));
    const { plan: sealed, issues } = sealCardParity(p);
    expect(issues).toEqual([]);
    expect(customerPlanView(sealed, { now: NOW }).unserved_ar).toHaveLength(1);
  });

  it("control: the child disappears with no declared reason → fails closed (unserved)", () => {
    expect(sealCardParity(plan(posts(), { posts: [] }, steps)).issues).toContain("missing_constraint:comments:exclude_replies");
  });

  it("control: an unavailable entry without the exact key (untyped, or another key) does not excuse it", () => {
    expect(sealCardParity(plan(posts(), { posts: [] }, steps, unserved())).issues).toContain("missing_constraint:comments:exclude_replies");
    expect(sealCardParity(plan(posts(), { posts: [] }, steps, unserved("posts_x"))).issues).toContain("missing_constraint:comments:exclude_replies");
  });

  it("control: a BUILT stage is still checked even when an entry names its key", () => {
    const p = plan([...posts(), stage("comments", "posts", [], "تعليقات")], { posts: [] }, steps, unserved("comments"));
    expect(sealCardParity(p).issues).toContain("missing_constraint:comments:exclude_replies");
  });

  it("the planner writes the typed stage key on every unavailable step it records", () => {
    const src = readFileSync("agent/src/llmPlanner/planner.ts", "utf8");
    const pushes = src.match(/unserved\.push\(\{[^}]*\}/g) ?? [];
    expect(pushes.length).toBeGreaterThanOrEqual(5);
    for (const p of pushes) expect(p).toContain("key: step.key");
  });
});

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { ItemStore } from "../agent/src/items/itemStore";
import { ingestRows } from "../agent/src/items/ingest";
import { createMemoryStore, newMission } from "../agent/src/memoryStore";
import { sealCardParity } from "../src/lib/agentMission/cardParity";
import { runnableRecipesOf } from "../src/lib/agentMission/enforcement";
import { filterVerdict } from "../src/lib/agentMission/filters";
import { COPY, applyGapNotes, gapLinesAr } from "../src/lib/agentMission/gapLines";
import { customerPlanView, type PricedPlan, type PricedStage } from "../src/lib/agentMission/plan";
import { applyPlanEdits } from "../src/lib/agentMission/planEdit";
import { compileStageConstraints } from "../src/lib/agentMission/stageConstraints";

// Step 3 fixture: sanitized from live-plan.json (sample_rows stripped; x_is_reply column title_ar edited to «هل هو رد» per HoCR MP1).
const FIXTURE_PATH = resolve(__dirname, "fixtures/dt-20261207-place-filter-bind/live-plan.json");
const STORED_PLAN = JSON.parse(readFileSync(FIXTURE_PATH, "utf8")) as PricedPlan;
const NOW = Date.parse("2026-12-07T02:00:00Z");

type EngineWithMapped = NonNullable<PricedStage["engine"]> & {
  mapped_keys?: string[];
  alternatives?: Array<{ mapped_keys?: string[] }>;
};

function compileFromFixture(mutateStage?: (stage: PricedStage) => void) {
  const plan = structuredClone(STORED_PLAN);
  const stage = plan.stages[0];
  if (mutateStage) mutateStage(stage);
  const recipes = runnableRecipesOf(stage);
  const step0 = plan.compiled!.llm!.steps[0];
  const ask = {
    period: step0.period ? { from: step0.period.from, to: step0.period.to } : null,
    language: (step0.language ?? null) as "ar" | "en" | "other" | null,
    country: step0.country ?? null,
    exclude: (step0.exclude ?? []) as ("replies" | "reposts")[],
  };
  const shape = {
    columns: stage.columns,
    textColumns: stage.relevance?.text_columns ?? ["text"],
    isChild: false,
    unitAr: "بوستات",
  };
  const engine = stage.engine as EngineWithMapped;
  const cc = compileStageConstraints(ask, recipes, shape, engine.mapped_keys ?? []);

  const oldGapLines = new Set(
    gapLinesAr([
      { cls: "replies", reason: "not_enforced", level: "partial" },
      { cls: "country", reason: "no_field", level: "none" },
    ]),
  );
  const box = { notes_ar: (plan.notes_ar ?? []).filter((l) => !oldGapLines.has(l)) };
  applyGapNotes(box, cc.gaps);

  const plan2: PricedPlan = {
    ...plan,
    notes_ar: box.notes_ar,
    stages: [{ ...stage, filters: cc.filters }],
    compiled: {
      ...plan.compiled!,
      conditions: {
        ...plan.compiled!.conditions!,
        named: false,
        topic: false,
        period: cc.constraints.some((c) => c.kind === "period" && c.level === "full"),
        language: cc.constraints.some((c) => c.kind === "language" && c.level === "full"),
        country: cc.constraints.some((c) => c.kind === "place" && c.level === "full"),
        replies: cc.constraints.some((c) => c.kind === "exclude_replies" && c.level === "full"),
        reposts: cc.constraints.some((c) => c.kind === "exclude_reposts" && c.level === "full"),
      },
      constraints: { [stage.key]: cc.constraints },
    },
  };
  const sealed = sealCardParity(plan2);
  return { cc, sealed, stage: sealed.plan.stages[0] };
}

function makeSyntheticRows() {
  const rows: Record<string, unknown>[] = [];
  for (let i = 0; i < 100; i += 1) {
    rows.push({
      id: `syn_${i + 1}`,
      text: `منشور تجريبي رقم ${i + 1} عن العقارات`,
      author: `كاتب ${i + 1}`,
      username: `author_${i + 1}`,
      posted_at: "2026-12-04T10:00:00Z",
      link: `https://x.com/u/status/${i + 1}`,
      c_url: `https://x.com/u/status/${i + 1}`,
      likes: 5,
      replies_count: 1,
      shares: 0,
      views: 100,
      language: "ar",
      x_is_reply: i >= 80,
    });
  }
  return rows;
}

describe("DT-20261207-place-filter-bind (PLAN v3, D-0512/D-0513)", () => {
  it("T1: place on model-first path is not carried (level none, no place filter, GAP_NONE_COUNTRY gap)", () => {
    const { cc } = compileFromFixture();
    const placeConstraint = cc.constraints.find((c) => c.kind === "place");
    expect(placeConstraint).toBeDefined();
    expect(placeConstraint?.level).toBe("none");
    expect(cc.filters.some((f) => f.kind === "place")).toBe(false);
    expect(cc.gaps).toContainEqual({ cls: "country", reason: "no_field", level: "none" });
  });

  it("T2: exclude_replies, language, and period are not weakened", () => {
    const { cc } = compileFromFixture();
    const replies = cc.filters.find((f) => f.kind === "exclude_replies");
    const lang = cc.filters.find((f) => f.kind === "language");
    const period = cc.filters.find((f) => f.kind === "period");
    expect(replies).toMatchObject({ kind: "exclude_replies", level: "full", field: "x_is_reply" });
    expect(lang).toMatchObject({ kind: "language", level: "full", field: "language" });
    expect(period).toMatchObject({ kind: "period", level: "full", field: "posted_at" });
  });

  it("T3: ingest on live shape accepts 80 non-replies, 0 filter_place rejections, 20 filter_reply rejections", async () => {
    const { sealed, stage } = compileFromFixture();
    const store = createMemoryStore();
    const m = newMission({ id: "msn_t3_place_bind", user_id: "u-test", status: "executing", plan: sealed.plan });
    store.missions.set(m.id, m);
    const itemStore = await ItemStore.open(store, m.id);
    const ingestStage = { ...stage, relevance: undefined };
    const res = await ingestRows(
      { items: itemStore, plan: sealed.plan, addEvent: async () => undefined },
      ingestStage as unknown as Parameters<typeof ingestRows>[1],
      makeSyntheticRows(),
      { raw: true, now: NOW, targetRows: 100 },
    );
    expect(res.counts.accepted).toBe(80);
    const excluded = [...itemStore.stage(stage.key).items.values()].filter((it) => it.state === "excluded");
    expect(excluded.filter((it) => it.reason === "filter_place")).toHaveLength(0);
    expect(excluded.filter((it) => it.reason === "filter_reply")).toHaveLength(20);
  });

  it("T4: public card shows GAP_NONE_COUNTRY, no «في: مصر.» line, no «مصر» chip, and seal issues []", () => {
    const { sealed } = compileFromFixture();
    expect(sealed.issues).toEqual([]);
    const pub = customerPlanView(sealed.plan);
    expect(pub.notes_ar).toContain(COPY.GAP_NONE_COUNTRY);
    expect(pub.notes_ar?.some((n) => n.includes("في: مصر"))).toBe(false);
    expect(pub.assumptions_ar?.some((n) => n.includes("في: مصر"))).toBe(false);
    expect(pub.request_parts_ar ?? []).not.toContain("مصر");
  });

  it("T5: removing reply flag from mapped keys and columns keeps exclude_replies partial", () => {
    const { cc } = compileFromFixture((s) => {
      s.columns = s.columns.filter((c) => c.key !== "x_is_reply");
      const eng = s.engine as EngineWithMapped;
      eng.mapped_keys = (eng.mapped_keys ?? []).filter((k) => k !== "x_is_reply");
      for (const alt of eng.alternatives ?? []) {
        alt.mapped_keys = (alt.mapped_keys ?? []).filter((k) => k !== "x_is_reply");
      }
    });
    const repliesConstraint = cc.constraints.find((c) => c.kind === "exclude_replies");
    expect(repliesConstraint?.level).toBe("partial");
  });

  it("T6: company / by_source place filtering via filterVerdict is unchanged", () => {
    const ctx = { now: NOW, textKey: "text" };
    expect(
      filterVerdict(
        [{ kind: "place", places: ["EG"], fields: ["website"], by_source: false, level: "full" }],
        { website: "https://acme.com.eg" },
        ctx,
      ),
    ).toBeNull();
    expect(
      filterVerdict(
        [{ kind: "place", places: ["EG"], fields: ["website"], by_source: false, level: "full" }],
        { website: "https://acme.sa" },
        ctx,
      ),
    ).toBe("filter_place");
    expect(
      filterVerdict(
        [{ kind: "place", places: ["EG"], fields: ["country"], by_source: true }],
        { text: "x" },
        ctx,
      ),
    ).toBeNull();
  });

  it("T7a: editing a new card to turn on place filter is refused and card still shows GAP_NONE_COUNTRY", () => {
    const { sealed, stage } = compileFromFixture();
    const res = applyPlanEdits(
      sealed.plan,
      { stages: [{ key: stage.key, filters: [{ kind: "place", enabled: true }] }] },
      { now: NOW },
    );
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.errorAr).toContain("هذا الخيار غير متاح لهذه الخطة.");
    expect(customerPlanView(sealed.plan).notes_ar).toContain(COPY.GAP_NONE_COUNTRY);
  });

  it("T7b: count-only edit on stored 25ad1c83 card strips place filter, sets place constraint none, adds GAP_NONE_COUNTRY, and ingests 80 rows", async () => {
    const stored = structuredClone(STORED_PLAN);
    const stageKey = stored.stages[0].key;
    const res = applyPlanEdits(stored, { count: 90 }, { now: NOW });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.plan.stages[0].planned_rows).toBe(90);
    expect(res.plan.stages[0].filters?.some((f) => f.kind === "place")).toBe(false);
    const placeConstraint = res.plan.compiled?.constraints?.[stageKey]?.find((c) => c.kind === "place");
    expect(placeConstraint?.level).toBe("none");
    expect(res.plan.notes_ar).toContain(COPY.GAP_NONE_COUNTRY);
    expect(sealCardParity(res.plan).issues).toEqual([]);

    const store = createMemoryStore();
    const m = newMission({ id: "msn_t7b_place_bind", user_id: "u-test", status: "executing", plan: res.plan });
    store.missions.set(m.id, m);
    const itemStore = await ItemStore.open(store, m.id);
    const ingestStage = { ...res.plan.stages[0], relevance: undefined };
    const ing = await ingestRows(
      { items: itemStore, plan: res.plan, addEvent: async () => undefined },
      ingestStage as unknown as Parameters<typeof ingestRows>[1],
      makeSyntheticRows(),
      { raw: true, now: NOW, targetRows: 100 },
    );
    // Stored 25ad1c83 plan has exclude_replies: partial, so all 100 rows pass hard filters (0 filter_place; without Step 2, 0 are admitted and 100 are filter_place).
    expect(ing.counts.accepted).toBe(100);
    const excluded = [...itemStore.stage(stageKey).items.values()].filter((it) => it.state === "excluded");
    expect(excluded.filter((it) => it.reason === "filter_place")).toHaveLength(0);
  });

  it("T8: known loss (D-0512) — model-first stage with mapped item country key still gets place level none", () => {
    const { cc } = compileFromFixture((s) => {
      s.columns.push({ key: "country", title_ar: "الدولة" });
      const eng = s.engine as EngineWithMapped;
      eng.mapped_keys = [...(eng.mapped_keys ?? []), "country"];
      for (const alt of eng.alternatives ?? []) {
        alt.mapped_keys = [...(alt.mapped_keys ?? []), "country"];
      }
    });
    const placeConstraint = cc.constraints.find((c) => c.kind === "place");
    expect(placeConstraint?.level).toBe("none");
    expect(cc.filters.some((f) => f.kind === "place")).toBe(false);
  });
});

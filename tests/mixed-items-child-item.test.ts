import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { carriesOtherItems, carriesSeveralItems, itemStepsOf, objectivesOfUnderstanding } from "../agent/src/understoodItems";
import { itemsLeftOut, runPlanning, UNDERSTOOD_ITEMS_PATH, type UnderstoodItem } from "../agent/src/runMission";
import { RECOVERY_CHOICE_PATH } from "../agent/src/companyPeopleRecovery";
import { createFakeDriver } from "../agent/src/fakeDriver";
import { createMemoryStore, newMission } from "../agent/src/memoryStore";
import { paramsSignature } from "../agent/src/gateway";
import { isOwnDataOf } from "../src/lib/agentMission/capabilities/need";
import { unservedStepLineAr, type PricedStage } from "../src/lib/agentMission/plan";
import { loadTregCatalog } from "../src/lib/treg/catalog";
import { fakeRecorder, NOT_ADMIN, USER_ID } from "./helpers/agentHarness";
import { fakeMoneyClient } from "./helpers/agentMoney";
import { COMPANIES } from "./helpers/a1World";
import { COUNTER, NEWS_EP, companiesOnlyPlan, runCase, sample, step } from "./helpers/childItemWorld";

/**
 * DT-20261205-mixed-items child-item fix (D-0550): THE MUST-PASS CASES. Red on the base 2ec34625 (the live drop), green on the fix. Synthetic rows; the model and the driver are fakes; no provider, no money.
 * «Own item» is decided by data: the child step's `capability` → the registry's operation (`operationOfCapability`, the catalog endpoints' `capability` field) → is it the parent's own data by the chain table
 * (`isOwnDataOf`: the people and contacts of the companies, the comments of posts, the replies of comments, the reviews of places/apps, the pages of web results)? No → its own item.
 */
vi.stubGlobal("fetch", () => { throw new Error("a real network call was attempted"); });
beforeEach(() => vi.stubEnv("JOB_MAX_POINTS_CAP", ""));
afterEach(() => vi.unstubAllEnvs());
const catalog = loadTregCatalog();

const LIVE_WORDS = "عايز قايمة بـ٣ شركات برمجيات في السعودية، ومعاها آخر الأخبار المنشورة عن كل شركة منهم";
const NEWS_TITLE = "آخر الأخبار المنشورة عن كل شركة";
type Step = (typeof COUNTER)["rootNews"]["steps"][number];
const childNews = (per_parent: number | null = null): Step => ({ ...COUNTER.rootNews.steps[1], parent: "companies", count: { total: null, per_parent, all: false } });
const LIVE = { words: LIVE_WORDS, answer: "٣ شركات", peopleAsked: false, steps: [COUNTER.rootNews.steps[0], childNews()] };
/** The reason discovery gives today for a stage no source serves (discover.ts, `whyUnsupportedAr` after the fix: the same sentence). */
const NO_SOURCE_WHY = "لا يوجد مصدر متاح يقدّمها بالبيانات المطلوبة";

describe("D-0550 step A: own data is decided by the registry's operations (the step's capability field), never by keys, words or providers", () => {
  it("people and contacts are the companies' own data; news, posts, places, apps and jobs-like web searches are not", () => {
    expect(isOwnDataOf("people.discover", "companies.discover")).toBe(true);
    expect(isOwnDataOf("company.contacts", "companies.discover")).toBe(true);
    for (const other of ["web.search", "web.read", "social.parents", "places.discover", "apps.discover", "companies.discover"] as const) expect(isOwnDataOf(other, "companies.discover")).toBe(false);
  });
  it("the other chains keep their own data (byte-identical social, places, apps, web chains)", () => {
    expect(isOwnDataOf("social.comments", "social.parents")).toBe(true);
    expect(isOwnDataOf("social.replies", "social.comments")).toBe(true);
    expect(isOwnDataOf("places.reviews", "places.discover")).toBe(true);
    expect(isOwnDataOf("apps.reviews", "apps.discover")).toBe(true);
    expect(isOwnDataOf("web.read", "web.search")).toBe(true);
    expect(isOwnDataOf("places.reviews", "companies.discover")).toBe(false);
  });
});

describe("D-0550 step B: a child step that is not its parent's own data is an item", () => {
  it("the live understanding (news under the companies, no per-company number) carries two items", () => {
    expect(itemStepsOf({ steps: LIVE.steps }).map((s) => s.key)).toEqual(["companies", "news"]);
    expect(carriesSeveralItems({ steps: LIVE.steps })).toBe(true);
    expect(carriesOtherItems({ steps: LIVE.steps })).toBe(true);
  });
  it("whatever the child's data kind (posts, places, a step no operation serves) it is an item; the key and the title play no part", () => {
    const co = LIVE.steps[0];
    const kinds: Array<[string, string]> = [["x", "x.search.posts"], ["google", "google.serp.maps"], ["nowhere", "nowhere.unknown.thing"]];
    for (const [platform, capability] of kinds) {
      const steps = [co, { ...childNews(), key: "people", title_ar: "الموظفين", platform, capability }];
      expect(itemStepsOf({ steps }).map((s) => s.key)).toEqual(["companies", "people"]);
    }
  });
  it("the child item's count: its total, else per-parent × the parent's count, else none (still an item)", () => {
    expect(objectivesOfUnderstanding({ steps: LIVE.steps }).counts).toEqual({ companies: 3 });
    expect(objectivesOfUnderstanding({ steps: [LIVE.steps[0], childNews(2)] }).counts).toEqual({ companies: 3, news: 6 });
    expect(objectivesOfUnderstanding({ steps: [LIVE.steps[0], { ...childNews(2), count: { total: 4, per_parent: 2, all: false } }] }).counts).toEqual({ companies: 3, news: 4 });
  });
});

describe("D-0550 step C: a child item is covered only by a per-parent stage of its operation", () => {
  const item = (key: string, capability: string, platform: string, parent: string | null): UnderstoodItem => ({ key, title_ar: key, platform, capability, count: null, parent } as UnderstoodItem);
  const st = (key: string, endpoint_id: string, parent_key: string | null) => ({ key, endpoint_id, planned_rows: 3, deliver: true, parent_key }) as unknown as PricedStage;
  const CO = item("companies", "companies.search", "companies", null);
  const NEWS = item("news", "web.search.news", "web", "companies");
  it("a news stage under the companies covers it (planned: no «لم تُضَف» line); a root news stage or none leaves it out", () => {
    expect(itemsLeftOut({ stages: [st("companies", COMPANIES, null), st("news", NEWS_EP, "companies")] }, [CO, NEWS], catalog).missing.map((i) => i.key)).toEqual([]);
    expect(itemsLeftOut({ stages: [st("companies", COMPANIES, null), st("news", NEWS_EP, null)] }, [CO, NEWS], catalog).missing.map((i) => i.key)).toEqual(["news"]);
    expect(itemsLeftOut({ stages: [st("companies", COMPANIES, null)] }, [CO, NEWS], catalog).missing.map((i) => i.key)).toEqual(["news"]);
  });
});

describe("D-0550 the live request verbatim, news as a CHILD step, «٣ شركات» answered", () => {
  it("must-pass: two items kept, no companies-only guidance, the card shows the «لم تُضَف» line and the note; the hold covers only the companies", async () => {
    const r = await runCase(LIVE, [...sample, companiesOnlyPlan]);
    // two items kept with the mission (version 3: the child item names its parent)
    const kept = JSON.parse(r.items ?? "null") as { version: number; items: Array<Record<string, unknown>> };
    expect(kept.version).toBe(3);
    expect(kept.items.map((i) => [i.key, i.parent ?? null, i.count])).toEqual([["companies", null, 3], ["news", "companies", null]]);
    // fix 4: the count answer did not switch the companies-only path on
    expect(r.seen.length).toBeGreaterThan(0);
    for (const s of r.seen) expect(s.userPrompt).not.toContain("continue with companies only");
    // never the reduced-scope question for a child item no source serves: the card, with the line and the note
    expect(r.mission.status).toBe("plan_ready");
    const pub = r.mission.plan_public as { unserved_ar?: string[]; notes_ar?: string[] };
    expect(pub.unserved_ar).toEqual([unservedStepLineAr({ what_ar: NEWS_TITLE, reason_ar: NO_SOURCE_WHY, unavailable: true })]);
    expect(pub.notes_ar).toContain(`لا نقدر حاليًا على جمع: ${NEWS_TITLE}، لأن ${NO_SOURCE_WHY}.`);
    expect(r.logs.some((l) => l.startsWith("items_child_unserved msn_child_item news"))).toBe(true);
    // the hold covers only what is planned: the same price as the companies-only card of the same plan, nothing held at plan time
    const plan = r.mission.plan as { stages: Array<{ key: string }>; price: unknown };
    expect(plan.stages.map((s) => s.key)).toEqual(["companies"]);
    const alone = await runCase(COUNTER.companiesOnly, [...sample, companiesOnlyPlan]);
    expect(plan.price).toEqual((alone.mission.plan as { price: unknown }).price);
    expect(r.money.calls.map((c) => c.name)).toEqual([]);
  });
  it("must-pass: a per-company number («خبرين عن كل شركة») gives the child item a count (6) and the same line and note", async () => {
    const r = await runCase({ ...LIVE, steps: [LIVE.steps[0], childNews(2)] }, [...sample, companiesOnlyPlan]);
    const kept = JSON.parse(r.items ?? "null") as { items: Array<Record<string, unknown>> };
    expect(kept.items.map((i) => [i.key, i.count])).toEqual([["companies", 3], ["news", 6]]);
    expect(r.mission.status).toBe("plan_ready");
    expect((r.mission.plan_public as { unserved_ar?: string[] }).unserved_ar?.length).toBe(1);
  });
  it("must-pass, discovery OFF: no source decision exists, so the dropped child item gets the closed items question, nothing held (never a silent card)", async () => {
    const r = await runCase(LIVE, [...sample, companiesOnlyPlan], { flag: false });
    expect(r.mission.status).toBe("needs_input");
    expect(r.mission.question_ar).toContain(NEWS_TITLE);
    expect(r.mission.plan ?? null).toBeNull();
    expect(r.money.calls.map((c) => c.name)).toEqual([]);
  });
});

describe("D-0553 addition: deliver:false, replies-under-posts, unresolved child items, and resumed v2/v3", () => {
  it("replies directly under posts stays one item (own data through implied-parent chain)", () => {
    const postsReplies = { steps: [step("posts", "instagram", "instagram.search.posts", 3), step("rep", "instagram", "instagram.comment.replies", null, "posts")] };
    expect(isOwnDataOf("social.replies", "social.parents")).toBe(true);
    expect(itemStepsOf(postsReplies).map((s) => s.key)).toEqual(["posts"]);
    expect(carriesSeveralItems(postsReplies)).toBe(false);
  });

  it("companies -> web.extract child (delivered) and companies -> op-null child ask the closed question and never give plan_ready", async () => {
    const webExtract = await runCase(
      { words: "عايز ٣ شركات برمجيات في السعودية وقراءة موقع كل شركة", answer: "٣ شركات", peopleAsked: false, steps: [LIVE.steps[0], { ...step("site", "web", "web.extract", null, "companies"), title_ar: "قراءة موقع كل شركة" }] },
      [...sample, companiesOnlyPlan],
    );
    expect(webExtract.mission.status).toBe("needs_input");
    expect(webExtract.mission.question_ar).toContain("تحب نكمّل إزاي");
    expect(webExtract.mission.plan ?? null).toBeNull();
    expect(webExtract.money.calls).toEqual([]);

    const opNull = await runCase(
      { words: "عايز ٣ شركات برمجيات في السعودية وبيانات مخصصة لكل شركة", answer: "٣ شركات", peopleAsked: false, steps: [LIVE.steps[0], { ...step("custom", "nowhere", "nowhere.unknown.thing", null, "companies"), title_ar: "بيانات مخصصة" }] },
      [...sample, companiesOnlyPlan],
    );
    expect(opNull.mission.status).toBe("unserved");
    expect(opNull.mission.status).not.toBe("plan_ready");
    expect(opNull.mission.plan ?? null).toBeNull();
    expect(opNull.money.calls).toEqual([]);
  });

  it("resumed mission with a v3 file and with a v2 file both read cleanly without items_coverage_unreadable", async () => {
    for (const payload of [
      {
        version: 3,
        items: [
          { key: "companies", title_ar: "شركات", platform: "companies", capability: "companies.search", count: 3 },
          { key: "news", title_ar: NEWS_TITLE, platform: "web", capability: "web.search.news", count: null, parent: "companies" },
        ],
      },
      {
        version: 2,
        items: [
          { key: "companies", title_ar: "شركات", platform: "companies", capability: "companies.search", count: 3 },
          { key: "news", title_ar: NEWS_TITLE, platform: "web", capability: "web.search.news", count: null },
        ],
      },
    ]) {
      const store = createMemoryStore();
      const m = newMission({ id: `msn_resume_v${payload.version}`, user_id: USER_ID, status: "planning", request_text: LIVE_WORDS, answer_text: "توصيل الشركات الموجودة الآن" });
      store.missions.set(m.id, m);
      await store.putFile(m.id, UNDERSTOOD_ITEMS_PATH, JSON.stringify(payload), "application/json");
      const options = [{ label: "توصيل الشركات الموجودة الآن", kind: "deliver" as const, callId: "call_0001", noteAr: "شركات." }];
      await store.putFile(m.id, RECOVERY_CHOICE_PATH, JSON.stringify({
        version: 1,
        question: "اختر",
        digest: paramsSignature({ question: "اختر", options: options.map((o) => [o.label, o.kind, o.callId ?? ""]) }),
        options,
      }), "application/json");
      const logs: string[] = [];
      const money = fakeMoneyClient();
      const rec = fakeRecorder();
      await runPlanning({
        store,
        client: money.client,
        catalog,
        driver: createFakeDriver([...sample, companiesOnlyPlan]),
        recorder: rec.recorder,
        commit: rec.commit,
        call: (async () => ({ ok: false, error: "unused" })) as never,
        models: { planning: "claude-haiku-5-5", execution: "claude-haiku-5-5" },
        resolveAccess: async () => NOT_ADMIN,
        notify: async () => undefined,
        log: (l: string) => logs.push(l),
      } as never, m);
      expect(logs.some((l) => l.startsWith("items_coverage_unreadable"))).toBe(false);
    }
  });
});

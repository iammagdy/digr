import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createMemoryDb, type MemoryDb } from "./helpers/memoryDb";
import { customerMissionView, type MissionRowForCustomer } from "../src/lib/agentMission/customerView";
import { unservedResultLineAr } from "../src/lib/agentMission/plan";
import { buildMissionNotice, type MissionNoticeFacts } from "../src/lib/agentMission/notices";
import { rowUnservedLinesOf, unservedLinesByJobOf, unservedResultLinesOf } from "../src/lib/agentMission/unservedResult";
import { customerLineGuardOf } from "../src/lib/agentMission/lineGuard";
import { sendMissionNotice } from "../src/lib/server/missionNotify";
import UnservedResultNote from "../src/components/mission/UnservedResultNote";
import { checkCustomerText } from "../src/lib/agentMission/text";

// DT-20261209-partial-delivery-r3: the lines of what a delivery could not bring (the stored `plan_public.unserved_result_ar`) are also said on the orders page row and in the result notice + e-mail: same text as the result card, no new copy.
const TOOL_STEP = { what_ar: "الردود", reason_ar: "جرّبنا الأدوات المتاحة لهذه الخطوة فلم تُعطِ نتائج الآن، فلن تُضاف ولن تُحسب في السعر." };
const MODEL_PART = { what_ar: "قائمة بأسماء من شاهدوا كل فيديو", reason_ar: "المنصة لا تنشر أسماء من شاهدوا الفيديوهات." };
const LINE_TOOL = unservedResultLineAr(TOOL_STEP);
const LINE_PART = unservedResultLineAr(MODEL_PART);
const publicPlan = (lines?: string[]) => ({ summary_ar: "ستحصل على التغريدات.", stages: [{ key: "posts", title_ar: "التغريدات", expected_rows: 20, deliver: true, columns: [] }], price: { reserve_points: 100 }, ...(lines ? { unserved_result_ar: lines } : {}) });
const row = (plan_public: unknown, over: Partial<MissionRowForCustomer> = {}): MissionRowForCustomer => ({ id: "msn_r3000001", status: "completed", question_ar: null, plan_public, reserved_points: 100, unit_price_points: 5, delivered_units: 19, charged_points: 95, summary_ar: null, files: [{ name: "result.xlsx", kind: "xlsx" }], created_at: "2026-12-09T10:00:00Z", ...over });

describe("R3: one stored line, one text on every surface", () => {
  it("MUST-PASS 1 (parity): the lines the orders page and the e-mail read are EXACTLY the lines of the result card, incl. the near-identical drop and the Latin-word rule", () => {
    const stored = [LINE_TOOL, LINE_PART, LINE_PART.replace(/\.$/, ""), "لم نتمكّن من جلب: «قائمة paraphrase» — السبب: لا يوجد مصدر.", "لم نتمكّن من جلب: «وسم #KeepMe» — السبب: لا يوجد مصدر."];
    for (const requestText of ["", "أريد تغريدات وسم #KeepMe"]) {
      const card = customerMissionView({ mission: row(publicPlan(stored)), events: [], requestText } as never);
      expect(unservedResultLinesOf(stored, requestText)).toEqual(card.unservedResultAr ?? []);
    }
    // the counter-case that proves the table is not trivial: a Latin word the customer did NOT write drops the line; one the customer wrote stays
    expect(unservedResultLinesOf(stored, "")).toEqual([LINE_TOOL, LINE_PART]);
    expect(unservedResultLinesOf(stored, "أريد تغريدات وسم #KeepMe")).toHaveLength(3);
  });
  it("MUST-PASS 3 (old mission): no field, an empty list, or a value that is not a list → no line and no crash", () => {
    for (const raw of [undefined, null, [], "نص", 7, {}]) expect(unservedResultLinesOf(raw, "")).toEqual([]);
    expect(unservedLinesByJobOf([{ job_id: "job_a", unserved: undefined }, { job_id: "job_b", unserved: null }, { job_id: "", unserved: [LINE_PART] }, { unserved: [LINE_PART] }])).toEqual({});
  });
  it("the guard moved out of guardViewText is the same function: the card still guards through it (source pin) and the lines pass the customer text check", () => {
    const src = readFileSync(new URL("../src/lib/agentMission/customerView.ts", import.meta.url), "utf8");
    expect(src).toContain("const m = customerLineGuardOf(requestText);");
    expect(customerLineGuardOf("")("  ")).toBe("");
    expect(customerLineGuardOf("")("حدّ 10 تغريدات")).toBe("حدّ ١٠ تغريدات");
    for (const l of [LINE_TOOL, LINE_PART]) expect(checkCustomerText(l).issues).toEqual([]);
  });
});

describe("R3: the orders page row", () => {
  it("MUST-PASS 1: the map names only the jobs whose mission has lines; the lines are the card's, once per part", () => {
    expect(unservedLinesByJobOf([
      { job_id: "job_a", unserved: [LINE_TOOL, LINE_PART], request_text: "طلب" },
      { job_id: "job_b", unserved: [] },
      { job_id: "job_c" },
    ])).toEqual({ job_a: [LINE_TOOL, LINE_PART] });
  });
  it("the row reads the request text of ITS mission for the Latin-word rule (the same as the card): a word the customer wrote stays, one they did not write drops the line", () => {
    const stored = ["لم نتمكّن من جلب: «وسم #KeepMe» — السبب: لا يوجد مصدر."];
    expect(unservedLinesByJobOf([{ job_id: "job_a", unserved: stored, request_text: "أريد تغريدات وسم #KeepMe" }])).toEqual({ job_a: stored });
    expect(unservedLinesByJobOf([{ job_id: "job_b", unserved: stored, request_text: "أريد تغريدات عن القهوة" }])).toEqual({});
  });
  it("the row component says each line once, and draws nothing (empty markup) for no line", () => {
    expect(renderToStaticMarkup(createElement(UnservedResultNote, { lines: [] }))).toBe("");
    const out = renderToStaticMarkup(createElement(UnservedResultNote, { lines: [LINE_TOOL, LINE_PART] }));
    expect(out.match(/<li>/g)?.length).toBe(2);
    expect(out.split(LINE_PART).length - 1).toBe(1);
    expect(out).toContain('data-testid="request-unserved"');
  });
  it("MUST-PASS 2 (which rows): only a request that delivered something (done or partial) shows the lines; running, refunded and nothing-delivered rows show none, and a row without lines shows none", () => {
    const lines = [LINE_TOOL, LINE_PART];
    expect(rowUnservedLinesOf("done", false, lines)).toEqual(lines);
    expect(rowUnservedLinesOf("partial", false, lines)).toEqual(lines);
    for (const kind of ["running", "refunded"]) expect(rowUnservedLinesOf(kind, false, lines)).toEqual([]);
    for (const kind of ["done", "partial"]) expect(rowUnservedLinesOf(kind, true, lines)).toEqual([]);
    expect(rowUnservedLinesOf("done", false, undefined)).toEqual([]);
    expect(renderToStaticMarkup(createElement(UnservedResultNote, { lines: rowUnservedLinesOf("done", false, undefined) }))).toBe("");
  });
  it("MUST-PASS 2 + 4 (source pins on the page): one new read column at the END of the select (older pins hold), shown only for a delivered request (done or partial, something delivered), the note and the money lines untouched", () => {
    const page = readFileSync(new URL("../src/app/dashboard/requests/page.tsx", import.meta.url), "utf8");
    expect(page).toContain('stages:plan_public->stages, files, compiled:plan_public->compiled, unserved:plan_public->unserved_result_ar, request_text")');
    expect(page).toContain("<UnservedResultNote lines={rowUnservedLinesOf(k, nothingDelivered, unservedByJob[j.$id])} />");
    expect(page).toContain("setUnservedByJob(unservedLinesByJobOf((missionsRes?.data || []) as any[]));");
    // the money line and the note of the row are the same expressions as on main
    expect(page).toContain("const agentMoneyLine = agentNoun ? moneyLineAr({ reservedPoints: j.reservedCredits || 0, chargedPoints: j.chargedCredits ?? 0, delivered: rows, noun: agentNoun }) : \"\";");
    expect(page).toContain('k === "partial" ? (agentNoun ? `تم تسليم ${deliveredOfAr(rows, requested || rows, agentNoun)}؛ ${agentMoneyLine}.` : partialDeliveryText(rows, requested || rows))');
    expect(page).toContain('{note && <p className="m-0 text-xs leading-[1.7] text-ink2" data-testid="request-note">{pluralizeStoredCountsAr(note)}</p>}');
  });
});

describe("R3: the result notice and the e-mail", () => {
  const delivered: MissionNoticeFacts = { delivered: 19, planned: 20, chargedPoints: 95, releasedPoints: 5, reservedPoints: 100, noun: "تغريدة", hasJob: true };
  it("MUST-PASS 1: a delivery with unserved lines says them, one sentence per part, in `detail2` and at the end of the body; the money line and every other field are unchanged", () => {
    for (const kind of ["completed", "partial"] as const) {
      const plain = buildMissionNotice(kind, delivered, "قهوة");
      const withLines = buildMissionNotice(kind, { ...delivered, unservedResultAr: [LINE_TOOL, LINE_PART] }, "قهوة");
      expect(withLines.email!.detail2).toBe(`${LINE_TOOL} ${LINE_PART}`);
      expect(withLines.body).toBe(`${plain.body} ${LINE_TOOL} ${LINE_PART}`);
      expect(withLines.email!.detail1).toBe(plain.email!.detail1);
      expect({ ...withLines.email, detail2: "" }).toEqual({ ...plain.email, detail2: "" });
      expect({ ...withLines, body: "", email: null }).toEqual({ ...plain, body: "", email: null });
    }
  });
  it("MUST-PASS 3 (money pin): the money line of a delivery is the same exact words with or without the lines", () => {
    const n = buildMissionNotice("partial", { ...delivered, unservedResultAr: [LINE_PART] }, "قهوة");
    expect(n.email!.detail1).toBe("خُصم ٩٥ نقطة مقابل ما سُلّم فقط، وعاد ٥ نقاط لرصيدك.");
  });
  it("a filter note keeps its place: the filter note first, then the missing parts", () => {
    const n = buildMissionNotice("completed", { ...delivered, filterNotesAr: ["رتّبنا التغريدات حسب الأحدث."], unservedResultAr: [LINE_PART] }, "قهوة");
    expect(n.email!.detail2).toBe(`رتّبنا التغريدات حسب الأحدث. ${LINE_PART}`);
    expect(buildMissionNotice("completed", { ...delivered, filterNotesAr: ["رتّبنا التغريدات حسب الأحدث."] }, "قهوة").email!.detail2).toBe("رتّبنا التغريدات حسب الأحدث.");
  });
  it("MUST-PASS 2: with no line (absent, empty, or blank strings) the notice is byte for byte what it was, for every kind; the other kinds never carry the lines", () => {
    for (const kind of ["started", "completed", "partial", "failed", "unserved"] as const) {
      const base = JSON.stringify(buildMissionNotice(kind, delivered, "قهوة"));
      for (const none of [undefined, [], ["", "  "]]) expect(JSON.stringify(buildMissionNotice(kind, { ...delivered, ...(none ? { unservedResultAr: none } : {}) }, "قهوة"))).toBe(base);
      if (kind !== "completed" && kind !== "partial") expect(JSON.stringify(buildMissionNotice(kind, { ...delivered, unservedResultAr: [LINE_PART] }, "قهوة"))).toBe(base);
    }
  });

  describe("sendMissionNotice reads the stored public plan", () => {
    let db: MemoryDb;
    const sent: Array<{ body: any }> = [];
    const notices: any[] = [];
    beforeEach(() => {
      sent.length = 0; notices.length = 0; db = createMemoryDb();
      process.env.NEXT_PUBLIC_SUPABASE_URL = "https://project.supabase.example";
      process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-for-test";
      vi.stubGlobal("fetch", async (_u: string, init: any) => { sent.push({ body: JSON.parse(init.body) }); return { ok: true, status: 200, json: async () => ({}) } as any; });
    });
    afterEach(() => { vi.unstubAllGlobals(); });
    const client = () => ({
      auth: { admin: { getUserById: async () => ({ data: { user: { id: "u1", email: "customer@example.com", user_metadata: { full_name: "منى" } } }, error: null }) } },
      from: (t: string) => (t === "notifications" ? { insert: async (r: any) => { notices.push(r); return { error: null }; } } : db.from(t)),
    });
    const seed = (id: string, plan_public: unknown, plan: unknown = null) => db.seed("missions", [{ id, user_id: "u1", request_text: "عايز تغريدات عن القهوة", plan, plan_public }]);
    const facts = { delivered: 19, planned: 20, chargedPoints: 95, releasedPoints: 5, hasJob: true, noun: "تغريدة" };
    it("MUST-PASS 1: the in-site notice and the e-mail carry the stored lines (same text as the card)", async () => {
      seed("msn_r3000001", publicPlan([LINE_TOOL, LINE_PART]));
      expect(await sendMissionNotice(client(), { userId: "u1", missionId: "msn_r3000001", jobId: "job_x", kind: "partial", facts })).toEqual({ inApp: true, email: true });
      expect(sent[0].body.vars.DetailTwo).toBe(`${LINE_TOOL} ${LINE_PART}`);
      expect(notices[0].body.endsWith(` ${LINE_TOOL} ${LINE_PART}`)).toBe(true);
    });
    it("MUST-PASS 2 + 3: a mission planned before the field (no `unserved_result_ar`), or with no plan_public at all, sends exactly the notice it sent before", async () => {
      // the full plan of a mission planned before the field already holds `unserved_steps` (since #797): the notice must NOT read them from there, only from the stored public field
      seed("msn_r3000002", publicPlan(), { unserved_steps: [MODEL_PART] });
      seed("msn_r3000003", undefined);
      const before = buildMissionNotice("completed", facts, null);
      for (const id of ["msn_r3000002", "msn_r3000003"]) {
        sent.length = 0; notices.length = 0;
        await sendMissionNotice(client(), { userId: "u1", missionId: id, jobId: "job_x", kind: "completed", facts });
        expect(sent[0].body.vars.DetailTwo).toBe("");
        expect(notices[0].body).not.toContain("لم نتمكّن من جلب");
        expect(sent[0].body.vars.DetailOne).toBe(before.email!.detail1);
      }
    });
    it("only a delivery says the lines: a failed or unserved notice of a mission that holds them stays as it was", async () => {
      seed("msn_r3000004", publicPlan([LINE_PART]));
      for (const kind of ["failed", "unserved"] as const) {
        sent.length = 0; notices.length = 0;
        await sendMissionNotice(client(), { userId: "u1", missionId: "msn_r3000004", jobId: "job_x", kind, facts: { ...facts, delivered: 0, chargedPoints: 0 } });
        expect(JSON.stringify(sent[0].body.vars)).not.toContain("لم نتمكّن من جلب");
        expect(notices[0].body).not.toContain("لم نتمكّن من جلب");
      }
    });
    it("the select asks for the public plan next to the plan and the request text, nothing else changed (source pin)", () => {
      const src = readFileSync(new URL("../src/lib/server/missionNotify.ts", import.meta.url), "utf8");
      expect(src).toContain('.select("plan,plan_public,request_text")');
      expect(src).toContain('if (input.kind === "completed" || input.kind === "partial") unservedResultAr = unservedResultLinesOf(mission.plan_public?.unserved_result_ar, mission.request_text ?? "");');
    });
  });
});

describe("R3: nothing that is money or data moves", () => {
  it("no price, charge, refund or file code is edited: the new code files hold no money word and the data file builders are not imported", () => {
    for (const f of ["lineGuard.ts", "unservedResult.ts"]) {
      const src = readFileSync(new URL(`../src/lib/agentMission/${f}`, import.meta.url), "utf8");
      expect(src).not.toMatch(/points|charged|refund|price|reserve|workbook|xlsx|csv/i);
    }
    const note = readFileSync(new URL("../src/components/mission/UnservedResultNote.tsx", import.meta.url), "utf8");
    expect(note).not.toMatch(/points|charged|refund|price|reserve|workbook|xlsx|csv/i);
  });
});

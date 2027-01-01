import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readWorkbook, replay, type ReplayResult } from "./helpers/agentReplay";
import { dispatcher, planFlow, SECTOR_WORLD } from "./helpers/g1World";

beforeEach(() => vi.stubEnv("JOB_MAX_POINTS_CAP", ""));
afterEach(() => vi.unstubAllEnvs());

/**
 * STAGE 3, FLAGS UNSET, BYTE FOR BYTE (parts A and B): a whole companies and decision-makers mission, planned by today's model path and carried out by today's engine, gives exactly what it gave
 * BEFORE any Stage 3 planning or engine wiring existed: the plan object, the delivered rows of every stage, every cell of every sheet of the delivered file, the charge and the release.
 * The expected digests were written by this file on the branch commit right before the wiring (`WRITE_STAGE3_FLAGS_OFF=1`): tests/fixtures/stage3-flags-off.json.
 * Worlds (fake, no real provider): the golden G1 and G2 worlds (tests/helpers/g1World.ts, the live shape of a companies mission), and the G1 world asked with the live words of msn_7539ea17512cf58aa0e7.
 * The request words of msn_4969a50fed8c45b37d8f are not in the repo, so it has no world of its own here (docs/STAGE-3.md section 11).
 */
const LIVE_7539 = "عايز ٥ شركات مصرية في قطاع الكهروميكانيكا، ومعاهم صناع القرار";
// D-0117 CHANGED (DT-20261119-06 PART B, Megz's decision: a delivered person is charged only if a contact the customer asked for reached the file): the fixture was re-written on the PART B branch: the ONLY strings that moved are the three `status` values «completed:15:2234:» -> «completed:15:745:» (the finders of these worlds find nothing, so the 10 people are delivered but not charged); plan, rows and file digests are unchanged.
// D-0429 CHANGED (DT-20261203-blended-settle): the same three `status` values «completed:15:745:» -> «completed:15:349:» (5 companies + 0 billable people are charged at the companies' own stage share, not the blended unit; tests/dt09-money-unchanged.test.ts checks 349 is exactly the weighted charge); plan, rows and file digests are unchanged.
// DT-20261212-catalog-cost-drift PR-2 CHANGED (D-0555, revision 5): the three worlds' companies stage is tomba.companies.search.reveal, now $0.0089 a page (D-0549): `plan` (price and stamp 5) and the charge in `status` (349 -> 395) were re-pinned; rows and file are byte-identical.
// DT-20261216-treg-repricing CHANGED (revision 6): re-pinned with the WRITE flag and compared field by field with a run where ONLY the revision stamps were 6 (no price moved): g1, g2, live_7539_words: only `plan` (the stamp pricedUnder 5 -> 6 and the HQ-phone source list's second entry, crawl4ai.google.serp.maps 0.00015 -> 0.00028 USD, a revision-6 price); rows, file and money are unchanged.
const DIGESTS = new URL("./fixtures/stage3-flags-off.json", import.meta.url);
// DT-20261212-r6-oldpath CHANGED: only the `plan` digests of the three worlds (g1, g2, live_7539_words) were re-pinned: the plan price carries `pricedUnder` 4 instead of 3 (CATALOG_PRICE_REV 4, the Sixtyfour $0.30/credit correction); with that one stamp set back to 3 the old pins match. rows, file and status (money) are byte-identical.
// DT-20261218-treg-price-holds CHANGED (revision 7, D-0649): only the `plan` digests of the three worlds were re-pinned: the plan price carries `pricedUnder` 7 instead of 6; with the revision-6 prices stamped 7 (no revision-7 entries, the crawl as on main) the new pins match byte for byte, so rows, file and status (money) are unchanged.
// DT-20261218-treg-rev8-holds CHANGED (revision 8): only the `plan` digests of the three worlds were re-pinned (pricedUnder 7 -> 8); the new file is byte-identical to a run on the base code where ONLY the revision stamps were 8 (no revision-8 entries), so rows, file and status (money) are unchanged.
// DT-20261219-diffbot-facet-cap CHANGED (revision 9): only the `plan` digests of the three worlds were re-pinned (pricedUnder 8 -> 9), written on the base code where ONLY the revision stamps were 9; the branch gives the same file byte for byte, so rows, file and status (money) are unchanged.
// DT-20261219-treg-undercharge-sweep CHANGED (revision 10, D-0651): only the `plan` digests of the three worlds were re-pinned. With ONLY the five blitzapi contact-finder rows set back to 0.000495 the plan moves by the stamp alone (9 -> 10); at their revision-10 price 0.001 a record the plan price also moves (quote and hold 2,622 -> 2,633, tests/dt09-money-unchanged.test.ts). rows, file and status (the charge, 395) are byte-identical.
// OPS-TREG-cloro-reprice CHANGED (revision 11): only the price stamp pricedUnder 10 -> 11 was re-pinned; the run where ONLY the stamps were 11 (no Cloro price moved) gives the same pins byte for byte, so rows, prices, holds and money are unchanged.
// OPS-TREG-price-rev12 CHANGED (revision 12): the plan digest of all three worlds (g1, g2, live_7539) moved by the stamp pricedUnder 11 -> 12 and by anyapi.linkedin.email.work.find 0.011 -> 0.012 (+1.7%, D-0722 ruling 2); the people-stage numbers behind it are listed in tests/dt09-money-unchanged.test.ts and the handoff evidence.
// OPS-TREG-price-rev13 CHANGED (revision 13, D-0719 + D-0781, OWNER APPROVAL as rev 12): only the `plan` digest of the three worlds (g1, g2, live_7539) moved, and only by the price stamp pricedUnder 12 -> 13. Proof (revert test): with price_sync.json, catalog.ts and the registry set back to main and ONLY the stamp (file revision, CATALOG_PRICE_REV, sha) at 13, WRITE_STAGE3_FLAGS_OFF=1 wrote the same digests as are pinned here.
// OPS-TREG-price-rev16 CHANGED (revision 16, D-0810): only the `plan` digest of the three worlds moved, and only by the price stamp pricedUnder 15 -> 16 (no world uses an icypeas, limadata or influencersclub search id). Proof: a control checkout of main with ONLY the stamps at 16 wrote, with WRITE_STAGE3_FLAGS_OFF=1, a fixture that is byte-identical (cmp) to the one pinned here; the other digests are unchanged.
// OPS-TREG-price-rev17 CHANGED (revision 17, D-0838): only the `plan` digest of the three worlds moved, and only by the price stamp pricedUnder 16 -> 17 (no world uses a revision-17 id). Proof: a control checkout of main 2ae3b0f3 with ONLY the stamps at 17 (price_sync.json revision, CATALOG_PRICE_REV, PRICE_SYNC_SHA256; no entry changed) wrote a byte-identical fixture (cmp).
// DT-20261229-PRICE-REV18 CHANGED (D-0982): only the `plan` digest of the three worlds moved, by the price stamp pricedUnder 17 -> 18; a control checkout with only the stamp changed writes the same bytes.
// DT-20270101-PRICE-REV20 CHANGED (revision 20): only the `plan` digest of the three worlds moved, and only by the price stamp pricedUnder 19 -> 20. Proof: a control checkout of main with only the stamp changed (same price entries) writes the same digests.
const sha = (v: unknown): string => createHash("sha256").update(JSON.stringify(v)).digest("hex").slice(0, 16);
/**
 * THE CLOCK OF THE RECORDING. The delivered file's citation line («... تاريخ التسليم: ٥ نوفمبر ٢٠٢٦.», agent/src/methodology.ts) names the Cairo DAY of delivery, which is real data: the digests were
 * recorded on 5 Nov 2026 (commit 7c5832a, 13:21 UTC), so the same world run on any later day differed ONLY in those cells (the plan, rows and money were equal). The worlds now run on a clock that
 * starts at that instant and moves forward with real time (`shouldAdvanceTime`, so nothing waits on a frozen clock); the day is checked, not hidden (see the second test).
 */
const RECORDED_AT = "2026-11-05T13:21:11Z";
const RECORDED_DAY_AR = "تاريخ التسليم: ٥ نوفمبر ٢٠٢٦.";
// DT-20261119-07 PR-B (#586): re-pinned `plan`, `rows`, and `file` for stored person e-mail alternates and «غير متوفر» markers on confirmed empty chains; `status` («completed:15:2234:») and company rows are unchanged.
// DT-20261121-audit/FX-01B: re-pinned `plan` and `file` ONLY on the three manager-role worlds (stage title «مديرون في كل شركة» and headline role line); `rows` and `status` are byte-identical.
async function onClock<T>(iso: string, run: () => Promise<T>): Promise<T> {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(iso), shouldAdvanceTime: true });
  try { return await run(); } finally { vi.useRealTimers(); }
}
async function cellsOf(r: ReplayResult): Promise<unknown[]> {
  const wb = await readWorkbook(r);
  const cells: unknown[] = [];
  wb.eachSheet((ws) => { const rows: unknown[] = []; ws.eachRow((row) => rows.push((row.values as unknown[]).map((v) => (v instanceof Date ? "<date>" : v)))); cells.push([ws.name, rows]); });
  return cells;
}

// D-0404 CHANGED (DT-20261203-no-minimum): only the `plan` digests of the three worlds were re-pinned (the plan price stores `minChargePoints` 0 instead of 200 and the sealed marker `freeSourceUnitPoints`); status and money, rows and file are byte-identical.
const WORLDS: Record<string, () => Promise<ReplayResult>> = {
  g1: () => replay({ request: SECTOR_WORLD.electromechanical.request, planning: planFlow("electromechanical"), execution: () => [], answers: Array.from({ length: 200 }, () => dispatcher({})) }),
  g2: () => replay({ request: SECTOR_WORLD.petroleum.request, planning: planFlow("petroleum"), execution: () => [], answers: Array.from({ length: 200 }, () => dispatcher({ sector: "petroleum" })) }),
  live_7539_words: () => replay({ request: LIVE_7539, planning: planFlow("electromechanical"), execution: () => [], answers: Array.from({ length: 200 }, () => dispatcher({})) }),
};

/** What a mission gave, with the values that differ from run to run on any commit taken out (ids made from the clock, times, the measured milliseconds of a call). */
async function digestOf(r: ReplayResult): Promise<Record<string, string>> {
  const m = r.mission;
  const cells = await cellsOf(r);
  const clean = (v: unknown): unknown => JSON.parse(JSON.stringify(v ?? null, (k, x) => (k === "measured_ms_per_row" ? undefined : x)).replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/g, "<time>").replace(/msn_[0-9a-f]{20}/g, "<mission>").replace(/job_[0-9a-f-]+/g, "<job>"));
  const rows: Record<string, unknown> = {};
  for (const st of m.plan?.stages ?? []) rows[st.key] = clean(JSON.parse((await r.store.getFile(r.missionId, `rows/${st.key}.json`)) ?? "null"));
  return {
    plan: sha(clean(r.plannedPlan)),
    status: `${m.status}:${m.delivered_units}:${m.charged_points}:${(m as unknown as Record<string, unknown>).released_points ?? ""}`,
    rows: sha(rows),
    file: sha(clean(cells)),
  };
}

describe("Stage 3 flags unset: today's companies missions give exactly what they gave before the wiring", () => {
  it("the plan object, the delivered rows, every cell of the file and the money of each world equal the digests written before the wiring", async () => {
    vi.stubEnv("DIGER_STAGE3_COMPANIES", "");
    const now: Record<string, Record<string, string>> = {};
    for (const [name, run] of Object.entries(WORLDS)) now[name] = await onClock(RECORDED_AT, async () => digestOf(await run()));
    vi.unstubAllEnvs();
    if (process.env.WRITE_STAGE3_FLAGS_OFF === "1") { writeFileSync(DIGESTS, `${JSON.stringify({ _about: "Written by tests/stage3-flags-off.test.ts (WRITE_STAGE3_FLAGS_OFF=1) on the stage-3 branch before the planning and engine wiring.", worlds: now }, null, 1)}\n`); return; }
    expect(existsSync(DIGESTS)).toBe(true);
    expect(now).toEqual((JSON.parse(readFileSync(DIGESTS, "utf8")) as { worlds: unknown }).worlds);
  }, 120_000);

  it("ROOT CAUSE (regression): on another day ONLY the delivery-day cells of the file differ, and each names that day; the plan, rows and money do not move", async () => {
    vi.stubEnv("DIGER_STAGE3_COMPANIES", "");
    const recorded = await onClock(RECORDED_AT, () => WORLDS.g1());
    const nextDay = await onClock("2026-11-06T10:00:00Z", () => WORLDS.g1());
    vi.unstubAllEnvs();
    const expected = (JSON.parse(readFileSync(DIGESTS, "utf8")) as { worlds: Record<string, Record<string, string>> }).worlds.g1;
    // before the fix the test ran on the real clock: the day after the recording it gave this other file digest (the failure seen on 6 Nov 2026), with plan, rows and status equal
    const before = await digestOf(nextDay);
    expect({ plan: before.plan, rows: before.rows, status: before.status }).toEqual({ plan: expected.plan, rows: expected.rows, status: expected.status });
    // CHANGED (D-0499): the delivery-day cells lived ONLY in the summary sheet, which the delivered Excel no longer carries. The data sheets name no day, so the file is the same on another day (before the change it gave a different digest the day after the recording)
    expect(before.file).toBe(expected.file);
    expect((await digestOf(recorded)).file).toBe(expected.file);
    const a = (await cellsOf(recorded)).flatMap((sheet) => ((sheet as [string, unknown[][]])[1]).flat().map(String));
    const b = (await cellsOf(nextDay)).flatMap((sheet) => ((sheet as [string, unknown[][]])[1]).flat().map(String));
    expect(a).toEqual(b);
    expect(a.some((x) => x.includes(RECORDED_DAY_AR))).toBe(false);
  }, 120_000);
});

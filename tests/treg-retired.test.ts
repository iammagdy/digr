import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { auditCatalog, compareIds, readLatest, runCheck } from "../scripts/treg/check-retired";
import { loadTregCatalog } from "../src/lib/treg/catalog";
import { LOGIN_HELD_IDS } from "./helpers/catalogInputSchema";

/**
 * DT-20261221-retired-hold (D-0718): the offline catalog check.
 *
 * Every case works on a tiny synthetic snapshot in its own temporary folder. Nothing here reads the scout folder,
 * so the suite runs in CI without it. The hold file is checked against independent literals; no expectation is
 * ever derived from the file under test.
 */

/** The seven retired ids of DT-20261221-retired-hold (D-0718), as independent literals. */
const H = [
  "openrouter.x.alibaba-wan-2-6",
  "openrouter.x.alibaba-wan-2-7",
  "openrouter.x.bytedance-seedance-1-5-pro",
  "openrouter.x.kwaivgi-kling-v3-0-pro",
  "openrouter.x.kwaivgi-kling-v3-0-std",
  "openrouter.x.kwaivgi-kling-video-o1",
  "openrouter.x.openai-sora-2-pro",
] as const;

/** The 17 ids gone upstream in the TREG 2026-12-24 13:00 UTC snapshot (O-RETIRED-HOLD-2, D-0828). */
const A = [
  "dataforseo.x.business-data-social-media-pinterest-live",
  "justoneapi.x.jd-get-item-detail-v2",
  "justoneapi.x.linkedin-get-company-employees-v1",
  "justoneapi.x.linkedin-get-post-comments-v1",
  "justoneapi.x.linkedin-get-post-reactions-v1",
  "justoneapi.x.linkedin-get-user-posts-v1",
  "justoneapi.x.linkedin-search-user-v1",
  "tikhub.x.douyin-xingtu-search-kol-v1",
  "tikhub.x.douyin-xingtu-v2-get-author-touch-distribution",
  "tikhub.x.douyin-xingtu-v2-get-excellent-case-category-list",
  "tikhub.x.instagram-v1-fetch-comment-replies",
  "tikhub.x.instagram-v1-fetch-post-comments-v2",
  "tikhub.x.instagram-v1-fetch-section-posts",
  "tikhub.x.tiktok-web-fetch-general-search",
  "tikhub.x.tiktok-web-fetch-search-user",
  "tikhub.x.tiktok-web-fetch-search-video",
  "valyu.web.answer",
] as const;

/** The 11 ids gone upstream in both the TREG 2026-12-21 and 2026-12-24 13:00 UTC snapshots (O-RETIRED-HOLD-2, D-0828). */
const B = [
  "brightdata.x.amazon-best-sellers",
  "brightdata.x.instagram-hashtag-info",
  "brightdata.x.telegram-channels",
  "brightdata.x.tripadvisor-hotels",
  "brightdata.x.xiaohongshu-posts",
  "cloro.ai-search.copilot.scrape",
  "cloro.ai-search.perplexity.answer",
  "diffbot.x.account",
  "exa.web.similar",
  "tikhub.x.instagram-v1-fetch-user-about-info",
  "treg.ai-search.perplexity.answer",
] as const;

/** Every held id: the original seven plus the 28 of O-RETIRED-HOLD-2 (D-0828). */
const R = [...H, ...A, ...B] as const;

/** The three siblings that must stay matched. */
const S = ["openrouter.x.bytedance-seedance-2-0", "openrouter.x.alibaba-wan-3-0-prime", "replicate.x.openai-sora-2"] as const;

/** A real, ordinary catalog id used as the control. */
const CONTROL = "crawl4ai.amazon.product.reviews";
/** A real, validated catalog addition: it must never be hidden from the check. */
const ADDITION = "getleadsio.companies.search";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "treg-retired-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

/** The upstream spelling drops the second `x.` segment of some ids. The alias rule is symmetric. */
const toUpstream = (id: string): string => id.replace(/\.x\./, ".");

/** Every catalog id of this repository, including the validated additions. */
function catalogIds(): string[] {
  return loadTregCatalog().endpoints.map((e) => e.id);
}

/** The upstream id set of a complete snapshot: the catalog ids in their upstream spelling, minus the omitted ones. */
function upstreamSet(omit: readonly string[] = []): string[] {
  return catalogIds()
    .filter((id) => !omit.includes(id))
    .map(toUpstream);
}

/** A snapshot file name that carries its own date and time. */
function nameFor(stampDate: string, stampTime: string): string {
  return `treg-${stampDate.replace(/-/g, "")}-${stampTime.replace(":", "")}.json`;
}

/** A snapshot payload whose stamp and both id representations are consistent. */
function snapshotPayload(ids: string[], over: Record<string, unknown> = {}): Record<string, unknown> {
  const endpoint_ids = (over.endpoint_ids as string[] | undefined) ?? ids;
  const endpoints = (over.endpoints as Array<{ id: string }> | undefined) ?? endpoint_ids.map((id) => ({ id }));
  const payload: Record<string, unknown> = {
    provider: "treg",
    date: "2026-12-21",
    last_run: "13:00",
    endpoint_ids,
    endpoints,
    ...over,
  };
  if (!("total_endpoints" in over)) payload.total_endpoints = endpoint_ids.length;
  return payload;
}

/**
 * Write a snapshot. The stamp inside the file always matches the file name, so a test that wants an
 * inconsistent stamp must say so explicitly through `over`.
 */
function writeSnapshot(
  dir: string,
  name: string,
  ids: string[],
  over: Record<string, unknown> = {},
  stamp: { date: string; time: string } = { date: "2026-12-21", time: "13:00" },
): string {
  const file = path.join(dir, name);
  writeFileSync(file, JSON.stringify(snapshotPayload(ids, { date: stamp.date, last_run: stamp.time, ...over })));
  return file;
}

describe("check-retired: the alias rule (G1, G2)", () => {
  it("G1: an id matches upstream in both directions, and an exact name always passes", () => {
    expect(compareIds(["p.x.a"], new Set(["p.a"]))).toEqual([]);
    expect(compareIds(["p.a"], new Set(["p.x.a"]))).toEqual([]);
    expect(compareIds(["crawl4ai.x.user.posts"], new Set(["crawl4ai.x.user.posts"]))).toEqual([]);
    expect(compareIds(["p.a.x.b"], new Set(["p.a.x.b"]))).toEqual([]);
    expect(compareIds(["p.x.a.b"], new Set(["p.x.a.b"]))).toEqual([]);
  });

  it("G1: with both labels upstream, exactly one local id is matched", () => {
    const upstream = new Set(["p.a", "p.x.a"]);
    expect(compareIds(["p.a"], upstream)).toEqual([]);
    expect(compareIds(["p.x.a"], upstream)).toEqual([]);
    // both locals present: the exact match takes p.a and the alias cannot steal it
    expect(compareIds(["p.a", "p.x.a"], upstream)).toEqual([]);
  });

  it("G2: a provider loss, a longer tail, a different case or a doubled x stays missing", () => {
    for (const upstream of [["q.a.b"], ["p.a.c"], ["p.a.b.extra"], ["p.A.b"], ["p.x.x.a.b"]]) {
      expect(compareIds(["p.x.a.b"], new Set(upstream)), upstream.join()).toEqual(["p.x.a.b"]);
    }
    // an x in the middle is a real segment, never an alias marker
    expect(compareIds(["p.a.x.b"], new Set(["p.a.b"]))).toEqual(["p.a.x.b"]);
  });

  it("G2: the ambiguous alias is flagged, never claimed", () => {
    // only p.a is upstream; p.a matches exactly and p.x.a may not take it
    expect(compareIds(["p.a", "p.x.a"], new Set(["p.a"]))).toEqual(["p.x.a"]);
    // two unmatched locals claim the same upstream id: neither may take it
    expect(compareIds(["p.x.x.a", "p.a"], new Set(["p.x.a"]))).toEqual(["p.a", "p.x.x.a"]);
  });
});

describe("check-retired: the catalog audit (G3)", () => {
  it("G3: with R absent upstream and S in its shorter form, R is held-missing and nothing is actionable", () => {
    const holds = JSON.parse(readFileSync("data/treg/endpoint_holds.json", "utf8")) as { holds: Record<string, unknown> };
    expect(Object.keys(holds.holds).sort()).toEqual([...R, ...LOGIN_HELD_IDS].sort());

    const dir = makeTempDir();
    writeSnapshot(dir, nameFor("2026-12-21", "13:00"), upstreamSet(R));

    const audit = auditCatalog(dir);
    expect(audit.heldMissing).toEqual([...R].sort());
    expect(audit.missing).toEqual([]);
    expect(audit.file).toBe(nameFor("2026-12-21", "13:00"));
    expect(audit.upstreamCount).toBe(catalogIds().length - R.length);
    // O-RETIRED-HOLD-2 (D-0828): the 35 held ids are not eligible any more, so the detector must not count them
    // DT-20261229-RETIRED-41: 41 retired tools are withdrawn; 29 of them are held ids already left out, so 12 more are not eligible (3192 -> 3180)
    expect(audit.eligibleCount).toBe(3142); // O-CATALOG-INPUT-SCHEMA: the 38 login holds leave the eligible count (3180 -> 3142)
  });

  it("G3: an ordinary id and a validated addition that vanish upstream are both reported", () => {
    const dir = makeTempDir();
    writeSnapshot(dir, nameFor("2026-12-21", "13:00"), upstreamSet([...R, CONTROL, ADDITION]));

    const audit = auditCatalog(dir);
    expect(audit.missing.sort()).toEqual([ADDITION, CONTROL].sort());
    expect(audit.heldMissing).toEqual([...R].sort());
  });

  it("G3: a sibling that vanishes upstream is flagged under its repo id, and restoring R upstream releases nothing", () => {
    // one shorter S id is gone upstream: the eligible video is flagged under its repo id
    const dir = makeTempDir();
    writeSnapshot(dir, nameFor("2026-12-21", "13:00"), upstreamSet([...R, S[0]]));

    const audit = auditCatalog(dir);
    expect(audit.missing).toEqual([S[0]]);
    expect(audit.heldMissing).toEqual([...R].sort());

    // R comes back upstream: the report is empty, but the hold is NOT released automatically
    const dir2 = makeTempDir();
    writeSnapshot(dir2, nameFor("2026-12-21", "13:00"), upstreamSet());

    const audit2 = auditCatalog(dir2);
    expect(audit2.missing).toEqual([]);
    expect(audit2.heldMissing).toEqual([]);
    const holds = JSON.parse(readFileSync("data/treg/endpoint_holds.json", "utf8")) as { holds: Record<string, unknown> };
    expect(Object.keys(holds.holds).sort()).toEqual([...R, ...LOGIN_HELD_IDS].sort());
  });
});

describe("check-retired: the newest complete file wins (G4)", () => {
  it("G4: the newest name is read even when an older file has a later mtime, and unrelated files are ignored", () => {
    const dir = makeTempDir();
    const older = nameFor("2026-12-20", "1300");
    const newer = nameFor("2026-12-21", "1300");

    // the older file is complete; the newer one lost the ordinary control
    writeSnapshot(dir, older, upstreamSet(), {}, { date: "2026-12-20", time: "13:00" });
    writeSnapshot(dir, newer, upstreamSet([CONTROL]));

    // make the older file look newer by mtime, and add unrelated files
    const now = new Date();
    utimesSync(path.join(dir, older), now, now);
    writeFileSync(path.join(dir, "treg-openapi-2026-12-21-1300.json"), "{}");
    writeFileSync(path.join(dir, "treg_diff_summary.json"), "{}");

    expect(readLatest(dir).file).toBe(newer);

    const lines: string[] = [];
    const code = runCheck(dir, (line) => lines.push(line));
    expect(code).toBe(1);
    const record = JSON.parse(lines[0]) as { file: string; missing: string[] };
    expect(record.file).toBe(newer);
    expect(record.missing).toEqual([CONTROL]);

    // the newest file becomes complete again: nothing is actionable
    writeSnapshot(dir, newer, upstreamSet());
    const lines2: string[] = [];
    expect(runCheck(dir, (line) => lines2.push(line))).toBe(0);
    expect(JSON.parse(lines2[0]).missing).toEqual([]);
  });
});

describe("check-retired: an invalid input is never a clean report (G5)", () => {
  const cases: Array<{ name: string; build: (dir: string) => void }> = [
    {
      name: "no full snapshot in the folder",
      build: (dir) => {
        writeFileSync(path.join(dir, "treg-openapi-2026-12-21-1300.json"), "{}");
        writeFileSync(path.join(dir, "treg_diff_summary.json"), "{}");
      },
    },
    {
      name: "the newest file is truncated, even with a valid older file",
      build: (dir) => {
        writeSnapshot(dir, nameFor("2026-12-20", "1300"), ["a.b.c"], {}, { date: "2026-12-20", time: "13:00" });
        writeSnapshot(dir, nameFor("2026-12-21", "1300"), ["a.b.c"], { total_endpoints: 2 });
      },
    },
    {
      name: "the file is not a TREG snapshot",
      build: (dir) => {
        writeSnapshot(dir, nameFor("2026-12-21", "1300"), ["a.b.c"], { provider: "contextdev" });
      },
    },
    {
      name: "the stamp does not match the file name",
      build: (dir) => {
        writeSnapshot(dir, nameFor("2026-12-21", "1300"), ["a.b.c"], { date: "2026-12-20" });
      },
    },
    {
      name: "the last_run does not match the file name",
      build: (dir) => {
        writeSnapshot(dir, nameFor("2026-12-21", "1300"), ["a.b.c"], { last_run: "09:00" });
      },
    },
    {
      name: "a duplicate id",
      build: (dir) => {
        writeSnapshot(dir, nameFor("2026-12-21", "1300"), ["a.b.c"], { endpoint_ids: ["a.b.c", "a.b.c"] });
      },
    },
    {
      name: "a blank id",
      build: (dir) => {
        writeSnapshot(dir, nameFor("2026-12-21", "1300"), ["a.b.c"], { endpoint_ids: ["a.b.c", "   "] });
      },
    },
    {
      name: "no id array at all",
      build: (dir) => {
        const payload = snapshotPayload(["a.b.c"]);
        delete payload.endpoint_ids;
        writeFileSync(path.join(dir, nameFor("2026-12-21", "1300")), JSON.stringify(payload));
      },
    },
    {
      name: "the two id representations disagree",
      build: (dir) => {
        writeSnapshot(dir, nameFor("2026-12-21", "1300"), ["a.b.c"], { endpoints: [{ id: "other.id" }] });
      },
    },
    {
      name: "the total does not match the ids",
      build: (dir) => {
        writeSnapshot(dir, nameFor("2026-12-21", "1300"), ["a.b.c"], { total_endpoints: 99 });
      },
    },
    {
      name: "the total is not a positive number",
      build: (dir) => {
        writeSnapshot(dir, nameFor("2026-12-21", "1300"), ["a.b.c"], { total_endpoints: 0 });
      },
    },
  ];

  it.each(cases)("G5: $name exits 2 with no report", ({ build }) => {
    const dir = makeTempDir();
    build(dir);
    const lines: string[] = [];
    const code = runCheck(dir, (line) => lines.push(line));
    expect(code).toBe(2);
    expect(lines.length).toBe(1);
    const record = JSON.parse(lines[0]) as Record<string, unknown>;
    // a bounded diagnostic, never a clean report
    expect(record.status).toBe("error");
    expect(record.missing).toBeUndefined();
    expect(record.file).toBeUndefined();
    expect(String(record.error).length).toBeLessThanOrEqual(300);
  });

  it("G5: a missing folder is an error, not a crash", () => {
    const missing = path.join(makeTempDir(), "does-not-exist");
    expect(existsSync(missing)).toBe(false);
    const lines: string[] = [];
    expect(runCheck(missing, (line) => lines.push(line))).toBe(2);
    expect(JSON.parse(lines[0]).status).toBe("error");
  });
});

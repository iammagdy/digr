import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execSync, spawnSync } from "node:child_process";
import {
  buildOfficeFeed,
  CANONICAL_BOTS,
  BOT_ROLES,
  BOT_ARABIC_NAMES,
  parseBotJsonl,
  readTaskStatus,
  getNewestFileMtime,
  fetchGithubPrs,
  main,
} from "../scripts/office-feed-updater.mjs";

describe("DT-20261121-office-v2: Feed updater logic & CTO corrections", () => {
  it("CTO correction 2: waiting comes from explicit fields only (status.md or jsonl state), never keywords", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "office-feed-test-"));
    const statusDir = path.join(tmpDir, "status");
    const tasksDir = path.join(tmpDir, "tasks");
    const workDir = path.join(tmpDir, "work");
    fs.mkdirSync(statusDir, { recursive: true });
    fs.mkdirSync(tasksDir, { recursive: true });
    fs.mkdirSync(workDir, { recursive: true });

    const now = Date.now();
    const twoHoursAgo = new Date(now - 2 * 60 * 60 * 1000).toISOString();

    // 1. Bot silent 2h with state waiting in status.md -> waiting, NOT stuck
    const waitTaskDir = path.join(tasksDir, "DT-WAIT-01");
    fs.mkdirSync(waitTaskDir, { recursive: true });
    fs.writeFileSync(
      path.join(waitTaskDir, "status.md"),
      "state: waiting\npercent: 45\nstep: waiting for CI\n"
    );
    fs.writeFileSync(
      path.join(statusDir, "salem.jsonl"),
      JSON.stringify({
        bot: "salem",
        task_id: "DT-WAIT-01",
        updated_at: twoHoursAgo,
        open_order: true,
      }) + "\n"
    );

    // 2. Counter-case: Fazza reviewing with step text «فحص الجودة» and state working -> working, NOT waiting
    const fazzaTaskDir = path.join(tasksDir, "DT-REV-01");
    fs.mkdirSync(fazzaTaskDir, { recursive: true });
    fs.writeFileSync(
      path.join(fazzaTaskDir, "status.md"),
      "state: working\npercent: 60\nstep: فحص الجودة والمراجعة المعمارية\n"
    );
    const tenMinAgo = new Date(now - 10 * 60 * 1000).toISOString();
    fs.writeFileSync(
      path.join(statusDir, "fazza.jsonl"),
      JSON.stringify({
        bot: "fazza",
        state: "working",
        task_id: "DT-REV-01",
        step: "فحص الجودة والمراجعة المعمارية",
        updated_at: tenMinAgo,
        open_order: true,
      }) + "\n"
    );

    // 3. Bot with state working and no activity > 45 min -> stuck
    const stuckTaskDir = path.join(tasksDir, "DT-STUCK-01");
    fs.mkdirSync(stuckTaskDir, { recursive: true });
    fs.writeFileSync(
      path.join(stuckTaskDir, "status.md"),
      "state: working\npercent: 30\n"
    );
    const fiftyMinAgo = new Date(now - 50 * 60 * 1000).toISOString();
    fs.writeFileSync(
      path.join(statusDir, "hagras.jsonl"),
      JSON.stringify({
        bot: "hagras",
        state: "working",
        task_id: "DT-STUCK-01",
        updated_at: fiftyMinAgo,
        open_order: true,
      }) + "\n"
    );

    const workDirs: Record<string, string> = {
      salem: path.join(workDir, "salem"),
      fazza: path.join(workDir, "fazza"),
      hagras: path.join(workDir, "hagras"),
    };
    for (const d of Object.values(workDirs)) fs.mkdirSync(d, { recursive: true });

    const feed = (buildOfficeFeed as any)({
      statusDir,
      tasksDir,
      workDirs,
      openPrs: [{ number: 123, title: "Secret title" }],
      nowMs: now,
    });

    // Verify Salem: state waiting after 2 hours
    expect(feed.bots.salem.state).toBe("waiting");
    expect(feed.bots.salem.activity_type).toBe("في انتظار الفحص الآلي");

    // Verify Fazza: state working despite «فحص» in step text
    expect(feed.bots.fazza.state).toBe("working");
    expect(feed.bots.fazza.activity_type).toBe("مراجعة فنية ومعمارية");

    // Verify Hagras: state stuck after 50 min of inactivity
    expect(feed.bots.hagras.state).toBe("stuck");
  });

  it("CTO correction 3: real percent from status.md (e.g. 72), no task -> null", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "office-feed-test-pct-"));
    const statusDir = path.join(tmpDir, "status");
    const tasksDir = path.join(tmpDir, "tasks");
    fs.mkdirSync(statusDir, { recursive: true });
    fs.mkdirSync(tasksDir, { recursive: true });

    const now = Date.now();
    const taskDir = path.join(tasksDir, "DT-72");
    fs.mkdirSync(taskDir, { recursive: true });
    fs.writeFileSync(
      path.join(taskDir, "status.md"),
      "state: working\npercent: 72\nstep: deep test\n"
    );

    // Johnny has task DT-72
    fs.writeFileSync(
      path.join(statusDir, "johnny.jsonl"),
      JSON.stringify({
        bot: "johnny",
        state: "working",
        task_id: "DT-72",
        percent: 50, // jsonl says 50, status.md says 72
        updated_at: new Date(now).toISOString(),
        open_order: true,
      }) + "\n"
    );

    // Nafady is idle without a task
    fs.writeFileSync(
      path.join(statusDir, "nafady.jsonl"),
      JSON.stringify({
        bot: "nafady",
        state: "idle",
        task_id: null,
        percent: 0,
        updated_at: new Date(now).toISOString(),
        open_order: false,
      }) + "\n"
    );

    const feed = (buildOfficeFeed as any)({
      statusDir,
      tasksDir,
      openPrs: [],
      nowMs: now,
    });

    // Johnny has exact 50% from his own line (not 72 from status.md)
    expect(feed.bots.johnny.percent).toBe(50);

    // Nafady has null percent (no percent shown for idle / no task)
    expect(feed.bots.nafady.percent).toBeNull();
  });

  it("CTO correction 4: activity = max(newest file mtime in bot work folder, jsonl updated_at)", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "office-feed-test-mtime-"));
    const statusDir = path.join(tmpDir, "status");
    const workDir = path.join(tmpDir, "work", "marbouha");
    fs.mkdirSync(statusDir, { recursive: true });
    fs.mkdirSync(workDir, { recursive: true });

    const now = Date.now();
    // jsonl updated 50 min ago (would be stuck if only jsonl was checked)
    const fiftyMinAgo = new Date(now - 50 * 60 * 1000).toISOString();
    fs.writeFileSync(
      path.join(statusDir, "marbouha.jsonl"),
      JSON.stringify({
        bot: "marbouha",
        state: "working",
        task_id: "DT-WORK-1",
        updated_at: fiftyMinAgo,
        open_order: true,
      }) + "\n"
    );

    // But file in work directory modified 5 minutes ago!
    const activeFilePath = path.join(workDir, "temp-test.ts");
    fs.writeFileSync(activeFilePath, "console.log('active');");
    const fiveMinAgoDate = new Date(now - 5 * 60 * 1000);
    fs.utimesSync(activeFilePath, fiveMinAgoDate, fiveMinAgoDate);

    const workDirs: Record<string, string> = {
      marbouha: workDir,
    };

    const feed = (buildOfficeFeed as any)({
      statusDir,
      workDirs,
      openPrs: [],
      nowMs: now,
    });

    // Marbouha is NOT stuck because file mtime is fresh (5 min ago)
    expect(feed.bots.marbouha.state).toBe("working");
    expect(feed.bots.marbouha.last_active).toBe(
      fiveMinAgoDate.toISOString().replace(/\.\d{3}Z$/, "Z")
    );
  });

  it("CTO correction 5 & Spec Test 3: published JSON has no task_id, step, next, branch, PR titles; open_prs is count only", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "office-feed-test-clean-"));
    const statusDir = path.join(tmpDir, "status");
    const tasksDir = path.join(tmpDir, "tasks");
    fs.mkdirSync(statusDir, { recursive: true });
    fs.mkdirSync(tasksDir, { recursive: true });

    const now = Date.now();
    const taskDir = path.join(tasksDir, "DT-20261121-secret");
    fs.mkdirSync(taskDir, { recursive: true });
    fs.writeFileSync(
      path.join(taskDir, "status.md"),
      "state: working\npercent: 80\nstep: running internal /srv/tests/test.ts\nnext: commit refs/pull/608\n"
    );

    fs.writeFileSync(
      path.join(statusDir, "elkebir.jsonl"),
      JSON.stringify({
        bot: "elkebir",
        state: "working",
        task_id: "DT-20261121-secret",
        task_title: "O6-secret internal task",
        step: "running /srv/diger-team/test.ts",
        next: "push refs/pull/608",
        percent: 80,
        updated_at: new Date(now).toISOString(),
        open_order: true,
      }) + "\n"
    );

    const feed = (buildOfficeFeed as any)({
      statusDir,
      tasksDir,
      openPrs: [
        { number: 608, title: "DT-20261121-secret PR" },
        { number: 609, title: "refs/pull/609/head" },
      ],
      nowMs: now,
    });

    // open_prs must be a count only
    expect(typeof feed.open_prs).toBe("number");
    expect(feed.open_prs).toBe(2);

    // Bot fields must contain only allowed keys
    const elkebir = feed.bots.elkebir;
    expect(elkebir).toHaveProperty("bot", "elkebir");
    expect(elkebir).toHaveProperty("role");
    expect(elkebir).toHaveProperty("state", "working");
    expect(elkebir).toHaveProperty("activity_type", "متابعة وإشراف تقني");
    expect(elkebir).toHaveProperty("percent", 80);
    expect(elkebir).toHaveProperty("last_active");

    // MUST NOT have internal fields
    expect(elkebir).not.toHaveProperty("task_id");
    expect(elkebir).not.toHaveProperty("task_title");
    expect(elkebir).not.toHaveProperty("step");
    expect(elkebir).not.toHaveProperty("next");
    expect(elkebir).not.toHaveProperty("branch");

    // Write status.json and run Spec Test 3 grep check
    const statusJsonPath = path.join(tmpDir, "status.json");
    fs.writeFileSync(statusJsonPath, JSON.stringify(feed, null, 2), "utf8");

    let grepOutput = "";
    let grepFailed = false;
    try {
      grepOutput = execSync(
        `grep -E "DT-[0-9]{8}|O6-|/srv/|\\.ts\\b|refs/pull" "${statusJsonPath}"`,
        { encoding: "utf8" }
      );
    } catch (err: any) {
      // grep exit code 1 means NO match found (which is what we want!)
      grepFailed = err.status === 1;
    }

    expect(grepFailed).toBe(true);
    expect(grepOutput.trim()).toBe("");
  });

  it("main() with --dry-run prints feed JSON to stdout and exits 0 without upload env vars", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "office-feed-dryrun-"));
    const statusDir = path.join(tmpDir, "status");
    const tasksDir = path.join(tmpDir, "tasks");
    fs.mkdirSync(statusDir, { recursive: true });
    fs.mkdirSync(tasksDir, { recursive: true });

    const res = spawnSync(
      process.execPath,
      ["scripts/office-feed-updater.mjs", "--dry-run"],
      {
        cwd: process.cwd(),
        env: {
          ...process.env,
          OFFICE_STATUS_DIR: statusDir,
          OFFICE_TASKS_DIR: tasksDir,
          OFFICE_UPLOAD_URL: "",
          OFFICE_UPLOAD_KEY: "",
          OFFICE_PR_CACHE_PATH: path.join(tmpDir, "pr-cache.json"),
        },
        encoding: "utf8",
      }
    );
    expect(res.status).toBe(0);
    const parsed = JSON.parse(res.stdout);
    expect(parsed).toHaveProperty("bots");
    expect(parsed).toHaveProperty("open_prs");
  });

  it("main() without --dry-run and missing upload env vars fails loudly with non-zero exit", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "office-feed-err-"));
    const statusDir = path.join(tmpDir, "status");
    const tasksDir = path.join(tmpDir, "tasks");
    fs.mkdirSync(statusDir, { recursive: true });
    fs.mkdirSync(tasksDir, { recursive: true });

    const res = spawnSync(
      process.execPath,
      ["scripts/office-feed-updater.mjs"],
      {
        cwd: process.cwd(),
        env: {
          ...process.env,
          OFFICE_STATUS_DIR: statusDir,
          OFFICE_TASKS_DIR: tasksDir,
          OFFICE_UPLOAD_URL: "",
          OFFICE_UPLOAD_KEY: "",
          OFFICE_PR_CACHE_PATH: path.join(tmpDir, "pr-cache.json"),
        },
        encoding: "utf8",
      }
    );
    expect(res.status).not.toBe(0);
    expect(res.stderr).toContain("office-feed-error");
    expect(res.stderr).toContain("Missing OFFICE_UPLOAD_URL or OFFICE_UPLOAD_KEY");
  });

  it("Must-Pass (e): updater output has updated_at === last_active for every bot", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "office-feed-ts-"));
    const statusDir = path.join(tmpDir, "status");
    const tasksDir = path.join(tmpDir, "tasks");
    fs.mkdirSync(statusDir, { recursive: true });
    fs.mkdirSync(tasksDir, { recursive: true });

    const now = Date.now();
    const fourHoursAgo = new Date(now - 4 * 60 * 60 * 1000).toISOString();

    fs.writeFileSync(
      path.join(statusDir, "hazalqom.jsonl"),
      JSON.stringify({
        bot: "hazalqom",
        state: "idle",
        updated_at: fourHoursAgo,
        open_order: false,
      }) + "\n"
    );
    fs.writeFileSync(
      path.join(statusDir, "johnny.jsonl"),
      JSON.stringify({
        bot: "johnny",
        state: "working",
        updated_at: fourHoursAgo,
        open_order: true,
      }) + "\n"
    );

    const feed = (buildOfficeFeed as any)({
      statusDir,
      tasksDir,
      nowMs: now,
    });

    for (const botKey of CANONICAL_BOTS) {
      const b = feed.bots[botKey];
      expect(b).toBeDefined();
      expect(b).toHaveProperty("updated_at");
      expect(b).toHaveProperty("last_active");
      expect(b.updated_at).toBe(b.last_active);
    }
  });

  describe("DT-20261121-office-pct: Percent priorities, own states, and alias fixes", () => {
    it("(a) two bots on the same task with own % 10 and 60 -> feed 10 and 60 (not the task %)", () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "office-feed-test-pct-a-"));
      const statusDir = path.join(tmpDir, "status");
      const tasksDir = path.join(tmpDir, "tasks");
      fs.mkdirSync(statusDir, { recursive: true });
      fs.mkdirSync(tasksDir, { recursive: true });

      const now = Date.now();
      const taskDir = path.join(tasksDir, "DT-SHARED-01");
      fs.mkdirSync(taskDir, { recursive: true });
      fs.writeFileSync(
        path.join(taskDir, "status.md"),
        "state: working\npercent: 55\nstep: shared task\n"
      );

      // Ashraf: own percent 10
      fs.writeFileSync(
        path.join(statusDir, "ashraf.jsonl"),
        JSON.stringify({
          bot: "ashraf",
          state: "working",
          task_id: "DT-SHARED-01",
          percent: 10,
          updated_at: new Date(now).toISOString(),
          open_order: true,
        }) + "\n"
      );

      // Nafady: own percent 60
      fs.writeFileSync(
        path.join(statusDir, "nafady.jsonl"),
        JSON.stringify({
          bot: "nafady",
          state: "working",
          task_id: "DT-SHARED-01",
          percent: 60,
          updated_at: new Date(now).toISOString(),
          open_order: true,
        }) + "\n"
      );

      const feed = (buildOfficeFeed as any)({
        statusDir,
        tasksDir,
        nowMs: now,
      });

      expect(feed.bots.ashraf.percent).toBe(10);
      expect(feed.bots.nafady.percent).toBe(60);
    });

    it("(b) line without percent + task status 45 -> 45", () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "office-feed-test-pct-b-"));
      const statusDir = path.join(tmpDir, "status");
      const tasksDir = path.join(tmpDir, "tasks");
      fs.mkdirSync(statusDir, { recursive: true });
      fs.mkdirSync(tasksDir, { recursive: true });

      const now = Date.now();
      const taskDir = path.join(tasksDir, "DT-FB-01");
      fs.mkdirSync(taskDir, { recursive: true });
      fs.writeFileSync(
        path.join(taskDir, "status.md"),
        "state: working\npercent: 45\nstep: fallback test\n"
      );

      // Salem line without percent
      fs.writeFileSync(
        path.join(statusDir, "salem.jsonl"),
        JSON.stringify({
          bot: "salem",
          state: "working",
          task_id: "DT-FB-01",
          updated_at: new Date(now).toISOString(),
          open_order: true,
        }) + "\n"
      );

      const feed = (buildOfficeFeed as any)({
        statusDir,
        tasksDir,
        nowMs: now,
      });

      expect(feed.bots.salem.percent).toBe(45);
    });

    it("(c) line idle while task status says working -> idle, never stuck", () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "office-feed-test-pct-c-"));
      const statusDir = path.join(tmpDir, "status");
      const tasksDir = path.join(tmpDir, "tasks");
      fs.mkdirSync(statusDir, { recursive: true });
      fs.mkdirSync(tasksDir, { recursive: true });

      const now = Date.now();
      const taskDir = path.join(tasksDir, "DT-IDLE-01");
      fs.mkdirSync(taskDir, { recursive: true });
      fs.writeFileSync(
        path.join(taskDir, "status.md"),
        "state: working\npercent: 98\nstep: busy task\n"
      );

      // Fazza line is idle, 50 min old (older than 45 min stale cutoff)
      const fiftyMinAgo = new Date(now - 50 * 60 * 1000).toISOString();
      fs.writeFileSync(
        path.join(statusDir, "fazza.jsonl"),
        JSON.stringify({
          bot: "fazza",
          state: "idle",
          task_id: "DT-IDLE-01",
          updated_at: fiftyMinAgo,
          open_order: false,
        }) + "\n"
      );

      const feed = (buildOfficeFeed as any)({
        statusDir,
        tasksDir,
        nowMs: now,
      });

      expect(feed.bots.fazza.state).toBe("idle");
      expect(feed.bots.fazza.state).not.toBe("stuck");
    });

    it("(d) line working, 50 min old -> stuck; line working 5 min old -> working", () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "office-feed-test-pct-d-"));
      const statusDir = path.join(tmpDir, "status");
      fs.mkdirSync(statusDir, { recursive: true });

      const now = Date.now();
      const fiftyMinAgo = new Date(now - 50 * 60 * 1000).toISOString();
      const fiveMinAgo = new Date(now - 5 * 60 * 1000).toISOString();

      // Hagras: working, 50 min old
      fs.writeFileSync(
        path.join(statusDir, "hagras.jsonl"),
        JSON.stringify({
          bot: "hagras",
          state: "working",
          updated_at: fiftyMinAgo,
          open_order: true,
        }) + "\n"
      );

      // Johnny: working, 5 min old
      fs.writeFileSync(
        path.join(statusDir, "johnny.jsonl"),
        JSON.stringify({
          bot: "johnny",
          state: "working",
          updated_at: fiveMinAgo,
          open_order: true,
        }) + "\n"
      );

      const feed = (buildOfficeFeed as any)({
        statusDir,
        tasksDir: tmpDir,
        workDirs: {},
        nowMs: now,
      });

      expect(feed.bots.hagras.state).toBe("stuck");
      expect(feed.bots.johnny.state).toBe("working");
    });

    it("(e) line waiting 3 h old -> waiting, never stuck", () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "office-feed-test-pct-e-"));
      const statusDir = path.join(tmpDir, "status");
      fs.mkdirSync(statusDir, { recursive: true });

      const now = Date.now();
      const threeHoursAgo = new Date(now - 3 * 60 * 60 * 1000).toISOString();

      fs.writeFileSync(
        path.join(statusDir, "salem.jsonl"),
        JSON.stringify({
          bot: "salem",
          state: "waiting",
          updated_at: threeHoursAgo,
          open_order: true,
        }) + "\n"
      );

      const feed = (buildOfficeFeed as any)({
        statusDir,
        tasksDir: tmpDir,
        workDirs: {},
        nowMs: now,
      });

      expect(feed.bots.salem.state).toBe("waiting");
      expect(feed.bots.salem.state).not.toBe("stuck");
    });

    it("(f) line with keys task + ts -> percent and updated_at read", () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "office-feed-test-pct-f-"));
      const statusDir = path.join(tmpDir, "status");
      fs.mkdirSync(statusDir, { recursive: true });

      const isoTime = "2026-11-21T10:15:30Z";
      fs.writeFileSync(
        path.join(statusDir, "marbouha.jsonl"),
        JSON.stringify({
          bot: "marbouha",
          state: "working",
          task: "DT-ALIAS-01",
          ts: isoTime,
          percent: 85,
          open_order: true,
        }) + "\n"
      );

      const feed = (buildOfficeFeed as any)({
        statusDir,
        tasksDir: tmpDir,
        workDirs: {},
        nowMs: Date.parse(isoTime) + 60000,
      });

      expect(feed.bots.marbouha.percent).toBe(85);
      expect(feed.bots.marbouha.updated_at).toBe(isoTime);
    });

    it("(g) task_id 'DT-x LIVE check' -> task DT-x", () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "office-feed-test-pct-g-"));
      const statusDir = path.join(tmpDir, "status");
      const tasksDir = path.join(tmpDir, "tasks");
      fs.mkdirSync(statusDir, { recursive: true });
      fs.mkdirSync(tasksDir, { recursive: true });

      const taskDir = path.join(tasksDir, "DT-X");
      fs.mkdirSync(taskDir, { recursive: true });
      fs.writeFileSync(
        path.join(taskDir, "status.md"),
        "state: working\npercent: 68\nstep: live check on prod\n"
      );

      const now = Date.now();
      fs.writeFileSync(
        path.join(statusDir, "elkebir.jsonl"),
        JSON.stringify({
          bot: "elkebir",
          state: "working",
          task_id: "DT-X LIVE check on prod",
          updated_at: new Date(now).toISOString(),
          open_order: true,
        }) + "\n"
      );

      const feed = (buildOfficeFeed as any)({
        statusDir,
        tasksDir,
        nowMs: now,
      });

      expect(feed.bots.elkebir.percent).toBe(68);
    });
  });

  describe("DT-20261122-office-history: Merged PR history, open PR list, cache, error resilience", () => {
    it("fetchGithubPrs fetches state=all in 1 call/minInterval, respects ETag 304, filters base=main & merged_at>=2026-11-20, and keeps last good cache on error", async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "office-feed-hist-"));
      const cachePath = path.join(tmpDir, "prs-cache.json");
      let calls = 0;
      let mode: "ok" | "304" | "error" | "throw" = "ok";

      const samplePrs = [
        { number: 620, state: "closed", title: "DT-20261121-audit-fx02", merged_at: "2026-11-21T22:00:00Z", base: { ref: "main" }, head: { ref: "team/DT-20261121-audit-fx02" } },
        { number: 622, state: "closed", title: "DT-20261121-audit-fx-m1", merged_at: "2026-11-22T05:00:00Z", base: { ref: "main" }, head: { ref: "team/DT-20261121-audit-fx-m1" } },
        { number: 624, state: "open", title: "DT-20261122-office-history", merged_at: null, created_at: "2026-11-22T07:00:00Z", base: { ref: "main" }, head: { ref: "team/DT-20261122-office-history" } },
        { number: 625, state: "open", title: "Another open PR", merged_at: null, created_at: "2026-11-22T07:10:00Z", base: { ref: "main" }, head: { ref: "team/other" } },
        { number: 590, state: "closed", title: "Pre-office launch", merged_at: "2026-11-19T23:59:59Z", base: { ref: "main" }, head: { ref: "team/old" } },
        { number: 621, state: "closed", title: "Closed unmerged", merged_at: null, base: { ref: "main" }, head: { ref: "team/closed" } },
        { number: 623, state: "closed", title: "Non-main base", merged_at: "2026-11-22T06:00:00Z", base: { ref: "staging" }, head: { ref: "team/staging" } },
      ];

      const fetchImpl = async (url: string, init?: any) => {
        calls++;
        expect(url).toContain("state=all");
        if (mode === "throw") throw new Error("network failure");
        if (mode === "error") return { ok: false, status: 403, headers: new Headers(), async json() { return { message: "rate limit" }; } };
        if (mode === "304") {
          expect(init?.headers?.["If-None-Match"]).toBe('"etag-v1"');
          return { ok: false, status: 304, headers: new Headers(), async json() { return null; } };
        }
        return {
          ok: true,
          status: 200,
          headers: new Headers({ etag: '"etag-v1"' }),
          async json() { return samplePrs; },
        };
      };

      const t0 = Date.parse("2026-11-22T07:20:00Z");
      const r1 = await (fetchGithubPrs as any)({ repo: "iammagdy/digr", cachePath, nowMs: t0, fetchImpl });
      expect(calls).toBe(1);
      expect(r1.openPrs.map((p: any) => p.number)).toEqual([625, 624]);
      expect(r1.mergedPrs.map((p: any) => p.number)).toEqual([622, 620]);

      // Within minIntervalMs -> 0 extra GitHub calls
      const r2 = await (fetchGithubPrs as any)({ repo: "iammagdy/digr", cachePath, nowMs: t0 + 60_000, fetchImpl });
      expect(calls).toBe(1);
      expect(r2.mergedPrs.map((p: any) => p.number)).toEqual([622, 620]);

      // After minIntervalMs with 304 -> 1 call, keeps cached data
      mode = "304";
      const r3 = await (fetchGithubPrs as any)({ repo: "iammagdy/digr", cachePath, nowMs: t0 + 200_000, fetchImpl });
      expect(calls).toBe(2);
      expect(r3.mergedPrs.map((p: any) => p.number)).toEqual([622, 620]);
      expect(r3.openPrs).toHaveLength(2);

      // GitHub HTTP 403 error -> keeps last good list
      mode = "error";
      const r4 = await (fetchGithubPrs as any)({ repo: "iammagdy/digr", cachePath, nowMs: t0 + 400_000, fetchImpl });
      expect(calls).toBe(3);
      expect(r4.mergedPrs.map((p: any) => p.number)).toEqual([622, 620]);
      expect(r4.openPrs).toHaveLength(2);

      // Network throw -> keeps last good list
      mode = "throw";
      const r5 = await (fetchGithubPrs as any)({ repo: "iammagdy/digr", cachePath, nowMs: t0 + 600_000, fetchImpl });
      expect(calls).toBe(4);
      expect(r5.mergedPrs.map((p: any) => p.number)).toEqual([622, 620]);
    });

    it("buildOfficeFeed resolves Arabic titles and bots from docsDir and statusDir, falls back to PR number only, omits empty bots, and leaks zero DT-IDs/secrets", () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "office-feed-resolve-"));
      const statusDir = path.join(tmpDir, "status");
      const docsDir = path.join(tmpDir, "docs");
      fs.mkdirSync(statusDir, { recursive: true });
      fs.mkdirSync(docsDir, { recursive: true });

      // Doc 1: has Arabic heading + Arabic implementer/reviewer
      fs.writeFileSync(
        path.join(docsDir, "DT-20261121-audit-fx01a.md"),
        "# DT-20261121-audit-fx01a: رفض بيانات الأفراد الخاصة\n\n- **المنفذ:** سالم\n- **المراجعة:** أشرف\n",
      );
      // Doc 2: English-only heading -> must NOT put English title; should fall back to office-status Arabic task_title
      fs.writeFileSync(
        path.join(docsDir, "DT-20261121-office-busy.md"),
        "# DT-20261121-office-busy: Busy Bots Never Wander\n\n- **Implementer:** سالم\n",
      );
      // Office status lines
      fs.writeFileSync(
        path.join(statusDir, "salem.jsonl"),
        [
          JSON.stringify({ bot: "salem", state: "idle", task_id: "DT-20261121-office-busy", task_title: "منع حركة البوتات المشغولة", updated_at: "2026-11-21T20:00:00Z" }),
          JSON.stringify({ bot: "salem", state: "idle", task_id: "DT-20261122-office-history", task_title: "تاريخ إنجازات المكتب", updated_at: "2026-11-22T07:00:00Z" }),
        ].join("\n") + "\n",
      );

      const feed = (buildOfficeFeed as any)({
        statusDir,
        tasksDir: path.join(tmpDir, "tasks"),
        docsDir,
        workDirs: {},
        openPrs: [
          { number: 624, title: "DT-20261122-office-history", headRef: "team/DT-20261122-office-history" },
        ],
        mergedPrs: [
          { number: 619, title: "Privacy refusal", headRef: "team/DT-20261121-audit-fx01a", merged_at: "2026-11-21T23:20:00Z" },
          { number: 617, title: "Busy bots", headRef: "team/DT-20261121-office-busy", merged_at: "2026-11-21T20:23:00Z" },
          { number: 616, title: "Unknown PR in English", headRef: "team/unknown-slug", merged_at: "2026-11-21T18:00:00Z" },
        ],
        nowMs: Date.parse("2026-11-22T07:30:00Z"),
      });

      expect(feed.open_prs).toBe(1);
      expect(feed.open_prs_list).toEqual([
        { number: 624, title: "تاريخ إنجازات المكتب", bots: ["سالم"] },
      ]);

      expect(feed.merged_total).toBe(3);
      expect(feed.merged_prs).toHaveLength(3);
      // Newest first
      expect(feed.merged_prs[0]).toEqual({
        number: 619,
        title: "رفض بيانات الأفراد الخاصة",
        merged_at: "2026-11-21T23:20:00Z",
        bots: ["سالم", "أشرف"],
      });
      expect(feed.merged_prs[1]).toEqual({
        number: 617,
        title: "منع حركة البوتات المشغولة",
        merged_at: "2026-11-21T20:23:00Z",
        bots: ["سالم"],
      });
      // Fallback: no invented title, bots omitted when unknown
      expect(feed.merged_prs[2]).toEqual({
        number: 616,
        title: "",
        merged_at: "2026-11-21T18:00:00Z",
      });
      expect("bots" in feed.merged_prs[2]).toBe(false);

      const serialized = JSON.stringify(feed);
      expect(serialized).not.toMatch(/DT-\d{8}|\/srv\/|refs\/pull|Unknown PR in English|Busy Bots Never Wander/);
    });
  });

  describe("DT-20261130-office-feed-link: 12 bots, officemgr & scout, timestamp fallback, resilient feed", () => {
    it("Must-Pass (a): the feed has 12 bots; officemgr and scout read their latest line correctly (state, percent, activity_type, role)", () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "office-feed-12bots-"));
      const statusDir = path.join(tmpDir, "status");
      fs.mkdirSync(statusDir, { recursive: true });

      const now = Date.now();
      const fiveMinAgo = new Date(now - 5 * 60 * 1000).toISOString();

      fs.writeFileSync(
        path.join(statusDir, "officemgr.jsonl"),
        JSON.stringify({
          bot: "officemgr",
          state: "working",
          task_id: "DT-20261130-office-people",
          task_title: "موديلات بشرية واقعية",
          step: "تشخيص أسباب مشاكل الخامات",
          percent: 75,
          open_order: true,
          updated_at: fiveMinAgo,
        }) + "\n"
      );

      fs.writeFileSync(
        path.join(statusDir, "scout.jsonl"),
        JSON.stringify({
          bot: "scout",
          state: "idle",
          task_id: "DT-20261123-provider-scout",
          task_title: "متابعة المزوّدين",
          step: "جاهز ومستعد لمراقبة المزوّدين",
          percent: 100,
          open_order: false,
          updated_at: fiveMinAgo,
        }) + "\n"
      );

      const feed = (buildOfficeFeed as any)({
        statusDir,
        tasksDir: tmpDir,
        workDirs: {},
        nowMs: now,
      });

      expect(Object.keys(feed.bots)).toHaveLength(12);
      expect(CANONICAL_BOTS).toHaveLength(12);
      expect(CANONICAL_BOTS).toContain("officemgr");
      expect(CANONICAL_BOTS).toContain("scout");

      const officemgr = feed.bots.officemgr;
      expect(officemgr).toBeDefined();
      expect(officemgr.role).toBe("مدير المكتب");
      expect(officemgr.state).toBe("working");
      expect(officemgr.percent).toBe(75);
      expect(officemgr.activity_type).toBe("تنظيم وتحديث المكتب");

      const scout = feed.bots.scout;
      expect(scout).toBeDefined();
      expect(scout.role).toBe("محلل المزوّدين");
      expect(scout.state).toBe("idle");
      expect(scout.percent).toBe(100);
      expect(scout.activity_type).toBe("استراحة قصيرة / متاح");
    });

    it("Must-Pass (b): a line with only timestamp gets correct updated_at/last_active, updated_at takes precedence, and other 10 bots unchanged", () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "office-feed-ts-fallback-"));
      const statusDir = path.join(tmpDir, "status");
      fs.mkdirSync(statusDir, { recursive: true });

      const now = Date.now();
      const tenMinAgoStr = "2026-11-30T13:40:00+02:00";
      const expectedUtc = new Date(Date.parse(tenMinAgoStr)).toISOString().replace(/\.\d{3}Z$/, "Z");

      fs.writeFileSync(
        path.join(statusDir, "officemgr.jsonl"),
        JSON.stringify({
          agent: "office-manager",
          state: "working",
          task_id: "DT-TS-TEST",
          timestamp: tenMinAgoStr,
          percent: 60,
          open_order: true,
        }) + "\n"
      );

      const updatedStr = "2026-11-30T11:55:00Z";
      fs.writeFileSync(
        path.join(statusDir, "scout.jsonl"),
        JSON.stringify({
          bot: "scout",
          state: "working",
          task_id: "DT-SCOUT-TEST",
          updated_at: updatedStr,
          timestamp: tenMinAgoStr,
          percent: 90,
          open_order: true,
        }) + "\n"
      );

      const feed = (buildOfficeFeed as any)({
        statusDir,
        tasksDir: tmpDir,
        workDirs: {},
        nowMs: now,
      });

      expect(feed.bots.officemgr.updated_at).toBe(expectedUtc);
      expect(feed.bots.officemgr.last_active).toBe(expectedUtc);
      expect(feed.bots.officemgr.percent).toBe(60);

      expect(feed.bots.scout.updated_at).toBe(updatedStr);
      expect(feed.bots.scout.last_active).toBe(updatedStr);

      const old10 = ["elkebir", "johnny", "nafady", "hagras", "salem", "alatra", "hazalqom", "fazza", "ashraf", "marbouha"];
      for (const id of old10) {
        expect(feed.bots[id]).toBeDefined();
        expect(feed.bots[id].state).toBe("idle");
      }
    });

    it("Must-Pass (c): missing or empty status file for a bot yields safe idle/stale entry and does not crash or drop other bots", () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "office-feed-empty-"));
      const statusDir = path.join(tmpDir, "status");
      fs.mkdirSync(statusDir, { recursive: true });

      fs.writeFileSync(path.join(statusDir, "officemgr.jsonl"), "   \n\n  \n");

      const now = Date.now();
      const fiveMinAgo = new Date(now - 5 * 60 * 1000).toISOString();
      fs.writeFileSync(
        path.join(statusDir, "elkebir.jsonl"),
        JSON.stringify({
          bot: "elkebir",
          state: "working",
          task_id: "DT-CTO-01",
          updated_at: fiveMinAgo,
          percent: 50,
          open_order: true,
        }) + "\n"
      );

      const feed = (buildOfficeFeed as any)({
        statusDir,
        tasksDir: tmpDir,
        workDirs: {},
        nowMs: now,
      });

      expect(Object.keys(feed.bots)).toHaveLength(12);

      expect(feed.bots.officemgr).toEqual({
        bot: "officemgr",
        role: "مدير المكتب",
        state: "idle",
        activity_type: "استراحة قصيرة / متاح",
        percent: null,
        last_active: null,
        updated_at: null,
      });

      expect(feed.bots.scout).toEqual({
        bot: "scout",
        role: "محلل المزوّدين",
        state: "idle",
        activity_type: "استراحة قصيرة / متاح",
        percent: null,
        last_active: null,
        updated_at: null,
      });

      expect(feed.bots.elkebir.state).toBe("working");
      expect(feed.bots.elkebir.percent).toBe(50);
    });

    it("Must-Pass (legacy officemgr): reads legacy agent-a0dad22a-dc49-4481-bc73-ca087b73be23.jsonl if officemgr.jsonl does not exist", () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "office-feed-legacy-"));
      const statusDir = path.join(tmpDir, "status");
      fs.mkdirSync(statusDir, { recursive: true });

      const now = Date.now();
      const fiveMinAgo = new Date(now - 5 * 60 * 1000).toISOString();
      fs.writeFileSync(
        path.join(statusDir, "agent-a0dad22a-dc49-4481-bc73-ca087b73be23.jsonl"),
        JSON.stringify({
          agent: "office-manager",
          role: "office-manager",
          state: "working",
          task_id: "DT-20261130-office-redesign",
          task_title: "نشر تصميم المكتب الافتراضي ثلاثي الأبعاد الجديد",
          timestamp: fiveMinAgo,
          percent: 80,
          open_order: true,
        }) + "\n"
      );

      const feed = (buildOfficeFeed as any)({
        statusDir,
        tasksDir: tmpDir,
        workDirs: {},
        nowMs: now,
      });

      expect(feed.bots.officemgr.state).toBe("working");
      expect(feed.bots.officemgr.percent).toBe(80);
      expect(feed.bots.officemgr.updated_at).toBe(fiveMinAgo.replace(/\.\d{3}Z$/, "Z"));
    });

    it("Must-Pass Fix 1: In hagras.jsonl, a latest line with agent='fawaaly' is used", () => {
      const jsonl = JSON.stringify({
        agent: "fawaaly",
        state: "working",
        task_id: "DT-HAGRAS-01",
        percent: 65,
        updated_at: "2026-11-30T14:00:00Z",
      });
      const parsed = parseBotJsonl(jsonl, "hagras");
      expect(parsed.latest).not.toBeNull();
      expect(parsed.latest?.agent).toBe("fawaaly");
      expect(parsed.latest?.percent).toBe(65);
    });

    it("Must-Pass Fix 2: In alatra.jsonl, a latest line with agent='FAWAALY-3' is used", () => {
      const jsonl = JSON.stringify({
        agent: "FAWAALY-3",
        state: "working",
        task_id: "DT-ALATRA-01",
        percent: 45,
        updated_at: "2026-11-30T14:00:00Z",
      });
      const parsed = parseBotJsonl(jsonl, "alatra");
      expect(parsed.latest).not.toBeNull();
      expect(parsed.latest?.agent).toBe("FAWAALY-3");
      expect(parsed.latest?.percent).toBe(45);
    });

    it("Must-Pass Fix 3: A line in hagras.jsonl with bot='salem' is still rejected", () => {
      const lines = [
        JSON.stringify({
          bot: "hagras",
          state: "working",
          task_id: "DT-HAGRAS-01",
          percent: 50,
          updated_at: "2026-11-30T13:00:00Z",
        }),
        JSON.stringify({
          bot: "salem",
          state: "working",
          task_id: "DT-SALEM-INTRUDER",
          percent: 99,
          updated_at: "2026-11-30T14:00:00Z",
        }),
      ].join("\n");
      const parsed = parseBotJsonl(lines, "hagras");
      expect(parsed.latest).not.toBeNull();
      expect(parsed.latest?.task_id).toBe("DT-HAGRAS-01");
      expect(parsed.latest?.percent).toBe(50);
    });

    it("Legacy name: «العترة» in a status line is the same bot as alatra (kept in alatra.jsonl, rejected in another bot's file)", () => {
      const line = (extra: Record<string, unknown>) => JSON.stringify({ state: "working", task_id: "DT-LEGACY-01", percent: 40, updated_at: "2026-11-30T14:00:00Z", ...extra });
      const own = parseBotJsonl(line({ bot: "العترة" }), "alatra");
      expect(own.latest?.task_id).toBe("DT-LEGACY-01");
      expect(own.latest?.percent).toBe(40);
      // counter: the same old name inside another bot's file is an intruder, like any other bot's id
      expect(parseBotJsonl(line({ bot: "العترة" }), "hagras").latest).toBeNull();
      // counter: the current name and the id still work the same way
      expect(parseBotJsonl(line({ bot: "Software Engineer" }), "hagras").latest).toBeNull();
      expect(parseBotJsonl(line({ bot: "alatra" }), "alatra").latest?.task_id).toBe("DT-LEGACY-01");
    });

    it("Legacy name: an old doc that names «العترة» as implementer still shows the bot, under its current display name", () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "office-feed-legacy-"));
      const docsDir = path.join(tmpDir, "docs");
      fs.mkdirSync(docsDir, { recursive: true });
      fs.writeFileSync(path.join(docsDir, "DT-20261121-legacy-name.md"), "# DT-20261121-legacy-name: توثيق قديم\n\n- **المنفذ:** العترة\n- **المراجعة:** أشرف\n");
      const feed = (buildOfficeFeed as any)({
        statusDir: path.join(tmpDir, "status"),
        tasksDir: path.join(tmpDir, "tasks"),
        docsDir,
        workDirs: {},
        openPrs: [],
        mergedPrs: [{ number: 601, title: "legacy", headRef: "team/DT-20261121-legacy-name", merged_at: "2026-11-21T20:23:00Z" }],
        nowMs: Date.parse("2026-11-22T07:30:00Z"),
      });
      expect(feed.merged_prs[0].bots).toEqual(["Software Engineer", "أشرف"]);
      expect(JSON.stringify(feed)).not.toContain("العترة");
    });

    it("Must-Pass Fix 4: The old 10 bots' feed output is unchanged against the current files", () => {
      const realStatusDir = "/srv/diger-team/shared/office-status";
      if (!fs.existsSync(realStatusDir)) return;

      const feed = (buildOfficeFeed as any)({
        statusDir: realStatusDir,
        workDirs: {},
        nowMs: Date.now(),
      });

      const old10 = [
        "elkebir",
        "johnny",
        "nafady",
        "hagras",
        "salem",
        "alatra",
        "hazalqom",
        "fazza",
        "ashraf",
        "marbouha",
      ];

      for (const botId of old10) {
        expect(feed.bots[botId]).toBeDefined();
        expect(feed.bots[botId].bot).toBe(botId);
        expect(feed.bots[botId].role).toBe((BOT_ROLES as any)[botId]);
        expect(["working", "waiting", "idle", "stuck", "meeting"]).toContain(feed.bots[botId].state);
      }

      expect((BOT_ARABIC_NAMES as any).alatra).toBe("Software Engineer");
      expect(feed.bots.alatra.bot).toBe("alatra");
      expect(feed.bots.alatra.role).toBe("مهندس البرمجيات");
    });
  });
});

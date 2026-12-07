import { existsSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import vm from "node:vm";
import { gzipSync } from "node:zlib";
import postcss from "postcss";
import { describe, expect, it } from "vitest";
import nextConfig from "../next.config.mjs";
import robots from "../src/app/robots";
import sitemap from "../src/app/sitemap";

const EXPECTED_FEED_KEYS = [
  "elkebir",
  "johnny",
  "nafady",
  "hagras",
  "salem",
  "alatra",
  "fazza",
  "ashraf",
  "marbouha",
  "hazalqom",
  "officemgr",
  "scout",
];
const EXPECTED_FEED_URL = "https://pfinlfaqwnytesedchik.supabase.co/storage/v1/object/public/office-status/status.json";

function parsePeopleFromHtml(html: string): any[] {
  const pStart = html.indexOf("var PEOPLE = [");
  const pEnd = html.indexOf("];", pStart) + 2;
  const pCode = html.slice(pStart, pEnd);
  const ctx = vm.createContext({ Math });
  return vm.runInContext(pCode + "; PEOPLE;", ctx);
}

function createOfficeFrameHarness(overrides: Record<string, unknown> = {}) {
  const html = readFileSync("public/office/index.html", "utf8");
  const layoutStart = html.indexOf("function layoutIfNeeded()");
  const layoutEnd = html.indexOf("\n        /* ----- resize ----- */", layoutStart);
  const frameStart = html.indexOf("function scheduleFrame()");
  const visibilityStart = html.indexOf('document.addEventListener("visibilitychange", function () {', frameStart);
  const visibilityEnd = html.indexOf("\n        scheduleFrame();", visibilityStart);
  if ([layoutStart, frameStart, visibilityStart].some((index) => index < 0) ||
      layoutEnd <= layoutStart || visibilityEnd <= visibilityStart) {
    throw new Error("office frame scheduling or overlay layout is missing");
  }

  const callbacks: Array<() => void> = [];
  const listeners: Record<string, () => void> = {};
  const events: string[] = [];
  const person = { name: "person" };
  const activePos = { person: { hx: 0, hy: 2, hz: -1, fx: 0, fz: 0 } };
  const cur = { theta: 0, phi: 0.8, radius: 33, tx: 0, ty: 0, tz: 0 };
  const goal = { ...cur };
  const lastLayoutCamera = { ...cur };
  const lastLayoutPeople = { person: { ...activePos.person } };
  const ctx = vm.createContext({
    document: {
      hidden: false,
      addEventListener: (name: string, listener: () => void) => { listeners[name] = listener; },
    },
    window: { setTimeout: () => undefined },
    requestAnimationFrame: (callback: () => void) => callbacks.push(callback),
    frameScheduled: false,
    frameNo: 0,
    animationClock: { getDelta: () => 0.01, elapsedTime: 1 },
    subAcc: 0,
    SUB_DT: 1 / 60,
    updateLife: () => undefined,
    updatePickablePositions: () => undefined,
    updateMonitorGlow: () => undefined,
    glbTick: () => undefined,
    O: { PEOPLE: [person], sim: { person: { mode: "desk" } }, getTracked: () => null },
    activePos,
    cur,
    goal,
    camera: { position: { set: () => undefined }, lookAt: () => undefined },
    renderer: { render: () => events.push("render") },
    scene: {},
    REDUCED: true,
    modelLoadingStarted: true,
    layoutDirty: false,
    lastLayoutAt: 0,
    lastLayoutCamera,
    lastLayoutPeople,
    layoutOverlays: () => {
      events.push("layout");
      ctx.layoutDirty = false;
      Object.assign(lastLayoutCamera, cur);
      Object.assign(lastLayoutPeople.person, activePos.person);
    },
    reportFrameError: (error: unknown) => { throw error; },
    performance: { now: () => 0 },
    governor: { step: () => -1, lastTs: 0 },
    tier: { idleFps: 0, activeFps: 0, shadowEvery: 1 },
    pointers: new Map(),
    applyQualityTier: () => undefined,
    officeDiag: { errSeq: 0, frameOk: () => undefined },
    diagPanel: null,
    Math,
    ...overrides,
  });
  vm.runInContext(
    `${html.slice(layoutStart, layoutEnd)}\n` +
      `${html.slice(frameStart, visibilityStart)}\n` +
      `${html.slice(visibilityStart, visibilityEnd)}`,
    ctx,
  );

  return {
    callbacks,
    ctx,
    events,
    listeners,
    renderFrame(timestamp?: number) {
      const callback = (callbacks.shift() as ((ts?: number) => void) | undefined);
      if (!callback) throw new Error("no animation frame was scheduled");
      callback(timestamp);
    },
    scheduleFrame() {
      vm.runInContext("scheduleFrame()", ctx);
    },
  };
}

function createOfficeOverlayRelaxationHarness() {
  const html = readFileSync("public/office/index.html", "utf8");
  const start = html.indexOf("var OVERLAY_GAP =");
  const end = html.indexOf("\n        var layoutDirty", start);
  if (start < 0 || end <= start) throw new Error("office overlay relaxation is missing");
  const ctx = vm.createContext({ window: {}, Math });
  vm.runInContext(html.slice(start, end), ctx);
  return ctx;
}

function relaxOfficeOverlays(
  anchors: Array<{ kind: string; name: string; ax: number; ay: number; w: number; h: number }>,
  width: number,
  height: number,
  minTop: number,
) {
  const harness = createOfficeOverlayRelaxationHarness();
  return vm.runInContext(
    `const rects = ${JSON.stringify(anchors)}.map((rect) => ({ ...rect, cx: rect.ax, cy: rect.ay }));` +
      `relaxOverlays(rects, ${width}, ${height}, ${minTop});` +
      "({ rects, collisions: window.__labelCollisions });",
    harness,
  ) as {
    rects: Array<{ kind: string; name: string; ax: number; ay: number; cx: number; cy: number; w: number; h: number }>;
    collisions: number;
  };
}

function createOfficeRelaxStream(width: number, height: number, minTop: number) {
  const harness = createOfficeOverlayRelaxationHarness();
  return (anchors: Array<{ kind: string; name: string; ax: number; ay: number; w: number; h: number }>) =>
    vm.runInContext(
      "(() => { const rects = " + JSON.stringify(anchors) + ".map((rect) => ({ ...rect, cx: rect.ax, cy: rect.ay }));" +
        `relaxOverlays(rects, ${width}, ${height}, ${minTop});` +
        "return { rects, collisions: window.__labelCollisions }; })();",
      harness,
    ) as {
      rects: Array<{ kind: string; name: string; ax: number; ay: number; cx: number; cy: number; w: number; h: number }>;
      collisions: number;
    };
}

function officeLoaderCode(html: string): string {
  const start = html.indexOf("var glbCache = {};");
  const end = html.indexOf("\n        O.glbChars = glbChars;", start);
  if (start < 0 || end <= start) throw new Error("office GLB loader is missing");
  return html.slice(start, end);
}

function createOfficeLoaderHarness(
  options: {
    responseForUrl?: (url: string) => { ok: boolean; status: number; bytes: Uint8Array };
    throwBuildForPerson?: string;
  } = {},
) {
  const validGlb = Buffer.from([0x67, 0x6c, 0x54, 0x46, 0x02, 0x00, 0x00, 0x00]);
  const people = EXPECTED_FEED_KEYS.map((key) => ({ name: key, model: `./models/${key}.glb.gz` }));
  const timers: Array<() => void> = [];
  const warnings: unknown[][] = [];
  const errorBox = { hidden: true, textContent: "" };
  let parseCount = 0;
  let buildFailureThrown = false;
  const consoleStub = { warn: (...args: unknown[]) => warnings.push(args) };

  class GLTFLoader {
    setMeshoptDecoder() {}
    parse(data: ArrayBuffer, _basePath: string, resolve: (gltf: unknown) => void, reject: (error: Error) => void) {
      parseCount++;
      const bytes = new Uint8Array(data);
      if (String.fromCharCode(...bytes.slice(0, 4)) !== "glTF") {
        reject(new Error("not a binary glTF"));
        return;
      }
      resolve({ scene: { clone: () => ({}) }, animations: [] });
    }
  }

  const defaultResponse = () => ({ ok: true, status: 200, bytes: gzipSync(validGlb) });
  const ctx = vm.createContext({
    Blob,
    DecompressionStream,
    Response,
    URL,
    location: { href: "https://diger.tech/office" },
    fetch: async (url: string) => {
      const response = options.responseForUrl?.(url) ?? defaultResponse();
      const body = Uint8Array.from(response.bytes);
      return {
        ok: response.ok,
        status: response.status,
        arrayBuffer: async () => body.buffer,
      };
    },
    console: consoleStub,
    document: { getElementById: () => errorBox },
    window: {
      console: consoleStub,
      setTimeout: (callback: () => void) => timers.push(callback),
    },
    THREE: {
      GLTFLoader,
      SkeletonUtils: { clone: (scene: unknown) => scene },
    },
    glbChars: {},
    chars: Object.fromEntries(people.map((person) => [person.name, {
      seated: { parent: { add: () => undefined }, visible: true },
    }])),
    walkers: Object.fromEntries(people.map((person) => [person.name, {
      hips: { visible: true },
      group: { add: () => undefined },
    }])),
    glbTint: () => undefined,
    glbFitModel: (_root: unknown, person: { name: string }) => {
      if (options.throwBuildForPerson === person.name && !buildFailureThrown) {
        buildFailureThrown = true;
        throw new Error("model build failed");
      }
      return {
        position: { set: () => undefined },
        traverse: (visit: (object: { userData: Record<string, unknown> }) => void) => visit({ userData: {} }),
      };
    },
    glbSyncClips: () => undefined,
    fitCameraToPeople: () => undefined,
    reportFrameError: (error: unknown) => { throw error; },
    O: { PEOPLE: people, sim: {} },
    walk: {},
    Set,
  });

  vm.runInContext(
    `${officeLoaderCode(readFileSync("public/office/index.html", "utf8"))}\n` +
      "getMeshoptDecoder = function () { return Promise.resolve({}); };",
    ctx,
  );

  return {
    ctx,
    errorBox,
    get parseCount() { return parseCount; },
    get warnings() { return warnings; },
    async waitFor(condition: () => boolean) {
      for (let attempt = 0; attempt < 100; attempt++) {
        while (timers.length) timers.shift()!();
        if (condition()) return;
        await new Promise((resolve) => setTimeout(resolve, 1));
      }
      throw new Error("office loader did not settle");
    },
    validGlb,
  };
}

describe("DT-20261130-office-redesign: routing, rewrites, and headers config", () => {
  it("keeps /office rewrite unchanged and adds /models/:path* rewrite to /office/models/:path*", async () => {
    const rewrites = await nextConfig.rewrites!();
    expect(rewrites).toContainEqual({ source: "/office", destination: "/office/index.html" });
    expect(rewrites).toContainEqual({ source: "/models/:path*", destination: "/office/models/:path*" });
  });

  it("resolves relative ./models URLs from https://diger.tech/office to /models/... and maps to existing public/office/models/ files", async () => {
    const models = [
      "cto.glb.gz",
      "officemanager.glb.gz",
      "johnny.glb.gz",
      "nafady.glb.gz",
      "hagras.glb.gz",
      "salem.glb.gz",
      "alatra.glb.gz",
      "fazza.glb.gz",
      "ashraf.glb.gz",
      "marbouha.glb.gz",
      "hazalqom.glb.gz",
      "scout.glb.gz",
    ];

    for (const subPath of models) {
      const rel = `./models/${subPath}`;
      const expectedPathname = `/models/${subPath}`;
      const resolved = new URL(rel, "https://diger.tech/office");
      expect(resolved.pathname).toBe(expectedPathname);
      expect(resolved.pathname.startsWith("/models/")).toBe(true);

      const filePath = path.join(process.cwd(), "public/office/models", subPath);
      expect(existsSync(filePath)).toBe(true);
    }
  });

  it("sets noindex and glb Content-Type headers for both /office/models and /models routes", async () => {
    const headers = await nextConfig.headers!();
    expect(headers).toContainEqual({
      source: "/office",
      headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }],
    });
    expect(headers).toContainEqual({
      source: "/office/:path*",
      headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }],
    });
    expect(headers).toContainEqual({
      source: "/models/:path*",
      headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }],
    });
    expect(headers).toContainEqual({
      source: "/office/models/:path*.glb",
      headers: [{ key: "Content-Type", value: "model/gltf-binary" }],
    });
    expect(headers).toContainEqual({
      source: "/models/:path*.glb",
      headers: [{ key: "Content-Type", value: "model/gltf-binary" }],
    });

    const urls = sitemap().map((e) => e.url);
    expect(urls.some((u) => u.includes("/office"))).toBe(false);
    const r = robots();
    const rule = Array.isArray(r.rules) ? r.rules[0] : r.rules;
    const disallow = Array.isArray(rule.disallow) ? rule.disallow : [rule.disallow];
    expect(disallow.some((d) => String(d).includes("/office"))).toBe(false);
  });
});

describe("DT-20261130-office-redesign: office page contract & 3D redesign verification", () => {
  const html = readFileSync("public/office/index.html", "utf8");
  const PEOPLE = parsePeopleFromHtml(html);

  it("lays out overlays after the render on the same frame as a tiny camera move", () => {
    const harness = createOfficeFrameHarness();
    harness.ctx.goal.theta = 0.001;
    harness.scheduleFrame();
    harness.renderFrame();

    expect(harness.events).toEqual(["render", "layout"]);
  });

  it("skips overlay layout while the camera and people remain idle", () => {
    const harness = createOfficeFrameHarness();
    harness.scheduleFrame();
    harness.renderFrame();

    expect(harness.events).toEqual(["render"]);
  });

  it("hides status pills and compacts desk plates at 500px height or less", () => {
    const style = html.match(/<style[^>]*>([\s\S]*?)<\/style>/);
    expect(style).not.toBeNull();
    if (!style) throw new Error("office page styles are missing");

    const css = postcss.parse(style[1]);
    const shortViewport = css.nodes.find(
      (node) => node.type === "atrule" && node.name === "media" && node.params === "(max-height: 500px)",
    );
    expect(shortViewport).toBeDefined();
    if (!shortViewport || !("nodes" in shortViewport)) throw new Error("short-viewport overlay styles are missing");

    const shortNodes = shortViewport.nodes ?? [];
    const declarations = (selector: string) => {
      const rule = shortNodes.find((node) => node.type === "rule" && node.selector === selector);
      if (!rule || !("nodes" in rule)) return [];
      return (rule.nodes ?? [])
        .filter((node) => node.type === "decl")
        .map((node) => [node.prop, node.value]);
    };

    expect(declarations(".person-label")).toContainEqual(["display", "none"]);
    expect(declarations(".desk-plate")).toContainEqual(["font-size", "8px"]);
    expect(declarations(".desk-plate")).toContainEqual(["padding", "1px 4px"]);
  });

  it("lets taps pass through the informational toast to the person underneath", () => {
    const style = html.match(/<style[^>]*>([\s\S]*?)<\/style>/);
    expect(style).not.toBeNull();
    if (!style) throw new Error("office page styles are missing");

    const css = postcss.parse(style[1]);
    const toastRule = css.nodes.find((node) => node.type === "rule" && node.selector === ".toast");
    expect(toastRule).toBeDefined();
    if (!toastRule || !("nodes" in toastRule)) throw new Error("toast styles are missing");

    const declarations = (toastRule.nodes ?? [])
      .filter((node) => node.type === "decl")
      .map((node) => [node.prop, node.value]);
    expect(declarations).toContainEqual(["pointer-events", "none"]);
  });

  it("reports clustered portrait collisions instead of moving overlays past their leashes", () => {
    const anchors = Array.from({ length: 12 }, (_, index) => {
      const x = 195 + ((index % 3) - 1) * 12;
      const y = 110 + index * 24;
      return [
        { kind: "plate", name: `person-${index}`, ax: x, ay: y, w: 80, h: 18 },
        { kind: "pill", name: `person-${index}`, ax: x, ay: y - 18, w: 106, h: 21 },
      ];
    }).flat();
    const result = relaxOfficeOverlays(anchors, 390, 844, 65);
    const outsideLeash = result.rects.some((rect) => {
      const leash = rect.kind === "plate" ? 56 : 70;
      return Math.max(Math.abs(rect.cx - rect.ax), Math.abs(rect.cy - rect.ay)) > leash;
    });

    expect(result.collisions).toBeGreaterThan(0);
    expect(outsideLeash).toBe(false);
  });

  it("pins portrait status pills to their anchor per D-0377 while keeping separated overlays clear within leashes", () => {
    const portrait = relaxOfficeOverlays([
      { kind: "plate", name: "person-a", ax: 100, ay: 180, w: 80, h: 18 },
      { kind: "pill", name: "person-a", ax: 100, ay: 162, w: 106, h: 21 },
      { kind: "plate", name: "person-b", ax: 100, ay: 184, w: 80, h: 18 },
      { kind: "pill", name: "person-b", ax: 290, ay: 422, w: 106, h: 21 },
    ], 390, 844, 65);
    const portraitPills = portrait.rects.filter((rect) => rect.kind === "pill");
    const portraitPlates = portrait.rects.filter((rect) => rect.kind === "plate");
    expect(portraitPills.every((rect) => rect.cx === rect.ax && rect.cy === rect.ay)).toBe(true);
    const plateGapY = Math.abs(portraitPlates[0].cy - portraitPlates[1].cy) - portraitPlates[0].h;
    expect(plateGapY).toBeGreaterThanOrEqual(5);

    const desktop = relaxOfficeOverlays([
      { kind: "plate", name: "person-a", ax: 200, ay: 220, w: 80, h: 18 },
      { kind: "pill", name: "person-a", ax: 200, ay: 202, w: 106, h: 21 },
      { kind: "plate", name: "person-b", ax: 600, ay: 460, w: 80, h: 18 },
      { kind: "pill", name: "person-b", ax: 600, ay: 442, w: 106, h: 21 },
    ], 1440, 900, 65);
    const outsideLeash = desktop.rects.some((rect) => {
      const leash = rect.kind === "plate" ? 56 : 70;
      return Math.max(Math.abs(rect.cx - rect.ax), Math.abs(rect.cy - rect.ay)) > leash;
    });

    expect(desktop.collisions).toBe(0);
    expect(outsideLeash).toBe(false);
  });

  it("slew-limits label offsets so a slow drag never flips a slot in one frame", () => {
    const base = Array.from({ length: 12 }, (_, index) => {
      const x = 195 + ((index % 3) - 1) * 12;
      const y = 110 + index * 24;
      return [
        { kind: "plate", name: `person-${index}`, ax: x, ay: y, w: 80, h: 18 },
        { kind: "pill", name: `person-${index}`, ax: x, ay: y - 18, w: 106, h: 21 },
      ];
    }).flat();
    const step = createOfficeRelaxStream(390, 844, 65);
    let previous: Record<string, { x: number; y: number }> = {};
    let maxChange = 0;
    let samples = 0;

    for (let frame = 0; frame < 24; frame++) {
      const anchors = base.map((rect) => ({
        ...rect,
        ax: rect.ax + frame * 1.2,
        ay: rect.ay + Math.sin(frame / 7) * 3,
      }));
      const result = step(anchors);
      const current: Record<string, { x: number; y: number }> = {};
      for (const rect of result.rects) {
        const key = `${rect.kind}|${rect.name}`;
        current[key] = { x: rect.cx - rect.ax, y: rect.cy - rect.ay };
        const before = previous[key];
        if (!before) continue;
        maxChange = Math.max(maxChange, Math.hypot(current[key].x - before.x, current[key].y - before.y));
        samples++;
      }
      previous = current;
    }

    expect(samples).toBeGreaterThan(400);
    expect(maxChange).toBeLessThanOrEqual(8);
  });

  it("returns a displaced label cleanly to offset 0 at the slew rate within 20 frames once its anchor is free", () => {
    const step = createOfficeRelaxStream(390, 844, 65);
    let settled = step([
      { kind: "plate", name: "mover", ax: 195, ay: 400, w: 80, h: 18 },
      { kind: "plate", name: "blocker", ax: 195, ay: 402, w: 80, h: 18 },
    ]);
    for (let f = 0; f < 10; f++) {
      settled = step([
        { kind: "plate", name: "mover", ax: 195, ay: 400, w: 80, h: 18 },
        { kind: "plate", name: "blocker", ax: 195, ay: 402, w: 80, h: 18 },
      ]);
    }
    const displaced = settled.rects
      .map((rect) => ({ rect, offset: Math.hypot(rect.cx - rect.ax, rect.cy - rect.ay) }))
      .sort((a, b) => b.offset - a.offset)[0];
    expect(displaced.offset).toBeGreaterThan(0);
    const name = displaced.rect.name;

    // Blocker leaves: mover/displaced anchor spot (0, 0) is free again.
    let offsetAfter = displaced.offset;
    for (let f = 1; f <= 20; f++) {
      const next = step([
        { kind: "plate", name: "mover", ax: 195, ay: 400, w: 80, h: 18 },
        { kind: "plate", name: "blocker", ax: 195, ay: 620, w: 80, h: 18 },
      ]);
      const after = next.rects.find((rect) => rect.name === name)!;
      offsetAfter = Math.hypot(after.cx - after.ax, after.cy - after.ay);
      if (f === 1) expect(offsetAfter).toBeLessThan(displaced.offset);
      if (offsetAfter === 0) break;
    }

    expect(offsetAfter).toBe(0);
  });

  it("keeps a held slot under sticky ownership when a wider or higher newcomer contests it", () => {
    const step = createOfficeRelaxStream(390, 844, 65);
    // z-owner establishes ownership on (195, 400) while a-newcomer is separated elsewhere.
    const first = step([
      { kind: "plate", name: "z-owner", ax: 195, ay: 400, w: 80, h: 18 },
      { kind: "plate", name: "a-newcomer", ax: 195, ay: 560, w: 120, h: 18 },
    ]);
    expect(first.collisions).toBe(0);
    const ownerFirst = first.rects.find((rect) => rect.name === "z-owner")!;
    expect(Math.hypot(ownerFirst.cx - ownerFirst.ax, ownerFirst.cy - ownerFirst.ay)).toBe(0);

    // a-newcomer moves onto z-owner's spot with larger area and smaller ay; z-owner must keep offset 0.
    const contested = step([
      { kind: "plate", name: "a-newcomer", ax: 195, ay: 396, w: 120, h: 18 },
      { kind: "plate", name: "z-owner", ax: 195, ay: 400, w: 80, h: 18 },
    ]);
    const ownerAfter = contested.rects.find((rect) => rect.name === "z-owner")!;
    const newcomerAfter = contested.rects.find((rect) => rect.name === "a-newcomer")!;
    expect(Math.hypot(ownerAfter.cx - ownerAfter.ax, ownerAfter.cy - ownerAfter.ay)).toBe(0);
    expect(Math.hypot(newcomerAfter.cx - newcomerAfter.ax, newcomerAfter.cy - newcomerAfter.ay)).toBeGreaterThan(0);

    // Desktop status pills also keep sticky ownership when wider newcomers contest them.
    const desktopStep = createOfficeRelaxStream(1440, 900, 65);
    desktopStep([
      { kind: "pill", name: "z-owner", ax: 400, ay: 400, w: 96, h: 21 },
      { kind: "pill", name: "a-newcomer", ax: 400, ay: 560, w: 120, h: 21 },
    ]);
    const desktopContested = desktopStep([
      { kind: "pill", name: "a-newcomer", ax: 400, ay: 396, w: 120, h: 21 },
      { kind: "pill", name: "z-owner", ax: 400, ay: 400, w: 96, h: 21 },
    ]);
    const deskOwner = desktopContested.rects.find((rect) => rect.name === "z-owner")!;
    const deskNew = desktopContested.rects.find((rect) => rect.name === "a-newcomer")!;
    expect(Math.hypot(deskOwner.cx - deskOwner.ax, deskOwner.cy - deskOwner.ay)).toBe(0);
    expect(Math.hypot(deskNew.cx - deskNew.ax, deskNew.cy - deskNew.ay)).toBeGreaterThan(0);
  });

  it("holds a settled non-zero slot for at least 30 frames while anchor stays blocked until blocked itself", () => {
    const step = createOfficeRelaxStream(390, 844, 65);
    // anchor-blocker covers (195, 400); guard covers (195, 376) so mover settles at (0, +32..40).
    // stationary-wall waits at (195, 500) as an established slot owner from frame 0.
    const frame = (guardY: number, moverY: number, anchorY: number) => [
      { kind: "plate", name: "anchor-blocker", ax: 195, ay: anchorY, w: 84, h: 18 },
      { kind: "plate", name: "guard", ax: 195, ay: guardY, w: 84, h: 18 },
      { kind: "plate", name: "stationary-wall", ax: 195, ay: 500, w: 84, h: 18 },
      { kind: "plate", name: "mover", ax: 195, ay: moverY, w: 80, h: 18 },
    ];
    let last = step(frame(374, 400, 398));
    for (let f = 1; f < 25; f++) last = step(frame(374, 400, 398));
    const settled = last.rects.find((rect) => rect.name === "mover")!;
    const settledDx = settled.cx - settled.ax;
    const settledDy = settled.cy - settled.ay;
    expect(Math.hypot(settledDx, settledDy)).toBeGreaterThan(0);

    // Even once guard clears (opening a closer slot above), anchor stays blocked so mover holds >= 30 frames.
    for (let f = 0; f < 35; f++) {
      const next = step(frame(700, 400, 398));
      const m = next.rects.find((rect) => rect.name === "mover")!;
      expect(m.cx - m.ax).toBeCloseTo(settledDx, 4);
      expect(m.cy - m.ay).toBeCloseTo(settledDy, 4);
    }

    // Moving mover onto stationary-wall forces its held slot to collide with an established holder -> leaves early.
    const nextMoverY = 500 - settledDy;
    const evicted = step(frame(700, nextMoverY, nextMoverY - 2));
    const movedOut = evicted.rects.find((rect) => rect.name === "mover")!;
    expect(Math.hypot((movedOut.cx - movedOut.ax) - settledDx, (movedOut.cy - movedOut.ay) - settledDy)).toBeGreaterThan(0);
  });

  it("evicts an offset outside the leash in the hysteresis keep-condition even when that slot does not collide", () => {
    const harness = createOfficeOverlayRelaxationHarness();
    vm.runInContext('overlayOffsets["plate|mover"] = { dx: 64, dy: 0 };', harness);
    const result = vm.runInContext(
      '(() => { const rects = [' +
        '{ kind: "plate", name: "blocker", ax: 195, ay: 400, w: 80, h: 18 },' +
        '{ kind: "plate", name: "mover", ax: 195, ay: 400, w: 80, h: 18 }' +
      '].map((r) => ({ ...r, cx: r.ax, cy: r.ay }));' +
      'relaxOverlays(rects, 390, 844, 65); return rects; })();',
      harness,
    ) as Array<{ name: string; ax: number; cx: number }>;
    const mover = result.find((rect) => rect.name === "mover")!;
    expect(Math.abs(mover.cx - mover.ax)).toBeLessThan(64);
  });

  it("snaps stored offsets away on resize and on the short-viewport mode switch", () => {
    const html = readFileSync("public/office/index.html", "utf8");
    const switchReset = /if \(shortMode !== lastOverlayShortMode\) \{\s*lastOverlayShortMode = shortMode;\s*resetOverlayOffsets\(\);/.test(html);
    const resizeReset = /camera\.updateProjectionMatrix\(\);\s*fitCameraToPeople\(\);\s*resetOverlayOffsets\(\);/.test(html);

    expect({ switchReset, resizeReset }).toEqual({ switchReset: true, resizeReset: true });
  });

  it("caps every overlay offset at its leash even when its anchor leaves the viewport", () => {
    const anchors = [
      { kind: "plate", name: "edge", ax: -40, ay: 300, w: 80, h: 18 },
      { kind: "plate", name: "other", ax: 120, ay: 300, w: 80, h: 18 },
    ];
    const result = relaxOfficeOverlays(anchors, 390, 844, 65);
    const outsideLeash = result.rects.some((rect) => {
      const leash = rect.kind === "plate" ? 56 : 70;
      return Math.max(Math.abs(rect.cx - rect.ax), Math.abs(rect.cy - rect.ay)) > leash;
    });

    expect(outsideLeash).toBe(false);
  });

  it("keeps the full overlay gap between a nearly-touching pair", () => {
    const anchors = [
      { kind: "plate", name: "person-a", ax: 195, ay: 400, w: 80, h: 18 },
      { kind: "plate", name: "person-b", ax: 195, ay: 404, w: 80, h: 18 },
    ];
    const result = relaxOfficeOverlays(anchors, 390, 844, 65);
    const [a, b] = result.rects;
    const gapY = Math.abs(a.cy - b.cy) - (a.h + b.h) / 2;

    expect(result.collisions).toBe(0);
    expect(gapY).toBeGreaterThanOrEqual(5);
  });

  it("lays out overlays on the first frame after tab return even with no camera or people change", () => {
    const harness = createOfficeFrameHarness();
    harness.scheduleFrame();
    harness.renderFrame();
    expect(harness.events).toEqual(["render"]);

    harness.ctx.document.hidden = true;
    harness.ctx.document.hidden = false;
    harness.listeners.visibilitychange();
    expect(harness.callbacks).toHaveLength(1);
    harness.renderFrame();

    expect(harness.events).toEqual(["render", "render", "layout"]);
  });

  it("lays out overlays on the same frame as a person anchor moves", () => {
    const harness = createOfficeFrameHarness();
    harness.ctx.activePos.person.hx = 0.01;
    harness.scheduleFrame();
    harness.renderFrame();

    expect(harness.events).toEqual(["render", "layout"]);
  });

  it("pauses hidden frames and lays out labels on the first frame after tab return", () => {
    const harness = createOfficeFrameHarness();
    harness.scheduleFrame();
    harness.ctx.document.hidden = true;
    harness.renderFrame();
    expect(harness.events).toEqual([]);
    expect(harness.callbacks).toHaveLength(0);

    harness.scheduleFrame();
    expect(harness.callbacks).toHaveLength(0);

    harness.ctx.document.hidden = false;
    harness.listeners.visibilitychange();
    harness.ctx.goal.theta = 0.001;
    expect(harness.callbacks).toHaveLength(1);
    harness.renderFrame();

    expect(harness.events).toEqual(["render", "layout"]);
  });

  it("the 12 feed keys are in PEOPLE", () => {
    for (const key of EXPECTED_FEED_KEYS) {
      expect(html).toContain(`key: "${key}"`);
    }
  });

  it("FEED_URL is the same status.json and polled every 30s (POLL_MS = 30000)", () => {
    expect(html).toContain(`FEED_URL = "${EXPECTED_FEED_URL}"`);
    expect(html).toContain("POLL_MS = 30000");
  });

  it("model paths in PEOPLE are distinct 3D models for all 12 people", () => {
    expect(html).toContain('model: "./models/cto.glb.gz"');
    expect(html).toContain('model: "./models/officemanager.glb.gz"');
    expect(html).toContain('model: "./models/johnny.glb.gz"');
    expect(html).toContain('model: "./models/nafady.glb.gz"');
    expect(html).toContain('model: "./models/hagras.glb.gz"');
    expect(html).toContain('model: "./models/salem.glb.gz"');
    expect(html).toContain('model: "./models/alatra.glb.gz"');
    expect(html).toContain('model: "./models/fazza.glb.gz"');
    expect(html).toContain('model: "./models/ashraf.glb.gz"');
    expect(html).toContain('model: "./models/marbouha.glb.gz"');
    expect(html).toContain('model: "./models/hazalqom.glb.gz"');
    expect(html).toContain('model: "./models/scout.glb.gz"');
  });

  it.each([
    ["gzip-compressed GLB", (glb: Buffer) => gzipSync(glb)],
    ["browser-decoded GLB", (glb: Buffer) => glb],
  ])("loads a %s response by its content magic", async (_label, encode) => {
    const glb = Buffer.from([0x67, 0x6c, 0x54, 0x46, 0x02, 0x00, 0x00, 0x00]);
    const harness = createOfficeLoaderHarness({
      responseForUrl: () => ({ ok: true, status: 200, bytes: encode(glb) }),
    });

    vm.runInContext('glbGetModel("./models/test.glb.gz")', harness.ctx);
    const cache = harness.ctx.glbCache as Record<string, { gltf: unknown; failed: boolean }>;
    await harness.waitFor(() => Boolean(cache["./models/test.glb.gz"]?.gltf || cache["./models/test.glb.gz"]?.failed));

    const entry = cache["./models/test.glb.gz"];
    expect(harness.warnings).toEqual([]);
    expect(entry.gltf).toBeDefined();
    expect(entry.failed).toBe(false);
    expect(harness.parseCount).toBe(1);
  });

  it.each([
    ["truncated gzip", (glb: Buffer) => gzipSync(glb).subarray(0, 12), 200],
    ["404", () => new Uint8Array(), 404],
    ["non-GLB response", () => Buffer.from("not a model"), 200],
  ])("keeps one %s model failure local to that person", async (_label, makeBytes, status) => {
    const firstModel = "./models/elkebir.glb.gz";
    const harness = createOfficeLoaderHarness({
      responseForUrl: (url) => url === firstModel
        ? { ok: status !== 404, status, bytes: makeBytes(Buffer.from([0x67, 0x6c, 0x54, 0x46])) }
        : { ok: true, status: 200, bytes: gzipSync(Buffer.from([0x67, 0x6c, 0x54, 0x46, 0x02, 0x00])) },
    });

    vm.runInContext("initGLBModels()", harness.ctx);
    await harness.waitFor(() => EXPECTED_FEED_KEYS.slice(1).every((key) => {
      const loaded = (harness.ctx.glbChars as Record<string, { seated?: unknown; walker?: unknown }>)[key];
      return loaded?.seated && loaded?.walker;
    }));

    const loaded = harness.ctx.glbChars as Record<string, { seated?: unknown; walker?: unknown }>;
    expect(loaded.elkebir).toBeUndefined();
    expect(EXPECTED_FEED_KEYS.slice(1).every((key) => loaded[key]?.seated && loaded[key]?.walker)).toBe(true);
    expect(harness.errorBox.hidden).toBe(true);
    expect(harness.parseCount).toBe(11);
  });

  it("continues model waiters and the next person when one model build throws", async () => {
    const harness = createOfficeLoaderHarness({ throwBuildForPerson: "elkebir" });
    vm.runInContext("initGLBModels()", harness.ctx);

    await harness.waitFor(() => EXPECTED_FEED_KEYS.slice(1).every((key) => {
      const loaded = (harness.ctx.glbChars as Record<string, { seated?: unknown; walker?: unknown }>)[key];
      return loaded?.seated && loaded?.walker;
    }));

    const loaded = harness.ctx.glbChars as Record<string, { seated?: unknown; walker?: unknown }>;
    expect(loaded.elkebir?.seated).toBeUndefined();
    expect(loaded.elkebir?.walker).toBeDefined();
    expect(EXPECTED_FEED_KEYS.slice(1).every((key) => loaded[key]?.seated && loaded[key]?.walker)).toBe(true);
    expect(harness.parseCount).toBe(12);
  });

  it("the old Arabic lead name appears only inside translation map as ['الكبير', 'CTO'] and every label for key elkebir is 'CTO'", () => {
    const arabicMatches = html.match(/الكبير/g);
    expect(arabicMatches).toHaveLength(1);
    expect(html).toContain('["الكبير", "CTO"]');

    const elkebirEntry = PEOPLE.find((p: any) => p.key === "elkebir");
    expect(elkebirEntry).toBeDefined();
    expect(elkebirEntry.name).toBe("CTO");

    expect(html).not.toMatch(/name:\s*["'](?:الكبير|Elkebir)["']/);
    expect(html).not.toContain("name: \"الكبير\"");
    expect(html).not.toContain("Elkebir");
    expect(PEOPLE.every((p: any) => p.name !== "الكبير")).toBe(true);
  });

  it("has exactly 12 PEOPLE entries (12 feed keys, 0 with key null), each with a unique .glb model", () => {
    expect(PEOPLE).toHaveLength(12);

    const feedKeys = PEOPLE.filter((p: any) => p.key !== null).map((p: any) => p.key);
    expect(feedKeys).toHaveLength(12);
    for (const key of EXPECTED_FEED_KEYS) {
      expect(feedKeys).toContain(key);
    }

    const nullKeys = PEOPLE.filter((p: any) => p.key === null);
    expect(nullKeys).toHaveLength(0);

    const ctoModels = PEOPLE.filter((p: any) => p.model === "./models/cto.glb.gz");
    expect(ctoModels).toHaveLength(1);
    expect(ctoModels[0].name).toBe("CTO");

    const uniqueModels = new Set(PEOPLE.map((p: any) => p.model));
    expect(uniqueModels.size).toBe(12);
    for (const p of PEOPLE) {
      expect(p.model).toMatch(/^\.\/models\/[a-z0-9_-]+\.glb\.gz$/);
      const filePath = path.join(process.cwd(), "public/office", p.model.replace(/^\.\//, ""));
      expect(existsSync(filePath)).toBe(true);
    }
  });

  it("resolves state and percent from live feed for all 12 people including officemgr and scout", () => {
    const pStart = html.indexOf("function personState(p)");
    const pEnd = html.indexOf("function isSleeping(p)");
    const stateFnCode = html.slice(pStart, pEnd);

    const pctStart = html.indexOf("function personPercent(p)");
    const pctEnd = html.indexOf("function statusLine(p)");
    const pctFnCode = html.slice(pctStart, pctEnd);

    const ctx = vm.createContext({
      lastData: { bots: {} },
      live: {
        officemgr: { state: "working", percent: 85 },
        scout: { state: "idle", percent: 100 },
      },
      sim: {},
      Math,
    });
    vm.runInContext(stateFnCode + "\n" + pctFnCode, ctx);

    const officemgr = PEOPLE.find((p: any) => p.key === "officemgr");
    const scout = PEOPLE.find((p: any) => p.key === "scout");

    expect(officemgr).toBeDefined();
    expect(scout).toBeDefined();

    const officemgrState = vm.runInContext(`personState(${JSON.stringify(officemgr)})`, ctx);
    const officemgrPct = vm.runInContext(`personPercent(${JSON.stringify(officemgr)})`, ctx);
    expect(officemgrState).toBe("working");
    expect(officemgrPct).toBe(85);

    const scoutState = vm.runInContext(`personState(${JSON.stringify(scout)})`, ctx);
    const scoutPct = vm.runInContext(`personPercent(${JSON.stringify(scout)})`, ctx);
    expect(scoutState).toBe("idle");
    expect(scoutPct).toBe(100);
  });

  it("reports a 3D frame error with its stack and logs repeated frames only once", () => {
    const reportStart = html.indexOf("function reportFrameError(err)");
    const reportEnd = html.indexOf("\n        var animationClock =", reportStart);
    expect(reportStart).toBeGreaterThanOrEqual(0);
    expect(reportEnd).toBeGreaterThan(reportStart);

    const reportFunction = html.slice(reportStart, reportEnd);
    const logs: unknown[][] = [];
    const errBox = { hidden: true, textContent: "" };
    const loggedConsole = { error: (...args: unknown[]) => logs.push(args) };
    const ctx = vm.createContext({
      console: loggedConsole,
      document: { getElementById: () => errBox },
      window: { console: loggedConsole },
    });

    vm.runInContext(
      `${reportFunction}; const frameError = new Error("frame failure"); reportFrameError(frameError); reportFrameError(frameError);`,
      ctx,
    );

    expect(errBox.hidden).toBe(false);
    expect(errBox.textContent).toContain("frame failure");
    expect(errBox.textContent).toContain("Error: frame failure");
    expect(logs).toHaveLength(1);
    expect(String(logs[0][0])).toContain("Error: frame failure");
  });

  it("bounds Three.js error details and removes embedded data URLs", () => {
    const reportStart = html.indexOf("function reportFrameError(err)");
    const reportEnd = html.indexOf("\n        var animationClock =", reportStart);
    const errBox = { hidden: true, textContent: "" };
    const logged: string[] = [];
    const consoleStub = { error: (message: string) => logged.push(message) };
    const embeddedUri = "data:image/png;base64," + "A".repeat(5000);
    const threeError = new Error("THREE.WebGLRenderer failed: " + embeddedUri);
    threeError.stack = "Error: " + embeddedUri + "\n" + "at render (" + "B".repeat(5000) + ")";
    const ctx = vm.createContext({
      console: consoleStub,
      document: { getElementById: () => errBox },
      window: { console: consoleStub },
      error: threeError,
    });

    vm.runInContext(
      `${html.slice(reportStart, reportEnd)}; reportFrameError(error);`,
      ctx,
    );

    expect(errBox.hidden).toBe(false);
    expect(errBox.textContent).toContain("THREE.WebGLRenderer failed");
    expect(errBox.textContent).not.toContain("data:");
    expect(errBox.textContent).not.toContain("base64,");
    expect(errBox.textContent.length).toBeLessThan(2200);
    expect(logged[0]).not.toContain("data:");
    expect(logged[0].length).toBeLessThan(2200);
  });

  it("pins created person hitboxes into the picker collection", () => {
    const creationStart = html.indexOf("var hitbox = new THREE.Mesh(pickableGeometry, pickableMaterial)");
    const creationEnd = html.indexOf("var screens = [];", creationStart);
    expect(creationStart).toBeGreaterThanOrEqual(0);
    expect(creationEnd).toBeGreaterThan(creationStart);
    expect(html.slice(creationStart, creationEnd)).toContain("pickables.push(hitbox);");
  });

  it("pins the scene shadow policy call after scene world matrices update", () => {
    expect(html).toMatch(/scene\.updateMatrixWorld\(true\);\s*applyOfficeShadowPolicy\(scene\);/);
  });

  it("pins camera fitting after every person model finishes loading", () => {
    const start = html.indexOf("function glbLoadSlot(p, slot)");
    const end = html.indexOf("\n        function initGLBModels()", start);
    const slotLoader = html.slice(start, end);
    expect(slotLoader).toMatch(/O\.PEOPLE\.every\([\s\S]*?\)\)\s*fitCameraToPeople\(\);/);
  });

  it("pins camera fitting inside the resize handler", () => {
    const start = html.indexOf("function resize()");
    const end = html.indexOf("\n        window.addEventListener(\"resize\", resize);", start);
    expect(html.slice(start, end)).toContain("fitCameraToPeople();");
  });

  it("pins deferred model initialization to the first render frame", () => {
    expect(html).toMatch(/modelLoadingStarted\s*=\s*true;\s*window\.setTimeout\(initGLBModels,\s*100\);/);
  });

  it("casts shadows only for people and explicitly named large furniture", () => {
    const policyStart = html.indexOf("var OFFICE_SHADOW_FURNITURE_NAMES = new Set(");
    const policyEnd = html.indexOf("\n        /* Scale the loaded model", policyStart);
    expect(policyStart).toBeGreaterThanOrEqual(0);
    expect(policyEnd).toBeGreaterThan(policyStart);
    if (policyStart < 0 || policyEnd <= policyStart) throw new Error("explicit office shadow policy is missing");

    const meshes = [
      { isMesh: true, castShadow: false, userData: { officeShadowRole: "person" } },
      { isMesh: true, castShadow: false, userData: { officeShadowRole: "furniture", officeShadowName: "desk" } },
      { isMesh: true, castShadow: true, geometry: { boundingBox: { size: 100 } }, userData: { officeShadowRole: "furniture", officeShadowName: "lamp" } },
      { isMesh: true, castShadow: true, userData: {} },
    ];
    const scene = { traverse: (visit: (mesh: typeof meshes[number]) => void) => meshes.forEach(visit) };
    const ctx = vm.createContext({ scene, Set });

    vm.runInContext(
      `${html.slice(policyStart, policyEnd)}; applyOfficeShadowPolicy(scene);`,
      ctx,
    );

    const furnitureNames = vm.runInContext("Array.from(OFFICE_SHADOW_FURNITURE_NAMES)", ctx);
    expect(furnitureNames).toEqual([
      "desk",
      "server-rack",
      "meeting-table",
      "coffee-counter",
      "coffee-table",
      "coffee-sofa",
      "water-dispenser",
      "games-sofa",
      "games-table",
    ]);
    expect(meshes.map((mesh) => mesh.castShadow)).toEqual([true, true, false, false]);
  });

  it.each([
    ["390x844 portrait", 390 / 844],
    ["360x740 portrait", 360 / 740],
    ["844x390 landscape", 844 / 390],
    ["1440x900 desktop", 1440 / 900],
  ])("fits all person anchors inside the safe frame at %s", (_viewport, aspect) => {
    const fitStart = html.indexOf("function fitOfficeCameraDistance(");
    const fitEnd = html.indexOf("\n        function fitRadius", fitStart);
    expect(fitStart).toBeGreaterThanOrEqual(0);
    expect(fitEnd).toBeGreaterThan(fitStart);
    if (fitStart < 0 || fitEnd <= fitStart) throw new Error("office camera fit math is missing");

    const anchors = [
      { x: -14, y: 4, depth: -6 },
      { x: -12, y: 6, depth: -4 },
      { x: -9, y: 2, depth: -2 },
      { x: -7, y: -1, depth: 0 },
      { x: -4, y: 3, depth: 2 },
      { x: -2, y: 5, depth: 4 },
      { x: 1, y: 6, depth: 1 },
      { x: 3, y: 0, depth: -1 },
      { x: 5, y: -3, depth: -4 },
      { x: 7, y: 2, depth: 3 },
      { x: 10, y: 4, depth: 5 },
      { x: 14, y: 8, depth: 0 },
    ];
    const fovY = Math.PI / 4;
    const ctx = vm.createContext({ Math });
    const distance = vm.runInContext(
      `${html.slice(fitStart, fitEnd)}; fitOfficeCameraDistance(${JSON.stringify(anchors)}, ${aspect}, ${fovY}, 33);`,
      ctx,
    );
    const tanHalfFov = Math.tan(fovY / 2);
    const safeNdc = aspect >= 1.6 ? 0.93 : 0.9;

    expect(distance).toBeGreaterThanOrEqual(33);
    for (const anchor of anchors) {
      const depth = distance - anchor.depth;
      expect(Math.abs(anchor.x / (depth * tanHalfFov * aspect))).toBeLessThanOrEqual(safeNdc);
      expect(Math.abs(anchor.y / (depth * tanHalfFov))).toBeLessThanOrEqual(safeNdc);
    }
    if (aspect === 1440 / 900) expect(distance).toBe(33);
  });

  it("preserves the original desktop framing when all anchors fit on-screen", () => {
    const fitStart = html.indexOf("function fitOfficeCameraDistance(");
    const fitEnd = html.indexOf("\n        function fitRadius", fitStart);
    expect(fitStart).toBeGreaterThanOrEqual(0);
    expect(fitEnd).toBeGreaterThan(fitStart);
    if (fitStart < 0 || fitEnd <= fitStart) throw new Error("office camera fit math is missing");

    const anchor = { x: 20, y: 0, depth: 0 };
    const fovY = Math.PI / 4;
    const aspect = 1440 / 900;
    const ctx = vm.createContext({ Math });
    const distance = vm.runInContext(
      `${html.slice(fitStart, fitEnd)}; fitOfficeCameraDistance([${JSON.stringify(anchor)}], ${aspect}, ${fovY}, 33);`,
      ctx,
    );
    const halfWidth = Math.tan(fovY / 2) * 0.93 * aspect;

    expect(distance).toBe(33);
    expect(Math.abs(anchor.x / (distance * halfWidth))).toBeLessThanOrEqual(1);
  });

  it("keeps pinch and wheel zoom within the fitted portrait overview range", () => {
    const pointerStart = html.indexOf('el.addEventListener("pointermove", function (e) {');
    const pointerEnd = html.indexOf("\n        });\n        function endPointer", pointerStart) + "\n        });".length;
    const wheelStart = html.indexOf('el.addEventListener("wheel", function (e) {');
    const wheelEnd = html.indexOf("\n        }, { passive: false });", wheelStart) + "\n        }, { passive: false });".length;
    expect(pointerStart).toBeGreaterThanOrEqual(0);
    expect(pointerEnd).toBeGreaterThan(pointerStart);
    expect(wheelStart).toBeGreaterThanOrEqual(0);
    expect(wheelEnd).toBeGreaterThan(wheelStart);
    if (pointerStart < 0 || wheelStart < 0 || pointerEnd <= pointerStart || wheelEnd <= wheelStart) {
      throw new Error("office zoom controls are missing");
    }

    const handlers: Record<string, (event: any) => void> = {};
    const pointers = new Map<number, { x: number; y: number }>([
      [1, { x: 0, y: 0 }],
      [2, { x: 0, y: 100 }],
    ]);
    const goal = { radius: 106, theta: 0.72, phi: 0.86, tx: 0, ty: 0, tz: -0.6 };
    const home = { radius: 106 };
    const ctx = vm.createContext({
      el: { addEventListener: (name: string, handler: (event: any) => void) => { handlers[name] = handler; } },
      pointers,
      lastPinch: 110,
      lastMid: null,
      goal,
      home,
      document: { querySelector: () => null },
      panBy: () => undefined,
      Math,
    });

    vm.runInContext(
      `${html.slice(pointerStart, pointerEnd)}\n${html.slice(wheelStart, wheelEnd)}`,
      ctx,
    );
    handlers.pointermove({ pointerId: 1, clientX: 0, clientY: 0, shiftKey: false, buttons: 0 });
    const pinchRadius = goal.radius;
    goal.radius = 106;
    handlers.wheel({ deltaY: 100, preventDefault: () => undefined });
    const wheelOutRadius = goal.radius;
    handlers.wheel({ deltaY: -100, preventDefault: () => undefined });

    expect({ pinchRadius, wheelOutRadius, wheelInRadius: goal.radius }).toEqual({
      pinchRadius: 106,
      wheelOutRadius: 106,
      wheelInRadius: 94.34,
    });
  });

  it("recomputes the overview fit when resizing away from the home view", () => {
    const fitStart = html.indexOf("function fitOfficeCameraDistance(");
    const fitEnd = html.indexOf("\n        function fitRadius", fitStart);
    const cameraFitStart = html.indexOf("function fitCameraToPeople()");
    const cameraFitEnd = html.indexOf("\n        var el = renderer.domElement;", cameraFitStart);
    expect(fitStart).toBeGreaterThanOrEqual(0);
    expect(fitEnd).toBeGreaterThan(fitStart);
    expect(cameraFitStart).toBeGreaterThanOrEqual(0);
    expect(cameraFitEnd).toBeGreaterThan(cameraFitStart);
    if (fitStart < 0 || fitEnd <= fitStart || cameraFitStart < 0 || cameraFitEnd <= cameraFitStart) {
      throw new Error("office camera fit logic is missing");
    }

    class Vector3 {
      constructor(public x: number, public y: number, public z: number) {}
      sub(other: Vector3) { this.x -= other.x; this.y -= other.y; this.z -= other.z; return this; }
      dot(other: Vector3) { return this.x * other.x + this.y * other.y + this.z * other.z; }
    }
    const ctx = vm.createContext({
      Math,
      THREE: { Vector3 },
      O: { PEOPLE: [{ name: "edge" }] },
      activePos: { edge: { hx: 20, hy: 0.4, hz: -0.6 } },
      camera: { aspect: 390 / 844, fov: 45 },
      goal: { theta: 0.55, phi: 0.82, radius: 22, tx: -6.5, ty: 0, tz: -4.2 },
      home: { theta: 0.72, phi: 0.86, radius: 33, tx: 0, ty: 0, tz: -0.6 },
      chairWorld: () => { throw new Error("active anchor fixture should be used"); },
    });

    vm.runInContext(
      `${html.slice(fitStart, fitEnd)}\n${html.slice(cameraFitStart, cameraFitEnd)}\nfitCameraToPeople();`,
      ctx,
    );

    expect(ctx.home.radius).toBeGreaterThan(33);
  });

  it("expands short-viewport radius for the fixed header bar (header-aware fit)", () => {
    const fitStart = html.indexOf("function fitOfficeCameraDistance(");
    const fitEnd = html.indexOf("\n        function fitRadius", fitStart);
    const cameraFitStart = html.indexOf("function fitCameraToPeople()");
    const cameraFitEnd = html.indexOf("\n        var el = renderer.domElement;", cameraFitStart);
    expect(fitStart).toBeGreaterThanOrEqual(0);
    expect(cameraFitStart).toBeGreaterThanOrEqual(0);

    class Vector3 {
      constructor(public x: number, public y: number, public z: number) {}
      sub(other: Vector3) { this.x -= other.x; this.y -= other.y; this.z -= other.z; return this; }
      dot(other: Vector3) { return this.x * other.x + this.y * other.y + this.z * other.z; }
    }
    const baseCtx = vm.createContext({
      Math,
      THREE: { Vector3 },
      O: { PEOPLE: [{ name: "edge" }] },
      activePos: { edge: { hx: 0, hy: 8.0, hz: -15.0 } },
      camera: { aspect: 844 / 390, fov: 45 },
      goal: { theta: 0.72, phi: 0.86, radius: 33, tx: 0, ty: 0, tz: -0.6 },
      home: { theta: 0.72, phi: 0.86, radius: 33, tx: 0, ty: 0, tz: -0.6 },
      chairWorld: () => { throw new Error("active anchor fixture should be used"); },
    });
    vm.runInContext(`${html.slice(fitStart, fitEnd)}\n${html.slice(cameraFitStart, cameraFitEnd)}\nfitCameraToPeople();`, baseCtx);

    const shortCtx = vm.createContext({
      Math,
      THREE: { Vector3 },
      O: { PEOPLE: [{ name: "edge" }] },
      activePos: { edge: { hx: 0, hy: 8.0, hz: -15.0 } },
      camera: { aspect: 844 / 390, fov: 45 },
      goal: { theta: 0.72, phi: 0.86, radius: 33, tx: 0, ty: 0, tz: -0.6 },
      home: { theta: 0.72, phi: 0.86, radius: 33, tx: 0, ty: 0, tz: -0.6 },
      wrap: { clientHeight: 390, getBoundingClientRect: () => ({ top: 0 }) },
      document: { querySelector: () => ({ getBoundingClientRect: () => ({ bottom: 61 }) }) },
      chairWorld: () => { throw new Error("active anchor fixture should be used"); },
    });
    vm.runInContext(`${html.slice(fitStart, fitEnd)}\n${html.slice(cameraFitStart, cameraFitEnd)}\nfitCameraToPeople();`, shortCtx);

    expect(shortCtx.goal.radius).toBeGreaterThan(baseCtx.goal.radius);
  });

  it("waking a sleeping person avoids the DT-20261201-office-perf missing-delta regression", () => {
    const joltMatch = html.match(/if \(c\.jolt > 0\) \{([\s\S]*?)\n\s*\} else \{/);
    expect(joltMatch).not.toBeNull();
    if (!joltMatch) throw new Error("jolt animation block is missing");

    const c = {
      jolt: 1,
      lean: 0,
      torsoG: { rotation: { x: 0, z: 0 }, position: { z: 0 } },
      headG: { rotation: { z: 0 } },
    };
    const ctx = vm.createContext({ c, rawDt: 0.016, Math });

    expect(() => vm.runInContext(`if (c.jolt > 0) {${joltMatch[1]}\n}`, ctx)).not.toThrow();
    expect(ctx.c.jolt).toBeLessThan(1);
  });

  it("DT-20261130-office-perf selects a person through one non-recursive hitbox", () => {
    const pickStart = html.indexOf("function pickPersonAt(e)");
    const pickEnd = html.indexOf("\n        function hoverPick", pickStart);
    expect(pickStart).toBeGreaterThanOrEqual(0);
    expect(pickEnd).toBeGreaterThan(pickStart);
    if (pickStart < 0 || pickEnd <= pickStart) throw new Error("person hitbox picker is missing");

    const hitboxes = EXPECTED_FEED_KEYS.map((pid) => ({
      userData: { pid },
      geometry: { type: "BoxGeometry" },
      layers: { mask: 2 },
    }));
    const alatraHitbox = hitboxes.find((hitbox) => hitbox.userData.pid === "alatra");
    if (!alatraHitbox) throw new Error("Alatra hitbox fixture is missing");
    const calls: Array<{ objects: unknown[]; recursive: boolean }> = [];
    const raycaster = {
      setFromCamera: () => undefined,
      intersectObjects: (objects: unknown[], recursive: boolean) => {
        calls.push({ objects, recursive });
        return [{ object: alatraHitbox }];
      },
    };
    const pointerNdc = { set: () => undefined };
    const ctx = vm.createContext({
      el: { getBoundingClientRect: () => ({ left: 10, top: 20, width: 200, height: 100 }) },
      pointerNdc,
      camera: {},
      pickRaycaster: raycaster,
      pickables: hitboxes,
    });

    vm.runInContext(html.slice(pickStart, pickEnd), ctx);
    const selected = vm.runInContext("pickPersonAt({ clientX: 110, clientY: 70 })", ctx);

    expect(selected).toBe("alatra");
    expect(calls).toHaveLength(1);
    expect(calls[0].objects).toBe(hitboxes);
    expect(calls[0].recursive).toBe(false);
    expect(calls[0].objects).toHaveLength(12);
    expect(hitboxes.every((hitbox) => hitbox.geometry.type === "BoxGeometry")).toBe(true);
  });

  it("DT-20261130-office-perf coalesces hover moves into one animation-frame pick", () => {
    const queueStart = html.indexOf("function queueHoverPick(e)");
    const queueEnd = html.indexOf("\n        function ", queueStart + 1);
    expect(queueStart).toBeGreaterThanOrEqual(0);
    expect(queueEnd).toBeGreaterThan(queueStart);
    if (queueStart < 0 || queueEnd <= queueStart) throw new Error("hover coalescer is missing");

    const frames: Array<(time: number) => void> = [];
    const picks: Array<{ clientX: number; clientY: number }> = [];
    const ctx = vm.createContext({
      requestAnimationFrame: (callback: (time: number) => void) => frames.push(callback),
      hoverPick: (event: { clientX: number; clientY: number }) => picks.push(event),
      queuedHover: null,
      hoverFramePending: false,
    });

    vm.runInContext(html.slice(queueStart, queueEnd), ctx);
    vm.runInContext(
      "queueHoverPick({ clientX: 1, clientY: 2 }); queueHoverPick({ clientX: 3, clientY: 4 }); queueHoverPick({ clientX: 5, clientY: 6 });",
      ctx,
    );
    expect(frames).toHaveLength(1);

    frames[0](16);

    expect(picks).toEqual([{ clientX: 5, clientY: 6 }]);
    expect(ctx.hoverFramePending).toBe(false);
  });

  it("node --check passes on the last <script> block", () => {
    const scriptMatches = [...html.matchAll(/<script(?:\s+[^>]*)?>([\s\S]*?)<\/script>/gi)];
    expect(scriptMatches.length).toBeGreaterThan(0);
    const lastScript = scriptMatches[scriptMatches.length - 1][1];
    expect(lastScript.trim().length).toBeGreaterThan(0);
    expect(() => {
      execFileSync("node", ["--check"], { input: lastScript, stdio: ["pipe", "pipe", "pipe"] });
    }).not.toThrow();
  });
});

describe("DT-20261207-office-smooth: tiers, frame cap, cached overlay sizes, resilience, remote control", () => {
  const html = readFileSync("public/office/index.html", "utf8");
  const between = (start: string, end: string) => {
    const a = html.indexOf(start);
    const b = html.indexOf(end, a + start.length);
    if (a < 0 || b <= a) throw new Error(`office block missing: ${start}`);
    return html.slice(a, b);
  };

  describe("quality governor", () => {
    const load = () => {
      const code = between("/* ===== quality governor begin", "/* ===== quality governor end ===== */");
      const ctx = vm.createContext({ Math });
      vm.runInContext(code, ctx);
      return ctx as unknown as {
        QUALITY_TIERS: Array<Record<string, unknown>>;
        pickStartTier: (env: Record<string, unknown>) => number;
        createQualityGovernor: (start: number, now: number) => { index: number; hold: boolean; step: (ts: number, rendered: boolean) => number };
      };
    };

    it("keeps the desktop tier exactly as the old fixed settings and orders the tiers high, medium, low", () => {
      const { QUALITY_TIERS } = load();
      expect(QUALITY_TIERS.map((t) => t.name)).toEqual(["high", "medium", "low"]);
      expect(QUALITY_TIERS[0]).toMatchObject({ dprMax: 1.5, pixelBudget: 0, shadowSize: 1024, shadowEvery: 1, idleFps: 0, activeFps: 0, walkerShadow: true });
      expect(QUALITY_TIERS[2]).toMatchObject({ dprMax: 1, shadowEvery: 4, walkerShadow: false });
    });

    it.each([
      [{ forced: "", tv: false, software: false, deviceMemory: 0 }, 0],
      [{ forced: "", tv: true, software: false, deviceMemory: 0 }, 2],
      [{ forced: "", tv: false, software: true, deviceMemory: 0 }, 2],
      [{ forced: "", tv: false, software: false, deviceMemory: 2 }, 2],
      [{ forced: "", tv: false, software: false, deviceMemory: 8 }, 0],
      [{ forced: "high", tv: true, software: true, deviceMemory: 2 }, 0],
      [{ forced: "medium", tv: false, software: false, deviceMemory: 0 }, 1],
      [{ forced: "low", tv: false, software: false, deviceMemory: 0 }, 2],
      [{ forced: "ultra", tv: false, software: false, deviceMemory: 0 }, 0],
    ])("picks the start tier for %j as %i", (env, expected) => {
      expect(load().pickStartTier(env)).toBe(expected);
    });

    const run = (g: { step: (ts: number, rendered: boolean) => number }, from: number, to: number, gap: number, rendered = true) => {
      const stepped: number[] = [];
      for (let ts = from; ts <= to; ts += gap) {
        const r = g.step(ts, rendered);
        if (r >= 0) stepped.push(r);
      }
      return stepped;
    };

    it("steps down one tier per slow 2 s window, never below low, and settles 2.5 s after each step", () => {
      const g = load().createQualityGovernor(0, 0);
      g.hold = false;
      expect(run(g, 3000, 12000, 40)).toEqual([1, 2]);
      expect(run(g, 12040, 24000, 40)).toEqual([]);
    });

    it("never steps down on a smooth 60 Hz run, on one 900 ms hiccup, or on a 30 Hz display whose skipped frames show the refresh", () => {
      const smooth = load().createQualityGovernor(0, 0);
      smooth.hold = false;
      expect(run(smooth, 3000, 30000, 16.7)).toEqual([]);

      const hiccup = load().createQualityGovernor(0, 0);
      hiccup.hold = false;
      const seen: number[] = [];
      let ts = 3000;
      for (let i = 0; i < 300; i++) {
        ts += i === 60 ? 900 : 16.7;
        const r = hiccup.step(ts, true);
        if (r >= 0) seen.push(r);
      }
      expect(seen).toEqual([]);

      const slowDisplay = load().createQualityGovernor(1, 0);
      slowDisplay.hold = false;
      expect(run(slowDisplay, 3000, 30000, 33.3, false)).toEqual([]);
    });

    it("never steps down when the tier was asked for in the address (locked)", () => {
      const g = load().createQualityGovernor(0, 0) as unknown as { hold: boolean; locked: boolean; step: (ts: number, r: boolean) => number };
      g.hold = false;
      g.locked = true;
      expect(run(g, 3000, 20000, 40)).toEqual([]);
    });

    it("holds while the models load and restarts its window after a gap longer than five seconds", () => {
      const held = load().createQualityGovernor(0, 0);
      expect(run(held, 3000, 20000, 60)).toEqual([]);
      const g = load().createQualityGovernor(0, 0);
      g.hold = false;
      run(g, 3000, 4500, 40);
      g.step(11000, true);
      expect(run(g, 11040, 12900, 40)).toEqual([]);
    });
  });

  describe("frame loop", () => {
    it("catches up at most MAX_CATCHUP_STEPS simulation steps per frame, not 8", () => {
      let steps = 0;
      const harness = createOfficeFrameHarness({
        animationClock: { getDelta: () => 0.25, elapsedTime: 1 },
        updateLife: () => { steps++; },
      });
      harness.scheduleFrame();
      harness.renderFrame(1000);
      const cap = vm.runInContext("MAX_CATCHUP_STEPS", harness.ctx) as number;
      expect(cap).toBeLessThanOrEqual(3);
      expect(steps).toBe(cap);
    });

    it.each([
      ["idle low tier renders every other 60 Hz frame", { idleFps: 30, activeFps: 30, shadowEvery: 1 }, 0, [true, false, true, false]],
      ["uncapped high tier renders every frame", { idleFps: 0, activeFps: 0, shadowEvery: 1 }, 0, [true, true, true, true]],
      ["a drag renders every frame on a tier with an active rate of 0", { idleFps: 30, activeFps: 0, shadowEvery: 1 }, 1, [true, true, true, true]],
    ])("%s", (_name, tierSetting, pointerCount, expected) => {
      const steps: Array<[number, boolean]> = [];
      const pointers = new Map<number, number>();
      for (let i = 0; i < (pointerCount as number); i++) pointers.set(i, i);
      const harness = createOfficeFrameHarness({
        tier: tierSetting,
        pointers,
        governor: { lastTs: 0, step: (ts: number, rendered: boolean) => { steps.push([ts, rendered]); return -1; } },
      });
      harness.scheduleFrame();
      [1000, 1016.7, 1033.4, 1050.1].forEach((ts) => harness.renderFrame(ts));
      expect(steps.map(([, rendered]) => rendered)).toEqual(expected);
      expect(harness.events.filter((e) => e === "render").length).toBe((expected as boolean[]).filter(Boolean).length);
      expect(steps.map(([ts]) => ts)).toEqual([1000, 1016.7, 1033.4, 1050.1]);
    });

    it("refreshes the shadow map only every shadowEvery-th rendered frame on a reduced tier", () => {
      const shadowMap = { needsUpdate: false };
      let updates = 0;
      Object.defineProperty(shadowMap, "needsUpdate", { get: () => false, set: (v: boolean) => { if (v) updates++; } });
      const harness = createOfficeFrameHarness({ tier: { idleFps: 0, activeFps: 0, shadowEvery: 4 }, renderer: { render: () => undefined, shadowMap } });
      harness.scheduleFrame();
      for (let i = 0; i < 8; i++) harness.renderFrame(1000 + i * 16.7);
      expect(updates).toBe(2);
    });

    it("keeps rendering when the simulation throws, and reports the error once per frame", () => {
      const errors: unknown[] = [];
      const harness = createOfficeFrameHarness({
        animationClock: { getDelta: () => 0.02, elapsedTime: 1 },
        updateLife: () => { throw new Error("sim failed"); },
        reportFrameError: (err: unknown) => { errors.push(err); },
      });
      harness.scheduleFrame();
      harness.renderFrame(1000);
      expect(harness.events).toContain("render");
      expect(errors).toHaveLength(1);
    });

    it("still moves the camera and renders when the character animation throws", () => {
      const errors: unknown[] = [];
      const harness = createOfficeFrameHarness({
        animationClock: { getDelta: () => 0.02, elapsedTime: 1 },
        glbTick: () => { throw new Error("animation failed"); },
        reportFrameError: (err: unknown) => { errors.push(err); },
      });
      harness.ctx.goal.theta = 1;
      harness.scheduleFrame();
      harness.renderFrame(1000);
      expect(errors).toHaveLength(1);
      expect(harness.ctx.cur.theta).toBeGreaterThan(0);
      expect(harness.events).toContain("render");
    });

    it("renders nothing while the WebGL context is lost but keeps the animation loop alive", () => {
      const harness = createOfficeFrameHarness();
      harness.scheduleFrame();
      vm.runInContext("ctxLost = true", harness.ctx);
      harness.renderFrame(1000);
      expect(harness.events).toEqual([]);
      expect(harness.callbacks).toHaveLength(1);
    });

    it("restarts a stalled loop from the watchdog and lets only the new loop run", () => {
      let now = 1000;
      const harness = createOfficeFrameHarness({ performance: { now: () => now } });
      harness.scheduleFrame();
      harness.renderFrame(1000);
      expect(harness.callbacks).toHaveLength(1);
      now = 5000;
      vm.runInContext("watchdogTick()", harness.ctx);
      expect(harness.callbacks).toHaveLength(2);
      const stale = harness.callbacks.shift()!;
      (stale as (ts?: number) => void)(5016);
      expect(harness.events.filter((e) => e === "render")).toHaveLength(1);
      harness.renderFrame(5016);
      expect(harness.events.filter((e) => e === "render")).toHaveLength(2);
      expect(harness.callbacks).toHaveLength(1);
    });

    it("does not restart the loop from the watchdog while the tab is hidden or the loop is healthy", () => {
      let now = 1000;
      const harness = createOfficeFrameHarness({ performance: { now: () => now } });
      harness.scheduleFrame();
      harness.renderFrame(1000);
      now = 1900;
      vm.runInContext("watchdogTick()", harness.ctx);
      expect(harness.callbacks).toHaveLength(1);
      now = 9000;
      (harness.ctx.document as { hidden: boolean }).hidden = true;
      vm.runInContext("watchdogTick()", harness.ctx);
      expect(harness.callbacks).toHaveLength(1);
    });
  });

  describe("no layout reads in the per-frame path", () => {
    it("keeps size and layout reads out of layoutOverlays and the viewport-driven helpers", () => {
      const body = between("        function layoutOverlays() {", "        function layoutIfNeeded() {");
      expect(body).not.toMatch(/offsetWidth|offsetHeight|clientWidth|clientHeight|getBoundingClientRect|querySelector|getComputedStyle/);
    });

    it("has no backdrop-filter anywhere in the page styles", () => {
      const styles = [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((m) => m[1]).join("\n");
      expect(styles.length).toBeGreaterThan(1000);
      expect(styles).not.toMatch(/backdrop-filter/);
    });

    it("reads a box once, serves it from the cache, and reads again after a content mutation or a viewport change", () => {
      const code = between("var sizeCache = new Map();", "        O.measureEl = measureEl;");
      let reads = 0;
      const cssVars: Record<string, string> = {};
      let records: unknown[] = [];
      class FakeObserver {
        observe() {}
        takeRecords() { const r = records; records = []; return r; }
      }
      const el = { get offsetWidth() { reads++; return 80; }, offsetHeight: 20 };
      const ctx = vm.createContext({
        Map,
        Math,
        window: { MutationObserver: FakeObserver },
        document: { getElementById: () => ({}), querySelector: () => ({ offsetWidth: 0, getBoundingClientRect: () => ({ top: 0, bottom: 50 }) }), fonts: undefined },
        wrap: { clientWidth: 900, clientHeight: 500, getBoundingClientRect: () => ({ top: 0 }), style: { setProperty: (name: string, value: string) => { cssVars[name] = value; } } },
        layoutDirty: false,
      });
      vm.runInContext(`${code}\nthis.api = { measureEl, flushOverlaySizes, measureViewport };`, ctx);
      const api = (ctx as unknown as { api: { measureEl: (e: unknown) => { w: number; h: number }; flushOverlaySizes: () => void; measureViewport: () => void } }).api;
      expect(api.measureEl(el)).toEqual({ w: 80, h: 20 });
      api.flushOverlaySizes();
      api.measureEl(el);
      expect(reads).toBe(1);
      records = [{ type: "characterData" }];
      api.flushOverlaySizes();
      api.measureEl(el);
      expect(reads).toBe(2);
      api.measureViewport();
      api.measureEl(el);
      expect(reads).toBe(3);
      expect(cssVars["--stack-top"]).toBe("58px");
    });

    it("keeps the toast, the loading pill and the error box in one status column under the header", () => {
      const stack = html.match(/<div class="status-stack" id="statusStack">([\s\S]*?)<\/div>\s*\n\s*<div class="bubble"/);
      expect(stack).not.toBeNull();
      expect(stack![1]).toContain('id="toast"');
      expect(stack![1]).toContain('id="loadingPill"');
      expect(stack![1]).toContain('id="errBox"');
      const styles = [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((m) => m[1]).join("\n");
      const css = postcss.parse(styles);
      for (const selector of [".toast", ".loading-pill", ".err"]) {
        const rule = css.nodes.find((node) => node.type === "rule" && node.selector === selector);
        if (!rule || !("nodes" in rule)) throw new Error(`${selector} rule missing`);
        const decls = (rule.nodes ?? []).filter((n) => n.type === "decl").map((n) => [(n as any).prop, (n as any).value]);
        expect(decls).toContainEqual(["position", "relative"]);
        expect(decls.map((d) => d[0])).not.toContain("top");
      }
    });

    it("hides a room tag whose anchor is off the screen instead of dragging it to the edge", () => {
      const body = between("        function layoutOverlays() {", "        function layoutIfNeeded() {");
      expect(body).toContain('if (!s || s.x < 0 || s.x > W || s.y < 0 || s.y > H) { tag.style.display = "none"; return; }');
    });

    it("dismisses the toast when a card opens so the two never share the strip under the header", () => {
      const body = between("        function selectPerson(p) {", "        function closeBubble() {");
      expect(body).toMatch(/toastEl\.hidden = true;\s*bubble\.hidden = false;/);
    });

    it("places the card below the person when the space above would run under the header or the status column", () => {
      const code = between("        function positionBubble() {", "        function selectPerson(p) {");
      const style: Record<string, string> = {};
      const ctx = vm.createContext({
        Math,
        bubble: { hidden: false, style },
        selectedId: "salem",
        deskPos: { salem: { visible: true, x: 200, y: 200, h: 10 } },
        wrap: { clientWidth: 400, clientHeight: 400 },
        window: { __office: { flushOverlaySizes: () => undefined, measureEl: () => ({ w: 100, h: 80 }), viewW: () => 400, viewH: () => 400, topGuard: () => 120, guardBottom: () => 6 } },
      });
      vm.runInContext(code + "\npositionBubble();", ctx);
      /* above would be y = 200 - 10 - 80 - 10 = 100, which is under the 120 px guard, so the card goes below: 200 + 10 + 10 */
      expect(style.top).toBe("220px");
    });

    it("clamps every projected overlay inside the screen and below the header before writing its transform", () => {
      const body = between("        function layoutOverlays() {", "        function layoutIfNeeded() {");
      expect(body).toMatch(/r\.cx = Math\.max\(r\.w \/ 2 \+ 2, Math\.min\(W - r\.w \/ 2 - 2, r\.cx\)\);/);
      expect(body).toMatch(/r\.cy = Math\.max\(minTop \+ r\.h \/ 2, Math\.min\(H - r\.h \/ 2 - 2, r\.cy\)\);/);
    });
  });

  describe("WebGL context loss", () => {
    const load = () => {
      const code = between("/* ===== resilience begin", "/* ===== resilience end ===== */");
      const handlers: Record<string, (e?: unknown) => void> = {};
      const timers: Array<{ cb: () => void; ms: number }> = [];
      const toast = { hidden: true, textContent: "" };
      const calls = { restore: 0, restart: 0, reload: 0, needsUpdate: false, lost: false };
      const store: Record<string, string> = {};
      const ctx = vm.createContext({
        Math, Number, Date,
        ctxLost: false,
        shadowTick: 5,
        lastFrameAt: 0,
        performance: { now: () => 0 },
        watchdogTick: () => undefined,
        restartFrameLoop: () => { calls.restart++; },
        getRenderPixelRatio: () => 1,
        wrap: { clientWidth: 100, clientHeight: 50 },
        document: { hidden: false, getElementById: () => toast },
        renderer: {
          domElement: { addEventListener: (name: string, fn: (e?: unknown) => void) => { handlers[name] = fn; } },
          getContext: () => ({ getExtension: () => (calls.lost ? null : { restoreContext: () => { calls.restore++; } }) }),
          setPixelRatio: () => undefined,
          setSize: () => undefined,
          shadowMap: { set needsUpdate(v: boolean) { calls.needsUpdate = v; } },
        },
        window: {
          setInterval: () => 0,
          addEventListener: () => undefined,
          setTimeout: (cb: () => void, ms: number) => timers.push({ cb, ms }),
          sessionStorage: { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => { store[k] = v; } },
          location: { reload: () => { calls.reload++; } },
        },
      });
      vm.runInContext(code, ctx);
      return { ctx, handlers, timers, toast, calls, store };
    };

    it("pauses on loss, shows a notice, asks for a restore, and resumes the loop on restore without a reload", () => {
      const h = load();
      let prevented = false;
      h.handlers.webglcontextlost({ preventDefault: () => { prevented = true; h.calls.lost = true; } });
      expect(prevented).toBe(true);
      expect(vm.runInContext("ctxLost", h.ctx)).toBe(true);
      expect(h.toast.hidden).toBe(false);
      expect(h.timers[0].ms).toBe(1500);
      h.timers.shift()!.cb();
      expect(h.calls.restore).toBe(1);
      expect(h.timers[0].ms).toBe(3000);
      h.handlers.webglcontextrestored();
      expect(vm.runInContext("ctxLost", h.ctx)).toBe(false);
      expect(h.toast.hidden).toBe(true);
      expect(h.calls.restart).toBe(1);
      expect(h.calls.needsUpdate).toBe(true);
      expect(h.calls.reload).toBe(0);
    });

    it("reloads once as the last resort after 20 failed restores, and never twice within five minutes", () => {
      const h = load();
      h.handlers.webglcontextlost({ preventDefault: () => { h.calls.lost = true; } });
      for (let i = 0; i < 25 && h.timers.length; i++) h.timers.shift()!.cb();
      expect(h.calls.restore).toBe(20);
      expect(h.calls.reload).toBe(1);
      h.handlers.webglcontextlost({ preventDefault: () => undefined });
      for (let i = 0; i < 25 && h.timers.length; i++) h.timers.shift()!.cb();
      expect(h.calls.reload).toBe(1);
    });
  });

  describe("keyboard and TV remote", () => {
    const names = EXPECTED_FEED_KEYS;
    type Anchor = { x: number; y: number; visible: boolean };
    const gridAnchors = (): Record<string, Anchor> => Object.fromEntries(names.map((n, i) => [n, { x: 100 + (i % 3) * 120, y: 100 + Math.floor(i / 3) * 70, visible: true }]));

    const load = (anchors: Record<string, Anchor> = gridAnchors(), extra: Record<string, unknown> = {}) => {
      const code = between("/* ===== Keyboard and TV remote begin", "/* ===== Keyboard and TV remote end ===== */");
      const handlers: Record<string, (e: any) => void> = {};
      const classes: Record<string, Set<string>> = Object.fromEntries(names.map((n) => [n, new Set<string>()]));
      const spies = { selected: [] as string[], closed: 0, nudge: [] as number[][], home: 0, zoom: [] as number[], focusedButton: 0 };
      const bubble = {
        hidden: true,
        contains: (el: unknown) => el === state.cardButton,
        querySelector: () => ({ focus: () => { spies.focusedButton++; } }),
      };
      const state: { cardButton: unknown; active: unknown } = { cardButton: { tagName: "BUTTON" }, active: null };
      const body = { tagName: "BODY" };
      const ctx = vm.createContext({
        Math, Array, Object,
        PEOPLE: names.map((name) => ({ name })),
        plateEls: Object.fromEntries(names.map((n) => [n, { classList: { add: (c: string) => classes[n].add(c), remove: (c: string) => classes[n].delete(c) } }])),
        bubble,
        selectedId: null,
        trackedName: "someone",
        wrap: { clientWidth: 400, clientHeight: 400 },
        selectPerson: (p: { name: string }) => { spies.selected.push(p.name); bubble.hidden = false; (ctx as any).selectedId = p.name; },
        closeBubble: () => { spies.closed++; bubble.hidden = true; (ctx as any).selectedId = null; },
        document: {
          body,
          get activeElement() { return state.active ?? body; },
          addEventListener: (name: string, fn: (e: any) => void) => { handlers[name] = fn; },
          getElementById: () => ({ focus: () => undefined }),
          querySelectorAll: () => [],
        },
        window: { __office3d: { nudgeView: (a: number, b: number) => spies.nudge.push([a, b]), goHome: () => { spies.home++; }, zoomBy: (f: number) => spies.zoom.push(f) } },
        ...extra,
      });
      vm.runInContext(code, ctx);
      Object.assign((ctx as any).plateAnchors, anchors);
      const press = (key: string, props: Record<string, unknown> = {}) => {
        let prevented = false;
        handlers.keydown({ key, keyCode: 0, defaultPrevented: false, preventDefault: () => { prevented = true; }, ...props });
        return prevented;
      };
      const focused = () => names.find((n) => classes[n].has("kbd-focus")) ?? null;
      return { ctx: ctx as any, press, focused, spies, bubble, state, handlers, classes };
    };

    it("puts the ring on the person nearest the screen centre on the first arrow press and moves nothing else", () => {
      const k = load();
      expect(k.press("ArrowRight")).toBe(true);
      expect(k.focused()).toBe("salem");
      expect(k.spies.nudge).toEqual([]);
      expect(k.spies.selected).toEqual([]);
    });

    it.each([
      ["ArrowRight", "salem", "alatra"],
      ["ArrowLeft", "salem", "hagras"],
      ["ArrowDown", "salem", "ashraf"],
      ["ArrowUp", "ashraf", "salem"],
    ])("%s moves the ring from %s to the next person in that direction, %s", (key, from, to) => {
      const k = load();
      k.press("ArrowRight");
      if (from !== "salem") { k.press("ArrowDown"); }
      expect(k.focused()).toBe(from);
      k.press(key);
      expect(k.focused()).toBe(to);
    });

    it.each([
      ["ArrowRight", [-0.16, 0]],
      ["ArrowLeft", [0.16, 0]],
      ["ArrowUp", [0, -0.07]],
      ["ArrowDown", [0, 0.07]],
    ])("%s at the edge turns or tilts the camera instead of moving the ring", (key, expected) => {
      const anchors: Record<string, Anchor> = Object.fromEntries(names.map((n) => [n, { x: 200, y: 200, visible: false }]));
      anchors.nafady = { x: 200, y: 200, visible: true };
      const k = load(anchors);
      k.press("ArrowRight");
      expect(k.focused()).toBe("nafady");
      k.press(key);
      expect(k.focused()).toBe("nafady");
      expect(k.spies.nudge[k.spies.nudge.length - 1].map((v) => Math.abs(v) < 1e-9 ? 0 : v)).toEqual(expected);
    });

    it("opens the focused person's card on OK, Enter or Space and moves the focus into the card", () => {
      for (const [key, keyCode] of [["Enter", 13], ["Enter", 0], [" ", 32], [" ", 0], ["Select", 0], ["OK", 0]] as Array<[string, number]>) {
        const k = load();
        k.press("ArrowRight");
        expect(k.press(key, { keyCode })).toBe(true);
        expect(k.spies.selected).toEqual(["salem"]);
        expect(k.spies.focusedButton).toBe(1);
      }
    });

    it("does nothing on OK when no person has the ring yet", () => {
      const k = load();
      expect(k.press("Enter")).toBe(false);
      expect(k.spies.selected).toEqual([]);
    });

    it.each([
      [{ key: "Escape" }],
      [{ key: "Backspace" }],
      [{ key: "", keyCode: 8 }],
      [{ key: "BrowserBack" }],
      [{ key: "GoBack" }],
      [{ key: "XF86Back" }],
      [{ key: "Unidentified", keyCode: 10009 }],
      [{ key: "Unidentified", keyCode: 461 }],
    ])("Back key %j closes an open card, keeps the ring on that person, and clears tracking", (back) => {
      const k = load();
      k.press("ArrowRight");
      k.press("Enter");
      expect(k.bubble.hidden).toBe(false);
      expect(k.press((back as { key: string }).key, back as Record<string, unknown>)).toBe(true);
      expect(k.spies.closed).toBe(1);
      expect(k.bubble.hidden).toBe(true);
      expect(k.focused()).toBe("salem");
      expect(vm.runInContext("trackedName", k.ctx)).toBe(null);
    });

    it("lets a Back key through when no card is open and nothing is tracked, and still clears tracking on Escape", () => {
      const k = load();
      vm.runInContext("trackedName = null", k.ctx);
      expect(k.press("BrowserBack")).toBe(false);
      expect(k.press("Backspace")).toBe(false);
      expect(k.spies.closed).toBe(0);
      const t = load();
      expect(t.press("Escape")).toBe(true);
      expect(vm.runInContext("trackedName", t.ctx)).toBe(null);
      expect(t.press("Escape")).toBe(false);
    });

    it("keeps Backspace working inside an INPUT without closing the open card or preventing default", () => {
      const k = load();
      k.press("ArrowRight");
      k.press("Enter");
      expect(k.bubble.hidden).toBe(false);
      k.state.active = { tagName: "INPUT" };
      expect(k.press("Backspace")).toBe(false);
      expect(k.spies.closed).toBe(0);
      expect(k.bubble.hidden).toBe(false);
    });

    it("leaves the arrows to the card buttons while a card button has the focus", () => {
      const k = load();
      k.press("ArrowRight");
      const before = k.focused();
      k.state.cardButton = { tagName: "BUTTON", getBoundingClientRect: () => ({ left: 0, top: 0, width: 10, height: 10 }) };
      k.state.active = k.state.cardButton;
      k.press("ArrowRight");
      expect(k.focused()).toBe(before);
      expect(k.spies.nudge).toEqual([]);
    });

    it("ignores keys with Ctrl, Meta or Alt, and keys typed into a text field", () => {
      const k = load();
      expect(k.press("ArrowRight", { ctrlKey: true })).toBe(false);
      k.state.active = { tagName: "INPUT" };
      expect(k.press("ArrowRight")).toBe(false);
      expect(k.focused()).toBe(null);
    });

    it("steps through all 12 people in reading order with PageDown and returns to the start", () => {
      const k = load();
      const seen: string[] = [];
      for (let i = 0; i < 12; i++) { k.press("PageDown"); seen.push(k.focused()!); }
      expect(new Set(seen).size).toBe(12);
      k.press("PageDown");
      expect(k.focused()).toBe(seen[0]);
      k.press("PageUp");
      expect(k.focused()).toBe(seen[11]);
    });

    it("every person can reach every other person with the four arrows on the desk grid", () => {
      const anchors = gridAnchors();
      const k = load(anchors);
      const pick = (from: string, dx: number, dy: number) => vm.runInContext(`kbdPick(plateAnchors, ${JSON.stringify(names)}, ${JSON.stringify(from)}, ${dx}, ${dy})`, k.ctx) as string | null;
      for (const start of names) {
        const seen = new Set([start]);
        const queue = [start];
        while (queue.length) {
          const at = queue.shift()!;
          for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
            const next = pick(at, dx, dy);
            if (next && !seen.has(next)) { seen.add(next); queue.push(next); }
          }
        }
        expect(seen.size).toBe(12);
      }
    });

    it("sets Home, plus and minus to the view reset and zoom", () => {
      const k = load();
      k.press("Home");
      k.press("+");
      k.press("-");
      expect(k.spies.home).toBe(1);
      expect(k.spies.zoom).toEqual([0.88, 1.14]);
    });

    it("drops the ring on a pointer press so the mouse and the remote never show two highlights", () => {
      const k = load();
      k.press("ArrowRight");
      expect(k.focused()).toBe("salem");
      k.handlers.pointerdown({});
      expect(k.focused()).toBe(null);
    });
  });

  describe("mouse wheel and trackpad zoom", () => {
    const zoom = (event: Record<string, unknown>, radius = 40) => {
      const start = html.indexOf('el.addEventListener("wheel", function (e) {');
      const end = html.indexOf("\n        }, { passive: false });", start) + "\n        }, { passive: false });".length;
      const handlers: Record<string, (e: unknown) => void> = {};
      const goal = { radius };
      const ctx = vm.createContext({ el: { addEventListener: (n: string, h: (e: unknown) => void) => { handlers[n] = h; } }, goal, home: { radius: 40 }, Math });
      vm.runInContext(html.slice(start, end), ctx);
      handlers.wheel({ preventDefault: () => undefined, ...event });
      return goal.radius;
    };

    it("zooms by the same step for 3 wheel lines (Firefox) as for 99 pixels", () => {
      expect(zoom({ deltaY: 3, deltaMode: 1 })).toBeCloseTo(zoom({ deltaY: 99, deltaMode: 0 }), 6);
    });

    it("makes a small trackpad pinch (ctrl + wheel) zoom by a visible step", () => {
      expect(zoom({ deltaY: -5, ctrlKey: true })).toBeCloseTo(40 * (1 - 40 * 0.0011), 6);
    });

    it("never zooms by more than 120 units in one event", () => {
      expect(zoom({ deltaY: 5000 })).toBeCloseTo(40 * (1 + 120 * 0.0011), 6);
    });
  });
});


describe("DT-20261207-office-tv-error: muted errors, banner, debug panel, TV start, first paint", () => {
  const html = readFileSync("public/office/index.html", "utf8");
  const between = (start: string, end: string) => {
    const a = html.indexOf(start);
    const b = html.indexOf(end, a + start.length);
    if (a < 0 || b <= a) throw new Error(`office block missing: ${start}`);
    return html.slice(a, b);
  };

  describe("error report (global handler + banner)", () => {
    type Box = { hidden: boolean; textContent: string; attrs: Record<string, string>; setAttribute: (k: string, v: string) => void; getAttribute: (k: string) => string | null };
    const load = (opts: { three?: boolean; now?: () => number } = {}) => {
      const code = between("/* ===== error report begin", "/* ===== error report end ===== */");
      const box: Box = {
        hidden: true, textContent: "", attrs: {},
        setAttribute(k, v) { box.attrs[k] = v; },
        getAttribute(k) { return k in box.attrs ? box.attrs[k] : null; },
      };
      const handlers: Record<string, (e: any) => void> = {};
      const timers: Array<{ fn: () => void; ms: number }> = [];
      const doc = { hidden: false };
      let now = 1000;
      const win: Record<string, unknown> = { addEventListener: (n: string, fn: (e: any) => void) => { handlers[n] = fn; }, setTimeout: (fn: () => void, ms: number) => { timers.push({ fn, ms }); return timers.length; } };
      if (opts.three !== false) win.THREE = {};
      const ctx = vm.createContext({ window: win, document: doc, errBox: box, performance: { now: opts.now ?? (() => now) }, String, Number, Math });
      vm.runInContext(code, ctx);
      const diag = (win as any).__officeDiag;
      return { box, diag, win, doc, timers, fire: (e: Record<string, unknown>) => handlers.error(e), reject: (e: Record<string, unknown>) => handlers.unhandledrejection(e), tick: (ms: number) => { now += ms; }, setNow: (v: number) => { now = v; } };
    };

    it("A1: a muted error (Script error., no error object, no file or line 0) never shows the red box but is counted and kept", () => {
      const r = load();
      r.fire({ message: "Script error.", filename: "", lineno: 0, colno: 0, error: null });
      r.fire({ message: "", filename: "", lineno: 0, error: null });
      r.fire({ message: "Script error.", filename: "https://cdn.example/x.js", lineno: 0, error: null });
      expect(r.box.hidden).toBe(true);
      expect(r.box.textContent).toBe("");
      expect(r.diag.mutedCount).toBe(3);
      expect(r.diag.errors).toHaveLength(3);
      expect(r.diag.errors.every((e: any) => e.muted === true)).toBe(true);
    });

    it("A2: a real error from the page's own script still shows the box with its message", () => {
      const r = load();
      r.fire({ message: "Uncaught ReferenceError: foo is not defined", filename: "https://diger.tech/office", lineno: 812, error: new ReferenceError("foo is not defined") });
      expect(r.box.hidden).toBe(false);
      expect(r.box.textContent).toBe("Something went wrong rendering the scene: Uncaught ReferenceError: foo is not defined");
      expect(r.diag.mutedCount).toBe(0);
      expect(r.diag.errors[0]).toMatchObject({ muted: false, file: "https://diger.tech/office", line: 812 });
    });

    it("A2 counter: 'Script error.' that carries an error object or a real file and line is NOT muted", () => {
      const withObject = load();
      withObject.fire({ message: "Script error.", filename: "", lineno: 0, error: new Error("x") });
      expect(withObject.box.hidden).toBe(false);
      const withFile = load();
      withFile.fire({ message: "Script error.", filename: "https://diger.tech/office", lineno: 7, error: null });
      expect(withFile.box.hidden).toBe(false);
      const realEmpty = load();
      realEmpty.fire({ message: "", filename: "https://diger.tech/office", lineno: 7, error: null });
      expect(realEmpty.box.hidden).toBe(false);
      expect(realEmpty.box.textContent).toContain("unknown error");
    });

    it("keeps the old rule: no red box before the 3D library exists, but the error is still recorded", () => {
      const r = load({ three: false });
      r.fire({ message: "boom", filename: "https://diger.tech/office", lineno: 3, error: new Error("boom") });
      expect(r.box.hidden).toBe(true);
      expect(r.diag.total).toBe(1);
    });

    it("ignores the harmless ResizeObserver loop notices (counted, no red box)", () => {
      const r = load();
      r.fire({ message: "ResizeObserver loop completed with undelivered notifications.", filename: "", lineno: 0, error: null });
      r.fire({ message: "ResizeObserver loop limit exceeded", filename: "", lineno: 0, error: null });
      expect(r.box.hidden).toBe(true);
      expect(r.diag.mutedCount).toBe(2);
      expect(r.diag.errors[0].benign).toBe(true);
    });

    it("A5: never prints a data: URL, in the box or in the kept record", () => {
      const r = load();
      const uri = "data:application/javascript;base64," + "A".repeat(3000);
      r.fire({ message: "Uncaught TypeError at " + uri, filename: uri, lineno: 4, error: new Error("x") });
      expect(r.box.textContent).toContain("[data URL omitted]");
      expect(r.box.textContent).not.toContain("data:");
      expect(r.box.textContent.length).toBeLessThan(600);
      expect(JSON.stringify(r.diag.errors)).not.toContain("data:");
    });

    it("keeps only the last 3 errors but counts all of them, and records unhandled rejections without a red box", () => {
      const r = load();
      for (let i = 1; i <= 5; i++) r.fire({ message: "e" + i, filename: "https://diger.tech/office", lineno: i, error: new Error("e" + i) });
      r.reject({ reason: new Error("model failed") });
      expect(r.diag.total).toBe(6);
      expect(r.diag.errors.map((e: any) => e.message)).toEqual(["e4", "e5", "model failed"]);
      expect(r.diag.errors[2].rejection).toBe(true);
    });

    it("A4: the box hides itself after 10 drawn frames AND 5 s with no new error, and only then", () => {
      const r = load();
      r.fire({ message: "late", filename: "https://diger.tech/office", lineno: 1, error: new Error("late") });
      for (let i = 0; i < 9; i++) r.diag.frameOk();
      r.tick(6000);
      r.diag.frameOk();   /* 10th frame, 6 s later */
      expect(r.box.hidden).toBe(true);
      expect(r.box.textContent).toBe("");
      expect(r.diag.softAt).toBe(0);
    });

    it("A4 counters: 100 frames in under 5 s, or 9 frames over 60 s, or a new error in between, keep the box", () => {
      const fast = load();
      fast.fire({ message: "a", filename: "f", lineno: 1, error: new Error("a") });
      fast.tick(4900);
      for (let i = 0; i < 100; i++) fast.diag.frameOk();
      expect(fast.box.hidden).toBe(false);
      const few = load();
      few.fire({ message: "a", filename: "f", lineno: 1, error: new Error("a") });
      few.tick(60000);
      for (let i = 0; i < 9; i++) few.diag.frameOk();
      expect(few.box.hidden).toBe(false);
      const again = load();
      again.fire({ message: "a", filename: "f", lineno: 1, error: new Error("a") });
      for (let i = 0; i < 8; i++) again.diag.frameOk();
      again.tick(6000);
      again.fire({ message: "b", filename: "f", lineno: 2, error: new Error("b") });
      again.diag.frameOk(); again.diag.frameOk();
      expect(again.box.hidden).toBe(false);
      expect(again.diag.softFrames).toBe(2);
    });

    it("A4 counter: a message that is not a soft error (3D library missing, written by the page) is never hidden", () => {
      const r = load();
      r.box.hidden = false;
      r.box.textContent = "Could not load the 3D library — try refreshing the page.";
      r.diag.softAt = 0;
      r.tick(60000);
      for (let i = 0; i < 100; i++) r.diag.frameOk();
      expect(r.box.hidden).toBe(false);
      /* even when an earlier soft error armed the timer, a box without the soft mark stays */
      r.diag.softAt = 1;
      r.box.attrs = {};
      for (let i = 0; i < 100; i++) r.diag.frameOk();
      expect(r.box.hidden).toBe(false);
    });

    it("A3: the frame-error path marks its box as soft (same hide-again rule) and keeps its message with the stack", () => {
      const start = html.indexOf("function reportFrameError(err)");
      const end = html.indexOf("\n        var animationClock =", start);
      const box = { hidden: true, textContent: "" };
      let marked = 0;
      const ctx = vm.createContext({ console: { error: () => undefined }, document: { getElementById: () => box }, window: { console: { error: () => undefined }, __officeDiag: { markSoft: () => { marked++; } } } });
      vm.runInContext(`${html.slice(start, end)}; var e1 = new Error("frame failure"); reportFrameError(e1); reportFrameError(e1);`, ctx);
      expect(box.hidden).toBe(false);
      expect(box.textContent).toContain("Something went wrong rendering the 3D scene:\nframe failure");
      expect(marked).toBe(1);
    });

    it("N3: the probe consumes only its own event: the readable one by its marker, the muted one by the flag its script just set", () => {
      const readable = load();
      readable.diag.probeAt = 1000;
      readable.fire({ message: "Uncaught Error: office-probe", filename: "data:application/javascript,window.__officeProbeRan=1;throw", lineno: 1, error: new Error("office-probe") });
      expect(readable.diag.probe).toMatchObject({ muted: false });
      expect(readable.diag.total).toBe(0);
      expect(readable.box.hidden).toBe(true);
      const muted = load();
      muted.diag.probeAt = 1000;
      muted.win.__officeProbeRan = 1;
      muted.fire({ message: "Script error.", filename: "", lineno: 0, error: null });
      expect(muted.diag.probe).toMatchObject({ muted: true });
      expect(muted.diag.total).toBe(0);
      expect(muted.timers).toHaveLength(0);   /* the probe's muted event must not arm the start watch */
    });

    it("N3: any other error while the panel waits for its probe is recorded normally (real: box + list; muted: counted)", () => {
      const r = load();
      r.diag.probeAt = 1000;
      r.fire({ message: "Uncaught TypeError: x is not a function", filename: "https://diger.tech/office", lineno: 55, error: new TypeError("x") });
      expect(r.diag.probe).toBeNull();
      expect(r.diag.total).toBe(1);
      expect(r.box.hidden).toBe(false);
      const m = load();
      m.diag.probeAt = 1000;
      m.fire({ message: "Script error.", filename: "", lineno: 0, error: null });   /* muted, probe script has NOT run (no flag) */
      expect(m.diag.probe).toBeNull();
      expect(m.diag.mutedCount).toBe(1);
      const late = load();
      late.diag.probeAt = 1000;
      late.tick(60000);   /* a slow TV may run the probe script late: no time limit */
      late.win.__officeProbeRan = 1;
      late.fire({ message: "Script error.", filename: "", lineno: 0, error: null });
      expect(late.diag.probe).toMatchObject({ muted: true });
    });

    it("N3: once the probe has its result, a probe-looking error is an ordinary error", () => {
      const r = load();
      r.diag.probeAt = 1000;
      r.diag.probe = { muted: false, message: "done" };
      r.fire({ message: "Uncaught Error: office-probe", filename: "", lineno: 1, error: new Error("office-probe") });
      expect(r.diag.total).toBe(1);
    });

    it("N2: a muted error with no frame drawn for 20 s shows the generic box (never the raw text); it is soft, so it hides when frames come", () => {
      const r = load();
      r.fire({ message: "Script error.", filename: "", lineno: 0, error: null });
      expect(r.box.hidden).toBe(true);
      expect(r.timers).toHaveLength(1);
      expect(r.timers[0].ms).toBe(20000);
      r.timers[0].fn();
      expect(r.box.hidden).toBe(false);
      expect(r.box.textContent).toBe("The 3D scene did not start. Try refreshing the page.");
      expect(r.box.textContent).not.toContain("Script error");
      expect(r.box.attrs["data-soft"]).toBe("1");
      for (let i = 0; i < 10; i++) r.diag.frameOk();
      r.tick(6000);
      r.diag.frameOk();
      expect(r.box.hidden).toBe(true);
    });

    it("N2 counters: frames keep drawing = no box (A1 holds); one timer for many muted errors; benign and real errors do not arm it", () => {
      const drawing = load();
      drawing.fire({ message: "Script error.", filename: "", lineno: 0, error: null });
      drawing.diag.frameOk();
      drawing.timers[0].fn();
      expect(drawing.box.hidden).toBe(true);
      expect(drawing.diag.watchFrames).toBe(-1);
      const many = load();
      for (let i = 0; i < 5; i++) many.fire({ message: "", filename: "", lineno: 0, error: null });
      expect(many.timers).toHaveLength(1);
      const other = load();
      other.fire({ message: "ResizeObserver loop limit exceeded", filename: "", lineno: 0, error: null });
      other.fire({ message: "real", filename: "https://diger.tech/office", lineno: 1, error: new Error("real") });
      expect(other.timers).toHaveLength(0);
    });

    it("N2 counters: a hidden tab waits and re-checks; a box that is already visible is left alone; a later muted error arms the watch again", () => {
      const hidden = load();
      hidden.fire({ message: "Script error.", filename: "", lineno: 0, error: null });
      hidden.doc.hidden = true;
      hidden.timers[0].fn();
      expect(hidden.box.hidden).toBe(true);
      expect(hidden.timers).toHaveLength(2);
      hidden.doc.hidden = false;
      hidden.timers[1].fn();
      expect(hidden.box.hidden).toBe(false);
      const shown = load();
      shown.fire({ message: "Script error.", filename: "", lineno: 0, error: null });
      shown.box.hidden = false; shown.box.textContent = "Could not load the 3D library — try refreshing the page.";
      shown.timers[0].fn();
      expect(shown.box.textContent).toBe("Could not load the 3D library — try refreshing the page.");
      const again = load();
      again.fire({ message: "Script error.", filename: "", lineno: 0, error: null });
      again.diag.frameOk();
      again.timers[0].fn();
      again.fire({ message: "Script error.", filename: "", lineno: 0, error: null });
      expect(again.timers).toHaveLength(2);
    });
  });

  describe("render loop hooks", () => {
    it("tells the error box a frame was drawn only when that frame raised no new error", () => {
      let oks = 0;
      const diag = { errSeq: 0, frameOk: () => { oks++; } };
      const h = createOfficeFrameHarness({
        animationClock: { getDelta: () => 0.02, elapsedTime: 1 },
        officeDiag: diag,
        reportFrameError: () => { diag.errSeq++; },
        updateLife: () => { if (shouldFail) throw new Error("sim"); },
      });
      let shouldFail = false;
      h.scheduleFrame(); h.renderFrame(1000);
      expect(oks).toBe(1);
      shouldFail = true;
      h.renderFrame(1050);
      expect(oks).toBe(1);
      shouldFail = false;
      h.renderFrame(1100);
      expect(oks).toBe(2);
    });

    it("feeds the debug panel one timestamp per drawn frame, and nothing when the panel is off or the cap skipped the frame", () => {
      const stamps: number[] = [];
      const h = createOfficeFrameHarness({ animationClock: { getDelta: () => 0.02, elapsedTime: 1 }, diagPanel: { frame: (t: number) => stamps.push(t) }, tier: { idleFps: 30, activeFps: 30, shadowEvery: 1 } });
      h.scheduleFrame(); h.renderFrame(1000);
      h.renderFrame(1010);   /* skipped by the 30 fps cap */
      h.renderFrame(1040);
      expect(stamps).toEqual([1000, 1040]);
      const off = createOfficeFrameHarness({ animationClock: { getDelta: () => 0.02, elapsedTime: 1 }, diagPanel: null });
      off.scheduleFrame();
      expect(() => off.renderFrame(1000)).not.toThrow();
    });
  });

  describe("debug panel (opt-in #office_debug=1)", () => {
    type El = { id: string; style: { cssText: string }; textContent: string; attrs: Record<string, string>; setAttribute: (k: string, v: string) => void; src?: string; onerror?: () => void };
    const load = (search = "", hash = "", extra: Record<string, unknown> = {}) => {
      const code = between("/* ===== debug panel begin", "/* ===== debug panel end ===== */");
      const created: El[] = []; const appended: El[] = []; const headAppended: El[] = []; const intervals: Array<() => void> = [];
      const diag: any = { errors: [], total: 0, mutedCount: 0, errSeq: 0, probe: null, probeAt: 0, safeText: (v: unknown) => String(v).replace(/data:[^\s"'<>)]*/gi, "[data URL omitted]"), frameOk: () => undefined };
      const win: any = { __officeDiag: diag, innerWidth: 1920, innerHeight: 1080, __t3a: 100, __t3b: 460, __officeModelsAt: 14500, devicePixelRatio: 1, setInterval: (fn: () => void) => { intervals.push(fn); return 1; } };
      const ctx = vm.createContext({
        window: win, qualityParams: new URLSearchParams(hash), location: { search },
        URLSearchParams, Math, String, Number,
        qualityLog: [{ at: 4300, tier: "low", why: "TV address (hatch_target=tv)" }],
        gpuName: "", screen: { width: 1920, height: 1080 },
        navigator: { userAgent: "Mozilla/5.0 (SMART-TV; Linux; Tizen 6.5) AppleWebKit/537.36 TV Safari/537.36" },
        renderer: { getPixelRatio: () => 0.69, domElement: { width: 1333, height: 750 } },
        performance: { now: () => 12345, getEntriesByType: () => [{ domContentLoadedEventEnd: 4324 }] },
        document: {
          createElement: (tag: string) => { const el: El = { id: "", style: { cssText: "" }, textContent: "", attrs: {}, setAttribute(k, v) { el.attrs[k] = v; } }; (el as any).tag = tag; created.push(el); return el; },
          body: { appendChild: (el: El) => appended.push(el) },
          head: { appendChild: (el: El) => headAppended.push(el) },
        },
        ...extra,
      });
      vm.runInContext(code, ctx);
      return { ctx: ctx as any, created, appended, headAppended, intervals, diag, win };
    };

    it("B off by default: nothing is created, appended, timed or probed", () => {
      const p = load("", "");
      expect(p.ctx.diagPanel).toBeNull();
      expect(p.created).toHaveLength(0);
      expect(p.appended).toHaveLength(0);
      expect(p.headAppended).toHaveLength(0);
      expect(p.intervals).toHaveLength(0);
      expect(p.diag.probeAt).toBe(0);
      expect(load("", "office_quality=low&office_debug=0").ctx.diagPanel).toBeNull();
      expect(load("?office_debug=true", "").ctx.diagPanel).toBeNull();
    });

    it("B on with the hash or with the query: one panel, ignored by pointer and screen readers, never focusable, fixed position", () => {
      for (const p of [load("", "office_debug=1"), load("?office_debug=1", ""), load("", "hatch_target=tv&office_debug=1")]) {
        expect(p.ctx.diagPanel).not.toBeNull();
        expect(p.appended).toHaveLength(1);
        const el = p.appended[0];
        expect(el.id).toBe("officeDebug");
        expect(el.attrs["aria-hidden"]).toBe("true");
        expect(el.attrs.tabindex).toBeUndefined();
        expect(el.style.cssText).toContain("position:fixed");
        expect(el.style.cssText).toContain("pointer-events:none");
        expect(el.style.cssText).toContain("user-select:none");
        expect(p.intervals).toHaveLength(1);
      }
    });

    it("B2: text is large enough for a TV (at least 16 px, 1.35 vw) and the panel is clipped to 56 vw", () => {
      const css = load("", "office_debug=1").appended[0].style.cssText;
      expect(css).toContain("font-size:max(16px,1.35vw)");
      expect(css).toContain("max-width:56vw");
    });

    it("B1: shows fps avg/min of the last 10 s, tier and why, GPU n/a, UA, pixel ratio and canvas, load times, errors and the probe", () => {
      const p = load("", "office_debug=1");
      const panel = p.ctx.diagPanel;
      [0, 500, 1000, 1500, 2000, 2400].forEach((t) => panel.frame(t));
      p.diag.total = 2; p.diag.mutedCount = 1;
      p.diag.errors.push({ muted: true, message: "Script error.", file: "", line: 0 }, { muted: false, message: "Uncaught TypeError: x", file: "https://diger.tech/office", line: 99 });
      p.diag.probe = { muted: true, message: "Script error." };
      const text: string = panel.text();
      expect(text).toContain("FPS  avg 2.1  min 2.0  (last 10 s)");
      expect(text).toContain("TIER low  at 4.3 s  because TV address (hatch_target=tv)");
      expect(text).toContain("GPU  n/a");
      expect(text).toContain("UA   Mozilla/5.0 (SMART-TV; Linux; Tizen 6.5)");
      expect(text).toContain("SCREEN  1920x1080  view 1920x1080  dpr 1  render ratio 0.69  canvas 1333x750");
      expect(text).toContain("LOAD  3D lib 360 ms  page ready 4.3 s  first frame 12.3 s  all models 14.5 s");
      expect(text).toContain("ERRORS  2 seen, 1 muted or ignored");
      expect(text).toContain("muted Script error.");
      expect(text).toContain("real Uncaught TypeError: x  office:99");
      expect(text).toContain("PROBE  a data: script error arrives MUTED");
    });

    it("B1: the tier line is followed by every later step with its reason, and a real GPU string is printed as is", () => {
      const p = load("", "office_debug=1", { gpuName: "Mali-G52" });
      p.ctx.qualityLog.push({ at: 31000, tier: "medium", why: "governor: slow frames, average 160 ms" });
      const text: string = p.ctx.diagPanel.text();
      expect(text).toContain("GPU  Mali-G52");
      expect(text).toContain("  then medium  at 31.0 s  because governor: slow frames, average 160 ms");
    });

    it("B1: the fps window keeps only the last 10 s and reports the slowest gap as min", () => {
      const panel = load("", "office_debug=1").ctx.diagPanel;
      for (let t = 0; t <= 10000; t += 100) panel.frame(t);      /* 10 fps for the first 10 s ... */
      for (let t = 11000; t <= 20000; t += 1000) panel.frame(t); /* ... then 1 fps for the next 10 s */
      expect(panel.text()).toContain("FPS  avg 1.0  min 1.0  (last 10 s)");
    });

    it("B1: never prints a data: URL from the user agent, and the probe is one tiny data: script that reports being blocked", () => {
      const p = load("", "office_debug=1", { navigator: { userAgent: "UA data:text/plain;base64,AAAA more" } });
      expect(p.ctx.diagPanel.text()).not.toContain("data:text");
      expect(p.headAppended).toHaveLength(1);
      const probe = p.headAppended[0];
      expect(probe.src).toMatch(/^data:application\/javascript,/);
      expect(probe.src!.length).toBeLessThan(160);
      expect(probe.src).toContain("window.__officeProbeRan=1;throw%20new%20Error(%27office-probe%27)");
      expect(p.diag.probeAt).toBe(12345);
      probe.onerror!();
      expect(p.diag.probe).toMatchObject({ blocked: true });
      expect(p.ctx.diagPanel.text()).toContain("PROBE  a data: script error arrives blocked");
    });

    it("B3: sends nothing and stores nothing (no fetch, XHR, beacon, socket, storage in the panel block)", () => {
      const block = between("/* ===== debug panel begin", "/* ===== debug panel end ===== */");
      for (const word of ["fetch(", "XMLHttpRequest", "sendBeacon", "WebSocket", "localStorage", "sessionStorage", "indexedDB", "document.cookie", "Image("]) {
        expect(block).not.toContain(word);
      }
    });

    it("B1: the page stamps the 3D library load and the moment all 24 models are built", () => {
      const a = html.indexOf("window.__t3a = performance.now();");
      const lib = html.indexOf('<script src="data:application/javascript;base64,');
      const b = html.indexOf("window.__t3b = performance.now();");
      expect(a).toBeGreaterThan(0);
      expect(lib).toBeGreaterThan(a);
      expect(b).toBeGreaterThan(lib);
      expect(html.slice(a, lib)).not.toContain("<script src=");
      expect(between("O.onModelBuilt = function", "window.__office3d = {")).toContain("window.__officeModelsAt = performance.now();");
    });

    it("B2: the panel never moves a label: it is outside the stage and not part of any overlay or tab-order query", () => {
      const block = between("/* ===== debug panel begin", "/* ===== debug panel end ===== */");
      expect(block).toContain("document.body.appendChild(el)");
      expect(block).not.toContain("wrap.appendChild");
      expect(block).not.toContain("layoutOverlays");
    });
  });

  describe("TV start tier", () => {
    const load = () => {
      const code = between("/* ===== quality governor begin", "/* ===== quality governor end ===== */");
      const ctx = vm.createContext({ Math });
      vm.runInContext(code, ctx);
      return ctx as any;
    };

    const TV = {
      tizen: "Mozilla/5.0 (SMART-TV; Linux; Tizen 6.5) AppleWebKit/537.36 (KHTML, like Gecko) 85.0.4183.93/6.5 TV Safari/537.36",
      webos: "Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/79.0.3945.79 Safari/537.36 WebAppManager",
      bravia: "Mozilla/5.0 (Linux; Android 11; BRAVIA 4K GB Build/RTT2.200503.001; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/108.0.5359.128 Mobile Safari/537.36",
      fire: "Mozilla/5.0 (Linux; Android 9; AFTMM Build/PS7233; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/88.0.4324.152 Mobile Safari/537.36",
      cast: "Mozilla/5.0 (X11; Linux armv7l) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/96.0.4664.0 Safari/537.36 CrKey/1.56.500000",
      hbbtv: "Opera/9.80 (Linux mips; U; HbbTV/1.1.1 (; Philips; ; ; ; ) CE-HTML/1.0 NETTV/3.2.1; en) Presto/2.6.33 Version/10.70",
      tizenOnly: "Mozilla/5.0 (Linux; Tizen 6.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/94.0.4606.0 Safari/537.36",
      androidTv: "Mozilla/5.0 (Linux; Android 10; Android TV Build/QTG3.200305.006) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/98.0.4758.101 Safari/537.36",
    } as const;
    const NOT_TV = {
      win: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
      mac: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Safari/605.1.15",
      linuxFirefox: "Mozilla/5.0 (X11; Ubuntu; Linux x86_64; rv:121.0) Gecko/20100101 Firefox/121.0",
      iphone: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Mobile/15E148 Safari/604.1",
      pixel: "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36",
      galaxy: "Mozilla/5.0 (Linux; Android 13; SM-G991B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36",
      fold: "Mozilla/5.0 (Linux; Android 14; SM-F946B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36",
      ipad: "Mozilla/5.0 (iPad; CPU OS 17_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Mobile/15E148 Safari/604.1",
      chromeOs: "Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
      afterWord: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 AFTERNOON/1.0",
    } as const;

    it.each(Object.entries(TV))("recognises the TV user agent %s", (_name, ua) => {
      expect(load().tvUserAgentToken(ua)).not.toBe("");
    });

    it.each(Object.entries(NOT_TV))("C3: a normal browser user agent (%s) has no TV token", (_name, ua) => {
      expect(load().tvUserAgentToken(ua)).toBe("");
    });

    it("an empty or missing user agent is not a TV", () => {
      const g = load();
      expect(g.tvUserAgentToken("")).toBe("");
      expect(g.tvUserAgentToken(undefined)).toBe("");
    });

    it("a TV browser without the Hatch hash starts on low; a normal desktop with a real GPU still starts on high", () => {
      const g = load();
      expect(g.pickStartTier({ forced: "", tv: false, tvUa: "Tizen", software: false, deviceMemory: 0 })).toBe(2);
      expect(g.pickStartTier({ forced: "", tv: false, tvUa: "", software: false, deviceMemory: 0 })).toBe(0);
      expect(g.pickStartTier({ forced: "", tv: false, tvUa: "", software: false, deviceMemory: 8 })).toBe(0);
    });

    it("C4: #office_quality still wins over every TV signal, in both directions", () => {
      const g = load();
      expect(g.pickStartTier({ forced: "high", tv: true, tvUa: "Tizen", software: true, deviceMemory: 1 })).toBe(0);
      expect(g.pickStartTier({ forced: "medium", tv: true, tvUa: "Tizen", software: true, deviceMemory: 1 })).toBe(1);
      expect(g.pickStartTier({ forced: "low", tv: false, tvUa: "", software: false, deviceMemory: 8 })).toBe(2);
      expect(g.pickStartTier({ forced: "ultra", tv: false, tvUa: "", software: false, deviceMemory: 8 })).toBe(0);
    });

    it("B1: says why the start tier was chosen, in the same order the choice is made", () => {
      const g = load();
      const env = { forced: "", tv: false, tvUa: "", software: false, deviceMemory: 0 };
      expect(g.startTierReason({ ...env, forced: "high", tv: true })).toBe("address asks office_quality=high");
      expect(g.startTierReason({ ...env, tv: true, tvUa: "Tizen" })).toBe("TV address (hatch_target=tv)");
      expect(g.startTierReason({ ...env, tvUa: "Tizen" })).toBe("TV browser (Tizen)");
      expect(g.startTierReason({ ...env, software: true })).toBe("software GPU");
      expect(g.startTierReason({ ...env, deviceMemory: 2 })).toBe("low memory (2 GB)");
      expect(g.startTierReason(env)).toBe("default (desktop)");
      expect(g.startTierReason({ ...env, forced: "ultra" })).toBe("default (desktop)");
    });

    it("the page feeds the real user agent into the start choice and logs every tier change with its reason", () => {
      expect(html).toContain("tvUa: tvUserAgentToken(navigator.userAgent),");
      expect(html).toContain("var qualityWhy = startTierReason(qualityEnv);");
      expect(html).toContain('qualityLog.push({ at: performance.now(), tier: tier.name, why: why || "" });');
      expect(html).toContain("applyQualityTier(qualityIndex, qualityWhy);");
      expect(html).toContain('applyQualityTier(stepTo, "governor: slow frames, average " + Math.round(governor.lastAvg || 0) + " ms")');
    });
  });

  describe("governor on a very slow device", () => {
    const load = () => {
      const code = between("/* ===== quality governor begin", "/* ===== quality governor end ===== */");
      const ctx = vm.createContext({ Math });
      vm.runInContext(code, ctx);
      return ctx as any;
    };
    const runGaps = (g: any, gap: number, from: number, to: number) => { const steps: number[] = []; for (let t = from; t <= to; t += gap) { const r = g.step(t, true); if (r >= 0) steps.push(r); } return steps; };

    it("steps down on frames 1.4 s apart (a device under 1 fps used to be skipped), one tier per window", () => {
      const g = load().createQualityGovernor(0, 0);
      g.hold = false;
      const steps = runGaps(g, 1400, 3000, 40000);
      expect(steps).toEqual([1, 2]);
      expect(g.lastAvg).toBeGreaterThan(22);
    });

    it("a gap longer than five seconds ends the slow window instead of completing it", () => {
      const g = load().createQualityGovernor(0, 0);
      g.hold = false;
      const steps = runGaps(g, 30, 3000, 4500);     /* slow frames, window not yet 2 s old */
      steps.push(...runGaps(g, 30, 10500, 11000));   /* after a 6 s sleep: a new, short window */
      expect(steps).toEqual([]);
    });

    /* the replay of the Gate 1 probe (gov.mjs): a smooth 60 Hz run with ONE stall, every start phase of the 2 s window */
    const stallRun = (stall: number, offset: number) => {
      const g = load().createQualityGovernor(0, 0);
      g.hold = false;
      let ts = 4000; let steps = 0; let inserted = false;
      const t0 = ts + 6000 + offset;
      while (ts < 24000) {
        let d = 16.7;
        if (!inserted && ts >= t0) { d = stall; inserted = true; }
        ts += d;
        if (g.step(ts, true) >= 0) steps++;
      }
      return steps;
    };

    it.each([900, 1200, 2000, 3000, 4500, 6000])("N1: one %i ms stall on a smooth 60 Hz run never steps down, in any of 343 start phases", (stall) => {
      let stepped = 0;
      for (let offset = 0; offset < 2400; offset += 7) if (stallRun(stall, offset) > 0) stepped++;
      expect(stepped).toBe(0);
    });

    it("N1: a device whose frames are 2.5 s apart (under 0.5 fps) still steps high → medium → low, after two slow windows in a row each", () => {
      const g = load().createQualityGovernor(0, 0);
      g.hold = false;
      const steps = runGaps(g, 2500, 3000, 90000);
      expect(steps).toEqual([1, 2]);
    });

    it("N1: two single-sample slow windows in a row step down, but a smooth window between them clears the first", () => {
      const seq = (frames: number[]) => { const g = load().createQualityGovernor(0, 0); g.hold = false; const out: number[] = []; for (const t of frames) { const r = g.step(t, true); if (r >= 0) out.push(r); } return out; };
      /* 3000 resets, 3100 opens window A, 5600 closes it with ONE sample of 2.5 s, 5616.7 opens window B, 8116.7 closes it the same way */
      expect(seq([3000, 3100, 5600, 5616.7, 8116.7])).toEqual([1]);
      /* the same two stalls with 2.5 s of smooth 60 Hz between them: the smooth window clears the first */
      const smooth: number[] = [3000, 3100, 5600];
      for (let t = 5616.7; t <= 7640; t += 16.7) smooth.push(t);   /* window B (smooth) closes at 7620 and window C opens at 7637 */
      smooth.push(smooth[smooth.length - 1] + 2500);                /* C is closed by one 2.5 s stall: a single slow window, not two in a row */
      expect(seq(smooth)).toEqual([]);
    });

    it("N1: the worst sample is remembered per window: a stall in the previous window does not hide a mildly slow next one", () => {
      const g = load().createQualityGovernor(0, 0);
      g.hold = false;
      const steps: number[] = [];
      const take = (r: number) => { if (r >= 0) steps.push(r); };
      take(g.step(3000, true)); take(g.step(3100, true)); take(g.step(5600, true));   /* window A closed by a 2.5 s stall */
      for (let t = 5600 + 22.5; t <= 5600 + 22.5 * 120; t += 22.5) take(g.step(t, true));   /* window B: every frame 22.5 ms (limit 22) */
      expect(steps).toEqual([1]);
    });

    it("N1: a real slow run (every frame 70 ms) still steps after one window, so only the single-stall case changed", () => {
      const g = load().createQualityGovernor(0, 0);
      g.hold = false;
      expect(runGaps(g, 70, 3000, 8000).length).toBe(1);
    });

    it("a gap longer than five seconds (sleep, tab in the background) still restarts the window, and one 1.2 s hiccup in a 60 Hz run never steps", () => {
      const g = load().createQualityGovernor(0, 0);
      g.hold = false;
      expect(runGaps(g, 16.7, 3000, 5000)).toEqual([]);
      g.step(5000 + 6000, true);
      expect(g.winStart).toBe(0);
      const h = load().createQualityGovernor(0, 0);
      h.hold = false;
      const out = [...runGaps(h, 16.7, 3000, 6000)];
      h.step(7200, true);
      out.push(...runGaps(h, 16.7, 7216, 12000));
      expect(out).toEqual([]);
    });
  });

  describe("first paint before the scene build", () => {
    it("starts the 3D scene from a timer that runs after a drawn frame, never synchronously in DOMContentLoaded", () => {
      const code = between("        function startAfterFirstPaint()", "      })();\n    </script>\n</body>");
      for (const readyState of ["loading", "interactive", "complete"]) {
        const calls: string[] = []; const rafs: Array<() => void> = []; const timers: Array<{ fn: () => void; ms: number }> = []; const dcl: Array<() => void> = [];
        const ctx = vm.createContext({
          document: { readyState, addEventListener: (n: string, fn: () => void) => { if (n === "DOMContentLoaded") dcl.push(fn); } },
          window: { requestAnimationFrame: (fn: () => void) => rafs.push(fn), setTimeout: (fn: () => void, ms: number) => timers.push({ fn, ms }) },
          start: () => calls.push("start"),
        });
        vm.runInContext(code.replace(/\n\s*\}\s*$/, "\n"), ctx);
        if (readyState === "loading") { expect(dcl).toHaveLength(1); dcl[0](); } else { expect(dcl).toHaveLength(0); }
        expect(calls).toEqual([]);
        expect(rafs).toHaveLength(1);
        rafs[0]();
        expect(calls).toEqual([]);
        expect(timers).toHaveLength(1);
        expect(timers[0].ms).toBe(0);
        timers[0].fn();
        expect(calls).toEqual(["start"]);
      }
    });
  });
});

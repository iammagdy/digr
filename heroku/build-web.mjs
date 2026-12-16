// DT-20261216-heroku-web-trial (C2). Run by `heroku-postbuild` ONLY when the Heroku config var HEROKU_APP_KIND is exactly "web" (package.json).
// The worker app (diger-agent) never sets it and keeps its own three commands untouched.
// Steps: 1) refuse to build without the NEXT_PUBLIC_* names (they are baked into the browser bundle at build time: a missing one ships a broken site);
//        2) `npm run build` = `next build` + the client-bundle secret check (the same command Vercel runs); 3) lay the standalone server out the way
//        `node .next/standalone/server.js` needs it (copy .next/static and public in) and drop .next/cache. Any failure exits 1 and fails the Heroku build.
// Names only in every message: never a value.
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, readdirSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/** One of each group must be non-empty. The second group mirrors src/middleware.ts and src/lib/supabase/server.ts (either key name works). */
export const REQUIRED_BUILD_ENV = [["NEXT_PUBLIC_SUPABASE_URL"], ["NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "NEXT_PUBLIC_SUPABASE_ANON_KEY"], ["NEXT_PUBLIC_SITE_URL"]];

export function missingBuildEnv(env) {
  return REQUIRED_BUILD_ENV.filter((names) => !names.some((n) => String(env[n] ?? "").trim() !== "")).map((names) => names.join(" or "));
}

function dirBytes(dir) {
  let total = 0;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    total += e.isDirectory() ? dirBytes(p) : e.isFile() ? statSync(p).size : 0;
  }
  return total;
}

/** Copies the static files into the standalone folder and removes the build cache. Throws when the standalone server was not produced. */
export function layoutStandalone(root) {
  const standalone = path.join(root, ".next", "standalone");
  if (!existsSync(path.join(standalone, "server.js"))) throw new Error(".next/standalone/server.js was not produced (next.config.mjs output must stay \"standalone\")");
  for (const [from, to] of [[path.join(root, ".next", "static"), path.join(standalone, ".next", "static")], [path.join(root, "public"), path.join(standalone, "public")]]) {
    if (!existsSync(from)) throw new Error(`${path.relative(root, from)} is missing (it is needed by the standalone server; check .slugignore)`);
    rmSync(to, { recursive: true, force: true });
    cpSync(from, to, { recursive: true });
  }
  rmSync(path.join(root, ".next", "cache"), { recursive: true, force: true });
  return { standaloneBytes: dirBytes(standalone) };
}

/** The Heroku Node buildpack sets NODE_OPTIONS=--max_old_space_size=2560 during the build (lib/environment.sh:41) and the type check needs more (measured 3.85 GB for the largest process), so every old-space flag is dropped and 6144 MB is used. */
export function buildNodeOptions(current) {
  const raw = typeof current === "string" ? current.trim() : "";
  const tokens = raw ? raw.split(/\s+/).filter(Boolean) : [];
  const kept = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (/^--max[-_]old[-_]space[-_]size(=\d+)?$/i.test(token)) {
      // the space form (--max-old-space-size 2560) carries its number in the next token
      if (!token.includes("=") && /^\d+$/.test(tokens[i + 1] ?? "")) i++;
      continue;
    }
    kept.push(token);
  }
  kept.push("--max-old-space-size=6144");
  return kept.join(" ");
}

export function main(root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."), env = process.env) {
  const missing = missingBuildEnv(env);
  if (missing.length) {
    console.error(`heroku web build: set these config vars BEFORE the first build (they are baked into the browser bundle): ${missing.join(", ")}`);
    return 1;
  }
  const build = spawnSync("npm", ["run", "build"], { cwd: root, stdio: "inherit", env: { ...env, NODE_OPTIONS: buildNodeOptions(env.NODE_OPTIONS) } });
  if (build.status !== 0) {
    console.error(`heroku web build: "npm run build" failed (exit ${build.status ?? "signal " + build.signal})`);
    return 1;
  }
  try {
    const { standaloneBytes } = layoutStandalone(root);
    console.log(`heroku web build: standalone server ready (${Math.round(standaloneBytes / 1048576)} MB)`);
  } catch (e) {
    console.error(`heroku web build: ${String(e?.message ?? e)}`);
    return 1;
  }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exit(main());

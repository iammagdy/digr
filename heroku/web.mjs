// DT-20261216-heroku-web-trial (C4). The Procfile `web:` process of the Heroku website app (never the worker).
// Starts the Next.js standalone server (.next/standalone/server.js, laid out by heroku/build-web.mjs) on 0.0.0.0:$PORT, with every incoming request
// cleaned by heroku/requestHeaders.mjs BEFORE Next reads it. The wrapper replaces nothing in Next: it only wraps the request listener Next hands to
// http.createServer. If Next ever stops calling http.createServer with a listener, the process refuses to start (fail closed: never serve unfiltered).
import http from "node:http";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { guardListener, parseAllowedHosts } from "./requestHeaders.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const serverFile = path.join(process.env.WEB_STANDALONE_DIR || path.join(root, ".next", "standalone"), "server.js");

process.env.HOSTNAME = "0.0.0.0"; // Heroku routes to the dyno's external address; server.js would otherwise read a HOSTNAME the platform may set
// Heroku's router closes an idle connection after 55 s: the dyno must never close it first (a reused, already-closed socket is a 502). Not verified on a live router.
if (!process.env.KEEP_ALIVE_TIMEOUT) process.env.KEEP_ALIVE_TIMEOUT = "65000";

// WEB_ALLOWED_HOSTS (names only, comma separated); unset = the built-in default. An invalid value throws here, before anything listens: the process refuses to start.
let allowedHosts;
try { allowedHosts = parseAllowedHosts(process.env.WEB_ALLOWED_HOSTS); } catch (err) { console.error(`heroku/web.mjs: ${err.message}`); process.exit(1); }

let wrapped = 0;
const originalCreateServer = http.createServer;
http.createServer = function createServerGuarded(...args) {
  const at = args.findIndex((a) => typeof a === "function");
  if (at === -1) throw new Error("heroku/web.mjs: http.createServer was called without a request listener; refusing to serve unfiltered");
  args[at] = guardListener(args[at], allowedHosts);
  wrapped += 1;
  const server = originalCreateServer.apply(this, args);
  // The site has no WebSocket. Every `upgrade` request is closed here, and Next's own upgrade handler (which would read the request without the guard) is never attached.
  for (const method of ["on", "addListener", "once", "prependListener", "prependOnceListener"]) {
    const original = server[method];
    server[method] = function (event, ...rest) { return event === "upgrade" ? this : original.call(this, event, ...rest); };
  }
  http.Server.prototype.on.call(server, "upgrade", (_req, socket) => { socket.destroy(); });
  // headersTimeout must stay above keepAliveTimeout, or Node closes an idle kept-alive socket first
  server.headersTimeout = Math.max(server.headersTimeout || 0, Number(process.env.KEEP_ALIVE_TIMEOUT) + 1000);
  return server;
};

// Heroku sends SIGTERM and SIGKILLs after 30 s. Next stops accepting and drains; this only caps the drain so the exit is always ours and clean.
const graceMs = Number(process.env.WEB_SHUTDOWN_GRACE_MS) || 25_000;
process.once("SIGTERM", () => { setTimeout(() => process.exit(0), graceMs).unref(); });

const startCheck = setTimeout(() => {
  if (wrapped !== 1) { console.error(`heroku/web.mjs: the server did not start through the guarded http.createServer (wrapped=${wrapped}); exiting`); process.exit(1); }
}, 20_000);
startCheck.unref();

createRequire(import.meta.url)(serverFile);

# DT-20261216-heroku-web-trial — a web dyno on Heroku, as a trial branch

**TRIAL BRANCH, NEVER MERGE.** This branch is a trial only. It must not be merged into `main`, and no key, secret or value is part of it.

## Goal

Run the website (not only the agent worker) as a second Heroku dyno, and keep a chat answer alive while it waits: Heroku's router cuts a request that sends no first byte within 30 s, while the work behind it keeps running unseen. The trial shows the website build and the web process working on Heroku.

## Files (12, +947/-9)

- `.slugignore`: `/public/`, `/scripts/`, `/supabase/` and `/tests/` are no longer removed from the slug, because the website build needs them. The comment says why (with the measured slug cost).
- `Procfile`: a `web` process next to the `worker` process.
- `package.json`: `heroku-postbuild` builds the web app when the app kind is `web`, otherwise it keeps building the worker.
- `heroku/build-web.mjs`, `heroku/web.mjs`, `heroku/requestHeaders.mjs`: the web build, the web process and the request headers it adds.
- `src/lib/server/chatKeepAlive.ts`: the keep-alive helper (first byte in time, then the normal JSON body).
- `src/app/api/chat/route.ts`: the chat route goes through the helper; with the limit unset it behaves exactly as before.
- `tests/dt-20261216-heroku-web-trial-chat.test.ts`, `tests/dt-20261216-heroku-web-trial-headers.test.ts`, `tests/dt-20261216-heroku-web-trial-web.test.ts`, `tests/heroku-slugignore-build.test.ts`: the tests.

## Config names only (no value, no secret here)

Environment names read by the code: `HEROKU_APP_KIND`, `RESPONSE_START_LIMIT_MS`, `WEB_STANDALONE_DIR`, `WEB_SHUTDOWN_GRACE_MS`, `KEEP_ALIVE_TIMEOUT`, `PORT`, `HOSTNAME`, `NODE_ENV`. Tuning constants in the code: `KEEP_ALIVE_INTERVAL_MS`, `KEEP_ALIVE_HOLD_CAP_MS`.

## Rollback

Close the web dyno and delete this branch. Nothing in `main` changes, no migration runs, and no stored data is written, so a `git revert` of a merge (should one ever happen) is enough.

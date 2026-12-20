import { conversationMissionsReader } from "./conversationSource";
import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { loadTregCatalog } from "../../src/lib/treg/catalog";
import { createCallRecorder } from "../../src/lib/server/multiProvider/callRecorder";
import { processCapOf } from "../../src/lib/server/multiProvider/concurrencyGate";
import { resolveAccountAccess } from "../../src/lib/server/sensitiveAccess";
import { sendMissionNotice } from "../../src/lib/server/missionNotify";
import { resolveProviderKey, useProviderKeyStoreClient } from "../../src/lib/server/providerKeys";
import { last4Of } from "../../src/lib/server/providerKeyCrypto";
import { readProviderSpendToday, resolveAllProviderDailyCaps, resolveProviderDailyCapUsd } from "../../src/lib/server/multiProvider/providerCaps";
import { storedBriefOf } from "../../src/lib/agentMission/researchBrief";
import { newestCustomerWords } from "../../src/lib/agentMission/customerWords";
import { deliveredMissionsReader, priorDeliveryCardReader } from "./priorDelivery";
import { missionExclusionReader } from "./customerExclusion";
import { sendPlatformEmail } from "../../src/lib/server/sendPlatformEmail";
import { configureTregKeyPool } from "../../src/lib/server/tregKeyPool";
import { buildPoolAlertVars } from "../../src/lib/server/tregPoolAlerts";
import { ownerAlertRecipient } from "../../src/lib/server/topupOwnerAlert";
import { AGENT_CONCURRENCY_ENV, AGENT_MODEL_DEFAULT } from "../../src/lib/agentMission/constants";
import { parseConcurrency } from "../../src/lib/agentMission/concurrency";
import { resolveModels } from "./modelConfig";
import type { RunnerDeps } from "./runMission";
import { runClaimedSafely } from "./stage4/dispatch";
import { anthropicPlannerModel } from "./llmPlanner/model";
import { LLM_PLANNER_MODEL } from "./llmPlanner/run";
import { anthropicReviewCall } from "./review";
import { createSdkDriver } from "./sdkRuntime";
import { createLlmDailyMeterFactory } from "./llmDailyMeter";
import { abortActiveRuns, abortRunsOf } from "./sessions";
import { ownedStore, type OwnedStore } from "./ownership";
import { createSupabaseStore } from "./supabaseStore";
import { createWorker } from "./worker";
import { restartInPlace, shouldRestartInPlace, type RestartInPlaceDeps } from "./restartInPlace";

type RestartInPlaceExecve = NonNullable<RestartInPlaceDeps["execve"]>;
import { workerVersion } from "./buildVersion";
import { workerSpendGateFromEnv } from "./spendGateWiring";
import { callClaudeChatWith } from "../../src/lib/agentMission/chatModel";
import type { FetchFn } from "../../src/lib/server/multiProvider/adapterTypes";

/**
 * The entry point of the Heroku worker dyno (`worker: npx tsx agent/src/main.ts`). Required environment variables (names only; the values are set in Heroku, never in the repository):
 *   ANTHROPIC_API_KEY, TREG_TOKEN, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY            AGENT_MODEL is optional (default claude-haiku-5-5); ADMIN_ALERT_EMAIL is optional (a direct notice when the key pool's database is unreachable);
 *   AGENT_CONCURRENCY is optional (default 1, at most 4).
 */
const REQUIRED = ["ANTHROPIC_API_KEY", "TREG_TOKEN", "SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"] as const;
// the commit this worker runs: the build writes it (agent/write-build-info.mjs), so the heartbeat no longer says "dev" on Heroku
const VERSION = workerVersion(process.env);

async function main() {
  // the site's e-mail helper (src/lib/server/sendPlatformEmail.ts) reads the Supabase URL under its public name: the worker has the same project URL under SUPABASE_URL
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_URL) process.env.NEXT_PUBLIC_SUPABASE_URL = process.env.SUPABASE_URL;
  const missing = REQUIRED.filter((name) => !process.env[name]);
  if (missing.length) {
    console.error(`[agent] missing environment variables: ${missing.join(", ")}`);
    process.exit(1);
  }
  const client = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false, autoRefreshToken: false } });
  const store = createSupabaseStore(client);
  useProviderKeyStoreClient(client);
  // The TREG key pool (docs/proposals/treg-key-pool): with the rollout switch ON every call of this worker uses the pool's active key, read every 3 seconds (a switch needs no restart);
  // OFF, or when the pool cannot be read, the worker uses TREG_TOKEN exactly as before (it is the main key then). The optional ADMIN_ALERT_EMAIL here lets the worker tell the owner
  // directly when the database itself is unreachable; otherwise that notice is queued and goes out as soon as the database answers.
  configureTregKeyPool({
    source: "worker",
    getClient: async () => client,
    onEmergency: async ({ reason }) => {
      const to = ownerAlertRecipient();
      if (!to) return;
      await sendPlatformEmail("job-update", to, buildPoolAlertVars({ problem: "store_unreadable", key_number: null, key_label: null, to_key_number: null, to_key_label: null, reason, created_at: new Date().toISOString() }), `treg-pool-worker-${Date.now().toString(36)}`);
    },
  });
  const reportTokenTail = () => { void Promise.resolve(client.rpc("treg_pool_note_worker", { p_env_last4: last4Of(process.env.TREG_TOKEN) ?? "" })).catch(() => undefined); };
  reportTokenTail();
  setInterval(reportTokenTail, 600_000).unref();
  const catalog = loadTregCatalog();
  const driver = createSdkDriver(process.env);
  const recorder = createCallRecorder(client);
  const workerId = `w_${process.env.DYNO ?? "local"}_${randomUUID().slice(0, 8)}`;
  const log = (line: string) => console.log(`[agent] ${line}`);
  // ROUND 62: the hard spend gate. Observe is measurement only, NOT enforcement. DT-20261213 PR-B2: built even with DIGER_SPEND_GATE unset, for the TRIAL
  // scope only: a mission that is not a trial account's own mission is not active in it, so its run is exactly as before.
  const spendGate = workerSpendGateFromEnv(process.env, client, log);
  const llmDailyMeter = createLlmDailyMeterFactory(client, { log });

  let models = resolveModels(process.env, {});
  const refreshModels = async () => { models = resolveModels(process.env, await store.readSettings().catch(() => ({}))); };
  await refreshModels();
  setInterval(() => { void refreshModels(); }, 30_000).unref();

  const deps = (): RunnerDeps => ({
    store, client, catalog, driver, recorder, models, token: process.env.TREG_TOKEN,
    resolveAccess: (userId) => resolveAccountAccess(client, userId),
    // the review of uncertain rows: one small request per batch to the model API (the SDK's native process is never started for it)
    reviewCall: anthropicReviewCall(process.env.ANTHROPIC_API_KEY!),
    // LLM-FIRST PLANNER: the planning model's structured calls carry the catalog's descriptions and take longer than a review
    plannerModel: anthropicPlannerModel(process.env.ANTHROPIC_API_KEY!, LLM_PLANNER_MODEL, { log }),
    // the customer's notice when a mission ends: an in-site notification and an e-mail through the existing send-email function
    notify: (n) => sendMissionNotice(client, n),
    // the Firecrawl and Context.dev keys come from the SAME encrypted provider key store the website uses (needs PROVIDER_KEYS_ENCRYPTION_KEY, the same value as the website's); when the store gives no key the site's
    // environment names are read (CONTEXT_DEV_API_KEY / FIRECRAWL_API_KEY, see providerKeyCrypto.ts); with neither, the web tools answer «source unavailable» and the agent uses the catalog
    providerKey: async (provider) => (await resolveProviderKey(provider)).key || null,
    // read ONLY when capability_discovery_v1 is on for the mission's account: the web providers' daily caps (read only; the admin's provider limits)
    providerDailyCaps: async () => { const c = await resolveAllProviderDailyCaps(client); return { firecrawl: c.firecrawl, contextdev: c.contextdev }; },
    // PHASE 2 (read ONLY when capability_discovery_v1 is on for the mission's account): TREG's daily cap and each provider's spend today, read only; a figure that cannot be read is left out (never taken as 0)
    providerToday: async () => {
      const tregCap = await resolveProviderDailyCapUsd(client, "treg").catch(() => undefined);
      const [treg, firecrawl, contextdev] = await Promise.all([readProviderSpendToday(client, "treg"), readProviderSpendToday(client, "firecrawl"), readProviderSpendToday(client, "contextdev")]);
      return { ...(typeof tregCap === "number" && Number.isFinite(tregCap) ? { tregDailyCapUsd: tregCap } : {}), spentTodayUsd: { treg, firecrawl, contextdev } };
    },
    // LLM-FIRST OBJECTIVES (read only while capability_discovery_v1 is on for the mission's account): the brief the chat server stored on the assistant message that carries this mission's card
    // P0 (15 Nov 2026): the customer's own messages the chat server stored with this mission's card (code-written); the newest card of the mission is the one read
    // (the newest card OF THE MISSION THAT HOLDS THEM: an answer typed in the chat writes a later card of the same mission with no words)
    readMissionWords: async (missionId, userId) => { const { data, error } = await client.from("messages").select("plan,created_at").eq("user_id", userId).eq("role", "assistant").eq("plan->>agentMissionId", missionId).order("created_at", { ascending: false }).limit(20); if (error) throw new Error("mission_words_read_failed"); return newestCustomerWords(Array.isArray(data) ? data : []); },
    readMissionBrief: async (missionId, userId) => {
      const { data } = await client.from("messages").select("plan,created_at").eq("user_id", userId).eq("role", "assistant").eq("plan->>agentMissionId", missionId).order("created_at", { ascending: false }).limit(20);
      if (!Array.isArray(data)) return null;
      for (const row of data) {
        const b = storedBriefOf(row?.plan);
        if (b) return b;
      }
      return null;
    },
    // PHASE 5.3 (read ONLY when customer_exclusion_files_v1 is on for the mission's account): the exclusion list the chat server stored on the same card, for the same user; a failed read or a malformed list throws (never «no list»)
    readMissionExclusion: missionExclusionReader(client),
    // P0 (15 Nov 2026): «without repeating what was delivered»: the earlier missions the chat server recorded on this mission's card, and of those the ones this customer completed with a delivery
    readPriorDeliveryCard: priorDeliveryCardReader(client),
    readConversationMissions: conversationMissionsReader(client),
    readDeliveredMissions: deliveredMissionsReader(client),
    log,
    // ROUND 62: present only when DIGER_SPEND_GATE is set (observe or enforce); each run then gates its gateways, its model runs and its review requests per mission
    ...(spendGate ? { spendGate } : {}),
    // DT-20261213 PR-B3 (PLAN.md §B5): a trial mission's plan admission, plan publish and settle go through the same admin client; its planner, audit and chat
    // models are built on the mission's GATED fetch (runMission.ts withTrialClients). A mission that is not trial never uses this.
    ...(spendGate ? { trial: { client, models: (fetchFn: FetchFn) => ({
      plannerModel: anthropicPlannerModel(process.env.ANTHROPIC_API_KEY!, LLM_PLANNER_MODEL, { log, fetchFn: fetchFn as never }),
      chatModel: (input) => callClaudeChatWith(input, { fetchImpl: fetchFn as unknown as typeof fetch, noCaller: "plain" }),
    }) } } : {}),
    // DT-20261206-unified-llm-cap (D-0492): every model call of every run is recorded in llm_usage (the one counter the chat's cap reads); new planning is admitted against the daily cap
    llmDailyMeter,
  });

  const concurrency = parseConcurrency(process.env[AGENT_CONCURRENCY_ENV]);
  // each claimed run writes through its OWN view of the store, revoked if another worker takes the mission over (ownership.ts)
  const owned = new Map<string, OwnedStore>();
  // the two facts that decide how the process ends: a recycle (idle, memory too high: restart in place, the platform never sees an exit) or a platform stop (a deploy: exit)
  let recycleRequested = false;
  let platformStop = false;
  const worker = createWorker({
    store, workerId, version: VERSION, log, concurrency,
    // at the memory hard limit the running model run is stopped; the mission goes back to the queue instead of the dyno being killed
    onMemoryPressure: () => { abortActiveRuns("memory"); },
    modelLabel: () => `${models.planning}/${models.execution}`.slice(0, 80) || AGENT_MODEL_DEFAULT,
    // a recycled worker (idle at or above the admit limit for too long) stops its loop; the process exits and the platform restarts it with a fresh heap
    onRecycle: () => { recycleRequested = true; worker.stop(); },
    // every claimed mission ends in a clean state whatever happens in the run (runMission.ts: runMissionSafely)
    runMission: async (mission) => {
      const view = ownedStore(store, mission.id);
      owned.set(mission.id, view);
      const revokeOwnership = () => { view.revoke(); abortRunsOf(mission.id, "lease_lost"); };
      // ROUND 62: with the gate on, its tally of this claim is logged when the claim ends (counts and amounts only)
      // CAMPAIGN SCOPE: decide before anything is paid how this mission stands with the gate (the account is the mission row's own user_id)
      // TRIAL SCOPE (PLAN.md §B5): the row's own created_by and status decide whether it can be trial and its admission phase; an rpc error blocks it (fail closed)
      if (spendGate) await spendGate.admit({ id: mission.id, user_id: mission.user_id, created_by: mission.created_by, status: mission.status });
      try { await runClaimedSafely({ ...deps(), store: view.store, leaseLost: view.revoked, ownerId: workerId, revokeOwnership }, mission); } finally { if (owned.get(mission.id) === view) owned.delete(mission.id); spendGate?.finish(mission.id); }
    },
    // another worker owns a mission this one runs: its writes are refused from now on and its model run is stopped (the new owner finishes it)
    onLeaseLost: (missionId) => { owned.get(missionId)?.revoke(); abortRunsOf(missionId, "lease_lost"); },
  });

  // The platform restarts the worker at every deploy of `main` (SIGTERM, then SIGKILL after 30 seconds) and kills the model's own process at the same moment (exit code 143). The runs in flight are stopped here so each mission is put back in the queue with
  // everything it saved (planning goes back to «queued», an execution to «approved»); the next worker takes it. Before this a planning that met a deploy ended as «a limit of ours» and the customer never got a card.
  const shutdown = () => { platformStop = true; log("shutting down: no new missions; running ones are put back in the queue"); worker.stop(); const stopped = abortActiveRuns("restart"); if (stopped > 0) log(`shutdown: ${stopped} run(s) stopped for the restart`); };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
  log(`worker ${workerId} started (${VERSION}); planning ${models.planning}, execution ${models.execution}, ${concurrency} mission(s) at a time`);
  // NP-15: the per-process cap of Context.dev is written at boot, so the log says how many requests this process may have at the same moment (the cap is 2 in total only while the processes × this value stay ≤ 2).
  const contextdevCap = processCapOf("contextdev");
  log(`context.dev: at most ${contextdevCap === undefined ? "no limit" : `${contextdevCap} request(s)`} in flight in this process`);
  await worker.run();
  await Promise.race([worker.idle(), new Promise((r) => setTimeout(r, 20_000))]);
  // a recycle restarts THIS process with a fresh heap (no exit, so the platform counts no crash); a platform stop, or a Node without `process.execve`, exits as before
  if (shouldRestartInPlace({ recycleRequested, platformStop })) restartInPlace({ execve: (process as unknown as { execve?: RestartInPlaceExecve }).execve?.bind(process), execPath: process.execPath, execArgv: process.execArgv, argv: process.argv, env: process.env, log });
  process.exit(0);
}

main().catch((e) => {
  console.error("[agent] fatal", String((e as Error)?.message ?? e).slice(0, 300));
  process.exit(1);
});

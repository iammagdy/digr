/**
 * Asks the server to grant the one-time trial points after the e-mail is confirmed (DT-20261213-trial-points).
 * Sends no body: the server reads the signed-in user and its own confirmation state, never anything from the browser.
 * Never throws and never waits longer than `timeoutMs`: the grant is also retried by the dashboard and the cron sweep,
 * so a slow or failed call must not hold the customer on the verify page.
 */
export async function postTrialGrant(fetchImpl: typeof fetch = fetch, timeoutMs = 3000): Promise<void> {
  const controller = typeof AbortController === "function" ? new AbortController() : null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      fetchImpl("/api/trial/grant", { method: "POST", credentials: "same-origin", signal: controller?.signal }).catch(() => undefined),
      new Promise<void>((resolve) => { timer = setTimeout(() => { controller?.abort(); resolve(); }, timeoutMs); }),
    ]);
  } catch {
    /* ignored: the dashboard and the cron sweep retry the grant */
  } finally {
    if (timer) clearTimeout(timer);
  }
}

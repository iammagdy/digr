/**
 * DT-20261205-launch-polish item 6. The store of a run can be seen through proxies (the progress observer wraps it). Anything that keeps a cache keyed on the STORE'S IDENTITY (runState.ts) must key on the
 * one unwrapped store, so every proxy of it shares one key. This tiny module is where that fact lives, so a cache never has to import the progress code to know it (it was in discoveryProgress.ts).
 */
/** Symbol under which a proxy over a store exposes the unwrapped store. */
export const RAW_STORE: unique symbol = Symbol("diger.rawStore");

/** The unwrapped store behind any number of proxies; a store that is not a proxy is its own raw store. */
export const rawStoreOf = <T extends object>(store: T): T => ((store as unknown as Record<symbol, T | undefined>)[RAW_STORE] ?? store);

/**
 * DT-20261222-S4 B: the guest limits live in the database (`admit_guest_event`, `guest_llm_spend_today`). A test that sends a GUEST through /api/chat with a fake database that has no `rpc` meets a closed gate
 * (fail closed, by design). `allowGuests(db)` gives such a fake the two functions with the answers of an open gate; it never overrides an `rpc` the fake already has for other functions.
 */
export function allowGuests<T extends Record<string, any>>(db: T): T {
  const existing = typeof db.rpc === "function" ? db.rpc.bind(db) : null;
  (db as any).rpc = async (fn: string, args?: any) => {
    if (fn === "admit_guest_event") return { data: { allowed: true, ip_count: 1, global_count: 1 }, error: null };
    if (fn === "guest_llm_spend_today") return { data: 0, error: null };
    return existing ? existing(fn, args) : { data: null, error: { message: `unexpected rpc ${fn}` } };
  };
  return db;
}

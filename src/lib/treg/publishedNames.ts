/**
 * DT-20261229-nightly-drift-names (report only): TREG may publish one of our tools under another name. Our ids never change.
 * A name is matched by one general rule (our `.x.` marker is not part of TREG's name) or by a declared pair (data/treg/published_names.json).
 * No provider name is written here.
 */
export type RenameWhy = "unknown_name" | "contract_differs" | "ambiguous";
export type Resolved =
  | { kind: "live"; endpoint: Record<string, unknown>; publishedAs?: string }
  | { kind: "gone" }
  | { kind: "unverified"; renamed?: { to: string; why: RenameWhy } };

export interface OurTool { id: string; provider?: unknown; method?: unknown; path?: unknown }
type Answer = { ok: true; status: number; text: string } | { ok: false; error: string };
type Read = { kind: "endpoint"; endpoint: Record<string, unknown> & { id: string } } | { kind: "unknown" } | { kind: "unread" };

/** The one sentence for a name that needs a person: it says «renamed» and that the answer was for another id. */
export const renamedText = (id: string, renamed: { to: string; why: RenameWhy }): string =>
  `renamed: ${id} -> ${renamed.to}, needs review (the answer is for another id: ${renamed.why})`;

/** The other names TREG may publish this tool under. */
export function publishedCandidates(id: string, declared: Readonly<Record<string, string>>): string[] {
  const names = [Object.hasOwn(declared, id) ? declared[id] : undefined, id.replace(/^([^.]+)\.x\./, "$1.")];
  return [...new Set(names)].filter((name): name is string => typeof name === "string" && name !== id);
}

/** Another name counts only for the same provider, method and path. */
function sameTool(ours: OurTool, theirs: Record<string, unknown>): boolean {
  return (["provider", "method", "path"] as const).every((field) => typeof theirs[field] === "string" && theirs[field] === ours[field]);
}

function read(answer: Answer): Read {
  if (!answer.ok) return { kind: "unread" };
  let body: any = null;
  try { body = JSON.parse(answer.text); } catch { return { kind: "unread" }; }
  if (answer.status === 200 && typeof body?.endpoint?.id === "string") return { kind: "endpoint", endpoint: body.endpoint };
  if (answer.status === 404 && typeof body?.detail?.error === "string" && /^unknown endpoint\b/i.test(body.detail.error)) return { kind: "unknown" };
  return { kind: "unread" };
}

/** Reads one of our tools: first under our id, then under its published names. The returned endpoint always carries OUR id. */
export async function resolveTool(ours: OurTool, get: (name: string) => Promise<Answer>, declared: Readonly<Record<string, string>>): Promise<Resolved> {
  const first = read(await get(ours.id));
  if (first.kind === "unread") return { kind: "unverified" };
  if (first.kind === "endpoint" && first.endpoint.id === ours.id) return { kind: "live", endpoint: first.endpoint };
  const names = publishedCandidates(ours.id, declared);
  const found = new Map<string, Record<string, unknown> & { id: string }>();
  if (first.kind === "endpoint") {
    found.set(first.endpoint.id, first.endpoint);
    if (!names.includes(first.endpoint.id)) return { kind: "unverified", renamed: { to: first.endpoint.id, why: "unknown_name" } };
  }
  // the other candidate names: a second tool answering under its own name makes the match ambiguous; after «unknown endpoint» they are the only way to find ours
  for (const name of names) {
    if (found.has(name)) continue;
    const next = read(await get(name));
    if (next.kind === "unread") return { kind: "unverified" };
    if (next.kind === "endpoint" && (first.kind === "unknown" || next.endpoint.id === name)) found.set(next.endpoint.id, next.endpoint);
  }
  if (found.size === 0) return { kind: "gone" };
  if (found.size > 1) return { kind: "unverified", renamed: { to: [...found.keys()].sort().join(" | "), why: "ambiguous" } };
  const endpoint = [...found.values()][0];
  if (!names.includes(endpoint.id)) return { kind: "unverified", renamed: { to: endpoint.id, why: "unknown_name" } };
  if (!sameTool(ours, endpoint)) return { kind: "unverified", renamed: { to: endpoint.id, why: "contract_differs" } };
  return { kind: "live", endpoint: { ...endpoint, id: ours.id }, publishedAs: endpoint.id };
}

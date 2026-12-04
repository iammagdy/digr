import { RETENTION_RPCS } from "./constants";

export type RetentionRpc = (typeof RETENTION_RPCS)[number];
export type RetentionRpcResult = { data: unknown; error: unknown };

/** The narrow door of the runner: one method, four allowed function names. It exposes no table, file or account access. */
export interface RetentionDb {
  rpc(name: RetentionRpc, args: Record<string, unknown>, signal: AbortSignal): Promise<RetentionRpcResult>;
}

type RpcCapable = { rpc: (fn: string, args: Record<string, unknown>) => { abortSignal(signal: AbortSignal): PromiseLike<RetentionRpcResult> } };

export function retentionDb(client: RpcCapable): RetentionDb {
  return Object.freeze({
    async rpc(name: RetentionRpc, args: Record<string, unknown>, signal: AbortSignal): Promise<RetentionRpcResult> {
      if (!(RETENTION_RPCS as readonly string[]).includes(name)) throw new Error("retention_rpc_forbidden");
      const { data, error } = await client.rpc(name, args).abortSignal(signal);
      return { data, error };
    },
  });
}

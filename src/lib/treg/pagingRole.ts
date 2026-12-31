import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type { CatalogEndpoint, CatalogInput } from "./catalog";
import { missionPageOf } from "./shapeReader";
import { GATEWAY_DEFAULT_PAGE_ROWS } from "./billRows";
import { TREG_DATA_DIR } from "../multiProvider/types";

export type PagingKind = "page_size" | "page" | "offset" | "cursor";

export interface MergedPaging {
  max_page_size: number | null;
  page_size_param: string | null;
  style: string | null;
  cursor_param: string | null;
}

const KINDS: ReadonlySet<string> = new Set(["page_size", "page", "offset", "cursor"]);

let roleCache: Map<string, Record<string, PagingKind>> | null = null;
let contractCache: Map<string, MergedPaging> | null = null;

export function clearPagingRoleCache(): void {
  roleCache = null;
  contractCache = null;
}

function numeric(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) return Number(value);
  return null;
}

function loadRoleOverlay(): Map<string, Record<string, PagingKind>> {
  if (roleCache) return roleCache;
  roleCache = new Map();
  try {
    const file = path.join(process.cwd(), "data", TREG_DATA_DIR, "paging_role.json");
    if (!existsSync(file)) return roleCache;
    const raw = JSON.parse(readFileSync(file, "utf-8")) as { roles?: Record<string, Record<string, unknown>> };
    for (const [id, row] of Object.entries(raw.roles ?? {})) {
      if (!row || typeof row !== "object") continue;
      const roles: Record<string, PagingKind> = {};
      for (const [name, kind] of Object.entries(row)) {
        if (typeof kind === "string" && KINDS.has(kind)) roles[name] = kind as PagingKind;
      }
      if (Object.keys(roles).length > 0) roleCache.set(id, roles);
    }
  } catch {
    // absent or unreadable: no overlay row
  }
  return roleCache;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function loadContractRegistry(): Map<string, MergedPaging> {
  if (contractCache) return contractCache;
  contractCache = new Map();
  const readRow = (pagination: unknown, prev: MergedPaging | undefined): MergedPaging | null => {
    const p = asRecord(pagination);
    if (!p) return prev ?? null;
    return {
      max_page_size: typeof p.max_page_size === "number" ? p.max_page_size : prev?.max_page_size ?? null,
      page_size_param: typeof p.page_size_param === "string" ? p.page_size_param : prev?.page_size_param ?? null,
      style: typeof p.style === "string" ? p.style : prev?.style ?? null,
      cursor_param: typeof p.cursor_param === "string" ? p.cursor_param : prev?.cursor_param ?? null,
    };
  };
  try {
    const dir = path.join(process.cwd(), "data", TREG_DATA_DIR);
    const contracts = path.join(dir, "adapter_contracts.json");
    if (existsSync(contracts)) {
      const raw = JSON.parse(readFileSync(contracts, "utf-8"));
      if (Array.isArray(raw?.endpoints)) {
        for (const ep of raw.endpoints) {
          if (ep?.endpoint_id && ep?.pagination) {
            const row = readRow(ep.pagination, undefined);
            if (row) contractCache.set(ep.endpoint_id, row);
          }
        }
      }
    }
    const research = path.join(dir, "treg_research_endpoint_registry.json");
    if (existsSync(research)) {
      const raw = JSON.parse(readFileSync(research, "utf-8"));
      if (Array.isArray(raw?.endpoints)) {
        for (const ep of raw.endpoints) {
          if (ep?.endpoint_id && ep?.pagination) {
            const row = readRow(ep.pagination, contractCache.get(ep.endpoint_id));
            if (row) contractCache.set(ep.endpoint_id, row);
          }
        }
      }
    }
  } catch {
    // offline: registry stays empty
  }
  return contractCache;
}

/** The same three fields as getContractPagination, plus cursor_param by the same string rule. Research cursor_in_param is not read. */
export function mergedContractPaging(endpoint: CatalogEndpoint | null | undefined): MergedPaging | null {
  const direct = asRecord(endpoint?.adapter_contract?.pagination);
  const fromRegistry = endpoint?.id ? loadContractRegistry().get(endpoint.id) : undefined;
  if (!direct && !fromRegistry) return null;
  return {
    max_page_size: typeof direct?.max_page_size === "number" ? direct.max_page_size : (fromRegistry?.max_page_size ?? null),
    page_size_param: typeof direct?.page_size_param === "string" ? direct.page_size_param : (fromRegistry?.page_size_param ?? null),
    style: typeof direct?.style === "string" ? direct.style : (fromRegistry?.style ?? null),
    cursor_param: typeof direct?.cursor_param === "string" ? direct.cursor_param : (fromRegistry?.cursor_param ?? null),
  };
}

function inputOf(endpoint: CatalogEndpoint, name: string): CatalogInput | undefined {
  return endpoint.inputs.find((input) => input.name === name);
}

export function smallPageIndex(v:unknown) {
 return v===0 || v===1 || (typeof v==="string" && (v.trim()==="0" || v.trim()==="1"))
}
export function isOrdinaryPagingInput(e:CatalogEndpoint,n:string){
 if(!e.pagination?.includes(n))return false;
 const input=inputOf(e,n)
 if(input?.type!=="string"||missionPageOf(e.id)?.cursorParam===n)return false;
 const c=mergedContractPaging(e)
 if(!c || c.cursor_param===n || c.page_size_param===n || (c.style!=="page" && c.style!=="offset"))return false;
 const vs=[input.example,input.default,...(input.enum??[])].filter(v=>v!=null&&String(v).trim()!=="")
 if(vs.some(smallPageIndex))return false;
 return input.required===true || vs.some(v=>!(/^[0-9]+$/.test(String(v).trim())));
}
export function pagingKind(endpoint: CatalogEndpoint, name: string): PagingKind | null {
  const mission = missionPageOf(endpoint.id);
  if (mission?.cursorParam === name) return "cursor";
  const contract = mergedContractPaging(endpoint);
  if (contract?.cursor_param === name) return "cursor";
  if (contract?.page_size_param === name) return "page_size";
  if(isOrdinaryPagingInput(endpoint,name))return null;
  const listed = Array.isArray(endpoint.pagination) && endpoint.pagination.includes(name);
  if (contract?.style === "offset" && listed) return "offset";
  if (contract?.style === "page" && listed) return "page";
  const input = inputOf(endpoint, name);
  const type = input?.type;
  if (type !== "integer" && type !== "number") return "cursor";
  const overlay = loadRoleOverlay().get(endpoint.id)?.[name];
  if (overlay) return overlay;
  return null;
}

function passesBounds(value: unknown, input: CatalogInput): boolean {
  const n = numeric(value);
  if (n === null) return false;
  if (typeof input.maximum === "number" && n > input.maximum) return false;
  if (typeof input.minimum === "number" && n < input.minimum) return false;
  return true;
}

export function firstPagingValue(kind: PagingKind | null, input: CatalogInput): number | string | null {
  if (kind === "cursor" || kind === null) return null;
  let n: number;
  const def = numeric(input.default);
  const min = numeric(input.minimum);
  if (kind === "page_size") {
    n = def !== null && def > 0 ? def : GATEWAY_DEFAULT_PAGE_ROWS;
    if (typeof input.maximum === "number" && input.maximum > 0) n = Math.min(n, input.maximum);
    n = Math.floor(n);
    if (n < 1) n = 1;
  } else if (kind === "offset") {
    n = def !== null ? def : min !== null ? min : 0;
  } else {
    n = def !== null ? def : min !== null ? min : 1;
  }
  const typed: number | string = input.type === "string" ? String(n) : n;
  const enums = Array.isArray(input.enum) ? input.enum : [];
  if (enums.length > 0 && !enums.some(v=>String(v)===String(typed)||numeric(v)===n)) {
    const hit = enums.find((value) => passesBounds(value, input));
    if (hit === undefined) return null;
    return input.type==="string"?String(numeric(hit)):numeric(hit);
  }
  return typed;
}

export function advanceKey(endpoint: CatalogEndpoint, chosen: string, kind: PagingKind): string | null {
  if (kind === "page" || kind === "offset") return chosen;
  if (kind !== "page_size") return null;
  for (const name of endpoint.pagination ?? []) {
    if (name === chosen || !inputOf(endpoint, name)) continue;
    const role = pagingKind(endpoint, name);
    if (role === "cursor" || role === "page" || role === "offset") return name;
  }
  return null;
}

export function pagingAdvanceKey(endpoint: CatalogEndpoint): string | null {
  for (const name of endpoint.pagination ?? []) {
    if (!inputOf(endpoint, name)) continue;
    const role = pagingKind(endpoint, name);
    if (role === "page_size") continue;
    if (role === "cursor" || role === "page" || role === "offset") return name;
  }
  return null;
}

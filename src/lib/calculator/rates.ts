import examplesData from "../../../data/calculator/examples.json";
import { APPROVED_CAPABILITY_CATALOG } from "../../functions/shared/capabilityRegistry";
import { DEFAULT_PRICING_SETTINGS, unitPricePointsForCapability } from "../../functions/shared/quotes";
import { AGENT_MAX_DELIVERED_ROWS } from "../agentMission/constants";
import { unitNounBySingular, type ItemNoun } from "../agentMission/itemNoun";
import { DEFAULT_CREDIT_VALUE_EGP } from "../creditValue";
import { effectiveJobPointsCap } from "../jobPointsCap";
import {
  DEFAULT_MISSION_PRICING_SETTINGS,
  pointsPerCostUsd,
  readMissionPricingSettings,
  type MissionPricingSettings,
} from "../missionPricing";
import { TOPUP_MIN_POINTS, TOPUP_PRESET_POINTS } from "../topupConfig";
import { SCOPE_BY_KEY, rowTitleAr } from "./copy";
import {
  egpOf,
  largestFitting,
  type CalculatorContext,
  type CalculatorExampleRow,
} from "./math";

export interface RawExampleEntry {
  id: string;
  nounAr: string;
  platformKey: string;
  scopeKey: string;
  stage: { costPerRowUsd: number } | { listedSlug: string };
  rowsAtCapture: number;
}

export interface LoadedCalculatorRates {
  ctx: CalculatorContext;
  rows: CalculatorExampleRow[];
}

export interface CalculatorValueRowPayload {
  id: string;
  labelAr: string;
  scopeAr: string;
  noun: ItemNoun;
}

export interface CalculatorPresetPayload {
  points: number;
  egp: number;
  counts: Record<string, number>;
}

export interface CalculatorValuePayload {
  cv: number;
  minTopupPoints: number;
  capPoints: number;
  ceilingRows: number;
  rows: CalculatorValueRowPayload[];
  presets: CalculatorPresetPayload[];
}

export async function readCalculatorCreditValueEgp(client: { from: (t: string) => any }): Promise<number> {
  try {
    const { data } = await client.from("settings_public").select("value").eq("key", "pricing").maybeSingle();
    const v = data?.value?.creditValueEgp;
    return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : DEFAULT_CREDIT_VALUE_EGP;
  } catch {
    return DEFAULT_CREDIT_VALUE_EGP;
  }
}

/** The calculator rows for one set of settings: pure and synchronous, so a static page can price from the same rows the calculator uses. */
export function buildCalculatorRows(settings: MissionPricingSettings, raw: ReadonlyArray<RawExampleEntry>): CalculatorExampleRow[] {
  const rows: CalculatorExampleRow[] = [];

  for (let i = 0; i < raw.length; i += 1) {
    const item = raw[i];
    const noun = unitNounBySingular(item.nounAr);
    const scopeAr = SCOPE_BY_KEY[item.scopeKey];
    const labelAr = rowTitleAr(item.id);
    if (!noun || !scopeAr || !labelAr) continue;

    if ("listedSlug" in item.stage) {
      const slug = item.stage.listedSlug;
      const cap = APPROVED_CAPABILITY_CATALOG.find((c) => c.slug === slug && c.enabled);
      if (!cap) continue;
      const unitPoints = unitPricePointsForCapability(cap, { ...DEFAULT_PRICING_SETTINGS, markup: settings.markup });
      if (!Number.isFinite(unitPoints) || unitPoints <= 0) continue;
      rows.push({
        id: item.id,
        labelAr,
        scopeAr,
        noun,
        stage: { costPerRowUsd: unitPoints / pointsPerCostUsd(settings), listedUnitPoints: unitPoints },
        rowsAtCapture: item.rowsAtCapture,
      });
    } else {
      const cpr = item.stage.costPerRowUsd;
      if (!Number.isFinite(cpr) || cpr <= 0) continue;
      rows.push({
        id: item.id,
        labelAr,
        scopeAr,
        noun,
        stage: { costPerRowUsd: cpr },
        rowsAtCapture: item.rowsAtCapture,
      });
    }
  }

  return rows;
}

/** The calculator rows with the default pricing settings (what a static public page prices from). */
export function defaultCalculatorRows(): CalculatorExampleRow[] {
  return buildCalculatorRows(DEFAULT_MISSION_PRICING_SETTINGS, examplesData as ReadonlyArray<RawExampleEntry>);
}

export async function loadCalculatorRates(
  client: { from: (t: string) => any },
  options: { examples?: ReadonlyArray<RawExampleEntry> } = {},
): Promise<LoadedCalculatorRates> {
  const [settings, cv] = await Promise.all([
    readMissionPricingSettings(client).catch(() => ({ ...DEFAULT_MISSION_PRICING_SETTINGS })),
    readCalculatorCreditValueEgp(client),
  ]);
  const capPoints = effectiveJobPointsCap();
  const ceilingRows = AGENT_MAX_DELIVERED_ROWS;
  const ctx: CalculatorContext = {
    settings,
    capPoints,
    ceilingRows,
    cv,
    minTopupPoints: TOPUP_MIN_POINTS,
    presets: TOPUP_PRESET_POINTS,
  };
  const raw = options.examples ?? (examplesData as ReadonlyArray<RawExampleEntry>);
  const rows = buildCalculatorRows(settings, raw);

  return { ctx, rows };
}

export function buildCalculatorValuePayload(loaded: LoadedCalculatorRates): CalculatorValuePayload {
  const { ctx, rows } = loaded;
  const safeRows: CalculatorValueRowPayload[] = rows.map((r) => ({
    id: r.id,
    labelAr: r.labelAr,
    scopeAr: r.scopeAr,
    noun: r.noun,
  }));
  const presets: CalculatorPresetPayload[] = ctx.presets.map((points) => {
    const counts: Record<string, number> = {};
    for (let i = 0; i < rows.length; i += 1) {
      const r = rows[i];
      counts[r.id] = largestFitting(r, points, ctx);
    }
    return {
      points,
      egp: egpOf(points, ctx.cv),
      counts,
    };
  });

  return {
    cv: ctx.cv,
    minTopupPoints: ctx.minTopupPoints,
    capPoints: ctx.capPoints,
    ceilingRows: ctx.ceilingRows,
    rows: safeRows,
    presets,
  };
}

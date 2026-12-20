import { toArabicDigits } from "../../src/lib/arabicDigits";
import { nextCapabilitiesFor } from "../../src/lib/agentMission/childSources";
import { AGENT_MAX_DELIVERED_ROWS } from "../../src/lib/agentMission/constants";
import { priceMissionByCode } from "../../src/lib/agentMission/price";
import { checkCustomerText } from "../../src/lib/agentMission/text";
import { unitCost } from "../../src/lib/modelPlanner/pricing";
import type { MissionPricingSettings } from "../../src/lib/missionPricing";
import { isSellable, platformNameArOf, type CatalogEndpoint, type TregCatalog } from "../../src/lib/treg/catalog";
import { policyVerdict, type AccountAccess } from "../../src/lib/treg/dataPolicy";
import type { AgentStore, MissionRecord } from "./types";
import type { RunState, ToolSpec } from "./tools";

/** O-FIBER-NOPLAN P3: A ROUTE THAT GIVES ONLY PART OF THE REQUEST. One catalog source gives the person's profile link but not the work e-mail the customer asked for. Instead of ending the mission in silence (or planning a route that cannot answer), the agent shows ONE closed question with two ready answers: the part the source really gives, or that part plus the work e-mail. The question, its note and its two options are BUILT BY CODE
 * from the catalog's own metadata (the route's declared links, the platform's own Arabic name, the price of the route and of the cheapest work-e-mail route) and from the DESIGNER's copy: the model writes nothing here.
 */

/** O-FIBER-NOPLAN P3 (COPY.md d751ab85): the question the customer reads. */
export const PARTIAL_QUESTION_AR = "لا يقدّم المصدر المتاح كل ما في طلبك. كيف نبدأ؟";
/** O-FIBER-NOPLAN P3 (COPY.md d751ab85): the note under the question (what the second option means, and that nothing was charged). */
export const PARTIAL_NOTE_AR = "بريد العمل يُضاف فقط عند وجوده، ولا يُخصم إلا ما وجدناه منه. ولم يُخصم منك شيء.";

export interface OfferPartialDeps {
  store: AgentStore;
  mission: MissionRecord;
  state: RunState;
  catalog: TregCatalog;
  access: AccountAccess;
  /** O-NOPLAN-P2 (HoCR G2 r3 P2-1): the run's pricing settings (the planning ToolContext's, runMission.ts), so the offer is priced as the card is (plan.ts `settings: lookup.pricingSettings`). */
  pricingSettings?: MissionPricingSettings;
}

/** What the customer is offered: the two options, their prices and the question. */
export interface PartialOffer {
  question: string;
  note: string;
  options: [string, string];
  /** The price of the first option (points). */
  x: number;
  /** The ceiling of the second option (points). */
  y: number;
  /** What the route really gives, in the product's own words («روابط صفحات لينكد إن»). */
  fill: string;
}

const refuse = (refused: string, message: string): Record<string, unknown> => ({ ok: false, refused, message });

/** The route's own cost of ONE row, USD (its declared per-record price). Null when it has none. */
const usdPerRowOf = (endpoint: CatalogEndpoint, catalog: TregCatalog): number | null => {
  const uc = unitCost(endpoint, catalog);
  return typeof uc?.usd === "number" && uc.usd > 0 ? uc.usd : null;
};

/** O-FIBER-NOPLAN P3: the closed question of a partial source, built by code: the fill (what the route really gives), the two prices (a display estimate: the price of the part, and the ceiling of the part plus the work e-mail) and the two option
 * labels. Returns null when the route gives nothing the customer can be offered (no declared link, no platform name, no price, no work-e-mail route after it), when either size is over the job cap, or when the second price is not above the first.
 */
export function buildPartialOffer(endpoint: CatalogEndpoint, catalog: TregCatalog, access: AccountAccess, count: number, settings?: MissionPricingSettings): PartialOffer | null {
  const links = (endpoint.output_links ?? []).filter((l) => l.kind === "person_profile_url");
  if (links.length === 0) return null;
  const platform = links[0]!.platform;
  const nameAr = platformNameArOf(platform);
  if (!nameAr) return null;
  const routeUsd = usdPerRowOf(endpoint, catalog);
  if (routeUsd === null) return null;
  // the work e-mail route that can follow this one: the cheapest of the capabilities that take a profile link and give a work e-mail (a personal route is never among them)
  const next = nextCapabilitiesFor(endpoint, catalog, (id) => policyVerdict(id, access).allowed);
  const emailIds = next.filter((n) => n.gives_work_email).flatMap((n) => n.endpoint_ids);
  const emailUsd = emailIds
    .map((id) => catalog.byId.get(id))
    .filter((e): e is CatalogEndpoint => Boolean(e))
    .map((e) => ({ id: e.id, usd: usdPerRowOf(e, catalog) }))
    .filter((x): x is { id: string; usd: number } => x.usd !== null)
    .sort((a, b) => a.usd - b.usd || a.id.localeCompare(b.id))[0];
  if (!emailUsd) return null;
  // X: the price of the part the route gives. Y: the ceiling of the same part plus the work e-mail (one e-mail row per profile row: a helper stage, the rows the customer receives are the same rows).
  // O-NOPLAN-P2 (HoCR G2 r3 P2-1): the card's own settings (markup), never the defaults
  const x = priceMissionByCode([{ rows: count, costPerRowUsd: routeUsd, deliver: true }], { settings });
  const y = priceMissionByCode([
    { rows: count, costPerRowUsd: routeUsd, deliver: true, stageKey: "part" },
    { rows: count, costPerRowUsd: emailUsd.usd, deliver: false, stageKey: "email", parentKey: "part" },
  ], { settings });
  // O-NOPLAN-PR1-FIX3 (G2 r2 P0-B, D-0682): ONE basis, the ceiling the plan card shows the customer (plan.ts `max_charge_points` = `maxChargePoints`), no clamp. Two equal or crossed prices,
  // or a size the job cap would cap or refuse (overCap), is not a real choice: no offer (the tool refuses no_partial_source)
  if (x.overCap || y.overCap) return null;
  const xPoints = Math.ceil(x.maxChargePoints);
  const yPoints = Math.ceil(y.maxChargePoints);
  if (!(xPoints >= 1) || yPoints <= xPoints) return null;
  const fill = `روابط صفحات ${nameAr}`;
  return {
    question: PARTIAL_QUESTION_AR,
    note: PARTIAL_NOTE_AR,
    options: [`${fill} فقط (${toArabicDigits(xPoints)} نقطة)`, `${fill} + بريد العمل (حتى ${toArabicDigits(yPoints)} نقطة)`],
    x: xPoints,
    y: yPoints,
    fill,
  };
}

/** THE TOOL: `offer_partial`. It shows the closed question of a route that gives only part of the request. Every guard is in code, not in the prompt: the customer was asked nothing yet, the route was described in this
 * run, the account may buy it, the route declares what it gives, a work-e-mail route can follow it, and the count is a real number of rows. A refused call writes NOTHING.
 */
export function buildOfferPartialTool(deps: OfferPartialDeps): ToolSpec {
  const { store, mission, state, catalog, access, pricingSettings } = deps;
  return {
    name: "offer_partial",
    description: "When ONE catalog source gives only PART of what the customer asked for (for example it gives the person's profile link but not the work e-mail), show the customer ONE closed question with two ready answers: the part the source gives, or that part plus the work e-mail. The question and its answers are built by code from the source's own outputs: you write nothing. Call it once, in the planning phase, and stop.",
    phases: ["planning"],
    params: {
      endpoint_id: { type: "string", description: "The endpoint id you described with describe_endpoint: the source that gives only part of the request" },
      count: { type: "number", description: "How many items the customer asked for" },
    },
    handler: async (a) => {
      const id = String(a.endpoint_id ?? "").trim();
      const count = Math.floor(Number(a.count));
      if (state.question !== null) return refuse("question_asked", "you already asked the customer one question: do not ask again");
      if (!state.described.has(id)) return refuse("not_described", "describe this endpoint with describe_endpoint first: the offer is built from what the source gives");
      if (!policyVerdict(id, access).allowed) return refuse("not_allowed", "this endpoint cannot be used for this customer");
      const endpoint = catalog.byId.get(id);
      if (!endpoint || !isSellable(id, catalog)) return refuse("not_allowed", "this endpoint cannot be used for this customer");
      if (!(count >= 1 && count <= AGENT_MAX_DELIVERED_ROWS)) return refuse("bad_count", `the count must be between 1 and ${AGENT_MAX_DELIVERED_ROWS}`);
      const offer = buildPartialOffer(endpoint, catalog, access, count, pricingSettings);
      if (!offer) return refuse("no_partial_source", "this source does not offer a partial-result choice: use the normal planning tools instead");
      for (const text of [offer.question, offer.note, ...offer.options]) {
        const checked = checkCustomerText(text);
        if (checked.issues.length) return refuse("bad_copy", `the offer's own text is not clean: ${checked.issues.join("; ")}`);
      }
      state.question = offer.question + " " + offer.note;
      state.terminal = true;
      await store.updateMission(mission.id, { plan_public: { question_options: [...offer.options] } as any });
      await store.addEvent(mission.id, { kind: "question", message_ar: offer.question + " " + offer.note });
      return { ok: true, note: "the closed question was shown; stop now" };
    },
  };
}
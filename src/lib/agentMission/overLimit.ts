import { isDeepStrictEqual } from "node:util";
import { AGENT_JOB_POINTS_CAP, AGENT_MAX_DELIVERED_ROWS, AGENT_REPLIES_PER_COMMENT_MAX } from "./constants";
import { childCountOf } from "./childCount";
import { countAr, itemNounOf, knownItemNoun } from "./itemNoun";
import { customerPlanView, reducibleCountBasket, sampleBasketOf, samplePinOf, sampleShapeOf, stagePriceInputs, stripPin, type PricedPlan, type PricedStage, type SamplePin, type SampleSkipReason } from "./plan";
import { carriedRevision, chargeForDelivered, priceMissionByCode, reservePointsFor } from "./price";
import { OPEN_REPLIES_FLOOR } from "./foundation/openReplies";
import { holdLimitOf, type HoldLimit } from "./holdLimit";
import { pointsAr } from "../pointsFormat";
import { formatAr } from "../arabicDigits";
import { applyPlanEdits, hasStaleCapNoteAr } from "./planEdit";
import { fundedScopeWithoutCount, isFundedStage } from "./fundedScope";
import { repriceStoredPlan } from "./lifecycle";
import { cutListCopies } from "./listInputs";

/**
 * A PLAN THAT CANNOT BE APPROVED IS NEVER SHOWN WITH AN APPROVE BUTTON (live round 11, Facebook msn_9d196025e7929324983a: after the customer chose «fill from other pages» the card said «السعر حتى ٩٬١٢٥» and «حجز مؤقت ٢٦٬٦٥٣», above the job cap of
 * 25,000 points; the button could only fail after the click). The hold is the plan's maximum charge plus the 15% buffer (price.ts, not touched); the cap is `AGENT_JOB_POINTS_CAP` (jobPointsCap.ts, not touched). This module only READS both: it names the limit,
 * breaks the price down row by row, and builds a SMALLER VERSION by code (the most comments per post whose hold fits), priced again by the same pricing function; nothing here decides a price, a charge, a reserve or a release. Staged jobs above the cap belong to the
 * money PR. Facebook, Instagram and YouTube compiled plans only (TikTok and X keep their behaviour; a plan of the old path is never touched). Pure.
 */
export const LIMITED_PLATFORMS: ReadonlyArray<string> = ["facebook", "instagram", "youtube"];
const isLimited = (plan: Pick<PricedPlan, "compiled">): boolean => plan.compiled?.by === "compiler" && LIMITED_PLATFORMS.includes(plan.compiled.platform);

export { holdLimitOf, type HoldLimit };

interface Roles { parent: PricedStage; comments: PricedStage; replies: PricedStage | null }
function rolesOf(plan: PricedPlan): Roles | null {
  const parent = plan.stages.find((s) => s.deliver && s.parent_key === null);
  const comments = parent ? plan.stages.find((s) => s.deliver && s.parent_key === parent.key && s.replies_of === undefined) : undefined;
  if (!parent || !comments) return null;
  return { parent, comments, replies: plan.stages.find((s) => s.deliver && s.replies_of === comments.key) ?? null };
}

export interface PriceBreakdown {
  posts: { rows: number; points: number }; comments: { rows: number; points: number };
  /** The replies the comments read at planning say they have (their own counters). */
  repliesCounted: { rows: number; points: number };
  /** The replies of the comments not read yet: an estimate that sizes the hold only. */
  repliesOpen: { rows: number; points: number };
  /** The counted rows (posts, comments, counted replies): the card's «السعر حتى». */
  counted: { rows: number; points: number };
  /** Everything at full delivery: the maximum charge. */
  max: { rows: number; points: number };
  reservePoints: number;
  /** The replies' share of the provider cost of the whole plan (0 to 1). */
  repliesShareOfProviderCost: number;
}

/** THE PRICE ROW BY ROW: each line is the cumulative ceiling at the plan's unit price, so the lines add up exactly to the card's «السعر حتى» and to the maximum charge. Null for a plan with no comments stage. */
export function priceBreakdownOf(plan: PricedPlan): PriceBreakdown | null {
  const roles = rolesOf(plan);
  if (!roles) return null;
  const unit = plan.price.unitPricePoints;
  const promise = roles.replies ? plan.compiled?.promises[roles.replies.key] : undefined;
  const repliesRows = roles.replies?.planned_rows ?? 0;
  const counted = Math.min(repliesRows, promise && promise.type === "open" && typeof promise.counted === "number" ? promise.counted : 0);
  const rows = { posts: roles.parent.planned_rows, comments: roles.comments.planned_rows, counted, open: Math.max(0, repliesRows - counted) };
  const cum = (n: number): number => Math.ceil(n * unit - 1e-9);
  const a = rows.posts, b = a + rows.comments, c = b + rows.counted, d = c + rows.open;
  const replyUsd = roles.replies ? roles.replies.planned_rows * roles.replies.measured_cost_per_row_usd : 0;
  return {
    posts: { rows: rows.posts, points: cum(a) }, comments: { rows: rows.comments, points: cum(b) - cum(a) },
    repliesCounted: { rows: rows.counted, points: cum(c) - cum(b) }, repliesOpen: { rows: rows.open, points: Math.min(plan.price.maxChargePoints, cum(d)) - cum(c) },
    counted: { rows: c, points: cum(c) }, max: { rows: d, points: Math.min(plan.price.maxChargePoints, cum(d)) },
    reservePoints: plan.price.reservePoints,
    repliesShareOfProviderCost: (plan.price.providerCostUsd ?? 0) > 0 ? replyUsd / (plan.price.providerCostUsd ?? 1) : 0,
  };
}

/** What the hold is made of, said in the customer's words (Arabic digits): posts, comments, replies counted, replies not counted yet. */
export function breakdownLineAr(plan: PricedPlan): string | null {
  const roles = rolesOf(plan);
  const b = priceBreakdownOf(plan);
  if (!roles || !b) return null;
  const parent = itemNounOf(roles.parent.title_ar);
  const comment = knownItemNoun("تعليق")!;
  const reply = knownItemNoun("رد")!;
  const parts = [countAr(b.posts.rows, parent), countAr(b.comments.rows, comment), ...(b.repliesCounted.rows > 0 ? [`${countAr(b.repliesCounted.rows, reply)} بحسب عدّادات التعليقات التي قرأناها`] : []), ...(b.repliesOpen.rows > 0 ? [`وحتى ${countAr(b.repliesOpen.rows, reply)} لتعليقات لم نقرأ عدّادها بعد`] : [])];
  return `الحجز المؤقت يشمل: ${parts.slice(0, parts.length > 2 && b.repliesOpen.rows > 0 ? -1 : parts.length).join("، ")}${b.repliesOpen.rows > 0 && parts.length > 2 ? `، ${parts[parts.length - 1]}` : ""}.`;
}

export interface SmallerVersion { per_post: number; plan: PricedPlan }

const grouped = (n: number): string => pointsAr(Math.round(n));

/** The plan with at most `perPost` comments read from each chosen post, by code: the rows follow the posts' counters (the sum of min(counter, N)), the replies are sized by the same ratio the plan already had, the sentences say the new numbers, and the plan is PRICED AGAIN by the pricing function. */
function withCommentsPerPost(plan: PricedPlan, perPost: number): PricedPlan | null {
  const roles = rolesOf(plan);
  if (!roles || !plan.compiled) return null;
  const copy: PricedPlan = structuredClone(plan);
  const r = rolesOf(copy)!;
  const n = Math.max(1, Math.floor(perPost));
  const counters = (r.parent.pinned_rows ?? []).map((row) => childCountOf(row));
  const known = counters.length > 0 && counters.every((c): c is number => c !== null);
  const parents = Math.max(1, r.parent.planned_rows);
  const rows = known ? (counters as number[]).reduce((s, c) => s + Math.min(n, c), 0) : n * parents;
  r.comments.planned_rows = rows;
  r.comments.expected_rows = rows;
  r.comments.per_parent_rows = n;
  if (r.comments.children_cap_per_parent !== undefined) r.comments.children_cap_per_parent = n;
  delete r.comments.all_children;
  const promises = copy.compiled!.promises;
  promises.comments = known ? { type: "counter", n: rows, counter: (counters as number[]).reduce((s, c) => s + c, 0) } : { type: "open", n: rows };
  if (r.replies) {
    const old = plan.compiled!.promises[r.replies.key];
    const oldCounted = old && old.type === "open" && typeof old.counted === "number" ? old.counted : 0;
    const oldComments = old && old.type === "open" && typeof old.counted_comments === "number" ? old.counted_comments : 0;
    const ratio = oldComments > 0 ? oldCounted / oldComments : 0;
    const estimate = Math.max(1, Math.min(rows * AGENT_REPLIES_PER_COMMENT_MAX, Math.ceil(rows * Math.max(ratio, OPEN_REPLIES_FLOOR))));
    const seenComments = Math.min(oldComments, rows);
    const seenReplies = oldComments > 0 ? Math.min(estimate, Math.round(oldCounted * (seenComments / oldComments))) : 0;
    r.replies.planned_rows = estimate;
    r.replies.expected_rows = estimate;
    promises[r.replies.key] = { type: "open", n: estimate, counted: seenReplies, counted_comments: seenComments };
  }
  // the sentences say the new numbers (nothing of the full plan's counts stays on the card)
  const word = itemNounOf(r.parent.title_ar).singular;
  const per = formatAr(n);
  const oldCap = Number(plan.stages.find((x) => x.key === r.comments.key)?.per_parent_rows ?? 0);
  const lines = (copy.notes_ar ?? []).filter((x) => !x.startsWith("التعليقات:") && !x.startsWith("الردود:") && !x.startsWith("هذه نسخة أصغر") && !hasStaleCapNoteAr(x, oldCap));
  const notes = [
    `هذه نسخة أصغر من الخطة الكاملة: حتى ${per} تعليق من كل ${word}، لتناسب الحد المسموح للحجز.`,
    ...lines,
    `التعليقات: حتى ${per} تعليق من كل ${word} مختار، أي ${formatAr(rows)} تعليق على الأكثر مما يعرضه المصدر.`,
    ...(r.replies ? [`الردود: كل ما يعرضه المصدر من ردود على هذه التعليقات، دون حد لعدد الردود على التعليق الواحد؛ والحد الأقصى المحسوب في الحجز ${formatAr(r.replies.planned_rows)} ردّ، ولا ندفع إلا مقابل ما سُلّم.`] : []),
  ];
  copy.notes_ar = notes;
  copy.summary_ar = copy.summary_ar.replace(/[،,]\s*مع كل تعليق[^.]*\./, `، بحد أقصى ${per} تعليق من كل ${word}${r.replies ? " مع ردودها" : ""}.`);
  if (copy.summary_ar === plan.summary_ar) copy.summary_ar = `${copy.summary_ar.replace(/[.\s]+$/u, "")}، بحد أقصى ${per} تعليق من كل ${word}.`;
  copy.price = priceMissionByCode(stagePriceInputs(copy.stages, copy.contact_steps), { settings: copy.price.settings, ...carriedRevision(plan.price) });
  return copy;
}

/**
 * THE SMALLER VERSION BY CODE: the most comments per chosen post whose hold fits `limitPoints` (the job cap, or the customer's balance when lower), priced again by the pricing function. Null when even one comment per post does not fit, or the plan has no comments
 * stage. `options.perPost` builds exactly that number (used to prove that the next one up does not fit).
 */
export function smallerVersionOf(plan: PricedPlan, limitPoints: number, options: { perPost?: number } = {}): SmallerVersion | null {
  if (!isLimited(plan)) return null;
  const roles = rolesOf(plan);
  if (!roles) return null;
  if (options.perPost !== undefined) { const p = withCommentsPerPost(plan, options.perPost); return p ? { per_post: Math.max(1, Math.floor(options.perPost)), plan: p } : null; }
  const counters = (roles.parent.pinned_rows ?? []).map((row) => childCountOf(row)).filter((c): c is number => c !== null);
  const most = Math.max(1, counters.length > 0 ? Math.max(...counters) : Math.floor(roles.comments.per_parent_rows ?? 100));
  const fits = (n: number): PricedPlan | null => { const p = withCommentsPerPost(plan, n); return p && p.price.reservePoints <= limitPoints ? p : null; };
  if (!fits(1)) return null;
  let lo = 1, hi = most;
  let best = fits(1)!;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    const p = fits(mid);
    if (p) { lo = mid; best = p; } else hi = mid - 1;
  }
  return { per_post: lo, plan: best };
}

type AffordableVersion = { kind: "count" | "per_post"; count: number; plan: PricedPlan; countAr: string };

function repriceAffordable(plan: PricedPlan, limitPoints: number): PricedPlan | null {
  const price = repriceStoredPlan(plan);
  if (price.overCap || price.reservePoints > limitPoints || price.deliveredRows > AGENT_MAX_DELIVERED_ROWS
    || price.reservePoints !== plan.price.reservePoints || price.unitPricePoints !== plan.price.unitPricePoints
    || price.deliveredRows !== plan.price.deliveredRows) return null;
  return plan;
}

function sameStageScope(first: PricedStage, second: PricedStage): boolean {
  // a paid company stage re-scheduled for the smaller count differs only in what the count decides (page size, pages, cost per row)
  const scopeOf = ({ planned_rows, expected_rows, title_ar, how_ar, ...scope }: PricedStage) => (isFundedStage(scope) ? fundedScopeWithoutCount<Partial<PricedStage>>(scope) : scope);
  // O-FIBER-NOPLAN PR-2 (MP2e): a customer-list stage's recipe reads its planned count of the list (cutListCopies), so both are compared at the smaller count: the same list, one a prefix of the other
  const rows = Math.min(first.planned_rows, second.planned_rows);
  const [a, b] = cutListCopies([{ ...first, planned_rows: rows }, { ...second, planned_rows: rows }]);
  return isDeepStrictEqual(scopeOf(a), scopeOf(b));
}

export function affordableVersionOf(plan: PricedPlan, limitPoints: number): AffordableVersion | null {
  // DT-20261219-r6-partial-rest PR-1: a smaller COUNT is cut from the offer-only basket (a people child may be estimated or carry other parent fields)
  const reducible = reducibleCountBasket(plan);
  // DT-20261227-trust-data A4M M1 (C7, D-0878): a compiled plan has no `reducibleCountBasket`, so a paying wallet below its hold only saw top_up. A compiled ONE-ROOT plan with one exact promise (`sampleBasketOf`, the shape the
  // trial sample already cuts) is cut by the SAME count search below, re-priced by the same code (`applyPlanEdits` + `repriceStoredPlan`). A plan that carries a price pin (a sample card) never gets the plain count.
  const compiled = reducible || !plan.compiled || plan.price_pin !== undefined ? null : sampleBasketOf(plan);
  const basket: { root: PricedStage; child?: PricedStage } | null = reducible ?? compiled;
  const basketOf = (p: PricedPlan): { root: PricedStage; child?: PricedStage } | null => (reducible ? reducibleCountBasket(p) : sampleBasketOf(p));
  if (!basket) {
    const smaller = smallerVersionOf(plan, limitPoints);
    if (!smaller || !repriceAffordable(smaller.plan, limitPoints)) return null;
    const roles = rolesOf(smaller.plan);
    if (!roles) return null;
    const parentNoun = itemNounOf(roles.parent.title_ar);
    return {
      kind: "per_post",
      count: smaller.per_post,
      plan: smaller.plan,
      countAr: `${countAr(roles.parent.planned_rows, parentNoun)} مع ${countAr(smaller.per_post, itemNounOf(roles.comments.title_ar))} لكل ${parentNoun.singular}`,
    };
  }

  const { root, child } = basket;
  function candidate(count: number): PricedPlan | null {
    const edited = applyPlanEdits(plan, { count });
    if (!edited.ok || !isDeepStrictEqual(plan.contact_steps, edited.plan.contact_steps)) return null;
    const next = basketOf(edited.plan);
    if (!next || next.root.planned_rows !== count || !sameStageScope(root, next.root)) return null;
    if (child && (!next.child || !sameStageScope(child, next.child) || next.child.planned_rows > child.planned_rows)) return null;
    return repriceAffordable(edited.plan, limitPoints);
  }

  let low = 1;
  let high = root.planned_rows - 1;
  let best: AffordableVersion | null = null;
  while (low <= high) {
    const count = Math.floor((low + high) / 2);
    const reduced = candidate(count);
    if (reduced) {
      best = { kind: "count", count, plan: reduced, countAr: countAr(count, itemNounOf(root.title_ar)) };
      low = count + 1;
    } else {
      high = count - 1;
    }
  }
  if (best && (best.count + 1 === root.planned_rows || !candidate(best.count + 1))) return best;

  for (let count = root.planned_rows - 1; count >= 1; count -= 1) {
    const reduced = candidate(count);
    if (reduced) return { kind: "count", count, plan: reduced, countAr: countAr(count, itemNounOf(root.title_ar)) };
  }
  return null;
}

/** DT-20261213-trial-points C2: what the card says of a sample: the full card's rows and price P, and «up to» what the rest costs (P − the sample's maximum; the exact remainder is settled by C6). */
export type SampleOffer = { fullRows: number; fullPricePoints: number; restUpToPoints: number };
export type SampleVersion = { ok: true; version: AffordableVersion & { sample: SampleOffer } } | { ok: false; reason: SampleSkipReason };

/**
 * THE TRIAL SAMPLE (DT-20261213-trial-points PLAN §C1-§C2): the largest count N whose hold fits `limitPoints` at the FULL card's unit u, pinned as `price_pin {kind:'sample', F, P, u}`.
 * Only the one shape `sampleShapeOf` admits; F, P and u come from the plan without a pin, or from the plan's own valid sample pin (a sample offered again keeps the full card's terms).
 * Pure: no model call, no mission, no slot; the caller decides who is offered a sample (a trial account in enforce only).
 */
export function sampleVersionOf(plan: PricedPlan, limitPoints: number): SampleVersion {
  if (plan.sampleContinuation !== undefined) return { ok: false, reason: "sample_shape_unsupported" };
  let pin: SamplePin | null;
  if (plan.price_pin !== undefined) {
    pin = samplePinOf(plan.price_pin);
    if (!pin) return { ok: false, reason: "sample_pin_invalid" };
  } else {
    pin = null;
  }
  const base = stripPin(plan);
  // a paid company card has no sample: the rest of a sample is searched as a new request without the paid schedule
  if (base.stages.some(isFundedStage)) return { ok: false, reason: "sample_shape_unsupported" };
  const shape = sampleShapeOf(base);
  if (!shape.ok) return { ok: false, reason: shape.reason };
  if (!pin) {
    const full = repriceStoredPlan(base);
    if (full.overCap || full.deliveredRows !== shape.root.planned_rows) return { ok: false, reason: "sample_shape_unsupported" };
    pin = samplePinOf({ kind: "sample", full_rows: full.deliveredRows, full_price_points: full.maxChargePoints, unit_points: full.unitPricePoints });
    if (!pin) return { ok: false, reason: "sample_pin_invalid" };
  }
  const listed = Boolean(repriceStoredPlan(base).listedRate);
  const holdAt = (n: number) => (listed ? chargeForDelivered(n, pin.unit_points) : reservePointsFor(n, pin.unit_points));
  // the hold grows with N at one unit: the largest N below F whose hold fits
  let low = 1;
  let high = Math.min(pin.full_rows - 1, AGENT_MAX_DELIVERED_ROWS);
  let count = 0;
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    if (holdAt(mid) <= limitPoints) { count = mid; low = mid + 1; } else high = mid - 1;
  }
  if (count < 1) return { ok: false, reason: "sample_too_small" };
  const edited = applyPlanEdits(base, { count });
  if (!edited.ok || !isDeepStrictEqual(base.contact_steps, edited.plan.contact_steps)) return { ok: false, reason: "sample_shape_unsupported" };
  const next = sampleShapeOf(edited.plan);
  if (!next.ok || next.root.planned_rows !== count || !sameStageScope(shape.root, next.root)) return { ok: false, reason: "sample_shape_unsupported" };
  const pinned: PricedPlan = { ...edited.plan, price_pin: pin };
  pinned.price = repriceStoredPlan(pinned);
  if (!repriceAffordable(pinned, limitPoints) || pinned.price.unitPricePoints !== pin.unit_points) return { ok: false, reason: "sample_pin_invalid" };
  return {
    ok: true,
    version: {
      kind: "count", count, plan: pinned, countAr: countAr(count, itemNounOf(shape.root.title_ar)),
      sample: { fullRows: pin.full_rows, fullPricePoints: pin.full_price_points, restUpToPoints: Math.max(0, pin.full_price_points - pinned.price.maxChargePoints) },
    },
  };
}

/** The public plan the card draws from: the customer's view of the plan, and, for a Facebook, Instagram or YouTube compiled plan, its `limit` (the hold against the cap, the hold's rows, and the smaller version by code). Other plans are exactly `customerPlanView`. */
export function publicPlanOf(plan: PricedPlan, options: { now?: number } = {}): ReturnType<typeof customerPlanView> & { limit?: Record<string, unknown> } {
  const view = customerPlanView(plan, options);
  if (!isLimited(plan)) return view;
  const over = holdLimitOf(plan.price.reservePoints, null);
  const smaller = over ? smallerVersionOf(plan, AGENT_JOB_POINTS_CAP) : null;
  return {
    ...view,
    limit: {
      over: over !== null, reserve_points: plan.price.reservePoints, cap_points: AGENT_JOB_POINTS_CAP,
      ...(over ? { rows_ar: breakdownLineAr(plan), sentence_ar: `هذه الخطة أكبر من الحد المسموح لحجز واحد (${grouped(AGENT_JOB_POINTS_CAP)})؛ الحجز المؤقت المطلوب لها ${grouped(plan.price.reservePoints)}، فلا يمكن اعتمادها كما هي.` } : {}),
      smaller: smaller ? { per_post: smaller.per_post, reserve_points: smaller.plan.price.reservePoints, max_charge_points: smaller.plan.price.maxChargePoints, rows: smaller.plan.price.deliveredRows } : null,
    },
  };
}

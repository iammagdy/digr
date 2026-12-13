/**
 * DT-20261213-reviews-few PR-2 P0 fix (D-0590): the five HoCR Gate 2 r1 probes, kept as permanent fail-first tests. Red on a2c8d70e, green on the fix.
 * F1 an accepted offer never prices or bills more than it showed; F2 the offer is bound to its picked source; F3 an owner reply is never the review body.
 */
import { expect, it } from "vitest";
import { runMap } from "../agent/src/llmPlanner/planner";
import { ItemStore } from "../agent/src/items/itemStore";
import { createMemoryStore } from "../agent/src/memoryStore";
import { ingestRows } from "../agent/src/items/ingest";
import { billedUnits } from "../src/lib/agentMission/billableRows";
import { settlementCharge } from "../src/lib/agentMission/price";
import { bodyOk, lookupFieldMaps, lookupReviewsPlan, lookupToolChoices, REVIEWS_ID, runScript, SEARCH_ID, spansWrittenOnly, W_WRITTEN, type Recorded, type Script } from "./fixtures/dt-20261213-reviews-few/harness";

const authorBody = "الخدمة ممتازة والأكل لذيذ";
const ownerReply = "سعدنا بزيارتكم وننتظر عودتكم";
const written = (id:string) => ({reviewId:id,text:authorBody,rating:5,ownerResponse:""});
const stars = (id:string) => ({reviewId:id,text:"",rating:5,ownerResponse:ownerReply});
const rows = [written("first"), ...Array.from({length:5},(_,i)=>stars("stars_"+i))];
const page = (reviews = rows, open = false) => ({
  [SEARCH_ID]:{rows:[{placeId:"place_alpha",name:"مطعم ماما نورة الرياض"},{placeId:"place_beta",name:"مطعم ماما نورة الرياض"}]},
  [REVIEWS_ID]:{rows:reviews,hasMore:open,nextCursor:open ? "next" : null}
});
const base = (options: {take?:boolean; renamed?:boolean; wrongMap?:boolean; pick?:number} = {}): Script => {
  const planned = lookupReviewsPlan({total:5, accepts:options.take, ...(options.renamed ? {lookupTopic:"ماما نورة في الرياض"} : {})});
  return {
    words: options.take ? [W_WRITTEN,"سلّمني الموجود"] : [W_WRITTEN],
    answers:{
      request_plan:[planned], item_conditions:[options.take ? null : spansWrittenOnly()],
      body_check:[bodyOk(options.wrongMap ? ownerReply : authorBody)],
      tool_choice:lookupToolChoices(),
      field_map:options.wrongMap ? [lookupFieldMaps()[0],{fields:{id:["reviewId"],text:["ownerResponse"],rating:["rating"]},extra:[]}] : lookupFieldMaps(),
      pick_item:[{index:options.pick ?? 0}],
    },
    pages:page(),
  };
};
function view(r:Recorded) {
  if (r.result.kind !== "plan") return {kind:r.result.kind};
  const s = r.result.plan.stages[0]!;
  return {kind:r.result.kind, count:s.planned_rows, writtenOnly:s.text_required, targetFrom:r.result.plan.price.deliveredRows, source:s.engine?.params.placeId, ids:(s.sample_rows ?? []).map(r=>r.id)};
}
async function snapshot() {
  const first = await runScript(base());
  expect(first.result.kind).toBe("question");
  if (first.result.kind !== "question") throw new Error(JSON.stringify(view(first)));
  expect(first.result.scoutSnapshot?.[0]).toMatchObject({found:1,acceptedIds:["first"],textOnly:true});
  return {priorScout: JSON.parse(JSON.stringify(first.result.scoutSnapshot)), exchanges:[{question:first.result.question_ar,answer:"سلّمني الموجود"}]};
}
async function deliver(r: Recorded, raw: Array<Record<string,unknown>>) {
  if (r.result.kind !== "plan") return null;
  const {plan} = r.result;
  const stage = plan.stages[0]!;
  const mapped = runMap(stage.engine!.map_code,{output:{found:true,data:{items:raw}}});
  const items = await ItemStore.open(createMemoryStore(),"synthetic");
  await ingestRows({items,plan,addEvent:async()=>undefined},stage,mapped,{raw:true});
  const accepted = items.acceptedRows(stage.key);
  const {deliveredUnits} = billedUnits({delivered:accepted.length,unbilledTotal:0,unbilledInGroup:0,stageCounts:null});
  return {ids:accepted.map(r=>r.id),units:deliveredUnits, ...settlementCharge({deliveredUnits,unitPricePoints:plan.price.unitPricePoints,reservedPoints:plan.price.reservePoints,maxChargePoints:plan.price.maxChargePoints})};
}
it("B1 terminal second page cannot replace saved IDs or increase accepted count", async () => {
  const saved = await snapshot();
  const current = [written("first"),written("second"),written("third"),stars("fourth")];
  const result = await runScript({...base({take:true}),...saved,pages:page(current)});
  const actual = view(result);
  expect(actual.kind !== "plan" || actual.count === 1).toBe(true);
});
it("B1 an open second page cannot expand the offer", async () => {
  const result = await runScript({...base({take:true}),...await snapshot(),pages:page(rows,true)});
  const actual = view(result);
  expect(actual.kind !== "plan" || actual.count === 1).toBe(true);
});
it("B1 a paraphrased lookup with unverified restore cannot create a legacy card",async () => {
  const result = await runScript({...base({take:true,renamed:true}),...await snapshot()});
  const actual = view(result);
  expect(actual.kind !== "plan" || (actual.writtenOnly && actual.count === 1)).toBe(true);
});
it("B1 the bound parent ID must agree even if the lookup wording is identical", async () => {
  const result = await runScript({...base({take:true,pick:1}),...await snapshot()});
  const actual = view(result);
  expect(actual.kind !== "plan" || actual.source === "place_alpha").toBe(true);
});
it("B2 a confidently vouched owner reply mapped to text must not bill", async () => {
  const raw = Array.from({length:5},(_,i)=>stars("reply_"+i));
  const result = await runScript({...base({wrongMap:true}),pages:page(raw)});
  const actual = await deliver(result,raw);
  expect(actual?.units ?? 0).toBe(0);
});

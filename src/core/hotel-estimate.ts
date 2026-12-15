import { z } from 'zod';
import type { SavedTrip } from './types';
import { estimateSchema } from './booking-cost';
import { ctripPropertyId, hotelCandidates, hotelPropertyKey } from './hotels';
import { factValidity } from './evidence-freshness';
import { hasYuanPrice } from './price-evidence';
import { candidateStayWindows, type HotelPriceUpdate } from './hotel-quotes';
import { hotelRoomPassages } from './hotel-room-evidence';
import { hotelPriceSamples } from './hotel-price-samples';
import { hotelSampleReview } from './hotel-sample-review';
import { hotelOccupancy, occupancyMatches } from './travel-party';

export const hotelEstimateProposalSchema=z.object({key:z.string(),checkIn:z.string(),checkOut:z.string(),method:z.enum(['same_property_reference','comparable_properties']),scope:z.enum(['property','room']),reason:z.string(),basis:z.enum(['room_night','bed_night']),sampleIds:z.array(z.string()).max(8).optional(),evidence:z.array(z.object({sourceId:z.string(),quote:z.string(),amount:z.number().positive()})).max(8).default([])});
export const hotelEstimateProtocol={type:'object',properties:{key:{type:'string'},checkIn:{type:'string'},checkOut:{type:'string'},method:{type:'string',enum:['same_property_reference','comparable_properties']},scope:{type:'string',enum:['property','room']},reason:{type:'string'},basis:{type:'string',enum:['room_night','bed_night']},sampleIds:{type:'array',items:{type:'string'},description:'优先选择priceSamples中的id，由宿主取出原文与金额，不用复制正文。'},evidence:{type:'array',description:'只有未列入priceSamples的新资料才用此字段，必须是完整连续原文，禁止省略号。',items:{type:'object',properties:{sourceId:{type:'string'},quote:{type:'string'},amount:{type:'number'}},required:['sourceId','quote','amount'],additionalProperties:false}}},required:['key','checkIn','checkOut','method','scope','reason','basis'],additionalProperties:false};
export function hotelEstimateUpdate(trip:SavedTrip,input:unknown):HotelPriceUpdate {
 const args=hotelEstimateProposalSchema.parse(input);
 if(args.sampleIds?.length){
  const samples=hotelPriceSamples(trip);
  args.evidence=[...new Set(args.sampleIds)].map(id=>{
   const sample=samples.find(value=>value.id===id);
   if(!sample || sample.basis!==args.basis)throw Object.assign(new Error('价格样本不可用，请从当前样本列表选择计费口径一致的记录'),{code:'invalid_input'});
   return {sourceId:sample.sourceId,quote:sample.quote,amount:sample.amount};
  });
 }
 if(!args.evidence.length)throw Object.assign(new Error('估算需要选择priceSamples样本，或提交实际连续原文'),{code:'invalid_input'});
 const amounts=args.evidence.map(e=>e.amount).sort((a,b)=>a-b);
 const amount=amounts.length%2?amounts[(amounts.length-1)/2]:(amounts[amounts.length/2-1]+amounts[amounts.length/2])/2;
 const estimate=validateHotelEstimate(trip,args.key,{...args,amount,low:amounts[0],high:amounts.at(-1),currency:'CNY',...hotelOccupancy(trip.draft),checkedAt:new Date().toISOString()});
 return {key:args.key,sourceId:args.evidence[0].sourceId,quote:args.evidence[0].quote,price:amount,kind:'estimate',basis:args.basis,estimateReason:args.reason,cancellationQuote:'',taxQuote:'',estimate};
}

export function validateHotelEstimate(trip:SavedTrip,key:string,input:unknown,storedReference=false):z.infer<typeof estimateSchema> {
  const value=estimateSchema.parse(input),candidate=hotelCandidates(trip).find(c=>c.key===key);
  if(!candidate)throw new Error('估算必须对应实际候选');
  if(!occupancyMatches(value,hotelOccupancy(trip.draft)) || !candidateStayWindows(trip,key).some(w=>w.checkIn===value.checkIn && w.checkOut===value.checkOut))throw new Error('估算的日期人数和间数必须对应本次住宿段');
  const properties=new Set<string>();
  const checkedAt=Date.parse(value.checkedAt);
  if(!Number.isFinite(checkedAt) || checkedAt>Date.now()+60000)throw new Error('估算记录需要有效的形成时间');
  const review = storedReference ? undefined : hotelSampleReview(trip.sources, trip.plan.bookings);
  for(const entry of value.evidence){
    const matches = trip.sources.filter(source => source.id === entry.sourceId);
    const source = matches.length === 1 && matches[0].state === 'read' ? matches[0] : undefined;
    const id=source && ctripPropertyId(source.url);
    if(!source?.content || !id || !factValidity(source,'price_reference',storedReference?checkedAt:Date.now()).fresh || !source.content.replace(/\s/g,'').includes(entry.quote.replace(/\s/g,'')) || !hasYuanPrice(entry.quote,entry.amount))throw new Error('估算样本须引用近7天实际读取的携程价格原文，不能用预算额度、点评或模型经验代替；历史样本不证明指定日报价');
    if(/总价|合计|押金|小时|钟点|[美港澳]元|HKD|MOP|USD/i.test(entry.quote) || /床位|每床/.test(entry.quote)!==(value.basis==='bed_night'))throw new Error('样本币种或计费口径不一致，不能直接比较');
    const concern = review?.(entry, value.basis);
    if (concern) throw new Error(`住宿估算样本待核对：${concern.issue}。请选择其他有效样本。`);
    if(value.method==='same_property_reference' && `ctrip:${id}`!==hotelPropertyKey(candidate,trip.sources))throw new Error('同店参考价不能来自其他酒店');
    if(value.method==='same_property_reference' && value.scope==='room' && !hotelRoomPassages(source.content,candidate.option.name).some(row=>row.replace(/\s/g,'').includes(entry.quote.replace(/\s/g,''))))throw new Error('同店其他房型只可作物业级估算，不能声明为本房型价格依据');
    if(value.method==='comparable_properties' && candidate.booking.city && !(`${source.title} ${source.content.match(/酒店地址[：:][^\n；;]+/)?.[0]||''}`).includes(candidate.booking.city))throw new Error('可比样本必须有相同城市依据');
    properties.add(id);
  }
  if(value.method==='comparable_properties' && properties.size<2)throw new Error('类比估算至少需要两家不同酒店的实际价格样本');
  if(value.method==='published_reference')throw new Error('酒店估算应使用同店参考或可比酒店样本');
  const amounts=value.evidence.map(e=>e.amount).sort((a,b)=>a-b),median=amounts.length%2?amounts[(amounts.length-1)/2]:(amounts[amounts.length/2-1]+amounts[amounts.length/2])/2;
  if(Math.abs(value.amount-median)>.01 || value.low!==amounts[0] || value.high!==amounts.at(-1))throw new Error('估算采用样本中位数及样本价格范围，不能为贴合预算自行降低金额');
  return value;
}

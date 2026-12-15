import { hasYuanPrice } from './price-evidence';
import { validateHotelEstimate } from './hotel-estimate';
import type { SavedTrip, Source } from './types';
import { hotelPropertyName, type HotelCandidate } from './hotels';
import { hotelAddressEvidence,hotelPublicBody,propertySources } from './hotel-evidence';
import { hotelOperatingNotice } from './hotel-operation';
import { hotelRoomPassages } from './hotel-room-evidence';
import { collectHotelFacts, hotelHardConflicts } from './hotel-facts';
import type { HotelFact } from './hotel-decision-schema';
import {candidateStayWindows,hotelContextMatches,hotelQuery,hotelQuoteConcerns} from './hotel-quotes';

const clean=(text:string)=>text.replace(/[\s（）()·【】\[\]「」]/g,'');
export function hotelReadiness(trip:SavedTrip,candidate:HotelCandidate,facts?:HotelFact[]) {
  const quoteConcerns = hotelQuoteConcerns(trip, candidate);
  if(trip.kind==='demo')return {comparable:!quoteConcerns.length,adoptable:!quoteConcerns.length,priceSupported:!quoteConcerns.length,scope:'room' as const,gaps:quoteConcerns.map(value => value.issue),quoteLabel:'',quoteConcerns,operatingNotice:undefined};
  const pages=propertySources(trip,candidate),name=hotelPropertyName(candidate);
  const operatingNotice = hotelOperatingNotice(trip, candidate);
  const room=clean(candidate.option.name.replace(name,''));
  const rows=pages.flatMap(source=>hotelRoomPassages(hotelPublicBody(source),candidate.option.name.replace(name,'').trim()).map(text=>({source,text})));
  const placeholderRoom=/未展示|待确认|待查询|如酒店|同店比价参考|标准客房（/.test(candidate.option.name);
  const address=hotelAddressEvidence(trip,candidate.key).length>0;
  let estimate=candidate.option.estimate;
  if(estimate)try{estimate=validateHotelEstimate(trip,candidate.key,estimate,true);}catch{estimate=undefined;}
  const roomPrice=candidate.option.price!==null && candidate.total!==null;
  const evidencedPrice=!!estimate || rows.some(({source,text})=>candidate.option.sourceIds.includes(source.id) && candidate.option.price!==null && hasYuanPrice(text,candidate.option.price));
  // When a real hotel page was read (e.g. HTTP preview or login-gated Ctrip page) without
  // rendered room-price rows, allow user selection with a transparent planning estimate
  // while keeping `comparable` grounded in verified room/sample evidence for AI recommendations.
  const transparentEstimate=pages.length>0 && pages.some(source => (source.content?.length || 0) >= 80) && rows.length===0 && candidate.option.priceType==='estimate' && roomPrice && !candidate.option.priceIssue && !placeholderRoom;
  const roomKnown=!placeholderRoom && (room.length>=2 && rows.length>0 || transparentEstimate);
  const hasBasis=evidencedPrice || transparentEstimate;
  const priceSupported = !operatingNotice && !quoteConcerns.length && roomPrice && evidencedPrice;
  const conflicts=hotelHardConflicts(trip,candidate.key,facts??collectHotelFacts(trip,candidate.segmentKey),candidate.segmentKey);
  const gaps=[...(operatingNotice ? [operatingNotice.issue] : []),...quoteConcerns.map(value => value.issue),...(!pages.length?['尚未读到酒店详情']:[]),...(!address?['具体门牌地址待核对']:[]),...(candidate.option.price!==null && candidate.total===null?['住宿晚数或费用数量尚未确定']:!roomPrice||!hasBasis?['尚无有依据的住宿估算']:[]),...(!roomKnown?['尚未确认具体房型']:[]),...conflicts];
  const comparable=pages.length>0 && priceSupported;
  let dated:Source[]=[];
  try {
    const windows=candidateStayWindows(trip,candidate.key).filter(w=>!candidate.segmentKey || `${w.checkIn}:${w.checkOut}:${w.city}`===candidate.segmentKey);
    dated=pages.filter(page=>windows.some(window=>hotelContextMatches(page,hotelQuery(trip,candidate.key,window))));
  }catch{/* A missing property identity remains a reference; it cannot establish a dated quote. */}
  const datedPrice=rows.some(({source,text})=>dated.includes(source) && candidate.option.price!==null && hasYuanPrice(text,candidate.option.price));
  const quoteLabel=candidate.option.priceScope==='trip_quote' && datedPrice ? trip.draft.roomAssignments ? '本次分房含税总价' : '本次日期含税报价'
    : trip.draft.roomAssignments ? '参考价用于规划 · 本次分房总价待核对'
    : transparentEstimate ? '参考估算用于规划 · 实际房型与报价以携程为准'
    : datedPrice ? '本次日期房价已读 · 税费及退改见详情' : dated.length ? '页面日期已匹配 · 费用仍按参考价规划' : '参考价用于规划 · 本次日期报价未核实';
  return {comparable,adoptable:(comparable && roomKnown || transparentEstimate && !operatingNotice && !quoteConcerns.length) && !conflicts.length,priceSupported:priceSupported || transparentEstimate && !operatingNotice && !quoteConcerns.length,scope:roomKnown?'room' as const:'property' as const,gaps,quoteLabel:operatingNotice ? '营业状态待核对' : quoteConcerns[0]?.sampleRoom ? '住宿估算样本待核对' : quoteConcerns.length ? '同一住宿条件的报价待核对' : quoteLabel,quoteConcerns,operatingNotice};
}

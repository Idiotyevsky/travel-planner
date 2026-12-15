import type {SavedTrip,Check} from './types';
import {hotelCandidates} from './hotels';
import {candidateStayWindows} from './hotel-quotes';
import {hotelSources,hotelPublicBody} from './hotel-evidence';
import {segmentChoice} from './lodging';

/** Property check-in rules constrain room use, never luggage storage or a continued stay. */
export function checkHotelTiming(trip:SavedTrip):Check[]{
 const checks:Check[]=[];
 for(const candidate of hotelCandidates(trip).filter(c=>c.selected)){
  const observed=hotelSources(trip,candidate.key).flatMap(source=>{
   const body=hotelPublicBody(source),matches=[...body.matchAll(/入住时间\s*[：:]?\s*([012]?\d:[0-5]\d)\s*(?:后|以后|起)/g)];
   return matches.filter(m=>Number(m[1].split(':')[0])<24).map(m=>({time:m[1].padStart(5,'0'),source:source.id}));
  });
  const times=[...new Set(observed.map(x=>x.time))],earliest=times.length===1?times[0]:undefined;
  for(const window of candidateStayWindows(trip,candidate.key)){
   const segments=trip.plan.stay.segments;
   if(segments?.length && !segments.some(segment=>{
    if(segment.checkIn!==window.checkIn || segment.checkOut!==window.checkOut || segment.city!==window.city)return false;
    const choice=segmentChoice(trip.plan,segment);
    return choice?.booking.id===candidate.booking.id && choice.optionIndex===candidate.optionIndex;
   }))continue;
   const day=trip.plan.days.find(d=>d.date===window.checkIn);if(!day)continue;
   for(const [index,item] of day.items.entries()){
    if(item.category!=='hotel' || /寄存|取.*行李|拿.*行李|退房|离店|咨询|询问/.test(item.title))continue;
    if(item.bookingId && item.bookingId!==candidate.booking.id)continue;
    if(!/入住|住宿|房间|房内|午休|酒店休息/.test(item.title))continue;
    if(earliest && item.start<earliest)checks.push({severity:'error',code:'hotel_checkin_conflict',scope:`${day.date}:${candidate.key}:${index}`,message:`${day.date}「${candidate.booking.title}」页面入住时间为${earliest}后（${observed[0].source}），${item.start}安排入住房间或休息过早；应先寄存行李或调整安排，不能假定提前入住。`});
    else if(!earliest && item.start<'12:00')checks.push({severity:'warning',code:'hotel_checkin_unverified',scope:`${day.date}:${candidate.key}:${index}`,message:`${day.date} ${item.start}安排入住「${candidate.booking.title}」，但尚无允许该时段使用客房的明确依据；先安排咨询或寄存，实际入住另行衔接。`});
   }
  }
 }
 return checks;
}

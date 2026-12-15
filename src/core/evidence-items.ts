import type { SavedTrip } from './types';
export type EvidenceItem = { id:string; title:string; category:'hotel'|'transport'|'ticket'|'itinerary'; detail:string; sourceIds:string[] };
/** Use explicit saved references only. A reference is not a verification result. */
export function evidenceItems(trip:SavedTrip):EvidenceItem[] {
 const refs=(value:unknown):string[]=>{const found=new Set<string>();const visit=(v:unknown)=>{if(!v||typeof v!=='object')return;for(const [key,child] of Object.entries(v)){if(key==='sourceId'&&typeof child==='string'&&child)found.add(child);else if(key==='sourceIds'&&Array.isArray(child))child.forEach(id=>{if(typeof id==='string'&&id)found.add(id);});else visit(child);}};visit(value);return [...found];};
 return [...trip.plan.bookings.map(b=>({id:`booking:${b.id}`,title:b.title,category:b.category,detail:b.options.filter(o=>o.selected).map(o=>o.name).join('、') || b.strategy || '候选与订购安排',sourceIds:refs(b)})),...trip.plan.days.flatMap(day=>day.items.filter(item=>!item.bookingId && (['sight','transport','hotel'].includes(item.category) || item.sourceIds.length>0)).map((item,index)=>({id:`day:${day.date}:${index}`,title:item.title,category:'itinerary' as const,detail:`${day.date} · ${item.location}`,sourceIds:refs(item)})))];
}

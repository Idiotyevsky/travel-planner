import type {HotelFact} from './hotel-decision-schema';

/** Short, stable model references; persisted facts retain their full canonical IDs. */
export function hotelFactRef(id:string):string {
  let hash=2166136261;
  for(let index=0;index<id.length;index++)hash=Math.imul(hash^id.charCodeAt(index),16777619);
  return `F${(hash>>>0).toString(16).padStart(8,'0')}`;
}
export function expandHotelFactRef(id:string,facts:HotelFact[]):string {
  const matches=facts.filter(f=>f.id===id || hotelFactRef(f.id)===id);
  const identities=[...new Set(matches.map(f=>f.id))];
  if(identities.length!==1)throw new Error(`事实编号${id}不存在或不唯一，请使用该酒店该维度列出的编号。`);
  return identities[0];
}
/** Change only fact IDs in model-facing results, never source/product identifiers. */
export function modelHotelFacts(value:unknown):unknown {
  if(Array.isArray(value))return value.map(modelHotelFacts);
  if(!value || typeof value!=='object')return value;
  const record=value as Record<string,unknown>;
  const result=Object.fromEntries(Object.entries(record).map(([key,child])=>[key,modelHotelFacts(child)]));
  if(typeof record.id==='string' && typeof record.candidateKey==='string' && typeof record.dimension==='string')result.id=hotelFactRef(record.id);
  return result;
}

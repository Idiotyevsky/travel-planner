import type { SavedTrip } from './types';
import { planSchema, bookingOptionSchema } from './types';
import { ctripPropertyId, hotelCandidates, hotelPropertyKey } from './hotels';
import { hotelPublicBody, hotelAddressEvidence } from './hotel-evidence';
import { hotelRoomPassages, observedHotelRooms } from './hotel-room-evidence';
import { yuanAmounts } from './price-evidence';
import { hotelPriceSamples } from './hotel-price-samples';
import { hotelEstimateUpdate } from './hotel-estimate';
import { applyHotelPriceUpdate, candidateStayWindows } from './hotel-quotes';

/** Preserve observed products independently of the model's overview summary.
 * Only the decision agent selects a hotel. This stage supplies unselected,
 * evidenced alternatives and host-calculated reference costs. */
export function completeHotelCandidatePool(trip:SavedTrip):void {
 const stayCities=trip.plan.stay.segments?.map(s=>s.city).filter(Boolean) || [];
 const cities=[...new Set(stayCities.length ? stayCities : [trip.draft.destination])];
 const properties=new Map<string,typeof trip.sources>();
 for(const source of trip.sources){
  const id=ctripPropertyId(source.url);
  if(id && source.state==='read' && source.content && /预订价格/.test(source.title))properties.set(id,[...(properties.get(id)||[]),source]);
 }
 for(const [id,sources] of properties){
  const title=sources[0].title.split('预订价格')[0].trim();
  const matching=cities.filter(city=>sources.some(s=>(s.title+hotelPublicBody(s)).includes(city.replace(/市$/,''))));
  if(!title || matching.length!==1)continue;
  let booking=trip.plan.bookings.find(b=>b.category==='hotel' && (ctripPropertyId(b.url)===id || b.options.some(o=>ctripPropertyId(o.url)===id)));
  const rawNames=[...new Set(sources.flatMap(s=>observedHotelRooms(hotelPublicBody(s))))];
  const genericTabs = new Set(['大床房', '双床房', '单人房', '双人房', '家庭房', '套房', '标准间']);
  const names = rawNames.sort((a, b) => {
    const aHasPrice = sources.some(s => hotelRoomPassages(hotelPublicBody(s), a).some(p => yuanAmounts(p).length > 0)) ? 1 : 0;
    const bHasPrice = sources.some(s => hotelRoomPassages(hotelPublicBody(s), b).some(p => yuanAmounts(p).length > 0)) ? 1 : 0;
    if (aHasPrice !== bHasPrice) return bHasPrice - aHasPrice;
    const aSpecific = genericTabs.has(a) ? 0 : 1;
    const bSpecific = genericTabs.has(b) ? 0 : 1;
    return bSpecific - aSpecific;
  });
  if(!names.length)continue;
  if(!booking){
   if(trip.plan.bookings.length>=30)break;
   booking=planSchema.shape.bookings.element.parse({id:`observed-ctrip-${id}`,title,city:matching[0],category:'hotel',priority:'medium',strategy:'比较实际房型、位置、评价与入住条件后选择',when:'预订前核对本次日期条件',channel:'携程',url:sources[0].url,alternative:'',sourceIds:sources.map(s=>s.id),options:[]});
   trip.plan.bookings.push(booking);
  }
  for(const name of names.slice(0,2))if(booking.options.length<8 && !booking.options.some(o=>o.name===name))booking.options.push(bookingOptionSchema.parse({name,price:null,priceType:'unknown',priceBasis:/床位/.test(name)?'bed_night':'room_night',url:sources[0].url,sourceIds:sources.map(s=>s.id),selected:false}));
 }
 const samples=hotelPriceSamples(trip);
 for(const candidate of hotelCandidates(trip)){
  if(trip.bookedIds.includes(candidate.booking.id) || candidate.option.estimate || !hotelAddressEvidence(trip,candidate.key).length)continue;
  const matches=samples.filter(s=>`ctrip:${s.propertyId}`===hotelPropertyKey(candidate,trip.sources) && s.room===candidate.option.name).sort((a,b)=>b.observedAt.localeCompare(a.observedAt));
  const window=candidateStayWindows(trip,candidate.key);
  if(!matches.length)continue;
  try{
   // A room's observed unit price survives even before a stay is scheduled.
   // Never infer hotel nights from trip length just to manufacture a total.
   if(window.length!==1){
    const sample=matches[0];
    if(candidate.option.price==null)applyHotelPriceUpdate(trip,{key:candidate.key,sourceId:sample.sourceId,quote:sample.quote,price:sample.amount,kind:'reference',basis:sample.basis},true);
    continue;
   }
   const update=hotelEstimateUpdate(trip,{key:candidate.key,checkIn:window[0].checkIn,checkOut:window[0].checkOut,method:'same_property_reference',scope:'room',basis:matches[0].basis,reason:'采用最近读取的同店同房型公开样本估算；实际出行日期报价、库存及退改条件另行核对。',sampleIds:[matches[0].id]});
   applyHotelPriceUpdate(trip,update);
  }catch{/* An unusable sample remains a lead; no price or selection is invented. */}
 }
}

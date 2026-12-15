import {it,expect} from 'vitest';
import {demoTrip} from './demo';
import {checkHotelTiming} from './hotel-timing';
function fixture(){
 const trip=demoTrip(),booking=trip.plan.bookings.find(b=>b.category==='hotel')!;
 booking.options.forEach((o,i)=>o.selected=i===0);booking.url='https://hotels.ctrip.com/hotels/123.html';booking.options[0].url=booking.url;booking.options[0].sourceIds=['S1'];
 trip.sources=[{id:'S1',url:booking.url,title:booking.title,kind:'web',state:'read',queriedAt:new Date().toISOString(),excerpt:'',content:'入住时间：14:00以后'}];
 trip.plan.stay.segments=[{city:trip.draft.destination,checkIn:trip.draft.startDate,checkOut:trip.draft.endDate,bookingId:booking.id,optionIndex:0}];
 trip.plan.days[0].items=[{...trip.plan.days[0].items[0],category:'hotel',start:'10:00',end:'11:00',title:'办理入住并到房间休息',bookingId:booking.id}];return trip;
}
it('有明确入住时刻时拦截过早使用客房，寄存和续住不误报',()=>{
 const trip=fixture();expect(checkHotelTiming(trip)[0].code).toBe('hotel_checkin_conflict');
 trip.plan.days[0].items[0].title='咨询入住并寄存行李';expect(checkHotelTiming(trip)).toEqual([]);
 trip.plan.days[1].items=[{...trip.plan.days[0].items[0],title:'酒店休息'}];expect(checkHotelTiming(trip)).toEqual([]);
 trip.plan.days[0].items[0].title='办理入住';trip.plan.days[0].items[0].start='14:00';expect(checkHotelTiming(trip)).toEqual([]);
});
it('没有时刻依据时不编造14点政策，明确允许早入住则通过',()=>{
 const trip=fixture();trip.sources[0].content='酒店政策未展示';expect(checkHotelTiming(trip)[0].code).toBe('hotel_checkin_unverified');
 trip.sources[0].content='入住时间：08:00以后';expect(checkHotelTiming(trip)).toEqual([]);
});

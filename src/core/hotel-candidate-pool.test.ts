import {it,expect} from 'vitest';
import {demoTrip} from './demo';
import {completeHotelCandidatePool} from './hotel-candidate-pool';
import {hotelRoomQuoteMatches} from './hotel-room-evidence';
import {hotelCandidates} from './hotels';
import {hotelReadiness} from './hotel-readiness';
import {fallbackPlan} from './agent';
import {parseSavedTrip} from './storage';

it('已读酒店不因总览漏写而丢失，补入真实房型但不擅自选酒店',()=>{
 const trip=demoTrip();trip.kind='ai';trip.draft.destination='杭州';trip.draft.travelers=1;trip.draft.roomCount=1;
 trip.plan.bookings=[];trip.plan.stay.segments=[{city:'杭州',checkIn:trip.draft.startDate,checkOut:trip.draft.endDate}];
 trip.sources=[1,2].map(i=>({id:`S${i}`,title:`杭州测试${i}酒店预订价格,联系电话位置地址【携程酒店】`,url:`https://hotels.ctrip.com/hotels/${i}.html`,state:'read' as const,kind:'web' as const,queriedAt:new Date().toISOString(),excerpt:'',content:`杭州测试${i}酒店\n酒店地址：杭州公园路${i}号\n标准双床房2张1.2米单人床每晚${100+i}元预订\n真实住客点评：干净` }));
 completeHotelCandidatePool(trip);
 expect(trip.plan.bookings).toHaveLength(2);expect(hotelCandidates(trip).every(c=>!c.selected)).toBe(true);
 expect(hotelCandidates(trip).every(c=>hotelReadiness(trip,c).adoptable)).toBe(true);
 const before=JSON.stringify(trip.plan.bookings);completeHotelCandidatePool(trip);expect(JSON.stringify(trip.plan.bookings)).toBe(before);
});

it('旧行程没有住宿分段时仍按目的地保留实际酒店，已订金额不被样本覆盖',()=>{
 const trip=demoTrip();trip.kind='ai';trip.draft.destination='杭州';trip.plan.stay.segments=[];trip.plan.bookings=[];
 trip.sources=[{id:'S1',title:'杭州测试酒店预订价格【携程酒店】',url:'https://hotels.ctrip.com/hotels/123.html',state:'read',kind:'web',queriedAt:new Date().toISOString(),excerpt:'',content:'杭州测试酒店\n酒店地址：杭州公园路1号\n标准双床房2张1.2米单人床每晚101元预订'}];
 completeHotelCandidatePool(trip);expect(trip.plan.bookings).toHaveLength(1);
 const booking=trip.plan.bookings[0];trip.bookedIds=[booking.id];booking.options[0].price=188;delete booking.options[0].estimate;
 const before=JSON.stringify(booking);completeHotelCandidatePool(trip);expect(JSON.stringify(booking)).toBe(before);
});

it('总览完全失败时实际候选与参考单价仍在，序列化重开不要求再调用模型',()=>{
 const trip=demoTrip();trip.kind='ai';trip.draft.destination='杭州';
 trip.sources=[1,2].map(i=>({id:`S${i}`,title:`杭州测试${i}酒店预订价格【携程酒店】`,url:`https://hotels.ctrip.com/hotels/${i}.html`,state:'read' as const,kind:'web' as const,queriedAt:new Date().toISOString(),excerpt:'',content:`杭州测试${i}酒店\n酒店地址：杭州公园路${i}号\n标准双床房2张1.2米单人床每晚${100+i}元预订`}));
 trip.plan=fallbackPlan(trip.draft,{sources:trip.sources,topics:new Map([['S1','hotel'],['S2','hotel']])},'总览格式损坏');
 expect(trip.plan.bookings.map(b=>b.options[0].price)).toEqual([101,102]);
 expect(trip.plan.stay.segments).toBeUndefined();expect(trip.plan.bookings.every(b=>!b.options[0].selected)).toBe(true);
 expect(hotelCandidates(trip).every(c=>c.total===null && !hotelReadiness(trip,c).adoptable)).toBe(true);
 const restored=parseSavedTrip(JSON.parse(JSON.stringify(trip)));
 expect(restored.plan.bookings.map(b=>b.options[0].price)).toEqual([101,102]);
 expect(restored.plan.bookings.map(b=>b.options[0].observedPrice?.sourceId)).toEqual(['S1','S2']);
});

it('携程已登录划线原价+会员折后价（¥158/¥85）能正确采纳折后实价且优先选择具体房型而非筛选标签',()=>{
 const trip=demoTrip();trip.kind='ai';trip.draft.destination='泉州';trip.draft.travelers=2;trip.draft.roomCount=1;
 trip.plan.bookings=[];trip.plan.stay.segments=[{city:'泉州',checkIn:'2026-12-22',checkOut:'2026-12-24'}];
 trip.sources=[{
  id:'S123',
  title:'记忆客栈(西街店)预订价格,联系电话位置地址【携程酒店】',
  url:'https://hotels.ctrip.com/hotels/6126837.html',
  state:'read',
  kind:'web',
  queriedAt:new Date().toISOString(),
  excerpt:'',
  content:'1晚\n记忆客栈(西街店)\n酒店地址：泉州鲤城区西街128号\n大床房\n双床房\n精致大床房\n¥158\n¥85\n预订\n高级大床房\n1张1.8米大床\n¥238\n¥128\n预订\n真实住客点评：位置好',
 }];
 completeHotelCandidatePool(trip);
 expect(trip.plan.bookings).toHaveLength(1);
 const opts=trip.plan.bookings[0].options;
 expect(opts[0].name).toBe('精致大床房');
 expect(opts[0].price).toBe(85);
 expect(opts[1].name).toBe('高级大床房');
 expect(opts[1].price).toBe(128);
});

it('旧行程的泛称房型（大床房）在核价时能匹配同品类具体房型（精致大床房），但不跨品类错配双床房或不同命名房型',()=>{
 const realCtrip='1晚\n1间, 1成人, 0儿童\n大床房\n双床房\n精致大床房\n10\n1张1.5米双人床\n房间详情\n房型摘要\n可住人数\n今日价格\n黄金贵宾价\n门店首单\n3项优惠73\n¥158\n¥85\n仅剩4间\n预订\n精致双床房\n9\n2张1.2米单人床\n¥188\n¥101\n预订';
 const quote='精致大床房\n10\n1张1.5米双人床\n房间详情\n房型摘要\n可住人数\n今日价格\n黄金贵宾价\n门店首单\n3项优惠73\n¥158\n¥85\n仅剩4间';
 expect(hotelRoomQuoteMatches(realCtrip,'大床房',quote)).toBe(true);
 expect(hotelRoomQuoteMatches(realCtrip,'双床房',quote)).toBe(false);
 expect(hotelRoomQuoteMatches(realCtrip,'豪华大床房',quote)).toBe(false);
});

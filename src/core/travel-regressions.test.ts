import { verifiedRoomSamples } from './hotel-room-offers';
import { expect, it } from 'vitest';
import { demoTrip } from './demo';
import { observedStayDates, hotelSelectionMatches } from './travel-party';
import { checkNightCoverage, reconcileStayNights } from './night-coverage';
import { parseAllReadCtripRooms } from './hotel-workspace';
import { walkInOnly } from './booking-workbench';
import { checkPlan } from './validation';

const now = '2026-12-15T12:48:39Z';
const controls = {displayedCheckIn:'12月22日(周二)', displayedCheckOut:'12月24日（周四）', adults:1, rooms:1, children:0};
const request = {propertyId:'100', checkIn:'2026-12-22', checkOut:'2026-12-24', adults:1, rooms:1};
it('resolves dated weekday controls independently of request and rejects mismatched occupancy', () => {
  const stay = observedStayDates(controls, now);
  expect(hotelSelectionMatches(request, stay)).toBe(true);
  expect(hotelSelectionMatches({...request, adults:2}, stay)).toBe(false);
  for (const displayedCheckIn of ['12月22日','12月22日(周三)','2月30日(周二)']) {
    expect(hotelSelectionMatches(request, observedStayDates({...controls, displayedCheckIn},now))).toBe(false);
  }
  expect(observedStayDates({...controls,checkIn:'2025-12-22'},now).checkIn).toBe('2025-12-22');
  expect(observedStayDates({...controls,displayedCheckIn:'12月31日(周四)',displayedCheckOut:'1月2日(周六)'},now))
    .toMatchObject({checkIn:'2026-12-31',checkOut:'2027-01-02'});
});

it('keeps stock, breakfast and cancellation on the same rate', () => {
  const body = '观景大床房\n1张1.8米大床\n房间详情\n房型摘要\n可住人数\n今日价格\n无早餐\n入住当天08:00前可免费取消\n立即确认\n在线付\n优惠25\n¥95\n均\n¥70\n仅剩1间\n预订\n花园双床房\n不可取消\n¥86\n预订';
  const offers = parseAllReadCtripRooms(body,{nights:2,rooms:1});
  expect(offers[0]).toMatchObject({price:70,breakfast:'无早餐',stockHint:'仅剩1间',cancellation:'入住当天08:00前可免费取消'});
  const draft = {...demoTrip().draft, travelers:1, roomCount:1, companions:'独自旅行', childAges:undefined, roomAssignments:undefined, startDate:request.checkIn, endDate:request.checkOut};
  const source = {id:'s', title:'示例酒店', kind:'web' as const,state:'read' as const, excerpt:'', queriedAt:now,
    url:'https://hotels.ctrip.com/hotels/100.html', content:body, hotelContext:{requested:request, observed:controls, matched:false}};
  const time = Date.parse(now);
  expect(verifiedRoomSamples([source,source],draft,time)).toMatchObject([{nightly:70,total:140,breakfast:'无早餐'}]);
  expect(verifiedRoomSamples([source],draft,time+3*3600000)).toEqual([]);
  expect(verifiedRoomSamples([source],{...draft,travelers:2},time)).toEqual([]);
  expect(offers[1]).toMatchObject({price:86,freeCancel:false});
  expect(parseAllReadCtripRooms(body,{nights:2,rooms:2}).map(o=>o.price)).toEqual([86]);
});

it('assigns an explicitly dated hotel night without claiming a booking', () => {
  const {draft,plan} = structuredClone(demoTrip());
  const [first,second] = plan.days;
  plan.days = [first,second];
  plan.bookings = [];
  plan.stay.nights = 1;
  plan.stay.segments = [{city:'杭州',checkIn:first.date,checkOut:second.date}];
  plan.nightAssignments = [{date:first.date,city:'杭州',kind:'unresolved',note:''}];
  reconcileStayNights(plan,draft);
  expect(plan.nightAssignments[0].kind).toBe('hotel');
  expect(plan.nightAssignments[0].bookingId).toBeUndefined();
  expect(checkNightCoverage(plan,draft).filter(c=>c.severity==='error')).toHaveLength(0);
  plan.nightAssignments[0].kind='self_arranged';
  reconcileStayNights(plan,draft);
  expect(plan.nightAssignments[0].kind).toBe('self_arranged');
});

it('keeps free timed reservations and paid options actionable', () => {
  const b = structuredClone(demoTrip().plan.bookings.find(b=>b.options.length)!);
  b.category='ticket'; b.title='街区'; b.strategy='免费开放，无需预约'; b.when='全天';
  b.options=[{...b.options[0],price:0,detail:'',conditions:''}];
  expect(walkInOnly(b)).toBe(true);
  b.options[0].conditions='需实名预约';
  expect(walkInOnly(b)).toBe(false);
  b.options[0].conditions=''; b.options[0].price=20;
  expect(walkInOnly(b)).toBe(false);
});

it('flags a return ending at the station without a home connection', () => {
  const {draft,plan}=structuredClone(demoTrip());
  Object.assign(plan.days.at(-1)!.items.at(-1)!, {category:'transport',transportMode:'rail',title:'列车到站',end:draft.endTime});
  expect(checkPlan(plan,draft).some(c=>c.code==='return_connection_pending')).toBe(true);
});

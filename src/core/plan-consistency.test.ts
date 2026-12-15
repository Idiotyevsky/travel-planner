import { expect, it } from 'vitest';
import { demoTrip } from './demo';
import { missingRequiredPlaces, overnightTransportNights } from './plan-consistency';
import { BudgetController } from './budget';
import { checkPlan } from './validation';
import { hotelCandidates, hotelProjection, selectHotelCandidate } from './hotels';

it('必去地点只写进主题、摘要、预订或准备事项时仍判定缺失，实际游览后通过', () => {
  const trip = demoTrip(); trip.draft.mustVisit = '悬空寺 云冈石窟';
  trip.plan.summary = '悬空寺 云冈石窟都安排好了'; trip.plan.days[0].theme = '悬空寺 云冈石窟';
  trip.plan.days.forEach(day => day.items = [{ ...day.items[0], category: 'rest', title: '云冈石窟购票准备', location: '酒店', description: '去云冈石窟需预约' }]);
  expect(missingRequiredPlaces(trip.plan, trip.draft)).toEqual(['悬空寺', '云冈石窟']);
  trip.plan.days[0].items.push({ ...trip.plan.days[0].items[0], category: 'sight', title: '悬空寺远观拍摄', location: '恒山悬空寺景区' });
  expect(missingRequiredPlaces(trip.plan, trip.draft)).toEqual(['云冈石窟']);
  expect(checkPlan(trip.plan, trip.draft).some(check => check.severity === 'error' && check.message.includes('必去地点'))).toBe(true);
});

function overnightFixture() {
  const trip = demoTrip(); Object.assign(trip.draft, { origin: '南京', destination: '大同', startDate: '2026-11-17', endDate: '2026-11-22', travelers: 1, roomCount: 1 });
  const base = trip.plan.days[0].items[0];
  const train = (title: string, start: string, end: string) => ({ ...base, title, start, end, category: 'transport' as const, location: '南京站—大同站', transport: '铁路列车' });
  trip.plan.days = Array.from({ length: 6 }, (_, i) => ({ date: `2026-11-${17 + i}`, theme: '测试安排', items: [{ ...base, category: 'rest', title: '自由活动', location: '当地' }] }));
  trip.plan.days[0].items = [train('K372硬卧夜发大同', '20:13', '23:30')];
  trip.plan.days[1].items = [train('列车途中及抵达大同', '00:00', '16:50')];
  trip.plan.days[4].items = [train('K371硬座返程', '13:31', '23:59')];
  trip.plan.days[5].items = [train('K371硬座续程至南京', '00:00', '10:38')];
  trip.plan.stay.nights = 5;
  trip.plan.bookings = [trip.plan.bookings.find(booking => booking.category === 'hotel')!];
  Object.assign(trip.plan.bookings[0].options[0], { price: 80, selected: true, priceBasis: 'room_night' });
  trip.plan.budget = [{ category: '住宿', amount: 400, note: '最初按5晚估算' }];
  return trip;
}
it('两晚跨夜交通有次日续程时，不再把6天机械计为5晚酒店', () => {
  const trip = overnightFixture();
  expect(overnightTransportNights(trip.plan)).toEqual(['2026-11-17', '2026-11-21']);
  expect(checkPlan(trip.plan, trip.draft).some(check => check.message.includes('酒店最多3晚'))).toBe(true);
  const budget = new BudgetController(trip.draft); budget.chooseLodging(trip.plan);
  expect(trip.plan.stay.nights).toBe(3); expect(trip.plan.budget.find(row => row.category === '住宿')?.amount).toBe(240);
});
it('不从硬卧字样猜跨夜，缺少续程或已有晚间酒店时不自动扣房费；已订费用保留', () => {
  const trip = overnightFixture();
  trip.plan.days[1].items[0].title = '早晨在大同站休息'; trip.plan.days[1].items[0].transport = '步行'; trip.plan.days[1].items[0].location = '大同站';
  expect(overnightTransportNights(trip.plan)).toEqual(['2026-11-21']);
  const before = overnightFixture(); before.bookedIds = [before.plan.bookings[0].id];
  const budget = new BudgetController(before.draft); budget.reserveBooked(before); budget.chooseLodging(before.plan, before.bookedIds);
  expect(before.plan.stay.nights).toBe(5); expect(before.plan.budget.find(row => row.category === '住宿')?.amount).toBe(400);
});
it('旧记录单独换酒店时预览与提交金额一致，不暗中修订入住晚数', () => {
  const trip = overnightFixture(), alternate = structuredClone(trip.plan.bookings[0]);
  alternate.id = 'alternate'; alternate.title = '另一家酒店'; alternate.options[0].selected = false; alternate.options[0].price = 90;
  trip.plan.bookings.push(alternate);
  const candidate = hotelCandidates(trip).find(value => value.booking.id === 'alternate')!;
  const projected = hotelProjection(trip, candidate)!;
  const changed = selectHotelCandidate(trip, alternate.id, 0);
  expect(changed.plan.stay.nights).toBe(5);
  expect(changed.plan.budget.find(row => row.category === '住宿')?.amount).toBe(candidate.total);
  expect(changed.plan.budget.reduce((sum, row) => sum + (row.amount || 0), 0)).toBe(projected.total);
  expect(changed.checks.some(check => check.message.includes('酒店最多3晚'))).toBe(true);
});

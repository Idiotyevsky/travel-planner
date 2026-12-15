import { reconcileBookingCosts } from '../booking-ledger';
import { demoTrip } from '../demo';
import { bookingOptionSchema, type TravelPlan } from '../types';

export function ticketChoiceFixture(now = Date.now()) {
  const trip = demoTrip(), date = '2026-12-08', next = '2026-12-09', last = '2026-12-10';
  trip.kind = 'ai';
  trip.draft = { ...trip.draft, destination: '杭州', startDate: date, endDate: last, startTime: '08:30', endTime: '20:30', mustVisit: '', notes: '', description: '',
    travelers: 2, companions: '朋友结伴', budget: 600, budgetType: 'total', budgetHardLimit: true,
    fixedCommitments: [{ id: 'meeting', kind: 'event', title: '固定会议', city: '杭州', location: '会展中心', date: next, startTime: '09:00', endTime: '10:00' }] };
  trip.plan.summary = '杭州三日，第二天有固定会议。';
  trip.plan.stay = { area: '住宿自理', reason: '此次测试使用自理住宿', nightlyBudget: null, nights: 0 };
  trip.plan.nightAssignments = [date, next].map(date => ({ date, kind: 'self_arranged', city: '杭州', note: '自理住宿' }));
  trip.bookedIds = [];
  const url = 'https://ticket.example.test/museum', title = '城市博物馆门票';
  const oldRow = `城市博物馆门票 成人常规票 使用日期 ${date} 参观时段 09:00–11:00 每人 ¥80`;
  const newRow = `城市博物馆门票 成人常规票 使用日期 ${next} 入场时段 13:00–14:00 每人 ¥50`;
  const laterRow = `城市博物馆门票 成人午后票 使用日期 ${date} 参观时段 14:00–16:00 每人 ¥55`;
  trip.sources = [{ id: 'ticket-page', title, url, excerpt: '', kind: 'web', state: 'read', queriedAt: new Date(now).toISOString(), content: `${oldRow}\n${newRow}\n${laterRow}` }];
  const options = [['成人常规票', 80, oldRow], ['成人午后票', 55, laterRow]].map(([name, price, evidence], index) => bookingOptionSchema.parse({
    name, price, priceType: 'page', priceBasis: 'person', evidence, selected: !index, sourceIds: ['ticket-page'], url,
  }));
  trip.plan.bookings = [{ id: 'museum-ticket', title, city: '杭州', url, category: 'ticket', priority: 'high', channel: '景区订购页',
    when: '', strategy: '', alternative: '', sourceIds: ['ticket-page'], options }];
  type Item = TravelPlan['days'][number]['items'][number];
  const activity = (title: string, location: string, start: string, end: string, category: Item['category'] = 'rest'): Item =>
    ({ title, location, start, end, category, cost: 0, description: '', transport: '步行', sourceIds: [] });
  trip.plan.days = [
    { date, city: '杭州', theme: '博物馆', items: [
      { ...activity('参观城市博物馆', '城市博物馆', '09:20', '10:20', 'sight'), bookingId: 'museum-ticket', optionIndex: 0 },
      activity('自由休息', '住宿处', '17:00', '17:30'),
    ] },
    { date: next, city: '杭州', theme: '会议和自由安排', items: [
      activity('固定会议', '会展中心', '09:00', '10:00'),
      activity('晚间休息', '住宿处', '18:00', '19:00'),
    ] },
    { date: last, city: '杭州', theme: '返程日', items: [activity('整理行李', '住宿处', '10:00', '11:00')] },
  ];
  trip.plan.budget = [{ category: '景区门票', amount: 0, items: [], note: '' }, { category: '餐饮', amount: 50, note: '餐饮费用' }];
  reconcileBookingCosts(trip.plan, trip.sources, trip.draft);
  return { trip, date, next, last, now };
}

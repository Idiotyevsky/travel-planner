import { describe, expect, it } from 'vitest';
import { flightDepartureTimes, flightProcedures } from './flight-procedures';
import { solveFirstPlanSchedule } from './first-plan-solver';
import { parseSavedTrip } from './storage';
import { flightChoiceFixture } from './test-fixtures/flight-choice';
import { assertTransportSelectionReview, buildTransportSelectionProposal, transportSelectionComparison, transportSelectionGeography } from './transport-schedule-solver';
import { flightTerminalKey, transportResearchSlots, verifyTransportService } from './transport-service';
import { checkRouteTimes } from './trip-validation';
import { tripBudgetOverview } from './trip-budget';
import { tripMarkdown } from './export';

describe('国内直飞的航站楼、值机和登机核对', () => {
  it('用到达航站楼的时间核对接驳，分别展示值机和登机截止并保留落地余量', () => {
    const { trip, selection, now } = flightChoiceFixture();
    const [booking] = trip.plan.bookings, target = booking.options[1];
    expect(verifyTransportService(trip, target, now)).toMatchObject({ amount: 440 });
    expect(flightTerminalKey('上海虹桥国际机场2号航站楼')).toBe('上海虹桥国际机场T2');
    expect(checkRouteTimes(trip, now)).toContainEqual(expect.objectContaining({ severity: 'error', message: expect.stringContaining('晚于建议到达时间 09:30') }));
    const candidate = buildTransportSelectionProposal(trip, selection, now);
    expect(candidate.plan.days[0].items[1]).toMatchObject({ start: '09:10', end: '13:30', cost: 440,
      title: '乘XZ503航班', sourceIds: ['flight-1', 'flight-procedure-1'] });
    expect(candidate.plan.days[0].items[2]).toEqual(trip.plan.days[0].items[2]);
    expect(tripBudgetOverview(candidate)).toMatchObject({ amount: 470, unknownCosts: 0 });
    expect(transportSelectionComparison(candidate, booking.id, now)).toMatchObject({ before: 15, after: 50,
      flight: { arrivalBy: '09:10', checkInBy: '09:55', boardBy: '10:25', exitMinutes: 30 } });
    expect(tripMarkdown(parseSavedTrip(candidate))).toContain('柜台值机 09:55 截止 · 登机 10:25 截止');
    expect(solveFirstPlanSchedule(trip, now).plan.days[0].items[1]).toMatchObject({ title: '乘XZ503航班', cost: 440 });
    expect(() => assertTransportSelectionReview(trip, candidate, selection)).not.toThrow();
    trip.sources.find(source => source.id === 'flight-procedure-1')!.content = trip.sources.find(source => source.id === 'flight-procedure-1')!.content!.replace('15 分钟关闭登机口', '20 分钟关闭登机口');
    expect(() => assertTransportSelectionReview(trip, candidate, selection)).toThrow('已变化');
  });

  it('换机场和航站楼时只采用候选两端的同方向路线', () => {
    const { trip, selection, stations, saveTargetRoutes, now } = flightChoiceFixture(true);
    const [from, to] = stations;
    expect(transportSelectionGeography(trip, selection, now).places.map(place => place.name)).toEqual([from.name, to.name]);
    expect(() => buildTransportSelectionProposal(trip, selection, now)).toThrow('尚未定位');
    trip.sources[0].places!.push(from, to);
    expect(transportSelectionGeography(trip, selection, now).missing).toHaveLength(2);
    expect(() => buildTransportSelectionProposal(trip, selection, now)).toThrow('同方向');
    saveTargetRoutes();
    expect(buildTransportSelectionProposal(trip, selection, now).plan.days[0].items[1].location).toBe(`${from.name}→${to.name}`);
    trip.plan.days[0].timeZone = 'Asia/Tokyo';
    expect(() => buildTransportSelectionProposal(trip, selection, now)).toThrow('当地日期、时区');
  });

  it('保护点名的机场和已经单列的送机活动', () => {
    const { trip, selection, saveTargetRoutes, now } = flightChoiceFixture(true);
    saveTargetRoutes();
    trip.draft.notes = '从虹桥机场出发。';
    expect(() => buildTransportSelectionProposal(trip, selection, now)).toThrow('已指定');
    trip.draft.notes = '';
    const pickup = trip.plan.days[0].items[0];
    Object.assign(pickup, { title: '专车送机', category: 'transport', location: '会合广场→上海虹桥国际机场', transport: '驾车' });
    expect(() => transportSelectionGeography(trip, selection, now)).toThrow('单独安排的接驳');
  });

  it('不会把网上值机、其他日期或其他航站楼的规则用于该航班', () => {
    const { trip, selection, now } = flightChoiceFixture();
    const target = trip.plan.bookings[0].options[1], rules = trip.sources.find(source => source.id === 'flight-procedure-1')!;
    const original = rules.content!;
    for (const content of [original.replace('柜台值机', '网上值机'), original.replace('T2', 'T1'), original.replace('2026-12-08', '2026-12-09'),
      original.replace('XZ503', 'XZ509'), original.replace('星舟航空', '别家航空')]) {
      rules.content = content;
      expect(flightProcedures(trip.sources, target, target.transportService!, now)).toHaveProperty('gap');
      expect(() => buildTransportSelectionProposal(trip, selection, now)).toThrow('柜台值机截止');
    }
    rules.content = `${original}\n${original.replace('15 分钟关闭登机口', '20 分钟关闭登机口')}`;
    expect(() => buildTransportSelectionProposal(trip, selection, now)).toThrow('不一致');
    rules.content = original.replace('45 分钟截止柜台值机', '10 分钟截止柜台值机');
    expect(() => buildTransportSelectionProposal(trip, selection, now)).toThrow('先后不一致');
  });

  it('可以核对原文中的当地钟点，值机原文不全的原航班仍可换成有依据的候选', () => {
    const { trip, selection, now } = flightChoiceFixture();
    trip.sources.find(source => source.id === 'flight-procedure-0')!.content = '';
    const target = trip.plan.bookings[0].options[1], rules = trip.sources.find(source => source.id === 'flight-procedure-1')!;
    rules.content = `${target.transportService!.departure.date} 星舟航空 XZ503 ${target.transportService!.departure.station} 建议到达航站楼时间 09:10；柜台值机截止时间 09:55；登机口关闭时间 10:25。`;
    const procedures = flightProcedures(trip.sources, target, target.transportService!, now);
    expect(procedures).toMatchObject({ terminalArrivalLead: 90, checkInLead: 45, boardingLead: 15 });
    expect(transportSelectionGeography(trip, selection, now).ready).toBe(true);
    expect(buildTransportSelectionProposal(trip, selection, now).plan.days[0].items[1].title).toBe('乘XZ503航班');
  });

  it('拒绝晚到航站楼、没有落地余量和未证实含税的候选，并能调查到带 T2 的航班', () => {
    const { trip, selection, now } = flightChoiceFixture();
    const [day] = trip.plan.days, option = trip.plan.bookings[0].options[1], service = option.transportService!;
    const source = trip.sources.find(source => source.id === 'flight-1')!;
    expect(transportResearchSlots(source, { id: 'flight', from: '上海', to: '广州' }, trip.draft)).toEqual([`${day.date} 10:40`]);
    day.items[0].end = '08:45';
    expect(() => buildTransportSelectionProposal(trip, selection, now)).toThrow('出发接驳缺少 5 分钟');
    day.items[0].end = '08:25';
    day.items[1].end = '13:30';
    expect(() => buildTransportSelectionProposal(trip, selection, now)).toThrow('尚未预留落地');
    day.items[1].end = '14:00';
    service.quote = option.evidence = source.content = service.quote.replace('已含税费和燃油附加费', '未含税费和燃油附加费');
    expect(() => buildTransportSelectionProposal(trip, selection, now)).toThrow('包含的税费和燃油附加费');
  });

  it('将午夜前的截止显示在上一日，避免给凌晨航班显示错误日期', () => {
    const { trip } = flightChoiceFixture();
    const service = trip.plan.bookings[0].options[0].transportService!;
    service.departure.time = '00:20';
    expect(flightDepartureTimes(service, { terminalArrivalLead: 90, checkInLead: 45, boardingLead: 15, evidence: [] })).toEqual({
      arrivalBy: '2026-12-07 22:50', checkInBy: '2026-12-07 23:35', boardBy: '00:05',
    });
  });
});

import { describe, expect, it } from 'vitest';
import { prepareCompatibleTrip } from './compatible-backup';
import { tripMarkdown } from './export';
import { flightConnection } from './flight-connection';
import { prepareTripWrite } from './planning-submission';
import { parseSavedTrip } from './storage';
import { connectingFlightFixture } from './test-fixtures/flight-connection';
import { buildTransportSelectionProposal, planningTransportChoices, transportSelectionComparison, transportSelectionKey } from './transport-schedule-solver';
import { transportPartyFare, transportResearchSlots, transportTimetable, verifyTransportService } from './transport-service';
import { transportTimingChecks } from './transport-timing';

describe('同一客票联程', () => {
  it('核对两段航班、中转、起飞前接驳和一笔同行费用，存档和导出保留两段', () => {
    const { trip, option, selection, now } = connectingFlightFixture();
    expect(verifyTransportService(trip, option, now)).toMatchObject({ amount: 440 });
    expect(planningTransportChoices(trip, now).groups).toHaveLength(1);
    const changed = buildTransportSelectionProposal(trip, selection, now);
    const reopened = parseSavedTrip(prepareTripWrite(changed));
    expect(reopened.schemaVersion).toBe(8);
    expect(reopened.plan.days[0].items[1]).toMatchObject({ start: '09:10', end: '14:35', title: '乘XZ503 / XZ707联程航班', cost: 440 });
    expect(reopened.plan.days[0].items[2]).toEqual(trip.plan.days[0].items[2]);
    expect(reopened.plan.budget[0]).toMatchObject({ amount: 440, items: [{ unitPrice: 220, quantity: 2 }] });
    expect(reopened.plan.budget[0].items).toHaveLength(1);
    expect(transportSelectionComparison(reopened, selection.bookingId, now)).toMatchObject({ before: 15, after: 30,
      flight: { checkInBy: '09:55（当地 UTC+08:00）', transfer: { available: 90, minimum: 70, baggage: 'through' } } });
    expect(tripMarkdown(reopened)).toContain('中转 90 分钟，最低 70 分钟，余量 20 分钟，行李直挂');
    expect(prepareCompatibleTrip(reopened).trip.plan.bookings[0].options[1].detail).toContain('XZ707 星舟航空');
  });

  it('排除中转不足、异日规则及用别的航站楼代入的规则', () => {
    const { trip, now, rule, option, service, selection } = connectingFlightFixture();
    const review = () => flightConnection(trip.sources, option.sourceIds, service, now);
    const text = rule.content;
    rule.content = text.replace('70 分钟', '110 分钟');
    expect(review()).toMatchObject({ gap: expect.stringContaining('低于已核实'), conflict: true });
    expect(() => buildTransportSelectionProposal(trip, selection, now)).toThrow('最低 110 分钟');
    trip.plan.bookings[0].options.forEach(value => { value.selected = value === option; });
    trip.plan.days[0].items[1] = { ...trip.plan.days[0].items[1], title: option.name, optionIndex: 1 };
    expect(transportTimingChecks(trip, now)).toEqual(expect.arrayContaining([expect.objectContaining({ severity: 'error', message: expect.stringContaining('最低 110 分钟') })]));
    rule.content = text.replace('2026-12-08', '2026-12-09');
    expect(review()).toMatchObject({ gap: expect.stringContaining('日期和航站楼') });
    rule.content = text.replace('T4航站楼', 'T2航站楼');
    expect(review()).toMatchObject({ gap: expect.stringContaining('日期和航站楼') });
  });

  it('不把独立客票、别的机场或不含取行李的中转时间当作同一产品保证', () => {
    const { trip, now, rule, option, service, setRoute } = connectingFlightFixture();
    const review = () => flightConnection(trip.sources, option.sourceIds, service, now);
    const source = trip.sources.find(item => item.id === service.sourceId)!;
    const text = source.content!;
    source.content = service.quote = text.replace('同一客票', '两张客票 分开出票');
    expect(transportTimetable(trip.sources, option, now)).toBeUndefined();
    source.content = service.quote = text.replace('同一客票', '并非同一客票');
    expect(transportTimetable(trip.sources, option, now)).toBeUndefined();
    source.content = service.quote = text;
    const original = rule.content;
    rule.content = original.replace('行李直挂', '需提取行李重新托运');
    expect(review()).toMatchObject({ gap: expect.stringContaining('行李规则') });
    rule.content = original.replace('行李直挂', '含提取行李后重新托运');
    expect(review()).toMatchObject({ baggage: 'recheck' });
    setRoute({ ...service.segments![1].departure, station: '宁波栎社国际机场T1航站楼' });
    expect(review()).toMatchObject({ gap: expect.stringContaining('换机场') });
  });

  it('调查认出同一客票，儿童分项只采用覆盖两段的原文', () => {
    const { trip, option, service, now } = connectingFlightFixture();
    const source = trip.sources.find(item => item.id === service.sourceId)!;
    expect(transportResearchSlots(source, { id: 'pair', from: '上海', to: '广州', boundary: 'departure' }, trip.draft)).toEqual(['2026-12-08 10:40']);
    trip.draft.travelers = 3;
    trip.draft.childAges = [9];
    const child = { ...source, id: 'connection-child', url: source.url + '/child',
      content: service.quote.replace('每人 ¥220', '儿童票 6-13周岁 每人 ¥130') };
    trip.sources.push(child);
    option.sourceIds.push(child.id);
    expect(transportPartyFare(trip.draft, trip.sources, option, now)).toMatchObject({ amount: 570,
      lines: [{ quantity: 2, unitPrice: 220 }, { quantity: 1, unitPrice: 130 }] });
    child.content = child.content.replace('儿童票', '第二段票价 儿童票');
    expect(transportPartyFare(trip.draft, trip.sources, option, now)).toBeUndefined();
  });

  it('锁住用户指定的第二段，遇到两份中转规则冲突保留待核', () => {
    const { trip, option, rule, service, selection, now } = connectingFlightFixture();
    const accepted = buildTransportSelectionProposal(trip, selection, now);
    const previous = accepted.plan.bookings[0].options[0].transportService!;
    accepted.draft.notes = '指定 XZ707';
    expect(() => buildTransportSelectionProposal(accepted, { bookingId: selection.bookingId, serviceKey: transportSelectionKey(previous) }, now)).toThrow('已有指定班次');
    const conflict = { ...rule, id: 'conflicting-transfer', content: rule.content.replace('70 分钟', '85 分钟') };
    trip.sources.push(conflict);
    option.sourceIds.push(conflict.id);
    expect(flightConnection(trip.sources, option.sourceIds, service, now)).toMatchObject({ gap: expect.stringContaining('原文不一致') });
    conflict.queriedAt = new Date(now + 1000).toISOString();
    expect(flightConnection(trip.sources, option.sourceIds, service, now + 1000)).toMatchObject({ minimum: 85 });
    conflict.content = conflict.content.replace('行李直挂', '行李待核');
    expect(flightConnection(trip.sources, option.sourceIds, service, now + 1000)).toMatchObject({ gap: expect.stringContaining('行李规则') });
  });

  it('跨到次日续飞按完整当地日期算时长，同时要求次日规则适用', () => {
    const { trip, option, service, rule, now, setRoute } = connectingFlightFixture();
    const [, second] = service.segments!;
    setRoute({ ...second.departure, date: '2026-12-09', time: '00:40' }, { ...second.arrival, date: '2026-12-09', time: '01:55' });
    expect(flightConnection(trip.sources, option.sourceIds, service, now)).toMatchObject({ gap: expect.stringContaining('日期') });
    rule.content = rule.content.replace('XZ707', 'XZ707 2026-12-09');
    expect(flightConnection(trip.sources, option.sourceIds, service, now)).toMatchObject({ available: 780, minimum: 70 });
  });
});

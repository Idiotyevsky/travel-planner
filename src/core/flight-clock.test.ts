import { describe, expect, it } from 'vitest';
import { tripMarkdown } from './export';
import { flightClock, flightDisplayClocks, flightEndpointMatchesDay } from './flight-clock';
import { scheduleDayBoundaries } from './schedule-boundaries';
import { zonedFlightFixture } from './test-fixtures/flight-choice';
import { buildTransportSelectionProposal, planningTransportChoices, transportSelectionComparison } from './transport-schedule-solver';
import { transportTimetable } from './transport-service';
import { transportTimingChecks } from './transport-timing';

describe('跨时区直飞', () => {
  it('用新日期与两地时钟核对跨夜航班、接驳、值机和同行总价', () => {
    const { trip, selection, now } = zonedFlightFixture();
    expect(scheduleDayBoundaries(trip, now)[0]).toEqual({ before: 0, queries: [] });
    expect(transportTimingChecks(trip, now)).toEqual([]);
    expect(planningTransportChoices(trip, now).groups).toHaveLength(1);
    const changed = buildTransportSelectionProposal(trip, selection, now);
    expect(changed.plan.days.map(day => day.items.find(item => item.bookingId === selection.bookingId))
      .map(item => [item?.start, item?.end, item?.cost])).toEqual([['20:35', '23:59', 440], ['00:00', '02:25', null]]);
    expect(changed.plan.days[1].items[1]).toEqual(trip.plan.days[1].items[1]);
    const view = transportSelectionComparison(changed, selection.bookingId, now)!;
    expect(view).toMatchObject({ before: 15, after: 65, amount: 440,
      flight: { checkInBy: '21:20（当地 UTC+08:00）', boardBy: '21:50（当地 UTC+08:00）' } });
    expect(flightDisplayClocks(view.service)).toEqual({ departure: '当地 UTC+08:00', arrival: '当地 UTC+09:00', duration: 170 });
    expect(tripMarkdown(changed)).toContain('01:55（当地 UTC+09:00） 东京羽田国际机场T3航站楼 · 计划飞行 170 分钟');
  });

  it('当天出发与落地以两端当地时钟核对接驳', () => {
    const { trip, now, selection } = zonedFlightFixture(false);
    const changed = buildTransportSelectionProposal(trip, selection, now);
    expect(changed.plan.days[0].items[1]).toMatchObject({ start: '09:10', end: '15:00', cost: 440 });
    expect(transportTimingChecks(changed, now)).toEqual([]);
  });

  it('到达地时区与行程日期不一致时显示缺口且阻止改选', () => {
    const { trip, now, selection } = zonedFlightFixture();
    expect(transportTimingChecks(trip, now)).toEqual([]);
    trip.plan.days[1].timeZone = 'Asia/Shanghai';
    expect(transportTimingChecks(trip, now)[0].message).toContain('当地时区与行程时钟尚未对齐');
    expect(() => buildTransportSelectionProposal(trip, selection, now)).toThrow(/当地日期、时区/);
  });

  it('缺少任一端偏移、证据矛盾或换算后倒序时不会得到已核时刻', () => {
    const { trip, now } = zonedFlightFixture();
    const option = trip.plan.bookings[0].options[0], service = option.transportService!;
    const row = trip.sources.find(source => source.id === service.sourceId)!;
    expect(transportTimetable(trip.sources, option, now)).toBeDefined();
    const quote = service.quote;
    for (const badRow of [quote.replace(' (UTC+09:00 Asia/Tokyo)', ''),
      quote.replace('UTC+09:00 Asia/Tokyo', 'UTC+08:00 Asia/Tokyo'),
      quote.replace('UTC+09:00 Asia/Tokyo', 'UTC+14:00')]) {
      row.content = service.quote = badRow;
      expect(transportTimetable(trip.sources, option, now)).toBeUndefined();
    }
    row.content = service.quote = quote;
    const conflicting = { ...row, id: 'contradictory-flight-zone', content: quote.replace('UTC+09:00 Asia/Tokyo', 'UTC+08:00') };
    trip.sources.push(conflicting);
    option.sourceIds.push(conflicting.id);
    expect(transportTimetable(trip.sources, option, now)).toMatchObject({ fresh: false, conflicted: true });
    expect(transportTimingChecks(trip, now)[0].message).toContain('当地时区不一致');
  });

  it('明确前一当地日期的时刻可计算飞行用时，夏令时切换日不猜时钟', () => {
    const { trip } = zonedFlightFixture();
    const service = trip.plan.bookings[0].options[0].transportService!;
    const departure = { ...service.departure, date: '2026-03-08', time: '01:55' };
    const arrival = { ...service.arrival, date: '2026-03-08', time: '13:15' };
    expect(flightClock({ departure, arrival, quote: '01:55 (UTC-08:00 America/Los_Angeles) → 13:15 (UTC-05:00 America/New_York)' })).toBe('unverified');
    const clocks = flightClock({ departure, arrival, quote: '01:55 (UTC-08:00 America/Los_Angeles) → 13:15 (UTC-04:00 America/New_York)' });
    expect(clocks).toMatchObject({ duration: 440 });
    expect(clocks && clocks !== 'unverified' && flightEndpointMatchesDay(clocks.arrival, arrival, false)).toBe(false);
    expect(flightClock({ departure: { ...departure, time: '00:15' }, arrival: { ...arrival, date: '2026-03-07', time: '17:00' },
      quote: '00:15 (UTC+09:00 Asia/Tokyo) → 17:00 (UTC-10:00 Pacific/Honolulu)' })).toMatchObject({ duration: 705 });
  });
});

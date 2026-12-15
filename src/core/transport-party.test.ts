import { describe, expect, it } from 'vitest';
import { bookingCostProjection } from './booking-ledger';
import { bookingLedgerForecasts, bookingPaymentKey, setBookingPayment } from './booking-payments';
import { bookingRows } from './booking-workbench';
import { prepareCompatibleTrip } from './compatible-backup';
import { tripMarkdown } from './export';
import { solveFirstPlanSchedule } from './first-plan-solver';
import { prepareTripWrite } from './planning-submission';
import { parseSavedTrip } from './storage';
import { attachChildTransportFares, transportPartyFixture } from './test-fixtures/transport-party';
import { flightChoiceFixture } from './test-fixtures/flight-choice';
import { assertTransportSelectionReview, buildTransportSelectionProposal } from './transport-schedule-solver';
import { transportPartyFare, verifyTransportService } from './transport-service';
import { tripBudgetOverview } from './trip-budget';

describe('交通按同行成人及适龄儿童出票计费', () => {
  it('同一班次成年人与儿童各按已查单价核算，改选后只替换一笔同行费用', () => {
    const { trip, now, selection } = transportPartyFixture();
    const base = prepareTripWrite(trip), booking = base.plan.bookings[0];
    expect(base.schemaVersion).toBe(7);
    expect(tripBudgetOverview(base)).toMatchObject({ amount: 285, unknownCosts: 0 });
    expect(base.plan.budget[0].items).toMatchObject([{ unitPrice: 255, quantity: 1, partyFare: [{ label: '成人票', unitPrice: 100, quantity: 2 },
      { label: '儿童票（6–13 岁）', unitPrice: 55, quantity: 1 }] }]);
    expect(bookingCostProjection(base, booking, booking.options[0]).amount).toBe(255);
    const proposal = buildTransportSelectionProposal(base, selection, now);
    expect(() => assertTransportSelectionReview(base, proposal, selection)).not.toThrow();
    expect(proposal.plan.budget[0].items).toMatchObject([{ unitPrice: 155, quantity: 1, partyFare: [{ unitPrice: 60, quantity: 2 }, { unitPrice: 35, quantity: 1 }] }]);
    expect(proposal.plan.days[0].items[1]).toMatchObject({ title: '乘G103列车', cost: 155 });
    expect(proposal.plan.days[0].items[2]).toEqual(base.plan.days[0].items[2]);
    expect(proposal.plan.budget[1]).toEqual(base.plan.budget[1]);
    expect(solveFirstPlanSchedule(base, now).plan.days[0].items[1].cost).toBe(155);
    const reopened = parseSavedTrip(JSON.parse(JSON.stringify(proposal)));
    expect(tripBudgetOverview(reopened)).toMatchObject({ amount: 185, unknownCosts: 0 });
    expect(tripMarkdown(reopened)).toContain('儿童票（6–13 岁）：¥35 × 1');
    const compatible = prepareCompatibleTrip(reopened);
    expect(compatible.trip.schemaVersion).toBe(2);
    expect(compatible.trip.plan.budget[0].items?.[0]).toMatchObject({ unitPrice: 155, quantity: 1 });
    expect(compatible.trip.plan.budget[0].items?.[0].partyFare).toBeUndefined();
    expect(compatible.trip.plan.bookings[0].options[1]).toMatchObject({ priceBasis: 'total', price: 155 });
  });

  it('分别给不同年龄段核价，生日边界与没有年龄时保留缺口', () => {
    const { trip, now } = transportPartyFixture();
    const [booking] = trip.plan.bookings, [option] = booking.options;
    const child = trip.sources.find(source => source.id === 'outbound-S0-child')!;
    child.content += `\n${child.content!.replace('年满6周岁且未满14周岁', '4至5周岁').replace('¥55', '¥25')}`;
    trip.draft.travelers = 4;
    trip.draft.childAges = [5, 8];
    expect(transportPartyFare(trip.draft, trip.sources, option, now)?.lines.map(({ unitPrice, quantity }) => [unitPrice, quantity])).toEqual([[100, 2], [25, 1], [55, 1]]);
    trip.draft.startDate = '2026-12-07';
    expect(transportPartyFare(trip.draft, trip.sources, option, now)).toBeUndefined();
    trip.draft.childAges = [7, 8];
    expect(transportPartyFare(trip.draft, trip.sources, option, now)?.amount).toBe(310);
    trip.draft.childAges = [null, 8];
    expect(transportPartyFare(trip.draft, trip.sources, option, now)).toBeUndefined();
    expect(tripBudgetOverview(prepareTripWrite(trip))).toMatchObject({ amount: 30, unknownCosts: 1 });
  });

  it('他班车、他日期、不同席别、无座限额或更近的冲突报价不能入账', () => {
    const { trip, now } = transportPartyFixture(), option = trip.plan.bookings[0].options[0];
    const child = trip.sources.find(source => source.id === 'outbound-S0-child')!;
    const quote = child.content!;
    for (const bad of [quote.replace('2026-12-08', '2026-12-09'), quote.replace('G101', 'G103'), quote.replace('二等座', '一等座'),
      quote.replace('每人 ¥55', '每人 ¥0（不占座，每位成人限带一名）'), `${quote}\n${quote.replace('¥55', '¥50')}`]) {
      child.content = bad;
      expect(transportPartyFare(trip.draft, trip.sources, option, now)).toBeUndefined();
    }
    child.content = quote;
    trip.sources.push({ ...child, id: 'latest', queriedAt: new Date(now + 1).toISOString(), content: '指定日期的儿童价尚未公布。' });
    expect(transportPartyFare(trip.draft, trip.sources, option, now + 1)).toBeUndefined();
    trip.sources.at(-1)!.content = quote.replace('¥55', '¥50');
    expect(transportPartyFare(trip.draft, trip.sources, option, now + 1)).toBeUndefined();
  });

  it('已记付款保留当时的全组金额，不按后来的年龄或新页面重算', () => {
    const { trip } = transportPartyFixture(), prepared = prepareTripWrite(trip), [row] = bookingRows(prepared);
    const key = bookingPaymentKey(row, trip.draft)!;
    const paid = setBookingPayment(prepared, key, 18000, null);
    paid.draft.childAges = [14];
    paid.sources = paid.sources.filter(source => !source.id.endsWith('-child'));
    const reopened = parseSavedTrip(paid);
    expect(bookingLedgerForecasts(reopened).get(key)).toBe(25500);
    expect(reopened.bookingPayments?.[0]).toMatchObject({ key, amountMinor: 18000 });
    expect(reopened.plan.budget[0].items?.[0].partyFare?.[1]).toMatchObject({ unitPrice: 55, quantity: 1 });
    expect(bookingRows(reopened)[0].amount).toBe(255);
  });

  it('航班儿童价同样须包含税费和燃油附加费', () => {
    const { trip, now } = flightChoiceFixture();
    Object.assign(trip.draft, { travelers: 2, childAges: [8], budget: 500 });
    attachChildTransportFares(trip, now, [190, 150]);
    const target = trip.plan.bookings[0].options[1];
    expect(verifyTransportService(trip, target, now)).toMatchObject({ amount: 370 });
    const quote = trip.sources.find(source => source.id === 'flight-1-child')!;
    quote.content = quote.content!.replace(' 已含税费和燃油附加费', '');
    expect(verifyTransportService(trip, target, now)).toHaveProperty('gap');
  });

  it.each(['coach', 'ferry'] as const)('%s 的儿童价也须对应原运营方、班次和席别', mode => {
    const { trip, now } = transportPartyFixture(), [booking] = trip.plan.bookings, [option] = booking.options;
    const service = option.transportService!, child = trip.sources.find(row => row.id === 'outbound-S0-child')!;
    const date = service.departure.date, from = mode === 'coach' ? '上海长途客运站' : '上海东平码头';
    const to = mode === 'coach' ? '南通客运站' : '南通海港码头';
    const fareClass = mode === 'coach' ? '普通座' : '标准舱', vehicle = mode === 'coach' ? '公路客运' : '客运轮渡';
    option.name = `CK-101 ${fareClass}`;
    Object.assign(service, { mode, fareClass, operator: '地区客运', serviceId: 'CK-101',
      departure: { ...service.departure, station: from }, arrival: { ...service.arrival, station: to } });
    const row = `${date} 地区客运 ${vehicle} 班次 CK-101 ${from} 09:15 → ${to} 10:25 ${fareClass}`;
    service.quote = option.evidence = trip.sources.find(source => source.id === service.sourceId)!.content = `${row} 每人 ¥100`;
    child.content = `${row} 6至13周岁 儿童优惠票 每人 ¥55`;
    expect(verifyTransportService(trip, option, now)).toMatchObject({ amount: 255 });
    child.content = child.content.replace('地区客运', '别的客运');
    expect(verifyTransportService(trip, option, now)).toHaveProperty('gap');
  });
});

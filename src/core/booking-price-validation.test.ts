import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import PriceBasisDetails from '../components/PriceBasisDetails';
import BookingFareDetails from '../components/BookingFareDetails';
import { verifyBookingEvidence } from './agent';
import { bookingRows } from './booking-workbench';
import { demoTrip } from './demo';
import { findProductPriceEvidence } from './product-price-evidence';
import { parseSavedTrip } from './storage';
import { bookingOptionSchema, type Source } from './types';
import { bookingFareConcerns } from './booking-fares';
import { tripBudgetOverview } from './trip-budget';
import { tripMarkdown } from './export';
import { prepareCompatibleTrip } from './compatible-backup';

const publicSource = (id: string, content: string): Source => ({
  id, content, title: '公开报价示例', kind: 'web', state: 'read', queriedAt: new Date().toISOString(),
  url: `https://example.com/${id}`, excerpt: '',
});

function ticketPlan(body: string, label: string, amount: number, priceType: 'page' | 'estimate' = 'page') {
  const trip = demoTrip(), booking = trip.plan.bookings.find(item => item.category === 'ticket')!;
  const option = bookingOptionSchema.parse({ name: label, selected: true, price: amount, priceType, priceBasis: 'person', sourceIds: ['S1'] });
  trip.plan.bookings = [booking];
  trip.plan.budget = [{ category: '门票', amount: amount * trip.draft.travelers, note: '', items: [{ label, unitPrice: amount, quantity: trip.draft.travelers }] }];
  Object.assign(trip.plan.days[0].items[0], { bookingId: booking.id, cost: amount * trip.draft.travelers });
  booking.options = [option];
  trip.sources = [publicSource('S1', body)];
  return { trip, booking, option };
}

it('F01 rejects a neighboring product amount and saves the directly bound price when it matches', () => {
  const { trip, booking, option } = ticketPlan('学生票需持证入场，成人票80元。\n学生票\n票价：￥45', '学生票', 80);
  option.evidence = '学生票需持证入场，成人票80元';
  option.detail = '请携带有效学生证。可按80元预留。';
  verifyBookingEvidence(trip.plan, trip.sources, new Set(trip.sources.map(source => source.url)));
  expect(option).toMatchObject({ price: null, priceType: 'unknown', priceIssue: 'product_mismatch', evidence: '', detail: '请携带有效学生证。' });
  expect(findProductPriceEvidence(trip.sources[0].content!, '学生票', 45)).toBe('学生票\n票价：￥45');
  const reopened = parseSavedTrip(JSON.parse(JSON.stringify(trip)));
  expect(bookingRows(reopened).find(row => row.booking?.id === booking.id)?.amount).toBeNull();
  expect(reopened.plan.days[0].items[0].cost).toBeNull();
  expect(reopened.plan.budget[0].items).toEqual([]);
  expect(reopened.checks).toContainEqual(expect.objectContaining({ code: 'booking_price_unbound' }));
});

it('isolates the table product column and distinguishes transport codes', () => {
  const source = '票种\t价格（人民币）\t备注\n成人票\t80\t与学生票共用入口\n学生票\t40\t限学生';
  expect(findProductPriceEvidence(source, '学生票', 80)).toBeUndefined();
  expect(findProductPriceEvidence(source, '学生票', 40)).toBe('学生票\t40\t限学生');
  expect(findProductPriceEvidence('G101 88元\nG10 58元', 'G10', 88)).toBeUndefined();
  expect(findProductPriceEvidence('G101 88元\nG10 58元', 'G10', 58)).toBe('G10 58元');
});

it('F02 excludes guessed RMB from booking and budget while keeping the original currency', () => {
  const { trip, booking, option } = ticketPlan('标准票\n\t优惠票\n\t豁免票\n\n每位票价(澳门币)\n\n80\n\n\t40\n\t免费', '标准票', 72, 'estimate');
  option.detail = '标准票原价80澳门币，按参考汇率折合72元。入场须核对实名资料。';
  option.priceText = '折合72元';
  option.priceOrigin = { amount: 80, currency: 'MOP', sourceId: 'S1', quote: '每位票价(澳门币) 80', rateToCny: 0.9, rateBase: 1, rateSourceId: 'S2', rateQuote: '1澳门币=0.9人民币', observedAt: trip.createdAt };
  const reopened = parseSavedTrip(trip);
  const reviewed = reopened.plan.bookings[0].options[0];
  expect(reviewed).toMatchObject({ price: null, priceType: 'unknown', priceIssue: 'currency_unverified', priceText: '', detail: '入场须核对实名资料。', priceOrigin: { amount: 80, currency: 'MOP' } });
  expect(reopened.plan.budget[0].amount).toBeNull();
  expect(bookingRows(reopened).find(row => row.booking?.id === booking.id)?.amount).toBeNull();
  expect(reopened.checks).toContainEqual(expect.objectContaining({ severity: 'warning', code: 'currency_conversion_missing' }));
  const markup = renderToStaticMarkup(createElement(PriceBasisDetails, { option: reviewed, sources: reopened.sources }));
  expect(markup).toContain('80 MOP');
  expect(markup).not.toMatch(/0\.9|72元|¥72/);

  trip.bookedIds = [booking.id];
  const recorded = parseSavedTrip(trip);
  expect(recorded.plan.bookings[0].options[0]).toMatchObject({ price: 72, priceIssue: 'currency_unverified' });
  expect(recorded.plan.budget[0].amount).toBe(144);
  expect(recorded.checks).toContainEqual(expect.objectContaining({ severity: 'warning', code: 'currency_conversion_booked' }));
});

it('binds an official original amount and an actual rate and retains the exact CNY conversion', () => {
  const { trip, option } = ticketPlan('标准票\n优惠票\n豁免票\n每位票价(澳门币)\n80\n40\n免费', '标准票', 73.6);
  trip.sources.push(publicSource('FX', '参考汇率 100.00 澳门币 = 92.00 人民币'));
  option.priceOrigin = { amount: 80, currency: 'MOP', sourceId: 'S1', quote: '每位票价(澳门币) 80', rateToCny: 0.92, rateBase: 100, rateSourceId: 'FX', rateQuote: '100.00 澳门币 = 92.00 人民币', observedAt: trip.createdAt };
  const reopened = parseSavedTrip(trip);
  expect(reopened.plan.bookings[0].options[0]).toMatchObject({ price: 73.6, priceType: 'estimate' });
  expect(reopened.plan.budget[0].amount).toBe(147.2);
  expect(reopened.checks.some(check => check.code?.startsWith('currency_'))).toBe(false);
});

it('does not accept an unstructured foreign currency as a yuan estimate', () => {
  const { trip, option } = ticketPlan('标准票 MOP$80', '标准票', 80, 'estimate');
  option.priceText = 'MOP$80';
  expect(parseSavedTrip(trip).plan.bookings[0].options[0]).toMatchObject({ price: null, priceIssue: 'currency_unverified' });
});

function datedTicket() {
  const value = ticketPlan('', '成人票', 80), { trip, booking, option } = value;
  const date = trip.plan.days[0].date;
  booking.title = '测试展览馆';
  trip.draft.budgetHardLimit = true;
  trip.draft.budget = 100;
  const head = '票种\t价格（人民币）\t使用日期\t场次\t单位';
  const row = (amount: number, time = '10:00', unit = '每人', day = date) => `成人票\t${amount}\t${day}\t${time}\t${unit}`;
  trip.sources[0].content = `${booking.title}\n${head}\n${row(80)}`;
  option.url = booking.url = trip.sources[0].url;
  return { ...value, row, head, date };
}

it('holds only disputed dated ticket fees in a proposed plan and restores both table rows after reopen', () => {
  const { trip, booking, option, row, head, date } = datedTicket();
  trip.sources.push(publicSource('S2', `${booking.title}\n${head}\n${row(95)}`));
  trip.plan.budget[0].items!.push({ label: '其他活动参考费', unitPrice: 30, quantity: 1 });
  verifyBookingEvidence(trip.plan, trip.sources, new Set(trip.sources.map(source => source.url)), trip.draft);
  expect(option).toMatchObject({ price: null, priceIssue: 'quote_conflict' });
  const saved = parseSavedTrip(trip), concern = bookingFareConcerns(saved, saved.plan.bookings[0], 0)[0];
  expect(saved.schemaVersion).toBe(6);
  expect(concern).toMatchObject({ date, session: '10:00', currency: 'CNY', basis: 'person', issue: 'conflict' });
  expect(concern.entries.map(entry => entry.observation.amount)).toEqual([80, 95]);
  expect(saved.plan.budget[0]).toMatchObject({ amount: null, incomplete: true, items: [{ label: '其他活动参考费', unitPrice: 30 }] });
  expect(saved.plan.days[0].items[0].cost).toBeNull();
  expect(tripBudgetOverview(saved)).toMatchObject({ amount: 30, unknownCosts: 1 });
  expect(tripMarkdown(saved)).toContain('95 CNY / 人');
  const html = renderToStaticMarkup(createElement(BookingFareDetails, { trip: saved, booking: saved.plan.bookings[0], index: 0, openSource: () => {} }));
  expect(html).toContain('¥80 / 人');
  expect(html).toContain('¥95 / 人');
  expect(html).toContain('读取于');
});

it('keeps the archived adopted fare and real payment intact while withholding budget certainty', () => {
  const { trip, booking, row, head } = datedTicket();
  const previous = parseSavedTrip(trip), original = structuredClone(previous.plan), adopted = original.budget[0].amount;
  previous.sources.push(publicSource('S2', `${booking.title}\n${head}\n${row(95)}`));
  previous.sources[0].queriedAt = new Date(Date.now() - 5 * 3600000).toISOString();
  const checked = parseSavedTrip(previous);
  expect(checked.plan).toEqual(original);
  expect(checked.plan.bookings[0].options[0].price).toBe(80);
  expect(tripBudgetOverview(checked)).toMatchObject({ amount: 0, unknownCosts: 1 });
  expect(checked.checks.some(check => check.code === 'budget_hard_limit_exceeded')).toBe(false);
  expect(checked.checks.some(check => check.code === 'budget_hard_limit_pending')).toBe(true);
  checked.bookedIds.push(booking.id);
  checked.bookingPayments = [{ key: 'locked-order', bookingId: booking.id, title: booking.title, amountMinor: 16000, category: 'ticket', recordedAt: trip.updatedAt }];
  const locked = parseSavedTrip(checked);
  expect(locked.plan.budget[0].amount).toBe(adopted);
  expect(locked.bookingPayments).toEqual(checked.bookingPayments);
  expect(locked.checks).toContainEqual(expect.objectContaining({ code: 'booking_price_conflict', scope: booking.id }));
});

it('withholds an old dated ticket across forecast, detail and export without dropping booked history or receipt data', () => {
  const { trip, booking, row } = datedTicket();
  const original = parseSavedTrip(trip);
  const moved = structuredClone(original);
  const link = moved.plan.days[0].items[0];
  moved.plan.days[1].items[0].bookingId = link.bookingId;
  delete link.bookingId;
  delete link.costId;
  link.cost = 0;
  const reopened = parseSavedTrip(moved);
  const saved = reopened.plan.bookings[0];
  expect(saved.options[0].price).toBe(80);
  expect(bookingFareConcerns(reopened, saved, 0)[0]).toMatchObject({ issue: 'other_date' });
  expect(bookingRows(reopened).find(item => item.booking?.id === booking.id)?.amount).toBeNull();
  expect(tripBudgetOverview(reopened)).toMatchObject({ amount: 0, unknownCosts: 1 });
  const exportText = tripMarkdown(reopened);
  expect(exportText).toContain('原票价未覆盖当前使用日期');
  expect(exportText).toContain('价格：未获取');
  expect(exportText).toContain(row(80));
  expect(prepareCompatibleTrip(reopened).trip.plan.bookings[0].options[0].price).toBeNull();
  verifyBookingEvidence(moved.plan, moved.sources, new Set(moved.sources.map(source => source.url)), moved.draft);
  expect(moved.plan.bookings[0].options[0]).toMatchObject({ price: null, priceIssue: 'quote_conflict', appliesTo: expect.stringContaining('未覆盖当前使用日期') });
  const reloadedDraft = parseSavedTrip(moved);
  expect(bookingFareConcerns(reloadedDraft, reloadedDraft.plan.bookings[0], 0)[0]).toMatchObject({ issue: 'other_date' });

  reopened.bookedIds.push(booking.id);
  reopened.bookingPayments = [{ key: 'ticket-paid', bookingId: booking.id, title: booking.title, amountMinor: 16000, category: 'ticket', recordedAt: trip.updatedAt }];
  const paid = parseSavedTrip(reopened);
  expect(paid.bookingPayments).toEqual(reopened.bookingPayments);
  expect(paid.plan.bookings[0].options[0].price).toBe(80);
  expect(bookingRows(paid).find(item => item.booking?.id === booking.id)?.amount).toBe(160);
});

it('selects the current dated evidence if early and current table rows have the same price', () => {
  const { trip, option, booking, row, head } = datedTicket();
  const next = trip.plan.days[1].date;
  trip.plan.days[0].items[0].bookingId = undefined;
  trip.plan.days[1].items[0].bookingId = booking.id;
  trip.sources[0].content += `\n${row(80, '10:00', '每人', next)}`;
  verifyBookingEvidence(trip.plan, trip.sources, new Set(trip.sources.map(source => source.url)), trip.draft);
  expect(option.price).toBe(80);
  expect(option.evidence).toBe(`${head}\n${row(80, '10:00', '每人', next)}`);
  expect(bookingFareConcerns(trip, booking, 0)).toEqual([]);
});

it('holds a prior utilization date even if the public price table has no session column', () => {
  const { trip, booking, option, date } = datedTicket();
  trip.sources[0].content = `${booking.title}\n票种\t价格（人民币）\t使用日期\t单位\n成人票\t80\t${date}\t每人`;
  trip.plan.days[0].items[0].bookingId = undefined;
  trip.plan.days[1].items[0].bookingId = booking.id;
  verifyBookingEvidence(trip.plan, trip.sources, new Set(trip.sources.map(source => source.url)), trip.draft);
  expect(option.price).toBeNull();
  expect(bookingFareConcerns(trip, booking, 0)[0]).toMatchObject({ issue: 'other_date', session: '场次未注明' });
});

it('separates booking identity, date, session, unit, audience and fresh replacement from a conflict', () => {
  const { trip, booking, row, head } = datedTicket();
  const previous = parseSavedTrip(trip), savedBooking = previous.plan.bookings[0];
  previous.sources.push(publicSource('different-venue', `其他展览馆\n${head}\n${row(100)}`),
    publicSource('other-date', `${booking.title}\n${head}\n${row(101, '10:00', '每人', trip.plan.days[1].date)}`),
    publicSource('other-time', `${booking.title}\n${head}\n${row(102, '11:00')}`),
    publicSource('bundle', `${booking.title}\n${head}\n${row(103, '10:00', '每套')}`),
    publicSource('student', `${booking.title}\n${head}\n${row(104).replace('成人票', '学生票')}`));
  expect(bookingFareConcerns(previous, savedBooking, 0)).toHaveLength(0);
  previous.sources[0].queriedAt = new Date(Date.now() - 1000).toISOString();
  previous.sources.push({ ...publicSource('same-page', `${booking.title}\n${head}\n${row(96)}`), url: `${savedBooking.url}?utm_medium=test` });
  const concerns = bookingFareConcerns(previous, savedBooking, 0);
  expect(concerns).toHaveLength(1);
  expect(concerns[0].issue).toBe('updated');
  expect(concerns[0].entries.map(entry => entry.status)).toEqual(['superseded', 'current']);
});

it('excludes an unmapped ticket subtotal from hard-budget conclusions while retaining review context', () => {
  const { trip, booking, row, head } = datedTicket();
  trip.plan.budget[0] = { category: '门票', amount: 160, note: '待拆分的旧分类小计' };
  trip.plan.budget.push({ category: '餐饮', amount: 22, note: '其他已知开销' });
  trip.sources.push(publicSource('S2', `${booking.title}\n${head}\n${row(95)}`));
  verifyBookingEvidence(trip.plan, trip.sources, new Set(trip.sources.map(source => source.url)), trip.draft);
  const pending = parseSavedTrip(trip);
  expect(pending.plan.budget[0].amount).toBe(160);
  expect(pending.plan.days[0].items[0].cost).toBeNull();
  expect(tripBudgetOverview(pending)).toMatchObject({ amount: 22, unknownCosts: 1 });
  expect(pending.checks).toEqual(expect.arrayContaining([
    expect.objectContaining({ code: 'booking_cost_ambiguous' }), expect.objectContaining({ code: 'budget_hard_limit_pending' }),
  ]));
});

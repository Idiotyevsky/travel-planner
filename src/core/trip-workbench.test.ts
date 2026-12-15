import { expect, it } from 'vitest';
import { demoTrip } from './demo';
import { tripWorkbench } from './trip-workbench';

it('将部分成果、明确冲突和方案就绪分开', () => {
  const trip = demoTrip();
  trip.kind = 'ai';
  trip.checks = [];
  expect(tripWorkbench(trip).state).toBe('可按方案准备');
  trip.checks = [{ severity: 'error', code: 'fixed_event_missing', message: '会议未安排' }];
  expect(tripWorkbench(trip)).toMatchObject({ state: '有冲突待决定', nextCheck: '会议未安排' });
  trip.checks = [{ severity: 'warning', message: '方案总览待完善：尚未整理' }];
  expect(tripWorkbench(trip)).toMatchObject({ state: '部分可用', preparedDays: 3 });
});

it('预算小计带待估算项，订购任务排除已记录预订', () => {
  const trip = demoTrip();
  trip.plan.budget = [{ category: '门票', note: '', amount: null, items: [{ label: '已知门票', unitPrice: 80, quantity: 2 }], unpricedItems: [{ label: '夜游', quantity: 1 }] }];
  trip.bookedIds = [trip.plan.bookings[0].id];
  const result = tripWorkbench(trip);
  expect(result).toMatchObject({ amount: 160, unknownCosts: 1, hasKnownAmount: true });
  expect(result.bookingTasks.some(booking => trip.bookedIds.includes(booking.id))).toBe(false);
});

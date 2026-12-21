import {it,expect} from 'vitest';
import {railConflicts,releaseConflictingRail} from './plan-consistency';
import {transportChoiceFixture} from './test-fixtures/transport-choice';
it('班次冲突时撤销错误绑定并保留原始备选',()=>{
  const {trip}=transportChoiceFixture();
  const booking=trip.plan.bookings.find(b=>b.category==='transport')!;
  const ride=trip.plan.days.flatMap(d=>d.items).find(i=>i.bookingId===booking.id)!;
  ride.title='乘G9999次高铁';
  expect(railConflicts(trip.plan,trip.draft).length).toBeGreaterThan(0);
  releaseConflictingRail(trip.plan,trip.draft);
  expect(ride.title).toContain('车次待选');
  expect(ride.bookingId).toBeUndefined();
  expect(booking.options.some(o=>o.selected)).toBe(false);
  expect(booking.options.length).toBeGreaterThan(0);
});

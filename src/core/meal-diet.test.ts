import { expect, it } from 'vitest';
import { demoTrip } from './demo';
import { dietRequirements, mealDietChecks } from './meal-diet';
import { parseSavedTrip } from './storage';
import type { Source } from './types';

function sample() {
  const trip = demoTrip();
  const day = trip.plan.days[0];
  const meal = day.items.find(item => item.category === 'meal')!;
  Object.assign(meal, { title: '招牌拌面', description: '用餐安排。', location: '湖边面馆', sourceIds: ['menu'] });
  const source: Source = { id: 'menu', title: '湖边面馆菜单', kind: 'web', state: 'read', url: 'https://example.com/menu', excerpt: '', content: '招牌拌面不含花生。', queriedAt: new Date().toISOString() };
  return { trip, day, meal, source };
}

it('uses explicit legacy restrictions without interpreting ordinary preferences as bans', () => {
  expect(dietRequirements({ diet: '清淡、喜欢素食、不过敏' })).toEqual([]);
  expect(dietRequirements({ diet: '对花生严重过敏、不吃辣' })).toEqual([{ kind: 'allergy', label: '花生' }, { kind: 'avoid', label: '辣' }]);
});

it('detects planned ingredients despite unrelated negation, and recomputes the stored finding', () => {
  const { trip, day, meal } = sample();
  trip.draft.dietRestrictions = { allergens: '花生' };
  meal.description = '推荐无酒精饮品搭配花生油拌面。';
  const reopened = parseSavedTrip(JSON.parse(JSON.stringify(trip)));
  const conflict = reopened.checks.find(check => check.code === 'diet_meal_conflict');
  expect(conflict).toMatchObject({ scope: `${day.date}:${meal.start}`, severity: 'error' });
  expect(conflict?.message).toContain('花生');
  const updated = reopened.plan.days[0].items.find(item => item.title === meal.title)!;
  updated.description = '需询问是否使用花生油。';
  expect(parseSavedTrip(reopened).checks.some(check => check.code === 'diet_meal_conflict')).toBe(false);
  expect(parseSavedTrip(reopened).checks.some(check => check.code === 'diet_meal_unverified')).toBe(true);
});

it('only clears explicit avoid rules when read evidence names the actual dish and venue', () => {
  const { trip, meal, source } = sample();
  trip.draft.dietRestrictions = { avoid: '花生' };
  const plan = { days: [{ ...trip.plan.days[0], items: [meal] }] };
  expect(mealDietChecks(plan, trip.draft, [source])).toEqual([]);
  expect(mealDietChecks(plan, trip.draft, [{ ...source, content: '隔壁餐厅的无花生拌面' }])[0].code).toBe('diet_meal_unverified');
  expect(mealDietChecks(plan, trip.draft, [{ ...source, content: '招牌拌面含花生油。' }])[0].code).toBe('diet_meal_conflict');
  expect(mealDietChecks(plan, trip.draft, [{ ...source, queriedAt: '2020-01-01T00:00:00.000Z' }])[0].code).toBe('diet_meal_unverified');
  trip.draft.dietRestrictions = { allergens: '花生' };
  expect(mealDietChecks(plan, trip.draft, [source])[0].code).toBe('diet_meal_unverified');
});

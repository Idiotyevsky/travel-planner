import { beforeEach, expect, it, vi } from 'vitest';
import { extractRequirements, generateTrip, resolveTripAdjustment } from './agent';
import { demoTrip } from './demo';
import { fixedCommitmentSuggestions, fixedEventChecks } from './fixed-events';
import { hotelAnchors } from './hotel-decision';
import { dayRouteStops } from './route-map';
import { routeInstruction } from './trip-route';
import { parseSavedTrip } from './storage';
import { draftErrors } from './validation';
import type { FixedCommitment, Settings } from './types';

const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('../platform/bridge', () => ({ request }));
const settings: Settings = { model: 'deepseek-flash', searchEnabled: false, hasKey: true, hasAmapKey: false };
const signal = () => new AbortController().signal;
const reply = (data: unknown) => ({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(data) } }] });
const commitments = (date: string): [Extract<FixedCommitment, { kind: 'event' }>, Extract<FixedCommitment, { kind: 'no_sightseeing' }>] => [
  { id: 'meeting', kind: 'event', date, title: '客户会议', city: '杭州', location: '浙江展览馆', startTime: '15:00', endTime: '17:00' },
  { id: 'no-tour', kind: 'no_sightseeing', date },
];

beforeEach(() => { request.mockReset(); });

it('independently checks confirmed activities and sightseeing restrictions when generated fields are omitted', async () => {
  const { draft, plan } = demoTrip();
  draft.fixedCommitments = commitments(draft.startDate);
  delete plan.fixedEvents;
  request.mockResolvedValue(reply(plan));
  const result = await generateTrip(draft, settings, signal(), () => {});
  expect(result.status).toBe('needs_review');
  expect(result.checks).toEqual(expect.arrayContaining([
    expect.objectContaining({ severity: 'error', code: 'fixed_event_missing', scope: 'meeting' }),
    expect.objectContaining({ severity: 'error', code: 'fixed_event_sightseeing', scope: 'no-tour' }),
  ]));
  expect(routeInstruction(draft)).toContain('用户已确认的固定要求');
  expect(parseSavedTrip(JSON.parse(JSON.stringify(result))).draft.fixedCommitments).toEqual(draft.fixedCommitments);
});

it('requires the actual activity with the exact time, name and location and anchors it on the map', () => {
  const trip = demoTrip(), { draft, plan } = trip;
  const [meeting, noTour] = commitments(draft.startDate);
  draft.fixedCommitments = [meeting, noTour];
  const day = plan.days[0];
  const event = { ...day.items[0], category: 'rest' as const, title: '参加客户会议', location: '杭州市浙江展览馆', start: '15:00', end: '17:00' };
  day.city = '杭州';
  day.items = [event];
  expect(fixedEventChecks(plan, draft)).toEqual([]);
  expect(hotelAnchors(trip)).toEqual(expect.arrayContaining([expect.objectContaining({ name: '浙江展览馆', city: '杭州' })]));
  expect(dayRouteStops(trip, 0).map(stop => stop.name)).toContain('杭州市浙江展览馆');
  day.items = [{ ...event, title: '休息', description: '之后可参加客户会议' }];
  expect(fixedEventChecks(plan, draft)).toEqual([expect.objectContaining({ code: 'fixed_event_missing' })]);
  day.items = [{ ...event, location: '浙江展览馆附近', end: '17:30' }];
  expect(fixedEventChecks(plan, draft)).toEqual([expect.objectContaining({ code: 'fixed_event_missing' })]);
  day.city = undefined;
  day.items = [{ ...event, location: '浙江展览馆' }];
  expect(fixedEventChecks(plan, draft)).toEqual([expect.objectContaining({ code: 'fixed_event_missing' })]);
  day.city = '无锡/杭州';
  expect(fixedEventChecks(plan, draft)).toEqual([expect.objectContaining({ code: 'fixed_event_missing' })]);
  day.items = [{ ...event, location: '杭州 · 浙江展览馆' }];
  expect(fixedEventChecks(plan, draft)).toEqual([]);
  day.items = [event, { ...event, category: 'rest', title: '参观西湖', start: '17:00', end: '18:00' }];
  expect(fixedEventChecks(plan, draft)).toEqual([expect.objectContaining({ code: 'fixed_event_sightseeing' })]);
});

it('keeps explicit text suggestions editable and unconfirmed, with no suggestions for ambiguous requests', () => {
  const { draft, plan } = demoTrip();
  draft.notes = `${draft.startDate} 15:00-17:00在浙江展览馆开会，当天不安排观光。`;
  const suggestions = fixedCommitmentSuggestions(draft);
  expect(suggestions.map(item => item.commitment)).toEqual([
    expect.objectContaining({ kind: 'event', date: draft.startDate, startTime: '15:00', endTime: '17:00', location: '浙江展览馆' }),
    expect.objectContaining({ kind: 'no_sightseeing', date: draft.startDate }),
  ]);
  expect(fixedEventChecks(plan, draft)).toEqual([]);
  draft.fixedCommitments = suggestions.map(item => item.commitment);
  expect(fixedCommitmentSuggestions(draft)).toEqual([]);
  draft.fixedCommitments = [];
  draft.notes = `如果有空，${draft.startDate} 15:00-17:00在浙江展览馆开会。`;
  expect(fixedCommitmentSuggestions(draft)).toEqual([]);
});

it('rejects a fixed time outside travel or overlapping another fixed activity before generation', () => {
  const { draft } = demoTrip();
  const [event] = commitments(draft.startDate);
  draft.fixedCommitments = [event, { ...event, id: 'overlap', title: '会面', startTime: '16:00', endTime: '18:00' }, { ...event, id: 'early', date: '2001-01-01' }];
  expect(draftErrors(draft)).toEqual(expect.arrayContaining([expect.stringContaining('固定时段重叠'), expect.stringContaining('不在旅行日期内')]));
});

it('requirement extraction and unrelated model-proposed edits preserve confirmed requirements', async () => {
  const previous = demoTrip();
  previous.draft.fixedCommitments = commitments(previous.draft.startDate);
  request.mockResolvedValueOnce(reply({ fixedCommitments: [], budget: 1900 }));
  const draft = await extractRequirements('预算调整到1900元', previous.draft, settings, signal());
  expect(draft.fixedCommitments).toEqual(previous.draft.fixedCommitments);
  request.mockResolvedValueOnce(reply({ operation: 'itinerary', instruction: '修改预算', acceptance: ['预算变更'], requirements: { fixedCommitments: [], budget: 1900 } }));
  const adjustment = await resolveTripAdjustment(previous, '修改预算', settings, signal());
  expect(adjustment.draft.fixedCommitments).toEqual(previous.draft.fixedCommitments);
});

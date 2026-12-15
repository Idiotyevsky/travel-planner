import { dateNumber } from './dates';
import { chooseTravelers } from './planner-input';
import type { DestinationProposal, TravelIntent } from './traveler-memory';
import type { TripDraft } from './types';

export function returnDate(start: string, days?: number) {
  const t = dateNumber(start);
  return days && Number.isFinite(t) ? new Date(t + (days - 1) * 86400000).toISOString().slice(0, 10) : '';
}

// Only concrete travel requirements may cross the boundary into a project.
export function prepareIntent(
  base: TripDraft,
  proposal: DestinationProposal,
  intent: TravelIntent = {},
  homeCity = '',
): TripDraft {
  const startDate = intent.startDate || base.startDate;
  const endDate = intent.endDate || returnDate(startDate, intent.days) || base.endDate;
  const draft =
    intent.travelers && intent.travelers !== base.travelers ? chooseTravelers(base, intent.travelers) : base;
  return {
    ...draft,
    origin: intent.origin || base.origin || homeCity,
    destination: proposal.city,
    startDate,
    endDate,
    budget: intent.budget ?? base.budget,
    budgetType: intent.budgetType ?? base.budgetType,
    pace: base.pace !== 'balanced' ? base.pace : proposal.suggestedPace || base.pace,
    transport: intent.transport || base.transport,
    interests: [...new Set([...base.interests, ...(proposal.suggestedInterests || [])])].slice(0, 20),
    notes: [
      ...new Set(
        [base.notes, intent.transport && '交通偏好：' + intent.transport, ...(intent.constraints || [])].filter(
          Boolean,
        ),
      ),
    ].join('\n'),
  };
}

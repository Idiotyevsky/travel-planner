import type { TripDraft } from './types';
import { resizeRoomAssignments } from './travel-party';
/** Fixed-size choices set the count; group descriptions retain valid larger groups. */
export function chooseCompanions(draft: TripDraft, companions: string): TripDraft {
  const count = companions === '独自旅行' ? 1 : companions === '两人同行' ? 2 : ['朋友结伴', '亲子出游', '带长辈'].includes(companions) ? Math.max(2, Number.isInteger(draft.travelers) ? draft.travelers : 2) : draft.travelers;
  return resizeRoomAssignments({ ...draft, companions, travelers: count, ...(companions === '独自旅行' ? { childAges: [] } : companions === '亲子出游' && draft.childAges?.length === 0 ? { childAges: undefined } : {}) });
}
export function chooseTravelers(draft: TripDraft, travelers: number): TripDraft {
  let companions = draft.companions;
  if (travelers === 1) companions = '独自旅行';
  else if (travelers >= 2 && ['独自旅行', '两人同行'].includes(companions)) companions = travelers === 2 ? '两人同行' : '朋友结伴';
  return resizeRoomAssignments({ ...draft, travelers, companions });
}

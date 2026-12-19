import type { HotelPageContext, HotelQuery, TripDraft } from './types';

type PartyDraft = Pick<TripDraft, 'travelers' | 'childAges' | 'companions' | 'roomCount' | 'roomAssignments'>;
type HotelParty = Pick<HotelQuery, 'adults' | 'rooms' | 'childAges' | 'partyUnconfirmed' | 'roomOccupancy'>;

export const hasChildren = (draft: Pick<PartyDraft, 'childAges' | 'companions'>) => !!draft.childAges?.length || draft.childAges === undefined && /亲子|带(?:着)?(?:儿童|孩子|小孩)/.test(draft.companions);

function agesKey(ages: readonly (number | null)[] = []) {
  return JSON.stringify([...ages].sort((a, b) => (a ?? -1) - (b ?? -1)));
}

const roomsFor = (draft: Pick<PartyDraft, 'travelers' | 'roomCount'>) => draft.roomCount ?? Math.ceil(draft.travelers / 2);

export function roomOccupancyKey(rooms?: HotelParty['roomOccupancy']) {
  return rooms ? JSON.stringify(rooms.map(room => JSON.stringify([room.adults, agesKey(room.childAges)])).sort()) : '';
}

function roomAssignmentsError(draft: Pick<PartyDraft, 'travelers' | 'roomCount' | 'childAges' | 'roomAssignments'>) {
  const assignments = draft.roomAssignments;
  if (!assignments) return;
  if (assignments.length !== roomsFor(draft)) return '分房记录的间数应与每晚房间数一致';
  const children = assignments.flatMap(room => room.children);
  const ages = draft.childAges || [];
  if (children.length !== ages.length || new Set(children).size !== ages.length || children.some(child => child < 0 || child >= ages.length)) return '请为每位儿童选择一间房';
  if (assignments.reduce((total, room) => total + room.adults, 0) !== draft.travelers - ages.length) return '各房间的成人数应与同行成人总数一致';
  if (assignments.some(room => room.adults + room.children.length === 0)) return '已分配的房间都需要有住客';
}

export function resizeRoomAssignments(draft: TripDraft): TripDraft {
  if (!draft.roomAssignments) return draft;
  const rooms = roomsFor(draft);
  if (rooms === 1) return { ...draft, roomAssignments: undefined };
  if (!Number.isInteger(rooms) || rooms < 2 || rooms > 30) return draft;
  return { ...draft, roomAssignments: Array.from({ length: rooms }, (_, index) => {
    const room = draft.roomAssignments![index];
    return room ? { ...room, children: room.children.filter(child => child < (draft.childAges?.length || 0)) } : { adults: 0, children: [] };
  }) };
}

export function hotelOccupancy(draft: PartyDraft): HotelParty {
  const ages = draft.childAges;
  const rooms = roomsFor(draft);
  const assignments = !roomAssignmentsError(draft) && draft.roomAssignments;
  return {
    adults: draft.travelers - (ages?.length ?? 0), rooms,
    ...(ages?.length ? { childAges: [...ages] } : {}),
    ...(assignments ? { roomOccupancy: assignments.map(room => ({ adults: room.adults, childAges: room.children.map(index => ages?.[index] ?? null) })) } : {}),
    ...((hasChildren(draft) && (!ages || ages.includes(null)) || draft.roomAssignments && !assignments) ? { partyUnconfirmed: true } : {}),
  };
}

export function occupancyMatches(first: HotelParty, second: HotelParty) {
  return first.adults === second.adults && first.rooms === second.rooms && first.partyUnconfirmed === second.partyUnconfirmed &&
    agesKey(first.childAges) === agesKey(second.childAges) && roomOccupancyKey(first.roomOccupancy) === roomOccupancyKey(second.roomOccupancy);
}

// Resolve a pair of yearless Ctrip controls from the date of observation in China.
// Never copy dates from request/URL. A missing weekday or conflicting control stays unverified.
export function observedStayDates(observed: HotelPageContext['observed'], queriedAt = new Date().toISOString()) {
  if (observed.checkIn || observed.checkOut) return observed;
  const time = Date.parse(queriedAt);
  if (!Number.isFinite(time)) return observed;
  const today = new Date(time + 8 * 3600000).toISOString().slice(0, 10);
  const year = Number(today.slice(0, 4));
  const parse = (label?: string) => {
    const m = label?.normalize('NFKC').trim().match(/^(\d{1,2})月(\d{1,2})日\s*\((?:周|星期)([日一二三四五六])\)$/);
    if (!m) return;
    for (const y of [year, year + 1]) {
      const date = new Date(Date.UTC(y, +m[1] - 1, +m[2]));
      const iso = date.toISOString().slice(0, 10);
      if (date.getUTCMonth() + 1 === +m[1] && date.getUTCDate() === +m[2] && iso >= today &&
          Date.parse(iso) - Date.parse(today) <= 380 * 86400000 && '日一二三四五六'[date.getUTCDay()] === m[3]) return iso;
    }
  };
  const checkIn = parse(observed.displayedCheckIn), checkOut = parse(observed.displayedCheckOut);
  return checkIn && checkOut && checkIn < checkOut && Date.parse(checkOut) - Date.parse(checkIn) <= 14 * 86400000
    ? { ...observed, checkIn, checkOut } : observed;
}

export function hotelSelectionMatches(request: HotelQuery, observed: HotelPageContext['observed']) {
  if (request.partyUnconfirmed || !(['checkIn', 'checkOut', 'adults', 'rooms'] as const).every(key => observed[key] === request[key])) return false;
  const ages = request.childAges || [];
  if (request.roomOccupancy) {
    const split = request.roomOccupancy;
    if (split.length !== request.rooms || split.some(room => room.adults + room.childAges.length === 0) ||
        split.reduce((total, room) => total + room.adults, 0) !== request.adults || agesKey(split.flatMap(room => room.childAges)) !== agesKey(ages) ||
        roomOccupancyKey(split) !== roomOccupancyKey(observed.roomOccupancy)) return false;
  }
  if (!ages.length) return !observed.children && !observed.childAges?.length;
  return (request.rooms === 1 || !!request.roomOccupancy) && observed.children === ages.length && ages.every(age => age !== null) && agesKey(observed.childAges) === agesKey(ages);
}

export function hotelPartyLabel(party: HotelParty, total = party.adults + (party.childAges?.length ?? 0)) {
  const ages = party.childAges;
  if (!ages?.length) return party.partyUnconfirmed ? `${total} 人，成人与儿童人数待补` : `${total} 人`;
  return `${party.adults} 位成人、${ages.length} 位儿童（${ages.map(age => age === null ? '年龄待填' : `${age} 岁`).join('、')}）`;
}

export function hotelRoomOccupancyLabel(party: Pick<HotelParty, 'roomOccupancy'>) {
  return party.roomOccupancy?.map((room, index) =>
    `第 ${index + 1} 间 ${room.adults} 位成人${room.childAges.length ? `、${room.childAges.length} 位儿童（${room.childAges.map(age => age === null ? '年龄待填' : `${age} 岁`).join('、')}）` : ''}`).join('，') || '';
}

export function draftPartyErrors(draft: Pick<PartyDraft, 'travelers' | 'childAges' | 'roomCount' | 'roomAssignments'>) {
  const ages = draft.childAges || [];
  if (ages.length && Number.isInteger(draft.travelers) && draft.travelers <= ages.length) return ['同行人数应包含至少一位成人'];
  const error = roomAssignmentsError(draft);
  return error ? [error] : [];
}

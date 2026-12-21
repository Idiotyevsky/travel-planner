import {activeClues} from './trip-research';
import { hotelContextMatches } from './hotel-quotes';
import { parseAllReadCtripRooms, parseReadCtripRoomPrice, type QuoteStay, type HotelRoomOffer } from './hotel-room-offers';
export { parseAllReadCtripRooms, parseReadCtripRoomPrice, type HotelRoomOffer };
import { hotelPreference } from './travel-preferences';
import { z } from 'zod';
import { desktop, request } from '../platform/bridge';
import { assistantBrowser, readCtripHotelViaAssistant } from './assistant-browser';
import { mergeEvidenceSources } from './evidence-sources';
import { factValidity } from './evidence-freshness';
import { completeHotelCandidatePool } from './hotel-candidate-pool';
import { hotelGroups, hotelPropertyName, type HotelCandidate } from './hotels';
import { hotelPublicBody } from './hotel-evidence';
import { reconcileStayNights } from './night-coverage';
import { segmentLodgingLedger, staySegmentKey, type StaySegment } from './lodging';
import { observedImages } from './media';
import { nightsBetween } from './dates';
import { extractSnippetNightlyPrice, rankDiscoveredHotels, type HotelRecallContext } from './research';
import { hotelOccupancy, hotelSelectionMatches, observedStayDates } from './travel-party';
import { hotelPageContextSchema, type SavedTrip, type Source } from './types';
import { safeUrl } from './validation';

function stayNights(seg?: StaySegment): number | null {
  if (!seg) return null;
  const n = nightsBetween(seg.checkIn, seg.checkOut);
  return n > 0 ? n : null;
}

export type WorkspaceHotelItem = {
  id: string;
  ctripId?: string;
  name: string;
  roomName: string;
  nightlyPrice: number | null;
  totalPrice: number | null;
  priceType: 'page' | 'estimate' | 'unknown';
  priceSourceLabel?: string;
  budgetFit?: 'fit' | 'over';
  url: string;
  rating?: string;
  yearTag?: string;
  freeCancel: boolean;
  breakfast: boolean;
  areaMatched: boolean;
  areaHint?: string;
  snippet?: string;
  selected: boolean;
  booked: boolean;
  /** Present when backed by an existing plan booking candidate */
  candidate?: HotelCandidate;
  sourceId?: string;
};

export type UserHotelSelectionInput = {
  segmentKey?: string;
  bookingId?: string;
  optionIndex?: number;
  name: string;
  roomName?: string;
  nightlyPrice?: number | null;
  url?: string;
  markBooked?: boolean;
};

const PLACEHOLDER_HOTEL_RE = /携程候选待选|待携程选定|待选定具体酒店|酒店待选|待定酒店|中档酒店（|一带酒店（/;

export function isPlaceholderHotelName(name: string): boolean {
  const trimmed = name.trim();
  if (!trimmed) return true;
  return PLACEHOLDER_HOTEL_RE.test(trimmed);
}

export function extractCtripHotelId(url?: string): string | undefined {
  if (!url) return undefined;
  const match = /(?:hoteldetail|hotels\/(?:dianping\/)?)\/(\d+)\.html/i.exec(url)
    || /hotels\.ctrip\.com\/hotels\/(\d+)\.html/i.exec(url);
  return match?.[1];
}

export function buildCtripSearchUrl(keyword: string, checkIn?: string, checkOut?: string): string {
  const params = new URLSearchParams();
  const cleanKeyword = keyword.trim();
  if (cleanKeyword) params.set('keyword', cleanKeyword);
  if (checkIn) params.set('checkin', checkIn);
  if (checkOut) params.set('checkout', checkOut);
  const query = params.toString();
  return query ? `https://hotels.ctrip.com/hotels/list?${query}` : 'https://hotels.ctrip.com/';
}

export function canonicalCtripHotelUrl(url?: string, fallbackKeyword?: string, checkIn?: string, checkOut?: string): string {
  const raw = safeUrl(url || '');
  const id = extractCtripHotelId(raw);
  // Desktop hotels.ctrip.com/hotels/<id>.html returns 404 for many homestays / mobile-only IDs
  // originally discovered under m.ctrip.com. Preserve verified desktop URLs with dates, and
  // route mobile-only or generic URLs to Ctrip's dated desktop search page (always HTTP 200).
  if (raw && /^https?:\/\/hotels\.ctrip\.com\/hotels\/(?:detail\/|\d+\.html)/i.test(raw) && id) {
    const dated = new URL(`https://hotels.ctrip.com/hotels/${id}.html`);
    if (checkIn) dated.searchParams.set('checkin', checkIn);
    if (checkOut) dated.searchParams.set('checkout', checkOut);
    return dated.toString();
  }
  if (fallbackKeyword && fallbackKeyword.trim()) {
    return buildCtripSearchUrl(fallbackKeyword, checkIn, checkOut);
  }
  if (raw) return raw;
  return 'https://hotels.ctrip.com/';
}

function normalizeNameKey(name: string): string {
  return name.replace(/[\s·•（）()【】\[\]「」\-—_]/g, '').toLowerCase();
}

function cleanSourceHotelName(source: Source): string {
  const raw = (source.title || '').trim();
  if (!raw) return '';
  let name = raw
    .replace(/^携程酒店[-—\s]*/u, '')
    .replace(/预订[-—].*$/u, '')
    .replace(/预订价格.*$/u, '')
    .replace(/价格[、,，].*$/u, '')
    .replace(/【携程.*?】/gu, '')
    .replace(/^#+\s*/u, '')
    .trim();
  if (!name || name.length < 2 || /搜索|榜单|攻略|推荐|哪里好|汇总/.test(name)) return '';
  // Reject non-hotel titles (e.g., scenic spots or train stations)
  if (!/(酒店|民宿|客栈|宾馆|寓|饭店|山庄|别院|花园|花间|漫心|亚朵|全季|如家|汉庭|桔子|维也纳|万豪|希尔顿|假日|华住|丽致|东苑|居|阁|舍|府|堂|里)/.test(name)) {
    return '';
  }
  return name;
}

function extractAreaTokens(text: string, city?: string): string[] {
  const cleaned = text.replace(city || '', '');
  const parts = cleaned
    .split(/[—\-–/、，,\s·|及与或周边一带附近片区区]+/)
    .map(part => part.trim())
    .filter(part => part.length >= 2 && !/^(酒店|住宿|古城|市区|中心|地铁|附近|一带|周边)$/.test(part));
  return [...new Set(parts)];
}

function matchesStay(source: Source, trip: SavedTrip, segment?: StaySegment) {
  const propertyId = extractCtripHotelId(source.url);
  return !!propertyId && hotelContextMatches(source, {
    propertyId,
    checkIn: segment?.checkIn || trip.draft.startDate,
    checkOut: segment?.checkOut || trip.draft.endDate,
    ...hotelOccupancy(trip.draft),
  });
}

function parseSourceMetadata(source: Source, stay: QuoteStay, matched: boolean) {
  const body = source.state === 'read' && source.content ? hotelPublicBody(source) : '';
  const text = `${source.excerpt || ''} ${body}`.replace(/\s+/g, ' ');
  const ratingMatch = /(?:超棒|很好|棒|评分)?\s*([345]\.\d)\s*(?:\/\s*5|分|\s+(?:大床|双床|含早|免费|条))/.exec(text);
  const yearMatch = /(20[12]\d年(?:开业|装修))/.exec(text);
  const quoteMatch = /[“"]([^”"]{6,36})[”"]/.exec(text);
  const roomMatch = /([^\s·•]{2,18}(?:大床房|双床房|双人房|套房|家庭房|景观房|江河景房|影音房|高级房|标准房|豪华房))/.exec(text);
  let freeCancel = !body && /免费取消/.test(text) && !/不可免费取消|不支持免费取消/.test(text);
  let breakfast = !body && /含早餐|自助早餐|双早/.test(text) && !/不含早/.test(text);

  let nightlyPrice: number | null = null;
  let priceType: 'page' | 'estimate' | 'unknown' = 'unknown';
  let priceSourceLabel: string | undefined;
  let roomName = roomMatch?.[1] || '标准大床 / 双床房';

  if (body) {
    const readOffer = parseAllReadCtripRooms(body, stay)[0];
    if (readOffer) {
      nightlyPrice = readOffer.price;
      roomName = readOffer.name;
      freeCancel = Boolean(readOffer.freeCancel);
      breakfast = Boolean(readOffer.breakfast && !/无早|不含/.test(readOffer.breakfast));
      if (matched) {
        priceType = 'page';
        priceSourceLabel = '携程页面价';
      } else {
        priceType = 'estimate';
        priceSourceLabel = '页面参考';
      }
    }
  }

  if (nightlyPrice == null && !body && source.state === 'discovered' && !/售罄|售完|订完|满房|无房|总价|合计|总计/.test(text)) {
    const snippetPrice = extractSnippetNightlyPrice(`${source.title || ''} ${source.excerpt || ''}`);
    if (snippetPrice != null) {
      nightlyPrice = snippetPrice;
      priceType = 'estimate';
      priceSourceLabel = '摘要参考';
    }
  }

  return {
    rating: ratingMatch ? `${ratingMatch[1]} 分` : undefined,
    yearTag: yearMatch?.[1],
    snippet: quoteMatch?.[1],
    roomName,
    nightlyPrice,
    priceType,
    priceSourceLabel,
    freeCancel,
    breakfast,
  };
}

export function discoverWorkspaceHotels(trip: SavedTrip, segmentKey?: string): WorkspaceHotelItem[] {
  const segments = trip.plan.stay.segments || [];
  const activeSegment = (segmentKey ? segments.find(seg => staySegmentKey(seg) === segmentKey) : segments[0]) || segments[0];
  const nights = Math.max(1, stayNights(activeSegment) ?? trip.plan.stay.nights ?? Math.max(1, trip.plan.days.length - 1));
  const rooms = Math.max(1, trip.draft.roomCount ?? Math.ceil(trip.draft.travelers / 2));
  const targetCity = activeSegment?.city || trip.draft.destination;
  const areaTokens = extractAreaTokens(trip.plan.stay.area || '', targetCity);
  const lodgingCap = trip.plan.budgetStrategy?.allocations.find(item => item.category === 'lodging')?.target;
  const targetNightly =
    trip.draft.hotelNightlyBudget ??
    trip.plan.stay.nightlyBudget ??
    (lodgingCap && nights * rooms > 0 ? Math.round(lodgingCap / (nights * rooms)) : null);
  const wantsTransitHub = /机场|动车站|高铁站|火车站/.test(`${trip.plan.stay.area || ''} ${trip.draft.notes || ''}`);

  const computeFit = (price: number | null): 'fit' | 'over' | undefined => {
    if (price == null || !targetNightly || targetNightly <= 0) return undefined;
    return price <= targetNightly ? 'fit' : 'over';
  };

  const itemsByKey = new Map<string, WorkspaceHotelItem>();
  const idToKey = new Map<string, string>();

  const priceRank = (t: WorkspaceHotelItem['priceType']) => (t === 'page' ? 2 : t === 'estimate' ? 1 : 0);

  const registerItem = (item: WorkspaceHotelItem) => {
    const nameKey = normalizeNameKey(item.name);
    const existingKey = (item.ctripId && idToKey.get(item.ctripId)) || (itemsByKey.has(nameKey) ? nameKey : undefined);
    if (existingKey) {
      const prev = itemsByKey.get(existingKey)!;
      const takeIncomingPrice =
        item.nightlyPrice != null &&
        !prev.booked && (!prev.selected || (item.priceType === 'page' && item.nightlyPrice === prev.nightlyPrice && item.roomName === prev.roomName)) &&
        (prev.nightlyPrice == null || priceRank(item.priceType) > priceRank(prev.priceType) ||
          (item.priceType === 'page' && !prev.sourceId));
      const nextNightly = takeIncomingPrice ? item.nightlyPrice : prev.nightlyPrice;
      const nextTotal = takeIncomingPrice
        ? item.totalPrice ?? (item.nightlyPrice != null ? item.nightlyPrice * nights * rooms : null)
        : prev.totalPrice;
      const nextRoom =
        takeIncomingPrice && item.roomName && item.roomName !== '标准大床 / 双床房'
          ? item.roomName
          : prev.roomName && !/^(?:大床房|双床房|标准房型|标准大床 \/ 双床房)$/.test(prev.roomName)
            ? prev.roomName
            : item.roomName || prev.roomName;
      itemsByKey.set(existingKey, {
        ...prev,
        ctripId: prev.ctripId || item.ctripId,
        roomName: nextRoom,
        nightlyPrice: nextNightly,
        totalPrice: nextTotal,
        priceType: takeIncomingPrice ? item.priceType : prev.priceType,
        priceSourceLabel: takeIncomingPrice ? item.priceSourceLabel : prev.priceSourceLabel || item.priceSourceLabel,
        budgetFit: computeFit(nextNightly),
        rating: prev.rating || item.rating,
        yearTag: prev.yearTag || item.yearTag,
        freeCancel: takeIncomingPrice ? item.freeCancel : prev.freeCancel,
        breakfast: takeIncomingPrice ? item.breakfast : prev.breakfast,
        sourceId: takeIncomingPrice ? item.sourceId : prev.sourceId,
        snippet: takeIncomingPrice ? item.snippet : prev.snippet,
        areaMatched: prev.areaMatched || item.areaMatched,
        url: prev.url !== 'https://hotels.ctrip.com/' ? prev.url : item.url,
        selected: prev.selected || item.selected,
        booked: prev.booked || item.booked,
        candidate: prev.candidate || item.candidate,
      });
      if (item.ctripId) idToKey.set(item.ctripId, existingKey);
      return;
    }
    itemsByKey.set(nameKey, { ...item, budgetFit: computeFit(item.nightlyPrice) });
    if (item.ctripId) idToKey.set(item.ctripId, nameKey);
  };

  const checkIn = activeSegment?.checkIn || trip.draft.startDate;
  const checkOut = activeSegment?.checkOut || trip.draft.endDate;
  const verifiedDesktopIds = new Set(
    (trip.sources || [])
      .filter(s => s.state === 'read' && /^https?:\/\/hotels\.ctrip\.com\/hotels\//i.test(s.url || ''))
      .map(s => extractCtripHotelId(s.url))
      .filter((id): id is string => Boolean(id)),
  );
  const safeHotelUrl = (hotelName: string, ctripId?: string): string => {
    if (ctripId && verifiedDesktopIds.has(ctripId)) {
      return canonicalCtripHotelUrl(`https://hotels.ctrip.com/hotels/${ctripId}.html`, hotelName, checkIn, checkOut);
    }
    return buildCtripSearchUrl(hotelName, checkIn, checkOut);
  };

  // 1. Concrete hotels already in plan.bookings
  const groups = hotelGroups(trip, activeSegment ? staySegmentKey(activeSegment) : undefined);
  for (const group of groups) {
    const chosen = group.candidates.find(c => c.selected) || group.candidates[0];
    if (!chosen) continue;
    const name = hotelPropertyName(chosen);
    if (isPlaceholderHotelName(name)) continue;
    const ctripId = extractCtripHotelId(chosen.option.url || chosen.booking.url);
    const url = safeHotelUrl(name, ctripId);
    const areaText = `${name} ${chosen.option.comparison?.area || ''} ${chosen.option.detail || ''}`;
    const areaMatched = areaTokens.some(token => areaText.includes(token));
    const booked = trip.bookedIds.includes(chosen.booking.id);
    const nightlyPrice = chosen.option.price != null && chosen.option.priceBasis === 'room_night'
      ? chosen.option.price
      : chosen.total != null
        ? Math.round(chosen.total / (nights * rooms))
        : chosen.option.price;
    const totalPrice = chosen.total ?? (nightlyPrice != null ? nightlyPrice * nights * rooms : null);
    registerItem({
      id: chosen.key,
      ctripId,
      name,
      roomName: chosen.option.name || '标准房型',
      nightlyPrice,
      totalPrice,
      priceType: nightlyPrice == null ? 'unknown' : 'estimate',
      url,
      freeCancel: /免费取消/.test(chosen.option.cancellation || ''),
      breakfast: chosen.option.comparison?.breakfast === 'included',
      areaMatched,
      areaHint: chosen.option.comparison?.area || undefined,
      snippet: chosen.option.detail || chosen.option.comparison?.commute || undefined,
      selected: Boolean(chosen.selected),
      booked,
      candidate: chosen,
    });
  }

  // 2. Real hotels discovered in trip.sources (Ctrip hotel detail / dianping pages)
  const seenReads = new Set<string>();
  const recentSources = [...(trip.sources ?? [])].sort((a,b) =>
    Number(matchesStay(b, trip, activeSegment)) - Number(matchesStay(a, trip, activeSegment))
    || Number(b.state === 'read') - Number(a.state === 'read')
    || b.queriedAt.localeCompare(a.queriedAt));
  for (const source of recentSources) {
    const url = source.url || '';
    const ctripId = extractCtripHotelId(url);
    if (!ctripId) continue;
    const name = cleanSourceHotelName(source);
    if (!name || isPlaceholderHotelName(name)) continue;
    // Keep hotels belonging to the target city (when city is specified)
    const haystack = `${name} ${source.title || ''} ${source.excerpt || ''}`;
    if (targetCity && targetCity.length >= 2 && !haystack.includes(targetCity) && !areaTokens.some(t => haystack.includes(t))) {
      continue;
    }
    if (seenReads.has(ctripId)) continue;
    if (source.state === 'read' && source.content) seenReads.add(ctripId);
    const meta = parseSourceMetadata(source, { nights, rooms }, matchesStay(source, trip, activeSegment));
    const areaMatched = areaTokens.some(token => haystack.includes(token));
    registerItem({
      id: `source-${ctripId}`,
      ctripId,
      name,
      roomName: meta.roomName,
      nightlyPrice: meta.nightlyPrice,
      totalPrice: meta.nightlyPrice != null ? meta.nightlyPrice * nights * rooms : null,
      priceType: meta.priceType,
      priceSourceLabel: meta.priceSourceLabel,
      url: safeHotelUrl(name, ctripId),
      rating: meta.rating,
      yearTag: meta.yearTag,
      freeCancel: meta.freeCancel,
      breakfast: meta.breakfast,
      areaMatched,
      snippet: meta.snippet,
      selected: false,
      booked: false,
      sourceId: source.id,
    });
  }

  return [...itemsByKey.values()].sort((a, b) => {
    if (a.selected !== b.selected) return a.selected ? -1 : 1;
    const aDistant = !wantsTransitHub && !a.areaMatched && /机场|航站楼|动车站|高铁站|火车站/.test(a.name) ? 1 : 0;
    const bDistant = !wantsTransitHub && !b.areaMatched && /机场|航站楼|动车站|高铁站|火车站/.test(b.name) ? 1 : 0;

    const aFit = a.budgetFit === 'fit' ? 2 : a.budgetFit === 'over' ? 0 : 1;
    const bFit = b.budgetFit === 'fit' ? 2 : b.budgetFit === 'over' ? 0 : 1;
    if (aFit !== bFit) return bFit - aFit;
    if (aDistant !== bDistant) return aDistant - bDistant;
    if (aFit === 0 && a.nightlyPrice !== b.nightlyPrice) return (a.nightlyPrice ?? Infinity) - (b.nightlyPrice ?? Infinity);
    if (a.areaMatched !== b.areaMatched) return a.areaMatched ? -1 : 1;
    const aPriceScore = priceRank(a.priceType);
    const bPriceScore = priceRank(b.priceType);
    if (aPriceScore !== bPriceScore) return bPriceScore - aPriceScore;
    const aRating = parseFloat(a.rating || '0');
    const bRating = parseFloat(b.rating || '0');
    if (aRating !== bRating) return bRating - aRating;
    return a.name.localeCompare(b.name, 'zh-CN');
  });
}

/**
 * Quietly fill reference average nightly prices via Amap POI (`extensions: 'all'`)
 * for workspace hotels whose Ctrip search snippets lacked a price.
 */
export async function fetchAmapHotelRefPrices(
  city: string,
  hotelNames: string[],
  signal: AbortSignal,
): Promise<Record<string, number>> {
  const result: Record<string, number> = {};
  if (!city.trim() || !hotelNames.length) return result;
  const targets = hotelNames.slice(0, 8);
  const batchSize = 3;
  for (let i = 0; i < targets.length; i += batchSize) {
    signal.throwIfAborted();
    const batch = targets.slice(i, i + batchSize);
    await Promise.all(
      batch.map(async name => {
        if (signal.aborted) return;
        try {
          const raw = await request('amap_poi', { keywords: name, city, extensions: 'all' }, signal);
          const parsed = z.object({
            pois: z.array(z.object({
              biz_ext: z.object({
                cost: z.union([z.string(), z.array(z.unknown())]).optional(),
              }).optional(),
            })).optional(),
          }).safeParse(raw);
          const costStr = parsed.success && typeof parsed.data.pois?.[0]?.biz_ext?.cost === 'string'
            ? parsed.data.pois[0].biz_ext.cost.trim()
            : '';
          const cost = Math.round(Number(costStr));
          if (Number.isFinite(cost) && cost >= 50 && cost <= 6000) {
            result[name] = cost;
          }
        } catch {
          // Non-fatal fallback
        }
      }),
    );
  }
  return result;
}

export function applyUserHotelSelection(trip: SavedTrip, input: UserHotelSelectionInput): SavedTrip {
  const name = input.name.trim();
  if (!name) throw new Error('请输入酒店名称');
  const roomName = (input.roomName || '').trim() || '标准大床 / 双床房';
  const nightly = input.nightlyPrice != null && Number.isFinite(input.nightlyPrice) && input.nightlyPrice > 0
    ? Math.round(input.nightlyPrice)
    : null;
  const next = structuredClone(trip);
  const segments = next.plan.stay.segments || [];
  const activeSegment = (input.segmentKey ? segments.find(seg => staySegmentKey(seg) === input.segmentKey) : segments[0]) || segments[0];
  const nights = Math.max(1, stayNights(activeSegment) ?? next.plan.stay.nights ?? Math.max(1, next.plan.days.length - 1));
  const rooms = Math.max(1, next.draft.roomCount ?? Math.ceil(next.draft.travelers / 2));
  const checkIn = activeSegment?.checkIn || next.draft.startDate;
  const checkOut = activeSegment?.checkOut || next.draft.endDate;
  const url = canonicalCtripHotelUrl(input.url, name, checkIn, checkOut);

  // Deselect all current hotel options in the active segment (or entire trip if single segment)
  const hotelBookings = next.plan.bookings.filter(b => b.category === 'hotel');
  const segmentBookingIds = new Set(
    activeSegment?.bookingId
      ? [activeSegment.bookingId]
      : hotelBookings.map(b => b.id),
  );

  let targetBooking = input.bookingId
    ? next.plan.bookings.find(b => b.id === input.bookingId && b.category === 'hotel')
    : hotelBookings.find(b => normalizeNameKey(b.title) === normalizeNameKey(name));

  // If no matching real booking exists, reuse an existing placeholder booking in this segment
  if (!targetBooking) {
    targetBooking = hotelBookings.find(b =>
      (segments.length <= 1 || segmentBookingIds.has(b.id)) && isPlaceholderHotelName(b.title),
    );
  }

  for (const booking of hotelBookings) {
    if (segments.length <= 1 || segmentBookingIds.has(booking.id) || booking === targetBooking) {
      booking.options.forEach(opt => { opt.selected = false; });
    }
  }

  let chosenOptionIndex = 0;
  let resolvedBooking: SavedTrip['plan']['bookings'][number];

  if (targetBooking) {
    resolvedBooking = targetBooking;
    const wasPlaceholder = isPlaceholderHotelName(resolvedBooking.title);
    if (wasPlaceholder || normalizeNameKey(resolvedBooking.title) !== normalizeNameKey(name)) {
      resolvedBooking.title = name;
    }
    resolvedBooking.channel = '携程';
    if (url !== 'https://hotels.ctrip.com/') resolvedBooking.url = url;
    const idx = input.optionIndex != null && resolvedBooking.options[input.optionIndex] ? input.optionIndex : 0;
    if (resolvedBooking.options[idx]) {
      const opt = resolvedBooking.options[idx];
      opt.name = roomName;
      if (wasPlaceholder || /未能读取|未知|待核/.test(opt.detail || '')) {
        opt.detail = activeSegment ? `${activeSegment.checkIn} 至 ${activeSegment.checkOut} · ${nights} 晚` : `${nights} 晚`;
      }
      if (nightly !== null) {
        opt.price = nightly;
        opt.priceText = `¥${nightly}/晚`;
        opt.priceType = 'estimate';
        opt.priceBasis = 'room_night';
        delete opt.priceScope;
        delete opt.priceIssue;
        opt.appliesTo = `用户登记参考 · ${rooms} 间 × ${nights} 晚`;
      }
      if (url !== 'https://hotels.ctrip.com/') opt.url = url;
      opt.selected = true;
      chosenOptionIndex = idx;
    } else {
      resolvedBooking.options.push({
        name: roomName,
        price: nightly,
        priceText: nightly !== null ? `¥${nightly}/晚` : '',
        priceType: nightly !== null ? 'estimate' : 'unknown',
        priceBasis: 'room_night',
        detail: activeSegment ? `${activeSegment.checkIn} 至 ${activeSegment.checkOut} · ${nights} 晚` : `${nights} 晚`,
        url,
        cancellation: '以预订页面为准',
        conditions: '入住时需携带有效身份证件',
        appliesTo: nightly !== null ? `用户登记参考 · ${rooms} 间 × ${nights} 晚` : `${rooms} 间 × ${nights} 晚`,
        evidence: '',
        sourceIds: [],
        selected: true,
      });
      chosenOptionIndex = resolvedBooking.options.length - 1;
    }
  } else {
    const newId = `H-user-${Date.now().toString(36)}`;
    resolvedBooking = {
      id: newId,
      title: name,
      category: 'hotel',
      priority: 'high',
      when: '建议尽早锁定房源',
      channel: '携程',
      strategy: '核对入住日期、含早与免费取消政策后预订。',
      url,
      alternative: '',
      sourceIds: [],
      options: [{
        name: roomName,
        price: nightly,
        priceText: nightly !== null ? `¥${nightly}/晚` : '',
        priceType: nightly !== null ? 'estimate' : 'unknown',
        priceBasis: 'room_night',
        detail: activeSegment ? `${activeSegment.checkIn} 至 ${activeSegment.checkOut} · ${nights} 晚` : `${nights} 晚`,
        url,
        cancellation: '以预订页面为准',
        conditions: '入住时需携带有效身份证件',
        appliesTo: nightly !== null ? `用户登记参考 · ${rooms} 间 × ${nights} 晚` : `${rooms} 间 × ${nights} 晚`,
        evidence: '',
        sourceIds: [],
        selected: true,
      }],
    };
    next.plan.bookings.unshift(resolvedBooking);
    chosenOptionIndex = 0;
  }

  // Sync stay segments
  if (next.plan.stay.segments?.length) {
    const segIdx = activeSegment
      ? next.plan.stay.segments.findIndex(s => staySegmentKey(s) === staySegmentKey(activeSegment))
      : 0;
    const idx = segIdx >= 0 ? segIdx : 0;
    next.plan.stay.segments[idx] = {
      ...next.plan.stay.segments[idx],
      selectionPending: undefined,
      bookingId: resolvedBooking.id,
      optionIndex: chosenOptionIndex,
    };
  }

  // Sync lodging budget if user provided a nightly price
  if (nightly !== null) {
    const stayTotal = nightly * rooms * nights;
    const lodgingRow = next.plan.budget.find(row => /住宿|酒店|lodging/i.test(row.category));
    if (lodgingRow) {
      lodgingRow.amount = stayTotal;
      lodgingRow.note = `${name} · ${roomName}（¥${nightly}/间/晚 × ${rooms}间 × ${nights}晚）`;
      lodgingRow.items = [{
        label: `${name} · ${roomName}`,
        unitPrice: nightly,
        quantity: rooms * nights,
        priceType: 'reference',
        basis: '用户选定登记',
      }];
      lodgingRow.unpricedItems = [];
      lodgingRow.incomplete = false;
    } else {
      next.plan.budget.push({
        category: '住宿',
        amount: stayTotal,
        note: `${name} · ${roomName}（¥${nightly}/间/晚 × ${rooms}间 × ${nights}晚）`,
        items: [{
          label: `${name} · ${roomName}`,
          unitPrice: nightly,
          quantity: rooms * nights,
          priceType: 'reference',
          basis: '用户选定登记',
        }],
      });
    }
  }

  if (activeSegment) {
    reconcileStayNights(next.plan, next.draft);
    for (const night of next.plan.nightAssignments ?? []) {
      if (night.kind === 'hotel' && night.date >= checkIn && night.date < checkOut) {
        night.bookingId = resolvedBooking.id;
        night.city = activeSegment.city;
      }
    }
    const ledger = segmentLodgingLedger(next.plan, next.draft);
    const row = next.plan.budget.find(row => /住宿|酒店|lodging/i.test(row.category));
    if (row && segments.length > 1) {
      const { knownAmount, ...charges } = ledger;
      Object.assign(row, charges, { note: '分段住宿 · 已估部分 ¥' + knownAmount });
    }
  }

  // Sync booked state if requested
  if (input.markBooked === true && !next.bookedIds.includes(resolvedBooking.id)) {
    next.bookedIds = [...next.bookedIds, resolvedBooking.id];
  } else if (input.markBooked === false && next.bookedIds.includes(resolvedBooking.id)) {
    next.bookedIds = next.bookedIds.filter(id => id !== resolvedBooking.id);
  }

  next.updatedAt = new Date().toISOString();
  return next;
}


export type HotelSearchProgress = {
  stage: 'recall' | 'verify' | 'done';
  message: string;
  recalledCount?: number;
  verifiedCount?: number;
  totalToVerify?: number;
};

/**
 * Dedicated 2-stage smart hotel search without touching itinerary days, trains, or tickets:
 * Stage 1: Recall nearby Ctrip hotels around the trip's stay area & nightly budget, rank locally
 *          (area match, distant-hub penalty, reference price fit, rating).
 * Stage 2: Open Top 4–5 shortlisted hotels in the user's logged-in Ctrip WebView with exact
 *          target check-in/check-out/adult/room params to capture real room types & prices.
 */
export async function searchHotelsForTrip(
  trip: SavedTrip,
  options: {
    segmentKey?: string;
    targetCount?: number;
    signal: AbortSignal;
    onProgress?: (progress: HotelSearchProgress) => void;
  },
): Promise<{
  sources: Source[];
  recalled: number;
  verified: number;
  pricedCount: number;
}> {
  const { segmentKey, onProgress } = options;
  let signal = options.signal;
  let owner: AbortSignal | undefined;
  const targetCount = Math.max(2, Math.min(6, options.targetCount ?? 4));
  const segments = trip.plan.stay.segments || [];
  const activeSegment =
    (segmentKey ? segments.find(seg => staySegmentKey(seg) === segmentKey) : segments[0]) || segments[0];
  const nights = Math.max(1, stayNights(activeSegment) ?? trip.plan.stay.nights ?? Math.max(1, trip.plan.days.length - 1));
  const rooms = Math.max(1, trip.draft.roomCount ?? Math.ceil(trip.draft.travelers / 2));
  const adults = Math.max(1, trip.draft.travelers - (trip.draft.childAges?.length || 0));
  const city = (activeSegment?.city || trip.draft.destination || '').trim();
  const checkIn = activeSegment?.checkIn || trip.draft.startDate;
  const checkOut = activeSegment?.checkOut || trip.draft.endDate;
  const stayArea = (trip.plan.stay.area || '').trim();
  const lodgingCap = trip.plan.budgetStrategy?.allocations.find(item => item.category === 'lodging')?.target;
  const nightlyBudget =
    trip.draft.hotelNightlyBudget ??
    trip.plan.stay.nightlyBudget ??
    (lodgingCap && nights * rooms > 0 ? Math.round(lodgingCap / (nights * rooms)) : undefined);

  const areaLabel = stayArea || `${city}核心城区`;
  onProgress?.({
    stage: 'recall',
    message: `第 1 步：正在围绕「${areaLabel}」按预算召回周边携程酒店…`,
  });

  const nowIso = new Date().toISOString();
  const queries = [
    `site:ctrip.com ${city} ${stayArea} 酒店 民宿 ${nightlyBudget ? `${nightlyBudget}元` : ''} 预订`.replace(/\s+/g, ' ').trim(),
    `site:ctrip.com ${city} ${stayArea} 客栈 酒店 评分 免费取消 预订`.replace(/\s+/g, ' ').trim(),
  ];

  const discoveredSources: Source[] = [];
  const seenUrls = new Set<string>((trip.sources || []).map(s => s.url));
  const batchTag = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`;
  let seq = 1;
  const nextId = () => `SH-${batchTag}-${seq++}`;

  const searchResults = await Promise.all(
    queries.map(async query => {
      try {
        const raw = await request('search', { query: query.slice(0, 128), count: 8, need_content: false }, signal);
        const parsed = z.object({
          results: z.array(z.object({
            title: z.string(),
            url: z.string(),
            summary: z.string().nullish(),
            snippet: z.string().nullish(),
          })).optional(),
        }).safeParse(raw);
        return parsed.success ? parsed.data.results || [] : [];
      } catch {
        return [];
      }
    }),
  );

  signal.throwIfAborted();
  for (const list of searchResults) {
    for (const item of list) {
      const url = safeUrl(item.url);
      if (!url || seenUrls.has(url)) continue;
      if (!extractCtripHotelId(url)) continue;
      seenUrls.add(url);
      const excerpt = (item.summary || item.snippet || '').replace(/\s+/g, ' ').trim().slice(0, 600);
      const candidateSource: Source = {
        id: nextId(),
        title: item.title.trim(),
        url,
        excerpt,
        kind: 'web',
        state: 'discovered',
        queriedAt: nowIso,
      };
      if (cleanSourceHotelName(candidateSource)) {
        discoveredSources.push(candidateSource);
      }
    }
  }

  // Combine newly recalled leads with existing Ctrip hotel leads in trip.sources
  const existingLeads = (trip.sources || []).filter(s => s.kind === 'web' && extractCtripHotelId(s.url));
  const recallCtx: HotelRecallContext = {
    city,
    checkIn,
    checkOut,
    adults,
    rooms,
    preferredArea: stayArea,
    mustVisit: trip.draft.mustVisit,
    nightlyBudget,
    community: activeClues(trip.draft,city).filter(r=>r.topic==='stay'),
    hotelPreference: hotelPreference(trip.draft),
  };

  // Track properties that ALREADY have a fresh dated read for this exact checkIn..checkOut
  const alreadyDatedReadIds = new Set(
    existingLeads
      .filter(
        s =>
          s.state === 'read' &&
          factValidity(s, 'price').fresh &&
          matchesStay(s, trip, activeSegment) &&
          Boolean(parseReadCtripRoomPrice(hotelPublicBody(s), { nights, rooms })),
      )
      .map(s => extractCtripHotelId(s.url))
      .filter((id): id is string => Boolean(id)),
  );

  const ranked = rankDiscoveredHotels([...discoveredSources, ...existingLeads], recallCtx);
  const unverifiedTop = ranked.filter(s => {
    const id = extractCtripHotelId(s.url);
    return id && !alreadyDatedReadIds.has(id);
  });
  const shortlist = (unverifiedTop.length ? unverifiedTop : ranked).slice(0, targetCount);

  if (!shortlist.length) {
    throw new Error(`暂时没有在「${areaLabel}」召回到新的携程酒店线索，请检查联网搜索设置或稍后重试。`);
  }

  const verifiedSources: Source[] = [];
  let verified = 0;
  let pricedCount = 0;

  if (desktop) {
    const stayNightsCount = Math.max(1, nightsBetween(checkIn, checkOut));
    owner = assistantBrowser.startSession({
      taskTitle: `正在核实${city}的住宿报价`,
      taskSubtitle: `${checkIn} 入住 · ${stayNightsCount}晚 · ${adults}人 · ${rooms}间`,
      total: shortlist.length,
    });
    signal = AbortSignal.any([signal, owner]);
  }

  try {
    for (let i = 0; i < shortlist.length; i++) {
      signal.throwIfAborted();
      const lead = shortlist[i];
      const propId = extractCtripHotelId(lead.url);
      if (!propId) continue;
      const cleanName = cleanSourceHotelName(lead) || lead.title;

      if (desktop) {
        assistantBrowser.setProgress(i + 1, shortlist.length, `正在核实${city}住宿：${cleanName}`);
      }

      onProgress?.({
        stage: 'verify',
        message: `第 2 步：已召回 ${ranked.length} 家，正在携程核对目标日期实价 (${i + 1}/${shortlist.length})：${cleanName}`,
        recalledCount: ranked.length,
        verifiedCount: verified,
        totalToVerify: shortlist.length,
      });

      const hasValidDates = /^\d{4}-\d{2}-\d{2}$/.test(checkIn) && /^\d{4}-\d{2}-\d{2}$/.test(checkOut) && checkOut > checkIn;
      const datedUrlObj = new URL(`https://hotels.ctrip.com/hotels/${propId}.html`);
      if (hasValidDates) {
        datedUrlObj.searchParams.set('checkin', checkIn);
        datedUrlObj.searchParams.set('checkout', checkOut);
        datedUrlObj.searchParams.set('adult', String(adults));
        datedUrlObj.searchParams.set('crn', String(rooms));
      }
      const datedUrl = datedUrlObj.toString();
      const hotelQuery = hasValidDates
        ? { propertyId: propId, checkIn, checkOut, ...hotelOccupancy(trip.draft) }
        : undefined;

      try {
        const page = await readHotelPageForWorkspace(datedUrl, hotelQuery, signal, cleanName);

        const observed = observedStayDates(page.hotelSelection || {});
        const hotelContext = hotelQuery
          ? { requested: hotelQuery, observed, matched: hotelSelectionMatches(hotelQuery, observed) }
          : undefined;
        const finalUrl = safeUrl(page.url || datedUrl) || datedUrl;
        const isBlocked = page.blocked || (page.content.length < 2200 && /登录|登入|login|sign in/i.test(page.title));
        const relevant = page.content
          .split(/\n+/)
          .map(line => line.trim())
          .filter(line => line.length > 10 && /房型|大床|双床|取消|入住|[¥￥]|点评/.test(line));

        const readSource: Source = {
          id: nextId(),
          title: page.title || lead.title,
          url: isBlocked ? datedUrl : finalUrl,
          excerpt: (relevant.slice(0, 5).join('\n') || lead.excerpt || page.content).slice(0, 700),
          content: page.content.slice(0, 30000),
          kind: 'web',
          state: isBlocked ? 'blocked' : 'read',
          engine: page.engine,
          hotelContext,
          images: isBlocked ? [] : observedImages(page.images),
          queriedAt: new Date().toISOString(),
        };
        verifiedSources.push(readSource);

        if (!isBlocked && page.content.length > 0) {
          verified += 1;
          if (matchesStay(readSource, trip, activeSegment) && parseReadCtripRoomPrice(hotelPublicBody(readSource), { nights, rooms })) {
            pricedCount += 1;
          }
        }
      } catch (err) {
        if (signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) throw err;
        // Keep continuing through remaining shortlisted hotels
      }
    }
  } finally {
    if (owner) assistantBrowser.finishSession(true, owner);
  }

  onProgress?.({
    stage: 'done',
    message: `已召回 ${ranked.length} 家候选，读取 ${verified} 家详情（${pricedCount} 家报价符合入住条件）`,
    recalledCount: ranked.length,
    verifiedCount: verified,
    totalToVerify: shortlist.length,
  });

  // Keep all verified read pages; only include newly discovered leads not already verified in this batch
  const verifiedPropIds = new Set(
    verifiedSources.map(s => extractCtripHotelId(s.url)).filter((id): id is string => Boolean(id)),
  );
  const extraDiscovered = discoveredSources
    .filter(s => {
      const id = extractCtripHotelId(s.url);
      return !id || !verifiedPropIds.has(id);
    })
    .slice(0, 8);

  return {
    sources: [...verifiedSources, ...extraDiscovered],
    recalled: ranked.length,
    verified,
    pricedCount,
  };
}

/**
 * Purely merge newly searched & verified Ctrip hotel sources into a SavedTrip
 * without altering itinerary days, trains, tickets, or user-locked bookings.
 * Guarantees collision-free source IDs and respects the 200-source storage cap.
 */
export function applySearchedHotelsToTrip(trip: SavedTrip, incomingSources: Source[]): SavedTrip {
  const next = structuredClone(trip);
  const usedIds = new Set(next.sources.map(s => s.id));
  const existingUrls = new Set(next.sources.map(s => s.url));
  const nonce = Date.now().toString(36);
  let seq = 1;
  const allocateUniqueId = (preferred: string): string => {
    if (!usedIds.has(preferred)) {
      usedIds.add(preferred);
      return preferred;
    }
    let candidate = `SH-${nonce}-${seq++}`;
    while (usedIds.has(candidate)) {
      candidate = `SH-${nonce}-${seq++}`;
    }
    usedIds.add(candidate);
    return candidate;
  };

  // Prioritize newly read verified pages over raw discovered leads when approaching the 200-source cap
  const sortedIncoming = [...incomingSources].sort(
    (a, b) => (b.state === 'read' ? 1 : 0) - (a.state === 'read' ? 1 : 0),
  );
  const remainingSlots = Math.max(0, 198 - next.sources.length);
  const prepared: Source[] = [];
  for (const src of sortedIncoming) {
    if (prepared.length >= remainingSlots) break;
    if (src.state === 'discovered' && existingUrls.has(src.url)) continue;
    existingUrls.add(src.url);
    prepared.push({
      ...src,
      id: allocateUniqueId(src.id),
    });
  }

  if (prepared.length) {
    next.sources = mergeEvidenceSources(next.sources, prepared);
  }
  completeHotelCandidatePool(next);
  next.updatedAt = new Date().toISOString();
  return next;
}


export type HotelReviewTag = {
  label: string;
  count?: number;
  tone: 'good' | 'warn' | 'neutral';
};

export type HotelDossier = {
  hasReadDetail: boolean;
  sourceIds: string[];
  address?: string;
  checkInOut?: string;
  cancellation?: string;
  rooms: HotelRoomOffer[];
  facilities: string[];
  reviewTags: HotelReviewTag[];
  guestReviews: string[];
  cautions: string[];
  dateContext?: {
    checkIn: string;
    checkOut: string;
    matched: boolean;
    queriedAt: string;
  };
};

const KNOWN_FACILITIES = [
  '免费行李寄存', '智能马桶', '智能客控', '自助入住', '洗衣房', '干衣机', '电梯',
  '免费停车场', '充电桩', '健身室', '茶室', '露台', '咖啡厅', '家庭影院',
  '无烟楼层', '管家服务', '可携带宠物', '免费客房WiFi', '免费Wi-Fi上网', '机器人服务', '全屋暖气',
];

const WARN_TAG_RE = /差评|隔音|噪音|设施老|偏小|无电梯|潮湿|卫生差|异味|蚊虫|不隔音/;
const GOOD_TAG_RE = /推荐|方便|便利|干净|不错|很棒|性价比|热情|安静|靠近|出片|舒适|宽敞|位置/;

/**
 * Extract a rich, structured hotel dossier (rooms, prices, amenities, address,
 * real Ctrip guest review tags & comments, and candid cautions) from saved trip sources.
 */
export function extractHotelDossier(trip: SavedTrip, item: WorkspaceHotelItem, segmentKey?: string): HotelDossier {
  const segments = trip.plan.stay.segments ?? [];
  const segment = segments.find(seg => staySegmentKey(seg) === segmentKey) ?? segments[0];
  const nameKey = normalizeNameKey(item.name);
  const matchedSources = (trip.sources || []).filter(s => {
    if (s.kind !== 'web') return false;
    const id = extractCtripHotelId(s.url);
    if (item.ctripId && id) return id === item.ctripId;
    const cleaned = cleanSourceHotelName(s);
    return Boolean(cleaned && normalizeNameKey(cleaned) === nameKey);
  });

  // Sort read + matched-date sources first, then newest read, then discovered
  const sortedSources = [...matchedSources].sort((a, b) => {
    const aScore = (a.state === 'read' ? 4 : 0) + (matchesStay(a, trip, segment) ? 2 : 0);
    const bScore = (b.state === 'read' ? 4 : 0) + (matchesStay(b, trip, segment) ? 2 : 0);
    if (aScore !== bScore) return bScore - aScore;
    return b.queriedAt.localeCompare(a.queriedAt);
  });

  const primaryRead = sortedSources.find(s => s.state === 'read' && Boolean(s.content));
  const body = primaryRead ? hotelPublicBody(primaryRead) : '';
  const combinedText = primaryRead ? [body, primaryRead.excerpt].join("\n") : sortedSources.map(s => `${s.excerpt || ''}\n${s.state === 'read' ? hotelPublicBody(s) : ''}`).join('\n');

  // 1. Rooms
  const rooms = body ? parseAllReadCtripRooms(body, {
    nights: stayNights(segment) ?? trip.plan.stay.nights ?? 1,
    rooms: hotelOccupancy(trip.draft).rooms,
  }) : [];
  if (!body && !rooms.length && item.candidate) {
    for (const opt of item.candidate.booking.options) {
      if (opt.price != null) {
        rooms.push({
          name: opt.name,
          price: opt.price,
          freeCancel: /免费取消/.test(opt.cancellation || ''),
          breakfast: opt.comparison?.breakfast === 'included' ? '含早餐' : undefined,
        });
      }
    }
  }

  // 2. Address
  const addrMatch =
    /酒店地址[：:]\s*([^；;\n]{5,120})/.exec(combinedText) ||
    /地址[：:]\s*([^；;\n]{5,120})/.exec(combinedText) ||
    /坐落于([^，。\n]{5,80})/.exec(combinedText);
  const address = addrMatch?.[1]?.trim() || item.areaHint;

  // 3. Policies
  const checkInMatch = /(\d{1,2}:\d{2}后入住[^\n。；]{0,30})/.exec(combinedText);
  const checkTimes = [/入住时间[：:\s]*(\d{1,2}:\d{2}后)/, /退房时间[：:\s]*(\d{1,2}:\d{2}前)/]
    .map((pattern, i) => { const value = combinedText.match(pattern)?.[1]; return value && value + (i ? '退房' : '入住'); })
    .filter(Boolean).join(' · ');
  const cancelMatch = /((?:入住当天|入住前|订单确认后)[^\n。；]{2,26}(?:免费取消|不可取消))/.exec(combinedText);
  const cancellation =
    rooms[0]?.cancellation ||
    (body ? cancelMatch?.[1]?.trim() : item.candidate?.option.cancellation) ||
    (item.freeCancel ? '部分房型支持免费取消（具体截止时间以携程预订页为准）' : undefined);

  // 4. Facilities
  const facilities = KNOWN_FACILITIES.filter(f => combinedText.includes(f)).slice(0, 10);

  // 5. Guest review tags (from Ctrip "热门提及")
  const reviewTags: HotelReviewTag[] = [];
  const seenTag = new Set<string>();
  const lines = body.split(/\n+/).map(l => l.trim()).filter(Boolean);
  for (const line of lines) {
    const m = /^([\u4e00-\u9fa5A-Za-z/]{2,10})\s*[（(](\d+)[）)]$/.exec(line);
    if (!m) continue;
    const label = m[1];
    const count = Number(m[2]);
    if (/^(?:所有点评|有图|有图\/视频|偏好相似|大床房|双床房|免费取消|免费Wi-Fi)$/.test(label)) continue;
    if (seenTag.has(label)) continue;
    seenTag.add(label);
    const tone: HotelReviewTag['tone'] = WARN_TAG_RE.test(label)
      ? 'warn'
      : GOOD_TAG_RE.test(label)
        ? 'good'
        : 'neutral';
    reviewTags.push({ label, count, tone });
    if (reviewTags.length >= 10) break;
  }

  // 6. Real guest review comments
  const guestReviews: string[] = [];
  const reviewStart = lines.findIndex(l => /^(?:住客印象|真实住客点评)$/.test(l));
  if (reviewStart >= 0) {
    for (let i = reviewStart + 1; i < lines.length && guestReviews.length < 4; i++) {
      const line = lines[i];
      if (/^(?:预订提示|酒店政策|酒店简介|附近的酒店|查看过的酒店)/.test(line)) break;
      if (line.length < 22 || line.length > 360) continue;
      if (/^(?:热门提及|所有点评|值得推荐|有图|偏好相似|差评)/.test(line)) continue;
      if (/[（(]\d+[）)]$/.test(line)) continue;
      guestReviews.push(line);
    }
  }

  // 7. Honest cautions surfaced from reviews & descriptions
  const cautions: string[] = [];
  const cautionChecks: Array<[RegExp, string]> = [
    [/没有电梯|无电梯|爬楼|没电梯/, '住客提及无电梯或需步行上楼，携带大件行李或同行长辈需提前确认楼层'],
    [/隔音一般|隔音差|不隔音|有点吵|噪音/, '部分住客反馈隔音一般，对睡眠安静度要求高建议避开临街或选高楼层'],
    [/无人值守|自助入住|打电话给老板/, '可能为自助/半自助入住，到店前建议提前联系前台或房东获取密码'],
    [/窗户较小|无窗|内窗/, '部分基础房型窗户较小或无窗，订房时留意具体房型采光标注'],
    [/不可取消|不可退/, '含不可取消房型，行程未完全敲定前优先选择可免费取消的方案'],
  ];
  for (const [re, tip] of cautionChecks) {
    if (re.test(combinedText)) cautions.push(tip);
  }

  const deposit = body.match(/押金收取方式[：:\s]*固定收取[¥￥]\s*[\d,.]+/);
  if (deposit) cautions.push(deposit[0].replace(/\s+/g, ''));
  if (body.includes('酒店不提供早餐')) cautions.push('酒店不提供早餐');
  const age = body.match(/仅限\d{1,2}[-至]\d{1,2}岁的客人办理入住/);
  if (age) cautions.push(age[0]);
  const contact = body.match(/提前\d+天通过电话联系酒店确认/);
  if (contact) cautions.push('预订后需' + contact[0]);
  const dateContext = primaryRead?.hotelContext
    ? {
        checkIn: primaryRead.hotelContext.requested.checkIn,
        checkOut: primaryRead.hotelContext.requested.checkOut,
        matched: rooms.length > 0 && matchesStay(primaryRead, trip, segment),
        queriedAt: primaryRead.queriedAt,
      }
    : undefined;

  return {
    hasReadDetail: Boolean(primaryRead),
    sourceIds: sortedSources.map(s => s.id),
    address,
    checkInOut: checkTimes || checkInMatch?.[1]?.trim(),
    cancellation,
    rooms,
    facilities,
    reviewTags,
    guestReviews,
    cautions,
    dateContext,
  };
}

/**
 * Live-verify a single hotel in the user's logged-in Ctrip WebView for the active stay dates,
 * returning the newly captured read Source so the drawer immediately populates all rooms,
 * real prices, photos, and guest reviews.
 */
export async function verifySingleHotel(
  trip: SavedTrip,
  item: WorkspaceHotelItem,
  options: { segmentKey?: string; signal: AbortSignal },
): Promise<Source> {
  const propId = item.ctripId || extractCtripHotelId(item.url);
  if (!propId) throw new Error('该酒店缺少携程编号，请点击「打开携程」手动查看');

  const segments = trip.plan.stay.segments || [];
  const activeSegment =
    (options.segmentKey ? segments.find(seg => staySegmentKey(seg) === options.segmentKey) : segments[0]) || segments[0];
  const checkIn = activeSegment?.checkIn || trip.draft.startDate;
  const checkOut = activeSegment?.checkOut || trip.draft.endDate;
  const adults = Math.max(1, trip.draft.travelers - (trip.draft.childAges?.length || 0));
  const rooms = Math.max(1, trip.draft.roomCount ?? Math.ceil(trip.draft.travelers / 2));

  const hasValidDates = /^\d{4}-\d{2}-\d{2}$/.test(checkIn) && /^\d{4}-\d{2}-\d{2}$/.test(checkOut) && checkOut > checkIn;
  const datedUrlObj = new URL(`https://hotels.ctrip.com/hotels/${propId}.html`);
  if (hasValidDates) {
    datedUrlObj.searchParams.set('checkin', checkIn);
    datedUrlObj.searchParams.set('checkout', checkOut);
    datedUrlObj.searchParams.set('adult', String(adults));
    datedUrlObj.searchParams.set('crn', String(rooms));
  }
  const datedUrl = datedUrlObj.toString();
  const hotelQuery = hasValidDates ? { propertyId: propId, checkIn, checkOut, ...hotelOccupancy(trip.draft) } : undefined;

  let owner: AbortSignal | undefined;
  if (desktop) {
    const nights = Math.max(1, nightsBetween(checkIn, checkOut));
    owner = assistantBrowser.startSession({
      taskTitle: `正在核实「${item.name}」实价`,
      taskSubtitle: hasValidDates ? `${checkIn} 入住 · ${nights}晚 · ${adults}人 · ${rooms}间` : '核实携程房型与报价',
      total: 1,
    });
    assistantBrowser.setProgress(1, 1);
  }

  let page;
  try {
    page = await readHotelPageForWorkspace(datedUrl, hotelQuery, owner ? AbortSignal.any([options.signal, owner]) : options.signal, item.name);
  } finally {
    if (owner) assistantBrowser.finishSession(true, owner);
  }

  const observed = observedStayDates(page.hotelSelection || {});
  const hotelContext = hotelQuery
    ? { requested: hotelQuery, observed, matched: hotelSelectionMatches(hotelQuery, observed) }
    : undefined;
  const finalUrl = safeUrl(page.url || datedUrl) || datedUrl;
  const isBlocked = page.blocked || (page.content.length < 2200 && /登录|登入|login|sign in/i.test(page.title));
  if (isBlocked) {
    throw new Error(page.notice || '携程页面暂时需要验证或重新登录，请点下方「打开携程」查看');
  }

  const relevant = page.content
    .split(/\n+/)
    .map(line => line.trim())
    .filter(line => line.length > 10 && /房型|大床|双床|取消|入住|[¥￥]|点评/.test(line));

  return {
    id: `SV-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    title: page.title || `${item.name}预订价格【携程酒店】`,
    url: finalUrl,
    excerpt: (relevant.slice(0, 5).join('\n') || page.content).slice(0, 700),
    content: page.content.slice(0, 30000),
    kind: 'web',
    state: 'read',
    engine: page.engine,
    hotelContext,
    images: observedImages(page.images),
    queriedAt: new Date().toISOString(),
  };
}

async function readHotelPageForWorkspace(
  datedUrl: string,
  hotelQuery: { propertyId: string; checkIn: string; checkOut: string; adults: number; rooms: number } | undefined,
  signal: AbortSignal,
  label: string,
) {
  if (desktop) {
    const snapshot = await readCtripHotelViaAssistant(
      datedUrl,
      hotelQuery || {},
      signal,
      label,
    );
    signal.throwIfAborted();
    if (!snapshot.url || !/^https:\/\/hotels\.ctrip\.com\/hotels\/\d+\.html(?:[?#]|$)/i.test(snapshot.url)
        || extractCtripHotelId(snapshot.url) !== extractCtripHotelId(datedUrl)) {
      throw new Error('当前页面与目标酒店不符，未采用该报价');
    }
    const controls = hotelPageContextSchema.shape.observed.safeParse(snapshot.hotelSelection);
    const observed = controls.success ? controls.data : {};
    return {
      title: snapshot.title || '',
      url: snapshot.url || datedUrl,
      content: snapshot.text || '',
      engine: '拾途调查助手 (WebView2 控件核对)',
      blocked: Boolean(snapshot.needsTakeover),
      notice: snapshot.takeoverReason || undefined,
      images: snapshot.images || [],
      hotelSelection: observed,
    };
  }

  const rawPage = await request(
    'read_page',
    hotelQuery ? { url: datedUrl, hotelQuery } : { url: datedUrl },
    signal,
  );
  return z.object({
    title: z.string().default(''),
    url: z.string().optional(),
    content: z.string().default(''),
    engine: z.string().default('网页正文读取'),
    blocked: z.boolean().default(false),
    notice: z.string().optional(),
    images: z.unknown().optional(),
    hotelSelection: hotelPageContextSchema.shape.observed.optional(),
  }).parse(rawPage);
}

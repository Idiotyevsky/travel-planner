import type { SavedTrip, Source, TravelPlan, TripDraft } from './types';
import { hotelCandidates, hotelPropertyName, hotelProjection, ctripPropertyId, type HotelCandidate } from './hotels';
import { hotelDimensions, type HotelDecision, type HotelFact } from './hotel-decision-schema';
import { totalBudget } from './validation';
import { budgetCategory } from './budget';
import { hotelSources, hotelPublicBody, hotelAddressEvidence, propertySources } from './hotel-evidence';
import { hotelOperatingNotice } from './hotel-operation';
import { matchHotelLocation } from './hotel-location';
import { hotelRoomPassages } from './hotel-room-evidence';
import { hotelQuoteConcerns } from './hotel-quotes';
import { hotelReadiness } from './hotel-readiness';
import { hotelComparisonCoverage } from './hotel-research';
import { hasChildren, hotelOccupancy, hotelPartyLabel, hotelRoomOccupancyLabel } from './travel-party';
import { factValidity } from './evidence-freshness';
export { hotelSources, hotelPublicBody } from './hotel-evidence';

export type HotelOverview = Omit<TravelPlan, 'days'> & { days?: TravelPlan['days'] };
export function hotelDecisionTrip(draft: TripDraft, plan: HotelOverview, sources: Source[], previous?: SavedTrip): SavedTrip {
  return { id: previous?.id || 'hotel-decision', draft, plan: { ...plan, days: plan.days || [] }, sources, checks: [], createdAt: previous?.createdAt || new Date().toISOString(), updatedAt: previous?.updatedAt || new Date().toISOString(), kind: 'ai', bookedIds: previous?.bookedIds || [], placeLookups: structuredClone(previous?.placeLookups || {}), directions: structuredClone(previous?.directions || {}) };
}
const plain = (text: string) => text.replace(/\s+/g, '');
export function verifiedHotelQuote(trip: SavedTrip, key: string, sourceId: string, quote: string) {
  if (quote.trim().length < 4) return false;
  if (hotelSources(trip, key).some(source => source.id === sourceId && plain(hotelPublicBody(source)).includes(plain(quote)))) return true;
  const candidate = hotelCandidates(trip).find(candidate => candidate.key === key), source = trip.sources.find(source => source.id === sourceId && source.kind === 'map' && source.state === 'read');
  return !!candidate && !!source?.places?.some(place => matchHotelLocation(trip, hotelPropertyName(candidate), [place]) && [place.name, place.address].some(value => plain(value) === plain(quote)));
}
const digest = (text: string) => { let result = 2166136261; for (let i = 0; i < text.length; i++) result = Math.imul(result ^ text.charCodeAt(i), 16777619); return (result >>> 0).toString(16); };
export const hotelFactId = (key: string, dimension: HotelFact['dimension'], sourceId: string, quote: string) => `fact:${key}:${dimension}:${sourceId}:${digest(plain(quote))}:${plain(quote).length}`;
export function hotelDecisionInputKey(trip: SavedTrip, segmentKey?: string) {
  const candidates = hotelCandidates(trip, segmentKey), properties = new Set(candidates.flatMap(candidate => [candidate.option.url, candidate.booking.url].map(ctripPropertyId).filter(Boolean)));
  if (segmentKey) {
    const receipts = new Set(candidates.flatMap(({ option }) => [
      ...option.estimate?.evidence.map(entry => entry.sourceId) || [],
      ...option.observedPrice?.estimate?.evidence.map(entry => entry.sourceId) || [],
      ...(option.observedPrice ? [option.observedPrice.sourceId] : []),
    ]));
    for (const source of trip.sources) if (receipts.has(source.id)) properties.add(ctripPropertyId(source.url));
  }
  const segments = segmentKey ? trip.plan.stay.segments?.filter(segment => `${segment.checkIn}:${segment.checkOut}:${segment.city}` === segmentKey) : trip.plan.stay.segments;
  const transport = trip.plan.bookings.filter(booking => booking.category === 'transport').flatMap(booking => booking.options.flatMap(option => {
    const service = option.selected && option.transportService;
    if (!service || segmentKey && !segments?.some(segment => [service.departure.date, service.arrival.date].some(date => date >= segment.checkIn && date <= segment.checkOut))) return [];
    const source = trip.sources.find(source => source.id === service.sourceId);
    return [[booking.id, service, source?.state, source?.queriedAt, digest(source?.content || '')]];
  }));
  const text = JSON.stringify({ draft: trip.draft, nights: segmentKey ? undefined : trip.plan.stay.nights, segments, booked: trip.bookedIds.filter(id => candidates.some(candidate => candidate.booking.id === id)),
    candidates: candidates.map(candidate => ({ key: candidate.key, name: hotelPropertyName(candidate), city: candidate.booking.city, option: { ...candidate.option, selected: undefined, imageRefs: undefined, observedPrice: undefined, stayPrices: segmentKey ? undefined : candidate.option.stayPrices } })),
    costs: trip.plan.budget.filter(row => budgetCategory(row.category) !== 'lodging'),
    transport: transport.length ? transport : undefined,
    sources: trip.sources.filter(source => source.kind === 'web' && ctripPropertyId(source.url) && (!segmentKey || properties.has(ctripPropertyId(source.url)))).map(source => [source.id, source.url, source.queriedAt, source.state, digest(source.content || '')]),
  }, (_, value) => value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))) : value);
  let second = 5381; for (let i = 0; i < text.length; i++) second = Math.imul(second, 33) ^ text.charCodeAt(i);
  // v2 evaluates room identity and cost evidence before allowing adoption.
  // Earlier recommendations may have incorrectly excluded real room rows.
  return `hotel-review-v2:${text.length}:${digest(text)}:${(second >>> 0).toString(16)}`;
}

/** Extract source claims, not quality scores. Both praise and risks remain visible. */
export function collectHotelFacts(trip: SavedTrip, segmentKey?: string): HotelFact[] {
  const facts: HotelFact[] = [];
  for (const candidate of hotelCandidates(trip, segmentKey)) {
    const key = candidate.key;
    const concern = hotelQuoteConcerns(trip, candidate)[0];
    const quantity = candidate.option.priceBasis === 'room_night' ? `${trip.draft.roomCount ?? Math.ceil(trip.draft.travelers / 2)}间×${candidate.nights}晚` : candidate.option.priceBasis === 'bed_night' ? `${trip.draft.travelers}人×${candidate.nights}晚` : candidate.option.priceBasis;
    facts.push({ id: `cost:${key}`, candidateKey: key, dimension: 'price', text: concern?.issue || (candidate.total === null ? '房费待核对' : `${candidate.option.priceType === 'estimate' ? '规划估算' : '页面参考价'}：单价${candidate.option.price}元，${quantity}，含已列附加费的住宿总额${candidate.total}元；未证明指定日期价格和房量`), sourceId: 'host:cost', quote: '', observedAt: trip.createdAt, scope: 'calculation' });
    const pages = hotelSources(trip, key);
    const operatingNotice = hotelOperatingNotice(trip, candidate);
    for (const source of pages) {
      const content = hotelPublicBody(source);
      const chunks = content.match(/[^\n。！？]{1,800}[\n。！？]?/g) || [content];
      const push = (dimension: HotelFact['dimension'], quote: string, scope: HotelFact['scope'] = 'property', text = quote) => {
        quote = quote.trim().slice(0, 1200); if (quote.length < 4 || facts.some(fact => fact.candidateKey === key && fact.dimension === dimension && fact.quote === quote)) return;
        facts.push({ id: hotelFactId(key, dimension, source.id, quote), candidateKey: key, dimension, text: text.trim().slice(0, 1200), quote, sourceId: source.id, observedAt: source.queriedAt, scope });
      };
      for (const evidence of hotelAddressEvidence(trip, key).filter(evidence => evidence.sourceId === source.id)) push('location', evidence.address, 'property', `地址：${evidence.address}`);
      if (operatingNotice?.source.id === source.id) push('policy', operatingNotice.quote, 'property', operatingNotice.issue);
      for (const [dimension, pattern] of [
        ['location', /距.{0,35}(?:步行|驾车|公里|米)|位置交通|交通便利|位于.{0,20}(?:路|街|号)/],
        ['room', /\d(?:\.\d)?米.*床|\d.{0,5}人入住|\d.{0,8}㎡|独立卫浴|公共卫浴|床位|无窗/],
        ['quality', /卫生|隔音|噪音|脏|干净|虫|臭味|设施老|评分|点评|服务态度/],
        ['policy', /不可取消|免费取消|退改|押金|入住时间|退房时间|前往特定地点|限.*入住|仅接待/],
        ['amenity', /电梯|无障碍|洗衣|停车|早餐|空调/],
      ] as const) for (const chunk of chunks.filter(chunk => pattern.test(chunk)).slice(0, 3)) push(dimension, chunk);
      // Room facts are only scoped to this option when its full room label and
      // the nearby attributes are in the quoted passage. Other room rows stay property claims.
      const room = candidate.option.name.replace(hotelPropertyName(candidate), '').trim();
      if (room.length >= 3) {
        for(const roomPassage of hotelRoomPassages(content,room).slice(0,3)) {
          push('room', roomPassage, 'room');
          if (/取消|退改|押金|入住|接待/.test(roomPassage)) push('policy', roomPassage, 'room');
        }
      }
      for (const chunk of chunks.filter(chunk => /隔音差|不隔音|噪音大|卫生差|脏乱|异味|虫|设施老旧/.test(chunk)).slice(0, 2)) push('quality', chunk);
    }
    for (const source of trip.sources.filter(source => source.kind === 'map' && source.state === 'read')) {
      const place = matchHotelLocation(trip, hotelPropertyName(candidate), source.places || [])?.place;
      if (place?.address) facts.push({ id: `map-address:${key}:${source.id}`, candidateKey: key, dimension: 'location', text: `地址：${place.address}`, quote: place.address, sourceId: source.id, scope: 'reference', observedAt: source.queriedAt });
    }
  }
  return facts.slice(0, 500);
}
export function hotelRequirements(draft: TripDraft): HotelDecision['requirements'] {
  const text = `${draft.hotel} ${draft.notes} ${draft.description}`;
  const party = hotelOccupancy(draft);
  const guests = hasChildren(draft) ? hotelPartyLabel(party) : `${draft.travelers}人`;
  const requirements: HotelDecision['requirements'] = [{ id: 'party', text: `${guests}，${party.rooms}间；房型容量、床位与整间口径须匹配${hasChildren(draft) ? '。按房型核对儿童年龄、同住条件与加床等费用' : ''}`, hard: true }];
  const rooms = hotelRoomOccupancyLabel(party);
  if (rooms) requirements.push({ id: 'room-occupancy', text: `${rooms}。逐间核对容量及儿童政策，指定条件的报价需要相同分房及全部房间的整段含税总价。`, hard: true });
  if (/不(?:要|住|接受|能).{0,8}(?:床位|合住|多人间|青旅)|必须.{0,8}(?:独立房间|单独房间)/.test(text)) requirements.push({ id: 'private', text: '不接受合住床位，需要独立房间', hard: true });
  if (/必须.{0,10}(?:免费取消|可退)|只(?:选|要|订).{0,8}(?:免费取消|可退)/.test(text)) requirements.push({ id: 'refundable', text: '必须满足明确的可退条件', hard: true });
  if (draft.mobility?.stepFree || /必须.{0,8}(?:无障碍|电梯)|不能.{0,8}(?:爬楼|走楼梯)/.test(text)) requirements.push({ id: 'accessible', text: '必须核实酒店入口至所选房间的无台阶通行条件', hard: true });
  if (/必须.{0,8}独立卫浴|不接受.{0,8}(?:公共|共用)卫浴/.test(text)) requirements.push({ id: 'bathroom', text: '必须有独立卫浴', hard: true });
  if (/安静|隔音|卫生|干净|老人|儿童|孩子|无障碍|电梯|晚到|凌晨/.test(text)) requirements.push({ id: 'preferences', text: `结合这些原始需求审查质量、设施和入住条件：${text.slice(0, 1200)}`, hard: false });
  const strict=draft.hotelBudgetStrict || /(?:住宿|酒店|房价).{0,12}(?:硬上限|不能超过|不得超过|不超过)/.test(draft.notes+' '+draft.description);
  requirements.push({ id: 'budget', text: `全程预算${totalBudget(draft)}元${draft.hotelNightlyBudget == null ? '' : `，住宿${strict?'硬上限':'预期'}${draft.hotelNightlyBudget}元/间/晚`}，比较含接驳的整体取舍`, hard: !!strict && draft.hotelNightlyBudget!=null });
  return requirements;
}
export function hotelStepFreeEvidence(trip: SavedTrip, candidate: HotelCandidate, now = Date.now()) {
  const room = candidate.option.name.replace(hotelPropertyName(candidate), '').trim();
  return room.length >= 2 && propertySources(trip, candidate).some(source =>
    factValidity(source, 'rules', now).fresh && hotelRoomPassages(hotelPublicBody(source), room).some(passage =>
      /(?:从)?(?:酒店|住宿)?(?:入口|大堂入口|大门)(?:到|至)(?:该房间|本房型|客房|房间).{0,15}全程无(?:台阶|阶梯)/.test(passage) &&
      !/可能|待核|待确认|仅部分|曾经|停用|关闭|不保证|无法/.test(passage)));
}
export function hotelHardConflicts(trip: SavedTrip, key: string, facts: HotelFact[], segmentKey?: string) {
  const candidate = hotelCandidates(trip, segmentKey).find(candidate => candidate.key === key);
  if (!candidate) return ['候选不存在'];
  const conflicts: string[] = [], requirements = hotelRequirements(trip.draft);
  if (trip.draft.mobility?.stepFree && !hotelStepFreeEvidence(trip, candidate)) conflicts.push('酒店入口至所选房型的无台阶通行条件待核对');
  const strict=trip.draft.hotelBudgetStrict || /(?:住宿|酒店|房价).{0,12}(?:硬上限|不能超过|不得超过|不超过)/.test(trip.draft.notes+' '+trip.draft.description);
  const limit=trip.draft.hotelNightlyBudget;
  if(strict && limit!=null && (candidate.total===null || candidate.total>limit*(trip.draft.roomCount??Math.ceil(trip.draft.travelers/2))*(candidate.nights??1)))conflicts.push('房费未能满足明确的住宿硬上限');
  const bed = /床位|[男女]生.{0,4}人间|[上下]铺/.test(candidate.option.name);
  if (bed && candidate.option.priceBasis !== 'bed_night') conflicts.push('床位房型没有按每人每晚报价，不能按整间房计算');
  if (bed && requirements.some(requirement => requirement.id === 'private')) conflicts.push('合住床位不符合独立房间要求');
  const roomFacts = facts.filter(fact => fact.candidateKey === key && fact.scope === 'room');
  const capacity = roomFacts.flatMap(fact => [...fact.quote.matchAll(/(?:可住|可入住)\s*(\d+)\s*人|(\d+)\s*人入住/g)].map(match => Number(match[1] || match[2])));
  const occupancy = hotelOccupancy(trip.draft), split = occupancy.roomOccupancy;
  if (!bed && capacity.length) {
    const maximum = Math.min(...capacity);
    if (split?.some(room => room.adults + room.childAges.length > maximum)) conflicts.push('当前分房中有一间的住客超过已读房型容量');
    if (!split && maximum * occupancy.rooms < trip.draft.travelers) conflicts.push('已读房型容量不足以容纳同行人数');
  }
  if (requirements.some(requirement => requirement.id === 'bathroom') && roomFacts.some(fact => /公共卫浴|共用卫浴/.test(fact.quote))) conflicts.push('该房型共用卫浴不符合独立卫浴要求');
  if (requirements.some(requirement => requirement.id === 'refundable') && roomFacts.some(fact => /不可取消|不可退/.test(fact.quote))) conflicts.push('该房型的不可退条件不符合可退要求');
  return conflicts;
}
export function hotelProjectionCost(trip: SavedTrip, key: string, segmentKey?: string) {
  const candidate = hotelCandidates(trip, segmentKey).find(candidate => candidate.key === key);
  const verified = candidate && !hotelQuoteConcerns(trip, candidate).length && !hotelOperatingNotice(trip, candidate) ? candidate : undefined;
  const projection = verified && hotelProjection(trip, verified);
  return { lodging: verified?.total ?? null, total: projection?.total ?? null, overBudget: projection ? Math.max(0, -projection.margin) : null, incomplete: projection?.incomplete ?? true };
}
export const coreHotelDimensions = hotelDimensions.filter(dimension => dimension !== 'amenity');

export function validateHotelDecisionSnapshot(trip: SavedTrip): void {
  const records = [...trip.plan.hotelDecisions || [], ...trip.plan.hotelDecision ? [trip.plan.hotelDecision] : []];
  for (const decision of records) validateDecision(decision, trip);
}
function validateDecision(decision: HotelDecision, trip: SavedTrip): void {
  if (!decision || decision.status === 'user_selected' || decision.status === 'stale') return;
  const candidates = hotelCandidates(trip, decision.segmentKey);
  const selected = candidates.filter(candidate => candidate.selected);
  const assessed = new Set(decision.comparisons.map(comparison => comparison.key));
  const lacksComparison = decision.status !== 'insufficient' &&
    hotelComparisonCoverage(trip.sources, candidates.filter(candidate => assessed.has(candidate.key)),
      candidate => hotelReadiness(trip, candidate, decision.facts).comparable).comparableProperties.size < 2;
  const invalid = decision.inputKey !== hotelDecisionInputKey(trip, decision.segmentKey) || decision.selectedKey !== (selected.length === 1 ? selected[0].key : undefined)
    || decision.status !== 'insufficient' && selected.some(candidate => hotelQuoteConcerns(trip, candidate).length > 0 || hotelOperatingNotice(trip, candidate))
    || decision.status === 'recommended' && trip.draft.mobility?.stepFree && selected.some(candidate => !hotelStepFreeEvidence(trip, candidate))
    || decision.facts.some(fact => fact.scope !== 'calculation' && !verifiedHotelQuote(trip, fact.candidateKey, fact.sourceId, fact.quote))
    || decision.locations?.some(reference => {
      const lookup = trip.placeLookups?.[reference.lookupKey];
      const place = lookup ? lookup.candidates.find(place => place.id === lookup.selectedId) : trip.sources.flatMap(source => source.state === 'read' ? source.places || [] : []).find(place => place.id === reference.placeId);
      return !place || place.id !== reference.placeId || place.longitude !== reference.longitude || place.latitude !== reference.latitude;
    });
  if (invalid || lacksComparison) {
    decision.status = 'stale';
    const reason = lacksComparison ? '原比较中有可核对依据的酒店少于两家，已保留当前住宿与原始资料。'
      : '需求、候选、费用或引用资料已变化，原比较仅供参考';
    decision.gaps = [...new Set([...decision.gaps, reason])];
  }
}

import { writeFileSync } from 'node:fs';
import { beforeEach, expect, it, vi } from 'vitest';
import { demoTrip } from './demo';
import { bookingOptionSchema, type SavedTrip, type Settings, type Source } from './types';
import { generateTrip, verifyBookingEvidence } from './agent';
import { actualStayWindows, applyHotelPriceUpdate, hotelQuery, hotelQueryUrl, hotelQuoteConcerns, scopedHotelRoomQuotes, verifiedHotelAssurance, withholdDisputedHotelPrices, type HotelPriceUpdate } from './hotel-quotes';
import { hotelCandidates, selectHotelCandidate, hotelTotal, hotelAdoptionProjection, hotelCtripUrl } from './hotels';
import { ResearchSession } from './research';
import { newPlanningRun, planningRunSchema } from './planning-run';
import { parseSavedTrip } from './storage';
import { sourceTopic } from './evidence-freshness';
import { checkPlan } from './validation';
import { mergeEvidenceSources } from './evidence-sources';
import { BudgetController } from './budget';
import { tripMarkdown } from './export';
import { hotelEstimateUpdate } from './hotel-estimate';
import { hotelPriceSamples } from './hotel-price-samples';
import { hotelDecisionInputKey } from './hotel-facts';
import { staySegmentKey } from './lodging';
import { prepareCompatibleTrip } from './compatible-backup';
import { prepareTripWrite } from './planning-submission';
import { hotelOccupancy } from './travel-party';

const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('../platform/bridge', () => ({ request }));
const settings: Settings = { model: 'deepseek-flash', hasKey: true, hasAmapKey: false, searchEnabled: true };
const signal = () => new AbortController().signal;
const completion = (name: string, args: unknown) => ({ choices: [{ finish_reason: 'tool_calls', message: { tool_calls: [{ id: crypto.randomUUID(), type: 'function', function: { name, arguments: JSON.stringify(args) } }] } }] });
function fixture(): SavedTrip {
  const trip = demoTrip();
  trip.draft = { ...trip.draft, startDate: '2026-11-10', endDate: '2026-11-15', startTime: '20:01', endTime: '23:59', travelers: 1, roomCount: 1, budgetType: 'total', budget: 1500, hotelNightlyBudget: 80, destination: '秦皇岛', mustVisit: '' };
  const item = trip.plan.days[0].items[0];
  trip.plan.days = [10, 11, 12, 13, 14, 15].map(day => ({ date: `2026-11-${day}`, city: '秦皇岛', theme: '原游览', items: [{ ...item, start: day === 10 ? '21:00' : '16:00', end: day === 10 ? '23:59' : '18:00', category: day > 10 && day < 14 ? 'hotel' : 'transport', title: day > 10 && day < 14 ? '酒店入住休息' : '原交通安排', location: '原地点' }] }));
  trip.plan.stay.nights = 3;
  const hotel = trip.plan.bookings.find(booking => booking.category === 'hotel')!;
  const hotels = [0, 1].map(index => ({ ...hotel, id: `h${index}`, city: '秦皇岛', title: `测试${index}酒店`, url: `https://hotels.ctrip.com/hotels/${12345 + index}.html`, sourceIds: [`H${index}`], options: [bookingOptionSchema.parse({ name: '商务标准间', price: index ? null : 69, priceType: index ? 'unknown' : 'estimate', priceBasis: 'room_night', selected: !index, sourceIds: [`H${index}`], url: `https://hotels.ctrip.com/hotels/${12345 + index}.html` })] }));
  trip.plan.bookings = [...trip.plan.bookings.filter(booking => booking.category !== 'hotel'), ...hotels];
  trip.plan.budget = [{ category: '住宿', amount: 207, note: '已采用估算：69×3', items: [{ label: '测试0酒店', unitPrice: 69, quantity: 3 }] }, { category: '往返大交通', amount: 463, note: '保留原车次' }, { category: '餐饮', amount: 330, note: '原安排' }];
  trip.sources = hotels.map((hotel, index) => ({ id: `H${index}`, url: hotel.url, title: hotel.title, kind: 'web', state: 'read', queriedAt: new Date().toISOString(), content: `${hotel.title}\n商务标准间 每间每晚 ¥75，已含税费和服务费\n商务标准间 入住当天18:00前免费取消`, excerpt: '' }));
  return trip;
}
const update = (key = 'h1:0', extra: Partial<HotelPriceUpdate> = {}): HotelPriceUpdate => ({ key, sourceId: key === 'h0:0' ? 'H0' : 'H1', price: 75, quote: '商务标准间 每间每晚 ¥75，已含税费和服务费', kind: 'estimate', basis: 'room_night', estimateReason: '采用本酒店同房型网页参考价作为预算估算，指定日期尚未核实', cancellationQuote: '', taxQuote: '', ...extra });
beforeEach(() => { request.mockReset(); });

it('按各间住客和整段合计核实亲子多房报价，分房变化时旧价失去保证', () => {
  const trip = fixture();
  Object.assign(trip.draft, { travelers: 5, childAges: [8, 10], companions: '亲子出游', roomCount: 2,
    roomAssignments: [{ adults: 2, children: [0] }, { adults: 1, children: [1] }] });
  const window = actualStayWindows(trip)[0], query = hotelQuery(trip, 'h1:0', window);
  const source = trip.sources[1];
  const quote = '商务标准间 2间共3晚含税总价 ¥960，已含税费和服务费';
  source.content = quote;
  source.hotelContext = { requested: query, observed: { ...query, children: 2 }, matched: true };
  const value = update('h1:0', { kind: 'trip_quote', basis: 'total', price: 960, quote, taxQuote: quote });
  const correct = source.hotelContext.observed.roomOccupancy!;
  source.hotelContext.observed.roomOccupancy = undefined;
  expect(() => applyHotelPriceUpdate(trip, value)).toThrow('分房未匹配');
  source.hotelContext.observed.roomOccupancy = [{ adults: 1, childAges: [8] }, { adults: 2, childAges: [10] }];
  expect(() => applyHotelPriceUpdate(trip, value)).toThrow('分房未匹配');
  source.hotelContext.observed.roomOccupancy = [...correct].reverse();
  const perRoom = '商务标准间 每间每晚 ¥160，已含税费和服务费';
  source.content = perRoom;
  expect(() => applyHotelPriceUpdate(trip, { ...value, basis: 'room_night', price: 160, quote: perRoom, taxQuote: perRoom })).toThrow('全部房间');
  source.content = quote;
  applyHotelPriceUpdate(trip, value);
  const reopened = parseSavedTrip(prepareTripWrite(trip));
  const hotel = hotelCandidates(reopened).find(candidate => candidate.key === value.key)!;
  expect(reopened.schemaVersion).toBe(9);
  expect(hotel.total).toBe(960);
  expect(hotel.option.hotelQuote?.roomOccupancy).toEqual(query.roomOccupancy);
  expect(verifiedHotelAssurance(hotel.booking, hotel.option, reopened.sources, reopened.draft, [window])).toBe(true);
  const changed = { ...reopened.draft, roomAssignments: [{ adults: 2, children: [1] }, { adults: 1, children: [0] }] };
  expect(hotelOccupancy(changed).childAges).toEqual([8, 10]);
  expect(verifiedHotelAssurance(hotel.booking, hotel.option, reopened.sources, changed, [window])).toBe(false);
  const adopted = selectHotelCandidate(reopened, hotel.booking.id, hotel.optionIndex);
  expect(adopted.plan.budget.find(row => row.category === '住宿')?.amount).toBe(960);
  expect(tripMarkdown(adopted)).toContain('第 1 间 2 位成人、1 位儿童（8 岁）');
  const compatible = prepareCompatibleTrip(adopted);
  expect(compatible.trip.draft.roomAssignments).toBeUndefined();
  expect(compatible.warnings.join()).toContain('第 2 间 1 位成人、1 位儿童（10 岁）');
});

function datedOffer(trip: SavedTrip, sourceId: string, price: number, offset = 0, channel = '', key = 'h0:0') {
  const query = hotelQuery(trip, key, actualStayWindows(trip)[0]);
  const quote = `商务标准间 每间每晚 ¥${price}，已含税费和服务费`;
  const source: Source = { id: sourceId, title: `携程报价 ${sourceId}`, url: hotelQueryUrl(query) + channel, kind: 'web', state: 'read',
    queriedAt: new Date(Date.now() + offset).toISOString(), excerpt: '', content: quote, hotelContext: { requested: query, observed: query, matched: true } };
  trip.sources = [...trip.sources.filter(value => value.id !== sourceId), source];
  return update(key, { sourceId, quote, taxQuote: quote, price, kind: 'trip_quote' });
}

it('补查同住宿条件的冲突报价已保存原文，现有预算、显式采用与新规划使用各自的核验结果', async () => {
  const trip = fixture(), a = datedOffer(trip, 'HA', 75, -10000), b = datedOffer(trip, 'HB', 110, -5000, '&channel=public');
  request.mockResolvedValue(completion('submit_hotel_evidence', { updates: [a], gaps: [] }));
  const result = await generateTrip(trip.draft, settings, signal(), () => {}, trip, { operation: 'hotel_evidence', bookingIds: ['h0'], instruction: '核价' });
  expect(result.lastAdjustment).toMatchObject({ status: 'partial', disposition: 'committed' });
  const reopened = parseSavedTrip(JSON.parse(JSON.stringify(result)));
  const candidate = hotelCandidates(reopened).find(value => value.key === 'h0:0')!;
  expect(candidate.option.price).toBe(69);
  expect(reopened.plan.budget).toEqual(trip.plan.budget);
  expect(reopened.plan.days).toEqual(trip.plan.days);
  expect(reopened.checks).toContainEqual(expect.objectContaining({ code: 'hotel_quote_review', scope: 'h0:0' }));
  expect(hotelQuoteConcerns(reopened, candidate)[0].current.map(offer => offer.totalMinor)).toEqual([22500, 33000]);
  expect(hotelQuoteConcerns(reopened, candidate, Date.now() + 3 * 3600000)).toHaveLength(1);
  expect(hotelAdoptionProjection(reopened, candidate)).toBeNull();
  expect(() => selectHotelCandidate(reopened, 'h0', 0)).toThrow('不同含税总价');
  const exported = tripMarkdown(reopened);
  expect(exported).toContain(a.quote.replace(/\s/g, ''));
  expect(exported).toContain(b.quote.replace(/\s/g, ''));

  const draftPlan = structuredClone(trip.plan);
  verifyBookingEvidence(draftPlan, trip.sources, new Set(trip.sources.map(source => source.url)), trip.draft);
  new BudgetController(trip.draft).chooseLodging(draftPlan);
  expect(draftPlan.budget.find(row => row.category === '住宿')?.amount).toBeNull();
});

it('同一页面更新报价后保留原文和已采用金额，并阻止旧报价再次当作当前价格', () => {
  const trip = fixture();
  const earlier = datedOffer(trip, 'old-price', 75, -10000);
  applyHotelPriceUpdate(trip, earlier);
  const current = datedOffer(trip, 'current-price', 110, -5000, '&utm_source=repeat');
  const quote = hotelCandidates(trip).find(candidate => candidate.key === 'h0:0')!;
  expect(verifiedHotelAssurance(quote.booking, quote.option, trip.sources, trip.draft, actualStayWindows(trip))).toBe(false);
  expect(hotelAdoptionProjection(trip, quote)).toBeNull();
  applyHotelPriceUpdate(trip, earlier);
  expect(quote.booking.options[0].price).toBe(75);
  applyHotelPriceUpdate(trip, current);
  expect(hotelCandidates(trip).find(candidate => candidate.key === 'h0:0')!.option.price).toBe(110);
  expect(trip.sources.find(source => source.id === earlier.sourceId)?.content).toBe(earlier.quote);
});

it('可比酒店的房价发生冲突后，仍能查阅已采用预算和估算原文，暂停再次采用与新规划', () => {
  const trip = fixture();
  const first = datedOffer(trip, 'peer-a', 65, -10000, '', 'h1:0');
  const second: Source = { ...trip.sources.find(source => source.id === 'H1')!, id: 'peer-b', url: 'https://hotels.ctrip.com/hotels/12347.html', title: '秦皇岛第三家酒店', content: '商务标准间 每间每晚 ¥85，已含税费和服务费' };
  trip.sources.find(source => source.id === first.sourceId)!.title = '秦皇岛同类酒店';
  trip.sources.push(second);
  const props = { key: 'h0:0', checkIn: '2026-11-11', checkOut: '2026-11-14', method: 'comparable_properties', scope: 'property', basis: 'room_night', reason: '两家同城同类房型价格的中位数' };
  const input = { ...props, evidence: [{ sourceId: first.sourceId, amount: first.price, quote: first.quote }, { sourceId: second.id, amount: 85, quote: second.content }] };
  const oldSample = hotelPriceSamples(trip).find(sample => sample.sourceId === first.sourceId)!;
  const adopted = selectHotelCandidate(trip, 'h0', 0);
  const estimate = hotelEstimateUpdate(adopted, input);
  applyHotelPriceUpdate(adopted, estimate);
  const committed = selectHotelCandidate(adopted, 'h0', 0);
  const segmented = structuredClone(committed);
  const stay = { checkIn: props.checkIn, checkOut: props.checkOut, city: '秦皇岛' };
  segmented.plan.stay.segments = [stay];
  segmented.plan.bookings = segmented.plan.bookings.filter(booking => booking.id !== 'h1');
  const before = hotelDecisionInputKey(segmented, staySegmentKey(stay));
  const newer = datedOffer(committed, 'peer-conflict', 125, -5000, '&channel=other', 'h1:0');
  segmented.sources = committed.sources;
  expect(hotelDecisionInputKey(segmented, staySegmentKey(stay))).not.toBe(before);
  const reopened = parseSavedTrip(JSON.parse(JSON.stringify(committed)));
  const target = hotelCandidates(reopened).find(candidate => candidate.key === 'h0:0')!;
  expect(target.option.price).toBe(75);
  expect(reopened.plan.budget.find(row => row.category === '住宿')?.amount).toBe(225);
  expect(target.option.estimate?.evidence).toEqual(estimate.estimate?.evidence);
  expect(hotelQuoteConcerns(reopened, target)[0]).toMatchObject({ sampleRoom: '商务标准间', query: { propertyId: '12346' }, issue: expect.stringContaining('不同含税总价') });
  expect(hotelAdoptionProjection(reopened, target)).toBeNull();
  expect(() => selectHotelCandidate(reopened, 'h0', 0)).toThrow('住宿估算样本待核对');
  expect(() => applyHotelPriceUpdate(reopened, estimate, true)).toThrow('住宿估算样本待核对');
  expect(() => hotelEstimateUpdate(reopened, input)).toThrow('住宿估算样本待核对');
  expect(() => hotelEstimateUpdate(reopened, { ...props, sampleIds: [oldSample.id] })).toThrow('价格样本不可用');
  expect(hotelPriceSamples(reopened).filter(sample => [first.sourceId, newer.sourceId].includes(sample.sourceId))).toEqual([]);
  expect(tripMarkdown(reopened)).toContain('估算样本 商务标准间');
  const unconfirmed = structuredClone(reopened.plan);
  expect(withholdDisputedHotelPrices(unconfirmed, reopened.sources, reopened.draft, [])).toBe(true);
  expect(unconfirmed.bookings.find(booking => booking.id === 'h0')?.options[0]).toMatchObject({ price: null, estimate: estimate.estimate });
  const protectedPlan = structuredClone(reopened.plan);
  withholdDisputedHotelPrices(protectedPlan, reopened.sources, reopened.draft, ['h0']);
  expect(protectedPlan.bookings.find(booking => booking.id === 'h0')?.options[0].price).toBe(75);
});

it('同一页面改价只排除旧样本，其他入住日、房型与可辨别的费率仍能使用', () => {
  const trip = fixture();
  const first = datedOffer(trip, 'sample-old', 75, -10000);
  const updated = datedOffer(trip, 'sample-new', 90, -5000, '&utm_source=refresh');
  expect(hotelPriceSamples(trip).filter(sample => sample.sourceId.startsWith('sample-')).map(sample => sample.sourceId)).toEqual([updated.sourceId]);
  const independent = datedOffer(trip, 'sample-other', 110, -2000, '&channel=other');
  trip.sources.find(source => source.id === updated.sourceId)!.content += '，无早\n商务标准间 每间每晚 ¥130，已含税费和服务费，含双早\n高级大床房 每间每晚 ¥140，已含税费和服务费';
  trip.sources.find(source => source.id === independent.sourceId)!.content += '，无早';
  const otherDay = datedOffer(trip, 'sample-other-day', 170, -1000);
  const otherDaySource = trip.sources.find(source => source.id === otherDay.sourceId)!;
  const query = { ...otherDaySource.hotelContext!.requested, checkIn: '2026-11-12' };
  otherDaySource.hotelContext = { requested: query, observed: query, matched: true };
  otherDaySource.url = hotelQueryUrl(query);
  const samples = hotelPriceSamples(trip).filter(sample => sample.sourceId.startsWith('sample-'));
  expect(samples.map(sample => [sample.sourceId, sample.room, sample.amount])).toEqual([
    [updated.sourceId, '商务标准间', 130], [updated.sourceId, '高级大床房', 140], [otherDay.sourceId, '商务标准间', 170],
  ]);
  expect(() => applyHotelPriceUpdate(trip, { ...first, kind: 'reference' })).toThrow('住宿估算样本待核对');
});

it('只有新增的冲突原文时，也能从补查任务保存到正式证据记录', async () => {
  const trip = fixture(), existing = datedOffer(trip, 'previous-receipt', 75, -10000, '&channel=alternate');
  const query = hotelQuery(trip, 'h0:0', actualStayWindows(trip)[0]);
  let chats = 0;
  request.mockImplementation(async (operation: string) => operation === 'read_page' ? {
    url: hotelQueryUrl(query), title: '携程新的含税价', content: '商务标准间 每间每晚 ¥110，已含税费和服务费', hotelSelection: query,
  } : ++chats === 1 ? completion('open_hotel_window', { key: 'h0:0', windowIndex: 0 }) : completion('submit_hotel_evidence', { updates: [], gaps: [] }));
  const result = await generateTrip(trip.draft, settings, signal(), () => {}, trip, { operation: 'hotel_evidence', bookingIds: ['h0'], instruction: '重新核对含税房价' });
  expect(result.lastAdjustment).toMatchObject({ status: 'partial', disposition: 'committed' });
  expect(result.plan.budget).toEqual(trip.plan.budget);
  expect(result.sources.find(source => source.id === existing.sourceId)?.content).toBe(existing.quote);
  expect(result.sources.some(source => source.title === '携程新的含税价')).toBe(true);
  expect(result.checks.some(check => check.code === 'hotel_quote_review')).toBe(true);
});

it('整段含税总额与等值每晚价可以对账，其他人数的页面不参与冲突比较', () => {
  const trip = fixture();
  const a = datedOffer(trip, 'nightly', 75, -10000);
  const b = datedOffer(trip, 'full', 225, -5000, '&channel=public');
  trip.sources.find(source => source.id === b.sourceId)!.content = '商务标准间 全程含税总价 ¥225';
  const wrong = datedOffer(trip, 'two-adults', 160, -2000, '&channel=another');
  trip.sources.find(source => source.id === wrong.sourceId)!.hotelContext!.observed.adults = 2;
  applyHotelPriceUpdate(trip, a);
  const candidate = hotelCandidates(trip).find(value => value.key === 'h0:0')!;
  expect(hotelQuoteConcerns(trip, candidate)).toEqual([]);
  expect(scopedHotelRoomQuotes(candidate.booking, candidate.option, trip.sources, trip.draft, actualStayWindows(trip)[0])?.current.map(offer => offer.totalMinor)).toEqual([22500, 22500]);
  expect(candidate.option.priceScope).toBe('trip_quote');
});

it('明确有早与无早是不同费率，房费和退改不能跨费率拼接', () => {
  const trip = fixture();
  const a = datedOffer(trip, 'variants', 75);
  const low = '商务标准间 每间每晚 ¥75，已含税费和服务费，无早，不可取消';
  const high = '商务标准间 每间每晚 ¥110，已含税费和服务费，含双早，入住当天18:00前免费取消';
  trip.sources.find(source => source.id === a.sourceId)!.content = `${low}\n${high}`;
  expect(() => applyHotelPriceUpdate(trip, { ...a, quote: low, taxQuote: low, cancellationQuote: high })).toThrow('同一房型费率');
  applyHotelPriceUpdate(trip, { ...a, quote: low, taxQuote: low, cancellationQuote: low });
  const candidate = hotelCandidates(trip).find(value => value.key === 'h0:0')!;
  expect(hotelQuoteConcerns(trip, candidate)).toEqual([]);
  expect(candidate.option.price).toBe(75);
});

it('六天夜车行程只按实际三晚构建日期，人数和间数进入请求', () => {
  const trip = fixture();
  expect(actualStayWindows(trip)).toEqual([{ checkIn: '2026-11-11', checkOut: '2026-11-14', nights: 3, city: '秦皇岛' }]);
  const query = hotelQuery(trip, 'h1:0', actualStayWindows(trip)[0]);
  expect(query).toMatchObject({ adults: 1, rooms: 1 });
  expect(hotelQueryUrl(query)).toContain('checkout=2026-11-14'); expect(hotelQueryUrl(query)).toContain('adult=1');
  trip.draft.travelers = 5; trip.draft.roomCount = 3;
  expect(hotelQuery(trip, 'h1:0', actualStayWindows(trip)[0])).toMatchObject({ adults: 5, rooms: 3 });
});

it('结构化住宿日期支持跨城和中断，校验晚数、越界和重叠', () => {
  const trip = fixture(); trip.plan.stay.segments = [{ checkIn: '2026-11-11', checkOut: '2026-11-13', city: '甲城' }, { checkIn: '2026-11-14', checkOut: '2026-11-15', city: '乙城' }];
  expect(actualStayWindows(trip).map(window => window.nights)).toEqual([2, 1]);
  trip.plan.stay.segments[1].checkIn = '2026-11-12';
  expect(checkPlan(trip.plan, trip.draft).filter(check => check.severity === 'error').map(check => check.message).join()).toMatch(/重叠/);
});

it('只补查酒店绕过整份规划，资料写入候选，车票门票和每日安排逐字段不变', async () => {
  const trip = fixture(), before = structuredClone(trip);
  request.mockResolvedValue(completion('submit_hotel_evidence', { updates: [update(), update('h0:0')], gaps: ['仅取得参考，指定日库存未确认'] }));
  const result = await generateTrip(trip.draft, settings, signal(), () => {}, trip, { operation: 'hotel_evidence', instruction: '更新候选价格资料' });
  expect(request).toHaveBeenCalledTimes(1);
  expect(result.plan.days).toEqual(before.plan.days); expect(result.plan.budget).toEqual(before.plan.budget); expect(result.draft).toEqual(before.draft);
  expect(result.plan.bookings.filter(booking => booking.category !== 'hotel')).toEqual(before.plan.bookings.filter(booking => booking.category !== 'hotel'));
  expect(hotelCandidates(result).find(candidate => candidate.key === 'h1:0')?.option).toMatchObject({ price: 75, priceType: 'estimate', observedPrice: { price: 75 } });
  expect(result.plan.stay).toEqual(before.plan.stay); expect(result.placeLookups).toEqual(before.placeLookups); expect(trip).toEqual(before);
  const tools = JSON.stringify(request.mock.calls[0][1]); expect(tools).not.toContain('evaluate_budget'); expect(tools).not.toContain('applyAdjustmentPatch');
  expect(parseSavedTrip(result).plan.bookings.find(booking => booking.id === 'h1')?.options[0].observedPrice?.price).toBe(75);
  if (process.env.SHITU_QA_FIXTURE === '1') {
    const ui = structuredClone(result); ui.id = 'qa-hotel-evidence-0324'; ui.kind = 'ai'; ui.plan.title = '验收样本 · 酒店资料局部更新';
    ui.plan.bookings.forEach(booking => { booking.imageRefs = []; booking.options.forEach(option => { option.imageRefs = []; }); });
    ui.sources.forEach(source => { source.images = []; });
    writeFileSync('artifacts/hotel-evidence-0324-ui.json', JSON.stringify(ui, null, 2));
  }
});

it('新查价格不会悄悄改已采用估算，主动采用后预算按原三晚同步', async () => {
  const trip = fixture(); request.mockResolvedValue(completion('submit_hotel_evidence', { updates: [update('h0:0')], gaps: [] }));
  const result = await generateTrip(trip.draft, settings, signal(), () => {}, trip, { operation: 'hotel_evidence', instruction: '核价' });
  expect(hotelCandidates(result).find(candidate => candidate.key === 'h0:0')?.option).toMatchObject({ price: 69, priceType: 'estimate', observedPrice: { price: 75 } });
  expect(result.plan.budget).toEqual(trip.plan.budget);
  const candidate = hotelCandidates(result).find(candidate => candidate.key === 'h0:0')!;
  const preview = hotelAdoptionProjection(result, candidate);
  const adopted = selectHotelCandidate(result, 'h0', 0);
  expect(preview?.total).toBe(adopted.plan.budget.reduce((sum, row) => sum + (row.amount || 0), 0));
  expect(adopted.routeNeedsReview).toBe(trip.routeNeedsReview); expect(adopted.localChange?.pending).toEqual([]);
  expect(adopted.plan.budget.find(row => row.category === '住宿')?.amount).toBe(225);
  expect(adopted.plan.stay.nights).toBe(3); expect(adopted.plan.bookings.filter(booking => booking.category !== 'hotel')).toEqual(trip.plan.bookings.filter(booking => booking.category !== 'hotel'));
});

it.each(['网络中断', '额度用完', '返回格式错误'])('失败或缺少提交时原选择和账本不被清空：%s', async message => {
  const trip = fixture(); request.mockRejectedValue(new Error(message));
  const result = await generateTrip(trip.draft, settings, signal(), () => {}, trip, { operation: 'hotel_evidence', instruction: '核价' })
  expect(result.plan).toEqual(trip.plan); expect(result.draft).toEqual(trip.draft);
  expect(result.updatedAt).toBe(trip.updatedAt);
  expect(result.lastAdjustment).toMatchObject({ status: 'unchanged', disposition: 'rejected', afterTotal: 1000 });
});

it('模型试图越界提交其他行程字段时整批拒绝，不采用其中的价格', async () => {
  const trip = fixture(); request.mockResolvedValue(completion('submit_hotel_evidence', { updates: [update()], gaps: [], days: [] }));
  const result = await generateTrip(trip.draft, settings, signal(), () => {}, trip, { operation: 'hotel_evidence', instruction: '核价' });
  expect(result.plan).toEqual(trip.plan); expect(result.lastAdjustment?.disposition).toBe('rejected');
});

it('一个房型证据无效使整批价格提案不提交，不出现半写入状态', async () => {
  const trip = fixture(); request.mockResolvedValue(completion('submit_hotel_evidence', { updates: [update(), update('h0:0', { price: 80 })], gaps: [] }));
  const result = await generateTrip(trip.draft, settings, signal(), () => {}, trip, { operation: 'hotel_evidence', instruction: '核价' });
  expect(result.plan).toEqual(trip.plan); expect(result.lastAdjustment?.disposition).toBe('rejected');
});

it.each([
  { sourceId: 'H0' }, { price: 80 }, { quote: '别的双床房 每间每晚 ¥75' }, { sourceId: '不存在' },
])('拒绝借用其他酒店、房型、金额或不存在的证据：%j', extra => {
  const trip = fixture(); expect(() => applyHotelPriceUpdate(trip, update('h1:0', extra))).toThrow();
  expect(hotelCandidates(trip).find(candidate => candidate.key === 'h1:0')?.option.price).toBeNull();
});

it('押金不是房费，过期价格不可标成新查价格', () => {
  const trip = fixture(); trip.sources[1].content += '\n商务标准间 可退押金 ¥100';
  expect(() => applyHotelPriceUpdate(trip, update('h1:0', { price: 100, quote: '商务标准间 可退押金 ¥100' }))).toThrow('押金');
  trip.sources[1].queriedAt = new Date(Date.now() - 3 * 3600000).toISOString();
  expect(() => applyHotelPriceUpdate(trip, update())).toThrow('过期');
});

it('可退押金作为垫付款保留，不误加到住宿消费预计总额', () => {
  const trip = fixture(), option = trip.plan.bookings.find(booking => booking.id === 'h0')!.options[0];
  option.extras = [{ label: '可退押金', unitPrice: 100, quantity: 1 }, { label: '必付清洁费', unitPrice: 10, quantity: 1 }];
  expect(hotelTotal(option, trip.draft, 3)).toBe(217);
});

it('主动采用已保存的估算无需重新请求接口，过期参考明确保留日期属性', () => {
  const trip = fixture(); applyHotelPriceUpdate(trip, update());
  trip.sources[1].queriedAt = new Date(Date.now() - 5 * 3600000).toISOString();
  const next = selectHotelCandidate(trip, 'h1', 0);
  expect(next.plan.bookings.find(booking => booking.id === 'h1')?.options[0]).toMatchObject({ price: 75, priceType: 'estimate', priceScope: 'stale_reference' });
  expect(request).not.toHaveBeenCalled();
});

it('日期、人数、间数都必须来自实际控件；URL正确仍不足以认定指定日含税价', () => {
  const trip = fixture(), query = hotelQuery(trip, 'h1:0', actualStayWindows(trip)[0]);
  const value = update('h1:0', { kind: 'trip_quote', taxQuote: '商务标准间 每间每晚 ¥75，已含税费和服务费', cancellationQuote: '商务标准间 入住当天18:00前免费取消' });
  trip.sources[1].url = hotelQueryUrl(query);
  expect(() => applyHotelPriceUpdate(trip, value)).toThrow('实际入住日');
  for (const observed of [{ ...query, adults: 2 }, { ...query, rooms: 2 }, { ...query, checkIn: '2026-10-26' }, { ...query, checkOut: '2026-11-15' }]) {
    trip.sources[1].hotelContext = { requested: query, observed, matched: true };
    expect(() => applyHotelPriceUpdate(trip, value)).toThrow('未匹配');
  }
  trip.sources[1].hotelContext = { requested: query, observed: query, matched: true };
  applyHotelPriceUpdate(trip, value);
  expect(hotelCandidates(trip).find(candidate => candidate.key === 'h1:0')?.option).toMatchObject({ price: 75, priceScope: 'trip_quote', hotelQuote: { adults: 1, checkIn: '2026-11-11', checkOut: '2026-11-14' } });
  expect(parseSavedTrip(JSON.parse(JSON.stringify(trip))).plan.bookings.find(booking => booking.id === 'h1')?.options[0].hotelQuote).toEqual(hotelCandidates(trip).find(candidate => candidate.key === 'h1:0')?.option.hotelQuote);
});

it('没有含税依据或免费取消截止时间就不能当作指定条件已核实', () => {
  const trip = fixture(), query = hotelQuery(trip, 'h1:0', actualStayWindows(trip)[0]);
  trip.sources[1].hotelContext = { requested: query, observed: query, matched: true };
  expect(() => applyHotelPriceUpdate(trip, update('h1:0', { kind: 'trip_quote' }))).toThrow('含税');
  trip.sources[1].content += '\n商务标准间 免费取消';
  expect(() => applyHotelPriceUpdate(trip, update('h1:0', { kind: 'trip_quote', taxQuote: '商务标准间 每间每晚 ¥75，已含税费和服务费', cancellationQuote: '商务标准间 免费取消' }))).toThrow('截止');
});

it('查询新日期跳过旧网页缓存，保存实际条件及证据到可恢复检查点', async () => {
  const trip = fixture(); const query = hotelQuery(trip, 'h1:0', actualStayWindows(trip)[0]);
  request.mockImplementation(async (operation: string) => operation === 'read_page' ? { title: '测试1酒店', url: hotelQueryUrl(query), content: trip.sources[1].content, hotelSelection: { ...query, adults: 2 }, engine: 'test' } : completion('submit_hotel_evidence', { updates: [], gaps: ['实际页面仍为2成人'] }));
  const research = new ResearchSession(settings, signal(), () => {}); research.sources = trip.sources;
  const response = await research.execute('open_page', { url: hotelQueryUrl(query), hotelQuery: query }) as { sourceId: string };
  expect(request).toHaveBeenCalledTimes(1); expect(research.sources.find(source => source.id === response.sourceId)?.hotelContext).toMatchObject({ matched: false, observed: { adults: 2 } });
  const run = newPlanningRun(trip.draft, 'restore-hotel', trip, { operation: 'hotel_evidence', instruction: '核价' });
  run.hotelEvidence = { proposal: { updates: [], gaps: ['实际页面仍为2成人'] } }; run.mode = 'hotel_evidence';
  expect(planningRunSchema.parse(run).input).toMatchObject({ operation: 'hotel_evidence' });
});

it('对话意图识别也能路由到同一酒店工具路径，采用实际住宿上下文', async () => {
  const trip = fixture(); request.mockResolvedValueOnce({ choices: [{ message: { content: JSON.stringify({ operation: 'hotel_evidence', instruction: '更新酒店资料', requirements: {}, acceptance: ['酒店金额有依据'] }) } }] }).mockResolvedValueOnce(completion('submit_hotel_evidence', { updates: [update()], gaps: [] }));
  const result = await generateTrip(trip.draft, settings, signal(), () => {}, trip, '请看看这几家房间的价格信息');
  expect(request).toHaveBeenCalledTimes(2); expect(JSON.stringify(request.mock.calls[0][1])).toContain('实际住宿窗口');
  expect(result.plan.days).toEqual(trip.plan.days); expect(result.lastAdjustment?.operation).toBe('hotel_evidence');
});

it('模型不返回明确操作范围时停止，而不是默认整份重规划', async () => {
  const trip = fixture(); request.mockResolvedValue({ choices: [{ message: { content: JSON.stringify({ instruction: '更新资料', requirements: {}, acceptance: ['补查酒店'] }) } }] });
  await expect(generateTrip(trip.draft, settings, signal(), () => {}, trip, '补查酒店资料')).rejects.toThrow('操作范围');
  expect(request).toHaveBeenCalledTimes(1);
});

it('只取得退改政策时也保存对应参考，不要求捏造一个新价格才能提交', async () => {
  const trip = fixture();
  request.mockResolvedValue(completion('submit_hotel_evidence', { updates: [], policies: [{ key: 'h1:0', sourceId: 'H1', scope: 'room', quote: '商务标准间 入住当天18:00前免费取消' }], gaps: ['指定日期适用性尚未核实'] }));
  const result = await generateTrip(trip.draft, settings, signal(), () => {}, trip, { operation: 'hotel_evidence', instruction: '补查退改' });
  const option = result.plan.bookings.find(booking => booking.id === 'h1')!.options[0];
  expect(option.price).toBeNull(); expect(option.policyObservation).toMatchObject({ scope: 'room', dateBound: false });
  expect(option.cancellation).toContain('未证明本次日期适用');
  expect(parseSavedTrip(JSON.parse(JSON.stringify(result))).plan.bookings.find(booking => booking.id === 'h1')?.options[0].policyObservation).toEqual(option.policyObservation);
  expect(result.lastAdjustment?.disposition).toBe('committed'); expect(result.plan.budget).toEqual(trip.plan.budget);
});

it('证据合并和恢复不吞掉同一酒店不同日期的页面，不重新编号价格引用', () => {
  const trip = fixture(), old = trip.sources[1], query = hotelQuery(trip, 'h1:0', actualStayWindows(trip)[0]);
  const newer: Source = { ...old, id: 'S99', url: hotelQueryUrl(query), hotelContext: { requested: query, observed: {}, matched: false } };
  const sources = mergeEvidenceSources(trip.sources, [newer]);
  expect(sources.find(source => source.id === 'H1')?.url).toBe(old.url);
  expect(sources.find(source => source.id === 'S99')?.url).toBe(newer.url);
  const restored = mergeEvidenceSources(trip.sources, JSON.parse(JSON.stringify(sources)));
  expect(restored.map(source => [source.id, source.url])).toEqual(sources.map(source => [source.id, source.url]));
  const next = structuredClone(trip); next.sources = restored; applyHotelPriceUpdate(next, update('h1:0', { sourceId: 'S99' }));
  expect(hotelCandidates(next).find(candidate => candidate.key === 'h1:0')?.option.observedPrice?.sourceId).toBe('S99');
  expect(() => mergeEvidenceSources(trip.sources, [{ ...newer, id: 'H1' }])).toThrow('来源编号');
});

it('完整工具回合：新日期页的来源ID写回价格，检查点与往返存档均可复用', async () => {
  const trip = fixture(), original = structuredClone(trip), query = hotelQuery(trip, 'h1:0', actualStayWindows(trip)[0]);
  let chats = 0;
  request.mockImplementation(async (operation: string) => {
    if (operation === 'read_page') return { title: '测试1酒店', url: hotelQueryUrl(query), content: trip.sources[1].content, hotelSelection: query, engine: '接口替身' };
    return ++chats === 1 ? completion('open_hotel_window', { key: 'h1:0', windowIndex: 0 }) : completion('submit_hotel_evidence', { updates: [update('h1:0', { sourceId: 'S3' })], policies: [], gaps: ['含税未核实，采用参考估算'] });
  });
  const run = newPlanningRun(trip.draft, 'new-query-evidence', trip, { operation: 'hotel_evidence', instruction: '更新酒店资料' });
  const result = await generateTrip(trip.draft, settings, signal(), () => {}, trip, run.input, undefined, { run, save: async value => { planningRunSchema.parse(value); } });
  expect(chats).toBe(2); expect(request.mock.calls.filter(call => call[0] === 'read_page')).toHaveLength(1);
  const restored = parseSavedTrip(JSON.parse(JSON.stringify(result))), source = restored.sources.find(source => source.id === 'S3');
  expect(source?.url).toBe(hotelQueryUrl(query));
  expect(source?.hotelContext).toMatchObject({ matched: true, observed: { adults: 1, rooms: 1 } });
  expect(restored.plan.bookings.find(booking => booking.id === 'h1')?.options[0]).toMatchObject({ price: 75, observedPrice: { sourceId: 'S3' } });
  expect(hotelCtripUrl(hotelCandidates(restored).find(candidate => candidate.key === 'h1:0')!, restored)).toBe(hotelQueryUrl(query));
  expect(restored.plan.days).toEqual(original.plan.days); expect(trip).toEqual(original);
  expect(planningRunSchema.parse(run).hotelEvidence?.proposal?.updates[0].sourceId).toBe('S3');
});

it('恢复已验证的参考提案时保留其原时间与旧参考属性，不重新请求模型', async () => {
  const trip = fixture(); trip.sources[1].queriedAt = new Date(Date.now() - 5 * 3600000).toISOString();
  const run = newPlanningRun(trip.draft, 'stored-reference', trip, { operation: 'hotel_evidence', instruction: '核价' });
  run.mode = 'hotel_evidence'; run.hotelEvidence = { proposal: { updates: [update()], gaps: ['已保存的参考资料'] } };
  const result = await generateTrip(trip.draft, settings, signal(), () => {}, trip, run.input, undefined, { run, save: async value => { planningRunSchema.parse(value); } });
  expect(result.plan.bookings.find(booking => booking.id === 'h1')?.options[0]).toMatchObject({ price: 75, priceScope: 'stale_reference', observedPrice: { checkedAt: trip.sources[1].queriedAt } });
  expect(request).not.toHaveBeenCalled();
});

it('恢复时已派发但丢失回执的酒店查询不会自动再次外发', async () => {
  const trip = fixture(), query = hotelQuery(trip, 'h1:0', actualStayWindows(trip)[0]);
  const run = newPlanningRun(trip.draft, 'lost-receipt', trip, { operation: 'hotel_evidence', instruction: '核价' });
  run.mode = 'hotel_evidence'; run.hotelEvidence = { attemptedUrls: [hotelQueryUrl(query)] };
  request.mockResolvedValue(completion('open_hotel_window', { key: 'h1:0', windowIndex: 0 }));
  const saved: unknown[] = [];
  const result = await generateTrip(trip.draft, settings, signal(), () => {}, trip, run.input, undefined, { run, save: async value => { saved.push(planningRunSchema.parse(value)); } });
  expect(request.mock.calls.every(call => call[0] === 'chat')).toBe(true); expect(saved.length).toBeGreaterThan(0);
  expect(result.plan).toEqual(trip.plan); expect(result.lastAdjustment?.disposition).toBe('rejected');
});

it('携程车票和景区页面不会再被整个域名误判为酒店', () => {
  const source = (url: string, title: string) => ({ url, title }) as Source;
  expect(sourceTopic(source('https://trains.ctrip.com/trainbooking/a', '携程'))).toBe('transport');
  expect(sourceTopic(source('https://piao.ctrip.com/ticket/123', '携程门票'))).toBe('ticket');
  expect(sourceTopic(source('https://hotels.ctrip.com/hotels/123.html', '携程'))).toBe('hotel');
  expect(sourceTopic(source('https://www.ctrip.com/', '携程'))).toBe('general');
});

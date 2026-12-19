import { describe, expect, it, vi } from 'vitest';
import { demoTrip } from './demo';
import { bookingOptionSchema } from './types';
import { ctripHotelSessionUrl, enforceCtripHotels, hotelCancellationText, hotelTotal, isCtripUrl, selectHotelCandidate, selectedHotel } from './hotels';
import { BudgetController } from './budget';
import { ResearchSession } from './research';
import { parseSavedTrip } from './storage';
import { checkPlan } from './validation';

const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('../platform/bridge', () => ({ request }));
const setup = () => {
  const trip = demoTrip();
  const base = trip.plan.bookings.find(booking => booking.category === 'hotel')!;
  base.options = [bookingOptionSchema.parse({ name: '标准双床', price: 440, priceType: 'estimate', priceBasis: 'room_night', selected: true })];
  trip.plan.bookings.push({ ...structuredClone(base), id: 'alternate', title: '另一家酒店', options: [bookingOptionSchema.parse({ name: '经济双床', price: 300, priceType: 'estimate', priceBasis: 'room_night', extras: [{ label: '早餐', unitPrice: 20, quantity: 4 }] })] });
  return trip;
};
describe('住宿比较与携程渠道', () => {
  it('只有页面标签、未取得截止条件时不宣称当前房型可免费取消', () => {
    const option = bookingOptionSchema.parse({ name: '大床房', cancellation: '页面有免费取消标签，截止时间未显示', comparison: { cancellationType: 'free' } });
    expect(hotelCancellationText(option)).toBe('取消条件待确认');
    option.cancellation = '入住前一日18:00前免费取消';
    expect(hotelCancellationText(option)).toBe('退改条件仅作参考');
    option.policyObservation = { sourceId: 'S1', quote: '大床房 入住前一日18:00前免费取消', scope: 'room', checkedAt: new Date().toISOString(), dateBound: true };
    expect(hotelCancellationText(option)).toBe('可免费取消');
    option.comparison!.cancellationType = 'non_refundable';
    expect(hotelCancellationText(option)).toBe('退改依据存在冲突，需补查');
  });
  it('只有携程正式域名可作为携程入口，拒绝伪装域名和带凭据链接', () => {
    expect(isCtripUrl('https://m.ctrip.com/webapp/hotel/1.html')).toBe(true);
    for (const url of ['https://ctrip.com.example.com/', 'https://fake-ctrip.com/', 'https://ctrip.com@evil.com/', 'https://booking.com/', 'javascript:alert(1)']) expect(isCtripUrl(url)).toBe(false);
  });
  it('三类手机酒店链接进入相同酒店和日期的已登录桌面页面，不允许私人路径或携带跳转参数', () => {
    for (const [host, id] of [['wap.ctrip.com', '118338405'], ['m.ctrip.com', '106550061'], ['mm.ctrip.com', '968377']]) {
      expect(ctripHotelSessionUrl(`https://${host}/html5/hotel/hoteldetail/${id}.html?checkInDate=2026-11-10&checkOutDate=2026-11-13&adults=1&redirect=https://passport.ctrip.com#private`)).toBe(`https://hotels.ctrip.com/hotels/${id}.html?checkin=2026-11-10&checkout=2026-11-13&adults=1`);
    }
    for (const value of ['https://m.ctrip.com/html5/hotel/hoteldetail/123.html/orders', 'https://m.ctrip.com.evil.example/html5/hotel/hoteldetail/123.html', 'https://user:secret@m.ctrip.com/html5/hotel/hoteldetail/123.html', 'https://passport.ctrip.com/login', 'http://m.ctrip.com/html5/hotel/hoteldetail/123.html']) expect(ctripHotelSessionUrl(value)).toBeUndefined();
  });
  it('旧手机匿名缓存不会挡住显式补查，重新读取桌面页后两类链接复用同一次结果', async () => {
    request.mockReset();
    const mobile = 'https://m.ctrip.com/html5/hotel/hoteldetail/106550061.html', desktop = 'https://hotels.ctrip.com/hotels/106550061.html';
    const session = new ResearchSession({ model: 'deepseek-flash', hasKey: true, hasAmapKey: false, searchEnabled: true }, new AbortController().signal, () => {});
    session.sources = [{ id: 'S16', title: '云息宾馆', url: mobile, state: 'read', kind: 'web', content: '商务标准间 登录看低价', excerpt: '', queriedAt: new Date().toISOString(), engine: 'Windows WebView2' }];
    session.topics.set('S16', 'hotel');
    session.completedCalls[`open_page:${JSON.stringify({ url: mobile })}`] = { sourceId: 'S16', passages: '登录看低价' };
    request.mockResolvedValue({ title: '云息宾馆', url: desktop, content: '商务标准间 每晚¥128，参考日期待核对', links: [] });
    await session.execute('open_page', { url: mobile });
    await session.execute('open_page', { url: desktop });
    expect(request).toHaveBeenCalledTimes(1); expect(request.mock.calls[0][1]).toEqual({ url: desktop });
    expect(session.sources.find(source => source.url === desktop)?.content).toContain('¥128');
    expect(session.topics.get(session.sources.find(source => source.url === desktop)!.id)).toBe('hotel');
  });
  it('点击换酒店立即同步房费、附加费、每日住宿与预算账本，并保留原始行程', () => {
    const trip = setup(), before = JSON.stringify(trip), next = selectHotelCandidate(trip, 'alternate', 0);
    expect(JSON.stringify(trip)).toBe(before);
    expect(selectedHotel(next)?.booking.id).toBe('alternate');
    expect(next.plan.budget.find(row => row.category === '住宿')?.amount).toBe(680);
    expect(next.plan.budgetStrategy?.allocations.find(row => row.category === 'lodging')?.selected).toBe(680);
    expect(next.plan.days.flatMap(day => day.items).filter(item => item.category === 'hotel').every(item => item.location === '另一家酒店')).toBe(true);
    expect(next.routeNeedsReview).toBe(true);
    const restored = parseSavedTrip(JSON.parse(JSON.stringify(next)));
    expect(restored.routeNeedsReview).toBe(true);
    expect(selectedHotel(restored)?.booking.id).toBe('alternate');
    expect(restored.plan.budget.find(row => row.category === '住宿')?.amount).toBe(680);
    expect(next.localChange).toMatchObject({ kind: 'hotel_selection', baseUpdatedAt: trip.updatedAt, bookingId: 'alternate', optionIndex: 0, pending: ['map_connections', 'travel_times'] });
    expect(parseSavedTrip(next).localChange).toEqual(next.localChange);
  });
  it('过时页面不能覆盖后来保存的选择；酒店切换不触发模型和地图调用', () => {
    const trip = setup(); request.mockClear();
    expect(() => selectHotelCandidate(trip, 'alternate', 0, '2000-01-01T00:00:00.000Z')).toThrow('行程已更新');
    const originalActivities = trip.plan.days.map(day => day.items.filter(item => item.category !== 'hotel'));
    const next = selectHotelCandidate(trip, 'alternate', 0);
    expect(next.plan.days.map(day => day.items.filter(item => item.category !== 'hotel'))).toEqual(originalActivities);
    expect(next.localChange?.affectedDays.length).toBeGreaterThan(0); expect(request).not.toHaveBeenCalled();
  });
  it('重复切换酒店不会叠加同一检查提示，也不保留已经消失的旧计划错误', () => {
    const trip = setup(); trip.checks = checkPlan(trip.plan, trip.draft);
    trip.checks.push({ severity: 'warning', message: '网页资料核价未完成' });
    const alternate = selectHotelCandidate(trip, 'alternate', 0);
    const restored = selectHotelCandidate(alternate, trip.plan.bookings.find(value => value.category === 'hotel')!.id, 0);
    expect(new Set(restored.checks.map(check => check.message)).size).toBe(restored.checks.length);
    expect(restored.checks.filter(check => check.message === '网页资料核价未完成')).toHaveLength(1);
  });
  it('未知房价可选择但不显示免费，不把其他平台报价标为携程报价', () => {
    const trip = setup(), option = trip.plan.bookings.find(booking => booking.id === 'alternate')!.options[0];
    option.price = null; option.priceType = 'unknown';
    const next = selectHotelCandidate(trip, 'alternate', 0);
    expect(selectedHotel(next)?.total).toBeNull();
    expect(next.plan.budget.find(row => row.category === '住宿')?.amount).toBeNull();
    expect(hotelTotal({ ...option, price: 100, priceBasis: 'unknown' }, trip.draft)).toBeNull();
    option.price = 100; option.priceType = 'page'; option.url = 'https://www.booking.com/hotel/1';
    enforceCtripHotels(trip.plan, trip.sources);
    expect(option.url).toBe(''); expect(option.price).toBeNull(); expect(option.priceType).toBe('unknown');
  });
  it('已有酒店预订时不能直接覆盖；手动选择超预算酒店仍保留并标差额', () => {
    const trip = setup(); trip.bookedIds = ['demo-hotel'];
    expect(() => selectHotelCandidate(trip, 'alternate', 0)).toThrow('已有酒店');
    trip.bookedIds = []; trip.plan.bookings.find(booking => booking.id === 'alternate')!.options[0].price = 9000;
    const next = selectHotelCandidate(trip, 'alternate', 0);
    expect(selectedHotel(next)?.booking.id).toBe('alternate');
    expect(next.checks.some(check => check.message.includes('比目标预算'))).toBe(true);
  });
  it('酒店搜索自动限定携程并过滤其他平台，随后实际读取携程正文', async () => {
    request.mockReset();
    const session = new ResearchSession({ model: 'deepseek-flash', hasKey: true, hasAmapKey: false, searchEnabled: true }, new AbortController().signal, () => {}, new BudgetController(demoTrip().draft));
    request.mockResolvedValueOnce({ results: [{ title: '携程酒店', url: 'https://hotels.ctrip.com/hotels/12345.html' }, { title: '其他平台', url: 'https://www.booking.com/hotel/1' }] });
    await session.execute('web_search', { query: '杭州酒店 440元以内', topic: 'hotel' });
    expect(request.mock.calls[0][1].query).toContain('site:ctrip.com');
    expect(session.sources).toHaveLength(1);
    request.mockResolvedValueOnce({ title: '酒店房型', content: '双床房 ￥388，入住日期及取消条件请核对详情', links: [] });
    await session.execute('open_page', { url: session.sources[0].url });
    expect(session.sources[0].state).toBe('read');
  });
});

import { afterEach, expect, it, vi } from 'vitest';
import * as bridge from '../platform/bridge';
import { assistantBrowser } from './assistant-browser';
import { demoTrip } from './demo';
import { applyUserHotelSelection, discoverWorkspaceHotels, verifySingleHotel, type WorkspaceHotelItem } from './hotel-workspace';

vi.mock('../platform/bridge', async importOriginal => ({
  ...await importOriginal<typeof bridge>(),
  desktop: true,
  assistantBrowserOpen: vi.fn(),
  assistantBrowserScroll: vi.fn(async () => ({})),
  assistantBrowserSnapshot: vi.fn(),
  assistantBrowserSetMode: vi.fn(async () => ({})),
}));

const url = 'https://hotels.ctrip.com/hotels/123456.html';
const stay = { checkIn: '2026-12-20', checkOut: '2026-12-24' };
const page = { url, title: '泉州测试酒店', text: '豪华大床房\n四晚合计 ¥1280\n预订',
  needsTakeover: false, takeoverReason: '', readyState:'complete', scrollY:0, scrollHeight:0,
  viewportHeight:800, images:[], elements:[] };
const open = { ...page, visible:false, snapshot:page };
const item = {name:page.title, url, ctripId:'123456'} as WorkspaceHotelItem;
function fixture() {
  const trip = structuredClone(demoTrip());
  trip.draft.destination = '泉州';
  trip.plan.stay.segments = [{ ...stay, city:'泉州' }];
  trip.plan.stay.nights = 4;
  trip.plan.bookings = [];
  return trip;
}
const verify = (trip = fixture()) => verifySingleHotel(trip, item, { signal:new AbortController().signal });
afterEach(async () => {
  await assistantBrowser.stop();
  vi.resetAllMocks();
});

it('日期网址以及没有条件的页面都不能替代页面已选条件', async () => {
  vi.mocked(bridge.assistantBrowserOpen).mockResolvedValue(open);
  for (const address of [url, url+'?checkin=2026-12-20&checkout=2026-12-24&adult=2&crn=1']) {
    vi.mocked(bridge.assistantBrowserSnapshot).mockResolvedValue({...page,url:address});
    const trip = fixture();
    const source = await verify(trip);
    expect(source.hotelContext?.matched).toBe(false);
    trip.sources = [source];
    expect(discoverWorkspaceHotels(trip)[0].priceType).toBe('estimate');
  }
});

it('匹配控件后，四晚价格从网页到预算只计算一次', async () => {
  vi.mocked(bridge.assistantBrowserOpen).mockResolvedValue(open);
  vi.mocked(bridge.assistantBrowserSnapshot).mockResolvedValue({...page,hotelSelection:{...stay,adults:2,rooms:1}});
  const trip = fixture();
  trip.sources = [await verify(trip)];
  const hotel = discoverWorkspaceHotels(trip)[0];
  expect(hotel).toMatchObject({nightlyPrice:320,totalPrice:1280,priceType:'page'});
  const saved = applyUserHotelSelection(trip,{name:hotel.name, roomName:hotel.roomName, nightlyPrice:hotel.nightlyPrice, url});
  expect(saved.plan.budget.find(r=>/住宿/.test(r.category))?.amount).toBe(1280);
});

it('验证仍未完成时再次暂停，继续后重新读取', async () => {
  const gate = {...open,needsTakeover:true};
  vi.mocked(bridge.assistantBrowserOpen).mockResolvedValueOnce(gate).mockResolvedValueOnce(gate).mockResolvedValue(open);
  vi.mocked(bridge.assistantBrowserSnapshot).mockResolvedValue(page);
  const pending = verify();
  for(let i=1;i<=2;i++) {
    await vi.waitFor(()=>expect(assistantBrowser.getSnapshot().mode).toBe('takeover'));
    expect(bridge.assistantBrowserOpen).toHaveBeenCalledTimes(i);
    expect(bridge.assistantBrowserScroll).not.toHaveBeenCalled();
    await assistantBrowser.resume();
  }
  await expect(pending).resolves.toMatchObject({state:'read'});
});

it('打开途中停止后，迟到的结果不能继续滚动或写回', async () => {
  vi.mocked(bridge.assistantBrowserOpen).mockImplementationOnce(async () => {
    await assistantBrowser.stop();
    return open;
  });
  await expect(verify()).rejects.toMatchObject({name:'AbortError'});
  expect(bridge.assistantBrowserScroll).not.toHaveBeenCalled();
});

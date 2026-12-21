import { describe, expect, it } from 'vitest';
import { demoTrip } from './demo';
import { parseSavedTrip } from './storage';
import {
  applySearchedHotelsToTrip,
  applyUserHotelSelection,
  discoverWorkspaceHotels,
  extractHotelDossier,
  isPlaceholderHotelName,
  parseAllReadCtripRooms,
  parseReadCtripRoomPrice,
} from './hotel-workspace';
import { rankDiscoveredHotels } from './research';

describe('hotel-workspace discovery & user selection', () => {
  it('identifies generic placeholder hotel names accurately', () => {
    expect(isPlaceholderHotelName('苏州姑苏区中档酒店（携程候选待选）')).toBe(true);
    expect(isPlaceholderHotelName('新街口—张府园一带酒店（待携程选定具体酒店）')).toBe(true);
    expect(isPlaceholderHotelName('及远居精品民宿(苏州平江路拙政园店)')).toBe(false);
  });

  it('extracts, deduplicates, and area-ranks real hotels discovered in trip.sources', () => {
    const trip = structuredClone(demoTrip());
    trip.kind = 'ai';
    trip.draft.destination = '苏州';
    trip.plan.stay = {
      area: '姑苏区园路—平江路一带',
      reason: '拙政园与平江路步行可达',
      nightlyBudget: 500,
      nights: 1,
      segments: [{ checkIn: '2026-12-26', checkOut: '2026-12-27', city: '苏州', bookingId: 'H1', optionIndex: 0 }],
    };
    trip.plan.bookings = [{
      id: 'H1',
      title: '苏州姑苏区中档酒店（携程候选待选）',
      category: 'hotel',
      priority: 'high',
      when: '尽早预订',
      channel: '携程',
      strategy: '',
      url: 'https://hotels.ctrip.com/',
      alternative: '',
      sourceIds: [],
      options: [{
        name: '古城双人房（待核）',
        price: null,
        priceText: '',
        priceType: 'unknown',
        priceBasis: 'room_night',
        detail: '',
        url: 'https://hotels.ctrip.com/',
        cancellation: '',
        conditions: '',
        appliesTo: '',
        evidence: '',
        sourceIds: [],
        selected: true,
      }],
    }];
    trip.sources = [
      {
        id: 'S1',
        title: '携程酒店-苏州相城套房假日酒店预订-【携程旅行手机版】',
        url: 'https://m.ctrip.com/html5/hotel/hoteldetail/134008527.html#1',
        state: 'discovered',
        kind: 'web',
        queriedAt: '2026-12-13T00:00:00Z',
        excerpt: '苏州相城套房假日酒店 2026年开业 免费取消 含早餐',
      },
      {
        id: 'S2',
        title: '携程酒店-及远居精品民宿(苏州平江路拙政园店)预订-【携程旅行手机版】',
        url: 'https://m.ctrip.com/html5/hotel/hoteldetail/121052396.html#1',
        state: 'discovered',
        kind: 'web',
        queriedAt: '2026-12-13T00:00:00Z',
        excerpt: '及远居精品民宿(苏州平江路拙政园店) 2024年开业 “位置超级赞，在狮子林斜对面” 4.8 大床房 免费取消',
      },
      {
        id: 'S3',
        title: '及远居精品民宿(苏州平江路拙政园店)',
        url: 'https://hotels.ctrip.com/hotels/121052396.html',
        state: 'read',
        kind: 'web',
        queriedAt: '2026-12-13T00:00:00Z',
        excerpt: '及远居精品民宿(苏州平江路拙政园店) 免费取消',
      },
    ];

    const list = discoverWorkspaceHotels(trip);
    expect(list).toHaveLength(2);
    // Pingjiang Road hotel ranks first because it matches stay.area
    expect(list[0].name).toBe('及远居精品民宿(苏州平江路拙政园店)');
    expect(list[0].areaMatched).toBe(true);
    expect(list[0].rating).toBe('4.8 分');
    expect(list[0].yearTag).toBe('2024年开业');
    expect(list[0].freeCancel).toBe(true);
    // Verified desktop read source keeps direct dated desktop URL; mobile-only source uses safe dated search URL
    expect(list[0].url).toContain('https://hotels.ctrip.com/hotels/121052396.html');
    expect(list[1].url).toContain('https://hotels.ctrip.com/hotels/list?');
    expect(list[1].url).toContain('checkin=2026-12-26');
  });

  it('replaces placeholder hotel booking and syncs lodging budget when user adopts or records a hotel', () => {
    const trip = structuredClone(demoTrip());
    trip.kind = 'ai';
    trip.draft.travelers = 2;
    trip.draft.roomCount = 1;
    trip.plan.stay = {
      area: '姑苏区园路—平江路一带',
      reason: '靠近拙政园',
      nightlyBudget: 500,
      nights: 2,
      segments: [{ checkIn: '2026-12-26', checkOut: '2026-12-28', city: '苏州', bookingId: 'H1', optionIndex: 0 }],
    };
    trip.plan.bookings = [{
      id: 'H1',
      title: '苏州姑苏区中档酒店（携程候选待选）',
      category: 'hotel',
      priority: 'high',
      when: '',
      channel: '携程',
      strategy: '',
      url: 'https://hotels.ctrip.com/',
      alternative: '',
      sourceIds: [],
      options: [{
        name: '待核房型',
        price: null,
        priceText: '',
        priceType: 'unknown',
        priceBasis: 'room_night',
        detail: '',
        url: 'https://hotels.ctrip.com/',
        cancellation: '',
        conditions: '',
        appliesTo: '',
        evidence: '',
        sourceIds: [],
        selected: true,
      }],
    }];

    const updated = applyUserHotelSelection(trip, {
      segmentKey: '2026-12-26:2026-12-28:苏州',
      name: '及远居精品民宿(苏州平江路拙政园店)',
      roomName: '庭院大床房',
      nightlyPrice: 460,
      url: 'https://hotels.ctrip.com/hotels/121052396.html',
      markBooked: true,
    });

    const hotel = updated.plan.bookings.find(b => b.id === 'H1')!;
    expect(hotel.title).toBe('及远居精品民宿(苏州平江路拙政园店)');
    expect(hotel.options[0].name).toBe('庭院大床房');
    expect(hotel.options[0].price).toBe(460);
    expect(hotel.options[0].selected).toBe(true);
    expect(updated.bookedIds).toContain('H1');
    const lodgingBudget = updated.plan.budget.find(b => /住宿/.test(b.category));
    expect(lodgingBudget?.amount).toBe(920);

    // Must survive full parseSavedTrip / revalidateTrip reload without price quarantine
    const reloaded = parseSavedTrip(JSON.parse(JSON.stringify(updated)));
    const reloadedHotel = reloaded.plan.bookings.find(b => b.id === 'H1')!;
    expect(reloadedHotel.title).toBe('及远居精品民宿(苏州平江路拙政园店)');
    expect(reloadedHotel.options[0].price).toBe(460);
    expect(reloaded.plan.budget.find(b => /住宿/.test(b.category))?.amount).toBe(920);
  });

  it('extracts logged-in Ctrip strikethrough member prices and merges them onto unpriced bookings', () => {
    const ctripBody = `1晚
大床房
双床房
精致大床房
¥158
¥85
预订
高级大床房
1张1.8米大床
¥238
¥128
预订
真实住客点评`;
    expect(parseReadCtripRoomPrice(ctripBody)).toEqual({ roomName: '精致大床房', price: 85 });

    const trip = structuredClone(demoTrip());
    trip.kind = 'ai';
    trip.draft.destination = '泉州';
    trip.draft.hotelNightlyBudget = 200;
    trip.plan.stay = {
      area: '西街与开元寺一带',
      reason: '步行即达西街与开元寺',
      nightlyBudget: 200,
      nights: 2,
      segments: [{ checkIn: '2026-12-22', checkOut: '2026-12-24', city: '泉州' }],
    };
    trip.plan.bookings = [{
      id: 'observed-ctrip-6126837',
      title: '记忆客栈(西街店)',
      category: 'hotel',
      priority: 'medium',
      when: '',
      channel: '携程',
      strategy: '',
      url: 'https://hotels.ctrip.com/hotels/6126837.html',
      alternative: '',
      sourceIds: ['S123'],
      options: [{
        name: '大床房',
        price: null,
        priceText: '',
        priceType: 'unknown',
        priceBasis: 'room_night',
        detail: '',
        url: 'https://hotels.ctrip.com/hotels/6126837.html',
        cancellation: '',
        conditions: '',
        appliesTo: '',
        evidence: '',
        sourceIds: ['S123'],
        selected: false,
      }],
    }];
    trip.sources = [
      {
        id: 'S19',
        title: '携程酒店-如家派柏·云酒店(泉州晋江国际机场五店市店)预订-【携程旅行手机版】',
        url: 'https://wap.ctrip.com/html5/hotel/hoteldetail/133627912.html#1',
        state: 'discovered',
        kind: 'web',
        queriedAt: new Date().toISOString(),
        excerpt: '如家派柏·云酒店(泉州晋江国际机场五店市店) 4.2 免费取消 ¥87起',
      },
      {
        id: 'S123',
        title: '记忆客栈(西街店)预订价格【携程酒店】',
        url: 'https://hotels.ctrip.com/hotels/6126837.html?checkin=2026-12-22&checkout=2026-12-24',
        state: 'read',
        kind: 'web',
        queriedAt: new Date().toISOString(),
        excerpt: '记忆客栈(西街店) 4.5 免费取消',
        content: ctripBody,
        hotelContext: {
          requested: { propertyId: '6126837', checkIn: '2026-12-22', checkOut: '2026-12-24', adults: 2, rooms: 1 },
          observed: { checkIn: '2026-12-22', checkOut: '2026-12-24', adults: 2, rooms: 1 },
          matched: true,
        },
      },
    ];

    const list = discoverWorkspaceHotels(trip);
    expect(list[0].name).toBe('记忆客栈(西街店)');
    expect(list[0].roomName).toBe('精致大床房');
    expect(list[0].nightlyPrice).toBe(85);
    expect(list[0].priceType).toBe('page');
    expect(list[0].priceSourceLabel).toBe('携程页面价');
    expect(list[0].budgetFit).toBe('fit');
    // Airport hotel ranks below West Street hotel even with a snippet price
    expect(list[1].name).toContain('机场');
    expect(list[1].nightlyPrice).toBe(87);
    const read = trip.sources.find(s => s.id === 'S123')!;
    read.queriedAt = new Date(Date.now() - 3 * 3600000).toISOString();
    expect(discoverWorkspaceHotels(trip).find(h => h.ctripId === '6126837')?.priceType).not.toBe('page');
  });

  it('Stage-1 rankDiscoveredHotels prioritizes preferred area & budget fit over airport hotels', () => {
    const sources = [
      {
        id: 'S1',
        title: '携程酒店-如家派柏·云酒店(泉州晋江国际机场店)预订',
        url: 'https://wap.ctrip.com/html5/hotel/hoteldetail/133627912.html',
        state: 'discovered' as const,
        kind: 'web' as const,
        queriedAt: new Date().toISOString(),
        excerpt: '4.2 免费取消 ¥99起',
      },
      {
        id: 'S2',
        title: '携程酒店-泉州奢华度假酒店(西街店)预订',
        url: 'https://m.ctrip.com/webapp/hotel/HotelDetail/999001.html',
        state: 'discovered' as const,
        kind: 'web' as const,
        queriedAt: new Date().toISOString(),
        excerpt: '4.7 免费取消 ¥1280起',
      },
      {
        id: 'S3',
        title: '携程酒店-记忆客栈(西街开元寺店)预订',
        url: 'https://m.ctrip.com/webapp/hotel/HotelDetail/6126837.html',
        state: 'discovered' as const,
        kind: 'web' as const,
        queriedAt: new Date().toISOString(),
        excerpt: '4.6 免费取消 含早餐 ¥180起',
      },
    ];
    const ranked = rankDiscoveredHotels(sources, {
      city: '泉州',
      preferredArea: '西街与开元寺一带',
      nightlyBudget: 260,
    });
    expect(ranked.map(s => s.id)).toEqual(['S3', 'S2', 'S1']);
  });

  it('applySearchedHotelsToTrip merges newly verified Ctrip hotels without touching itinerary days or trains', () => {
    const trip = structuredClone(demoTrip());
    trip.kind = 'ai';
    trip.draft.destination = '泉州';
    trip.plan.stay = {
      area: '西街与开元寺一带',
      reason: '近西街',
      nightlyBudget: 200,
      nights: 2,
      segments: [{ checkIn: '2026-12-22', checkOut: '2026-12-24', city: '泉州' }],
    };
    const daysBefore = JSON.stringify(trip.plan.days);
    const nonHotelBefore = JSON.stringify(trip.plan.bookings.filter(b => b.category !== 'hotel'));

    const updated = applySearchedHotelsToTrip(trip, [
      {
        id: 'SH1',
        title: '泉州汉肆酒店(西街开元寺店)预订价格【携程酒店】',
        url: 'https://hotels.ctrip.com/hotels/1301342.html?checkin=2026-12-22&checkout=2026-12-24&adult=1&crn=1',
        state: 'read',
        kind: 'web',
        queriedAt: new Date().toISOString(),
        excerpt: '泉州汉肆酒店 4.5 免费取消',
        content: '1晚\n泉州汉肆酒店(西街开元寺店)\n酒店地址：泉州鲤城区西街88号\n大床房\n精致大床房\n¥168\n¥98\n预订\n真实住客点评',
        hotelContext: {
          requested: { propertyId: '1301342', checkIn: '2026-12-22', checkOut: '2026-12-24', adults: 1, rooms: 1 },
          observed: { checkIn: '2026-12-22', checkOut: '2026-12-24', adults: 1, rooms: 1 },
          matched: true,
        },
      },
    ]);

    expect(JSON.stringify(updated.plan.days)).toBe(daysBefore);
    expect(JSON.stringify(updated.plan.bookings.filter(b => b.category !== 'hotel'))).toBe(nonHotelBefore);
    const list = discoverWorkspaceHotels(parseSavedTrip(JSON.parse(JSON.stringify(updated))));
    const added = list.find(h => h.ctripId === '1301342');
    expect(added).toBeDefined();
    expect(added?.nightlyPrice).toBe(98);
    // The page quotes one adult, the active trip has two.
    expect(added?.priceType).toBe('estimate');
    expect(added?.priceSourceLabel).toBe('页面参考');
    expect(added?.budgetFit).toBe('fit');
  });

  it('extractHotelDossier parses all bookable rooms, review tags, candid cautions, and guest reviews', () => {
    const content = `1晚
1间, 1成人, 0儿童
大床房
双床房
免费取消
精致大床房
10
1张1.5米双人床
¥158
¥85
仅剩4间
预订
精致双床房
9
2张1.2米单人床
¥188
¥101
仅剩1间
预订
高级大床房
16
1张1.8米大床
¥238
¥128
预订
真实住客点评
热门提及
所有点评 (218)
值得推荐 (212)
周边方便 (36)
靠近西街 (25)
隔音一般 (7)
差评 (6)
住客印象
位置很好，在东西街交接处，出门不远就是公交，去哪里都非常方便。唯一的遗憾是没有电梯且房间安排在5楼，对老人不方便。
客栈位置方便就在钟楼附近，卫生干净，入住和退房都是自助的，补给也是自己拿的。`;

    const rooms = parseAllReadCtripRooms(content);
    expect(rooms.map(r => [r.name, r.price, r.originalPrice, r.stockHint])).toEqual([
      ['精致大床房', 85, 158, '仅剩4间'],
      ['精致双床房', 101, 188, '仅剩1间'],
      ['高级大床房', 128, 238, undefined],
    ]);

    const trip = structuredClone(demoTrip());
    trip.kind = 'ai';
    trip.draft.destination = '泉州';
    trip.plan.stay.area = '西街与开元寺一带';
    trip.sources = [{
      id: 'S138',
      title: '记忆客栈(西街店)预订价格【携程酒店】',
      url: 'https://hotels.ctrip.com/hotels/6126837.html?checkin=2026-12-22&checkout=2026-12-23',
      state: 'read',
      kind: 'web',
      queriedAt: new Date().toISOString(),
      excerpt: '记忆客栈(西街店) 4.5 智能马桶 免费行李寄存 免费取消',
      content,
    }];
    const item = discoverWorkspaceHotels(trip).find(h => h.ctripId === '6126837')!;
    const dossier = extractHotelDossier(trip, item);
    expect(dossier.hasReadDetail).toBe(true);
    expect(dossier.rooms).toHaveLength(3);
    expect(dossier.facilities).toContain('智能马桶');
    expect(dossier.facilities).toContain('免费行李寄存');
    expect(dossier.reviewTags.find(t => t.label === '隔音一般')?.tone).toBe('warn');
    expect(dossier.reviewTags.find(t => t.label === '周边方便')?.tone).toBe('good');
    expect(dossier.cautions.some(c => c.includes('无电梯'))).toBe(true);
    expect(dossier.cautions.some(c => c.includes('隔音一般'))).toBe(true);
    expect(dossier.guestReviews).toHaveLength(2);
  });

  it('applySearchedHotelsToTrip remaps colliding source IDs safely without throwing merge errors', () => {
    const trip = structuredClone(demoTrip());
    trip.kind = 'ai';
    trip.draft.destination = '泉州';
    trip.sources = [{
      id: 'SH1',
      title: '旧酒店',
      url: 'https://hotels.ctrip.com/hotels/111111.html',
      state: 'read',
      kind: 'web',
      queriedAt: new Date().toISOString(),
      excerpt: '旧酒店',
      content: '旧酒店正文',
    }];

    const updated = applySearchedHotelsToTrip(trip, [{
      id: 'SH1', // Intentionally collides with existing SH1 on a different URL
      title: '记忆客栈(西街店)预订价格【携程酒店】',
      url: 'https://hotels.ctrip.com/hotels/6126837.html?checkin=2026-12-22&checkout=2026-12-23',
      state: 'read',
      kind: 'web',
      queriedAt: new Date().toISOString(),
      excerpt: '记忆客栈 4.5',
      content: '1晚\n记忆客栈(西街店)\n精致大床房\n¥158\n¥85\n预订',
    }]);

    expect(updated.sources).toHaveLength(2);
    expect(new Set(updated.sources.map(s => s.id)).size).toBe(2);
  });
});

describe('携程报价口径', () => {
  const stay = {nights: 4, rooms: 1};
  it('全程总价只折算一次，多房需明确间数', () => {
    const text = '豪华大床房\n四晚合计 ¥1,280\n预订';
    expect(parseReadCtripRoomPrice(text, stay)?.price).toBe(320);
    expect(parseReadCtripRoomPrice(text)).toBeNull();
    expect(parseReadCtripRoomPrice(text, {nights:2,rooms:1})).toBeNull();
    expect(parseReadCtripRoomPrice(text, {nights:4,rooms:2})).toBeNull();
    expect(parseReadCtripRoomPrice(text.replace('四晚','2间4晚'), {nights:4,rooms:2})?.price).toBe(160);
  });
  it('售罄、库存不足和起售价不参与最低房价', () => {
    for (const reason of ['已订完','已售罄','仅剩1间','满房','不可预订']) {
      const body = '豪华大床房\n¥168\n' + reason + '\n花园双床房\n¥388\n预订';
      expect(parseAllReadCtripRooms(body, {nights:1,rooms:2}).map(r=>r.price)).toEqual([388]);
    }
    expect(parseReadCtripRoomPrice('豪华大床房\n¥168起')).toBeNull();
  });
});

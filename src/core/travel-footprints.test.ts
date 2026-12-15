import centers from '../data/china-city-centers.json';
import { CHINA_PROVINCE_CITIES, searchPlaces } from '../data/china-cities';
import { describe, expect, it, vi } from 'vitest';
import {
  canonicalPlaceName,
  provinceQuickCities,
  loadFootprints,
  resolvePlaceMeta,
  commitBatchFootprints,
  defaultFootprintsStore,
  filterAndRankProposals,
  footprintContextForCounsel,
  footprintStats,
  isSpotVisitedInCity,
  parseBatchFootprintInput,
  recordRecentRecommendations,
  setFootprintPolicy,
  toggleProvinceCityVisited,
  unlitCompletedTrips,
  upsertFootprint,
  visitedSpotsForCity,
} from './travel-footprints';
import type { DestinationProposal } from './traveler-memory';
import type { SavedTrip } from './types';

function makeProposal(city: string, region = '福建'): DestinationProposal {
  return {
    city,
    region,
    tagline: `${city}慢时光`,
    soulNote: `去${city}慢慢逛。`,
    honestCaveat: '周末人稍多。',
  };
}

describe('travel-footprints', () => {
  it('resolves batch text input across provinces, aliases, and overseas cities', () => {
    let store = defaultFootprintsStore();
    store = upsertFootprint(store, { name: '南京', status: 'visited' }).store;

    const parsed = parseBatchFootprintInput(
      '南京、杭州市、大理古城、沙溪、泉州、东京、巴厘岛、未知小镇',
      store,
    );

    const byName = new Map(parsed.map((item) => [item.name, item]));
    expect(byName.get('南京')?.alreadyVisited).toBe(true);
    expect(byName.get('南京')?.province).toBe('江苏');
    expect(byName.get('杭州')?.province).toBe('浙江');
    expect(byName.get('大理')?.province).toBe('云南');
    expect(byName.get('大理')?.spots).toContain('大理古城');
    expect(byName.get('沙溪')?.province).toBe('云南');
    expect(byName.get('泉州')?.province).toBe('福建');
    expect(byName.get('东京')?.province).toBe('海外');
    expect(byName.get('东京')?.country).toBe('日本');
    expect(byName.get('巴厘岛')?.province).toBe('海外');
    expect(byName.get('未知小镇')?.recognized).toBe(false);

    const committed = commitBatchFootprints(store, parsed.filter((p) => p.recognized));
    expect(committed.addedCount).toBe(6);
    const stats = footprintStats(committed.store);
    expect(stats.provinceCount).toBe(4); // 江苏、浙江、云南、福建
    expect(stats.overseasCount).toBe(2); // 东京、巴厘岛
    expect(stats.cityCount).toBe(7);
    expect(stats.spotCount).toBe(1); // 大理古城
  });

  it('keeps granularity accurate: visiting 大理 does not block 沙溪 or 大理沙溪', () => {
    expect(canonicalPlaceName('大理沙溪')).toBe('沙溪');
    let store = defaultFootprintsStore();
    store = upsertFootprint(store, { name: '大理', spots: ['大理古城'] }).store;

    const ranked = filterAndRankProposals(
      [makeProposal('大理', '云南'), makeProposal('大理沙溪', '云南'), makeProposal('腾冲', '云南')],
      store,
    );
    expect(ranked.map((p) => p.city)).toEqual(['大理沙溪', '腾冲']);
  });

  it('respects explore, balanced, revisit policies, want boost, avoid, recent cooldown, and explicit override', () => {
    let store = defaultFootprintsStore();
    store = upsertFootprint(store, { name: '杭州', status: 'visited', revisit: true }).store;
    store = upsertFootprint(store, { name: '苏州', status: 'visited', revisit: false }).store;
    store = upsertFootprint(store, { name: '泉州', status: 'want' }).store;
    store = upsertFootprint(store, { name: '三亚', status: 'avoid' }).store;
    store = recordRecentRecommendations(store, ['霞浦']);

    const pool = [
      makeProposal('霞浦', '福建'),
      makeProposal('杭州', '浙江'),
      makeProposal('苏州', '江苏'),
      makeProposal('三亚', '海南'),
      makeProposal('泉州', '福建'),
      makeProposal('松阳', '浙江'),
    ];

    // 1. Explore mode (default): excludes 杭州, 苏州, 三亚; boosts 泉州; down-ranks recently shown 霞浦
    const explore = filterAndRankProposals(pool, store, { sessionRejected: ['松阳'] });
    expect(explore.map((p) => p.city)).toEqual(['泉州', '霞浦']);

    // 2. Balanced mode: allows 杭州 (revisit=true), still excludes 苏州 (revisit=false) and 三亚
    const balancedStore = setFootprintPolicy(store, 'balanced');
    const balanced = filterAndRankProposals(pool, balancedStore);
    expect(balanced.map((p) => p.city)).toContain('杭州');
    expect(balanced.map((p) => p.city)).not.toContain('苏州');
    expect(balanced.map((p) => p.city)).not.toContain('三亚');
    expect(balanced[0].city).toBe('泉州');

    // 3. Revisit mode: promotes 杭州 & 苏州
    const revisitStore = setFootprintPolicy(store, 'revisit');
    const revisit = filterAndRankProposals(pool, revisitStore);
    expect(revisit[0].city).toBe('杭州');
    expect(revisit.map((p) => p.city)).toContain('苏州');
    expect(revisit.map((p) => p.city)).not.toContain('三亚');

    // 4. Explicit user mention overrides explore exclusion
    const explicit = filterAndRankProposals([makeProposal('苏州', '江苏')], store, {
      explicitUserText: '这次就想去苏州重游一次',
    });
    expect(explicit.map((p) => p.city)).toEqual(['苏州']);
  });

  it('builds counseling prompt context and links visited city spots to discovery board', () => {
    let store = defaultFootprintsStore();
    store = upsertFootprint(store, {
      name: '杭州',
      province: '浙江',
      status: 'visited',
      spots: ['西湖', '灵隐寺', '小河直街'],
    }).store;
    store = upsertFootprint(store, { name: '松阳', province: '浙江', status: 'want' }).store;

    const ctx = footprintContextForCounsel(store, ['厦门']);
    expect(ctx).toContain('探索新地方');
    expect(ctx).toContain('杭州');
    expect(ctx).toContain('松阳');
    expect(ctx).toContain('厦门');

    const citySpots = visitedSpotsForCity(store, '浙江杭州');
    expect(citySpots.visited).toBe(true);
    expect(citySpots.spots).toEqual(['西湖', '灵隐寺', '小河直街']);
    expect(isSpotVisitedInCity('灵隐寺飞来峰', citySpots.spots)).toBe(true);
    expect(isSpotVisitedInCity('法喜寺', citySpots.spots)).toBe(false);
  });

  it('toggles province quick-select and detects unlit completed trips', () => {
    let store = defaultFootprintsStore();
    const res1 = toggleProvinceCityVisited(store, '扬州', '江苏');
    expect(res1.visited).toBe(true);
    store = res1.store;
    expect(footprintStats(store).cityCount).toBe(1);

    const res2 = toggleProvinceCityVisited(store, '扬州', '江苏');
    expect(res2.visited).toBe(false);
    store = res2.store;
    expect(footprintStats(store).cityCount).toBe(0);

    const fakeTrip = {
      id: 'trip-qz',
      kind: 'saved',
      draft: { destination: '泉州', endDate: '2026-05-03' },
      plan: { title: '泉州三日慢游' },
    } as unknown as SavedTrip;

    const prompts = unlitCompletedTrips([fakeTrip], store, '2026-06-01');
    expect(prompts).toHaveLength(1);
    expect(prompts[0].destination).toBe('泉州');
    expect(prompts[0].province).toBe('福建');
  });
});

describe('离线城市库', () => {
  it('省份快选包含全部收录地点，点亮与全称录入指向同一地点', () => {
    const store = defaultFootprintsStore();
    const cities = Object.values(CHINA_PROVINCE_CITIES).flat();
    expect(Object.keys(CHINA_PROVINCE_CITIES)).toHaveLength(34);
    expect(new Set(cities.map(c => c.name)).size).toBe(cities.length);
    for (const [province, list] of Object.entries(CHINA_PROVINCE_CITIES)) {
      expect(provinceQuickCities(province, store).map(c => c.name)).toEqual(list.map(c => c.name));
      for (const city of list) {
        const entry = toggleProvinceCityVisited(store, city.name, province).entry;
        expect(entry, city.name).toMatchObject({ name: city.name, province, lng: city.lng, lat: city.lat });
      }
    }
    expect(centers.filter(row => row[0] !== '台湾')).toHaveLength(333);
    for (const [province, name, , , fullName] of centers as [string,string,number,number,string][]) {
      expect(resolvePlaceMeta(fullName), fullName).toMatchObject({ name, province });
    }
  });
  it('为旧版未识别城市补坐标，保留自填笔记和已注明国家的海外地点', () => {
    const {store, entry} = upsertFootprint(defaultFootprintsStore(), {name:'河池', note:'散步'});
    const legacy = {...entry, province:'海外', lng:undefined, lat:undefined};
    const overseas = {...legacy, name:'新城', id:'overseas', country:'日本'};
    vi.stubGlobal('localStorage', { getItem: () => JSON.stringify({...store, entries:[legacy, overseas]}) });
    try {
      const loaded = loadFootprints();
      expect(loaded.entries[0]).toMatchObject({id:entry.id, name:'河池', province:'广西', note:'散步', lng:expect.any(Number)});
      expect(loaded.entries[1].province).toBe('海外');
    } finally { vi.unstubAllGlobals(); }
  });
  it('快选以地级为限，已保存的小城仍能查看', () => {
    const {store} = upsertFootprint(defaultFootprintsStore(), {name:'昆山'});
    expect(provinceQuickCities('江苏', store)).toHaveLength(13);
    expect(provinceQuickCities('浙江', store)).toHaveLength(11);
    expect(searchPlaces('昆山','江苏')).toHaveLength(0);
    expect(store.entries[0].name).toBe('昆山');
    expect(searchPlaces('江苏省宿迁市')[0]?.name).toBe('宿迁');
    expect(resolvePlaceMeta('广西壮族自治区河池市').name).toBe('河池');
    expect(resolvePlaceMeta('延边朝鲜族自治州').name).toBe('延边');
  });
});

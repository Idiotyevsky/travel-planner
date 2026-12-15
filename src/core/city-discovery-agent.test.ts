import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyDiscoveryToDraft,
  cleanSpotName,
  fetchMoreHiddenSpots,
  generateCityDiscovery,
  locateDiscoveryPlaces,
  type StayAreaOption,
} from './city-discovery-agent';
import type { Settings, TripDraft } from './types';

const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('../platform/bridge', () => ({ request }));

const settings: Settings = {
  provider: 'deepseek',
  model: 'deepseek-flash',
  searchEnabled: true,
  hasKey: true,
  hasAmapKey: true,
};

const draft: TripDraft = {
  origin: '上海',
  destination: '苏州',
  waypoints: [],
  startDate: '2026-05-01',
  endDate: '2026-05-02',
  startTime: '08:30',
  endTime: '20:30',
  budget: 2500,
  budgetType: 'total',
  includeTransport: true,
  travelers: 2,
  companions: '两人同行',
  pace: 'relaxed',
  interests: ['历史人文', '当地美食'],
  transport: '高铁优先',
  hotel: '舒适型',
  diet: '',
  mustVisit: '拙政园、平江路',
  notes: '不吃太辣',
  description: '',
};

beforeEach(() => {
  request.mockReset();
});

describe('城市点菜台与落脚片区决策 (city-discovery-agent)', () => {
  it('生成分类候选清单与落脚片区对比并自动去重', async () => {
    const sampleSpots = Array.from({ length: 10 }, (_, idx) => ({
      id: `s-${idx + 1}`,
      name: idx === 0 ? '拙政园' : idx === 1 ? '拙政园' : `景点${idx + 1}`,
      category: (['classic', 'hidden', 'food', 'stroll'] as const)[idx % 4],
      area: idx < 5 ? '平江/观前老城' : '十全街/南门片区',
      duration: '1.5小时',
      honestTake: '真实值得慢慢逛的古城经典。',
      pitfallTip: '上午 9 点后团队多，建议开园即入。',
      defaultPick: idx < 3 ? 'must' : 'maybe',
    }));

    request.mockResolvedValueOnce({
      choices: [{
        finish_reason: 'tool_calls',
        message: {
          content: null,
          tool_calls: [{
            id: 'call_disc',
            type: 'function',
            function: {
              name: 'submit_city_discovery',
              arguments: JSON.stringify({
                city: '苏州',
                headline: '姑苏古城与慢街风味精选',
                intro: '核心园林集中在东北老城，南门十全街一带更适合夜晚慢逛与安静入眠。',
                spots: sampleSpots,
                stayAreas: [
                  {
                    id: 'area-1',
                    name: '平江/观前老城北段',
                    vibe: '出酒店即园林与小桥流水，步行效率最高',
                    commuteSummary: '步行至拙政园/苏博 10 分钟，距苏州站地铁 2 站',
                    priceBand: '约 ¥420–750/晚',
                    bestFor: '首次来苏、想早起错峰逛园林',
                    caveat: '节假日主街人流密集，老宅改造房隔音参差不齐',
                    recommended: true,
                  },
                  {
                    id: 'area-2',
                    name: '南门/十全街片区',
                    vibe: '闹中取静，咖啡馆、面馆与网师园步行可达',
                    commuteSummary: '地铁 4 号线直达各片区，打车去东北园林约 15 分钟',
                    priceBand: '约 ¥360–620/晚',
                    bestFor: '偏好安静睡眠与晚间散步的慢游者',
                    caveat: '去拙政园需早起乘地铁或打车，步行略远',
                  },
                ],
              }),
            },
          }],
        },
      }],
    });

    const board = await generateCityDiscovery(draft, settings, new AbortController().signal);
    expect(board.city).toBe('苏州');
    // Duplicate '拙政园' deduplicated cleanly (10 -> 9).
    expect(board.spots).toHaveLength(9);
    expect(board.stayAreas).toHaveLength(2);
    expect(board.stayAreas[0].recommended).toBe(true);
  });

  it('补充小众推荐自动过滤已有地点', async () => {
    request.mockResolvedValueOnce({
      choices: [{
        finish_reason: 'tool_calls',
        message: {
          content: null,
          tool_calls: [{
            id: 'call_more',
            type: 'function',
            function: {
              name: 'submit_more_spots',
              arguments: JSON.stringify({
                spots: [
                  { id: 'm1', name: '拙政园', category: 'classic', area: '老城', duration: '2小时', honestTake: '重复项应被过滤', defaultPick: 'maybe' },
                  { id: 'm2', name: '艺圃', category: 'hidden', area: '阊门片区', duration: '1小时', honestTake: '藏在深巷里的明代小园，延光阁临水喝茶极清静。', pitfallTip: '巷子窄不好停车，建议地铁加步行', defaultPick: 'maybe' },
                ],
              }),
            },
          }],
        },
      }],
    });

    const more = await fetchMoreHiddenSpots(draft, ['拙政园'], settings, new AbortController().signal);
    expect(more.map(s => s.name)).toEqual(['艺圃']);
  });

  it('高德坐标定位在部分失败时优雅降级并保留已定位地点', async () => {
    request
      .mockResolvedValueOnce({ pois: [{ id: 'p1', name: '南门十全街', location: '120.6301,31.2989', address: '姑苏区' }] })
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValueOnce({ pois: [{ id: 'p2', name: '拙政园', location: '120.6292,31.3241', address: '东北街178号' }] });

    const located = await locateDiscoveryPlaces(
      '苏州',
      [
        { id: 's1', name: '未知小店', category: 'food', area: '老城', duration: '1小时', honestTake: '测试', defaultPick: 'maybe' },
        { id: 's2', name: '拙政园', category: 'classic', area: '老城', duration: '2小时', honestTake: '测试', defaultPick: 'must' },
      ],
      [
        { id: 'a1', name: '南门十全街', vibe: '安静', commuteSummary: '地铁方便', priceBand: '¥400', bestFor: '慢游', caveat: '打车15分' },
      ],
      settings,
      new AbortController().signal,
    );

    expect(Object.keys(located).sort()).toEqual(['area:a1', 'spot:s2']);
    expect(located['spot:s2'].longitude).toBeCloseTo(120.6292, 4);
  });

  it('applyDiscoveryToDraft 幂等写入必去、坚决划掉和选定住宿片区', () => {
    const stayArea: StayAreaOption = {
      id: 'area-2',
      name: '南门/十全街片区',
      vibe: '闹中取静，夜晚好逛',
      commuteSummary: '地铁 4 号线直达',
      priceBand: '¥360–620/晚',
      bestFor: '慢游',
      caveat: '去东北老城需乘车',
    };

    const first = applyDiscoveryToDraft(draft, {
      mustNames: ['拙政园', '艺圃'],
      dropNames: ['平江路', '观前街'],
      stayArea,
      spotNotes: { 艺圃: '延光阁喝茶看水景', 平江路: '已划掉不应出现' },
    });
    // 平江路 was explicitly dropped, so it is removed from mustVisit; 拙政园 + 艺圃 stay locked.
    expect(first.mustVisit).toBe('拙政园、艺圃');
    expect(first.notes).toContain('不吃太辣');
    expect(first.notes).toContain('必去锁死：拙政园、艺圃');
    expect(first.notes).toContain('坚决避开（禁止安排进任何一天）：平江路、观前街');
    expect(first.notes).toContain('选定落脚住宿片区：南门/十全街片区');
    expect(first.notes).toContain('用户补充偏好：艺圃（延光阁喝茶看水景）');
    expect(first.notes).not.toContain('已划掉不应出现');

    // Applying a second time replaces the previous block cleanly without duplication.
    const second = applyDiscoveryToDraft(first, {
      mustNames: ['艺圃'],
      dropNames: ['拙政园'],
      stayArea: null,
    });
    expect(second.mustVisit).toBe('艺圃');
    expect(second.notes.match(/【已选点菜清单与落脚片区】/g)).toHaveLength(1);
    expect(second.notes).not.toContain('选定落脚住宿片区');
  });

  it('cleanSpotName 清理括号注释、斜杠并列与冗长后缀', () => {
    expect(cleanSpotName('十全街（精品咖啡与买手店）')).toBe('十全街');
    expect(cleanSpotName('同得兴面馆/裕兴记')).toBe('同得兴面馆');
    expect(cleanSpotName('平江路主街及大儒巷等旁巷')).toBe('平江路');
    expect(cleanSpotName('拙政园')).toBe('拙政园');
  });
});

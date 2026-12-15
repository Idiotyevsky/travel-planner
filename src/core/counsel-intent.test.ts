import { describe, expect, it, vi } from 'vitest';
import { prepareIntent, returnDate } from './counsel-intent';
import { lookupCity } from './counsel-research';
import { request } from '../platform/bridge';
import { emptyDraft } from './types';
import { counselSessionSchema, createNewCounselSession, memoryToPromptContext } from './traveler-memory';

vi.mock('../platform/bridge', () => ({ request: vi.fn() }));
const suggestion = { city: '泉州', tagline: '街巷', soulNote: '这里适合逛街巷', honestCaveat: '周末人多' };
const seed = {
  ...emptyDraft(),
  origin: '南京',
  travelers: 2,
  companions: '两人同行',
  budget: 2500,
  startDate: '2027-01-01',
  endDate: '2027-01-02',
  notes: '靠窗',
  interests: ['美食'],
};
describe('心旅室意向交接', () => {
  it('保留现有旅行的条件，跳过未选中的推荐文本', () => {
    expect(prepareIntent(seed, suggestion, {}, '苏州')).toEqual({ ...seed, destination: '泉州' });
  });
  it('明确的条件覆盖草稿，更新同行人数、日期和备注', () => {
    const draft = prepareIntent(seed, suggestion, {
      travelers: 1,
      days: 3,
      budget: 1800,
      constraints: ['不早起'],
    });
    expect(draft).toMatchObject({
      travelers: 1,
      companions: '独自旅行',
      budget: 1800,
      endDate: '2027-01-03',
      notes: '靠窗\n不早起',
    });
    expect(seed.travelers).toBe(2);
    expect(returnDate('2028-02-28', 2)).toBe('2028-02-29');
    expect(returnDate('', 2)).toBe('');
  });
  it('旧档案无意向字段仍可恢复，关闭记忆不注入偏好', () => {
    expect(counselSessionSchema.parse(createNewCounselSession('empathy')).intent).toBeUndefined();
    expect(
      memoryToPromptContext({
        preferredStyle: 'empathy',
        customCounselorNote: '',
        remember: false,
        profile: { identity: '', homeCity: '', usualCompanion: '', bio: '' },
        traits: [{ id: '1', text: '喜欢夜市', savedAt: '', category: 'food', source: 'manual' }],
      }),
    ).toBe('');
  });
  it('有多处同名地点时，不给出误导性的车程', async () => {
    vi.mocked(request).mockResolvedValueOnce({ status: '1', geocodes: [{}, {}] });
    await expect(lookupCity('泉州', '南京', '驾车', new AbortController().signal)).rejects.toThrow();
  });
  it('驾车读数从米和秒转换，显示实际定位的起终点', async () => {
    const loc = (address: string) => ({
      status: '1',
      geocodes: [{ location: '120,30', formatted_address: address }],
    });
    vi.mocked(request)
      .mockResolvedValueOnce(loc('目的地'))
      .mockResolvedValueOnce(loc('出发地'))
      .mockResolvedValueOnce({ route: { paths: [{ distance: '15600', duration: '4200' }] } });
    expect(await lookupCity('泉州', '南京', '驾车', new AbortController().signal)).toContain(
      '15.6 公里，1 小时 10 分钟',
    );
  });
});

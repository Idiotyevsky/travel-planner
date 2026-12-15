import { describe, expect, it } from 'vitest';
import {
  memoryMode,
  travelerMemorySchema,
  memoryToPromptContext,
  counselSessionSchema,
  createNewCounselSession,
} from './traveler-memory';
import {
  applyPreferences,
  changePreference,
  learnPreferences,
  noteStayChoice,
  preferenceHints,
  preferenceReport,
  planningInput,
  withoutPreferences,
  hotelPreference,
} from './travel-preferences';
import { emptyDraft, draftSchema, type TravelPlan, type Source } from './types';
import { rankDiscoveredHotels } from './research';

const auto = travelerMemorySchema.parse({ mode: 'auto', profile: { homeCity: '南京' } });
const learn = (text: string) => learnPreferences(auto, text, [], 'session');
describe('旅行偏好', () => {
  it('老用户保持原有授权，不默认开启自动学习', () => {
    expect(memoryMode(travelerMemorySchema.parse({ remember: false }))).toBe('off');
    expect(memoryMode(travelerMemorySchema.parse({ remember: true }))).toBe('ask');
    expect(memoryMode(travelerMemorySchema.parse({}))).toBe('ask');
  });
  it('明确更新可还原，旧撤销操作不能覆盖新选择', () => {
    const first = learn('我一直喜欢住民宿');
    const second = learnPreferences(first.memory, '现在更喜欢住酒店', [], 'session');
    expect(second.memory.traits.map((t) => t.text)).toEqual(['偏爱酒店']);
    expect(changePreference(second.memory, first.changes[0], 'undo')).toBeUndefined();
    expect(changePreference(second.memory, second.changes[0], 'undo')).toEqual(first.memory);
  });
  it.each([
    '这次想试试住民宿',
    '这次出去，高铁优先',
    '朋友一直喜欢住民宿',
    '我一直不喜欢住酒店',
    '我不讨厌早起',
    '我平时喜欢海边，别记住',
    '今天不爱早起',
    '我平时对花生过敏',
  ])('不自动写入 %s', (text) => {
    expect(learn(text).memory.traits).toHaveLength(0);
  });
  it('区分平时和本次，忽略不属于本轮的模型建议', () => {
    const result = learnPreferences(
      auto,
      '平时喜欢住酒店，但这次想试试民宿',
      [
        { category: 'stay', text: '偏爱民宿' },
        { category: 'food', text: '不吃辣' },
      ],
      's',
    );
    expect(result.memory.traits.map((t) => t.text)).toEqual(['偏爱酒店']);
  });
  it('临时对话与关闭的记忆不收集偏好', () => {
    expect(learnPreferences(auto, '我讨厌早起', [], 's', true).changes).toEqual([]);
    const disabled = { ...auto, mode: 'off' as const };
    expect(learnPreferences(disabled, '我讨厌早起', [], 's').changes).toEqual([]);
    expect(memoryToPromptContext(disabled)).toBe('');
    expect(preferenceHints(disabled)).toEqual([]);
  });
  it('待确认的建议随消息保存，确认后才写入', () => {
    const result = learnPreferences({ ...auto, mode: 'ask' }, '我讨厌早起', [], 's');
    expect(result.memory.traits).toHaveLength(0);
    const session = counselSessionSchema.parse({
      ...createNewCounselSession('empathy'),
      messages: [{ id: '1', role: 'assistant', content: '好', createdAt: 'now', changes: result.changes }],
    });
    const change = session.messages[0].changes![0];
    expect(change.status).toBe('pending');
    expect(changePreference(result.memory, change, 'accept')?.traits[0].text).toBe('不爱早起');
  });
  it('预填条件，保留手填覆盖，退出本次后不再注入', () => {
    const memory = learn('一直不爱早起，平时喜欢慢节奏旅行，高铁优先，平时不吃辣').memory;
    const draft = draftSchema.parse(applyPreferences(emptyDraft(), preferenceHints(memory)));
    expect(draft).toMatchObject({
      origin: '南京',
      pace: 'relaxed',
      startTime: '10:00',
      diet: '不吃辣',
      transport: '高铁优先',
    });
    const edited = { ...draft, startTime: '11:00', diet: '不吃牛肉' };
    expect(planningInput(edited)).not.toContain('不爱早起');
    const cleared = withoutPreferences(edited);
    expect(cleared).toMatchObject({
      origin: '',
      startTime: '11:00',
      pace: 'balanced',
      diet: '不吃牛肉',
      transport: '灵活选择',
      preferences: [],
    });
    expect(planningInput(cleared)).not.toContain('高铁优先');
  });
  it('静音住宿偏好影响召回顺序，不当作酒店事实', () => {
    const hints = preferenceHints(learn('一直喜欢安静的住宿').memory);
    const sources = ['普通酒店', '隔音好，安静的酒店', '隔音差的酒店'].map(
      (title, i) => ({ title, url: 'https://hotels.ctrip.com/hotels/' + (12345 + i) + '.html' }) as Source,
    );
    expect(
      rankDiscoveredHotels(sources, {
        hotelPreference: hotelPreference(applyPreferences(emptyDraft(), hints)),
      })[0],
    ).toBe(sources[1]);
  });
  it('早起例外逐日回显，缺数据时不打勾', () => {
    const draft = applyPreferences(emptyDraft(), preferenceHints(learn('我讨厌早起').memory));
    const report = (...starts: string[]) =>
      preferenceReport(draft, { days: starts.map((start) => ({ items: [{ start }] })) } as TravelPlan).find(
        (r) => r.label === '不爱早起',
      )!.detail;
    expect(report('10:00', '08:30')).toContain('第2天 08:30');
    expect(report('10:00', '11:00')).toContain('✓');
    expect(report('10:00', '未知')).not.toContain('✓');
  });
  it('不同旅行重复采纳才建议，不自动定性', () => {
    const first = noteStayChoice(auto, 'a', '海边民宿');
    expect(noteStayChoice(first, 'a', '湖畔民宿').staySignal?.suggested).toBe(false);
    const second = noteStayChoice(first, 'b', '江南客栈');
    expect(second.staySignal?.suggested).toBe(true);
    expect(second.traits).toHaveLength(0);
  });
});

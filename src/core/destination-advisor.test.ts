import { prepareIntent } from './counsel-intent';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {

  COUNSELING_STYLES,
  runCounselingTurn,
} from './destination-advisor';
import {
  createNewCounselSession,
  deleteCounselSession,
  mergeAutoMemoryTraits,
  profileSummaryLine,
  updateCounselorPreference,
  updateTravelerProfile,
  upsertCounselSession,
  type DestinationProposal,
  type TravelerMemory,
} from './traveler-memory';
import type { Settings, TripDraft } from './types';

const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('../platform/bridge', () => ({ request }));

const settings: Settings = {
  provider: 'deepseek',
  model: 'deepseek-flash',
  searchEnabled: true,
  hasKey: true,
  hasAmapKey: false,
};

const baseDraft: TripDraft = {
  origin: '',
  destination: '',
  waypoints: [],
  startDate: '2026-05-01',
  endDate: '2026-05-03',
  startTime: '08:00',
  endTime: '21:00',
  budget: 3000,
  budgetType: 'total',
  includeTransport: true,
  travelers: 1,
  companions: '独自旅行',
  pace: 'balanced',
  interests: [],
  transport: '高铁优先',
  hotel: '舒适型',
  diet: '',
  mustVisit: '',
  notes: '',
  description: '',
};

beforeEach(() => {
  request.mockReset();
});

describe('心旅室旅行对话 (destination-advisor + traveler-memory)', () => {
  it('支持三种咨询流派与自定义性格期待，首轮先看见人不强推目的地', async () => {
    expect(COUNSELING_STYLES.map(s => s.id)).toEqual(['empathy', 'cognitive', 'imagery']);

    let mem: TravelerMemory = {
      preferredStyle: 'empathy',
      customCounselorNote: '',
      profile: { homeCity: '', identity: '', usualCompanion: '', bio: '' },
      traits: [],
    };
    mem = updateTravelerProfile(mem, {
      homeCity: '上海',
      identity: '职场上班族',
      usualCompanion: '常独自出门',
    });
    mem = updateCounselorPreference(mem, {
      preferredStyle: 'cognitive',
      customCounselorNote: '多倾听少说教，像冷静克制的哲学系朋友',
    });
    expect(profileSummaryLine(mem.profile)).toBe('上海 · 职场上班族 · 常独自出门');

    request.mockResolvedValueOnce({
      choices: [{
        finish_reason: 'tool_calls',
        message: {
          content: null,
          tool_calls: [{
            id: 'call_open',
            type: 'function',
            function: {
              name: 'respond_as_counselor',
              arguments: JSON.stringify({
                reply: '年底这一阵是不是总觉得日子被排得太满，连喘气都要看表？先不聊去哪，最近有没有哪个瞬间，让你特别想把自己从日常里抽出来？',
                insights: ['处于年底高频运转后的抽离渴望'],
                longTermTraits: [],
                gentlePrompts: ['最近确实很累', '只是觉得太重复'],
                // Guardrail test: even if model mistakenly returns a proposal on turn 0, it must be stripped.
                proposals: [{
                  city: '松阳',
                  tagline: '不应在开场出现',
                  soulNote: '首轮应先倾听人',
                  honestCaveat: '测试守卫',
                }],
              }),
            },
          }],
        },
      }],
    });

    const res = await runCounselingTurn({
      history: [],
      existingInsights: [],
      memory: mem,
      style: 'cognitive',
      settings,
      signal: new AbortController().signal,
    });

    expect(res.reply).toContain('先不聊去哪');
    expect(res.proposals).toBeUndefined();
    expect(res.gentlePrompts).toHaveLength(2);
  });

  it('管理历史与偏好，草稿仅传递明确的旅行要求', async () => {
    let mem: TravelerMemory = {
      preferredStyle: 'empathy',
      customCounselorNote: '',
      profile: { homeCity: '上海', identity: '自由职业 · 可错峰', usualCompanion: '常独自出门', bio: '' },
      traits: [],
    };
    mem = mergeAutoMemoryTraits(mem, [
      { category: 'dealbreaker', text: '排斥社交式打卡与排长队' },
      { category: 'dealbreaker', text: '排斥社交式打卡与排长队' }, // dedupe
    ]);
    expect(mem.traits).toHaveLength(1);
    expect(mem.traits[0].source).toBe('auto');

    // Multi-session CRUD
    const s1 = createNewCounselSession('empathy');
    const s2 = createNewCounselSession('imagery');
    let list = upsertCounselSession([], s1);
    list = upsertCounselSession(list, s2);
    expect(list).toHaveLength(2);
    list = deleteCounselSession(list, s1.id);
    expect(list).toHaveLength(1);
    expect(list[0].id).toBe(s2.id);

    // Proposal -> TripDraft conversion
    const proposal: DestinationProposal = {
      city: '松阳',
      region: '浙南',
      tagline: '云雾夯土里的慢时间',
      soulNote: '不催你打卡，清晨老街热气与山间雾色刚好安顿此刻的低电量。',
      honestCaveat: '晚九点后很安静，去古村需提前约车',
      suggestedPace: 'relaxed',
      suggestedInterests: ['自然风光', '当地美食'],
      notesHint: '住县城老街周边，留白半天在茶山发呆',
    };

    const nextDraft = prepareIntent(baseDraft, proposal, {
      constraints: ['每天留半天自由活动'],
    }, mem.profile.homeCity);
    expect(nextDraft.origin).toBe('上海');
    expect(nextDraft.destination).toBe('松阳');
    expect(nextDraft.pace).toBe('relaxed');
    expect(nextDraft.notes).toContain('每天留半天自由活动');
    expect(nextDraft.notes).not.toContain('需要从效率焦虑里抽离');
    expect(nextDraft.notes).not.toContain('排斥社交式打卡与排长队');
  });
});

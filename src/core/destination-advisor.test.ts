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

const conversation=()=>({
  history:[{id:'one',createdAt:new Date().toISOString(),role:'user' as const,content:'我只想聊聊，不想出门。'}],
  existingInsights:[],style:'empathy' as const,settings,signal:new AbortController().signal,
  memory:{preferredStyle:'empathy' as const,customCounselorNote:'',traits:[],profile:{identity:'',homeCity:'',usualCompanion:'',bio:''}},
});
it('accepts long natural answers without a tool call or forced recommendations',async()=>{
  const reply='**可以。** 我们可以慢慢聊。'.repeat(42);
  request.mockResolvedValueOnce({choices:[{finish_reason:'stop',message:{content:reply}}]});
  const answer=await runCounselingTurn(conversation());
  expect(answer.reply).toBe(reply);
  expect(answer.proposals).toBeUndefined();
  expect(request.mock.calls[0][1].tool_choice).toBeUndefined();
  expect(request).toHaveBeenCalledTimes(1);
});
it('can search and then finish with natural text',async()=>{
  request.mockResolvedValueOnce({choices:[{finish_reason:'tool_calls',message:{content:null,tool_calls:[
    {type:'function',id:'call1',function:{name:'search_web',arguments:JSON.stringify({query:'杭州 展览'})}},
  ]}}]}).mockResolvedValueOnce({results:[{title:'展览公告',url:'https://example.org'}]}).mockResolvedValueOnce({
    choices:[{finish_reason:'stop',message:{content:'可以看看这份展览公告。'}}]});
  const answer=await runCounselingTurn(conversation());
  expect(answer.reply).toContain('公告');
  expect(request.mock.calls.map(c=>c[0])).toEqual(['chat','search','chat']);
});


it('明确目的地的天气请求直接携带日期证据，普通对话不受影响',async()=>{
  const opts=conversation();
  opts.history[0].content='这次想从南京去成都，查一下天气';
  const date=new Date(Date.now()+28800000).toISOString().slice(0,10);
  request.mockResolvedValueOnce({status:'1',geocodes:[{city:'成都市',province:'四川省',level:'市',adcode:'510100',location:'104.07,30.57'}]})
    .mockResolvedValueOnce({status:'0'})
    .mockResolvedValueOnce({latitude:30.57,longitude:104.07,utc_offset_seconds:28800,daily_units:{temperature_2m_max:'°C',temperature_2m_min:'°C'},daily:{time:[date],weather_code:[3],temperature_2m_min:[2],temperature_2m_max:[13]}})
    .mockResolvedValueOnce({choices:[{finish_reason:'stop',message:{content:'阴天。'}}]});
  await runCounselingTurn({...opts,settings:{...opts.settings,hasAmapKey:true}});
  expect(request.mock.calls.map(c=>c[0])).toEqual(['amap_geocode','amap_weather','open_meteo','chat']);
  expect(JSON.stringify(request.mock.calls[3][1])).toContain('2～13℃');
});

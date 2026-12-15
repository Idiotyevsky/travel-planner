import type { AgentTool } from '@earendil-works/pi-agent-core';
import { Type } from 'typebox';
import { z } from 'zod';
import { runPiToolLoop } from './agent-harness';
import { cleanTravelProse } from './editorial-polish';
import { editorialVoicePrompt } from './editorial-voice';
import { canUseLlm } from './providers';
import {
  memoryToPromptContext,
  proposalStripSchema,
  travelIntentSchema,
  type TravelIntent,
  type CounselingStyleId,
  type CounselMessage,
  type DestinationProposal,
  type MemoryCategory,
  type TravelerMemory,
} from './traveler-memory';
import {
  filterAndRankProposals,
  footprintContextForCounsel,
  type FootprintsStore,
} from './travel-footprints';
import type { Settings } from './types';

export type CounselingStyle = {
  id: CounselingStyleId;
  name: string;
  tagline: string;
  openingHint: string;
  promptStyle: string;
};

export const COUNSELING_STYLES: CounselingStyle[] = [
  {
    id: 'empathy',
    name: '温润共情',
    tagline: '人本倾听 · 接住情绪与留白',
    openingHint: '最近过得怎么样，有什么想慢慢聊的吗？',
    promptStyle: '你是人本主义倾听风格的旅行咨询师：温柔、沉静、不评判。先接住对方话里的情绪与疲惫，轻轻映照出没说透的渴望，再留一个温和开放的小空间，不急着替对方下结论。',
  },
  {
    id: 'cognitive',
    name: '认知洞察',
    tagline: '温和敏锐 · 看见潜台词与取舍',
    openingHint: '这次想出门，你心里最想逃开或找回的到底是什么？',
    promptStyle: '你是认知洞察风格的旅行咨询师：温和但极敏锐。善于轻轻点破“嘴上想去、真去会累”的内在矛盾，帮对方看清真实底线和取舍，说话干净见骨、不端架子。',
  },
  {
    id: 'imagery',
    name: '意象漫游',
    tagline: '从光影、气候与街巷画面聊起',
    openingHint: '如果明天醒来，窗外可以换一处风景，你最想看见什么？',
    promptStyle: '你是意象漫游风格的旅行咨询师：绕开干巴巴的参数，用真实的清晨光线、空气湿度、街角热汤或山海画面去唤醒对方的感官向往，让人慢慢听见自己想去哪。',
  },
];

export function getCounselingStyle(id?: CounselingStyleId): CounselingStyle {
  return COUNSELING_STYLES.find((item) => item.id === id) || COUNSELING_STYLES[0];
}

export const counselingTurnSchema = z.object({
  intent: travelIntentSchema.optional().catch(undefined),
  reply: z.string().trim().min(1).max(360),
  sessionTitle: z.string().trim().min(2).max(28).optional(),
  insights: z.array(z.string().trim().min(2).max(60)).max(6).default([]),
  longTermTraits: z
    .array(
      z.object({
        category: z.enum(['vibe', 'pace', 'dealbreaker', 'stay', 'food', 'general']),
        text: z.string().trim().min(2).max(60),
        quote: z.string().max(100).optional().catch(undefined),
      }),
    )
    .max(2)
    .default([]),
  gentlePrompts: z.array(z.string().trim().min(2).max(16)).max(2).default([]),
  proposals: z.array(proposalStripSchema).max(3).optional(),
});
export type CounselingTurnResponse = z.infer<typeof counselingTurnSchema>;

const counselingParams = Type.Object({
  intent: Type.Optional(
    Type.Object(
      {
        origin: Type.Optional(Type.String()),
        startDate: Type.Optional(Type.String({ description: 'YYYY-MM-DD' })),
        endDate: Type.Optional(Type.String({ description: 'YYYY-MM-DD' })),
        days: Type.Optional(Type.Integer({ minimum: 1, maximum: 14 })),
        travelers: Type.Optional(Type.Integer({ minimum: 1, maximum: 30 })),
        budget: Type.Optional(Type.Number()),
        budgetType: Type.Optional(Type.Union([Type.Literal('person'), Type.Literal('total')])),
        transport: Type.Optional(Type.String()),
        constraints: Type.Optional(Type.Array(Type.String(), { maxItems: 8 })),
      },
      { description: '本次已明确的全部旅行条件。金额单位元。未明确的字段省略，不推测。' },
    ),
  ),
  reply: Type.String({ description: '自然简短地回应，每次最多问一个问题。' }),
  sessionTitle: Type.Optional(Type.String({ description: '简短旅行主题，避免记录私事' })),
  insights: Type.Array(Type.String(), { maxItems: 6, description: '仅保留用户说过的旅行想法，不做心理分析。' }),
  longTermTraits: Type.Array(
    Type.Object({
      category: Type.Union([
        Type.Literal('vibe'),
        Type.Literal('pace'),
        Type.Literal('dealbreaker'),
        Type.Literal('stay'),
        Type.Literal('food'),
        Type.Literal('general'),
      ]),
      text: Type.String({ description: '明确的长期旅行偏好，不含情绪、身份或隐私' }),
      quote: Type.Optional(Type.String({description:'最新用户消息中表达该习惯的逐字短句'})),
    }),
    { maxItems: 2, description: '仅供用户选择保存的偏好' },
  ),
  gentlePrompts: Type.Array(Type.String(), {
    maxItems: 2,
    description:
      '最多 0–2 个极轻的起手搭腔（严格 3–12 字，仅在开场或用户可能不知如何接话时提供；平时可为空数组，绝不要做成选择题）。',
  }),
  proposals: Type.Optional(
    Type.Array(
      Type.Object({
        city: Type.String({ description: '具体城市或目的地名（如 松阳、泉州、大理沙溪）' }),
        region: Type.Optional(Type.String({ description: '简短省区（如 浙南、福建、云南）' })),
        tagline: Type.String({ description: '6–14字气质短签' }),
        soulNote: Type.String({ description: '1–2句（25–75字）：紧扣对方此刻心境与需求，解释为什么这座城最合拍' }),
        honestCaveat: Type.String({ description: '1句大实话提醒，不粉饰（12–45字）' }),
        transitHint: Type.Optional(Type.String({ description: '结合出发地估算大致交通方式、单程耗时与建议天数（如 上海高铁约3小时 · 适合2–3天）' })),
        budgetHint: Type.Optional(Type.String({ description: '大致人均参考花费区间与物价体感（如 人均约 ¥1,200–1,800 · 吃住实惠）' })),
        seasonFit: Type.Optional(Type.String({ description: '结合当前季节给出常规气候与游览体感（如 12月晴日多、午后约16°C）' })),
        highlights: Type.Optional(Type.Array(Type.String(), { minItems: 3, maxItems: 4, description: '3–4 个具体的代表性去处或在地风物体验（如 西街早市面线糊、开元寺晒太阳）' })),
        daySketch: Type.Optional(Type.String({ description: '1–2句有画面感的「舒服的一天」素描，让用户立刻想象出身临其境的节奏（30–75字）' })),
        suggestedPace: Type.Optional(
          Type.Union([Type.Literal('relaxed'), Type.Literal('balanced'), Type.Literal('packed')]),
        ),
        suggestedInterests: Type.Optional(Type.Array(Type.String(), { maxItems: 4 })),
        notesHint: Type.Optional(Type.String({ description: '带去后续行程规划的一句心境落地提醒' })),
      }),
      { minItems: 1, maxItems: 3, description: '当用户明确要求推荐、或彼此深入聊透后给出 1 至 3 个有差异的目的地（务必填齐 transitHint/budgetHint/seasonFit/highlights/daySketch 让提案页信息充实好决策）。' },
    ),
  ),
});

const KNOWN_INTERESTS = new Set([
  '当地美食',
  '自然风光',
  '历史人文',
  '城市漫步',
  '摄影打卡',
  '亲子体验',
  '艺术展馆',
  '购物休闲',
]);

function cleanProposal(card: DestinationProposal): DestinationProposal {
  return {
    ...card,
    tagline: cleanTravelProse(card.tagline) || card.tagline,
    soulNote: cleanTravelProse(card.soulNote) || card.soulNote,
    honestCaveat: cleanTravelProse(card.honestCaveat) || card.honestCaveat,
    ...(card.daySketch ? { daySketch: cleanTravelProse(card.daySketch) || card.daySketch } : {}),
    suggestedInterests: card.suggestedInterests?.filter((item) => KNOWN_INTERESTS.has(item)),
  };
}

function currentSeasonContext(): string {
  const now = new Date();
  const month = now.getMonth() + 1;
  const season =
    month >= 3 && month <= 5 ? '春' : month >= 6 && month <= 8 ? '夏' : month >= 9 && month <= 11 ? '秋' : '冬';
  return `${now.getFullYear()}年${month}月（${season}季）`;
}

export async function runCounselingTurn(opts: {
  history: CounselMessage[];
  intent?: TravelIntent;
  existingInsights: string[];
  memory: TravelerMemory;
  footprints?: FootprintsStore;
  sessionRejected?: string[];
  style: CounselingStyleId;
  settings: Settings;
  signal: AbortSignal;
}): Promise<CounselingTurnResponse> {
  const { history, existingInsights, memory, footprints, sessionRejected, style, settings, signal } = opts;
  if (!canUseLlm(settings, 'fast')) {
    throw new Error('请先在「设置」中配置模型连接');
  }

  const styleConfig = getCounselingStyle(style);
  const userTurns = history.filter((item) => item.role === 'user').length;
  const memoryText = memoryToPromptContext(memory);
  const footprintText = footprints ? footprintContextForCounsel(footprints, sessionRejected) : '';
  const latestUserText = [...history].reverse().find((m) => m.role === 'user')?.content || '';
  const customNote = memory.customCounselorNote?.trim();

  let accepted: CounselingTurnResponse | undefined;

  const respondTool: AgentTool<typeof counselingParams> = {
    name: 'respond_as_counselor',
    label: '旅行建议',
    description: '回复用户并整理本次旅行意向。',
    parameters: counselingParams,
    execute: async (_id, params) => {
      const parsed = counselingTurnSchema.parse(params);
      // Guardrail: never pitch destination strips before the user has even spoken once.
      const allowProposals = userTurns >= 1;
      const cleanedProposals =
        allowProposals && parsed.proposals?.length ? parsed.proposals.map(cleanProposal) : undefined;
      const filteredProposals =
        cleanedProposals && footprints
          ? filterAndRankProposals(cleanedProposals, footprints, {
              sessionRejected,
              explicitUserText: latestUserText,
            })
          : cleanedProposals;
      accepted = {
        ...parsed,
        reply: cleanTravelProse(parsed.reply) || parsed.reply,
        proposals: filteredProposals?.length ? filteredProposals : undefined,
      };
      return {
        content: [
          { type: 'text', text: JSON.stringify({ ok: true, hasProposals: Boolean(accepted.proposals?.length) }) },
        ],
        details: { insights: accepted.insights.length },
        terminate: true,
      };
    },
  };

  const systemPrompt = `你是「拾途 · 心旅室」的专属旅行咨询师，像一位极懂人性的老友与咨询师，先安静看见眼前这个人，再把这份心境自然落到契合的去处。
${styleConfig.promptStyle}
${customNote ? '用户希望的说话方式：' + customNote : ''}
${editorialVoicePrompt}
对谈原则：
1. 先看见人，不急着推销：如果对话刚开始（history 为空），请结合用户的个人档案（身份、常驻城市）与当前季节，用 1–2 句像熟人见面一样自然贴身的开场白开启对话，严禁提及城市推荐或查户口问预算。
2. 前 1–2 轮专注接住对方的情绪、近况、内在张力与隐性渴望，温和地帮对方听清自己真正需要什么；除非用户明确要求「直接推荐 / 找几个地方」，否则不要急着抛出 proposals。
3. 尊重边界与安全：不强行追问隐私，不做医学诊断；遇到迫切的人身危险时优先鼓励联系当地紧急服务和身边可信任的人，暂停推荐。
4. 当用户主动想听推荐，或彼此已聊透（>=2–3轮）水到渠成时，给出 1–3 个风格有明显区别的 proposals，并填齐 transitHint（交通与天数）、budgetHint（参考预算）、seasonFit（当季体感）、highlights（3–4个具体风物体验）和 daySketch（舒服的一天素描），让提案页信息丰满好决策；同时诚实说明未实时联网核价/查天气。
5. 每次回复克制凝练（2–3 句，约 40–95 字），每次最多轻问一个问题，不用标题和列表，不夹杂 Markdown 星号。
6. intent 按最新表述整合已明确的旅行条件；constraints 只写可执行的旅行要求，不记录私事；longTermTraits 仅在听出稳定长期偏好时给出 0–2 条。只从最新用户原话提取本人的长期旅行习惯，逐条附 quote，不从档案、既往消息或推荐推断。只提本次、尝试、临时情绪和他人偏好不提取。
7. 给出三个去处时，前两个贴合当前要求，第三个在不违背预算、时间和明确要求的前提下，保留相同气质，换一种地貌或体验，用一句话说明共同点。不要为凑数突破限制。仅调用 respond_as_counselor。`;
  const userPrompt = JSON.stringify({
    today: new Date().toLocaleDateString('sv-SE'),
    season: currentSeasonContext(),
    profile: memoryText,
    ...(footprintText ? { footprints: footprintText } : {}),
    ideas: existingInsights,
    intent: opts.intent,
    messages: history
      .slice(-20)
      .map(({ role, content, proposals }) => ({ role, content, cities: proposals?.map((p) => p.city) })),
  });

  await runPiToolLoop({
    settings,
    slot: 'fast',
    signal,
    stage: 'counseling-room',
    title: '心旅室对话',
    maxRounds: 2,
    maxCalls: 2,
    maxTokens: 2400,
    maxElapsedMs: 38000,
    forceToolName: 'respond_as_counselor',
    systemPrompt,
    userPrompt,
    tools: [respondTool],
  });

  if (!accepted) {
    throw new Error('回复失败，请重试。');
  }
  return accepted;
}

export type { MemoryCategory };

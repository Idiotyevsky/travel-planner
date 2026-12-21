import {researchContext} from './trip-research';
import { preferenceContext } from './travel-preferences';
import type { AgentEvent, AgentMessage as PiAgentMessage, AgentTool } from '@earendil-works/pi-agent-core';
import { Type } from 'typebox';
import { z } from 'zod';
import { createShituPiAgent } from './pi-runtime';
import { canUseLlm, resolveLlmEndpoint } from './providers';
import { buildEditorialVoicePrompt } from './editorial-voice';
import { cleanTravelProse, sanitizePlanProse } from './editorial-polish';
import { discoverWorkspaceHotels } from './hotel-workspace';
import { tripBudgetOverview } from './trip-budget';
import { revalidateTrip } from './trip-validation';
import { tripWeatherRows, weatherRowText } from './weather-evidence';
import { planSchema, type SavedTrip, type Settings } from './types';

export type AdvisorMessage = {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  editSummary?: string;
  touchedDates?: string[];
  undoId?: string;
  undone?: boolean;
  followUps?: string[];
  toolTrace?: string[];
};

export type AdvisorProgress = {
  phase: 'thinking' | 'tool' | 'steered';
  label: string;
  toolName?: string;
};

export type AdvisorRunController = {
  /** Inject a mid-run steering instruction into the active Pi Agent loop. */
  steer: (instruction: string) => void;
  /** Cancel the active Pi Agent run immediately. */
  abort: () => void;
};

export type AdvisorTurnResult =
  | { kind: 'answer'; reply: string; followUps?: string[]; toolTrace?: string[] }
  | { kind: 'edited'; reply: string; editSummary: string; touchedDates: string[]; nextTrip: SavedTrip; followUps?: string[]; toolTrace?: string[] };

const scopedDayEditSchema = z.object({
  summary: z.string().trim().min(2).max(120),
  reply: z.string().trim().min(4).max(600),
  days: z.array(planSchema.shape.days.element).max(14).optional(),
  tips: z.array(z.string().trim().min(4).max(160)).max(8).optional(),
  followUps: z.array(z.string().trim().min(2).max(40)).max(3).optional(),
});

const inspectParams = Type.Object({
  topic: Type.Union([
    Type.Literal('hotel'),
    Type.Literal('budget'),
    Type.Literal('bookings'),
    Type.Literal('weather'),
    Type.Literal('day'),
  ], { description: '要查阅的行程维度：hotel(已选酒店与周边候选)、budget(分项预算)、bookings(交通与门票预订)、weather(天气预报)、day(某天详细日程)' }),
  dayNumber: Type.Optional(Type.Integer({ minimum: 1, description: '当 topic 为 day 时指定第几天（从 1 开始）' })),
});

const answerParams = Type.Object({
  reply: Type.String({ description: '凝练清晰、温暖实用的汉语回答，不出现内部来源编号与审计腔' }),
  followUps: Type.Optional(Type.Array(Type.String(), { description: '最多 2 个简短的后续追问或微调建议' })),
});

const editItemSchema = Type.Object({
  start: Type.String(),
  end: Type.String(),
  title: Type.String(),
  category: Type.Union([
    Type.Literal('transport'),
    Type.Literal('sight'),
    Type.Literal('meal'),
    Type.Literal('rest'),
    Type.Literal('hotel'),
  ]),
  description: Type.String(),
  location: Type.String(),
  transport: Type.String(),
  bookingId: Type.Optional(Type.String()),
  optionIndex: Type.Optional(Type.Integer()),
  cost: Type.Union([Type.Number(), Type.Null()]),
  sourceIds: Type.Array(Type.String()),
});

const editDaySchema = Type.Object({
  date: Type.String(),
  theme: Type.String(),
  city: Type.Optional(Type.String()),
  items: Type.Array(editItemSchema),
});

const editParams = Type.Object({
  summary: Type.String({ description: '12-30字概括本次修改了什么（如“第 2 天下午改为平江路茶馆慢歇”）' }),
  reply: Type.String({ description: '向旅行者说明修改要点与节奏变化，简雅清晰' }),
  days: Type.Optional(Type.Array(editDaySchema, {
    description: '仅包含需要更新的日期完整对象（保持原 date 字符串，items 按时间顺序不重叠）',
  })),
  tips: Type.Optional(Type.Array(Type.String(), { description: '若需要同步更新出行贴士则提供完整列表，否则省略' })),
  followUps: Type.Optional(Type.Array(Type.String(), { description: '最多 2 个后续建议' })),
});

/** Apply validated scoped day/tip edits onto a trip while strictly protecting untouched days and booked items. */
export function applyScopedAdvisorEdit(
  trip: SavedTrip,
  payload: z.infer<typeof scopedDayEditSchema>,
): { nextTrip: SavedTrip; touchedDates: string[] } {
  const next = structuredClone(trip);
  const validDates = new Set(next.plan.days.map(day => day.date));
  const booked = new Set([
    ...next.bookedIds,
    ...(next.bookingPayments?.map(payment => payment.bookingId) || []),
  ]);
  const touchedDates: string[] = [];

  if (payload.days?.length) {
    for (const incoming of payload.days) {
      if (!validDates.has(incoming.date)) {
        throw new Error(`日期 ${incoming.date} 不在当前行程范围内，无法局部改写。`);
      }
      const idx = next.plan.days.findIndex(day => day.date === incoming.date);
      const originalDay = next.plan.days[idx];
      // Protect any booked items on that day from being silently dropped
      const requiredBookedIds = new Set(
        originalDay.items
          .map(item => item.bookingId)
          .filter((id): id is string => Boolean(id && booked.has(id))),
      );
      for (const id of requiredBookedIds) {
        if (!incoming.items.some(item => item.bookingId === id)) {
          throw new Error('该日包含已预订项目，不能直接移除；请保留原预订或先取消已订标记。');
        }
      }
      const allowedSourceIds = new Set(next.sources.map(source => source.id));
      const cleanedItems = incoming.items.map(item => ({
        ...item,
        sourceIds: (item.sourceIds || []).filter(id => allowedSourceIds.has(id)),
      }));
      next.plan.days[idx] = {
        ...originalDay,
        ...incoming,
        city: incoming.city || originalDay.city,
        items: cleanedItems,
      };
      touchedDates.push(incoming.date);
    }
  }

  if (payload.tips?.length) {
    next.plan.tips = payload.tips.map(cleanTravelProse).filter(tip => tip.length >= 4);
  }

  next.plan = sanitizePlanProse(next.plan);
  next.updatedAt = new Date(Math.max(Date.now(), Date.parse(trip.updatedAt) + 1)).toISOString();
  // Drop stale AI route guide for touched dates so the schematic immediately reflects the new stops
  if (next.routeGuides && touchedDates.length) {
    for (const date of touchedDates) delete next.routeGuides[date];
  }
  return { nextTrip: revalidateTrip(next), touchedDates };
}

function inspectTripSection(trip: SavedTrip, topic: 'hotel' | 'budget' | 'bookings' | 'weather' | 'day', dayNumber?: number): unknown {
  if (topic === 'hotel') {
    const hotels = discoverWorkspaceHotels(trip);
    const selected = hotels.find(h => h.selected);
    return {
      stayArea: trip.plan.stay.area,
      selectedHotel: selected
        ? { name: selected.name, roomName: selected.roomName, nightlyPrice: selected.nightlyPrice, booked: selected.booked }
        : null,
      nearbyCandidates: hotels.slice(0, 6).map(h => ({
        name: h.name,
        rating: h.rating,
        nightlyPrice: h.nightlyPrice,
        areaMatched: h.areaMatched,
        freeCancel: h.freeCancel,
      })),
    };
  }
  if (topic === 'budget') {
    const overview = tripBudgetOverview(trip);
    return {
      estimatedTotal: overview.hasKnownAmount ? overview.amount : null,
      ceiling: overview.ceiling,
      travelers: trip.draft.travelers,
      categories: trip.plan.budget.map(row => ({
        category: row.category,
        amount: row.amount,
        note: row.note,
      })),
    };
  }
  if (topic === 'bookings') {
    return trip.plan.bookings
      .filter(b => b.category !== 'hotel')
      .map(b => ({
        id: b.id,
        category: b.category,
        title: b.title,
        priority: b.priority,
        when: b.when,
        strategy: b.strategy,
        booked: trip.bookedIds.includes(b.id),
      }));
  }
  if (topic === 'weather') {
    const rows = tripWeatherRows(trip);
    return rows.length
      ? {
          days: rows.map(row => ({
            date: row.date,
            city: row.city,
            status: row.status,
            summary: weatherRowText(row),
          })),
        }
      : { status: 'unavailable', notice: '当前行程尚未拉取实况天气预报' };
  }
  const idx = Math.max(0, Math.min((dayNumber ?? 1) - 1, trip.plan.days.length - 1));
  const day = trip.plan.days[idx];
  return day
    ? { dayNumber: idx + 1, date: day.date, city: day.city || trip.draft.destination, theme: day.theme, items: day.items }
    : { error: '未找到对应日期' };
}

function toolActivityLabel(toolName: string, args: Record<string, unknown> | undefined): string {
  if (toolName === 'inspect_trip_details') {
    const map: Record<string, string> = {
      hotel: '正在核对已选酒店与周边住宿…',
      budget: '正在核算分项预算明细…',
      bookings: '正在核对车次与门票预订要求…',
      weather: '正在查看行程天气情况…',
      day: '正在细读当日行程安排…',
    };
    return map[String(args?.topic || '')] || '正在查阅行程细节…';
  }
  if (toolName === 'apply_scoped_itinerary_edit') return '正在为您局部改写日程并校验冲突…';
  if (toolName === 'answer_travel_question') return '正在整理旅行建议…';
  return '正在执行顾问工具…';
}

/** Resident conversational travel advisor powered by @earendil-works/pi-agent-core. */
export async function runTravelAdvisorTurn(options: {
  trip: SavedTrip;
  activeDayIndex: number;
  history: AdvisorMessage[];
  userMessage: string;
  settings: Settings;
  signal: AbortSignal;
  onProgress?: (step: AdvisorProgress) => void;
  onController?: (controller: AdvisorRunController) => void;
}): Promise<AdvisorTurnResult> {
  const { trip, activeDayIndex, history, userMessage, settings, signal, onProgress, onController } = options;
  if (!canUseLlm(settings, 'fast')) throw new Error('请先在「设置」中配置模型连接，再与旅行顾问对话。');
  const activeEndpoint = resolveLlmEndpoint(settings, 'fast');

  const activeDay = trip.plan.days[activeDayIndex];
  const selectedHotel = discoverWorkspaceHotels(trip).find(h => h.selected);
  const compactContext = {
    title: trip.plan.title,
    route: `${trip.draft.origin} → ${[...(trip.draft.waypoints || []), trip.draft.destination].filter(Boolean).join(' → ')}`,
    dates: `${trip.draft.startDate} 至 ${trip.draft.endDate}`,
    travelers: `${trip.draft.travelers}人（${trip.draft.companions}）`,
    budget: `${trip.draft.budget}元（${trip.draft.budgetType === 'total' ? '合计' : '每人'}）`,
    stayArea: trip.plan.stay.area,
    selectedHotel: selectedHotel ? `${selectedHotel.name}（${selectedHotel.roomName}${selectedHotel.nightlyPrice != null ? `，¥${selectedHotel.nightlyPrice}/晚` : ''}）` : undefined,
    bookedIds: trip.bookedIds,
    viewingDay: activeDay ? `第 ${activeDayIndex + 1} 天（${activeDay.date} · ${activeDay.theme}）` : undefined,
    days: trip.plan.days.map((day, idx) => ({
      dayNumber: idx + 1,
      date: day.date,
      city: day.city || trip.draft.destination,
      theme: day.theme,
      items: day.items.map(item => ({
        start: item.start,
        end: item.end,
        category: item.category,
        title: item.title,
        location: item.location,
        transport: item.transport,
        cost: item.cost,
        bookingId: item.bookingId,
        description: item.description,
      })),
    })),
    tips: trip.plan.tips,
  };

  let outcome: AdvisorTurnResult | undefined;
  const toolTrace: string[] = [];
  let rounds = 0;
  const maxRounds = 4;

  const inspectTool: AgentTool<typeof inspectParams> = {
    name: 'inspect_trip_details',
    label: '查阅行程细节',
    description: '只读查阅当前行程的住宿候选、分项预算、交通门票规则、天气或某天完整日程。需要确认细节再回答或改稿时调用。',
    parameters: inspectParams,
    execute: async (_toolCallId, params) => {
      const data = inspectTripSection(trip, params.topic, params.dayNumber);
      return {
        content: [{ type: 'text', text: JSON.stringify(data) }],
        details: { topic: params.topic },
      };
    },
  };

  const answerTool: AgentTool<typeof answerParams> = {
    name: 'answer_travel_question',
    label: '整理旅行建议',
    description: '只读回答用户的旅行咨询（穿衣、美食风味、排队技巧、雨天备选、预算拆解、路线解读等），不修改行程数据。',
    parameters: answerParams,
    execute: async (_toolCallId, params) => {
      const parsed = z.object({
        reply: z.string().trim().min(2).max(1200),
        followUps: z.array(z.string().trim().min(2).max(40)).max(3).optional(),
      }).parse(params);
      outcome = {
        kind: 'answer',
        reply: cleanTravelProse(parsed.reply) || parsed.reply,
        followUps: parsed.followUps,
        toolTrace: [...toolTrace],
      };
      return {
        content: [{ type: 'text', text: JSON.stringify({ accepted: true }) }],
        details: { kind: 'answer' },
        terminate: true,
      };
    },
  };

  const editTool: AgentTool<typeof editParams> = {
    name: 'apply_scoped_itinerary_edit',
    label: '局部改写日程',
    description: '对用户明确要求修改的特定日期、活动或贴士进行轻量局部改稿。只返回发生变更的日期完整对象，未提及的日期不要返回；不得删改已预订项目。',
    parameters: editParams,
    execute: async (_toolCallId, params) => {
      const parsed = scopedDayEditSchema.parse(params);
      const { nextTrip, touchedDates } = applyScopedAdvisorEdit(trip, parsed);
      outcome = {
        kind: 'edited',
        reply: cleanTravelProse(parsed.reply) || parsed.reply,
        editSummary: cleanTravelProse(parsed.summary) || parsed.summary,
        touchedDates,
        nextTrip,
        followUps: parsed.followUps,
        toolTrace: [...toolTrace],
      };
      return {
        content: [{ type: 'text', text: JSON.stringify({ accepted: true, touchedDates }) }],
        details: { kind: 'edited', touchedDates },
        terminate: true,
      };
    },
  };

  const systemPrompt = `你是「拾途」的常驻对话式旅行顾问（基于 Pi Agent 运行时）。你擅长三件事：
1. **按需查证行程细节**（调用 inspect_trip_details）：当你需要核对具体酒店、分项预算、交通/门票预订规则或天气再作答时，先只读查阅，不要猜。
2. **旅行咨询问答**（调用 answer_travel_question）：当用户在问风味美食、穿衣、避坑、雨天备选、是否绕路、预算拆解等问题时，给出凝练清雅、接地气的回答，不改动行程。
3. **轻量局部改稿**（调用 apply_scoped_itinerary_edit）：当用户明确要求修改某一天、增删/替换某项活动、放轻松节奏或补充贴士时，只返回被修改日期的完整对象，绝不碰其他天，绝不删除已预订项目（bookedIds）。

${buildEditorialVoicePrompt(settings.editorialStyle, settings.editorialStyleNote)}

严格规则：
- 仅在用户明确要求修改行程时才调用 apply_scoped_itinerary_edit；单纯咨询或问建议时调用 answer_travel_question。
- 局部改稿时保持起止时间合理且不重叠，保留原有的 bookingId 与有效 sourceIds，不编造不存在的实时票价或具体已核实餐厅报价（可写在地风味品类与街区建议）。
- 如用户要求换整段酒店、重新搜网页查最新房态或跨城改日期，礼貌告知点击顶部「更多 → 深度调整行程」可联网重新查证。`;

  const agent = createShituPiAgent({
    settings,
    systemPrompt,
    tools: [inspectTool, answerTool, editTool],
    streamConfig: {
      slot: 'fast',
      stage: 'advisor',
      maxTokens: 3200,
      thinking: 'disabled',
      beforeRequest: () => {
        rounds++;
        if (rounds > maxRounds) {
          throw new Error('旅行顾问本轮调用次数已达上限，请简化要求后再试。');
        }
      },
    },
    agentOptions: {
      toolExecution: 'sequential',
      steeringMode: 'all',
    },
  });

  // Seed compact trip context + recent conversation history into Pi Agent transcript
  const seededMessages: PiAgentMessage[] = [
    { role: 'user', content: `${preferenceContext(trip.draft,"advisor")}${researchContext(trip.draft,"advisor")}\n当前行程上下文：\n${JSON.stringify(compactContext)}`, timestamp: Date.now() - 1000 },
    ...history.slice(-6).map((msg, idx): PiAgentMessage => {
      const content = msg.editSummary ? `${msg.content}\n（已执行修改：${msg.editSummary}）` : msg.content;
      if (msg.role === 'user') {
        return { role: 'user', content, timestamp: Date.now() - 900 + idx };
      }
      return {
        role: 'assistant',
        content: [{ type: 'text', text: content }],
        api: 'openai-completions',
        provider: activeEndpoint.provider,
        model: activeEndpoint.model,
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
        stopReason: 'stop',
        timestamp: Date.now() - 900 + idx,
      };
    }),
  ];
  agent.state.messages = seededMessages;

  // Wire external AbortSignal + mid-run steering controller
  const onAbort = () => agent.abort();
  signal.addEventListener('abort', onAbort, { once: true });
  onController?.({
    steer: (instruction: string) => {
      const clean = instruction.trim();
      if (!clean) return;
      agent.steer({ role: 'user', content: clean, timestamp: Date.now() });
      onProgress?.({ phase: 'steered', label: `已插入纠偏指令：「${clean.slice(0, 24)}${clean.length > 24 ? '…' : ''}」` });
    },
    abort: () => agent.abort(),
  });

  const unsubscribe = agent.subscribe((event: AgentEvent) => {
    if (event.type === 'turn_start') {
      onProgress?.({ phase: 'thinking', label: rounds === 0 ? '正在阅读当前行程并构思建议…' : '正在整理下一步处理…' });
    } else if (event.type === 'tool_execution_start') {
      const label = toolActivityLabel(event.toolName, event.args as Record<string, unknown> | undefined);
      toolTrace.push(event.toolName);
      onProgress?.({ phase: 'tool', label, toolName: event.toolName });
    }
  });

  try {
    await agent.prompt(userMessage);
    if (signal.aborted) {
      throw new DOMException('已取消本次对话', 'AbortError');
    }
    if (outcome) {
      return { ...outcome, toolTrace: [...toolTrace] };
    }
    if (agent.state.errorMessage) {
      throw new Error(agent.state.errorMessage);
    }
    // Graceful fallback if the model answered directly in plain text without calling a tool
    const lastAssistant = [...agent.state.messages].reverse().find(m => m.role === 'assistant');
    const plainText = lastAssistant && lastAssistant.role === 'assistant'
      ? lastAssistant.content
          .filter((part): part is { type: 'text'; text: string } => part.type === 'text')
          .map(part => part.text)
          .join('\n')
          .trim()
      : '';
    if (plainText) {
      return {
        kind: 'answer',
        reply: cleanTravelProse(plainText) || plainText,
        toolTrace: [...toolTrace],
      };
    }
    throw new Error('旅行顾问暂时没有返回有效回复，请再试一次。');
  } finally {
    unsubscribe();
    signal.removeEventListener('abort', onAbort);
  }
}

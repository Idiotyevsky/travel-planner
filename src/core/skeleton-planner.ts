import { planningInput, preferenceContext } from './travel-preferences';
import type { AgentTool } from '@earendil-works/pi-agent-core';
import { Type } from 'typebox';
import { z } from 'zod';
import { runPiToolLoop } from './agent-harness';
import { canUseLlm } from './providers';
import { editorialVoicePrompt } from './editorial-voice';
import { cleanTravelProse } from './editorial-polish';
import { totalBudget, tripDates } from './validation';
import type { Settings, TripDraft } from './types';

export const tripSkeletonSchema = z.object({
  title: z.string().trim().min(2).max(40),
  summary: z.string().trim().min(10).max(240),
  stayArea: z.string().trim().min(2).max(80),
  stayReason: z.string().trim().min(4).max(200),
  budgetSplit: z.array(z.object({
    category: z.string().trim().min(1).max(30),
    estimate: z.number().nonnegative(),
    note: z.string().trim().max(120),
  })).min(1).max(8),
  days: z.array(z.object({
    date: z.string(),
    city: z.string().trim().min(1).max(40),
    theme: z.string().trim().min(2).max(40),
    highlights: z.array(z.string().trim().min(1).max(60)).min(1).max(8),
    flavorHint: z.string().trim().max(140).optional(),
  })).min(1).max(14),
});

export type TripSkeleton = z.infer<typeof tripSkeletonSchema>;

const skeletonParams = Type.Object({
  title: Type.String({ description: '8-16字富有地域风物美感的凝练标题' }),
  summary: Type.String({ description: '50-100字清雅凝练的行程引言' }),
  stayArea: Type.String({ description: '推荐下榻的核心片区名称（不虚构具体未核实酒店名）' }),
  stayReason: Type.String({ description: '一句话说明选址与通勤优势' }),
  budgetSplit: Type.Array(Type.Object({
    category: Type.String(),
    estimate: Type.Number({ minimum: 0 }),
    note: Type.String(),
  })),
  days: Type.Array(Type.Object({
    date: Type.String(),
    city: Type.String(),
    theme: Type.String({ description: '6-14字凝练主题' }),
    highlights: Type.Array(Type.String(), { description: '3-5个当日核心去处/活动锚点，按时间顺序排列' }),
    flavorHint: Type.Optional(Type.String({ description: '一句话在地风味品类或街区漫步提示（如当地时令面食、老街小吃聚集区，不杜撰具体餐馆名）' })),
  })),
});

function cleanSkeleton(raw: TripSkeleton): TripSkeleton {
  return {
    ...raw,
    title: cleanTravelProse(raw.title) || raw.title,
    summary: cleanTravelProse(raw.summary) || raw.summary,
    stayReason: cleanTravelProse(raw.stayReason) || raw.stayReason,
    days: raw.days.map(day => ({
      ...day,
      theme: cleanTravelProse(day.theme) || day.theme,
      ...(day.flavorHint ? { flavorHint: cleanTravelProse(day.flavorHint) } : {}),
    })),
  };
}

/** Stage 1 of two-stage co-creation: generate a fast, readable itinerary skeleton (~10s, Pi Agent). */
export async function generateTripSkeleton(
  draft: TripDraft,
  settings: Settings,
  signal: AbortSignal,
): Promise<TripSkeleton> {
  if (!canUseLlm(settings, 'fast')) throw new Error('请先在「设置」中配置模型连接');
  const dates = tripDates(draft);
  let accepted: TripSkeleton | undefined;
  const submitTool: AgentTool<typeof skeletonParams> = {
    name: 'submit_trip_skeleton',
    label: '提交行程骨架',
    description: '提交两段式规划第一阶段的行程骨架：标题、引言、下榻片区、初步预算分配、每日主题与核心游览锚点、在地风味建议。',
    parameters: skeletonParams,
    execute: async (_id, params) => {
      accepted = cleanSkeleton(tripSkeletonSchema.parse(params));
      return {
        content: [{ type: 'text', text: JSON.stringify({ accepted: true, days: accepted.days.length }) }],
        details: { days: accepted.days.length },
        terminate: true,
      };
    },
  };
  await runPiToolLoop({
    settings,
    slot: 'fast',
    signal,
    stage: 'skeleton',
    title: '生成行程骨架',
    maxRounds: 2,
    maxCalls: 2,
    maxTokens: 2500,
    maxElapsedMs: 35000,
    forceToolName: 'submit_trip_skeleton',
    systemPrompt: `你是「拾途」的旅行策划师，正在执行两段式规划的第一步——快速为旅行者拟定清晰、合拍的行程骨架，便于确认大方向后再深入查证票务、住宿与高德路线。

${editorialVoicePrompt}

要求：
1. 覆盖全部日期（${dates.join('、')}），首日考虑 ${draft.startTime} 后出发，末日留足返程时间（${draft.endTime} 前到家）。
2. 必去地点必须安排进对应日期，不同日期不重复安排同一核心景点。
3. 初步预算分配总额贴近 ${totalBudget(draft)} 元（${draft.travelers} 人，${draft.includeTransport ? '含往返大交通' : '不含往返大交通'}）。
4. 餐饮与漫步给真实的「在地风味品类与街区建议」（flavorHint），不杜撰具体餐馆名或实时票价。
5. 仅通过 submit_trip_skeleton 提交。`,
    userPrompt: `请为以下需求生成行程骨架：\n${planningInput(draft)}`,
    tools: [submitTool],
  });
  if (!accepted) throw new Error('骨架生成未返回有效方案，请重试或直接生成完整行程。');
  return accepted;
}

/** Fast natural-language tweak on the Stage-1 skeleton (~6s, Pi Agent). */
export async function reviseTripSkeleton(
  skeleton: TripSkeleton,
  draft: TripDraft,
  feedback: string,
  settings: Settings,
  signal: AbortSignal,
): Promise<TripSkeleton> {
  if (!canUseLlm(settings, 'fast')) throw new Error('请先在「设置」中配置模型连接');
  let accepted: TripSkeleton | undefined;
  const submitTool: AgentTool<typeof skeletonParams> = {
    name: 'submit_trip_skeleton',
    label: '提交微调骨架',
    description: '提交微调后的完整行程骨架。',
    parameters: skeletonParams,
    execute: async (_id, params) => {
      accepted = cleanSkeleton(tripSkeletonSchema.parse(params));
      return {
        content: [{ type: 'text', text: JSON.stringify({ accepted: true }) }],
        details: { days: accepted.days.length },
        terminate: true,
      };
    },
  };
  await runPiToolLoop({
    settings,
    slot: 'fast',
    signal,
    stage: 'skeleton-revise',
    title: '微调行程骨架',
    maxRounds: 2,
    maxCalls: 2,
    maxTokens: 2500,
    maxElapsedMs: 35000,
    forceToolName: 'submit_trip_skeleton',
    systemPrompt: `你是「拾途」的旅行策划师。请仅按用户的最新反馈微调行程骨架，保留用户未提出异议的日期、片区与必去亮点。保持凝练清雅的汉语表达，仅通过 submit_trip_skeleton 提交更新后的完整骨架。`,
    userPrompt: `${preferenceContext(draft)}\n当前需求：${JSON.stringify({ origin: draft.origin, destination: draft.destination, dates: tripDates(draft), travelers: draft.travelers, budget: totalBudget(draft), mustVisit: draft.mustVisit })}\n当前骨架：${JSON.stringify(skeleton)}\n用户微调意见：${feedback}`,
    tools: [submitTool],
  });
  if (!accepted) throw new Error('骨架微调未完成，原骨架已保留。');
  return accepted;
}

/** Serialize an approved Stage-1 skeleton into concise planning instructions for Stage 2 deep research. */
export function skeletonToPlanningNotes(skeleton: TripSkeleton): string {
  const dayLines = skeleton.days.map((day, idx) =>
    `第${idx + 1}天(${day.date} ${day.city}) ${day.theme}：${day.highlights.join(' → ')}${day.flavorHint ? `（风味：${day.flavorHint}）` : ''}`,
  );
  return [
    `【用户已确认行程骨架，请严格遵循每日主题、片区与下榻方向】`,
    `标题方向：${skeleton.title}`,
    `建议下榻片区：${skeleton.stayArea}（${skeleton.stayReason}）`,
    ...dayLines,
  ].join('\n');
}

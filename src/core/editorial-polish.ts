import type { AgentTool } from '@earendil-works/pi-agent-core';
import { Type } from 'typebox';
import { z } from 'zod';
import type { ApiSession } from './api-session';
import { runPiToolLoop } from './agent-harness';
import { canUseLlm } from './providers';
import { buildEditorialPolishSystemPrompt, getEditorialStylePreset } from './editorial-voice';
import type { Settings, TravelPlan, TripDraft } from './types';

const polishSchema = z.object({
  title: z.string().trim().min(2).max(40),
  summary: z.string().trim().min(10).max(260),
  stayReason: z.string().trim().min(4).max(220).optional(),
  days: z.array(z.object({
    date: z.string(),
    theme: z.string().trim().min(2).max(40),
    items: z.array(z.object({
      index: z.number().int().nonnegative(),
      title: z.string().trim().min(2).max(36),
      description: z.string().trim().min(4).max(360),
    })),
  })),
  tips: z.array(z.string().trim().min(4).max(160)).max(8),
});

type PolishPayload = z.infer<typeof polishSchema>;

/** Deterministically clean internal audit jargon and raw source IDs (e.g. S18, S26) from user-facing copy. */
export function cleanTravelProse(text: string): string {
  if (!text) return text;
  let next = text
    // Strip parenthetical source tags like （S18）、(S26仅显示登录提示)、（S11页面口径）
    .replace(/[（(]\s*S\d+(?:[/、,，\s]*S\d+)*[^）)]{0,18}[）)]/g, '')
    // Strip inline source references like "S18建议"、"S25/S27等火车页部分内容需登录，未强行模拟。"
    .replace(/S\d+(?:[/、,，]S\d+)*等?(?:火车页|酒店页|携程页|网页|页面|来源)?(?:仅显示登录提示|部分内容需登录[^。；;]*)?[。；;]?/g, '')
    .replace(/\bS\d+(?:[/、]S\d+)*\s*(?=建议|载|显示|页面|携程|官网|标注|口径)/g, '')
    // Strip harness quota/audit debug phrases
    .replace(/[，,；;]?\s*携程仅读(?:取)?到\d+家[^。；;]*未凑满\d+家(?:[，,；;]?原因已说明)?[。；;]?/g, '')
    .replace(/[，,；;]?\s*未凑满\d+家(?:[，,；;]?原因已说明)?[。；;]?/g, '')
    .replace(/[，,；;]?\s*原因已说明[。；;]?/g, '')
    .replace(/[，,；;]?\s*(?:实际菜单未核|具体餐厅未提前核定|餐厅未提前核定|具体店铺与开放情况以现场为准|实际房价待核|未强行模拟)(?:[，,；;]?以现场为准)?[。；;]?/g, '')
    .replace(/[，,；;]?\s*不安排收费登楼[，,；;]?/g, '，')
    // Clean punctuation artifacts
    .replace(/[（(]\s*[）)]/g, '')
    .replace(/。{2,}/g, '。')
    .replace(/，{2,}/g, '，')
    .replace(/；{2,}/g, '；')
    .replace(/[，,；;]+([。！？])/g, '$1')
    .replace(/([。！？])[，,；;]+/g, '$1')
    .replace(/^[，,；;。\s]+/, '')
    .trim();
  if (next && !/[。！？!?…]$/.test(next) && text.trim().endsWith('。')) next += '。';
  return next;
}

/** Deterministic zero-LLM prose hygiene pass; guarantees all plan structure & numbers stay untouched. */
export function sanitizePlanProse(plan: TravelPlan): TravelPlan {
  const next = structuredClone(plan);
  next.title = cleanTravelProse(next.title) || plan.title;
  next.summary = cleanTravelProse(next.summary) || plan.summary;
  if (next.stay?.reason) next.stay.reason = cleanTravelProse(next.stay.reason) || next.stay.reason;
  next.days = next.days.map(day => ({
    ...day,
    theme: cleanTravelProse(day.theme) || day.theme,
    items: day.items.map(item => ({
      ...item,
      title: cleanTravelProse(item.title) || item.title,
      description: cleanTravelProse(item.description) || item.description,
    })),
  }));
  next.tips = next.tips.map(cleanTravelProse).filter(tip => tip.length >= 6);
  return next;
}

/** Apply validated polish payload strictly to narrative text fields, preserving every structural invariant. */
export function applyEditorialPolish(plan: TravelPlan, payload: PolishPayload): TravelPlan {
  if (payload.days.length !== plan.days.length) throw new Error('润色结果的天数与原行程不一致');
  const next = structuredClone(plan);
  next.title = cleanTravelProse(payload.title) || plan.title;
  next.summary = cleanTravelProse(payload.summary) || plan.summary;
  if (payload.stayReason && next.stay) next.stay.reason = cleanTravelProse(payload.stayReason) || next.stay.reason;

  const dayMap = new Map(payload.days.map(day => [day.date, day]));
  for (const day of next.days) {
    const polishedDay = dayMap.get(day.date);
    if (!polishedDay) throw new Error(`润色结果缺少日期 ${day.date}`);
    day.theme = cleanTravelProse(polishedDay.theme) || day.theme;
    const itemMap = new Map(polishedDay.items.map(item => [item.index, item]));
    day.items.forEach((item, index) => {
      const polishedItem = itemMap.get(index);
      if (!polishedItem) return;
      const nextTitle = cleanTravelProse(polishedItem.title);
      const nextDesc = cleanTravelProse(polishedItem.description);
      if (nextTitle) item.title = nextTitle;
      if (nextDesc) item.description = nextDesc;
    });
  }
  const cleanTips = payload.tips.map(cleanTravelProse).filter(tip => tip.length >= 6);
  if (cleanTips.length) next.tips = cleanTips;
  return sanitizePlanProse(next);
}

const polishParams = Type.Object({
  title: Type.String({ description: '8-16字富有地域风物美感的凝练标题' }),
  summary: Type.String({ description: '60-110字清雅凝练的行程总览，无内部编号与审计腔' }),
  stayReason: Type.Optional(Type.String({ description: '简洁雅致的下榻选址说明' })),
  days: Type.Array(Type.Object({
    date: Type.String(),
    theme: Type.String({ description: '6-14字紧扣当日真实活动的凝练主题' }),
    items: Type.Array(Type.Object({
      index: Type.Integer({ minimum: 0 }),
      title: Type.String({ description: '16字以内精炼活动标题' }),
      description: Type.String({ description: '2-3句凝练清朗的游览看点与关键实操提示' }),
    })),
  })),
  tips: Type.Array(Type.String(), { description: '3-5条凝练实用的出行贴士' }),
});

/** Harness-managed literary polish stage. Guarantees structural immutability and graceful fallback. */
export async function polishPlanCopy(
  plan: TravelPlan,
  draft: TripDraft,
  settings: Settings,
  signal: AbortSignal,
  session?: ApiSession,
): Promise<TravelPlan> {
  const sanitized = sanitizePlanProse(plan);
  if (!canUseLlm(settings, 'fast') || !plan.days.length) return sanitized;
  if (session && session.availableModels() < 1) return sanitized;

  const snapshot = {
    route: `${draft.origin} → ${[...(draft.waypoints || []), draft.destination].filter(Boolean).join(' → ')}`,
    travelers: `${draft.travelers}人（${draft.companions}）`,
    pace: draft.pace,
    dates: `${draft.startDate} 至 ${draft.endDate}`,
    title: sanitized.title,
    summary: sanitized.summary,
    stayArea: sanitized.stay.area,
    stayReason: sanitized.stay.reason,
    days: sanitized.days.map(day => ({
      date: day.date,
      city: day.city || draft.destination,
      theme: day.theme,
      items: day.items.map((item, index) => ({
        index,
        time: `${item.start}-${item.end}`,
        category: item.category,
        location: item.location,
        title: item.title,
        description: item.description,
      })),
    })),
    tips: sanitized.tips,
  };

  let accepted: TravelPlan | undefined;
  const submitTool: AgentTool<typeof polishParams> = {
    name: 'submit_editorial_polish',
    label: '提交润色文案',
    description: '提交润色后的行程标题、总览、下榻选址说明、每日主题与活动文案、出行贴士。不可改动日期、时刻、地点、价格或顺序。',
    parameters: polishParams,
    execute: async (_id, params) => {
      const parsed = polishSchema.parse(params);
      accepted = applyEditorialPolish(sanitized, parsed);
      return {
        content: [{ type: 'text', text: JSON.stringify({ accepted: true, days: accepted.days.length }) }],
        details: { days: accepted.days.length },
        terminate: true,
      };
    },
  };
  const stylePreset = getEditorialStylePreset(settings.editorialStyle);
  try {
    await runPiToolLoop({
      settings,
      slot: 'fast',
      signal,
      session,
      stage: 'editorial-polish',
      title: `文案润色（${stylePreset.label}）`,
      maxRounds: 2,
      maxCalls: 2,
      maxTokens: 4500,
      maxElapsedMs: 45000,
      essential: false,
      forceToolName: 'submit_editorial_polish',
      systemPrompt: buildEditorialPolishSystemPrompt(settings.editorialStyle, settings.editorialStyleNote),
      userPrompt: `请按【${stylePreset.label}】风格润色以下行程文案，保留全部真实事实、预约与交通提醒，消除审计腔与内部编号，确保每日主题与当日实际游览完全一致：\n${JSON.stringify(snapshot)}`,
      tools: [submitTool],
    });
  } catch (error) {
    signal.throwIfAborted();
    return sanitized;
  }
  return accepted ?? sanitized;
}

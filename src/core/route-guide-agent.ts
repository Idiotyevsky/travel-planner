import type { AgentTool } from '@earendil-works/pi-agent-core';
import { Type } from 'typebox';
import { z } from 'zod';
import type { ApiSession } from './api-session';
import { runPiToolLoop } from './agent-harness';
import { canUseLlm } from './providers';
import { savedDirection } from './directions';
import { dayRouteStops, routeDirectionQuery, suggestedRouteMode } from './route-map';
import { buildDeterministicRouteGuide, extractDirectionSteps, formatDistance, formatDuration, geographicBearing } from './route-guide';
import { cleanTravelProse } from './editorial-polish';
import type { DayRouteGuide, SavedTrip, Settings } from './types';

const agentRouteGuideSchema = z.object({
  days: z.array(z.object({
    date: z.string(),
    headline: z.string().trim().min(4).max(80),
    paceSummary: z.string().trim().min(4).max(160),
    stops: z.array(z.object({
      order: z.number().int().positive(),
      label: z.string().trim().min(2).max(16),
      tag: z.string().trim().max(12).optional(),
    })).optional(),
    legs: z.array(z.object({
      index: z.number().int().nonnegative(),
      pill: z.string().trim().min(2).max(24).optional(),
      summary: z.string().trim().min(4).max(220),
      tip: z.string().trim().max(140).optional(),
    })),
  })),
});

const submitRouteGuideParams = Type.Object({
  days: Type.Array(Type.Object({
    date: Type.String(),
    headline: Type.String({ description: '10-24字凝练清雅的当日动线总括，带方位与行旅节奏感（如“钟楼启程，向东访秦陵，暮归曲江观大雁塔”）' }),
    paceSummary: Type.String({ description: '一句话概括当日通勤负荷、步行量与节奏建议' }),
    stops: Type.Array(Type.Object({
      order: Type.Integer({ minimum: 1 }),
      label: Type.String({ description: '2-8字精炼地图地标名，去掉冗长行政区前缀与括号备注（如“平江路”“拙政园”“秦陵兵马俑”“姑苏下榻处”）；酒店未确定具体店名时写“古城下榻处”等，绝不杜撰品牌名' }),
      tag: Type.Optional(Type.String({ description: '2-5字极简节点注脚（如“高铁抵苏”“入园赏景”“沿河夜游”“下榻休憩”），可选' })),
    }), { description: '为地图上每个编号站点提炼清晰优雅的短标注（按输入 order 一一对应）' }),
    legs: Type.Array(Type.Object({
      index: Type.Integer({ minimum: 0 }),
      pill: Type.String({ description: '印在地图连线上的极简短标（2-12字，如“高铁 · 约1小时”“地铁4号线 · 39分”“6→9号线转公交”“沿河慢步”），严禁出现“待查”“未核”等字眼' }),
      summary: Type.String({ description: '将高德多步换乘提炼为1句明快清晰的汉语出行指引，保留真实线路号、换乘站、耗时、票价与步行量' }),
      tip: Type.Optional(Type.String({ description: '1句克制实用的出行提示（如避开早高峰、预留换乘余量、末段步行较多等），无特别提醒可省略' })),
    })),
  })),
});

function buildAmapDigestForDay(trip: SavedTrip, dayIndex: number) {
  const day = trip.plan.days[dayIndex];
  const stops = dayRouteStops(trip, dayIndex);
  const legs = stops.slice(1).map((to, index) => {
    const from = stops[index];
    const mode = suggestedRouteMode(from, to, trip.draft.transport, trip);
    const same = !!from.place && !!to.place && from.place.longitude === to.place.longitude && from.place.latitude === to.place.latitude;
    const query = !same ? routeDirectionQuery(trip, from, to) : undefined;
    const record = query ? savedDirection(trip.directions, query) : undefined;
    const steps = extractDirectionSteps(record);
    const bearing = from.place && to.place && !same ? geographicBearing(from.place, to.place) : undefined;
    return {
      index,
      from: from.name,
      to: to.name,
      mode,
      sameLocation: same,
      bearing: bearing ? `${bearing.direction}约${bearing.km}公里` : undefined,
      duration: record?.duration != null ? formatDuration(record.duration) : undefined,
      distance: record?.distance != null ? formatDistance(record.distance) : undefined,
      fare: record?.fare != null ? `¥${record.fare}` : undefined,
      walking: record?.walkingDistance != null ? formatDistance(record.walkingDistance) : undefined,
      steps: steps.map(step => ({
        kind: step.kind,
        label: step.label,
        ...(step.fromStop ? { fromStop: step.fromStop } : {}),
        ...(step.toStop ? { toStop: step.toStop } : {}),
        ...(step.viaStops ? { viaStops: step.viaStops } : {}),
        ...(step.distance ? { distance: `${Math.round(step.distance)}m` } : {}),
      })),
    };
  });
  return {
    date: day.date,
    city: day.city || trip.draft.destination,
    theme: day.theme,
    stops: stops.map((stop, idx) => ({
      order: idx + 1,
      name: stop.name,
      category: stop.category,
      time: stop.items[0] ? `${stop.items[0].start}-${stop.items.at(-1)!.end}` : '',
      located: Boolean(stop.place),
    })),
    legs,
  };
}

/** Agent that reads actual Amap directions and synthesizes intuitive, literary Chinese route guides per day. */
export async function generateTripRouteGuides(
  trip: SavedTrip,
  settings: Settings,
  signal: AbortSignal,
  session?: ApiSession,
  dayIndices?: number[],
): Promise<Record<string, DayRouteGuide>> {
  const indices = dayIndices?.length ? dayIndices : trip.plan.days.map((_, idx) => idx);
  const guides: Record<string, DayRouteGuide> = { ...(trip.routeGuides || {}) };
  const targetDigests: ReturnType<typeof buildAmapDigestForDay>[] = [];

  for (const idx of indices) {
    const day = trip.plan.days[idx];
    if (!day) continue;
    const base = buildDeterministicRouteGuide(trip, idx);
    guides[day.date] = base;
    const digest = buildAmapDigestForDay(trip, idx);
    if (digest.stops.length >= 2 && digest.stops.some(stop => stop.located)) {
      targetDigests.push(digest);
    }
  }

  if (!canUseLlm(settings, 'fast') || !targetDigests.length) return guides;
  if (session && session.availableModels() < 1) return guides;

  let synthesized: z.infer<typeof agentRouteGuideSchema> | undefined;
  const submitTool: AgentTool<typeof submitRouteGuideParams> = {
    name: 'submit_route_guide',
    label: '提交路线示意',
    description: '基于已读取的高德真实路径规划，为每一天提交凝练清雅的动线标题、地图标点短名、弧线短标与每段实操换乘指引。',
    parameters: submitRouteGuideParams,
    execute: async (_toolCallId, params) => {
      synthesized = agentRouteGuideSchema.parse(params);
      return {
        content: [{ type: 'text', text: JSON.stringify({ accepted: true, days: synthesized.days.length }) }],
        details: { days: synthesized.days.length },
        terminate: true,
      };
    },
  };
  try {
    await runPiToolLoop({
      settings,
      slot: 'fast',
      signal,
      session,
      stage: 'route-guide',
      title: '提炼路线示意',
      maxRounds: 2,
      maxCalls: 2,
      maxTokens: 3200,
      maxElapsedMs: 40000,
      essential: false,
      forceToolName: 'submit_route_guide',
      systemPrompt: `你是「拾途」的路线图解策划师。你的任务是阅读高德地图返回的真实路径规划数据（线路号、上下车站、步行米数、耗时、票价、方位），将其提炼为旅行者一眼就能看懂的凝练汉语路线示意文案。

要求：
1. 严格忠于高德返回的数据：只能使用输入中真实出现的地铁/公交线路名、站点、耗时、距离、票价与方位，绝不编造线路号、站名、酒店品牌名或时间。
2. 凝练清晰且有汉语行旅美感：
   - headline：10–24字，点出起止方位与当日行旅气韵（如“钟楼启程，向东出城访秦陵，暮归曲江观大雁塔”）。
   - stops：为地图上的每个站点提炼 2–8 字精炼短名（如把“姑苏区平江路历史街区”提炼为“平江路”，把“苏州姑苏区中档酒店（携程候选待核）”提炼为“姑苏下榻处”，把“美豪丽致酒店(西安钟鼓楼回民街店)”提炼为“美豪丽致酒店”），并可附 2–5 字简雅注脚（如“高铁抵苏”“入园赏景”“下榻休憩”）。
   - leg.pill：印在路线图连线上的极简短标（2–12字，如“高铁 · 约1小时”“地铁4号线 · 39分”“6→9号线转613路”“沿河慢步”），严禁出现“待查”“未核”等字眼。
   - leg.summary：把高德零碎的十余条左右转弯合并成 1 句明快流畅的实操指引（如“广济街乘地铁6号线，纺织城换9号线至秦陵西，转临潼602路直达兵马俑；全程约2小时，票价9元，累计步行1.2公里”）。
   - leg.tip：克制实用的一句提醒（如耗时久建议早出、末段步行多、换乘留余量等）；若无特别需要可留空。
3. 严禁出现 S18 等内部编号或“高德返回了”“接口未提供”“待查”等机械系统语；未查到道路轨迹的路段用自然汉语说明“可步行或短途打车衔接”。
4. 仅调用 submit_route_guide 提交结果。`,
      userPrompt: `请基于以下高德真实路径数据，为各日生成直观清晰的路线示意提炼：\n${JSON.stringify(targetDigests)}`,
      tools: [submitTool],
    });
  } catch (error) {
    signal.throwIfAborted();
    return guides;
  }

  if (!synthesized) return guides;
  const now = new Date().toISOString();
  for (const item of synthesized.days) {
    const existing = guides[item.date];
    if (!existing) continue;
    const legMap = new Map(item.legs.map(leg => [leg.index, leg]));
    const stopMap = new Map((item.stops || []).map(stop => [stop.order, stop]));
    guides[item.date] = {
      ...existing,
      headline: cleanTravelProse(item.headline) || existing.headline,
      paceSummary: cleanTravelProse(item.paceSummary) || existing.paceSummary,
      generatedAt: now,
      source: 'agent',
      stops: existing.stops?.map(stop => {
        const ai = stopMap.get(stop.order);
        if (!ai) return stop;
        return {
          order: stop.order,
          label: cleanTravelProse(ai.label).slice(0, 16) || stop.label,
          ...(ai.tag ? { tag: cleanTravelProse(ai.tag).slice(0, 12) } : {}),
        };
      }),
      legs: existing.legs.map((leg, idx) => {
        const ai = legMap.get(idx);
        if (!ai) return leg;
        return {
          ...leg,
          ...(ai.pill ? { pill: cleanTravelProse(ai.pill).slice(0, 24) } : {}),
          summary: cleanTravelProse(ai.summary) || leg.summary,
          ...(ai.tip ? { tip: cleanTravelProse(ai.tip) } : {}),
        };
      }),
    };
  }
  return guides;
}

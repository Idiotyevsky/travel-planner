import type { AgentTask } from './agent-harness';
import type { Check, Settings, Source, TripDraft } from './types';
import { transportResearchLegs, visitRegions, type TransportResearchLeg } from './trip-route';
import { factValidity, sourceTopic } from './evidence-freshness';
import { hotelResearchCoverage } from './hotel-research';
import { requiredPlaces } from './plan-consistency';
import { transportResearchSlots } from './transport-service';

type ResearchTask = AgentTask & { topic: string; terms: string[]; transport?: TransportResearchLeg };

export function researchTasks(draft: TripDraft, nights: number, settings: Pick<Settings, 'searchEnabled' | 'hasAmapKey' | 'apiPolicy'>) {
  const tasks: ResearchTask[] = [];
  const add = (id: string, title: string, topic: string, terms: string[]) => tasks.push({ id, title, topic, terms, status: 'pending', attempts: 0, acceptance: `已读资料包含${terms.join('、')}的${title}；摘要不算正文，地图不能证明报价。`, dependsOn: [] });
  if (settings.searchEnabled) for (const name of requiredPlaces(draft)) add(`must-visit:${name}`, `${name}实际游览与预约资料`, 'ticket', [name]);
  if (settings.searchEnabled && draft.transport !== '自驾') for (const leg of transportResearchLegs(draft)) {
    const boundary = leg.boundary === 'departure' ? '首日出发' : leg.boundary === 'return' ? '末日返程' : '';
    add(leg.id, `${leg.from} → ${leg.to}${boundary ? `（${boundary}）` : ''}班次资料`, 'transport', [leg.from, leg.to]);
    const task = tasks.at(-1)!;
    task.transport = leg;
    task.acceptance = `已读正文的同一条班次同时列出${leg.from}至${leg.to}的方向、适用日期和起止时刻。${boundary ? `时刻应符合${boundary}要求。` : '日期应在旅行范围内。'}`;
    if (leg.boundary === 'return') task.acceptance += '到站后另列返家接驳，含换乘与出站，须在' + draft.endTime + '前到家。票价与余票无当日证据时列为待核。';
  }
  for (const task of tasks.filter(t => t.topic === 'ticket')) {
    task.acceptance += '核对出行日开放及停止入园时间、预约要求和票价。免费免预约景区与付费体验分列，余票未知时明确说明。';
  }
  for (const city of visitRegions(draft)) {
    if (settings.searchEnabled) { add(`ticket:${city}`, `${city}景区与票务资料`, 'ticket', [city]); if (nights) { add(`hotel:${city}`, `${city}携程住宿资料`, 'hotel', [city]); const task = tasks.at(-1)!; task.acceptance = '阅读对应城市的携程酒店详情，比较与需求有关的房型、入住日期、价格与退改限制，明确缺失项。'; } }
    if (settings.hasAmapKey) add(`place:${city}`, `${city}主要地点`, 'map', [city]);
  }
  return tasks;
}

export function unfinishedResearch(tasks: ResearchTask[], sources: Source[], topics: Map<string, string>, draft: TripDraft) {
  const availableTransport = sources.filter(source => source.kind === 'web' && source.state === 'read' && factValidity(source, 'schedule').fresh);
  const usedSlots = new Set<string>();
  const supportedLegs = new Set<string>();
  const transport = tasks.flatMap(task => task.transport ? [task.transport] : []);
  // In a repeated direction, reserve a matching boundary slot first. The same
  // departure in several copied sources still supports only one leg.
  for (const leg of [...transport.filter(leg => leg.boundary), ...transport.filter(leg => !leg.boundary)]) {
    const direction = JSON.stringify([leg.from.replace(/市$/, ''), leg.to.replace(/市$/, '')]);
    const slot = availableTransport.flatMap(source => transportResearchSlots(source, leg, draft))
      .map(slot => `${direction}:${slot}`).find(slot => !usedSlots.has(slot));
    if (slot) { usedSlots.add(slot); supportedLegs.add(leg.id); }
  }
  return tasks.filter(task => {
    if (task.transport) return !supportedLegs.has(task.id);
    if (task.topic === 'hotel') {
      const relevant = sources.filter(source => source.state === 'read' && !!source.content && /房型|大床|双床|床位|取消|退改|酒店地址/.test(source.content) && factValidity(source, 'price').fresh && task.terms.every(term => (source.title + source.content).includes(term)));
      // A comparison requires distinct properties. No quota by planning depth.
      return hotelResearchCoverage(relevant).read < 2;
    }
    return !sources.some(source => {
      if (source.state !== 'read' || !factValidity(source, source.kind === 'map' ? 'coordinates' : 'rules').fresh) return false;
      if (task.topic === 'map') return source.kind === 'map' && !!source.places?.some(place => place.precision !== 'city' && !!place.address && task.terms.every(term => `${place.city} ${place.address}`.includes(term)));
      const requiredPlace = task.id.startsWith('must-visit:');
      if (source.kind !== 'web' || !source.content || !requiredPlace && (topics.get(source.id) || sourceTopic(source)) !== task.topic) return false;
      if (!task.terms.every(term => (source.title + source.content).includes(term))) return false;
      // Match the scoped facts in a single passage, not the closest other attraction.
      const priceFresh = factValidity(source, 'price').fresh;
      const passages = source.content.split(/[。；;\n]/).filter(passage => {
        if (/已失效|不适用|仅供历史|历史票价|尚未取得|尚未查明|未核实|暂无依据/.test(passage)) return false;
        const years = [...passage.matchAll(/\b(20\d{2})(?:年|[-/.]\d{1,2})/g)].map(match => match[1]);
        if (years.some(year => year < draft.startDate.slice(0, 4) || year > draft.endDate.slice(0, 4))) return false;
        return !requiredPlace || task.terms.every(term => passage.includes(term) || source.title.trim() === term || source.title.startsWith(`${term}门票`) || source.title.startsWith(`${term}预约`));
      });
      return passages.some(passage =>
        priceFresh && /(?:门票|票价|成人票|入园).{0,24}(?:\d+(?:\.\d+)?\s*元|[¥￥]\s*\d+|免费)/.test(passage) ||
        /免费(?:开放|入园|参观)|(?:开放|入园|开馆|闭馆|营业|预约).{0,35}(?:\d{1,2}[:：]\d{2}|提前\d+天|无需预约|须预约|需预约|实名预约)/.test(passage));
    });
  }).map(task => task.id);
}

export function refreshResearchGoalChecks(checks: Check[], sources: Source[], draft: TripDraft): Check[] {
  const stored = checks.filter(check => check.code === 'research_goal_pending' && check.scope);
  if (!stored.length) return checks;
  const remaining = new Set(researchGoalChecks(researchTasks(draft, 0, { searchEnabled: true, hasAmapKey: false }), sources, new Map(), draft).map(check => check.scope));
  return checks.filter(check => check.code !== 'research_goal_pending' || remaining.has(check.scope));
}

export function researchGoalChecks(tasks: ResearchTask[], sources: Source[], topics: Map<string, string>, draft: TripDraft): Check[] {
  const remaining = new Set(unfinishedResearch(tasks, sources, topics, draft));
  return tasks.filter(task => remaining.has(task.id) && (task.transport || task.id.startsWith('must-visit:')))
    .map(task => ({ severity: 'warning', code: 'research_goal_pending', scope: task.id, message: `调查待补：${task.title}。${task.acceptance}` }));
}

/** Reserve result work from the actual outstanding batches, including restored output. */
export function resultWork(dates: string[], existingDays: string[], overviewReady: boolean, adjustment: boolean) {
  return [
    ...(!overviewReady ? ['overview'] : []),
    ...Array.from({ length: Math.ceil(dates.length / 2) }, (_, index) => dates.slice(index * 2, index * 2 + 2)).filter(batch => batch.some(date => !existingDays.includes(date))).map(batch => `days:${batch.join(',')}`),
    'plan-consistency-if-needed',
    ...(adjustment ? ['adjustment-audit', 'adjustment-patch-if-needed', 'adjustment-recheck-if-needed'] : []),
  ];
}

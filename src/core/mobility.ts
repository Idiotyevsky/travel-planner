import { measuredWalkingDistance, savedDirection, type DirectionQuery } from './directions';
import { factValidity } from './evidence-freshness';
import { hotelStepFreeEvidence } from './hotel-facts';
import { hotelForDate } from './hotels';
import { scheduleDayBoundaries } from './schedule-boundaries';
import { scheduleActivityRouteLegs } from './route-timing';
import { activityTransportMode, isScheduledTransport } from './transport-mode';
import type { ActivityTransportMode, Check, Direction, SavedTrip, TravelPlan, TripDraft } from './types';

type Item = TravelPlan['days'][number]['items'][number];

export const isMobilityCheck = (check: Check) => check.code?.startsWith('mobility_') === true;

export function mobilityRequirements({ mobility }: Pick<TripDraft, 'mobility'>): string[] {
  return [
    ...(mobility?.maxWalkingMeters === undefined ? [] : [`每段接驳步行最多 ${mobility.maxWalkingMeters} 米（含公交或地铁换乘步行）`]),
    ...(mobility?.stepFree ? ['需要无台阶通行'] : []),
  ];
}

export function mobilityInstruction(draft: TripDraft) {
  const requirements = mobilityRequirements(draft);
  if (!requirements.length) return '';
  return `行动硬约束：${requirements.join('；')}。按实际起讫地点和交通方式安排短接驳，步行距离未知时保留待核；不能用换乘总里程、直线距离或估算代替已核距离。需要无台阶通行时，查具体入口、所用站点的出入口与换乘、目的地内部路线和所选房间，引用直接对应的已读资料；有台阶或无法核实的安排须明确标出。不得把“有电梯”“有无障碍设施”当作完整通行路线的证据。`;
}

const plannedStairs = /(?:^|[，。；、：\s])(?:仅可走楼梯|仅有楼梯|只能走楼梯|必须(?:走楼梯|爬楼梯|上台阶|经过台阶)|(?:沿楼梯|沿台阶|爬楼梯)(?:上行|下行|登顶)|(?:走|爬|登上|下行)\d+级台阶)/;
const venuePath = /从([^，,；;]{2,35}?(?:入口|大门|门口))(?:至|到达|通往|到)([^，,；;]{2,35}?)(全程无(?:台阶|阶梯)|必须(?:走楼梯|上台阶|经过台阶)|只能走楼梯)/;

function venueEvidence(trip: SavedTrip, item: Item, now: number) {
  const venue = item.location.trim();
  if (venue.length < 3 || /附近|周边|一带|待核|待定|未定|就近/.test(venue)) return [];
  const itinerary = `${item.title} ${item.location} ${item.description}`;
  return trip.sources.flatMap(source => {
    if (!item.sourceIds.includes(source.id) || source.kind !== 'web' || source.state !== 'read' || !source.content || !factValidity(source, 'rules', now).fresh) return [];
    const identity = source.title === venue || source.title.startsWith(`${venue}｜`) || source.title.startsWith(`${venue} - `);
    return source.content.split(/[。！？!？\r\n]/).flatMap(line => {
      if (!identity && !line.startsWith(`${venue}：`) && !line.startsWith(`${venue}:`)) return [];
      const path = line.match(venuePath);
      if (!path || !itinerary.includes(path[1]) || !itinerary.includes(path[2]) || /曾经|部分|可能|暂时|关闭|停用|无法|待确认|不保证/.test(line)) return [];
      return [path[3].startsWith('全程无') ? 'step_free' : 'stairs'];
    });
  });
}

export function checkMobility(trip: SavedTrip, now = Date.now()): Check[] {
  const { maxWalkingMeters: limit, stepFree } = trip.draft.mobility || {};
  if (limit === undefined && !stepFree) return [];
  const checks: Check[] = [];
  const checkLeg = (date: string, scope: string, label: string, mode: ActivityTransportMode, route?: Direction, query?: DirectionQuery) => {
    const includesWalking = mode === 'walking' || mode === 'transit' || query?.via?.some(part => part.mode === 'walking' || part.mode === 'transit');
    if (limit !== undefined && includesWalking) {
      const distance = measuredWalkingDistance(route, now);
      if (distance === undefined) checks.push({ severity: 'warning', code: 'mobility_walking_pending', scope, message: `${date}「${label}」的步行接驳距离待核对。` });
      else if (distance > limit) checks.push({ severity: 'error', code: 'mobility_walking_conflict', scope, message: `${date}「${label}」需步行约 ${distance} 米，超过每段接驳 ${limit} 米的上限。` });
    }
    if (stepFree) checks.push({ severity: 'warning', code: 'mobility_step_free_pending', scope, message: `${date}「${label}」的起讫入口及换乘是否全程无台阶待核对。` });
  };
  for (const [index, day] of trip.plan.days.entries()) {
    const legs = scheduleActivityRouteLegs(trip, index, now, true);
    for (const { from, to, mode, route, query } of legs) checkLeg(day.date, `${day.date}:${from.key}:${to.key}`, `${from.name} → ${to.name}`, mode, route, query);
    for (const item of day.items) {
      const scope = `${day.date}:${item.start}`, label = `${day.date} ${item.start}「${item.title}」`;
      const mode = activityTransportMode(item, trip);
      if (limit !== undefined && (mode === 'walking' || mode === 'transit') && !legs.some(leg =>
        leg.mode === mode && leg.to.items.includes(item))) {
        checks.push({ severity: 'warning', code: 'mobility_walking_pending', scope, message: `${label}的步行距离待核对。` });
      }
      if (!stepFree) continue;
      const passages = venueEvidence(trip, item, now);
      if ([item.title, item.description].some(text => plannedStairs.test(text)) || passages.includes('stairs')) {
        checks.push({ severity: 'error', code: 'mobility_step_free_conflict', scope, message: `${label}的安排或适用资料标明需要走楼梯或台阶。` });
      } else if (item.category === 'hotel') {
        const hotel = hotelForDate(trip, day.date, /退房|离店|取.*行李|拿.*行李/.test(item.title));
        if (!hotel || !hotelStepFreeEvidence(trip, hotel, now)) checks.push({ severity: 'warning', code: 'mobility_step_free_pending', scope, message: `${label}从酒店入口到所选房间的无台阶通行条件待核对。` });
      } else if (isScheduledTransport(mode)) {
        checks.push({ severity: 'warning', code: 'mobility_step_free_pending', scope, message: `${label}的站点出入口、上下车及换乘条件待核对。` });
      } else if ((item.category === 'sight' || item.category === 'meal') && !passages.includes('step_free')) {
        checks.push({ severity: 'warning', code: 'mobility_step_free_pending', scope, message: `${label}所用入口至活动地点是否全程无台阶待核对。` });
      }
    }
  }
  for (const { before, queries } of scheduleDayBoundaries(trip, now)) {
    const date = trip.plan.days[before].date;
    for (const query of queries) {
      checkLeg(date, `${date}:overnight:${query.from.id}:${query.to.id}`, `跨日接驳 ${query.from.name} → ${query.to.name}`, query.mode, savedDirection(trip.directions, query), query);
    }
  }
  return checks;
}

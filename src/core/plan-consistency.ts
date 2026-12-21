import {paceLimits} from './pace-limits';
import type { Check, TravelPlan, TripDraft } from './types';
import { dateNumber } from './dates';
import { activityTransportMode, linkedTransportOption } from './transport-mode';
import { namesTransportService, transportStationsMatch } from './transport-service';

const normalized = (text: string) => text.replace(/[\s（）()·，,。]/g, '');
const visitName = (text: string) => normalized(text).replace(/(?:风景名胜区|风景区|景区|博物院|博物馆)$/, '');
// A scenic-area designation can occur between the place and its sub-area.
const scenicName = (text:string) => normalized(text).replace(/风景名胜区|风景区|景区|[-—·]/g,'');
export function requiredPlaces(draft: Pick<TripDraft, 'mustVisit'>) {
  return [...new Set(draft.mustVisit.replace(/[（(][^）)]*[）)]/g, '').split(/[，,、；;\n\s]+/).map(value => value.replace(/^(?:必去|必须去|想去|游览)[：:]?/, '').trim()).filter(value => value.length >= 2))];
}
// Read the delimited preview already stored in older drafts as well as new ones.
export function routePriorities(draft: TripDraft) {
  const must = requiredPlaces(draft);
  const preview = /【(?:用户已确认行程骨架，请遵循每日主题与游览片区|已确认初稿)】([\s\S]*?)【\/路线初稿】/.exec(draft.notes)?.[1] ?? '';
  const preferredDays = preview.split('\n').flatMap(line => {
    const date = /^(?:第\d+天\()?(\d{4}-\d\d-\d\d) /.exec(line)?.[1];
    if (!date || date < draft.startDate || date > draft.endDate) return [];
    const visits = line.split('（风味：')[0];
    return [{date, must: must.filter(name => visits.includes(name))}];
  });
  const optional = /^有空想去（顺路优先，时间不足可省略）：(.+)$/m.exec(draft.notes)?.[1]
    .split('、').map(name => name.trim()).filter(name => name && !must.includes(name)) ?? [];
  return {must, optional, preferredDays};
}

export function schedulingPriorities(draft: TripDraft) {
  const priorities = routePriorities(draft);
  const limits=paceLimits[draft.pace];
  const rhythm='\n每日纯游览建议不超过'+limits.visit+'分钟，含市内转场约'+limits.usable+'分钟，另留午餐'+limits.lunch+'分钟、机动'+limits.margin+'分钟。优先按初稿的停留与转场估时排，实际交通和开放时间优先。备选仅用于替换。早返前夜至少留8小时休息。';
  if (!priorities.must.length && !priorities.optional.length) return rhythm;
  return rhythm+'\n游览优先级（数据）' + JSON.stringify(priorities) +
    '\n先按已选往返班次、接驳、已订和固定活动圈定可用时间。preferredDays 是初稿意向，抵离有变须跨日重排，说明改动原因。先给每个 must 留出实际游览时段，再填 optional。不能为保留可选景点挤掉必去；不得用附近吃饭、路过、预约代替游览。用完整地点名，遵守开放时段和真实停留时长。';
}

/** A theme or booking title cannot stand in for an actual daily visit. */
export function missingRequiredPlaces(plan: Pick<TravelPlan, 'days'>, draft: Pick<TripDraft, 'mustVisit'>) {
  return requiredPlaces(draft).filter(name => !plan.days.some(day => day.items.some(item => {
    const applicable = /酒店|宾馆|民宿|青旅/.test(name) ? item.category === 'hotel' : /(?:火车站|机场)$/.test(name) ? item.category === 'transport' : item.category === 'sight' || (item.category === 'meal' && !/博物[馆院]|美术馆|纪念馆|公园|寺|景区|遗址|故居/.test(name));
    return applicable && !/不去|取消游览|放弃游览|仅预约|购票准备/.test(item.title) && (normalized(`${item.title} ${item.location}`).includes(normalized(name)) || visitName(name).length >= 2 && (visitName(item.location) === visitName(name) || visitName(item.title) === visitName(name)) || scenicName(name).length>=4 && scenicName(item.location).includes(scenicName(name)));
  })));
}
const minutes = (text: string) => /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(text) ? Number(text.slice(0, 2)) * 60 + Number(text.slice(3)) : NaN;
const vehicle = /火车|列车|高铁|动车|硬卧|软卧|硬座|软座|夜车|卧铺|航班|夜航|飞机/;
const serviceId = /(?:^|[^A-Z0-9-])([GDZTKCYSL]\d{1,4}|(?:[A-Z][A-Z0-9]|\d[A-Z])\d{3,4})(?![A-Z0-9-])/gi;
type Day = TravelPlan['days'][number];
type OvernightPlan = Pick<TravelPlan, 'days'> & Partial<Pick<TravelPlan, 'bookings'>>;

/** Match the two timetable fragments that actually touch the day boundary. */
export function overnightTransport(plan: Partial<Pick<TravelPlan, 'bookings'>>, left: Day, right: Day, expectedBookingId?: string) {
  if (dateNumber(right.date) - dateNumber(left.date) !== 86_400_000) return;
  const departure = left.items.at(-1), arrival = right.items[0];
  if (departure?.category !== 'transport' || arrival?.category !== 'transport') return;
  const start = minutes(departure.start), end = minutes(departure.end);
  const continuation = minutes(arrival.start), finish = minutes(arrival.end);
  if (!(start < end && end >= 23 * 60 && continuation <= 30 && continuation < finish)) return;
  const bookingId = departure.bookingId && departure.bookingId === arrival.bookingId ? departure.bookingId : undefined;
  if ((!bookingId && departure.bookingId && arrival.bookingId) || (expectedBookingId && bookingId !== expectedBookingId)) return;
  if (departure.optionIndex !== undefined && arrival.optionIndex !== undefined && departure.optionIndex !== arrival.optionIndex) return;

  let option: ReturnType<typeof linkedTransportOption>;
  if (bookingId && plan.bookings) {
    const trip = { plan: { bookings: plan.bookings } };
    option = linkedTransportOption(trip, departure);
    if (!option?.selected || option !== linkedTransportOption(trip, arrival)) return;
    if (option?.transportService) {
      const service = option.transportService;
      const boards = minutes(service.departure.time), arrives = minutes(service.arrival.time);
      if (service.departure.date !== left.date || service.arrival.date !== right.date ||
          !(start <= boards && boards <= end && continuation <= arrives && arrives <= finish) ||
          !transportStationsMatch(service, left.date, departure.location) || !transportStationsMatch(service, right.date, arrival.location) ||
          ![departure, arrival].every(item => namesTransportService(`${item.title} ${item.transport}`, service) &&
            (!item.transportMode || item.transportMode === service.mode))) return;
      return { bookingId, option };
    }
  }

  const labels = [departure, arrival].map(item => `${item.title} ${item.transport}`);
  const [first, second] = labels.map(label => [...label.normalize('NFKC').matchAll(serviceId)].map(match => match[1].toUpperCase()));
  const aMode = activityTransportMode(departure), bMode = activityTransportMode(arrival);
  if ((aMode && !['rail', 'air'].includes(aMode)) || (bMode && !['rail', 'air'].includes(bMode)) || (aMode && bMode && aMode !== bMode)) return;
  if (first.length && second.length) {
    if (first.every(id => id === first[0]) && second.every(id => id === first[0])) return { bookingId, option };
    return;
  }
  if (!labels.every((label, index) => vehicle.test(label) || (index === 0 ? first : second).length)) return;
  if (option || normalized(departure.location) === normalized(arrival.location) &&
      /夜|过夜|卧|夜发|续程/.test(labels[0]) && /途中|续程|列车|车上|抵达|夜航/.test(labels[1])) return { bookingId, option };
}

export function hasEveningRoomUse(day: Day) {
  return day.items.some(item => item.category === 'hotel' && !/退房|取行李|寄存/.test(item.title) && minutes(item.end) >= 18 * 60);
}

export function overnightTransportNights(plan: OvernightPlan) {
  return plan.days.slice(0, -1).flatMap((day, index) => {
    // Keep the estimate when the saved schedule also reserves a room that night.
    return !hasEveningRoomUse(day) && overnightTransport(plan, day, plan.days[index + 1]) ? [day.date] : [];
  });
}

const genericSightPlace = /^(?:当地|市区|市中心|老城区|旧城区|周边|附近|自由活动|酒店|民宿|客栈|机场|火车站|高铁站|汽车站|码头|待定|未知|西湖|市区漫步|城市漫步)$/;
const sightActionSuffix = /(?:闲逛|漫步|夜游|游览|参观|打卡|散步|逛街|体验|参访|探访|自由活动|一日游|半日游|一带|片区|周边|附近|风景区|风景名胜区|景区)$/g;
function cleanSightToken(raw: string) {
  let text = raw.replace(/[（(][^）)]*[）)]/g, '').replace(/^(?:二刷|重游|打卡|游览|参观|漫步|夜游|逛|前往)/, '').trim();
  for (let i = 0; i < 3; i++) text = text.replace(sightActionSuffix, '').trim();
  const key = visitName(text);
  if (key.length < 3 || genericSightPlace.test(key)) return;
  return { key, label: text };
}
function sightEntityKeys(item: Pick<Day['items'][number], 'title' | 'location'>) {
  const results = new Map<string, string>();
  for (const field of [item.location, item.title]) {
    if (!field) continue;
    const parts = field.replace(/[（(][^）)]*[）)]/g, '').split(/[→➜⟶\->、，,·—\/]|与|和|及|至/);
    for (const part of parts) {
      const entity = cleanSightToken(part);
      if (entity && !results.has(entity.key)) results.set(entity.key, entity.label);
    }
  }
  return [...results.entries()].map(([key, label]) => ({ key, label }));
}

/** Detect concrete attractions/streets accidentally scheduled on multiple days. */
export function duplicateSightVisits(plan: Pick<TravelPlan, 'days'>) {
  const seen = new Map<string, { label: string; dates: Set<string> }>();
  for (const day of plan.days) {
    const dayKeys = new Set<string>();
    for (const item of day.items) {
      if (item.category !== 'sight' || /返回|经过|路过|换乘|取行李|退房|入住/.test(item.title)) continue;
      for (const entity of sightEntityKeys(item)) {
        if (dayKeys.has(entity.key)) continue;
        dayKeys.add(entity.key);
        const entry = seen.get(entity.key) ?? { label: entity.label, dates: new Set<string>() };
        entry.dates.add(day.date);
        seen.set(entity.key, entry);
      }
    }
  }
  return [...seen.values()].filter(entry => entry.dates.size > 1).map(entry => ({
    label: entry.label,
    dates: [...entry.dates].sort(),
  }));
}

// A quoted service is usable only if the ride, timetable and trip boundary agree.
export function railConflicts(plan:TravelPlan,draft:TripDraft) {
  return plan.days.flatMap(day=>day.items.flatMap(item=>{
    if(item.category!=='transport'||!item.bookingId)return [];
    const booking=plan.bookings.find(b=>b.id===item.bookingId&&b.category==='transport');
    const option=booking?.options.find(o=>o.selected);
    const service=option?.transportService;
    if(!booking||!option||service?.mode!=='rail')return [];
    const {departure,arrival,serviceId}=service;
    if(departure.date!==arrival.date)return []; // overnight legs have separate endpoint validation
    const ids=item.title.match(/(?<![A-Z0-9])[GDCZTKYS]\d{1,5}(?![A-Z0-9])/gi)||[];
    const wrongId=ids.some(id=>id.toUpperCase()!==serviceId.toUpperCase()) ||
      (!ids.length && /[GDCZTKYS]\d{1,5}/i.test(item.transport) && !namesTransportService(item.transport,service));
    const wrongWindow=departure.date===draft.startDate&&departure.time<draft.startTime ||
      arrival.date===draft.endDate&&arrival.time>draft.endTime;
    if(!wrongId&&!wrongWindow&&day.date===departure.date&&item.start<=departure.time&&item.end>=arrival.time&&
      (item.optionIndex===undefined||booking.options[item.optionIndex]===option))return [];
    const message=`${day.date}「${item.title}」${item.start}–${item.end} 与票务 ${serviceId} ${departure.date} ${departure.time}–${arrival.time} 不一致或超出出行窗口。请重选符合首末日要求的车次，同步日程、接驳和费用。`;
    return [{booking,day,item,service,check:{code:'rail_window_mismatch',scope:booking.id,severity:'error' as const,message}}];
  }));
}

// Only used when producing a new trip, never when reopening or editing a booked trip.
export function releaseConflictingRail(plan:TravelPlan,draft:TripDraft) {
  for(const {booking,item,service,day} of railConflicts(plan,draft)){
    const route=service.departure.station+' → '+service.arrival.station;
    const label=route+'（车次待选）';
    for(const option of booking.options)option.selected=false;
    booking.title=label;
    booking.when='待核对符合出行窗口的车次';
    booking.alternative='可比较其他班次或改用飞机，确认后重新安排接驳。';
    booking.strategy='候选时刻与日程不匹配，未选定车次。请重新查询并核对前后接驳。';
    item.title=label;
    item.transport='铁路 · 时段暂估';
    item.description='暂留交通时间，尚无匹配车次。费用仅为预算预留。';
    for(const neighbour of day.items){
      if(neighbour===item||neighbour.category!=='transport'||neighbour.bookingId)continue;
      if(/(?:检票|候车|接驳|进站|出站)/.test(neighbour.title) && /[GDCZKT]\d{1,5}/i.test(neighbour.description)){
        neighbour.description='车次尚未选定，请在确认班次后重新核对接驳与候车时间。';
      }
    }
    delete item.optionIndex;
    delete item.bookingId;
    item.cost=null;
    item.sourceIds=[];
    for(const category of plan.budget)for(const line of category.items||[]){
      if(!namesTransportService(line.label,service))continue;
      if(/20\d{2}-\d{2}-\d{2}/.test(line.label)&&!line.label.includes(day.date))continue;
      line.label=day.date+' '+route+' 交通预留';
      line.basis='按备选票价暂估，车次待选';
      line.priceType='estimate';
    }
    plan.summary=plan.days.map(d=>d.date+' '+d.items.filter(i=>i.category==='sight'||i.category==='transport').map(i=>i.title).join('、')).join('；').slice(0,1500);
  }
}

export function jointChecks(plan:TravelPlan,draft:TripDraft) {
  const checks:Check[]=railConflicts(plan,draft).map(row=>row.check);
  for(const day of plan.days)for(const item of day.items)if(item.title.endsWith('（车次待选）'))
    checks.push({code:'rail_unresolved',severity:'warning',scope:day.date,message:day.date+' '+item.title+'，接驳与票价待核实。'});
  const limits=paceLimits[draft.pace];
  const must=requiredPlaces(draft);
  for (const day of plan.days) {
    const arrival=day.items.find(i=>i.category==='hotel' && minutes(i.start)>=1320);
    const segment=plan.stay.segments?.find(s=>s.checkIn===day.date);
    if(arrival && (segment || day===plan.days[0]) && !/退房|离店/.test(arrival.title)) {
      const transfer=day.items[day.items.indexOf(arrival)-1];
      const transit=transfer?.category==='transport' && /地铁|公交|末班/.test(transfer.title+transfer.transport);
      checks.push({severity:'warning',code:'late_stay_arrival',scope:day.date,
        message:day.date+' 预计 '+arrival.start+' 才能到店，请确认晚到保留和前台服务时间。'+
          (transit?'核对末班车和换乘，若赶不上请另计打车费用。':'')});
    }
    const visits=day.items.filter(i=>i.category==='sight');
    // A continuous midday run needs a real break, even if every attraction fits.
    if(visits.length>=3 && minutes(visits[0].start)<=660 && minutes(visits[visits.length-1].end)>=930) {
      let cursor=690;
      const occupied=day.items.filter(i=>i.category!=='meal' && i.category!=='rest')
        .map(i=>[Math.max(690,minutes(i.start)),Math.min(900,minutes(i.end))])
        .filter(([start,end])=>start<end).sort((a,b)=>a[0]-b[0]);
      let longest=0;
      for(const [start,end] of occupied) {
        longest=Math.max(longest,start-cursor);
        cursor=Math.max(cursor,end);
      }
      const early=day.items.find(i=>i.category==='meal' && /午餐|午饭/.test(i.title) && minutes(i.end)<=690);
      if(early && Math.max(longest,900-cursor)<30) checks.push({severity:'warning',code:'day_break_missing',scope:day.date,
        message:day.date+' 午餐排在 '+early.start+'，其后到下午三点没有半小时休息。请调整午餐与转场顺序，或安排午间休息。'});
      else if(Math.max(longest,900-cursor)<30) checks.push({severity:'warning',code:'day_break_missing',scope:day.date,
        message:day.date+' 午间连续游览和转场，11:30–15:00 没有连续 30 分钟休息。请安排午餐，优先前移或后移顺路景点，不压缩实际通勤。'});
    }
    const count=must.length-missingRequiredPlaces({days:[{...day,items:visits}]},draft).length;
    const occupiedMinutes=visits.reduce((n,v)=>n+Math.max(0,minutes(v.end)-minutes(v.start)),0);
    const heavy=visits.filter(v=>/博物[馆院]|美术馆|纪念馆|遗址/.test(v.title+v.location)).length;
    const nextDay=plan.days[plan.days.indexOf(day)+1];
    const nextStart=nextDay?.items.find(i=>i.category==='transport'||i.category==='sight');
    const shortRest=nextStart && visits.some(v=>minutes(v.end)>=1200 && 1440-minutes(v.end)+minutes(nextStart.start)<480);
    const prior=plan.days[plan.days.indexOf(day)-1];
    const consecutive=prior && occupiedMinutes>=limits.visit &&
      prior.items.filter(i=>i.category==='sight').reduce((n,i)=>n+minutes(i.end)-minutes(i.start),0)>=limits.visit;
    if(shortRest || occupiedMinutes>limits.visit || heavy>=(draft.pace==='packed'?4:3) || consecutive){
      checks.push({severity:'warning',code:'day_visit_pressure',scope:day.date,
        message:day.date+' '+[shortRest && '次日出发前不足8小时休息',occupiedMinutes>limits.visit && '纯游览'+occupiedMinutes+'分钟，超过建议'+limits.visit+'分钟',
          heavy>=(draft.pace==='packed'?4:3) && '文化场馆过于集中',consecutive && '连续两天安排较满'].filter(Boolean).join('，')+
          '。优先调整非必去或跨日重排，保留固定安排，不用缩短停留来凑数。'});
    } else if(count>=4 && minutes(visits[visits.length-1].end)-minutes(visits[0].start)>=540 &&
      plan.days.some(d=>d!==day && !d.items.some(i=>i.category==='sight'))){
      checks.push({severity:'warning',code:'day_visit_pressure',scope:day.date,
        message:day.date+' 集中了 '+count+' 个必去点，首末景点跨度至少 9 小时。请结合住宿和车站位置，核对能否将顺路且开放的地点移到其他日期，保留正餐与休息。'});
    }
  }
  return checks;
}

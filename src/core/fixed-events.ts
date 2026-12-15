import { dateNumber } from './dates';
import { contextCities } from './location-names';
import { splitPlaceScope } from './place-identity';
import { fixedCommitmentSchema, type Check, type FixedCommitment, type TravelPlan, type TripDraft } from './types';

const clean=(s:string)=>s.replace(/\s/g,'');
type FixedActivity = Extract<FixedCommitment, { kind: 'event' }>;
type Activity = TravelPlan['days'][number]['items'][number];
const timeRange = /(?<!\d)([01]?\d|2[0-3])[:：]([0-5]\d)\s*(?:至|到|—|–|-|~|～)\s*([01]?\d|2[0-3])[:：]([0-5]\d)(?!\d)/;
const noSightseeing = /不(?:再)?(?:安排|进行)(?:任何)?(?:游览|观光|景点)|(?:不|禁止)(?:去景点|游览|观光)/;
const optionalWording = /可能|也许|如果|打算|考虑|想要|希望|待定|任选|取消|改期|或者/;
const dayInTrip = (date: string, draft: TripDraft) => Number.isFinite(dateNumber(date)) && date >= draft.startDate && date <= draft.endDate;
const titleKey = (title: string) => clean(title).replace(/^[「『“]|[」』”]$/g, '').replace(/^(?:参加|出席|参与|进行)/, '').replace(/开会/g, '会议');
const cityKey = (city: string) => clean(city).replace(/市$/, '');

export function confirmedActivities(draft: Pick<TripDraft, 'fixedCommitments'>): FixedActivity[] {
  return (draft.fixedCommitments || []).filter(value => value.kind === 'event');
}

export function matchesConfirmedActivity(event: FixedActivity, item: Activity, dayCity?: string) {
  if (item.category === 'transport' || item.category === 'hotel' || /取消|改期|待定|候补|预留|不参加|无需参加/.test(item.title)) return false;
  const title = titleKey(event.title);
  if (!title || !titleKey(item.title).includes(title)) return false;
  const city = cityKey(event.city);
  const scope = splitPlaceScope(item.location);
  const location = clean(scope.name);
  const knownCities = dayCity ? [...new Set(contextCities(dayCity).map(cityKey))] : [];
  if (city && (scope.city ? cityKey(scope.city) !== city : !location.startsWith(city) && (knownCities.length !== 1 || knownCities[0] !== city))) return false;
  if (!event.location) return true;
  const venue = clean(event.location);
  const withoutCity = city && location.startsWith(city) ? location.slice(city.length).replace(/^市/, '') : location;
  return [location, withoutCity].some(value => value === venue || value.replace(/[（(][^）)]*[）)]$/, '') === venue);
}

export function fixedCommitmentErrors(draft: TripDraft): string[] {
  const errors: string[] = [], ids = new Set<string>(), valid: FixedActivity[] = [];
  const items = draft.fixedCommitments || [];
  if (!Array.isArray(items) || items.length > 30) return ['固定要求最多添加 30 项。'];
  for (const [index, value] of items.entries()) {
    const parsed = fixedCommitmentSchema.safeParse(value), label = `第 ${index + 1} 项固定要求`;
    if (!parsed.success) { errors.push(`请填写${label}的有效日期${value?.kind === 'event' ? '、活动名与时段' : ''}。`); continue; }
    const commitment = parsed.data;
    if (ids.has(commitment.id)) errors.push(`${label}重复，请删除后重加。`);
    ids.add(commitment.id);
    if (!dayInTrip(commitment.date, draft)) errors.push(`${label}的日期 ${commitment.date} 不在旅行日期内。`);
    if (commitment.kind !== 'event') continue;
    if (commitment.startTime >= commitment.endTime) errors.push(`${label}的结束时间需晚于开始时间。跨日活动请分两天填写。`);
    else if (commitment.date === draft.startDate && commitment.startTime < draft.startTime || commitment.date === draft.endDate && commitment.endTime > draft.endTime) errors.push(`${label}的时段超出出发或到家限制。`);
    else {
      const conflict = valid.find(other => other.date === commitment.date && other.startTime < commitment.endTime && commitment.startTime < other.endTime);
      if (conflict) errors.push(`「${commitment.title}」与「${conflict.title}」的固定时段重叠。`);
      valid.push(commitment);
    }
  }
  return errors;
}

/** Proposes a small set of explicit calendar fragments. Only form submission confirms them. */
export function fixedCommitmentSuggestions(draft: TripDraft) {
  const key = (value: FixedCommitment) => value.kind === 'no_sightseeing' ? `${value.date}:no_sightseeing` : `${value.date}:${titleKey(value.title)}:${value.startTime}:${value.endTime}`;
  const seen = new Set((draft.fixedCommitments || []).map(key));
  const suggestions: { commitment: FixedCommitment; source: string }[] = [];
  const offer = (value: FixedCommitment, source: string) => {
    if (seen.has(key(value)) || suggestions.length >= 8) return;
    seen.add(key(value));
    suggestions.push({ commitment: value, source });
  };
  for (const source of [draft.description, draft.notes].flatMap(text => text.split(/[。！？；;\n]/)).map(text => text.trim())) {
    if (optionalWording.test(source)) continue;
    const dates = [...source.matchAll(/(?<!\d)(?:(\d{4})-(\d{2})-(\d{2})(?!\d)|(\d{4}年)?(\d{1,2})月(\d{1,2})[日号])/g)];
    if (dates.length !== 1) continue;
    const [match, isoYear, isoMonth, isoDay, calendarYear, calendarMonth, calendarDay] = dates[0];
    const following = source.slice((dates[0].index ?? 0) + match.length);
    if (/^\s*(?:至|到|[-~～—])\s*\d+(?:月|日|号)/.test(following)) continue;
    const year = isoYear || calendarYear?.slice(0, 4);
    const months = `${(isoMonth || calendarMonth).padStart(2, '0')}-${(isoDay || calendarDay).padStart(2, '0')}`;
    const options = [...new Set([draft.startDate.slice(0, 4), draft.endDate.slice(0, 4)])].map(value => `${year || value}-${months}`).filter(date => dayInTrip(date, draft));
    const [date] = [...new Set(options)];
    if (!date || new Set(options).size !== 1) continue;
    const time = following.match(timeRange);
    const venue = following.replace(timeRange, '').match(/(?:在|到|前往)\s*([^，,。！？；;]{2,50}?)(开会|参加会议|会面|赴约|参加演出|参加比赛)(?=[\s，,。！？；;]|$)/);
    if (time && venue) {
      const startTime = `${time[1].padStart(2, '0')}:${time[2]}`, endTime = `${time[3].padStart(2, '0')}:${time[4]}`;
      if (startTime < endTime) offer({ id: `suggestion-${suggestions.length}`, kind: 'event', date, title: venue[2], city: '', location: venue[1].trim(), startTime, endTime }, source);
    }
    if (noSightseeing.test(following)) offer({ id: `suggestion-${suggestions.length}`, kind: 'no_sightseeing', date }, source);
  }
  return suggestions;
}

function legacyEvents(plan: Pick<TravelPlan,'fixedEvents'>, draft: TripDraft) {
  const confirmed = confirmedActivities(draft);
  return (plan.fixedEvents || []).filter(event => !confirmed.some(value => value.date === event.date && titleKey(event.title) === titleKey(value.title)));
}

function verifiedLegacyFixedEvents(events: ReturnType<typeof legacyEvents>, draft: TripDraft) {
  const original=clean([draft.description,draft.notes,draft.mustVisit].join('\n'));
  return events.flatMap(event=>{
    const quote=clean(event.sourceText), month=Number(event.date.slice(5,7)),day=Number(event.date.slice(8,10));
    // Match the user's place identity, not addresses appended from research.
    // The shortened identity is what downstream commute checks receive.
    const base=event.location.replace(/[（(][^）)]*[）)]/g,'').trim();
    const location=quote.includes(clean(event.location))?event.location:base.length>=2&&quote.includes(clean(base))?base:event.location;
    const dated=quote.includes(event.date)||new RegExp(`${month}(?:月|/|\\.)0?${day}(?:日|号|\\D|$)`).test(quote);
    const valid=quote.length>=6 && original.includes(quote) && dated && event.date>=draft.startDate && event.date<=draft.endDate && (!location || quote.includes(clean(location))) && (!event.noSightseeing || /不(?:再)?安排(?:游览|观光|景点)|不(?:去|游览)景点|全天.{0,8}(?:开会|会议)/.test(quote));
    return valid?[{...event,location}]:[];
  });
}

export function verifiedFixedEvents(plan: Pick<TravelPlan, 'fixedEvents'>, draft: TripDraft) {
  const confirmed = confirmedActivities(draft).filter(event => dayInTrip(event.date, draft) && event.startTime < event.endTime);
  return [
    ...confirmed.map(({ date, title, city, location, startTime, endTime }) => ({ date, title, city, location, sourceText: `${date} ${startTime}—${endTime} ${title}`, noSightseeing: false })),
    ...verifiedLegacyFixedEvents(legacyEvents(plan, draft), draft),
  ];
}

export function fixedEventChecks(plan:TravelPlan,draft:TripDraft):Check[]{
  const legacy = legacyEvents(plan, draft), verified = verifiedLegacyFixedEvents(legacy, draft), checks: Check[] = [];
  for (const commitment of draft.fixedCommitments || []) {
    const day = plan.days.find(value => value.date === commitment.date), items = day?.items || [];
    if (commitment.kind === 'event') {
      if (!items.some(item => matchesConfirmedActivity(commitment, item, day?.city) && item.start === commitment.startTime && item.end === commitment.endTime)) {
        const { date, title, startTime, endTime, location } = commitment;
        checks.push({ severity: 'error', code: 'fixed_event_missing', scope: commitment.id, message: `${date} ${startTime}—${endTime} 未按确认条件安排「${title}」${location ? `（${location}）` : ''}。` });
      }
      continue;
    }
    const visits = items.filter(item => {
      const fixed = confirmedActivities(draft).some(event => event.date === commitment.date && matchesConfirmedActivity(event, item, day?.city) && event.startTime === item.start && event.endTime === item.end);
      const outing = /观光|游览|参观|景点打卡|游园|游船/.test(item.title) && !noSightseeing.test(item.title);
      return outing || item.category === 'sight' && !fixed;
    });
    if (visits.length) checks.push({ severity: 'error', code: 'fixed_event_sightseeing', scope: commitment.id, message: `${commitment.date}已确认不安排观光，仍有「${visits.map(item => item.title).join('、')}」。` });
  }
  if (verified.length !== legacy.length) checks.push({severity:'error',code:'fixed_event_evidence',message:'固定事项与原始需求不一致，未将未经证实的地点作为酒店通勤依据。'});
  for(const event of verified){
    const day=plan.days.find(d=>d.date===event.date),items=day?.items||[];
    const matching=items.filter(item=>item.category!=='transport' && ((event.location && clean(item.location+item.title+item.description).includes(clean(event.location))) || clean(item.title+item.description).includes(clean(event.title))));
    const time=clean(event.sourceText).match(/([01]?\d|2[0-3])[:：]([0-5]\d)(?:至|到|—|-|~|～)([01]?\d|2[0-3])[:：]([0-5]\d)/);
    const start=time && `${time[1].padStart(2,'0')}:${time[2]}`,end=time && `${time[3].padStart(2,'0')}:${time[4]}`;
    const purpose=event.title.match(/会议|开会|拜访|会面|访友|同学|演出|比赛/);
    if(!matching.some(item=>(!start || !end || item.start<=start && item.end>=end) && (!purpose || (item.title+item.description).includes(purpose[0]))))checks.push({severity:'error',code:'fixed_event_missing',scope:event.date,message:`${event.date}尚未完整安排固定事项：${event.title}${start&&end?`（${start}—${end}）`:''}`});
    if(event.noSightseeing && items.some(item=>item.category==='sight' && !(matching.includes(item) && purpose && (item.title+item.description).includes(purpose[0]))))checks.push({severity:'error',code:'fixed_event_sightseeing',scope:event.date,message:`${event.date}已要求不安排观光，但仍有游览活动。`});
  }
  return checks;
}

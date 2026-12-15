import { factValidity } from './evidence-freshness';
import type { Check, Source, TravelPlan } from './types';

type Day = TravelPlan['days'][number];
const hoursPattern = /(?:开放|营业)时间\s*[：:]\s*((?:[01]\d|2[0-3]):[0-5]\d)\s*(?:至|到|—|–|-|~|～)\s*((?:[01]\d|2[0-3]):[0-5]\d)(?!\d)/;

/** Only a dated hours claim for the exact named venue can settle an edited slot. */
export function editedVenueHoursChecks(days: Day[], sources: readonly Source[] = [], now = Date.now()): Check[] {
  return days.flatMap(day => day.items.flatMap((item): Check[] => {
    if (item.scheduleEdited !== 'explicit' || item.ticketAdmission?.kind === 'visit' || (item.category !== 'meal' && item.category !== 'sight')) return [];
    const venue = item.location.trim(), label = `${day.date}「${item.title}」`, scope = `${day.date}:${item.start}`;
    const pending: Check = { code: 'activity_opening_pending', severity: 'warning', scope, message: `${label}所选时段的开放或营业条件待核对。` };
    if (venue.length < 3 || /附近|周边|一带|待核|待定|未定|就近/.test(venue)) return [pending];
    const windows = new Map<string, [string, string]>();
    for (const source of sources) {
      if (!item.sourceIds.includes(source.id) || source.kind !== 'web' || source.state !== 'read' || !source.content || !factValidity(source, 'rules', now).fresh) continue;
      for (const raw of source.content.split(/[。！？!?\r\n]/)) {
        const line = raw.normalize('NFKC').trim();
        if (!line.startsWith(`${venue.normalize('NFKC')} ${day.date}`) && !line.startsWith(`${venue.normalize('NFKC')}:${day.date}`) && !line.startsWith(`${venue.normalize('NFKC')}: ${day.date}`)) continue;
        if (/最晚入场|停止入园|仅限|参考|可能|暂停|例外|部分|预约|截至|售票/.test(line)) continue;
        const match = line.match(hoursPattern);
        if (match && match[1] < match[2]) windows.set(`${match[1]}:${match[2]}`, [match[1], match[2]]);
      }
    }
    if (windows.size !== 1) return [pending];
    const [opening, closing] = windows.values().next().value!;
    return item.start >= opening && item.end <= closing ? [] : [{ code: 'activity_opening_conflict', severity: 'error', scope, message: `${label}安排在 ${item.start}–${item.end}，已读资料所列营业时段为 ${opening}–${closing}。` }];
  }));
}

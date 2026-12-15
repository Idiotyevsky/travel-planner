import { dateNumber } from './dates';
import { factValidity } from './evidence-freshness';
import { hotelPublicBody, propertySources } from './hotel-evidence';
import { candidateStayWindows } from './hotel-quotes';
import type { HotelCandidate } from './hotels';
import type { SavedTrip, Source } from './types';

const closed = /^(?:本酒店|该酒店|酒店)(?:目前|现)?(?:歇业中|暂不营业|暂停营业|已停业|已停止营业|已永久关闭|已歇业)[，,。\s]*(?:预计|将)?(?:于)?\s*(?:(\d{4})[-年/](\d{1,2})[-月/](\d{1,2})日?\s*(?:起|恢复|重新|开始)*(?:营业|开放))?/;
const reopened = /^(?:本酒店|该酒店|酒店)(?:已恢复营业|已重新营业|目前正常营业|已正常营业)[。！!]?$/;

function operatingStatus(source: Source) {
  const header = hotelPublicBody(source).split(/(?:^|\n)(?:真实住客点评|住客点评|酒店政策|价格说明)\s*(?:$|\n)/)[0];
  for (const line of header.split(/\r?\n/).map(line => line.trim())) {
    const match = line.match(closed);
    if (!match) {
      if (reopened.test(line)) return { source, quote: line, open: true };
      continue;
    }
    const [, year, month, day] = match;
    const date = year && `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
    const reopen = date && Number.isFinite(dateNumber(date)) ? date : undefined;
    return { source, quote: match[0].trim(), open: false, reopen };
  }
}

/** Property notices affect only the lodging dates that overlap the observed shutdown. */
export function hotelOperatingNotice(trip: SavedTrip, candidate: HotelCandidate, now = Date.now()) {
  const latest = propertySources(trip, candidate).filter(source => Date.parse(source.queriedAt) <= now + 60_000)
    .sort((a, b) => Date.parse(b.queriedAt) - Date.parse(a.queriedAt)).map(operatingStatus).find(Boolean);
  if (!latest || latest.open) return;
  const observedDate = new Date(Date.parse(latest.source.queriedAt) + 8 * 3600000).toISOString().slice(0, 10);
  const reopen = latest.reopen && latest.reopen > observedDate ? latest.reopen : undefined;
  const windows = candidateStayWindows(trip, candidate.key).filter(window => !candidate.segmentKey ||
    `${window.checkIn}:${window.checkOut}:${window.city}` === candidate.segmentKey);
  if (windows.length && !windows.some(window => window.checkOut > observedDate && (!reopen || window.checkIn < reopen))) return;
  const fresh = factValidity(latest.source, 'rules', now).fresh;
  const issue = reopen ? `携程公告显示酒店将于 ${reopen} 起营业，${windows.length ? '所选住宿日期涉及歇业时段' : '入住日期仍需核对'}`
    : fresh ? '携程公告显示酒店暂停营业，恢复营业日期待核对'
      : '携程上次公告显示酒店暂停营业，当前营业状态待重新核对';
  return { issue, quote: latest.quote, source: latest.source };
}

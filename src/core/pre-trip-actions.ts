import { tripWeatherRows } from './weather-evidence';
import type { Check, SavedTrip, TravelPlan } from './types';

export type PreTripPhase = 'now' | 'week_before' | 'eve';

export type PreTripAction = {
  id: string;
  phase: PreTripPhase;
  kind: 'booking' | 'tip' | 'packing' | 'weather';
  title: string;
  detail: string;
  done: boolean;
  bookingId?: string;
  category?: TravelPlan['bookings'][number]['category'];
};

export type PreTripTimeline = {
  now: PreTripAction[];
  weekBefore: PreTripAction[];
  eve: PreTripAction[];
  totalPending: number;
  actionableChecks: Check[];
  systemNotes: Check[];
};

const SYSTEM_NOISE_PATTERN = /打开并阅读网页|fetch failed|未凑满\d+家|仅显示登录提示|网页访问受限|网络请求超时|未能读取网页正文|地点查询需要已保存的高德/;

/** Separate user-actionable trip warnings from internal scraping/network diagnostics. */
export function partitionChecks(checks: Check[]): { actionable: Check[]; system: Check[] } {
  const actionable: Check[] = [];
  const system: Check[] = [];
  for (const check of checks) {
    if (check.severity === 'info' || SYSTEM_NOISE_PATTERN.test(check.message)) {
      system.push(check);
    } else {
      actionable.push(check);
    }
  }
  return { actionable, system };
}

/** Build a chronological pre-trip action timeline from bookings, tips, and packing progress. */
export function buildPreTripTimeline(trip: SavedTrip, checks: Check[]): PreTripTimeline {
  const now: PreTripAction[] = [];
  const weekBefore: PreTripAction[] = [];
  const eve: PreTripAction[] = [];
  const booked = new Set(trip.bookedIds);

  for (const booking of trip.plan.bookings) {
    const done = booked.has(booking.id);
    const chosen = booking.options.find(opt => opt.selected) || booking.options[0];
    const detailParts = [
      chosen?.name && chosen.name !== booking.title ? chosen.name : '',
      booking.channel || '',
      booking.when && !/待|未知/.test(booking.when) ? booking.when : '',
    ].filter(Boolean);
    const action: PreTripAction = {
      id: `booking:${booking.id}`,
      phase: booking.category === 'ticket' ? 'week_before' : 'now',
      kind: 'booking',
      title: booking.title,
      detail: detailParts.join(' · ') || (booking.category === 'hotel' ? '确认入住日期与退改政策' : booking.category === 'transport' ? '留意班次时刻与购票时间' : '留意开放时段与预约方式'),
      done,
      bookingId: booking.id,
      category: booking.category,
    };
    if (booking.category === 'ticket') weekBefore.push(action);
    else now.push(action);
  }

  // Sort unbooked high-priority items first within each phase
  const sortActions = (list: PreTripAction[]) => list.sort((a, b) => Number(a.done) - Number(b.done));
  sortActions(now);
  sortActions(weekBefore);

  // Eve items: packing summary + curated tips
  const packedCount = (trip.packedItems || []).filter(item => trip.plan.packing.includes(item)).length;
  const totalPacking = trip.plan.packing.length;
  if (totalPacking > 0) {
    eve.push({
      id: 'packing:summary',
      phase: 'eve',
      kind: 'packing',
      title: `整理行李清单（已备 ${packedCount} / ${totalPacking} 项）`,
      detail: packedCount >= totalPacking ? '行李清单已全部备齐。' : `尚余 ${totalPacking - packedCount} 项待装入行囊。`,
      done: packedCount >= totalPacking,
    });
  }

  const upcoming = tripWeatherRows(trip).filter(row=>row.status!=='past');
  const hasWeather = upcoming.length>0 && upcoming.every(row=>row.status==='forecast' && !row.trend);
  eve.push({
    id: 'weather:check',
    phase: 'eve',
    kind: 'weather',
    title: hasWeather ? '已获取目的地近期天气预报' : '临行前核对目的地实况天气与穿衣',
    detail: hasWeather ? '可根据预报增减防风保暖或雨具。' : '建议出发前 1–2 天查看准确温度与降水。',
    done: hasWeather,
  });

  trip.plan.tips.slice(0, 4).forEach((tip, index) => {
    const isBookingTip = /预约|放票|抢票|实名|售票/.test(tip);
    const target = isBookingTip ? weekBefore : eve;
    target.push({
      id: `tip:${index}`,
      phase: isBookingTip ? 'week_before' : 'eve',
      kind: 'tip',
      title: tip,
      detail: isBookingTip ? '行前预约提醒' : '旅途贴士',
      done: false,
    });
  });

  const { actionable, system } = partitionChecks(checks);
  const totalPending = [...now, ...weekBefore].filter(item => item.kind === 'booking' && !item.done).length
    + (totalPacking > 0 && packedCount < totalPacking ? 1 : 0);

  return { now, weekBefore, eve, totalPending, actionableChecks: actionable, systemNotes: system };
}

import type { Check, SavedTrip, Source } from './types';

// A timetable on an old page is a lead, not proof of a performance on another day.
// Structured admissions already receive date, identity and fare checks in booking-fares.
export function sessionGaps(trip: Pick<SavedTrip,'plan'|'bookedIds'|'bookingPayments'>): Check[] {
  const protectedIds = new Set([...trip.bookedIds,...(trip.bookingPayments||[]).map(p=>p.bookingId)]);
  return trip.plan.days.flatMap(day=>day.items.flatMap((item):Check[]=>{
    if (item.category!=='sight' || item.ticketAdmission || (item.bookingId && protectedIds.has(item.bookingId))) return [];
    if (!/演出|观演|音乐会|木偶戏|舞台剧|话剧|演唱会|看戏|观看.{0,8}剧|专场/.test(item.title)
      || /外观|路过|参观.{0,10}(馆|旧址)|博物馆|不看演出/.test(item.title)) return [];
    return [{code:'ticket_session_unverified',scope:day.date+':'+item.start,severity:'warning',
      message:day.date+' '+item.start+'「'+item.title+'」仅预留时间，缺少对应日期和场次的购票依据，票价与余票待确认。'}];
  }));
}

export type AdmissionGoal={date:string;time:string;venue:string;city:string;show:boolean};
// A matching paragraph is only a lead. The ticket validator still requires an
// independently bound admission, option and price before any booking may change.
export function matchingPassage(goal:AdmissionGoal,s:Source){
  if(s.state!=='read'||!s.content||s.kind!=='web')return;
  const [y,m,d]=goal.date.split('-');
  const date=new RegExp(y+'[年./-]0?'+Number(m)+'[月./-]0?'+Number(d)+'日?(?!\\d)');
  return s.content.split(/[\n。；]/).find(line=>line.length<=300&&date.test(line)&&
    (s.title.includes(goal.venue)||line.includes(goal.venue))&&
    (!goal.show||new RegExp('(^|[^0-9])'+goal.time+'(?![0-9])').test(line.replaceAll('：',':')))&&
    !/暂停|取消|停演|闭馆|停业|延期|无场次|不开放|已售罄/.test(line));
}


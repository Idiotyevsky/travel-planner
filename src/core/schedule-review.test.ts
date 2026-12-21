import {expect,it} from 'vitest';
import {reconcileStayNights} from './night-coverage';
import {demoTrip} from './demo';
import {parseSchedulePatch} from './overview-parser';
import {compareSchedules,tryTimings,splitLateCheckIn} from './schedule-review';
import type {Check} from './types';

function sample(){
  const {plan,draft}=demoTrip();
  draft.startTime='07:00';
  draft.endTime='22:00';
  draft.fixedCommitments=[];
  draft.mustVisit='城市博物馆、公园';
  const day=plan.days[0];
  plan.fixedEvents=[];
  day.items=[
    {category:'transport',title:'地铁',start:'08:00',end:'08:30',location:'车站',transportMode:'transit'},
    {category:'sight',title:'城市博物馆',start:'08:30',end:'10:30',location:'城市博物馆'},
    {category:'meal',title:'午餐',start:'10:30',end:'11:30',location:'餐厅'},
    {category:'sight',title:'公园',start:'13:00',end:'15:30',location:'公园'}
  ].map(item=>({...item,cost:0,description:'',transport:'',sourceIds:[]} as typeof day.items[number]));
  plan.days=[day];
  return {plan,draft,day};
}
const warning=(code:string):Check=>({severity:'warning',code,message:code,scope:'day1'});
it('tries changes in isolation and accepts a genuine improvement',()=>{
  const {plan,draft,day}=sample();
  const revised=tryTimings(plan,draft,[{id:day.date+'#2',start:'09:00',end:'10:30'},{id:day.date+'#3',start:'11:30',end:'12:30'}]);
  expect(day.items[1].start).toBe('08:30');
  expect(revised.days[0].items[1].start).toBe('09:00');
  expect(compareSchedules(plan,revised,draft,[warning('venue_schedule_risk')],[]).better).toBe(true);
});
it('rejects overlaps, invalid times, shortened connections and timetable edits',()=>{
  const {plan,draft,day}=sample();
  const edit=(start:string,end:string)=>tryTimings(plan,draft,[{id:day.date+'#1',start,end}]);
  expect(()=>edit('08:15','08:45')).toThrow();
  expect(()=>edit('08:15','08:30')).toThrow();
  expect(()=>edit('25:10','26:00')).toThrow();
  day.items[0].transportMode='rail';
  expect(()=>edit('07:30','08:00')).toThrow();
});
it('does not trade a required visit or a train for fewer minor warnings',()=>{
  const {plan,draft}=sample();
  const old=[warning('day_visit_pressure'),warning('day_break_missing')];
  expect(compareSchedules(plan,plan,draft,old,[warning('rail_window_mismatch')]).better).toBe(false);
  const after=structuredClone(plan);
  after.days[0].items.pop();
  expect(compareSchedules(plan,after,draft,old,[]).better).toBe(false);
  expect(compareSchedules(plan,plan,draft,old,old).better).toBe(false);
});

it('restores both unresolved nights only with the same selected hotel explicitly scheduled each evening',()=>{
  const {draft,plan}=demoTrip();
  const booking=plan.bookings.find(b=>b.category==='hotel')!;
  booking.city=draft.destination;
  booking.options.forEach((o,i)=>o.selected=i===0);
  plan.bookings=[booking];
  draft.waypoints=[];
  draft.description=draft.notes='';
  plan.stay={area:'中心区',reason:'',nightlyBudget:null,nights:plan.days.length-1,segments:[]};
  plan.nightAssignments=plan.days.slice(0,-1).map(day=>({date:day.date,city:draft.destination,kind:'unresolved',note:''}));
  for(const day of plan.days) day.items=[{...day.items[0],title:'返回酒店',start:'20:30',end:'21:00',category:'hotel',bookingId:booking.id}];
  const incomplete=structuredClone(plan);
  delete incomplete.days[0].items[0].bookingId;
  reconcileStayNights(incomplete,draft);
  expect(incomplete.stay.segments).toHaveLength(0);
  reconcileStayNights(plan,draft);
  expect(plan.nightAssignments.every(n=>n.kind==='hotel' && n.bookingId===booking.id)).toBe(true);
  expect(plan.stay.segments).toHaveLength(1);
});

it('retains a multi-day taxi patch and splits midnight check-in without a second charge',()=>{
  const {plan}=demoTrip();
  const days=plan.days.slice(0,2);
  days[0].items=[{...days[0].items[0],category:'hotel',transportMode:'driving',title:'办理入住',start:'23:55',end:'00:15',cost:200}];
  const parsed=parseSchedulePatch({days:JSON.parse(JSON.stringify(days), (key,value)=>key==='transportMode'?'taxi':value)});
  plan.days=parsed.patch.days!;
  expect(plan.days[0].items[0].transportMode).toBe('driving');
  splitLateCheckIn(plan);
  expect(plan.days[0].items[0].end).toBe('23:59');
  expect(plan.days[1].items[0]).toMatchObject({start:'00:00',end:'00:15',cost:0});
});

it('allows shifting ordinary items on trips with fixed commitments while still protecting the fixed item itself',()=>{
  const {plan,draft,day}=sample();
  day.city=draft.destination;
  day.items.push({
    category:'sight',title:'参加行业交流会',start:'16:00',end:'17:30',location:'国际会议中心',
    cost:0,description:'',transport:'',sourceIds:[],
  } as typeof day.items[number]);
  draft.fixedCommitments=[{
    id:'fc-1',kind:'event',date:day.date,title:'行业交流会',city:draft.destination,
    location:'国际会议中心',startTime:'16:00',endTime:'17:30',
  }];
  // Shifting an ordinary museum/meal item on the same day must succeed.
  const revised=tryTimings(plan,draft,[{id:day.date+'#2',start:'09:00',end:'10:30'}]);
  expect(revised.days[0].items[1].start).toBe('09:00');
  // Shifting the confirmed fixed commitment item itself must still be rejected.
  expect(()=>tryTimings(plan,draft,[{id:day.date+'#5',start:'16:30',end:'18:00'}])).toThrow('属于受保护安排');
});

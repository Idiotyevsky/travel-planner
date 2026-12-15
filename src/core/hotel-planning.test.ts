import { expect, it, vi } from 'vitest';
import { demoTrip } from './demo';
import { bookingOptionSchema } from './types';
import { BudgetController } from './budget';
import { ResearchSession } from './research';
import { reviewStaySegments, hotelReviewKeepModels } from './hotel-planning';
import { staySegmentKey } from './lodging';
import { hotelDecisionInputKey, hotelDecisionTrip } from './hotel-facts';
const { review, request } = vi.hoisted(()=>({review:vi.fn(),request:vi.fn(()=>{throw new Error('不得联网');})}));
vi.mock('./hotel-decision',()=>({decideHotel:review}));
vi.mock('../platform/bridge',()=>({request}));

it('紧张额度按住宿段公平分配，前段不能用完后段的提交机会', () => {
  expect(hotelReviewKeepModels(7, 4, 3)).toBe(6);
  expect(hotelReviewKeepModels(6, 4, 2)).toBe(5);
  expect(hotelReviewKeepModels(5, 4, 1)).toBe(4);
  expect(hotelReviewKeepModels(3, 4, 2)).toBe(4);
});

it('前段未用完的额度动态分给后段，不固定锁死每段次数', () => {
  expect(hotelReviewKeepModels(12, 4, 2)).toBe(8);
  expect(hotelReviewKeepModels(11, 4, 1)).toBe(4);
  expect(hotelReviewKeepModels(Infinity, 4, 2)).toBe(4);
});

it('主规划处理每个住宿段，逐段保留推荐而非只覆盖首段',async()=>{
  const trip = demoTrip(), dates = trip.plan.days.map(day=>day.date), a = trip.plan.bookings.find(booking=>booking.category==='hotel')!;
  a.id='hotel-a';a.city='杭州';a.options=[bookingOptionSchema.parse({name:'大床房',price:100,priceType:'estimate',priceBasis:'room_night',selected:true})];
  const b=structuredClone(a);b.id='hotel-b';b.city='上海';b.options[0].price=200;
  trip.plan.bookings=[a,b];trip.plan.stay.nights=2;trip.plan.stay.segments=[{city:'杭州',checkIn:dates[0],checkOut:dates[1],bookingId:a.id,optionIndex:0},{city:'上海',checkIn:dates[1],checkOut:dates[2],bookingId:b.id,optionIndex:0}];
  const settings={model:'test',hasKey:true,hasAmapKey:false,searchEnabled:true},signal=new AbortController().signal,budget=new BudgetController(trip.draft),research=new ResearchSession(settings,signal,()=>{},budget);
  review.mockImplementation(async (_trip,_settings,_signal,_research,_session,options)=>({decision:{version:1,segmentKey:options.segmentKey,inputKey:'old',decidedAt:new Date().toISOString(),status:'provisional',selectedKey:options.segmentKey===staySegmentKey(trip.plan.stay.segments![0])?'hotel-a:0':'hotel-b:0',reason:'按本住宿段真实候选与预算比较后暂选',facts:[],comparisons:[],commutes:[],gaps:['指定日期库存未核实'],requirements:[]},geography:{},priceUpdates:[]}));
  const result=await reviewStaySegments({draft:trip.draft,choices:trip.plan,settings,signal,research,budget,dates,progress:()=>{},save:async()=>{}});
  expect(review.mock.calls.map(call=>call[5].segmentKey)).toEqual(trip.plan.stay.segments.map(staySegmentKey));
  expect(trip.plan.hotelDecisions).toHaveLength(2);expect(trip.plan.budget.find(row=>/住宿/.test(row.category))?.amount).toBe(300);expect(result.warnings).toHaveLength(2);
  expect(trip.plan.hotelDecisions![0].inputKey).toBe(hotelDecisionInputKey(hotelDecisionTrip(trip.draft,trip.plan,[]),staySegmentKey(trip.plan.stay.segments[0])));
  expect(request).not.toHaveBeenCalled();
});

import {expect,it} from 'vitest';
import {emptyDraft} from './types';
import {estimateCapacity,visitHours} from './discovery-capacity';
import {confirmedNotes,type TripSkeleton} from './skeleton-planner';
import {applyDiscoveryToDraft,type DiscoverySpot} from './city-discovery-agent';

const draft={...emptyDraft(),destination:'泉州',startDate:'2027-02-11',endDate:'2027-02-13',notes:'想看海'};
const spot:DiscoverySpot={id:'a',category:'classic',duration:'1小时30分钟',name:'开元寺',area:'古城',defaultPick:'maybe',honestTake:'古寺双塔'};
const pool=Array.from({length:18},(_,i)=>({...spot,id:String(i)}));
it('按较长时长预留时间，区分分钟和小时',()=>{
  expect(['1小时30分钟','半天','45–90分钟','1小时至2小时','全天','时长待定'].map(visitHours)).toEqual([1.5,3.5,1.5,2,7,1.5]);
});
it('分开计算必去和想去，预留远郊接驳',()=>{
  const res=estimateCapacity(draft,pool,[spot],[{...spot,category:'suburb'}]);
  expect(res.required).toBe(2);
  expect(res.combined).toBe(5);
  expect(estimateCapacity({...draft,pace:'relaxed'},pool,[],[]).max).toBeLessThan(res.max);
  expect(estimateCapacity(draft,pool,[],[],2).available).toBeLessThan(res.available/2);
});
it('同片区也要给每个地点预留转场，避免多选虚低',()=>{
  const a={...spot,cluster:'老城'},b={...spot,id:'b',cluster:'老城'};
  expect(estimateCapacity(draft,pool,[a],[b]).combined).toBe(4);
  expect(estimateCapacity(draft,pool,[a],[{...b,cluster:'新城'}]).combined).toBe(4);
});
it('固定日、重叠时段和首尾时间均只扣除一次',()=>{
  const event={kind:'event' as const,title:'开会',location:'',city:'泉州',date:'2027-02-12',startTime:'10:00',endTime:'14:00'};
  const res=estimateCapacity({...draft,startTime:'19:00',fixedCommitments:[
    {...event,id:'a'},{...event,id:'b',startTime:'11:00',endTime:'15:00'},
    {id:'c',kind:'no_sightseeing',date:draft.endDate}
  ]},pool,[],[]);
  expect(res.available).toBe(3);
});
const route:TripSkeleton={title:'古城散步',summary:'双塔',budgetSplit:[],stayArea:'旧推荐',stayReason:'紧邻古城',
  days:['11','12','13'].map(d=>({date:'2027-02-'+d,city:'泉州',theme:'古城',highlights:['开元寺']}))};
it('仅主动选择写入住宿，返回改选不带入旧初稿或清除手写备注',()=>{
  expect(confirmedNotes(route,draft)).not.toContain('旧推荐');
  const notes=confirmedNotes(route,draft,{泉州:'西街',厦门:'中山路'})!;
  expect(notes).toContain('选定落脚住宿片区：西街');
  expect(notes).not.toContain('选定落脚住宿片区：中山路');
  const changed={...draft,notes:notes+'\n保留这句'};
  const direct=applyDiscoveryToDraft(changed,{mustNames:['开元寺'],maybeNames:[],dropNames:[],stayArea:null});
  expect(direct.notes).not.toContain('西街');
  expect(direct.notes).toContain('保留这句');
  expect(confirmedNotes(route,changed,{})).not.toContain('西街');
});
it('一日游不传住宿建议',()=>{
  expect(confirmedNotes({...route,days:route.days.slice(0,1)},{...draft,endDate:draft.startDate},{泉州:'西街'})).not.toContain('西街');
});


it('首日晚抵、末日早走时不能把两个交通日算成完整游览日',()=>{
  const capacity=estimateCapacity({...draft,pace:'relaxed'},pool,[],[],1,[
    {direction:'去程',options:[],timingOnly:['G1442 11:46 → 23:41 仅供估时']},
    {direction:'返程',options:['G705 10:23 → 18:29'],timingOnly:[]},
  ]);
  expect(capacity.available).toBe(6);
  expect(capacity.hasTiming).toBe(true);
});

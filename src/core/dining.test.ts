import * as harness from './agent-harness';
import { groundedFood, localFoodResearch } from './local-food';
import type { Settings } from './types';
import { expect, it, vi } from 'vitest';
import { demoTrip } from './demo';
import { distinctDining, diningKey, saveDiningOptions, canChooseMeal, findDining, mealChoices, mealHours, prepareDining, rankRestaurants, selectDining } from './dining';
import { dayRouteStops, observedPlaces } from './route-map';
import { parseSavedTrip } from './storage';
import { tripBookletHtml } from './export-booklet';
import { ApiSession } from './api-session';

const poi = (id:string, name:string, cost='60', hours='周一至周日 10:00-14:00,16:00-20:00') => ({
  id,name,type:'餐饮服务;中餐厅;浙江菜',location:'120.15,30.25',cityname:'杭州市',
  tag:'东坡肉,清炒时蔬,东坡肉',biz_ext:{cost,opentime2:hours,rating:'4.3'},
});
function sample(){
  const trip=demoTrip();
  const day=trip.plan.days[0];
  const meal={...day.items.find(i=>i.category==='meal')!,start:'12:00',end:'13:00',title:'午餐',location:'湖滨商圈'};
  day.items=[meal,{...meal,start:'18:00',end:'19:00',title:'晚餐'}];
  trip.plan.days=[day];
  trip.plan.budget=[{category:'餐饮',note:'餐饮预留',amount:200}];
  const anchor=observedPlaces({pois:[poi('base','湖滨')]})[0];
  const options=rankRestaurants({pois:[poi('a','小馆(湖滨店)'),poi('b','湖边餐厅','40')]},anchor,undefined,meal,trip.draft,80);
  return {trip,meal,anchor,date:day.date,data:{options,checkedAt:new Date().toISOString(),anchor:anchor.name,location:meal.location}};
}

it('filters closed, duplicate, unsuitable and conflicting venues and keeps uncertainty explicit',()=>{
  const {trip,meal,anchor}=sample();
  trip.draft.diet='虾过敏';
  const options=rankRestaurants({pois:[
    poi('a','私房菜(暂停营业)'),poi('b','虾仁面馆'),poi('c','甜品店'),
    poi('d','夜食','20','17:00-次日02:00'),poi('e','小馆(湖滨店)','',''),poi('f','小馆(西湖店)','',''),
  ]},anchor,undefined,meal,trip.draft,80);
  expect(options).toHaveLength(1);
  expect(options[0]).toMatchObject({price:null,hoursMatch:false,tags:['东坡肉','清炒时蔬']});
  expect(mealHours('17:00-次日02:00','00:10','01:00')).toBe(true);
  expect(mealHours('周六 10:00-22:00','12:00','13:00')).toBeUndefined();
  expect(canChooseMeal({...meal,title:'早餐与退房寄存'})).toBe(false);
});

it('changes only the chosen meal and keeps map, booklet and total after saving twice',()=>{
  const {trip,meal,date,data}=sample();
  const first=selectDining(trip,date,0,data,'a').trip;
  expect(first.plan.budget[0].amount).toBe(220);
  expect(meal.location).toBe('湖滨商圈');
  const current=mealChoices(first,date,first.plan.days[0].items[0])!;
  const next=selectDining(first,date,0,current,'b').trip;
  const saved=parseSavedTrip(JSON.parse(JSON.stringify(next)));
  expect(saved.plan.budget[0].amount).toBe(180);
  expect(saved.plan.budget[0].items).toHaveLength(2);
  expect(dayRouteStops(saved,0).map(s=>s.place?.id)).toEqual(['b']);
  expect(tripBookletHtml(saved)).toContain('湖边餐厅');
  expect(mealChoices(saved,date,saved.plan.days[0].items[0])?.selectedId).toBe('b');
  expect(selectDining(saved,date,1,data,'a').trip.plan.budget[0].amount).toBe(200);
});

it('splits street ranges and looks up an exact same-city centre before searching restaurants',async()=>{
  const {trip,date,meal}=sample();
  trip.plan.days[0].city='杭州';
  meal.location='河坊街—南宋御街周边街区';
  const session=new ApiSession('places','附近餐厅','balanced');
  const call=vi.spyOn(session,'request').mockResolvedValueOnce({pois:[
    {...poi('foreign','河坊街'),cityname:'苏州市'},poi('mall','河坊街商场')
  ]}).mockResolvedValueOnce({pois:[poi('street','南宋御街')]}).mockResolvedValue({pois:[poi('a','本帮小馆')]});
  const result=await findDining(trip,date,0,session,new AbortController().signal);
  expect(result.anchor).toBe('南宋御街');
  expect(call.mock.calls.slice(0,2).map(c=>c[1])).toEqual([{city:'杭州',keywords:'河坊街'},{city:'杭州',keywords:'南宋御街'}]);
  expect(result.options[0].place.id).toBe('a');
});

it('keeps a station meal at the arrival station instead of crossing a transport leg',async()=>{
  const {trip,date,meal,anchor}=sample();
  const day=trip.plan.days[0];
  day.city='杭州';
  day.items=[{...meal,category:'sight',location:'湖滨'}, {...meal,category:'transport',location:'湖滨→杭州东站'},
    {...meal,location:'杭州东站周边或站内餐饮区'}];
  trip.placeLookups={湖滨:{checkedAt:new Date().toISOString(),candidates:[anchor],selectedId:anchor.id,selection:'manual'}};
  const session=new ApiSession('places','附近餐厅','balanced');
  const call=vi.spyOn(session,'request').mockResolvedValue({pois:[]});
  await expect(findDining(trip,date,2,session,new AbortController().signal)).rejects.toThrow('用餐街区');
  expect(call.mock.calls.map(c=>c[1])).toEqual([{city:'杭州',keywords:'杭州东站'}]);
});

it('does not rewrite unrelated expenses or consume a depleted query budget',async()=>{
  const {trip,date,data}=sample();
  trip.plan.budget[0].items=[{label:'已订套餐',priceType:'reference',unitPrice:200,quantity:1}];
  const result=selectDining(trip,date,0,data,'a');
  expect(result.updated).toBe(false);
  expect(result.trip.plan.budget).toEqual(trip.plan.budget);
  const session=new ApiSession('places','餐厅查询','balanced');
  session.availableServices=()=>0;
  expect(await prepareDining(trip,session,new AbortController().signal,()=>{})).toBe(trip);
});

it('rejects same-coordinate restaurants in another city',()=>{
  const {trip,meal,anchor}=sample();
  const invalid={...poi('wrong','异地餐厅'),cityname:'泉州市'};
  expect(rankRestaurants({pois:[invalid]},anchor,undefined,meal,trip.draft,80)).toEqual([]);
});

it('filters mass fast-food chains and prioritizes high-rated local cuisine over closer mediocre diners', () => {
  const { trip, meal, anchor } = sample();
  trip.draft.destination = '泉州';
  anchor.city = '泉州市';
  const closeFastFood = {
    id: 'ff', name: '肯德基(西街店)', type: '餐饮服务;快餐厅;肯德基',
    location: '120.15,30.25', cityname: '泉州市', biz_ext: { cost: '35', rating: '4.4' },
  };
  const closeMediocre = {
    id: 'med', name: '路边快餐盒饭', type: '餐饮服务;快餐厅;快餐厅',
    location: '120.1505,30.25', cityname: '泉州市', biz_ext: { cost: '28', rating: '3.9' },
  };
  const localGem = {
    id: 'gem', name: '斯丹姜母鸭(西街老店)', type: '餐饮服务;中餐厅;福建菜',
    location: '120.156,30.25', cityname: '泉州市', tag: '姜母鸭,海蛎煎,醋肉',
    biz_ext: { cost: '68', opentime2: '10:30-21:00', rating: '4.8' },
  };
  const options = rankRestaurants(
    { pois: [closeFastFood, closeMediocre, localGem] },
    anchor,
    undefined,
    meal,
    trip.draft,
    90,
  );
  expect(options.map((o) => o.place.id)).toEqual(['gem']);
});

it('本城笔记可调整同等条件餐厅的顺序，不能覆盖忌口',()=>{
  const {trip,meal,anchor}=sample();
  trip.draft.destination='杭州';
  trip.draft.travelResearch=[{city:'杭州',place:'',topic:'food',kind:'评论',stance:'推荐',excerpt:'推荐小河虾餐厅，好吃',url:'https://www.xiaohongshu.com/explore/123456789012'}];
  const choices=()=>rankRestaurants({pois:[poi('a','湖滨餐厅'),poi('b','小河虾餐厅')]},anchor,undefined,meal,trip.draft,80);
  expect(choices()[0].place.name).toBe('小河虾餐厅');
  trip.draft.diet='虾过敏';
  expect(choices().map(o=>o.place.name)).toEqual(['湖滨餐厅']);
});

it('restores unselected restaurant results and pins an adopted restaurant when refreshing',()=>{
  const {trip,date,data}=sample();
  const reload=(t:typeof trip)=>parseSavedTrip(JSON.parse(JSON.stringify(t)));
  const saved=reload(saveDiningOptions(trip,trip,date,0,data));
  expect(mealChoices(saved,date,saved.plan.days[0].items[0])?.options).toHaveLength(2);
  const selected=selectDining(saved,date,0,data,'b').trip;
  expect(()=>saveDiningOptions(selected,saved,date,0,data)).toThrow('用餐安排已变化');
  const item=selected.plan.days[0].items[0];
  const refreshed=reload(saveDiningOptions(selected,selected,date,0,{...data,location:item.location,options:data.options.filter(o=>o.place.id!=='b')}));
  expect(mealChoices(refreshed,date,item)?.options.map(o=>o.place.id)).toEqual(['b','a']);
  expect(mealChoices(refreshed,date,item)?.selectedId).toBe('b');
  expect(refreshed.plan.budget).toEqual(selected.plan.budget);
});

it('uses a confirmed station in the departure city and a landmark outside a temple',async()=>{
  for(const [name,location,city] of [['杭州东站','杭州东站候车区','成都'],['灵隐寺','灵隐寺外沿街小店','杭州']]){
    const {trip,date,meal}=sample();
    trip.plan.days[0].city=city;
    meal.location=location;
    const anchor=observedPlaces({pois:[poi('base',name)]})[0];
    trip.placeLookups={[name]:{checkedAt:new Date().toISOString(),candidates:[anchor],selectedId:anchor.id,selection:'manual'}};
    const session=new ApiSession('places','附近餐厅','balanced');
    const call=vi.spyOn(session,'request').mockResolvedValue({pois:[poi('a','本帮小馆')]});
    expect((await findDining(trip,date,0,session,new AbortController().signal)).anchor).toBe(name);
    expect(call.mock.calls[0][0]).toBe('amap_nearby');
  }
});

it('rejects a legacy search from the wrong district without hiding explicit selections',()=>{
  const {trip,meal,date,data}=sample();
  meal.location='老街—广场周边';
  const legacy={...data,location:meal.location};
  trip.dining={[diningKey(date,meal)]:legacy};
  expect(mealChoices(trip,date,meal)).toBeUndefined();
  legacy.location=meal.location='湖滨—公园周边';
  expect(mealChoices(trip,date,meal)).toBe(legacy);
  expect(mealChoices(selectDining(trip,date,0,legacy,'a').trip,date,{...meal,location:legacy.options.find(o=>o.place.id==='a')!.place.name})?.selectedId).toBe('a');
});

it('removes an earlier top pick and its branches even after model reordering',()=>{
  const {trip,meal,date,data}=sample();
  const later=trip.plan.days[0].items[1];
  trip.dining={[diningKey(date,meal)]:data};
  const top=data.options[0];
  const branch={...top,place:{...top.place,id:'branch',name:top.place.name.split('(')[0]+'（南门店）'}};
  const fresh={...top,place:{...top.place,id:'fresh',name:'新街饭馆'}};
  const candidates={...data,options:[branch,...data.options,fresh]};
  expect(distinctDining(trip,date,later,candidates)?.options.map(o=>o.place.id)).toEqual(['fresh']);
  expect(distinctDining(trip,date,later,{...data,options:[branch,top]})).toBeUndefined();
  expect(distinctDining(trip,date,later,{...data,selectedId:top.place.id})?.selectedId).toBe(top.place.id);
});

const foodSettings={searchEnabled:true,hasKey:false,baseUrl:''} as Settings;
it('grounds local dishes in city evidence and drops invented, negative and restricted picks',()=>{
  const {trip}=sample();
  trip.draft.diet='虾过敏';
  const rows=[{text:'杭州：东坡肉、龙井虾仁，不推荐西湖醋鱼。',source:'攻略'}];
  const names=['东坡肉','龙井虾仁','西湖醋鱼','虚构菜'];
  expect(groundedFood(rows,names.map(name=>({name,index:0,slot:'正餐'})),trip.draft)
    .map(p=>p.name)).toEqual(['东坡肉']);
});

it('uses one city search across meals, varies keywords and isolates cities and meal slots',async()=>{
  const {trip}=sample();
  trip.draft.destination='杭州';
  trip.draft.waypoints=['西安'];
  const session=new ApiSession('places','美食','balanced');
  vi.spyOn(session,'availableServices').mockReturnValue(20);
  const request=vi.spyOn(session,'request').mockResolvedValue({results:[
    {title:'杭州',url:'https://example.org/hz',snippet:'早餐：小笼包、米粥。招牌：东坡肉、片儿面'},
    {title:'西安',url:'https://example.org/xa',snippet:'当地推荐：肉夹馍、油泼面'},
  ]});
  const research=localFoodResearch(trip.draft,foodSettings,session,new AbortController().signal,()=>{});
  expect((await research('杭州市','08:00',3))[0].name).toBe('小笼包');
  expect((await research('杭州','12:00',2))[0].name).toBe('东坡肉');
  expect((await research('杭州','18:00',1))[0].name).toBe('片儿面');
  expect(request).toHaveBeenCalledTimes(1);
  expect((await research('西安','12:00',1)).map(p=>p.name)).toEqual(['肉夹馍','油泼面']);
  expect(await research('北京','12:00',1)).toEqual([]);
  expect(request).toHaveBeenCalledTimes(2);
});

it('actively recalls and boosts a real nearby match and persists provenance',async()=>{
  const {trip,anchor,date}=sample();
  trip.plan.days[0].city=trip.draft.destination='杭州';
  trip.placeLookups={湖滨:{checkedAt:new Date().toISOString(),candidates:[anchor],selectedId:anchor.id,selection:'manual'}};
  const session=new ApiSession('places','美食','balanced');
  vi.spyOn(session,'availableServices').mockReturnValue(20);
  const request=vi.spyOn(session,'request').mockImplementation(async(op,payload)=>{
    if(op==='search')return {results:[{title:'杭州菜',snippet:'推荐：东坡肉、虾爆面',url:'https://example.org/hz'}]};
    return {pois:[(payload as {keywords:string}).keywords==='东坡肉'?poi('local','湖滨人家'):{...poi('base-shop','湖滨饭馆'),tag:'炒时蔬'}]};
  });
  const result=await prepareDining(trip,session,new AbortController().signal,()=>{},foodSettings);
  const saved=parseSavedTrip(JSON.parse(JSON.stringify(result)));
  const options=mealChoices(saved,date,saved.plan.days[0].items[0])!.options;
  expect(request.mock.calls.filter(c=>c[0]==='search')).toHaveLength(1);
  expect(options[0].place.id).toBe('local');
  expect(options[0].localFood).toEqual({name:'东坡肉',source:'https://example.org/hz'});
  expect(options[1].localFood).toBeUndefined();
});

it('keeps basic dining when web research fails or there is no spare allowance',async()=>{
  const {trip,anchor,date}=sample();
  trip.plan.days[0].city=trip.draft.destination='杭州';
  trip.placeLookups={湖滨:{checkedAt:new Date().toISOString(),candidates:[anchor],selectedId:anchor.id,selection:'manual'}};
  const session=new ApiSession('places','美食','balanced');
  const capacity=vi.spyOn(session,'availableServices').mockReturnValue(20);
  const request=vi.spyOn(session,'request').mockImplementation(async op=>{
    if(op==='search') throw Error('offline');
    return {pois:[poi('a','湖滨人家')]};
  });
  const run=()=>prepareDining(trip,session,new AbortController().signal,()=>{},foodSettings);
  for(const n of [20,2]) {
    capacity.mockReturnValue(n);
    const result=await run();
    expect(mealChoices(result,date,result.plan.days[0].items[0])!.options[0].place.id).toBe('a');
  }
  expect(request.mock.calls.filter(c=>c[0]==='search')).toHaveLength(1);
});

it('reads numbered note excerpts without using shop names, hashtags or desserts as main meals',async()=>{
  const {trip}=sample();
  trip.draft.destination='成都';
  trip.draft.travelResearch=[{city:'成都',topic:'food',stance:'中性',place:'',kind:'正文',url:'https://www.xiaohongshu.com/explore/abcdefgh1234',
    excerpt:'成都美食 1 招牌蹄花(总店) 2 钟水饺 3 红糖糍粑 4 蛋烘糕 #成都火锅'}];
  const session=new ApiSession('places','美食','balanced');
  const research=localFoodResearch(trip.draft,{...foodSettings,searchEnabled:false},session,new AbortController().signal,()=>{});
  expect((await research('成都','11:00',2)).map(p=>p.name)).toEqual(['钟水饺']);
  expect(await research('成都','18:00',1)).toEqual([]);
  expect(session.run.calls).toHaveLength(0);
});

it('uses a single grounded Pi submission for an unlisted city and rejects made-up dishes',async()=>{
  const {trip}=sample();
  trip.draft.destination='永安';
  const session=new ApiSession('places','美食','balanced');
  vi.spyOn(session,'availableServices').mockReturnValue(20);
  vi.spyOn(session,'researchModels').mockReturnValue(3);
  vi.spyOn(session,'request').mockResolvedValue({results:[
    {title:'永安风味',url:'https://example.org/ya',summary:'早上常吃粿条。晚上尝尝烫嘴豆腐。'}]});
  const loop=vi.spyOn(harness,'runPiToolLoop').mockImplementation(async opts=>{
    await opts.tools[0].execute('call',{dishes:[
      {name:'不存在的菜',index:0,slot:'早餐'},{name:'粿条',index:0,slot:'早餐'},{name:'烫嘴豆腐',index:0,slot:'正餐'}]});
    return {events:[],messages:[],rounds:1,calls:1,errorMessage:undefined};
  });
  try {
    const research=localFoodResearch(trip.draft,{...foodSettings,hasKey:true},session,new AbortController().signal,()=>{});
    expect((await research('永安','08:00',2)).map(p=>p.name)).toEqual(['粿条']);
    expect((await research('永安','18:00',1)).map(p=>p.name)).toEqual(['烫嘴豆腐']);
    expect(loop).toHaveBeenCalledTimes(1);
  } finally {loop.mockRestore();}
});


it('短午餐不推荐整桌火锅或过远餐厅，支持公园周边街巷定位',async()=>{
  const {trip,meal,anchor,date}=sample();
  const quick={...meal,end:'12:40',location:'湖滨周边街巷'};
  trip.plan.days[0].items=[quick];
  const options=rankRestaurants({pois:[poi('a','热辣火锅'),poi('b','本地小馆')]},anchor,undefined,quick,trip.draft,80);
  expect(options.map(o=>o.place.id)).toEqual(['b']);
  const request=vi.fn(async(op:string)=>({pois:op==='amap_poi'?[poi('base','湖滨')]:[poi('b','本地小馆')]}));
  const result=await findDining(trip,date,0,{request,availableServices:()=>6,observationTime:()=>undefined} as unknown as ApiSession,new AbortController().signal);
  expect(result.anchor).toBe('湖滨');
});

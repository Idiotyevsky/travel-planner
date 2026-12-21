import {boardClues,cityClues,combineClues,researchContext,reservationLeads} from './trip-research';
import {rankDiscoveredHotels} from './research';
import type {Source} from './types';
import {describe,it,expect,vi,beforeEach} from 'vitest';
import {applyDiscoveryToDraft,generateCityDiscovery,selectedResearch,fetchSpotDetail} from './city-discovery-agent';
import {recordFinding,relatedNotes,similarText,travelSignal} from './note-strategy';
import {planningInput} from './travel-preferences';
import {generateTripSkeleton} from './skeleton-planner';
import {emptyDraft,draftSchema,type Settings} from './types';
import {createNoteTools,type NoteEvidence} from './xhs-research';

const {request,page}=vi.hoisted(()=>({request:vi.fn(),page:vi.fn()}));
vi.mock('../platform/bridge',()=>({desktop:true,request,bridge:page}));
const settings={model:'deepseek-chat',provider:'deepseek',hasKey:true,hasAmapKey:true,searchEnabled:false} as Settings;
const draft={...emptyDraft(),destination:'泉州',origin:'南京',startDate:'2027-01-10',endDate:'2027-01-12'};
const names=['西街','开元寺','古城','洛阳桥','清源山','西湖公园','金鱼巷','文庙'];
const card=(n:number)=>({title:'旅行体验'+n,url:'https://www.xiaohongshu.com/explore/'+String(n).padStart(16,'0')+'?xsec_token=local'});
const text=(i:number)=>['不推荐西街，周末人挤人。','开元寺值得早上去，建议预留两小时。','开元寺很美，适合与附近老街顺路游览。','洛阳桥适合步行慢游。'][i%4]+' 第'+i+'次亲历';
const response=(name:string,args:unknown[])=>({choices:[{finish_reason:'tool_calls',message:{content:null,tool_calls:args.map((arg,i)=>({id:name+i,type:'function',function:{name,arguments:JSON.stringify(arg)}}))}}]});
function finish(findings:unknown[]=[]){
  return response('finish_city_research',[{places:names,findings}]);
}
const shortlist=()=>response('select_places',[{headline:'泉州古城慢慢逛',intro:'适合喜欢历史人文的旅行者。',picks:names.map((_,i)=>({id:'C'+(i+1),group:'special',reason:'适合在古城散步'}))}]);
const details=()=>response('describe_places',[{spots:names.map((_,i)=>({id:'C'+(i+1),duration:'2小时',take:'沿街散步，慢慢游览。'}))}]);
beforeEach(()=>{page.mockReset();request.mockReset();});
function simulate(accountBlocked=false){
  let modelCalls=0,queries=0;
  page.mockImplementation(async(_cmd,{action,keyword})=>{
    if(action==='discover'){
      const first=queries++*2;
      return {status:'discovered',items:[card(first),card(first+1)]};
    }
    return {status:'read',body:text(Number(new URL(keyword).pathname.split('/').pop())),comments:['注意避开高峰']};
  });
  request.mockImplementation(async(op)=>{
    if(op==='amap_poi')return {pois:names.map(name=>({name}))};
    if(op!=='chat')throw Error('unexpected '+op);
    const i=modelCalls++;
    if(accountBlocked&&i>=2)throw Error('{"status":402,"error":"账户余额不足"}');
    if(i===0)return response('xhs_search',[{query:'古城路线',also:['周边小众']}]);
    if(i===1)return response('xhs_read',[{id:'N1',others:['N2','N3','N4']}]);
    if(i===2)return response('xhs_comments',[{id:'N1'}]);
    if(i===3)return response('search_places',[{query:'开元寺'}]);
    if(i===4)return response('xhs_search',[{query:'西街周末人流'}]);
    if(i===5)return response('xhs_read',[{id:'N5',others:['N6']}]);
    if(i===7)return shortlist();
    if(i===8)return details();
    return finish([0,1,2,3].map(k=>({id:'N'+(k+1),place:['西街','开元寺','开元寺','洛阳桥'][k],quote:text(k),stance:k===0?'劝退':'推荐'})));
  });
  return ()=>modelCalls;
}
describe('城市调研策略',()=>{
  it('城市与任务分开取用，官方查询只带景点名，住宿线索只影响真实候选',()=>{
    const samples=(city:string)=>cityClues(city,[{id:'N1',url:'https://www.xiaohongshu.com/explore/123456789012',
      body:city+'推荐春光酒店。推荐万家面馆，好吃。',comments:['周末要提前预约。'],title:'样本'}]);
    const clues=combineClues([samples('泉州'),samples('杭州')]);
    const data={...draft,travelResearch:clues,spotResearch:[{name:'木偶戏',city:'泉州',advice:'提前预约',duration:'1小时',sourceCount:1}]};
    expect(planningInput(data)).not.toContain('杭州推荐');
    expect(planningInput(data)).not.toContain('xiaohongshu.com');
    expect(planningInput(data)).toContain('万家面馆');
    expect(planningInput(data,'route')).not.toContain('万家面馆');
    expect(reservationLeads(data,'泉州')).toEqual(['木偶戏']);
    const hotels=['普通酒店','春光酒店'].map((title,i)=>({title,url:'https://hotels.ctrip.com/hotels/'+(55555+i)+'.html'} as Source));
    expect(rankDiscoveredHotels(hotels,{community:clues.filter(r=>r.topic==='stay')})[0]).toBe(hotels[1]);
    expect(draftSchema.safeParse({...data,travelResearch:[{...clues[0],url:clues[0].url+'?xsec_token=secret'}]}).success).toBe(false);
  });
  it('正文多次提及同一景点时，优先读出行建议，避开兑换码',()=>{
    const note:NoteEvidence={id:'N1',title:'交通',url:'a',comments:[],body:'熊猫基地兑换码领取。熊猫基地地址在北郊。熊猫基地建议早上去，周末容易排队。'};
    expect(relatedNotes('熊猫基地',['N1'],[note])[0].excerpt).toBe('熊猫基地建议早上去，周末容易排队。');
  });
  it('景点摘录不携带上一处景点的建议',()=>{
    const note:NoteEvidence={id:'N1',title:'顺路',url:'a',comments:[],body:'洛阳桥值得一看，建议留足时间。清净寺和关岳庙可以顺路逛。'};
    expect(relatedNotes('清净寺',['N1'],[note])[0].excerpt).toBe('清净寺和关岳庙可以顺路逛。');
    recordFinding(note,'关岳庙',note.body,'中性');
    expect(relatedNotes('关岳庙',['N1'],[note])[0].excerpt).toBe('清净寺和关岳庙可以顺路逛。');
  });
  it('真实遇到的三日初稿只到第二天时拒收，并要求按日期补齐',async()=>{
    const submit=(dates:string[])=>response('submit_trip_skeleton',[{
      title:'泉州慢游',summary:'三天时间走过泉州古城的大街小巷。',stayArea:'古城',stayReason:'交通方便',
      budgetSplit:[{category:'交通',estimate:400,note:'预计'}],
      days:dates.map((date,i)=>({date,city:'泉州',theme:'古城漫步',activities:[{name:i===1&&dates.length===2?'清净寺(':'古城漫步',period:i===0?'下午':'上午',kind:'游览',minutes:60,transfer:15,intensity:'轻'}]}))
    }]);
    const dates=[draft.startDate,'2027-01-11',draft.endDate];
    request.mockResolvedValueOnce(submit(dates.slice(0,2))).mockResolvedValueOnce(submit(dates));
    const trip=await generateTripSkeleton(draft,settings,new AbortController().signal);
    expect(trip.days.map(d=>d.date)).toEqual(dates);
    expect(JSON.stringify(request.mock.calls[1])).toContain('初稿日期缺失');
  });
  it('末日午前返程排在午后取行李之后时，要求模型在原轮次内修正',async()=>{
    const submit=(returnTrip:string)=>response('submit_trip_skeleton',[{
      title:'泉州慢游',summary:'三天时间走过泉州古城的大街小巷。',stayArea:'古城',stayReason:'交通方便',
      budgetSplit:[{category:'交通',estimate:400,note:'预计'}],days:[{date:draft.endDate,city:'泉州',theme:'古城漫步',
        activities:[{name:'上午逛老城，午后回酒店取行李',period:'上午',kind:'游览',minutes:60,transfer:15,intensity:'轻'},
          {name:returnTrip,period:returnTrip.startsWith('午前')?'上午':'傍晚',kind:'接驳',minutes:60,transfer:0,intensity:'轻'}]}]
    }]);
    request.mockResolvedValueOnce(submit('午前高铁返程')).mockResolvedValueOnce(submit('傍晚高铁返程'));
    const trip=await generateTripSkeleton({...draft,startDate:draft.endDate},settings,new AbortController().signal);
    expect(trip.days[0].highlights[1]).toContain('傍晚高铁返程');
    expect(request).toHaveBeenCalledTimes(2);
  });
  it('等待人工验证的时间不消耗 Pi 和调研预算，继续时不重跑之前的模型调用',async()=>{
    vi.useFakeTimers({toFake:['Date','setTimeout','clearTimeout']});
    try{
      page.mockResolvedValueOnce({status:'takeover',handoff:'xhs-discover-12'})
        .mockResolvedValueOnce({status:'discovered',items:[card(0)]})
        .mockResolvedValueOnce({status:'read',body:text(0)});
      request.mockResolvedValueOnce(response('xhs_search',[{query:'古城'}]))
        .mockResolvedValueOnce(response('xhs_read',[{id:'N1'}]))
        .mockResolvedValueOnce(finish()).mockResolvedValueOnce(shortlist()).mockResolvedValueOnce(details());
      const board=await generateCityDiscovery(draft,settings,new AbortController().signal,'泉州',undefined,'quick',undefined,undefined,
        async req=>{
          expect(req.title).toContain('古城');
          vi.advanceTimersByTime(240000);
          expect(req.signal.aborted).toBe(false);
          return 'continue';
        });
      expect(page.mock.calls[1][1]).toMatchObject({action:'discover',keyword:'泉州 古城',handoff:'xhs-discover-12'});
      expect(request).toHaveBeenCalledTimes(5);
      expect(JSON.stringify(request.mock.calls)).not.toContain('xhs-discover');
      expect(board.recallSummary).toMatchObject({searches:1,xhsCount:1});
    }finally{vi.useRealTimers()}
  });
  it('用真实 Pi 工具循环消费模拟页面，分轮追查并将观点带入行程',async()=>{
    const count=simulate();
    const board=await generateCityDiscovery(draft,settings,new AbortController().signal,'泉州',undefined,'standard');
    expect(count()).toBe(9);
    expect(board.recallSummary).toMatchObject({searches:3,xhsCount:6,findings:4});
    expect(JSON.stringify(request.mock.calls)).not.toContain('xsec_token');
    expect(request.mock.calls[0][0]).toBe('chat');
    expect(request.mock.calls.filter(([op])=>op==='amap_poi')).toHaveLength(1);
    expect(JSON.stringify(request.mock.calls[0][1].tools)).not.toContain('finish_research');
    expect(board.spots[0].name).toBe('西街');
    expect(board.spots[0].sources?.[0].stance).toBe('劝退');
    expect(board.stayAreas).toEqual([]);
    const spotResearch=selectedResearch(board,['开元寺'],['西街']);
    const travelResearch=boardClues(board,['开元寺'],[],['西街']);
    const trip=draftSchema.parse(JSON.parse(JSON.stringify(applyDiscoveryToDraft(draft,{mustNames:['开元寺'],dropNames:['西街'],spotResearch,travelResearch}))));
    expect(trip.travelResearch?.some(r=>r.place==='开元寺')).toBe(true);
    expect(JSON.stringify(trip.travelResearch)).not.toContain('西街');
    expect(JSON.stringify(trip.travelResearch)).not.toContain('xsec_token');
    expect(researchContext(trip,'advisor')).toContain('洛阳桥');
    expect(researchContext(trip,'route')).not.toContain('alternative');
    expect(draftSchema.parse(trip).spotResearch).toHaveLength(1);
    expect(planningInput(trip)).toContain('预留两小时');
    expect(planningInput(trip)).not.toContain('周末人挤人');
    expect(trip.notes).not.toContain('预留两小时');
  });
  it('账户不可用时不重复调用模型，保留已有正文和已选必去',async()=>{
    const count=simulate(true);
    const board=await generateCityDiscovery({...draft,mustVisit:'西街'},settings,new AbortController().signal);
    expect(count()).toBe(3);
    expect(board.recallSummary).toMatchObject({xhsCount:4,studyReason:'模型账户或额度不可用'});
    expect(board.spots[0]).toMatchObject({name:'西街',defaultPick:'must'});
    expect(board.spots[0].sources?.[0].stance).toBe('劝退');
    const detail=await fetchSpotDetail('泉州',board.spots[0],{...settings,hasAmapKey:false},new AbortController().signal,
      {skipModel:board.recallSummary?.modelUnavailable});
    expect(detail.communityWarnings[0]).toContain('不推荐西街');
    expect(detail.communityPraise.join('')).not.toContain('不推荐');
    expect(count()).toBe(3);
  });
  it('正文被选中时保留直接点名的反面评论，问句和邻近景点不计票',()=>{
    const note:NoteEvidence={id:'N1',title:'古城',url:'a',body:'很推荐西街。开元寺值得去吗？',
      comments:['西街不值得去吗？','西街旁边的咖啡店不推荐','不推荐西街附近的店','不推荐西街，人太多了。']};
    recordFinding(note,'西街','很推荐西街','推荐');
    const sources=relatedNotes('西街',['N1'],[note]);
    expect(sources).toHaveLength(2);
    expect(sources[1]).toMatchObject({stance:'劝退',kind:'评论',excerpt:'不推荐西街，人太多了。'});
    expect(travelSignal(sources)).toMatchObject({label:'评价不一',weight:0});
    expect(relatedNotes('开元寺',['N1'],[note])[0].stance).toBe('中性');
    recordFinding(note,'开元寺','开元寺值得去','推荐');
    expect(relatedNotes('开元寺',['N1'],[note])[0].stance).toBe('中性');
  });
  it('同文不重复加权，劝退与推荐不能互相掩盖，虚构引文不能入库',()=>{
    const a:NoteEvidence={id:'N1',body:'不推荐西街，周末人太多。',title:'负面反馈',url:'a',comments:['西街适合清晨散步。']};
    recordFinding(a,'西街','推荐西街','推荐');
    recordFinding(a,'西街','西街适合清晨散步','推荐');
    recordFinding(a,'西街','西街特别好逛','推荐');
    expect(a.findings).toHaveLength(2);
    expect(a.findings?.[0].quote).toContain('不推荐西街');
    expect(a.findings?.[1].kind).toBe('评论');
    expect(travelSignal(relatedNotes('西街',[],[a]))).toMatchObject({positive:1,negative:1,label:'评价不一',weight:0});
    expect(similarText('泉州 推荐 西街','泉州推荐西街')).toBe(true);
  });
});

describe('调研和决策隔离',()=>{
  it('动态清单按城市逐名补查、拒绝酒店假命中、保留排序遗漏的商圈',async()=>{
    const queries:string[]=[];
    request.mockImplementation(async(op,p)=>{
      if(op==='amap_poi'){
        queries.push(p.keywords);
        const name=p.keywords==='东街'?'东街步行街':p.keywords==='水岸'?'水岸酒店':p.keywords;
        return {pois:[{name,location:'118,24',type:'购物服务;特色商业街'}]};
      }
      const tool=p.tool_choice?.function.name;
      if(tool==='survey_city')return response(tool,[{landmarks:[{name:'东街',kind:'urban',cluster:'中心区'},{name:'水岸',kind:'life'}]}]);
      if(tool==='review_coverage')return response(tool,[{landmarks:[{name:'西坊',kind:'urban',cluster:'中心区'}]}]);
      if(tool==='select_places')return response(tool,[{picks:[{id:'C1',reason:'建筑特色鲜明',group:'culture'}]}]);
      if(tool==='describe_places')return details();
      if(p.messages.filter((m:any)=>m.role==='tool').length===1)return response('search_places',[{query:'古塔 石桥'}]);
      return response('finish_city_research',[{}]);
    });
    const board=await generateCityDiscovery({...draft,destination:'样本城'},settings,new AbortController().signal);
    expect(queries).toEqual(['古塔','石桥','东街','水岸','西坊']);
    expect(board.spots.filter(s=>!s.reserve).map(s=>s.name)).toEqual(['古塔','东街步行街','西坊']);
    expect(board.spots.filter(s=>s.cluster==='中心区')).toHaveLength(2);
  });
  it('选点输出截断后只重试选点，详情持续失败也保留有效决策',async()=>{
    let attempts=0;
    request.mockImplementation(async(op,p)=>{
      if(op==='amap_poi')return {pois:[{name:'人民公园-相亲角',location:'118,24'},{name:'文殊院'}]};
      if(p.tools.some((t:any)=>t.function.name==='finish_city_research'))
        return p.messages.some((m:any)=>m.role==='tool')?finish():response('search_places',[{query:'公园'}]);
      if(p.tools[0].function.name==='select_places'){
        if(++attempts===1)return {choices:[{finish_reason:'length',message:{content:'未完成'}}]};
        return response('select_places',[{picks:[{id:'C3',reason:'可以在公园内散步休息'},null]}]);
      }
      return response('describe_places',[{spots:[{id:'C3',take:'公园散步',duration:42}]}]);
    });
    const board=await generateCityDiscovery({...draft,destination:'成都'},settings,new AbortController().signal);
    expect(board.spots.filter(s=>!s.reserve).map(s=>s.name)).toEqual(['人民公园']);
    expect(board.spots[0].coordinates).toBeUndefined();
    expect(board.spots[0].fit).toContain('公园');
    expect(board.recallSummary?.diagnostics?.join(' ')).toContain('输出被截断');
    expect(request.mock.calls.filter(([op])=>op==='amap_poi')).toHaveLength(1);
    expect(attempts).toBe(2);
  });
  it('模型两次没有交付，明确标识本地初筛并限制可见条数',async()=>{
    request.mockImplementation(async(op,p)=>{
      if(op==='amap_poi')return {pois:Array.from({length:80},(_,i)=>({name:'古城地点'+i}))};
      if(p.tools.length===1)return response('select_places',[{picks:[{id:'未知',reason:'不支持的地点'}]}]);
      return p.messages.some((m:any)=>m.role==='tool')?finish():response('search_places',[{query:'古城'}]);
    });
    const board=await generateCityDiscovery(draft,settings,new AbortController().signal);
    expect(board.recallSummary?.localOnly).toBe(true);
    expect(board.spots.length).toBe(80);
    expect(board.spots.filter(s=>!s.reserve).length).toBeLessThanOrEqual(16);
  });
  it('成都 187 个候选、10 篇笔记和 1 篇网页。调研耗尽后单独选点，修复时只提交异常行',async()=>{
    let rounds=0,pois=0,reads=0,cards=0;
    const phases:string[]=[];
    const messages:string[]=[];
    page.mockImplementation(async(_cmd,{action})=>{
      if(action==='discover')return {status:'discovered',items:Array.from({length:6},()=>card(++cards))};
      if(++reads>10)return {status:'takeover'};
      return {status:'read',body:'武侯祠值得去，'+String.fromCharCode(20500+reads).repeat(20)};
    });
    request.mockImplementation(async(op,p)=>{
      if(op==='amap_poi')return {pois:Array.from({length:Math.min(20,187-pois)},()=>({
        name:['成都大熊猫繁育研究基地','成都大熊猫繁育研究基地-熊猫塔','武侯祠'][pois++]||'测试景点'+pois}))};
      if(op==='search')return {results:[{title:'成都',url:'https://example.org/guide'}]};
      if(op==='read_page')return {content:'武侯祠适合与锦里一起游览。'};
      if(p.tools.length===1&&p.tools[0].function.name!=='finish_city_research'){
        const tool=p.tools[0].function.name;
        phases.push(tool);messages.push(JSON.stringify(p.messages));
        if(tool==='select_places')return response(tool,[{picks:[{id:'C3',reason:'考虑历史兴趣'},{id:'C1',reason:'适合半天游览'},{id:'C999',reason:'无效编号'}]}]);
        return response(tool,[{spots:phases.length===2?[{id:'C3',duration:'2小时',take:'从三国历史看成都'},{id:'C1',duration:'长'.repeat(31),take:'大熊猫保育'}]:[{id:'C1',duration:'半天',take:'观察大熊猫活动'}]}]);
      }
      rounds++;
      const call=response('search_places',[{query:'成都景点'+rounds}]);
      const add=(name:string,args:unknown)=>call.choices[0].message.tool_calls.push(...response(name,[args]).choices[0].message.tool_calls);
      if(rounds===1){add('xhs_search',{query:'成都古迹',also:['成都街巷']});add('search_web',{query:'成都旅行'})}
      if(rounds===2)add('read_web',{id:'W1'});
      if(rounds===3||rounds===4){const i=rounds===3?1:6;add('xhs_read',{id:'N'+i,others:[1,2,3,4].map(x=>'N'+(i+x))})}
      if(rounds===8)add('xhs_read',{id:'N11'});
      return call;
    });
    const board=await generateCityDiscovery({...draft,destination:'成都'},{...settings,searchEnabled:true},new AbortController().signal);
    expect(rounds).toBe(12);
    expect(board.recallSummary).toMatchObject({amapCount:187,xhsCount:10,pagesRead:1,xhsNeedsLogin:true,localOnly:false});
    expect(phases).toEqual(['select_places','describe_places','describe_places']);
    expect(messages[0]).toContain('武侯祠值得去');
    expect(messages[0]).not.toContain('熊猫塔');
    expect(messages[0]).not.toContain('xsec_token');
    expect(messages[2]).not.toContain('武侯祠');
    expect(board.spots.filter(s=>!s.reserve).map(s=>[s.name,s.duration])).toEqual([['武侯祠','2小时'],['成都大熊猫繁育研究基地','半天']]);
    expect(board.spots).toHaveLength(187);
  });
});

describe('分批阅读与提前收尾',()=>{
  const readBatch=()=>response('xhs_read',[{id:'N1',others:['N2','N3','N4','N5']}]);
  function pages(){
    page.mockImplementation(async(_cmd,{action,keyword})=>{
      if(action==='discover')return {status:'discovered',items:[0,1,2,3,4].map(card)};
      return {status:'read',body:text(Number(new URL(keyword).pathname.split('/').pop()))};
    });
    request.mockResolvedValueOnce(response('xhs_search',[{query:'泉州 古城',also:['泉州古城','周末出游']}]))
      .mockResolvedValueOnce(readBatch());
  }
  it('去掉重复检索和正文，同一轮未读到的笔记不计成功',async()=>{
    pages();
    page.mockResolvedValueOnce({status:'discovered',items:[0,1,2,3,4].map(card)})
      .mockResolvedValueOnce({status:'empty'}).mockResolvedValueOnce({status:'timeout'})
      .mockResolvedValueOnce({status:'read',body:text(2)});
    const {tools,result}=createNoteTools('泉州',settings,new AbortController().signal,'quick');
    await tools[0].execute('',{query:'泉州 古城',also:['泉州古城','周末出游']});
    await tools[1].execute('',{id:'N1',others:['N2','N3','N4','N5']});
    expect(result).toMatchObject({attempted:5,searched:2,unavailable:false});
    expect(result.notes.map(n=>n.id)).toEqual(['N2','N4','N5']);
  });
  it('第三篇遇验证后立即停止，不再请求模型或跳过验证继续阅读',async()=>{
    pages();
    page.mockResolvedValueOnce({status:'discovered',items:[0,1,2,3,4].map(card)})
      .mockResolvedValueOnce({status:'empty'}).mockResolvedValueOnce({status:'read',body:text(0)})
      .mockResolvedValueOnce({status:'read',body:text(1)}).mockResolvedValueOnce({status:'takeover'});
    const {tools,result}=createNoteTools('泉州',settings,new AbortController().signal,'standard');
    await tools[0].execute('',{query:'泉州 古城',also:['周末出游']});
    const stop=await tools[1].execute('',{id:'N1',others:['N2','N3','N4','N5']});
    expect(stop.terminate).toBe(false);
    expect(result).toMatchObject({attempted:3,needsLogin:true});
    expect(result.notes).toHaveLength(2);
    expect(request).not.toHaveBeenCalled();
    expect(page).toHaveBeenCalledTimes(5);
  });
  it('手动收尾后继续精选，保留已读资料，取消任务则完全退出',async()=>{
    pages();
    const skip=new AbortController();
    request.mockResolvedValueOnce(finish()).mockResolvedValueOnce(shortlist()).mockResolvedValueOnce(details());
    const board=await generateCityDiscovery(draft,{...settings,hasAmapKey:false},new AbortController().signal,'泉州',
      msg=>{if(msg.includes('已读 2 篇'))skip.abort()},'standard',skip.signal);
    expect(board.recallSummary?.studyReason).toContain('收尾');
    expect(board.recallSummary?.xhsCount).toBe(2);
    expect(board.stayAreas).toHaveLength(0);
    const cancel=new AbortController();
    cancel.abort();
    await expect(generateCityDiscovery(draft,{...settings,hasAmapKey:false},cancel.signal)).rejects.toMatchObject({name:'AbortError'});
  });
});

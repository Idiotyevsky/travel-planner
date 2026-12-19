import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  selectedResearch,applyDiscoveryToDraft,mergeDiscoveryPool,retainDiscoveryChoices,
  cleanSpotName,
  suggestStayAreas,
  generateCityDiscovery,
  locateDiscoveryPlaces,
  type StayAreaOption,
} from './city-discovery-agent';
import type { Settings, TripDraft } from './types';

const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('../platform/bridge', () => ({ request, desktop:false }));

const settings: Settings = {
  provider: 'deepseek',
  model: 'deepseek-flash',
  searchEnabled: true,
  hasKey: true,
  hasAmapKey: true,
};

const draft: TripDraft = {
  origin: '上海',
  destination: '苏州',
  waypoints: [],
  startDate: '2026-05-01',
  endDate: '2026-05-02',
  startTime: '08:30',
  endTime: '20:30',
  budget: 2500,
  budgetType: 'total',
  includeTransport: true,
  travelers: 2,
  companions: '两人同行',
  pace: 'relaxed',
  interests: ['历史人文', '当地美食'],
  transport: '高铁优先',
  hotel: '舒适型',
  diet: '',
  mustVisit: '拙政园、平江路',
  notes: '不吃太辣',
  description: '',
};

const reply=(name:string,args:unknown)=>({choices:[{finish_reason:'tool_calls',message:{content:null,tool_calls:[{id:'call',type:'function',function:{name,arguments:JSON.stringify(args)}}]}}]});
beforeEach(() => {
  request.mockReset();
});

describe('景点推荐与落脚片区决策 (city-discovery-agent)', () => {
  it('生成推荐，忽略模型擅自提交的住宿，保留漏掉的手填必去', async () => {
    const sampleSpots = Array.from({ length: 10 }, (_, idx) => ({
      id: `s-${idx + 1}`,
      name: idx === 0 ? '拙政园' : idx === 1 ? '拙政园' : `景点${idx + 1}`,
      category: (['classic', 'hidden', 'food', 'stroll'] as const)[idx % 4],
      area: idx < 5 ? '平江/观前老城' : '十全街/南门片区',
      duration: '1.5小时',
      honestTake: '真实值得慢慢逛的古城经典。',
      pitfallTip: '上午 9 点后团队多，建议开园即入。',
      group:'special',fit:'喜欢建筑值得专程去',
      defaultPick: idx < 3 ? 'must' : 'maybe',
    }));

    request.mockResolvedValueOnce({
      choices: [{
        finish_reason: 'tool_calls',
        message: {
          content: null,
          tool_calls: [{
            id: 'call_disc',
            type: 'function',
            function: {
              name: 'submit_city_discovery',
              arguments: JSON.stringify({
                city: '苏州',
                headline: '姑苏古城与慢街风味精选',
                intro: '核心园林集中在东北老城，南门十全街一带更适合夜晚慢逛与安静入眠。',
                spots: sampleSpots,
                stayAreas: [
                  {
                    id: 'area-1',
                    name: '平江/观前老城北段',
                    vibe: '出酒店即园林与小桥流水，步行效率最高',
                    commuteSummary: '步行至拙政园/苏博 10 分钟，距苏州站地铁 2 站',
                    priceBand: '约 ¥420–750/晚',
                    bestFor: '首次来苏、想早起错峰逛园林',
                    caveat: '节假日主街人流密集，老宅改造房隔音参差不齐',
                    recommended: true,
                  },
                  {
                    id: 'area-2',
                    name: '南门/十全街片区',
                    vibe: '闹中取静，咖啡馆、面馆与网师园步行可达',
                    commuteSummary: '地铁 4 号线直达各片区，打车去东北园林约 15 分钟',
                    priceBand: '约 ¥360–620/晚',
                    bestFor: '偏好安静睡眠与晚间散步的慢游者',
                    caveat: '去拙政园需早起乘地铁或打车，步行略远',
                  },
                ],
              }),
            },
          }],
        },
      }],
    });

    const board = await generateCityDiscovery(draft, {...settings,hasAmapKey:false,searchEnabled:false}, new AbortController().signal);
    expect(board.city).toBe('苏州');
    expect(board.spots.filter(s=>s.name==='拙政园')).toHaveLength(1);
    expect(board.spots.find(s=>s.name==='平江路')?.defaultPick).toBe('must');
    expect(board.stayAreas).toEqual([]);
  });

  it('追问撤回推荐时清除旧搭配、地图候选和行程线索，并保留用户选择',async()=>{
    const places=['金沙遗址博物馆','熊猫基地','青羊宫'].map(name=>({name}));
    const board=mergeDiscoveryPool('成都',places);
    board.headline='从熊猫基地到金沙';
    board.intro='下午看金沙。';
    board.spots[1].fit='下午去金沙。';
    board.spots[1].alternativeTo='和金沙遗址博物馆二选一';
    board.workspace={places,notes:[],pages:[]};
    const choices={mustNames:['熊猫基地'],maybeNames:['青羊宫'],dropNames:[],stayArea:null};
    const trip={...draft,destination:'成都',mustVisit:''};
    const signal=new AbortController().signal;
    const ask=(previous:typeof board)=>generateCityDiscovery(trip,settings,signal,'成都',undefined,'quick',undefined,
      {board:previous,question:'换个选择',choices});
    request.mockResolvedValueOnce(reply('submit_city_discovery',{intro:'推荐改去四川博物院。',withdraw:['金沙遗址博物馆','青羊宫','不存在'],
      revisedIntro:'返城后去四川博物院。',spots:[{name:'四川博物院',area:'城西',category:'classic',group:'personal',duration:'两小时',honestTake:'值得细看馆内的展品。',fit:'适合喜欢历史的人。'}]}));
    const next=retainDiscoveryChoices(await ask(board),board,choices);
    expect(next.headline).not.toContain('金沙');
    expect(next.intro).toContain('四川博物院');
    expect(next.dialogue?.[0]).toMatchObject({added:['四川博物院'],removed:['金沙遗址博物馆','青羊宫']});
    expect(next.spots.find(s=>s.name==='青羊宫')?.honestTake).toContain('撤回');
    expect(JSON.stringify(next.spots)).not.toContain('金沙');
    expect(selectedResearch(next,choices.mustNames,choices.maybeNames)).toEqual([]);
    expect(board.spots[1].fit).toContain('金沙');
    request.mockResolvedValueOnce(reply('submit_city_discovery',{intro:'是的，可以顺路去。',spots:[]}));
    const again=await ask(next);
    expect(JSON.stringify(again.spots)).not.toContain('金沙');
    expect(again.intro).toBe(next.intro);
  });

  it.each([{refs:['D1','D2']},{refs:['青城山','都江堰']},{refs:[]}])('兼容旧卡片编号、简称和已明确完成的口头替换 %j',async({refs})=>{
    const places=[{name:'青城山前山'},{name:'都江堰景区'},{name:'文殊院'}];
    const board=mergeDiscoveryPool('成都',places);
    board.workspace={places,notes:[],pages:[]};
    board.spots.push({...board.spots[0],name:'青城山景区',id:'other',reserve:true});
    const choices={mustNames:['文殊院'],maybeNames:[],dropNames:[]};
    request.mockResolvedValueOnce(reply('submit_city_discovery',{
      intro:refs.length?'城区更适合这次旅行。':'青城山、都江堰已撤，全部换成市区可地铁直达的拍照地。',
      withdraw:refs,spots:[],revisedIntro:'把三天都留给市内。'}));
    const next=await generateCityDiscovery({...draft,destination:'成都',mustVisit:''},settings,new AbortController().signal,'成都',
      undefined,'quick',undefined,{board,question:'把青城山和都江堰换成市区适合拍照的地方，文殊院保留。',choices});
    expect(next.spots.filter(s=>!s.reserve).map(s=>s.name)).toEqual(['文殊院']);
    expect(next.dialogue?.[0].removed).toEqual(['青城山前山','都江堰景区']);
  });

  it('追问网络错误保留原清单，并明确给出重试原因',async()=>{
    const board=mergeDiscoveryPool('成都',[{name:'文殊院'}]);
    const choices={mustNames:['文殊院'],maybeNames:[],dropNames:[]};
    request.mockRejectedValue(new Error('network error'));
    await expect(generateCityDiscovery({...draft,destination:'成都'},settings,new AbortController().signal,'成都',
      undefined,'quick',undefined,{board,question:'推荐公园',choices})).rejects.toThrow('网络连接中断');
    expect(board.spots[0].name).toBe('文殊院');
  });

  it('备用地点剔除交通、售货机、企业与馆内附属点，不误删主体景点',()=>{
    const names=['金沙遗址博物馆','金沙遗址博物馆站','金沙遗址博物馆游客中心-自助售货机','金沙遗址博物馆金沙元年文化传播有限公司','金沙遗址博物馆-第四展厅千载遗珍','火车站旧址'];
    expect(mergeDiscoveryPool('成都',names.map(name=>({name}))).spots.map(s=>s.name)).toEqual([names[0],names[5]]);
  });

  it('追问在同城增量更新，不重复地点或更改选择',async()=>{
    const board=mergeDiscoveryPool('苏州',[{name:'拙政园'},{name:'平江路'}]);
    const choices={mustNames:['拙政园'],maybeNames:[],dropNames:['平江路'],stayArea:null};
    const spots=['拙政园','艺圃','平江路'].map(name=>({name,id:name,category:'hidden',area:'阊门',duration:'1小时',honestTake:'可以去看园林里的花窗。',fit:'适合园林爱好者',group:'personal',defaultPick:'maybe'}));
    request.mockResolvedValueOnce(reply('submit_city_discovery',{city:'苏州',headline:'园林慢游',intro:'时间紧可以在两座园林中二选一。',spots}));
    const next=await generateCityDiscovery(draft,{...settings,hasAmapKey:false,searchEnabled:false},new AbortController().signal,'苏州',undefined,'quick',undefined,{board,question:'还有更小的园林吗',choices});
    const updated=retainDiscoveryChoices(next,board,choices);
    expect(updated.spots.map(s=>s.name).sort()).toEqual(['拙政园','艺圃','平江路'].sort());
    expect(updated.dialogue?.[0].answer).toContain('二选一');
    expect(updated.spots.find(s=>s.name==='平江路')?.honestTake).not.toContain('花窗');
  });
  it('自主选择查网页、读正文和测距离，追问可复用原文，未读摘要不能成为引文',async()=>{
    const signal=new AbortController().signal;
    const model=[
      reply('search_web',{query:'园林路线'}),
      reply('read_web',{id:'W9'}),
      reply('read_web',{id:'W1'}),
      reply('search_places',{query:'平江路 拙政园'}),
      reply('check_route',{from:'P1',to:'P2',mode:'walking'}),
      reply('finish_city_research',{}),
      reply('select_places',{intro:'园林沿河步行可串联。',picks:[{id:'C1',reason:'散步体验',group:'nearby'}]}),
      reply('describe_places',{spots:[{id:'C1',duration:'一小时',take:'古城河边慢行。',category:'stroll'}]}),
      reply('search_workspace',{query:'平江路'}),
      reply('submit_city_discovery',{intro:'沿河走到老街即可。',spots:[]})
    ];
    request.mockImplementation(async(op)=>{
      if(op==='search')return {results:[{title:'散步',url:'https://example.org/walk'},{title:'未读',url:'https://example.org/skip',summary:'平江路没有预约'}]};
      if(op==='read_page')return {content:'沿河走到平江路，建议早上出发。'};
      if(op==='amap_poi')return {pois:[{name:'平江路',location:'120,31'},{name:'拙政园',location:'120.01,31'}]};
      if(op==='amap_route_detail')return {route:{paths:[{duration:'900',distance:'1000'}]}};
      return model.shift();
    });
    const board=await generateCityDiscovery(draft,settings,signal);
    expect(board.recallSummary).toMatchObject({webCount:2,pagesRead:1,amapCount:2});
    expect(board.spots[0].webSources).toEqual([{title:'散步',url:'https://example.org/walk',excerpt:'沿河走到平江路，建议早上出发。'}]);
    expect(request.mock.calls.filter(([op])=>op==='read_page')).toHaveLength(1);
    expect(request.mock.calls.find(([op])=>op==='amap_route_detail')?.[1]).toMatchObject({origin:'120,31',destination:'120.01,31',city:'苏州'});
    const next=await generateCityDiscovery(draft,settings,signal,'苏州',undefined,'quick',undefined,{board,question:'平江路怎么去？',choices:{mustNames:[],maybeNames:[],dropNames:[]}});
    expect(JSON.stringify(request.mock.calls.at(-1)?.[1].messages)).toContain('沿河走到平江路');
    expect(next.dialogue?.[0].answer).toContain('沿河走');
    expect(request.mock.calls.filter(([op])=>op==='read_page')).toHaveLength(1);
  });
  it('模型只作口头回答时在原调查中提醒一次，撤回必去后不重新写回',async()=>{
    request.mockResolvedValueOnce({choices:[{finish_reason:'stop',message:{content:'我建议去看园林。'}}]})
      .mockResolvedValueOnce(reply('submit_city_discovery',{intro:'建议上午去看园林。',spots:[{name:'拙政园',category:'classic',area:'古城',duration:'2小时',group:'special',fit:'漫步',honestTake:'适合慢慢逛。'}]}));
    const result=await generateCityDiscovery(draft,{...settings,hasAmapKey:false,searchEnabled:false},new AbortController().signal);
    expect(result.spots.find(s=>s.name==='拙政园')?.defaultPick).toBe('must');
    expect(request).toHaveBeenCalledTimes(2);
    expect(applyDiscoveryToDraft(draft,{mustNames:[],dropNames:[],releasedNames:['拙政园']}).mustVisit).toBe('平江路');
  });
  it('住宿只展示匹配起终点的实查路线，首推要给出与选择相关的理由',async()=>{
    const places=[{name:'拙政园',coordinates:'120,31'},{name:'北寺塔',coordinates:'120.01,31'}];
    const board=mergeDiscoveryPool('苏州',places);
    board.workspace={places,notes:[],pages:[]};
    const sample={name:'北寺塔',id:'a',commuteSummary:'到拙政园约3分钟，方便步行。路线编号待核对：本轮 check_route 调用次数用尽。',vibe:'每晚约100元。离塔很近。',caveat:'人流较多',bestFor:'散步',priceBand:'¥100',recommended:true,anchor:'北寺塔'};
    request.mockResolvedValueOnce(reply('compare_commutes',{anchors:['北寺塔']}))
      .mockResolvedValueOnce({route:{paths:[{duration:'900',distance:'1000'}]}})
      .mockResolvedValueOnce(reply('submit_stay_areas',{stayAreas:[{...sample,name:'平江路',reason:'交通便利'}, {...sample,reason:'到拙政园步行比平江路更方便，夜间餐饮选择较少。'}]}));
    const {stayAreas}=await suggestStayAreas(board,{mustNames:['拙政园'],maybeNames:[],dropNames:[]},{...draft,transport:'步行优先'},settings,new AbortController().signal);
    expect(stayAreas[1]).toMatchObject({routes:[],recommended:false});
    expect(stayAreas[0]).toMatchObject({routes:['北寺塔 → 拙政园 · 步行约 15 分钟'],recommended:true});
    expect(JSON.stringify(stayAreas)).not.toMatch(/100元|3分钟|check_route|路线编号/);
  });

  it('住宿阶段只读取本城已选，首推不等于用户已选，拒绝模型编出的价格',async()=>{
    const board=mergeDiscoveryPool('苏州',[{name:'拙政园'},{name:'平江路'}]);
    const picks={mustNames:[],maybeNames:[],dropNames:[]};
    const signal=new AbortController().signal;
    await expect(suggestStayAreas(board,picks,draft,settings,signal)).rejects.toThrow('先选');
    expect(request).not.toHaveBeenCalled();
    request.mockResolvedValueOnce(reply('submit_stay_areas',{stayAreas:[{id:'a',name:'北寺塔',vibe:'方便去博物馆',commuteSummary:'位置适合慢游',bestFor:'散步',priceBand:'¥300',caveat:'周末人流较多',recommended:true}]}));
    const result=await suggestStayAreas(board,{...picks,mustNames:['拙政园']},draft,settings,signal);
    expect(result.stayAreas[0].priceBand).toBe('待查价');
    expect(JSON.stringify(request.mock.calls[0][1].messages)).toContain('拙政园');
    expect(JSON.stringify(request.mock.calls[0][1].messages)).not.toContain('平江路');
    expect(applyDiscoveryToDraft(draft,picks).notes).not.toContain('北寺塔');
  });

  it('高德坐标定位在部分失败时优雅降级并保留已定位地点', async () => {
    request
      .mockResolvedValueOnce({ pois: [{ id: 'p1', name: '南门十全街', location: '120.6301,31.2989', address: '姑苏区' }] })
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValueOnce({ pois: [{ id: 'p2', name: '拙政园', location: '120.6292,31.3241', address: '东北街178号' }] });

    const located = await locateDiscoveryPlaces(
      '苏州',
      [
        { id: 's1', name: '未知小店', category: 'food', area: '老城', duration: '1小时', honestTake: '测试', defaultPick: 'maybe' },
        { id: 's2', name: '拙政园', category: 'classic', area: '老城', duration: '2小时', honestTake: '测试', defaultPick: 'must' },
      ],
      [
        { id: 'a1', name: '南门十全街', vibe: '安静', commuteSummary: '地铁方便', priceBand: '¥400', bestFor: '慢游', caveat: '打车15分' },
      ],
      settings,
      new AbortController().signal,
    );

    expect(Object.keys(located).sort()).toEqual(['area:a1', 'spot:s2']);
    expect(located['spot:s2'].longitude).toBeCloseTo(120.6292, 4);
  });

  it('applyDiscoveryToDraft 幂等写入必去、坚决划掉和选定住宿片区', () => {
    const stayArea: StayAreaOption = {
      id: 'area-2',
      name: '南门/十全街片区',
      vibe: '闹中取静，夜晚好逛',
      commuteSummary: '地铁 4 号线直达',
      priceBand: '¥360–620/晚',
      bestFor: '慢游',
      caveat: '去东北老城需乘车',
    };

    const first = applyDiscoveryToDraft(draft, {
      mustNames: ['拙政园', '艺圃'],
      dropNames: ['平江路', '观前街'],
      stayArea,
      spotNotes: { 艺圃: '延光阁喝茶看水景', 平江路: '已划掉不应出现' },
    });
    // 平江路 was explicitly dropped, so it is removed from mustVisit; 拙政园 + 艺圃 stay locked.
    expect(first.mustVisit).toBe('拙政园、艺圃');
    expect(first.notes).toContain('不吃太辣');
    expect(first.notes).toContain('必去锁死：拙政园、艺圃');
    expect(first.notes).toContain('坚决避开（禁止安排进任何一天）：平江路、观前街');
    expect(first.notes).toContain('选定落脚住宿片区：南门/十全街片区');
    expect(first.notes).toContain('用户补充偏好：艺圃（延光阁喝茶看水景）');
    expect(first.notes).not.toContain('已划掉不应出现');

    // Applying a second time replaces the previous block cleanly without duplication.
    const second = applyDiscoveryToDraft(first, {
      mustNames: ['艺圃'],
      dropNames: ['拙政园'],
      stayArea: null,
    });
    expect(second.mustVisit).toBe('艺圃');
    expect(second.notes.match(/【已选景点与住宿片区】/g)).toHaveLength(1);
    expect(second.notes).not.toContain('选定落脚住宿片区');
  });

  it('cleanSpotName 清理括号注释、斜杠并列与冗长后缀', () => {
    expect(cleanSpotName('十全街（精品咖啡与买手店）')).toBe('十全街');
    expect(cleanSpotName('同得兴面馆/裕兴记')).toBe('同得兴面馆');
    expect(cleanSpotName('平江路主街及大儒巷等旁巷')).toBe('平江路');
    expect(cleanSpotName('拙政园')).toBe('拙政园');
  });
});

it('retains the POI pool and selection keys after curation',()=>{
  const points=[{name:'开元寺',district:'鲤城',coordinates:'118,24'},{name:'西街'}];
  const early=mergeDiscoveryPool('泉州',points);
  const board=mergeDiscoveryPool('泉州',points,{...early,spots:[{...early.spots[1],id:'model'}]});
  expect(board.spots.map(s=>s.id)).toEqual(early.spots.map(s=>s.id).reverse());
  expect(board.spots[1]).toMatchObject({reserve:true,coordinates:'118,24'});
});
it('keeps Amap locations when the model fails, and distinguishes optional from excluded',async()=>{
  request.mockImplementation(async(op:string)=>{if(op==='amap_poi')return {pois:[{name:'开元寺',location:'118,24',adname:'鲤城',photos:[{url:'https://example.com/image'}]}]};throw Error('unavailable')});
  request.mockResolvedValueOnce(reply('search_places',{query:'古寺'}));
  const b=await generateCityDiscovery(draft,settings,new AbortController().signal,'泉州');
  expect(request.mock.calls[0][0]).toBe('chat');
  expect(request.mock.calls.filter(([op])=>op==='amap_poi')).toHaveLength(1);
  expect(b.spots).toHaveLength(1);
  expect(b.spots[0].thumbnail).toContain('example.com');
  const merged=applyDiscoveryToDraft({...draft,mustVisit:'西街'}, {mustNames:['开元寺'],maybeNames:['西街'],dropNames:['古镇']});
  expect(merged.mustVisit).toBe('开元寺');
  expect(merged.notes).toContain('有空想去');
});

it('merges official scenic area suffixes without losing the source photo',()=>{
  const preview=mergeDiscoveryPool('泉州',[{name:'清源山国家重点风景名胜区',thumbnail:'photo'}]);
  const final=mergeDiscoveryPool('泉州',[{name:'清源山国家重点风景名胜区',thumbnail:'photo'}],{...preview,spots:[{...preview.spots[0],name:'清源山'}]});
  expect(final.spots).toHaveLength(1);
  expect(final.spots[0]).toMatchObject({id:preview.spots[0].id,thumbnail:'photo'});
});

it('retains chosen places, exclusions, notes and explicit lodging through replacement',()=>{
  const before=mergeDiscoveryPool('泉州',['西街','清源山','古城','小巷','未选择'].map(name=>({name})));
  const after=mergeDiscoveryPool('泉州',[{name:'清源山风景区',thumbnail:'new'}]);
  const area={id:'1',name:'老城',vibe:'老街',commuteSummary:'步行',priceBand:'一般',bestFor:'漫步',caveat:'较吵'};
  after.stayAreas=[{...area,name:'新区'}];
  const choices={mustNames:['西街'],maybeNames:['清源山'],dropNames:['古城'],spotNotes:{小巷:'拍照'},stayArea:area,explicitStay:true};
  const result=retainDiscoveryChoices(after,before,choices);
  expect(result.spots.map(s=>s.id)).toEqual(['poi-西街','poi-古城','poi-小巷','poi-清源山']);
  expect(result.spots[3].thumbnail).toBe('new');
  expect(result.stayAreas.map(a=>a.name)).toEqual(['老城','新区']);
  expect(result.stayAreas[0].id).not.toBe('1');
  expect(retainDiscoveryChoices(after,before,{...choices,explicitStay:false}).stayAreas).toEqual(after.stayAreas);
});

it('更新旧版选择时保留个人笔记并移除旧版清单',()=>{
  const notes='个人笔记\n【已选点菜清单与落脚片区】\n上次点选必去：旧景点\n【/已选点菜清单与落脚片区】';
  const next=applyDiscoveryToDraft({...draft,notes,mustVisit:'旧景点'}, {mustNames:['新景点'],dropNames:[]});
  expect(next.mustVisit).toBe('新景点');
  expect(next.notes).toContain('个人笔记');
  expect(next.notes).not.toContain('点菜清单');
  expect(next.notes).toContain('【已选景点与住宿片区】');
});

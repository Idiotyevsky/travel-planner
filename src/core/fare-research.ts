import type { Check, Source, TripDraft, TravelPlan } from './types';
import { totalBudget } from './budget-limits';
import { factValidity } from './evidence-freshness';
import { requiredPlaces } from './plan-consistency';
import { transportResearchLegs } from './trip-route';
import { exactTransportPriceEvidence, transportResearchSlots } from './transport-service';
import { dateNumber } from './dates';
import type { ResearchSession } from './research';

const city = (name:string) => name.trim().replace(/市$/, '');
const airports: Record<string,string> = {
  南京:'NKG', 重庆:'CKG', 杭州:'HGH', 广州:'CAN', 深圳:'SZX', 西安:'XIY', 武汉:'WUH',
  长沙:'CSX', 厦门:'XMN', 福州:'FOC', 天津:'TSN', 昆明:'KMG', 贵阳:'KWE', 青岛:'TAO',
  济南:'TNA', 三亚:'SYX', 海口:'HAK', 哈尔滨:'HRB', 沈阳:'SHE', 大连:'DLC', 南宁:'NNG',
  郑州:'CGO', 兰州:'LHW', 乌鲁木齐:'URC', 宁波:'NGB', 南昌:'KHN', 太原:'TYN', 合肥:'HFE',
  北京:'BJS', 上海:'SHA', 成都:'CTU', 珠海:'ZUH', 桂林:'KWL', 丽江:'LJG', 西宁:'XNN'
};
const airportCity = (code:string) => Object.keys(airports).find(key => airports[key] === code.toUpperCase());
const time = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const minutes = (value:string) => Number(value.slice(0,2))*60 + Number(value.slice(3));
const station = (name:string) => name.endsWith('站') ? name : name+'站';

// Recover a row only inside a single rendered result card. Never use the
// lowest-price banner, the date strip, or an adjacent train's seat inventory.
export function railRows(body:string, from:string, to:string, day:string, timingOnly=false) {
  const lines = body.split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
  const headers = lines.filter(s=>/单程\s*\d{4}-\d\d-\d\d/.test(s));
  if (headers.length!==1 || !headers[0].startsWith(from+'-'+to+' 单程 '+day+' ') ||
      !Number.isFinite(dateNumber(day)) || !lines.includes('出发日期') || lines[lines.indexOf('出发日期')+1]!==day ||
      /登录可查看|登录后查看|请先登录/.test(body)) return [];
  const rows:string[] = [];
  for (let i=lines.indexOf(headers[0])+1;i+6<lines.length;i++) {
    const [depart,a,duration,train,arrive,b] = lines.slice(i,i+6);
    if (!time.test(depart) || !time.test(arrive) || !/^[GDCS]\d{1,4}$/.test(train) ||
        ![a,b].every(s=>/^[\u4e00-\u9fff]{2,12}$/.test(s)) || !a.startsWith(from) || !b.startsWith(to)) continue;
    const elapsed = /^(?:(\d+)时)?(?:(\d+)分)?$/.exec(duration);
    if (!elapsed || arrive<=depart || minutes(arrive)-minutes(depart)!==Number(elapsed[1]||0)*60+Number(elapsed[2]||0)) continue;
    if (timingOnly) {
      rows.push(day+' '+train+' '+station(a)+' '+depart+' → '+station(b)+' '+arrive+' 仅供估时，座席未核实');
      continue;
    }
    const card = lines.slice(i+6,i+38);
    const next = card.findIndex(s=>time.test(s) || /^[GDCSZTK]\d{1,4}$/.test(s));
    if (next>=0) card.length=next;
    const seats = card.filter(s=>/^二等座(?:有票|\d+张)$/.test(s));
    const at = card.indexOf('二等座');
    if (seats.length!==1 || seats[0]==='二等座0张' || at<1 || card.lastIndexOf('二等座')!==at ||
        card[at+2]!=='预订' || !/^[1-9]\d{0,3}(?:\.\d{1,2})?$/.test(card[at+1])) continue;
    rows.push(day+' '+train+' '+station(a)+' '+depart+' → '+station(b)+' '+arrive+' 二等座 ¥'+card[at+1]+' '+seats[0].slice(3));
  }
  return [...new Set(rows)];
}

export function transportPage(url:string, body:string) {
  const u = new URL(url);
  if (u.origin==='https://trains.ctrip.com' && u.pathname.toLowerCase()==='/trainbooking/search.aspx') {
    const raw = body.includes('出发城市') ? body.slice(body.indexOf('出发城市')) : body;
    const rows = railRows(raw,u.searchParams.get('from')||'',u.searchParams.get('to')||'',u.searchParams.get('day')||'');
    const timing = railRows(raw,u.searchParams.get('from')||'',u.searchParams.get('to')||'',u.searchParams.get('day')||'',true)
      .filter(line=>!rows.some(row=>row.split(' 二等座')[0]===line.split(' 仅供估时')[0]));
    if (!rows.length && timing.length) return '【仅供估时，不可作为报价或可订依据】\n'+timing.join('\n');
    if (rows.length) return '【携程车次表按表头和席别整理，余票随时变化】\n'+[...rows,...timing].join('\n')+'\n【页面正文】\n'+raw;
    return '【所选日期或可售席位未核实，不能作为报价】';
  }
  const route = /^\/(?:online\/list|international\/search)\/oneway-([a-z]{3})-([a-z]{3})$/i.exec(u.pathname);
  if (u.origin==='https://flights.ctrip.com' && route) {
    const from = airportCity(route[1]), to = airportCity(route[2]);
    const day = u.searchParams.get('depdate')||'';
    const date = new Date(dateNumber(day));
    const header = '单程：'+from+to+(date.getUTCMonth()+1)+'月'+date.getUTCDate()+'日周'+'日一二三四五六'[date.getUTCDay()];
    const start = body.indexOf(header);
    if (!from || !to || start<0) return '【航线或日期尚未核对，不能作为报价】';
    return '【航班页面仅显示月日和星期，起价不代表含税总价】\n'+body.slice(start);
  }
  return body;
}

type Goal = { topic:'ticket'|'transport'; terms:string[]; query:string; url?:string; leg?:ReturnType<typeof transportResearchLegs>[number] };
function goals(draft:TripDraft):Goal[] {
  const air = /飞机|航班|航空/.test(draft.transport);
  const routes = draft.transport==='自驾' ? [] : transportResearchLegs(draft).map(leg=>{
    const from=city(leg.from), to=city(leg.to);
    const day=leg.boundary==='departure'?draft.startDate:leg.boundary==='return'?draft.endDate:'';
    let url:string|undefined;
    if (day && air && airports[from] && airports[to]) {
      url='https://flights.ctrip.com/online/list/oneway-'+airports[from].toLowerCase()+'-'+airports[to].toLowerCase()+'?depdate='+day+'&adult=1&cabin=y_s_c_f';
    } else if (day && !air && /^[\u4e00-\u9fff]{2,10}$/.test(from) && /^[\u4e00-\u9fff]{2,10}$/.test(to)) {
      url='https://trains.ctrip.com/TrainBooking/Search.aspx?'+new URLSearchParams({from,to,day});
    }
    return {topic:'transport' as const,terms:[from,to],leg,url,query:[from,to,day||draft.startDate+'至'+draft.endDate,air?'直飞 航班 含税 票价':'高铁 车次 二等座 票价'].join(' ')};
  });
  const tickets=requiredPlaces(draft).filter(s=>!/酒店|火车站|机场|餐厅/.test(s)).map(name=>({
    topic:'ticket' as const,terms:[name],query:[draft.destination,name,'官网 门票 成人票 预约 开放时间',draft.startDate].join(' ')
  }));
  return [...routes.filter(g=>g.url),...tickets,...routes.filter(g=>!g.url)];
}

function snippets(goal:Goal, draft:TripDraft, sources:Source[]) {
  const matches:{sourceId:string; text:string}[]=[];
  const direct = (s: Source) => Number(s.content?.startsWith('【携程车次表') || s.content?.startsWith('【航班页面仅') || /^https:\/\/[\w.-]+\.gov\.cn\//.test(s.url));
  for (const s of [...sources].sort((a,b)=>direct(b)-direct(a))) {
    if (s.kind!=='web'||s.state!=='read'||!s.content||!factValidity(s,'price').fresh ||
        !goal.terms.every(t=>(s.title+s.content).includes(t))) continue;
    if (goal.leg && s.content.startsWith('【航班页面仅')) {
      const lines=s.content.split('\n');
      const index=lines.findIndex(l=>/^[A-Z0-9]{2}\d{3,4}\s/.test(l));
      if(index>0 && lines[1].startsWith('单程：'+goal.terms.join(''))) matches.push({sourceId:s.id,text:lines.slice(index-1,index+40).join('\n').slice(0,580)});
      continue;
    }
    const lines=s.content.split(/\r?\n/);
    if (goal.leg?.boundary && s.content.startsWith('【携程车次表')) {
      const returning=goal.leg.boundary==='return';
      // Leave room for the station transfers. This is a ranking preference.
      const score=(line:string)=>{
        const times=line.match(/\d\d:\d\d/g);
        if(!times || times.length!==2) return Infinity;
        const margin=returning ? minutes(draft.endTime)-minutes(times[1]) : minutes(times[0])-minutes(draft.startTime);
        return margin>=60 ? margin : 10000-margin;
      };
      lines.sort((a,b)=>score(a)-score(b));
    }
    for (const text of lines) {
      if (text.length>450 || !/(?:[¥￥]\s*\d|\d+元|免费|免票)/.test(text)) continue;
      if (goal.leg) {
        const stock=/(\d+)张$/.exec(text);
        if(stock && Number(stock[1])<draft.travelers) continue;
        if (!goal.terms.every(t=>text.includes(t)) || !transportResearchSlots({...s,content:text,title:''},goal.leg,draft).length) continue;
        if (/飞机|航班|航空/.test(draft.transport) && !/机场|航班/.test(text)) continue;
      } else if (!/门票|成人票|入园|免费开放|免票开放/.test(text) || !(text+s.title).includes(goal.terms[0])) continue;
      matches.push({sourceId:s.id,text});
      if (matches.length>=4) break;
    }
    if(matches.length>=4) break;
  }
  return matches.slice(0,4);
}

// Check each dated boundary independently so outbound results cannot crowd out the return.
export async function previewTransport(draft: TripDraft, research: Pick<ResearchSession,'execute'|'sources'>, signal: AbortSignal, canRead = () => true) {
  const legs = goals(draft).filter(g => g.leg?.boundary);
  const rows = [];
  for (const goal of legs) {
    signal.throwIfAborted();
    const known = research.sources.some(s => {
      if (!goal.url || s.state !== 'read' || !factValidity(s,'price').fresh) return false;
      try { return new URL(s.url).href === new URL(goal.url).href; } catch { return false; }
    });
    if (goal.url && !known && canRead() && (goal.url.startsWith('https://trains.') || !snippets(goal,draft,research.sources).length)) {
      try { await research.execute('open_page',{url:goal.url},'system'); }
      catch { signal.throwIfAborted(); }
    }
    signal.throwIfAborted();
    const matching = [...new Set(research.sources.flatMap(source => {
      if (source.state !== 'read' || !source.content || !factValidity(source,'price').fresh) return [];
      return source.content.split('【页面正文】')[0].split(/\r?\n/).filter(line => {
        if (line.length > 400 || /售罄|无票|候补|抢票/.test(line)) return false;
        const stock = /(\d+)张$/.exec(line);
        if (stock && Number(stock[1]) < draft.travelers) return false;
        return transportResearchSlots({...source,content:line,title:''},goal.leg!,draft).length > 0;
      });
    }))];
    const options = matching.filter(line=>!line.includes('仅供估时')).slice(0,6);
    const timingOnly = matching.filter(line=>line.includes('仅供估时')).slice(0,4);
    rows.push({ timingOnly, direction:goal.leg!.boundary==='departure'?'去程':'返程', route:goal.terms.join(' → '), options });
  }
  return rows;
}

export function fareContext(draft:TripDraft,sources:Source[]) {
  return goals(draft).slice(0,8).flatMap(g=>snippets(g,draft,sources)).slice(0,18);
}

export async function fillFareGaps(research:Pick<ResearchSession,'execute'|'sources'>,draft:TripDraft,remaining:()=>number,limit:number) {
  let calls=0;
  const canRead=()=>calls<limit && remaining()>0 && research.sources.length<194;
  for (const goal of goals(draft)) {
    if (!canRead()) break;
    if (!goal.url && snippets(goal,draft,research.sources).length) continue;
    const target = goal.url;
    const readTarget = target && research.sources.some(s=>{
      if (s.kind!=='web' || s.state!=='read' || !factValidity(s,'price').fresh) return false;
      try { return new URL(s.url).href===new URL(target).href; } catch { return false; }
    });
    if (target && !readTarget) {
      calls++;
      await research.execute('open_page',{url:target},'system');
      if (!canRead() || snippets(goal,draft,research.sources).length) continue;
    }
    if (snippets(goal,draft,research.sources).length) continue;
    const candidate = () => research.sources.filter(s=>s.kind==='web' && s.state==='discovered' &&
        goal.terms.every(t=>(s.title+s.excerpt).includes(t)) &&
        (goal.leg?/铁路|高铁|航班|机票|车次/.test(s.title):/门票|预约|入园|票价/.test(s.title)))
      .sort((a,b)=>Number(/gov\.cn\/|12306\.cn\/|官网/.test(b.url+b.title))-Number(/gov\.cn\/|12306\.cn\/|官网/.test(a.url+a.title)))[0];
    if (!candidate()) {
      calls++;
      await research.execute('web_search',{topic:goal.topic,query:goal.query.slice(0,128)},'system');
    }
    const page=candidate();
    if (page && canRead() && !snippets(goal,draft,research.sources).length) {
      calls++;
      await research.execute('open_page',{url:page.url},'system');
    }
  }
}

// Recover a missing structured field only from an exact cited row that can
// also be reconstructed from the rendered card retained with the source.
export function bindRailRows(bookings:TravelPlan['bookings'],sources:Source[],draft:TripDraft,locked:readonly string[]) {
  for(const booking of bookings) {
    if(booking.category!=='transport'||locked.includes(booking.id)) continue;
    for(const option of booking.options) {
      if(option.transportService || option.priceOrigin || option.estimate || option.priceBasis!=='person' || !option.price || !option.evidence) continue;
      const quote=option.evidence.trim();
      const row=/^(\d{4}-\d\d-\d\d) ([GDCS]\d{1,4}) (\S+站) (\d\d:\d\d) → (\S+站) (\d\d:\d\d) 二等座 ¥(\d+(?:\.\d+)?) (有票|\d+张)$/.exec(quote);
      if(!row) continue;
      const [,date,serviceId,from,start,to,end,amount,stock]=row;
      if(date<draft.startDate || date>draft.endDate || Number(amount)!==option.price ||
          (stock!=='有票' && parseInt(stock)<draft.travelers)) continue;
      for(const source of sources) {
        if(!option.sourceIds.includes(source.id) || !source.content?.startsWith('【携程车次表') ||
          !source.url.startsWith('https://trains.ctrip.com/TrainBooking/Search.aspx?') || !factValidity(source,'price').fresh) continue;
        const params=new URL(source.url).searchParams;
        const raw=source.content.split('【页面正文】\n')[1];
        if(!raw || !railRows(raw,params.get('from')||'',params.get('to')||'',params.get('day')||'').includes(quote)) continue;
        const transportService={mode:'rail' as const,serviceId,fareClass:'二等座',sourceId:source.id,quote,
          departure:{date,time:start,station:from},arrival:{date,time:end,station:to}};
        if(!exactTransportPriceEvidence(source,{...option,transportService},option.price)) continue;
        option.transportService=transportService;
        option.priceType='page';
        break;
      }
    }
  }
}

// Only compare seats from the dated direct-service cards. A shorter station
// transfer is a warning, not a promise that the connection is impossible.
export function railChoices(draft:TripDraft, sources:readonly Source[], now=Date.now()) {
  return goals(draft).flatMap(({leg,url,terms})=>{
    if (!leg?.boundary || !url?.startsWith('https://trains.')) return [];
    const outbound=leg.boundary==='departure';
    const date=outbound?draft.startDate:draft.endDate;
    const page=sources.filter(s=>{
      if (s.state!=='read'||s.kind!=='web'||!factValidity(s,'price',now).fresh) return false;
      try {
        const u=new URL(s.url);
        u.hash='';
        return u.href===url;
      } catch { return false; }
    }).sort((a,b)=>Date.parse(b.queriedAt)-Date.parse(a.queriedAt))[0];
    if (!page?.content) return [];
    const raw=page.content.split('【页面正文】\n')[1];
    if (!raw && !page.content.startsWith('【仅供估时')) return [];
    const offers=railRows(raw || '',terms[0],terms[1],date).flatMap(quote=>{
      const [,train,,depart,,,arrive,,price,stock]=quote.split(' ');
      const margin=outbound?minutes(depart)-minutes(draft.startTime):minutes(draft.endTime)-minutes(arrive);
      if (margin<0 || (stock!=='有票' && parseInt(stock)<draft.travelers)) return [];
      const amount=Math.round(Number(price.slice(1))*draft.travelers*100)/100;
      return [{quote,train,depart,arrive,margin,amount,duration:minutes(arrive)-minutes(depart)}];
    }).sort((a,b)=>Number(a.margin<60)-Number(b.margin<60)||a.amount-b.amount||a.duration-b.duration);

    return [{outbound,date,from:terms[0],to:terms[1],sourceId:page.id,offers}];
  });
}

export function railPlanningBrief(draft:TripDraft,sources:readonly Source[]) {
  const choices=railChoices(draft,sources).filter(c=>c.offers.length);
  if (!choices.length) return '';
  const ranked=choices.map(({outbound,sourceId,offers})=>({
    direction:outbound?'去程':'返程',sourceId,
    options:offers.slice(0,3).map(({quote,amount,margin})=>({quote,amount,margin}))
  }));
  const amount=choices.reduce((sum,c)=>sum+c.offers[0].amount,0);
  const balance=Math.round((totalBudget(draft)-amount)*100)/100;
  return '指定日期直达铁路比价，按接驳至少60分钟优先、再按票价排序。amount按全员成人票估算，margin为出发前或到站后可用分钟，须另核接驳。'+JSON.stringify(ranked)+
    (draft.includeTransport?'仅上述方向首选合计'+amount+'元，预算余额'+balance+'元。若不足，优先比较更低价且时间可行的交通组合，仍超支则说明差额和取舍。':'往返另计。')+
    '尊重已购票和固定安排。先锁定可行车程再排景点，末日游览冲突时尝试前移。不能用其他日期票价替换当日票价或缩短车程来凑时间。';
}

export function railScheduleChecks(plan:TravelPlan,draft:TripDraft,sources:readonly Source[],now=Date.now()) {
  const checks:Check[]=[];
  for(const leg of railChoices(draft,sources,now)) {
    const day=plan.days.find(d=>d.date===leg.date);
    const ride=day?.items.find(i=>{
      if(i.category!=='transport'||i.transportMode!=='rail') return false;
      const label=i.location+' '+i.title;
      return label.includes(leg.from) && label.indexOf(leg.to)>label.indexOf(leg.from);
    });
    if(!ride || plan.bookings.some(b=>b.id===ride.bookingId && b.options[ride.optionIndex??0]?.transportService)) continue;
    if (!leg.offers.length) {
      checks.push({severity:'warning',code:'rail_window_mismatch',scope:leg.date+':'+ride.start,
        message:leg.date+' '+leg.from+'→'+leg.to+'，已读车次表未核实符合时间、人数的二等座。'+ride.start+'–'+ride.end+' 仅作预留，请核对班次和票价，后续接驳需留出调整余量。'});
      continue;
    }
    const slot=minutes(ride.end)-minutes(ride.start);
    if(slot<=0 || leg.offers.some(o=>o.depart>=ride.start && o.arrive<=ride.end)) continue;
    const best=leg.offers[0];
    const shortest=Math.min(...leg.offers.map(o=>o.duration));
    checks.push({severity:'warning',code:'rail_window_mismatch',scope:leg.date+':'+ride.start,
      message:leg.date+' '+leg.from+'→'+leg.to+'，'+ride.start+'–'+ride.end+' 未覆盖已查到的可选直达车。'+
        (slot<shortest?'所查车次最短也需'+Math.floor(shortest/60)+'小时'+shortest%60+'分。':'')+
        '可复核 '+best.train+' '+best.depart+'–'+best.arrive+'，重排当天活动并核对接驳。'});
  }
  return checks;
}

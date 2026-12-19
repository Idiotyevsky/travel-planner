import type { Check, Source, TravelPlan, TripDraft } from './types';
import type { ResearchSession } from './research';
import { factValidity } from './evidence-freshness';
import { requiredPlaces } from './plan-consistency';

const rules = /预约|实名|放票|免票|免费开放|开闭馆时间|开放时间|停止入|闭馆|休馆|停止售票|全价票|全价门票|成人票|全票/;
const special = /庙会|灯会|延时开放服务|节期间|节假日期间|五一|国庆|春节|暑期|寒假|临时|特展|特惠|限时|演出|团队|新闻|优惠政策/;
const fullFare = /(?:全价(?:成人|门)?票|成人(?:全价)?票|全票)\s*[:：]?\s*[¥￥]?\s*(\d{1,4}(?:\.\d{1,2})?)\s*元(?:\/人|每人|\/位|\/张|\/次|$|[，,。；;])/;
const clean = (s:string) => s.normalize('NFKC').replace(/[*#]/g,'').trim();

export function venueInfo(name:string, sources:readonly Source[], now=Date.now()) {
  const lines: {text:string; sourceId:string}[]=[];
  const prices = new Map<number,{text:string;sourceId:string}>();
  const shortName=name.replace(/博物馆$/,'');
  if (name.length >= 3) for (const s of sources) {
    const guide=s.content?.slice(0,3000).indexOf(name+'购票须知') ?? -1;
    if (s.kind!=='web' || s.state!=='read' || !s.content || !(s.title.includes(name) ||
        (shortName.length>=4 && s.title.split(/[_|丨]/)[0].trim()===shortName && /\.gov\.cn\//i.test(s.url)) ||
        (name.length>=4 && /(?:^|[-—_丨|])(?:票务信息|参观指南|购票须知|开放时间)$/.test(s.title.trim()) &&
          (s.content.includes(name+'官网') || s.content.includes(name+'官方') || s.content.split(name).length>=3))) ||
        (special.test(s.title) && !(/优惠政策$/.test(s.title.trim()) && guide>=0)) || !factValidity(s,'rules',now).fresh) continue;
    const body = s.content.slice(Math.max(0,guide),30000);
    const header=body.split(/温馨提示|补充说明/)[0].slice(0,260);
    if (/庙会|灯会|延时开放服务|临时调整/.test(header) ||
        (special.test(header) && /通告|通知|公告/.test(header))) continue;
    for (const raw of body.split(/[\n。]/)) {
      const text=clean(raw);
      if (!rules.test(text) || text.length>260 || special.test(text)) continue;
      const row={text,sourceId:s.id};
      if (!lines.some(l=>l.text===text)) lines.push(row);
      const price = fullFare.exec(text);
      if (price && Number(price[1])>0 && !/联票|套票|夜场|索道|游船|讲解|观光车|原价|折扣|起售|\d[年月日]|优惠|试行|期间|起价|另付|起\/|元起/.test(text) &&
          factValidity(s,'price',now).fresh) prices.set(Number(price[1]),row);
    }
  }
  const [fare] = prices;
  const hours=lines.find(l=>/开闭馆时间|开放时间|停止入[馆场园]|停止售票|周.至周./.test(l.text) && /\d{1,2}:\d\d/.test(l.text));
  const closed=lines.find(l=>/(?:每)?(?:周|星期)[一二三四五六日天](?:全天)?(?:闭馆|休馆|闭园)/.test(l.text));
  const reserve=lines.find(l=>/预约|放票/.test(l.text) && !/[?？]|年度观众|人次|曾经|试运行|\d{4}年|团体|团员|学生|记者|导游|团客|研学|会员|优惠|免费人群|老年|儿童|残疾|专享/.test(l.text));
  const free=lines.find(l=>/免费开放|免票开放/.test(l.text) && !/仅|部分|学生|儿童|老年|老人|凭|期间|限|不再|取消|残疾|军人|记者|教师|未成年|周岁|身高|特定|人群|持证|会员/.test(l.text));
  return {name, hours, closed, reserve, free, fare:prices.size===1?{amount:fare[0],...fare[1]}:undefined, conflicting:prices.size>1};
}

export async function investigateAdmission(draft:TripDraft,research:Pick<ResearchSession,'sources'|'execute'>,
  remaining:()=>number,signal:AbortSignal) {
  const venues=requiredPlaces(draft).filter(n=>n.length>=3 && !/酒店|车站|机场|餐厅/.test(n));
  venues.sort((a,b)=>Number(/馆|院|景区|基地|遗址/.test(b))-Number(/馆|院|景区|基地|遗址/.test(a)));
  const canRead=()=>remaining()>0 && research.sources.length<194;
  for(const name of venues){
    signal.throwIfAborted();
    if (!canRead()) break;
    const info=venueInfo(name,research.sources);
    if ((info.hours || info.closed) && (info.reserve || info.fare || info.free)) continue;
    const candidate=()=>research.sources.filter(s=>s.kind==='web' && s.state==='discovered' &&
      s.title.includes(name) && !special.test(s.title))
      .map(s=>({s,score:Number(/官网|官方网站|\.gov\.cn\//.test(s.title+s.url))*4+
        Number(/参观指南|票务|购票须知|服务指南|开放时间|观展服务|预约/.test(s.title))*3+
        Number(rules.test(s.excerpt))-Number(/攻略|Trip\.com|游记|点评/.test(s.title))*3}))
      .sort((a,b)=>b.score-a.score)[0]?.s;
    if (!candidate()) await research.execute('web_search',{topic:'ticket',query:
      [draft.destination,name,'官网 参观指南 预约 开放时间 票价'].join(' ').slice(0,128)},'system');
    const page=candidate();
    if (page && canRead()) await research.execute('open_page',{url:page.url},'system');
  }
  return venues.map(n=>venueInfo(n,research.sources));
}

type Booking=TravelPlan['bookings'][number];
export function ticketVenue(booking:Booking) {
  return booking.title.replace(/\s*(?:免费实名预约|实名预约|免费开放|免费预约|参观预约|预约参观|入馆预约|预约门票|入园门票|全价门票|成人门票|全价票|成人票|门票|预约|入场券)$/,'').trim();
}

// Only bind a standard adult reference to a unique matching product. No availability inference.
export function alignTickets(plan:TravelPlan,draft:TripDraft,sources:readonly Source[]) {
  for(const booking of plan.bookings.filter(b=>b.category==='ticket')){
    const visits=plan.days.flatMap(d=>d.items.filter(i=>i.category==='sight' && i.bookingId===booking.id));
    if (visits.length && !booking.options.some(o=>o.selected)){
      const indexes=new Set(visits.map(i=>i.optionIndex ?? (booking.options.length===1?0:undefined)));
      const [idx]=indexes;
      if (indexes.size===1 && idx!==undefined && booking.options[idx]) booking.options[idx].selected=true;
    }
    const name=ticketVenue(booking);
    const dates=plan.days.flatMap(d=>d.items.some(i=>visits.includes(i))?[d.date]:[]);
    if (dates.length===1 && visits.length===1 && !visits[0].ticketAdmission) {
      const slot=dates[0]+' '+visits[0].start+'–'+visits[0].end;
      const outdated=(text:string)=>[...text.matchAll(/(?:20\d\d-)(\d\d)-(\d\d)|(\d{1,2})月(\d{1,2})日/g)]
        .some(m=>!dates[0].endsWith((m[1]||m[3]).padStart(2,'0')+'-'+(m[2]||m[4]).padStart(2,'0')) &&
          !/关注|开售|放票|开抢|起售/.test(text.slice(m.index!+m[0].length,m.index!+m[0].length+6)));
      if (outdated(booking.when)) booking.when='计划游览 '+slot+'，放票时间与可约时段待核。';
      if (outdated(booking.strategy)) booking.strategy='请通过'+(booking.channel||'场馆官方渠道')+'核对 '+slot+' 的入场要求。';
      for (const o of booking.options) if (o.selected && outdated(o.appliesTo) && o.priceType!=='page') {
        o.appliesTo='计划游览 '+slot+'，当日适用条件待核。';
      }
    }
    const info=venueInfo(name,sources);
    if (info.conflicting) continue;
    if (draft.childAges?.length) continue;
    const approved=booking.options.filter(o=>o.selected);
    const option=approved[0];
    if (approved.length!==1 || option.price!==null || (option.priceIssue && option.priceIssue!=='product_mismatch') || option.priceOrigin) continue;
    const ids=[...option.sourceIds,...booking.sourceIds];
    const {fare,free}=venueInfo(name,sources.filter(s=>ids.includes(s.id)));
    // Replace a rejected page claim only with independently cited regular
    // adult pricing and only for the exact named venue, never a bundle.
    if (option.priceIssue==='product_mismatch' && (!fare || free || !visits.length ||
        !option.name.startsWith(name) || option.priceBasis!=='person' ||
        !/^(?:全价门票|全价票|成人票|全票)$/.test(option.name.slice(name.length).trim()))) continue;
    if (/免费(?:参观|入园|入馆|预约)$/.test(option.name) && !fare && !/特展|讲解|优惠|儿童|老人/.test(option.name)) {
      if (!free || info.fare || !ids.includes(free.sourceId)) continue;
      option.price=0;
      option.priceType='estimate';
      option.priceBasis='person';
      option.evidence=free.text;
      if (!option.sourceIds.includes(free.sourceId)) option.sourceIds.push(free.sourceId);
      option.appliesTo='常规入场按免费估算，预约要求与另收费项目待核。';
      continue;
    }
    const ticket=option.name.replace(/(?:全价成人门票|成人全价票|全价门票|成人门票|成人票|全价票|全票)$/,'').trim();
    if (!fare || ticket===option.name.trim() || (ticket && (ticket.length<2 || !name.includes(ticket))) ||
        !ids.includes(fare.sourceId)) continue;
    if(option.priceIssue) option.detail=option.detail.replace(/[^。]*暂不入账。?/g,'');
    delete option.priceIssue;
    option.price=fare.amount;
    option.priceType='estimate';
    option.priceBasis='person';
    option.evidence=fare.text;
    option.appliesTo='按已读全价票估算，出行日票价、预约与余票待核。';
    if (!option.sourceIds.includes(fare.sourceId)) option.sourceIds.push(fare.sourceId);
  }
}

export function admissionChecks(plan:TravelPlan,sources:readonly Source[], now=Date.now()) {
  const checks:Check[]=[];
  for (const day of plan.days) for(const item of day.items) {
    if(item.category!=='sight') continue;
    const booking=plan.bookings.find(b=>b.category==='ticket' && b.id===item.bookingId);
    const name=booking?ticketVenue(booking):item.location;
    const {closed,hours}=venueInfo(name,sources,now);
    const weekday='日一二三四五六'[new Date(day.date+'T00:00:00Z').getUTCDay()];
    const shut=closed && new RegExp('(?:每)?(?:周|星期)['+(weekday==='日'?'日天':weekday)+'](?:全天)?(?:闭馆|休馆|闭园)').test(closed.text);
    const cutoff=hours?.text.match(/(\d{1,2}:\d\d)\s*停止入[馆园场]/)?.[1]?.padStart(5,'0');
    const times=hours?.text.match(/(\d{1,2}:\d\d)\s*[-至—~]\s*(\d{1,2}:\d\d)/);
    const outside=times && !/分段|午休|上午.*下午|旺季|淡季/.test(hours!.text) &&
      (item.start<times[1].padStart(5,'0') || item.end>times[2].padStart(5,'0'));
    if (shut || outside || (cutoff && item.start>=cutoff)) checks.push({
      severity:'warning',code:'venue_schedule_risk',scope:booking?.id || day.date+':'+item.start,
      message:day.date+' '+name+' · '+(shut?'可能遇到例行闭馆':outside?'安排超出常规开放时间 '+times![0]:'计划抵达时可能已停止入场')+'，请核对当日公告或调整时段。'});
  }
  return checks;
}


// Only split a short wait out of an unreserved visit. Preserve every
// subsequent start time and leave tight or ambiguous visits for review.
export function separateOpeningWait(plan:TravelPlan,draft:TripDraft,sources:readonly Source[]) {
  if (draft.fixedCommitments?.length) return;
  const toMinute=(s:string)=>Number(s.slice(0,2))*60+Number(s.slice(3));
  for(const day of plan.days) {
    for (const item of [...day.items]) {
      if (item.category!=='sight'||!item.bookingId||item.ticketAdmission||item.scheduleEdited==='explicit'||day.items.length>=20) continue;
      const booking=plan.bookings.find(b=>b.id===item.bookingId && b.category==='ticket');
      if(!booking || /已订|已购|已预约|场次|分时/.test(booking.when+item.description)) continue;
      const info=venueInfo(ticketVenue(booking),sources);
      if(info.closed || !info.hours || /分段|午休|旺季|淡季|上午.*下午/.test(info.hours.text)) continue;
      const times=info.hours.text.match(/(\d{1,2}:\d\d)\s*[-至—~]\s*(\d{1,2}:\d\d)/);
      if(!times) continue;
      const opening=times[1].padStart(5,'0');
      const wait=toMinute(opening)-toMinute(item.start);
      if(!(wait>0 && wait<=30 && toMinute(item.end)-toMinute(opening)>=90 && item.end<=times[2].padStart(5,'0'))) continue;
      day.items.splice(day.items.indexOf(item),0,{category:'rest',start:item.start,end:opening,
        title:'等候开馆',location:item.location,description:'按常规开放时间预留，入场以当日公告为准。',transport:'',cost:0,sourceIds:[info.hours.sourceId]});
      item.start=opening;
    }
  }
}

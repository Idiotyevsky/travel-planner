import {Type} from 'typebox';
import type {NoteEvidence} from './xhs-research';

export const studyLevels = {
  quick: {label:'快速', searches:3, max:5, rounds:6, comments:3, images:1, seconds:105},
  standard: {label:'标准', searches:8, max:15, rounds:12, comments:5, images:2, seconds:300},
  deep: {label:'深度', searches:15, max:30, rounds:20, comments:8, images:3, seconds:600},
};
export type StudyDepth=keyof typeof studyLevels;
export function studyDepth(policy?:import('./types').Settings['apiPolicy']):StudyDepth {
  return policy==='economy'?'quick':policy==='thorough'?'deep':'standard';
}

export type Stance='推荐'|'劝退'|'提醒'|'中性';
export type Finding={place:string;stance:Stance;quote:string;kind:'正文'|'评论'};
export const finishParams=Type.Object({
  findings:Type.Array(Type.Object({
    id:Type.String(),place:Type.String({minLength:2,maxLength:30}),
    stance:Type.Union(['推荐','劝退','提醒','中性'].map(s=>Type.Literal(s))),
    quote:Type.String({minLength:4,maxLength:100,description:'从正文或一条评论逐字复制含地名和实际体验的连续片段，不改写。'}),
  }),{maxItems:18}),
});

const compact=(s:string)=>s.replace(/\s/g,'');
const avoid=/不推荐|不建议|不值得|没必要|没意思|别去|避雷|踩雷|不如不去|劝退|可以不去|浪费时间|不要去/;
const caution=/拥挤|人挤人|排队|闭馆|预约|施工|太贵|商业化|尽量|注意|绕路/;
const useful=/推荐|值得|适合|必去|喜欢|惊艳|宝藏|好逛|很美|不要错过|最爱|超美|好看|很棒|绝美|必看|别错过/;
const question=/[?？]|[吗么呢][，。！；、,!.\s]*$|值不值得|推不推荐|是不是|要不要去|建议不建议/;

function placeSentence(text:string,pos:number,size:number){
  const before=text.slice(Math.max(0,pos-22),pos).split(/[。！？!?；;\n]/).pop()||'';
  const after=text.slice(pos,pos+size+40).split(/(?<=[。！？!?；;\n])/)[0];
  // Keep the quote verbatim when either window boundary bisects an emoji.
  return (before+after).replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/g,'').trim();
}

// Prefer concrete travel advice over navigation, addresses and promotional text.
// Stay inside one sentence and always return a verbatim excerpt.
export function placeExcerpt(text:string,name:string){
  if(!name)return '';
  let best='',score=-1;
  for(let i=text.indexOf(name);i>=0;i=text.indexOf(name,i+name.length)){
    const line=placeSentence(text,i,name.length);
    if(/兑换码|优惠券|扫码领取|版权声明|登录注册|联系我们|友情链接|隐私政策|下载客户端/.test(line))continue;
    const rank=avoid.test(line)?5:caution.test(line)?4:/顺路|步行|分钟|小时|建议|早上|上午|下午|傍晚|排队|游览|交通|换乘/.test(line)?3:useful.test(line)?2:line.length>=name.length+4?1:0;
    if(rank>score){best=line;score=rank}
  }
  return best;
}

// Only text on the page can be displayed as a quote. A model cannot supply a URL.
export function recordFinding(note:NoteEvidence,place:string,quote:string,stance:string){
  if(!['推荐','劝退','提醒','中性'].includes(stance)||place.length<2||!quote.includes(place)||quote.length<4||quote.length>100)return;
  const haystack=[note.body,...note.comments];
  const index=haystack.findIndex(text=>text.includes(quote));
  if(index<0)return;
  const text=haystack[index];
  const target=text.indexOf(quote)+quote.indexOf(place);
  const left=quote.slice(0,quote.indexOf(place)).split(/[。！？!?；;\n]/).pop()||'';
  const right=quote.slice(quote.indexOf(place)).split(/(?<=[。！？!?；;\n])/)[0];
  quote=left+right;
  const start=target-left.length;
  // Guard against quoting just the positive half of e.g. “不推荐西街”.
  const before=text.slice(Math.max(0,start-5),start).split(/[，。！、？；\n]/).pop()||'';
  const after=text.slice(start+quote.length,start+quote.length+6).split(/[，。！、？；\n]/)[0];
  const context=before+quote+after;
  if(avoid.test(context)&&!avoid.test(quote))quote=context;
  const rating=question.test(context.trim())||/^[?？]/.test(text.slice(start+quote.length).trimStart())?'中性':
    avoid.test(quote)?'劝退':stance==='推荐'&&caution.test(quote)?'提醒':
    stance==='推荐'&&!useful.test(quote)?'中性':stance as Stance;
  const facts=note.findings??=[];
  if(!facts.some(f=>f.place===place&&f.quote===quote)){
    facts.push({place,stance:rating,quote,kind:index===0?'正文':'评论'});
  }
}

export function similarText(a:string,b:string){
  const clean=(v:string)=>compact(v).replace(/[^\p{L}\p{N}]/gu,'').slice(0,1100);
  const x=clean(a),y=clean(b);
  if(x===y)return true;
  if(Math.min(x.length,y.length)<40)return false;
  const grams=(s:string)=>new Set(Array.from({length:s.length-5},(_,i)=>s.slice(i,i+6)));
  const A=grams(x),B=grams(y);
  let same=0;
  for(const part of A)if(B.has(part))same++;
  return same/Math.max(A.size,B.size)>.78;
}

export type RelatedNote={title:string;url:string;excerpt:string;stance:Stance;kind:'正文'|'评论'};
export function relatedNotes(name:string,ids:string[]|undefined,notes:NoteEvidence[],normalize:(s:string)=>string=s=>s){
  const matches:RelatedNote[]=[];
  if(name.length<2)return matches;
  const seen=new Set<string>();
  for(const note of notes){
    const facts=note.findings?.filter(f=>normalize(f.place)===name) || [];
    const add=(excerpt:string,stance:Stance,kind:RelatedNote['kind'])=>{
      const k=compact(excerpt);
      if(seen.has(k))return;
      seen.add(k);
      matches.push({title:note.title,url:note.url,excerpt,stance,kind});
    };
    // Preserve conflicting observations even if the curator omits a negative source ID.
    for(const f of facts)add(f.quote,f.stance,f.kind);
    // A batch can end at a login prompt before the agent reports its findings.
    // Only infer a dissenting comment when it explicitly names the place.
    if(!facts.some(f=>f.stance==='劝退'&&f.kind==='评论')){
      for(const comment of note.comments){
        const clause=comment.split(/(?<=[，。！；、？?,!;\n])/).find(part=>{
          const i=part.indexOf(name);
          if(i<0||question.test(part.trim()))return false;
          const left=part.slice(0,i).trimEnd();
          const right=part.slice(i+name.length).trimStart();
          return (/(?:不推荐|不建议去|没必要去|别去|不要去|劝退)$/.test(left)&&!/^(?:旁|附近|周边|里|的)/.test(right))
            || /^(?:我|真的|个人|完全|真心|非常|很|就|也|并|太)*(?:不推荐|不建议去|不值得|没必要去|可以不去|踩雷|没意思|劝退)/.test(right);
        });
        if(clause){
          const pos=comment.indexOf(clause)+clause.indexOf(name);
          add(placeSentence(comment,pos,name.length),'劝退','评论');
          break;
        }
      }
    }
    if(facts.length)continue;
    const excerpt=placeExcerpt(note.body,name);
    if(!excerpt)continue;
    const pos=note.body.indexOf(excerpt)+excerpt.indexOf(name);
    const clause=note.body.slice(Math.max(0,pos-8),pos).split(/[。！？，；、\n]/).pop()+
      note.body.slice(pos,pos+26).split(/(?<=[。！?？；、，\n])/)[0];
    if(question.test(clause.trim())){
      if(ids?.includes(note.id))add(excerpt,'中性','正文');
    }else if(avoid.test(clause))add(excerpt,'劝退','正文');
    else if(ids?.includes(note.id)){
      add(excerpt,caution.test(clause)?'提醒':useful.test(clause)?'推荐':'中性','正文');
    }
  }
  return matches;
}

export function travelSignal(sources:RelatedNote[]){
  const count=(s:Stance)=>new Set(sources.filter(r=>r.stance===s).map(r=>r.url)).size;
  const positive=count('推荐'),negative=count('劝退');
  const issue=sources.find(r=>r.stance==='劝退')||sources.find(r=>r.stance==='提醒');
  const label=positive&&negative?'评价不一':negative?'有劝退意见':issue?'有出行提醒':positive>=2?'多篇推荐':'';
  // Keep a single enthusiastic list from outweighing preference, geography or must-visits.
  const weight=negative>positive?-1:positive>=2&&!negative?1:0;
  return {positive,negative,label,weight,issue};
}


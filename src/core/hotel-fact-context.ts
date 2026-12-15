import type {HotelFact} from './hotel-decision-schema';
import {hotelDimensions} from './hotel-decision-schema';
import type {Source} from './types';

/** Reserve evidence for every property and dimension before adding duplicate passages. */
export function hotelFactContext(facts:HotelFact[],sources:Source[],limit:number) {
 const rank=(f:HotelFact)=>f.dimension==='price'?100:f.text.startsWith('地址：')?95:f.dimension==='quality'&&/不隔音|隔音差|噪音|卫生差|异味|虫|脏|吵/.test(f.quote)?92:f.dimension==='policy'&&/入住时间|收费说明|年龄限制|仅接待|不可取消/.test(f.quote)?90:f.scope==='room'?85:40;
 const keys=[...new Set(facts.map(f=>f.candidateKey))],groups=keys.flatMap(key=>hotelDimensions.map(d=>facts.filter(f=>f.candidateKey===key&&f.dimension===d).sort((a,b)=>rank(b)-rank(a))));
 const order:HotelFact[]=[];
 for(let i=0;i<Math.max(0,...groups.map(g=>g.length));i++)for(const group of groups)if(group[i])order.push(group[i]);
 const keywords={price:/价格|单价|估算/,location:/地址：|地址|位于|步行/,room:/房间详情|可住|床|卫浴/,quality:/不隔音|隔音差|噪音|卫生差|异味|虫|脏|吵|卫生|干净|点评/,policy:/入住时间|收费说明|年龄限制|仅接待|不可取消|退改|押金/,amenity:/早餐|洗衣|停车|电梯/};
 let used=0;
 return order.flatMap(fact=>{
  const at=fact.text.search(keywords[fact.dimension]),start=Math.max(0,at-70),text=(start?'…':'')+fact.text.slice(start,start+300)+(start+300<fact.text.length?'…':'');
  const source=sources.find(s=>s.id===fact.sourceId);
  const brief={id:fact.id,candidateKey:fact.candidateKey,dimension:fact.dimension,text,sourceId:fact.sourceId,scope:fact.scope,observedAt:fact.observedAt,applicability:source?.hotelContext};
  const size=JSON.stringify(brief).length;if(used+size>limit)return [];used+=size;return [brief];
 });
}

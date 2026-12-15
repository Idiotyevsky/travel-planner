import type { Source } from './types';
import { factValidity } from './evidence-freshness';

/** Verbatim spans remain in local source snapshots. Send selected spans and a source
 * directory, without image URLs or unrelated page chrome, to the model. */
export function evidencePassages(content: string, limit = 4000, focus: string[] = []): string[] {
  if (content.length <= limit) return [content];
  const pattern = /[¥￥]|\d+(?:\.\d+)?\s*元|票价|兑换率|Exchange rate|Price Per Person|地址|坐落|平城区|距.*(?:站|公里|米)|卫生|隔音|噪音|点评|房型|早餐|税费|取消|退改|退票|预约|门票|营业|开放|入住|退房|到达|出发|发车|末班|闭馆|\d{1,2}:\d{2}/i;
  const matches = [...content.matchAll(/[^\n。！？]{1,600}[\n。！？]?/g)];
  const raw = matches.length ? matches.map(match=>match[0]) : [content];
  // Plain-text extraction puts table headers and numeric cells on separate
  // lines. Keep the following cells with their header, not orphaned below the
  // relevance cutoff. These are verbatim spans, not generated price facts.
  const chunks:string[]=[];
  for(let index=0;index<raw.length;index++){
    let text=raw[index];const start=matches[index]?.index ?? 0;
    if(/每位票价|每人票价|收费表|Price Per Person|Admission Fees/i.test(text)){
      let following=0;
      while(index+1<raw.length && following<12 && text.length+raw[index+1].length<600){
        if(/适用人士|Applicable Person|备注|Remarks/i.test(raw[index+1]))break;
        index++;text=content.slice(start,(matches[index]?.index ?? 0)+raw[index].length);following++;
      }
    }
    chunks.push(text);
  }
  const ranked = chunks.map((text, index) => ({ text, index, score: (pattern.test(text) ? 3 : 0) + (/每位票价|每人票价|收费表|Price Per Person|Admission Fees|兑换率|Exchange rate/i.test(text) ? 4 : 0) + (focus.some(word => word.length >= 2 && text.includes(word)) ? 2 : 0) + (index === 0 ? 1 : 0) })).sort((a, b) => b.score - a.score || a.index - b.index);
  const selected: typeof ranked = []; let used = 0;
  for (const chunk of ranked) { if (used >= limit) break; const text = chunk.text.slice(0, limit - used); selected.push({ ...chunk, text }); used += text.length; }
  return selected.sort((a, b) => a.index - b.index).map(chunk => chunk.text);
}
export function evidenceContext(sources: Source[], totalChars = 24000, focus: string[] = []) {
  // The source archive retains every receipt. Repeated snapshots of the same
  // URL need not each take a share of the overview's limited context.
  const snapshots=new Map<string,Source>();
  for(const source of sources){
    if (source.kind === 'weather') continue;
    const key=source.url || source.id,prior=snapshots.get(key);
    if(!prior || source.state==='read' && prior.state!=='read' || source.state===prior.state && Date.parse(source.queriedAt)>Date.parse(prior.queriedAt))snapshots.set(key,source);
  }
  const ranked = [...snapshots.values()].sort((a,b) => {
    const score = (s: Source) => (s.state === 'read' ? 10 : 0) + focus.filter(word => word.length >= 2 && `${s.title} ${s.excerpt}`.includes(word)).length;
    return score(b)-score(a);
  });
  const relevant = ranked.filter(source => source.state === 'read');
  const perSource = Math.min(4000, Math.floor(totalChars / Math.max(1, relevant.length)));
  const entries = ranked.map(source => ({
    id: source.id, title: source.title.slice(0,160), url: source.url, queriedAt: source.queriedAt, kind: source.kind, state: source.state,
    validity: factValidity(source, source.kind === 'map' ? 'coordinates' : 'price'),
    scope: '网页展示内容；未自动证明指定出行日、人数、间数或产品适用。过期资料仅作线索，不作为当前报价。',
    excerpt: source.excerpt.slice(0, 160),
    passages: source.state === 'read' && source.content ? evidencePassages(source.content, perSource, focus) : [],
    fullTextStored: !!source.content,
    images: source.images?.slice(0, 3).map(image => ({ id: image.id, reference: `${source.id}:${image.id}`, caption: image.caption?.slice(0,120), kind: image.kind })),
    places: source.places?.slice(0, 5),
  }));
  // Budget the serialized directory, metadata and passages together. Full sources stay on disk.
  const result: typeof entries = []; let used = 2;
  const share = Math.max(400, Math.floor(totalChars / Math.max(1, relevant.length)));
  for (const entry of entries) {
    let cap = perSource;
    while (JSON.stringify(entry).length > share && cap > 0) {
      cap = Math.floor(cap / 2);
      entry.passages = evidencePassages(entry.passages.join('\n'), cap, focus);
    }
    const length = JSON.stringify(entry).length + (result.length ? 1 : 0);
    if (used + length > totalChars) continue;
    result.push(entry); used += length;
  }
  return result;
}

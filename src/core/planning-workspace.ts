import { z } from 'zod';
import { activeClues } from './trip-research';
import type { Source, TripDraft } from './types';

// Views on the run's existing documents. No second store or copies of credentials.
export const workspaceTool = {
  type:'function', function:{
    name:'search_workspace',
    description:'按关键词查本趟已读正文和游客笔记，尽量复用已有证据。笔记只作线索，不能证明价格或可订性。',
    parameters:{type:'object',properties:{query:{type:'string',maxLength:80}},required:['query'],additionalProperties:false},
  },
};

export function searchWorkspace(draft: TripDraft, sources: Source[], input: unknown) {
  const {query}=z.object({query:z.string().trim().min(1).max(80)}).parse(input);
  const text = query.toLowerCase();
  const passages = sources.flatMap(source=>{
    if(source.state!=='read') return [];
    const body=source.content||source.excerpt;
    const pos=body.toLowerCase().indexOf(text);
    if(pos<0&&!source.title.toLowerCase().includes(text))return [];
    return [{id:source.id,title:source.title.slice(0,120),kind:source.kind,observed:source.queriedAt,
      passage:body.slice(Math.max(0,pos-100),pos+260)}];
  }).slice(-8);
  const clues=activeClues(draft).filter(c=>(c.city+c.place+c.excerpt).toLowerCase().includes(text))
    .slice(0,6).map(({city,place,topic,excerpt})=>({city,place,topic,excerpt}));
  return {passages,clues};
}

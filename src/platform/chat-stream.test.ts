import {expect,it} from 'vitest';
import {chatCollector} from './bridge';
it('streams visible text only and joins tool fragments',()=>{
  const seen:string[]=[];
  const out=chatCollector(text=>seen.push(text));
  out.push({choices:[{delta:{reasoning_content:'private'}}]});
  out.push({choices:[{delta:{content:'你'}}]});
  out.push({choices:[{delta:{content:'好',tool_calls:[{index:0,id:'a',function:{name:'search_web',arguments:'{'}}]}}]});
  out.push({choices:[{delta:{tool_calls:[{index:0,function:{arguments:'}'}}]},finish_reason:'tool_calls'}]});
  expect(seen).toEqual(['你','你好']);
  expect(out.result().choices[0].message.tool_calls?.[0].function.arguments).toBe('{}');
});
it('rejects truncated replies',()=>expect(()=>chatCollector(()=>{}).result()).toThrow());

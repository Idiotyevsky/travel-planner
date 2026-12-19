import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {it,expect} from 'vitest';
const script=readFileSync('src-tauri/src/browser/xiaohongshu.js','utf8');
function inspect(body:string,path='/search_result',keyword=''){
  const link={getAttribute:()=>'/explore/0123456789abcdef'};
  const card={getClientRects:()=>[1],querySelector:(s:string)=>s.startsWith('a[href')?null:s.startsWith('a.cover[')?link:
    s.startsWith('a.cover img')?{getAttribute:()=> 'https://examplexhscdn.com/1.jpg'}:
    {innerText:s.includes('like-wrapper')?'1.2万':'泉州慢游攻略'}};
  const document={title:'搜索',readyState:'complete',body:{innerText:body},querySelectorAll:(s:string)=>s.startsWith('section.note-item')?[card,card]:[]};
  return runInNewContext('('+script+')({phase:"results",keyword})',{keyword,document,URL,location:new URL('https://www.xiaohongshu.com'+path),getComputedStyle:()=>({})});
}
it('reads only visible search cards, deduplicates and restricts cover hosts',()=>{
  const result=inspect('');
  expect(result.status).toBe('discovered');
  expect(result.items).toHaveLength(1);
  expect(result.items[0]).toMatchObject({title:'泉州慢游攻略',likes:12000,coverUrl:null});
});
it('stops before reading gated results and ignores unrelated pages',()=>{
  expect(inspect('扫码登录')).toEqual({status:'takeover'});
  expect(inspect('操作过于频繁，请稍后重试')).toEqual({status:'blocked'});
  expect(inspect('访问异常，请完成安全验证')).toEqual({status:'takeover'});
  expect(inspect('','/explore')).toMatchObject({status:'loading',reason:'redirect'});
});

it('rejects stale results from the previous keyword',()=>{
  expect(inspect('','/search_result?keyword=杭州','泉州')).toMatchObject({status:'loading',reason:'previous'});
  expect(inspect('','/search_result?keyword=泉州','泉州').status).toBe('discovered');
});

it('reads only the selected note, stopping on a login wall',()=>{
  const location=new URL('https://www.xiaohongshu.com/search_result/0123456789abcdef/');
  const root={getClientRects:()=>[1],querySelector:()=>({innerText:'开元寺适合慢慢游览'}),querySelectorAll:()=>[]};
  const document={title:'笔记',readyState:'complete',body:{innerText:''},querySelectorAll:(s:string)=>s.startsWith('#noteContainer')?[root]:[]};
  const inspect=(keyword:string)=>runInNewContext('('+script+')({phase:"note",keyword})',{keyword,document,URL,location,getComputedStyle:()=>({})});
  expect(inspect(location.href)).toMatchObject({status:'read',body:'开元寺适合慢慢游览'});
  expect(inspect(location.href.replace('abcdef','123456')).body).toBeUndefined();
  document.body.innerText='扫码登录';
  expect(inspect(location.href)).toEqual({status:'takeover'});
});

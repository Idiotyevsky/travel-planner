import {it,expect,vi} from 'vitest';
import {createNoteTools,evidenceFor,noteLink} from './xhs-research';
import {discoverXiaohongshuNotes} from './xiaohongshu';
import type {Settings} from './types';
const page=vi.hoisted(()=>vi.fn());
vi.mock('../platform/bridge',()=>({desktop:true,request:vi.fn(),
  bridge:(_command:string,args:Record<string,unknown>,signal:AbortSignal)=>page(args.action,args.keyword,args.limit,signal,args.handoff)}));

const link='https://www.xiaohongshu.com/search_result/0123456789abcdef?xsec_token=abc&other=tracking';
const settings={provider:'deepseek',model:'deepseek-chat',hasKey:true} as Settings;
it('limits browsing to the current shortlist, keeps access parameters local and cites only real mentions',async()=>{
  expect(noteLink(link.replace('.com/','.com.example/'))).toBeUndefined();
  expect(noteLink(link.replace('search_result','user'))).toBeUndefined();
  page.mockResolvedValueOnce({status:'discovered',items:[{title:'泉州',url:link}]}).mockResolvedValueOnce({status:'read',body:'来泉州游览开元寺和西街。',comments:['尽量早到']});
  const {tools,result:{notes}}=createNoteTools('泉州',settings,new AbortController().signal,'standard');
    const [search,read,comments]=tools;
    expect(JSON.stringify(await search.execute('',{query:'寺庙'}))).not.toContain('xsec');
    await read.execute('',{id:link});
    expect(page).toHaveBeenCalledTimes(1);
    await read.execute('',{id:'N1'});
    expect(JSON.stringify(await comments.execute('',{id:'N1'}))).toContain('尽量早到');
  expect(page.mock.calls[1][1]).toContain('xsec_token=abc');
  expect(JSON.stringify(notes)).not.toContain('xsec');
  expect(evidenceFor('西街',['N1'],notes)).toHaveLength(1);
  expect(evidenceFor('西街',['N2'],notes)).toHaveLength(0);
  expect(evidenceFor('其他',['N1'],notes)).toHaveLength(0);
});
it('跨主题交错读选中的笔记，遇验证时保留前两篇正文给顾问',async()=>{
  const make=(n:number)=>({url:link.replace('0123456789abcdef','0123456789abcde'+n),title:'笔记'+n});
  page.mockReset()
    .mockResolvedValueOnce({status:'discovered',items:[make(1),make(2),make(3)]})
    .mockResolvedValueOnce({status:'discovered',items:[make(4),make(5)]})
    .mockResolvedValueOnce({status:'read',body:'古城的西街傍晚人多。'})
    .mockResolvedValueOnce({status:'read',body:'海边的洛阳桥适合散步。'})
    .mockResolvedValueOnce({status:'takeover'});
  const {tools,result}=createNoteTools('泉州',settings,new AbortController().signal,'standard');
  await tools[0].execute('',{query:'古城',also:['海边']});
  const output=await tools[1].execute('',{id:'N1',others:['N2','N3','N5']});
  expect(result.notes.map(n=>n.id)).toEqual(['N1','N5']);
  expect(result.needsLogin).toBe(true);
  expect(JSON.stringify(output.content)).toContain('洛阳桥');
  expect(JSON.stringify(output.content)).not.toContain('xsec_token');
  expect(page).toHaveBeenCalledTimes(5);
});

it('手动接管同一笔记，恢复后接着读余下批次，验证窗口标识不会传给模型',async()=>{
  const challenge={status:'takeover',handoff:'xhs-discover-81'};
  const cards=[1,2,3].map(i=>({title:'笔记'+i,url:link.replace(/abcdef/,'abcde'+i)}));
  page.mockReset().mockResolvedValueOnce({status:'discovered',items:cards})
    .mockResolvedValueOnce({status:'read',body:'第一篇介绍开元寺的石塔。'})
    .mockResolvedValueOnce(challenge).mockResolvedValueOnce({status:'opened'})
    .mockResolvedValueOnce(challenge).mockResolvedValueOnce({status:'opened'})
    .mockResolvedValueOnce({status:'read',body:'第二篇去逛了西街和钟楼。'})
    .mockResolvedValueOnce({status:'read',body:'第三篇去洛阳桥看了海。'});
  const calls:boolean[]=[];
  const {tools,result}=createNoteTools('泉州',settings,new AbortController().signal,'standard',undefined,[],async r=>{
    expect(r.readCount).toBe(1);
    expect(r.title).toContain('笔记2');
    calls.push(r.repeated);
    await r.show();
    return 'continue';
  });
  await tools[0].execute('',{query:'老城'});
  const output=await tools[1].execute('',{id:'N1',others:['N2','N3']});
  expect(calls).toEqual([false,true]);
  expect(page.mock.calls.map(args=>args[0])).toEqual(['discover','read','read','reveal','read','reveal','read','read']);
  expect(page.mock.calls[4][1]).toBe(page.mock.calls[2][1]);
  expect(page.mock.calls[6][4]).toBe('xhs-discover-81');
  expect(result).toMatchObject({attempted:3,searched:1,needsLogin:false});
  expect(result.notes.map(n=>n.id)).toEqual(['N1','N2','N3']);
  expect(JSON.stringify(output)).not.toMatch(/xsec_token|xhs-discover/);
});

it('搜索时关闭验证窗可重新打开，跳过时销毁临时页并停止小红书',async()=>{
  page.mockReset().mockResolvedValueOnce({status:'takeover',handoff:'xhs-discover-1'})
    .mockResolvedValueOnce({status:'unknown'}).mockResolvedValueOnce({status:'opened'}).mockResolvedValueOnce({status:'opened'});
  const {tools,result}=createNoteTools('泉州',settings,new AbortController().signal,'quick',undefined,[],async r=>{
    await r.show();
    return 'skip';
  });
  await tools[0].execute('',{query:'老城',also:['古寺']});
  await tools[0].execute('',{query:'西街'});
  expect(result.needsLogin).toBe(true);
  expect(page.mock.calls.map(args=>args[0])).toEqual(['discover','reveal','open','dismiss']);
});

it('调研取消后不能重新读取验证页',async()=>{
  const controller=new AbortController();
  page.mockReset().mockResolvedValueOnce({status:'takeover',handoff:'xhs-discover-2'}).mockResolvedValueOnce({status:'opened'});
  const {tools}=createNoteTools('泉州',settings,controller.signal,'quick',undefined,[],async()=>{
    controller.abort();
    return 'continue';
  });
  await tools[0].execute('',{query:'古城'});
  expect(page.mock.calls.map(args=>args[0])).toEqual(['discover','dismiss']);
});

it('手账补查可恢复同一关键词和结果数量',async()=>{
  page.mockReset().mockResolvedValueOnce({status:'takeover',handoff:'xhs-discover-5'})
    .mockResolvedValueOnce({status:'discovered',items:[{title:'城中漫步',url:link}]});
  const found=await discoverXiaohongshuNotes('泉州 西街',5,new AbortController().signal,async()=> 'continue');
  expect(found.items[0].title).toBe('城中漫步');
  expect(page.mock.calls[1]).toEqual(['discover','泉州 西街',5,undefined,'xhs-discover-5']);
});

it('stops all later searches in a batch on verification',async()=>{
  page.mockReset().mockResolvedValue({status:'takeover'});
  const {tools,result}=createNoteTools('泉州',settings,new AbortController().signal,'standard');
    await tools[0].execute('',{query:'寺庙'});
    await tools[0].execute('',{query:'古城'});
  expect(result.needsLogin).toBe(true);
  expect(page).toHaveBeenCalledTimes(1);
});

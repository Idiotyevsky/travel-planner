import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { expect, it } from 'vitest';

const script = readFileSync('src-tauri/src/browser/dianping.js','utf8');
const name = '绿茶餐厅(杭州湖滨in77店)';
function inspect(title=name, price='人均：¥65', body='', path='/shop/test', phase='continue') {
  const fields:Record<string,string[]> = { 'h1.shop-name':[title], '#avgPriceTitle':[price], '#comment_score':['4.5分'], '.recommend-name':['龙井虾仁(18)','东坡肉','东坡肉'] };
  const document = {body:{innerText:body},title:'大众点评',readyState:'complete',querySelectorAll:(selector:string)=>
    (fields[selector.split(',')[0]]||[]).map(innerText=>({innerText,getClientRects:()=>[1]}))};
  return runInNewContext('('+script+')(args)',{document,location:new URL('https://www.dianping.com'+path),args:{phase,city:'杭州',name},getComputedStyle:()=>({visibility:'visible'})});
}
it('reads only the matched restaurant fields',()=>{
  expect(inspect()).toEqual({status:'matched',deals:[],rating:4.5,price:65,dishes:['龙井虾仁','东坡肉']});
  expect(inspect(name,'¥\\uE001')).toMatchObject({price:null});
  expect(inspect('绿茶餐厅(南京店)')).toEqual({status:'mismatch'});
});
it('leaves verification and account pages to the user',()=>{
  expect(inspect(name,'','请完成验证')).toEqual({status:'takeover'});
  expect(inspect(name,'','','/login')).toEqual({status:'takeover'});
  expect(inspect(name,'','','/member/123')).toEqual({status:'manual'});
  expect(inspect(name,'','请登录/注册','/','check')).toEqual({status:'signed_out'});
  expect(inspect(name,'','','/','check')).toEqual({status:'unknown'});
  // New React homepage account slot between 关于我们 and 去APP查看
  const signedDoc = {
    body: { innerText: '上海 关于我们\n旅行者小陈\n去APP查看' },
    title: '上海美食-大众点评',
    readyState: 'complete',
    querySelectorAll: (s: string) => s === '#myInput' ? [{ innerText: '', getClientRects: () => [1] }] : [],
  };
  expect(runInNewContext('('+script+')(args)', {
    document: signedDoc,
    location: new URL('https://www.dianping.com/'),
    args: { phase: 'check', city: '', name: '' },
    getComputedStyle: () => ({ visibility: 'visible' }),
  })).toEqual({ status: 'signed_in' });
  const signedOutSlotDoc = { ...signedDoc, body: { innerText: '上海 关于我们\n登录/注册\n去APP查看' } };
  expect(runInNewContext('('+script+')(args)', {
    document: signedOutSlotDoc,
    location: new URL('https://www.dianping.com/'),
    args: { phase: 'check', city: '', name: '' },
    getComputedStyle: () => ({ visibility: 'visible' }),
  })).toEqual({ status: 'signed_out' });
});
it('keeps a similar branch tentative and opens only the exact one',()=>{
  const label='绿茶餐厅(云栖竹径·湖滨银泰in77店)';
  const href='https://www.dianping.com/shop/abc';
  const link={href,innerText:label,getClientRects:()=>[1],closest:()=>({innerText:label+' 2331 条评价 | 人均 ￥78'})};
  const document={body:{innerText:''},title:'杭州绿茶餐厅相关搜索结果推荐-大众点评网',querySelectorAll:(s:string)=>s.includes('/shop/')?[link]:[]};
  let opened='';
  const location={protocol:'https:',hostname:'www.dianping.com',pathname:'/search/keyword/3/test',assign:(url:string)=>{opened=url;}};
  const search=(query:string)=>runInNewContext('('+script+')(args)',{document,location,URL,args:{name:query,city:'杭州市',phase:'results'},getComputedStyle:()=>({visibility:'visible'})});
  expect(search('绿茶餐厅(杭州湖滨in77C2区店)')).toEqual({status:'candidate',label,price:78,reviews:2331});
  expect(opened).toBe('');
  expect(search(name)).toMatchObject({status:'navigating',price:78});
  expect(search(label)).toMatchObject({status:'navigating',price:78});
  expect(opened).toBe(href);
});
it('routes tourist cities directly and discovers top-rated restaurants in discover mode', () => {
  let targetUrl = '';
  const loc = { protocol: 'https:', hostname: 'www.dianping.com', pathname: '/', assign: (u: string) => { targetUrl = u; } };
  const docHome = { body: { innerText: '上海 [更换]' }, title: '上海美食-大众点评', readyState: 'complete', querySelectorAll: () => [] };
  const sw = runInNewContext('(' + script + ')(args)', { document: docHome, location: loc, URL, args: { phase: 'discover', city: '泉州市', name: '西街 闽南菜', discover: true }, getComputedStyle: () => ({ visibility: 'visible' }) });
  expect(sw).toEqual({ status: 'switching' });
  expect(targetUrl).toBe('https://www.dianping.com/quanzhou');

  const rowLink = {
    href: 'https://www.dianping.com/shop/qz123',
    innerText: '斯丹姜母鸭(西街店)',
    getClientRects: () => [1],
    closest: () => ({ innerText: '斯丹姜母鸭(西街店) 4.8分 3210 条评价 | 人均 ￥68 推荐菜：姜母鸭 海蛎煎' }),
  };
  const docSearch = {
    body: { innerText: '泉州 [更换]' },
    title: '泉州西街闽南菜搜索结果-大众点评',
    readyState: 'complete',
    querySelectorAll: (s: string) => (s.includes('/shop/') ? [rowLink] : []),
  };
  const disc = runInNewContext('(' + script + ')(args)', {
    document: docSearch,
    location: { protocol: 'https:', hostname: 'www.dianping.com', pathname: '/search/keyword/110/test' },
    URL,
    args: { phase: 'discoverResults', city: '泉州', name: '西街 闽南菜', discover: true },
    getComputedStyle: () => ({ visibility: 'visible' }),
  });
  expect(disc).toMatchObject({
    status: 'discovered',
    items: [{ label: '斯丹姜母鸭(西街店)', shopPath: '/shop/qz123', price: 68, reviews: 3210, rating: 4.8, dishes: ['姜母鸭', '海蛎煎'] }],
  });
});

it('stops before any page interaction when Dianping limits access',()=>{
  for(const message of ['暂时无法访问','访问过于频繁','操作频繁','访问受限','429 Too Many Requests'])
    expect(inspect(name,'',message,'/risk','search')).toEqual({status:'restricted'});
});

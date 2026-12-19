import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { expect, it } from 'vitest';

it('binds visible review tags and scores to the clicked branch',()=>{
  const script=readFileSync('src-tauri/src/browser/dianping.js','utf8');
  const document={title:'【山也茶室】电话_地址_价格',body:{innerText:'山也茶室\n★★★★★ 4.8\n509条 ¥81/人\n营业中 09:00-19:00\n到店\n团购套餐\n双人餐｜杭帮菜\n随时退\n过期自动退\n¥\n183\n8.7折\n￥210\n抢购\n代金券\n¥95\n抢购\n推荐菜\n18人推荐\n绿茶饼\n龙井虾仁\n去大众点评App查看全部12道推荐菜\n评价(509) 26分钟前有新增评价 查看全部\n适合独处放松 43\n空气新鲜舒适 23\n移步至大众点评App'},querySelectorAll:()=>[]};
  const read=(expectedPath:string)=>runInNewContext('('+script+')(args)',{document,location:new URL('https://www.dianping.com/shop/test'),args:{name:'山也茶室',city:'杭州',phase:'detail',expectedReviews:506,expectedPath}});
  expect(read('/shop/test')).toMatchObject({status:'matched',rating:4.8,reviews:509,deals:[{title:'双人餐｜杭帮菜',price:183}],dishes:['绿茶饼','龙井虾仁'],price:81,hours:'09:00-19:00',highlights:['适合独处放松','空气新鲜舒适']});
  expect(read('/shop/different')).toEqual({status:'manual'});
});

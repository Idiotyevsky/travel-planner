import type { Dining } from './types';

type Option = Dining['options'][number];
export type Profile = { kind?: string; cuisine?: string; flavor?: string };
const kinds: [string,RegExp][] = [
  ['火锅',/火锅|涮肉|串串香|打边炉|涮羊肉/],
  ['烧烤',/烧烤|烤肉|烤串|烤羊/],
  ['粉面',/面馆|面庄|面条|粉面|拉面|拌面|刀削面|热干面|小面|米线|米粉|酸辣粉|肥肠粉|河粉|螺蛳粉|牛肉面|排骨面|担担面|盖面|杂面|凳面|粉店|粉馆|面食|面线|烩面|臊子面|粉丝汤|凉面|杂酱面|炸酱面|素面|汤面|意面/],
  ['包点',/包子|生煎|小笼包|烧麦|包点/],
  ['饺馄',/饺子|水饺|馄饨|抄手|云吞/],
  ['粥',/粥铺|粥店|粥馆|砂锅粥|米粥/],
  ['米饭',/盖饭|拌饭|炒饭|煲仔饭|饭团|焖饭|盖浇饭/],
  ['凉拌',/钵钵鸡|凉粉|凉皮|凉拌/],
  ['蒸菜',/蒸菜|蒸鲜|蒸食/], ['炒菜',/小炒|炒菜|家常菜|私房菜/],
  ['烤鱼',/烤鱼/], ['点心',/早茶|茶楼|点心/], ['海鲜',/海鲜|海产/],
];
export function profile(text: string, dishes = ''): Profile {
  const kind = kinds.find(([,pattern])=>pattern.test(text))?.[0] ||
    kinds.find(([,pattern])=>pattern.test(dishes))?.[0];
  const cuisine = text.replace(/四川菜/g,'川菜').replace(/广东菜/g,'粤菜')
    .match(/川菜|粤菜|湘菜|鲁菜|淮扬|本帮|杭帮|滇菜|东北菜|闽菜|西北菜|新疆菜|日本料理|韩国料理|泰国菜|西餐/)?.[0];
  const flavor = /麻辣|香辣|藤椒|重辣|红油/.test(text) ? '辛辣' :
    /清汤|清淡|清蒸/.test(text) ? '清淡' : /甜品|糖水/.test(text) ? '甜' : undefined;
  return {kind,cuisine,flavor};
}

export function describe(o: Option) {
  return profile(o.place.name.split(/[（(]/)[0]+' '+o.cuisine, (o.review?.dishes?.length ? o.review.dishes : o.tags)?.[0]);
}

// Keep the two strongest choices. When the shortlist is all one style,
// reserve the last place for a comparable alternative from the same search.
export function shortlist(options:Option[]) {
  const first=options.slice(0,3);
  if(options.length<=3) return first;
  const profiles=first.map(describe);
  const dimension=profiles[0].kind ? 'kind' : 'cuisine';
  const common=profiles[0][dimension];
  if(!common || !profiles.every(p=>p[dimension]===common)) return first;
  const third=first[2];
  const different=options.slice(3).find(o=>{
    const style=describe(o)[dimension];
    return style && style!==common && (o.baseScore??0)>=(third.baseScore??0)-15 &&
      o.meters<=third.meters+300 && (!third.hoursMatch || o.hoursMatch) &&
      (!third.price || (o.price && o.price<=third.price*1.25+5));
  });
  if(different) first[2]=different;
  return first;
}

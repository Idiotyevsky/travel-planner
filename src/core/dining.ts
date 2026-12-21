import { localFoodResearch, type FoodResearch } from './local-food';
import type { Settings } from './types';
import { shortlist } from './dining-profile';
import {activeClues,communityAffinity} from './trip-research';
import { z } from 'zod';
import { budgetCategory } from './budget-category';
import { dietRequirements, termsFor } from './meal-diet';
import { splitLocationNames } from './location-names';
import { distanceMeters, inContextCity } from './place-context';
import { observedPlaces, placeLookupKey, placeResolverVersion, resolvePlace, validPlaceName } from './route-map';
import { expenseTotal, type Dining, type Place, type SavedTrip, type TripDraft } from './types';
import type { ApiSession } from './api-session';

export type Meal = SavedTrip['plan']['days'][number]['items'][number];
export const diningKey = (date: string, item: Meal) => date + '@' + item.start + '-' + item.end;
export function mealChoices(trip: SavedTrip, date: string, item: Meal) {
  const data = trip.dining?.[diningKey(date, item)];
  if (item.category !== 'meal' || !data || data.location !== item.location) return;
  // Older builds sometimes reused the same centre for an entire day.
  if (!data.selectedId && !data.anchorPlace && /—|周边|外围|附近|片区|候车/.test(item.location)) {
    const areas = mealAreas(item.location,trip.draft.destination);
    if (areas.length && !areas.some(a => data.anchor.includes(a) || a.includes(data.anchor))) return;
  }
  return data;
}

function brandOf(place: Place) {
  return place.name.normalize('NFKC').split('(')[0].toLowerCase().replace(/[^\p{L}\p{N}]/gu,'') || place.id;
}

// Run after model ranking too. Never silently change an adopted restaurant.
export function distinctDining(trip: SavedTrip,date: string,item: Meal,data: Dining,manual=false): Dining | undefined {
  if (data.selectedId) return data;
  const occupied = new Set<string>();
  const brands = new Set<string>();
  const alternatives = new Set<string>();
  for (const day of trip.plan.days) for (const other of day.items) {
    if (other.category !== 'meal' || diningKey(day.date,other) === diningKey(date,item)) continue;
    const meal = mealChoices(trip,day.date,other);
    if (!meal || (!manual && !meal.selectedId && (day.date > date || (day.date === date && other.start > item.start)))) continue;
    const primary = meal.options.find(o => o.place.id === meal.selectedId) || meal.options[0];
    occupied.add(primary.place.id);
    brands.add(brandOf(primary.place));
    if (day.date === date) for (const o of meal.options) alternatives.add(o.place.id);
  }
  const unique = data.options.filter(o => !occupied.has(o.place.id) && !brands.has(brandOf(o.place)));
  if (!unique.length) return;
  const fresh = unique.filter(o => !alternatives.has(o.place.id));
  return { ...data, options: fresh.length ? fresh : unique };
}
export function saveDiningOptions(current: SavedTrip, observed: SavedTrip, date: string, index: number, found: Dining) {
  const item = current.plan.days.find(d => d.date === date)?.items[index];
  const before = observed.plan.days.find(d => d.date === date)?.items[index];
  if (!item || !before || !canChooseMeal(item) || item.location !== found.location ||
      item.location !== before.location || diningKey(date, item) !== diningKey(date, before) ||
      item.title !== before.title || mealChoices(current,date,item)?.selectedId !== mealChoices(observed,date,before)?.selectedId)
    throw Error('用餐安排已变化，请重新查询。');
  const prior = mealChoices(current,date,item);
  const pinned = prior?.options.find(o => o.place.id === prior.selectedId);
  const distinct = distinctDining(current,date,item,found,true);
  const available = distinct?.options || found.options;
  const options = pinned ? [pinned, ...available.filter(o => o.place.id !== pinned.place.id)] : available;
  if (!options.length) throw Error('暂未找到合适的餐厅，已保留原推荐。');
  const data = { ...found, reviewNote: distinct ? found.reviewNote : "附近仅找到其他餐次推荐过的店", options: options.slice(0,3), selectedId: prior?.selectedId, automatic: prior?.automatic };
  return { ...current, dining: { ...current.dining, [diningKey(date,item)]: data } };
}

export const canChooseMeal = (item: Meal) =>
  item.category === 'meal' &&
  !item.bookingId &&
  !item.costIncludedAt &&
  !/退房|寄存|机上|已预订|已订好|含早|自带|飞机餐|酒店早餐|列车上|车上用餐|自备/.test(item.title + item.location);

const positive = (v: unknown) => {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN;
  return Number.isFinite(n) && n > 0 ? n : null;
};
const time = (s: string) => Number(s.split(':')[0]) * 60 + Number(s.split(':')[1]);
export function mealHours(raw: string, start: string, end: string): boolean | undefined {
  if (/^(?:全天|24小时营业|全天营业)$/.test(raw)) return true;
  const intervals = [...raw.matchAll(/(\d{1,2}:\d\d)\s*[-~至]\s*(次日)?(\d{1,2}:\d\d)/g)];
  if (!intervals.length || /周|星期|节假/.test(raw) || time(end) <= time(start)) return;
  return intervals.some(([, a, next, b]) => {
    const open = time(a),
      close = time(b) + (next || time(b) < open ? 1440 : 0);
    return [0, 1440].some((offset) => open <= time(start) + offset && close >= time(end) + offset);
  });
}

const response = z.object({ pois: z.array(z.record(z.unknown())).max(100) });

/** Regional cuisine & specialty flavor signatures across 45+ Chinese travel destinations. */
const CITY_FLAVOR_MAP: Record<string, { keyword: string; re: RegExp }> = {
  北京: { keyword: '北京菜', re: /北京菜|京菜|烤鸭|涮肉|铜锅|炸酱面|卤煮|豆汁|四合院|京味/ },
  上海: { keyword: '本帮菜', re: /本帮|上海菜|生煎|小笼|葱油拌面|蟹粉|红烧肉|排骨年糕|弄堂/ },
  天津: { keyword: '津菜', re: /津菜|天津菜|狗不理|煎饼果子|锅巴菜|八珍豆腐|老爆三/ },
  重庆: { keyword: '重庆江湖菜', re: /重庆|小面|江湖菜|火锅|酸辣粉|毛血旺|豆花|抄手|蹄花/ },
  杭州: { keyword: '杭帮菜', re: /杭帮|浙江菜|杭州|片儿川|东坡肉|龙井虾仁|西湖醋鱼|葱包桧|拌川/ },
  宁波: { keyword: '宁波菜', re: /宁波菜|甬帮|海鲜|黄鱼|汤圆|红膏呛蟹|年糕/ },
  绍兴: { keyword: '绍兴菜', re: /绍兴菜|越菜|黄酒|梅干菜|醉鸡|臭豆腐|茴香豆|面馆/ },
  扬州: { keyword: '淮扬菜', re: /淮扬|早茶|干丝|狮子头|炒饭|蟹黄汤包|阳春面|盐水鹅/ },
  南京: { keyword: '南京菜', re: /淮扬|江苏菜|南京|鸭血|盐水鸭|烤鸭|皮肚面|汤包|金陵/ },
  苏州: { keyword: '苏帮菜', re: /苏帮|苏州|苏式面|焖肉面|松鼠鳜鱼|生煎|藏书羊肉|蟹粉|哑巴|同得兴/ },
  无锡: { keyword: '无锡菜', re: /无锡|酱排骨|小笼|玉兰饼|太湖|本帮/ },
  泉州: { keyword: '闽南菜', re: /闽南|泉州|姜母鸭|面线糊|海蛎煎|烧肉粽|醋肉|牛肉羹|四果汤|土笋冻|润饼|古早/ },
  厦门: { keyword: '闽南菜', re: /闽南|厦门|沙茶面|姜母鸭|海鲜|土笋冻|海蛎煎|花生汤|大排档/ },
  福州: { keyword: '闽菜', re: /闽菜|福州|佛跳墙|荔枝肉|鱼丸|捞化|肉燕|锅边糊/ },
  霞浦: { keyword: '海鲜排档', re: /海鲜|排档|闽菜|渔排|剑蛏|生蚝/ },
  平潭: { keyword: '海鲜', re: /海鲜|闽菜|时来运转|咸米时|排档/ },
  合肥: { keyword: '徽菜', re: /徽菜|安徽菜|臭鳜鱼|老母鸡汤|毛豆腐/ },
  黄山: { keyword: '徽菜', re: /徽菜|徽州|臭鳜鱼|毛豆腐|刀板香|笋干|烧饼/ },
  宣城: { keyword: '徽菜', re: /徽菜|皖南|土菜|臭鳜鱼|锅巴/ },
  景德镇: { keyword: '江西菜', re: /江西菜|赣菜|景德镇|瓦罐汤|冷粉|牛骨粉|饺子粑|碱水粑|土菜/ },
  南昌: { keyword: '江西菜', re: /江西菜|赣菜|瓦罐汤|拌粉|白糖糕|辣/ },
  青岛: { keyword: '青岛海鲜', re: /鲁菜|胶东|海鲜|鲅鱼饺子|啤酒屋|排档|锅贴|蛤蜊/ },
  威海: { keyword: '胶东海鲜', re: /胶东|海鲜|鲁菜|韩餐|鲅鱼|海肠捞饭/ },
  烟台: { keyword: '鲁菜', re: /鲁菜|胶东|海鲜|焖子|海肠/ },
  济南: { keyword: '鲁菜', re: /鲁菜|把子肉|甜沫|油旋|九转大肠|糖醋鲤鱼/ },
  成都: { keyword: '川菜', re: /川菜|成都|火锅|串串|冒菜|蹄花|抄手|担担面|兔头|钵钵鸡|钟水饺|甜水面/ },
  乐山: { keyword: '乐山美食', re: /跷脚牛肉|甜皮鸭|钵钵鸡|豆腐脑|麻辣烫|川菜/ },
  西安: { keyword: '陕菜', re: /陕菜|西安|泡馍|肉夹馍|凉皮|油泼面|葫芦鸡|biangbiang|甑糕|水盆羊肉/ },
  洛阳: { keyword: '豫菜', re: /豫菜|洛阳|水席|牛肉汤|羊肉汤|胡辣汤|不翻汤/ },
  郑州: { keyword: '豫菜', re: /豫菜|烩面|胡辣汤|葛记焖饼/ },
  长沙: { keyword: '湘菜', re: /湘菜|长沙|小炒肉|米粉|臭豆腐|口味虾|糖油粑粑|辣椒炒肉|茶颜/ },
  武汉: { keyword: '湖北菜', re: /湖北菜|鄂菜|热干面|藕汤|小龙虾|豆皮|武昌鱼|糊汤粉|煨汤/ },
  广州: { keyword: '粤菜', re: /粤菜|早茶|点心|烧腊|煲仔饭|啫啫煲|艇仔粥|肠粉|云吞面|糖水|茶楼/ },
  佛山: { keyword: '顺德菜', re: /顺德|粤菜|双皮奶|鱼生|煲仔饭|烧鹅|早茶|粥底火锅/ },
  顺德: { keyword: '顺德菜', re: /顺德|粤菜|双皮奶|鱼生|煲仔饭|烧鹅|早茶|粥底火锅/ },
  潮州: { keyword: '潮汕菜', re: /潮汕|潮州|牛肉火锅|砂锅粥|生腌|卤鹅|粿条|肠粉|鱼饭/ },
  汕头: { keyword: '潮汕菜', re: /潮汕|汕头|牛肉火锅|生腌|卤鹅|粿条|蚝烙|砂锅粥/ },
  深圳: { keyword: '粤菜', re: /粤菜|潮汕|椰子鸡|早茶|海鲜|茶餐厅/ },
  珠海: { keyword: '粤菜', re: /粤菜|海鲜|早茶|生蚝|茶餐厅/ },
  桂林: { keyword: '桂林菜', re: /桂林|米粉|啤酒鱼|油茶|螺蛳粉|广西菜/ },
  南宁: { keyword: '广西菜', re: /广西菜|老友粉|柠檬鸭|酸嘢|螺蛳粉|生榨米粉/ },
  贵阳: { keyword: '贵州菜', re: /贵州菜|黔菜|酸汤鱼|丝娃娃|肠旺面|烙锅|辣子鸡|豆腐圆子/ },
  昆明: { keyword: '云南菜', re: /云南菜|滇菜|过桥米线|野生菌|菌子|汽锅鸡|豆花米线|烧饵块/ },
  大理: { keyword: '白族菜', re: /云南菜|白族|酸辣鱼|乳扇|饵丝|菌子|野生菌|砂锅鱼|喜洲粑粑/ },
  丽江: { keyword: '纳西菜', re: /云南菜|纳西|腊排骨|黑山羊|菌子|野生菌|鸡豆凉粉|米线/ },
  腾冲: { keyword: '云南菜', re: /腾冲|稀豆粉|饵丝|土锅子|大救驾|云南菜/ },
  海口: { keyword: '海南菜', re: /海南菜|文昌鸡|糟粕醋|清补凉|老爸茶|海鲜|椰子鸡/ },
  三亚: { keyword: '海南菜', re: /海南菜|海鲜|糟粕醋|椰子鸡|文昌鸡|清补凉|抱罗粉/ },
  哈尔滨: { keyword: '东北菜', re: /东北菜|锅包肉|铁锅炖|俄餐|烧烤|杀猪菜|饺子/ },
  沈阳: { keyword: '东北菜', re: /东北菜|鸡架|烤肉|老四季|锅包肉|铁锅炖/ },
  大连: { keyword: '海鲜', re: /海鲜|辽菜|海胆|焖子|鲅鱼|排档/ },
  延吉: { keyword: '朝鲜族料理', re: /朝鲜族|冷面|包饭|参鸡汤|烤肉|打糕|米肠/ },
  兰州: { keyword: '西北菜', re: /西北菜|手抓羊肉|牛肉面|酿皮|甜胚子|烤肉/ },
  敦煌: { keyword: '西北菜', re: /西北菜|驴肉黄面|胡羊焖饼|羊肉|杏皮水|沙洲/ },
  西宁: { keyword: '青海菜', re: /青海|手抓羊肉|酸奶|酿皮|炕锅羊肉|杂碎/ },
  拉萨: { keyword: '藏餐', re: /藏餐|甜茶|牦牛肉|藏面|酥油茶|尼泊尔/ },
  乌鲁木齐: { keyword: '新疆菜', re: /新疆菜|大盘鸡|手抓饭|烤包子|羊肉串|缸子肉|拌面|馕坑肉/ },
  喀什: { keyword: '新疆菜', re: /新疆|手抓饭|烤包子|缸子肉|鸽子汤|羊肉串|拌面/ },
  太原: { keyword: '晋菜', re: /晋菜|山西|刀削面|过油肉|头脑|莜面|老陈醋/ },
  呼和浩特: { keyword: '蒙餐', re: /蒙餐|烧麦|手把肉|涮羊肉|奶茶|羊杂/ },
};

export function cityFlavorKeyword(city: string): string | undefined {
  const key = city.replace(/(?:市|自治州|地区)$/u, '').trim();
  return CITY_FLAVOR_MAP[key]?.keyword;
}

/** Mass fast-food chains, convenience food, and generic mall kiosks filtered out of travel meal recommendations unless explicitly requested. */
const CHAIN_FAST_FOOD_RE =
  /沙县小吃|杨国福|张亮麻辣烫|黄焖鸡|兰州拉面|肯德基|麦当劳|汉堡王|必胜客|华莱士|德克士|塔斯汀|尊宝比萨|正新鸡排|绝味鸭脖|周黑鸭|煌上煌|紫燕百味鸡|老乡鸡|乡村基|真功夫|永和大王|吉野家|萨莉亚|味千拉面|全家|罗森|7-?Eleven|便利店|美宜佳|瑞幸|星巴克|蜜雪冰城|霸王茶姬|喜茶|奈雪|古茗|茶百道|沪上阿姨|一点点|CoCo都可|书亦烧仙草|益禾堂|美食广场|美食城|小吃档口|外卖专营|快餐盒饭|猪脚饭|隆江猪脚/i;

export function rankRestaurants(
  value: unknown,
  anchor: Place,
  onward: Place | undefined,
  item: Meal,
  draft: TripDraft,
  allowance: number,
  previous: string[] = [],
  limit = 3,
  specialties: Awaited<ReturnType<FoodResearch>> = [],
) {
  const data = response.safeParse(value);
  if (!data.success) return [];
  const seen = new Set<string>();
  const requirements = dietRequirements(draft);
  const forbidden = requirements.flatMap(termsFor);
  const style = requirements.some((r) => r.kind === 'vegan' || r.kind === 'vegetarian');
  const foodPrefs = (draft.preferences || [])
    .filter((p) => p.category === 'food')
    .map((p) => p.text)
    .join(' ');
  const diet = `${draft.diet} ${foodPrefs}`.trim();
  const avoid = [
    draft.dietRestrictions?.avoid,
    draft.dietRestrictions?.allergens,
    ...(diet.match(/(?:不吃|忌|不要|拒绝)[^，。,、\s]+/g) || []),
  ]
    .flatMap((v) => (v || '').split(/[，,、；;\s]+/))
    .map((v) => v.replace(/^(?:不吃|不要|拒绝|忌)/, ''))
    .filter(Boolean);
  const breakfast = item.start < '10:00';
  const wantsFastFood = /快餐|肯德基|麦当劳|汉堡|简餐|便宜速食/.test(diet + item.title);
  const cityKey = (anchor.city || draft.destination).replace(/(?:市|自治州|地区)$/u, '').trim();
  const flavors = CITY_FLAVOR_MAP[cityKey]?.re;

  const community=activeClues(draft,anchor.city||draft.destination).filter(r=>r.topic==='food');
  const ranked = data.data.pois
    .flatMap((p) => {
      const place = observedPlaces({ pois: [p] })[0];
      if (
        !place ||
        !validPlaceName(place.name) ||
        !inContextCity(place, anchor.city || draft.destination) ||
        seen.has(place.id) ||
        !place.type?.includes('餐饮') ||
        /暂停营业|歇业|装修中|已关闭|停业|已搬迁|尚未开业|即将开业|棋牌|外卖专营/.test(place.name)
      ) {
        return [];
      }
      const meters = Math.round(distanceMeters(anchor, place));
      if (meters > 1550) return [];
      const detail = `${place.name} ${place.type}`;
      if (
        /饮品|奶茶|咖啡|甜品|甜点|糕饼|茶艺馆|茶楼|茶饮|面包|蛋糕|烘焙|酒吧|冷饮|donut|冰淇淋/i.test(detail) &&
        !/下午茶|咖啡|甜品|早茶|茶楼/.test(item.title)
      ) {
        return [];
      }
      if (!wantsFastFood && !breakfast && CHAIN_FAST_FOOD_RE.test(place.name)) {
        return [];
      }
      if (
        forbidden.some((word) => detail.includes(word)) ||
        avoid.some((word) => detail.includes(word)) ||
        (/不吃辣|不辣|忌辣/.test(diet) && /辣|川菜|湘菜|火锅/.test(detail))
      ) {
        return [];
      }
      if ((style || /素斋|素食|吃素|纯素/.test(diet + item.title)) && !/素食|素菜|素斋|素膳/.test(detail)) {
        return [];
      }
      if (/清真/.test(diet) && !/清真/.test(detail)) return [];

      const biz = z.record(z.unknown()).safeParse(p.biz_ext);
      const fields = biz.success ? biz.data : {};
      const hours = (
        (typeof fields.opentime2 === 'string' && fields.opentime2) ||
        (typeof fields.open_time === 'string' ? fields.open_time : '')
      ).slice(0, 300);
      const match = mealHours(hours.replace(/^周一至周日\s*/, ''), item.start, item.end);
      if (match === false) return [];

      const price = positive(fields.cost);
      const stars = positive(fields.rating);
      const rating = stars && stars <= 5 ? stars : null;
      const detour = onward ? Math.max(0, meters + distanceMeters(place, onward) - distanceMeters(anchor, onward)) : meters;
      const cuisine = (place.type.split('|')[0].split(';').pop() || '').slice(0, 100);
      const isFastFoodType = /快餐厅|快餐/.test(place.type) && !breakfast && (!allowance || allowance >= 35);
      const isSitDown = /中餐厅|地方菜|特色菜|老字号|私房菜|海鲜|火锅|烧烤|西餐厅|外国餐厅|日本料理|韩国料理|正餐|面馆|米粉|小吃/.test(
        detail,
      );
      const affinity = [
        '火锅', '小面', '小吃', '烧烤', '牛肉', '面馆', '素食', '本帮', '海鲜', '老字号', '小馆', '粥',
        '川菜', '杭帮菜', '闽南', '粤菜', '苏帮', '早茶', '淮扬', '徽菜', '湘菜', '滇菜', '陕菜', '潮汕',
      ].some((word) => (diet + item.title).includes(word) && detail.includes(word));

      const tags = [
        ...new Set(typeof p.tag === 'string' ? p.tag.split(/[,，、;；]/).map((t) => t.trim()) : []),
      ]
        .filter((t) => t.length >= 2 && t.length <= 25 && ![...forbidden, ...avoid].some((word) => t.includes(word)))
        .slice(0, 4);

      const evidence=[place.name.split(/[（(]/)[0],...tags];
      const matchDish=specialties.find(d=>evidence.some(text=>text.includes(d.name)));
      const localFood=matchDish && {name:matchDish.name,source:matchDish.source};
      const ratingScore = rating ? (rating - 3.8) * 18 : 0;
      const distanceScore = 22 * Math.max(0, 1 - (meters + detour) / 2800);
      const minutes = time(item.end) - time(item.start);
      const shortMeal = minutes <= 45;
      const slow = /火锅|串串|烤肉|自助餐|烧烤/.test(detail) && !/快餐|冒菜|小火锅/.test(detail);
      // Allow time to walk in from the anchor and actually eat.
      if (minutes > 0 && (slow ? 55 : 12) + Math.ceil(meters / 70) > minutes) return [];
      const soloPenalty = draft.travelers === 1 && slow && !/单人|一人食/.test(detail) ? 18 : 0;
      const score = -soloPenalty +
        (isFastFoodType ? -12 : isSitDown ? 14 : 0) +
        communityAffinity(community,place.name) + (matchDish ? 8 : 0) +
        distanceScore - (shortMeal ? Math.min(32, meters / 20) : 0) +
        ratingScore +
        (match ? 10 : 0) +
        (affinity ? 20 : 0) +
        (flavors?.test(detail) ? 18 : 0) +
        (tags.length ? 6 : 0) +
        (price ? (allowance && price > allowance * 1.15 ? -Math.min(30, 16 * (price / allowance - 1)) : 12) : 0) +
        (breakfast && /早|面|包子|粥|豆浆|早茶|粉|馄饨/.test(detail) ? 14 : 0) -
        (previous.includes(place.id) ? 55 : 0);

      seen.add(place.id);
      return [{ score, option: { place, localFood, baseScore: score, tags, meters, price, rating, hours, hoursMatch: match === true, cuisine } }];
    })
    .sort((a, b) => b.score - a.score);

  const brands = new Set<string>();
  return ranked
    .filter(({ option: o }) => {
      const brand = o.place.name.split(/[（(]/)[0];
      if (brands.has(brand)) return false;
      brands.add(brand);
      return true;
    })
    .slice(0, Math.max(1, limit))
    .map((row) => row.option);
}

// A street or station is a search centre, never the restaurant itself.
function mealAreas(text: string, city: string) {
  const names = splitLocationNames(text).flatMap(part => part.split(/[、，,]|或/))
    .map(part => part.trim().replace(/(?:外沿街小店|外沿街|候车区|候车厅|(?:周边|附近|旁|周围)(?:的)?(?:街巷|街道|小巷|沿街|街区|小店|餐馆|餐厅)|周边|附近|一带|外围|景区外|商圈|片区|沿线|就近|站内|小?餐饮区|街区|(?:早餐|午餐|晚餐)?小馆|酒店|周围)+$/u, '').trim())
    .filter(name => validPlaceName(name) && name.replace(/市$/, '') !== city.replace(/市$/, '') &&
      !/^(?:住宿|饭店|餐饮|早餐|午餐|晚餐|待定|待选|就近|当地|站内|市中心)$/.test(name));
  return [...new Set(names)];
}

function routeNeighbour(trip: SavedTrip, items: Meal[], city: string, before: boolean) {
  for (const item of items) {
    if (item.category === 'meal') break;
    const transport = item.category === 'transport';
    const parts = transport ? splitLocationNames(item.location,true) : item.location.split(/及|、/);
    const name = before && transport ? parts.at(-1) : parts[0];
    if (name && (!transport || parts.length > 1)) {
      const place = resolvePlace(name,trip.sources,trip.placeLookups,undefined,city);
      if (place && place.precision !== 'city') return place;
    }
    if (transport || item.category === 'sight' || item.category === 'hotel') break;
  }
}

export async function findDining(
  trip: SavedTrip,
  date: string,
  index: number,
  session: ApiSession,
  signal: AbortSignal,
  used: string[] = [],
  research?: FoodResearch,
  remaining=1,
): Promise<Dining> {
  const day = trip.plan.days.find((d) => d.date === date);
  const item = day?.items[index];
  if (!day || !item || !canChooseMeal(item)) throw Error('这餐已另有安排。');
  const station = /候车|站内|登机/.test(item.title + item.location)
    ? mealAreas(item.location, '').map(name => resolvePlace(name,trip.sources,trip.placeLookups))
        .find(p => p && p.precision !== 'city' && item.location.includes(p.name) && /站|机场/.test(p.name))
    : undefined;
  const city = station?.city || day.city || trip.draft.destination;
  const previous = routeNeighbour(trip,day.items.slice(0,index).reverse(),city,true);
  const next = routeNeighbour(trip,day.items.slice(index+1),city,false);
  const areas = mealAreas(item.location,city);
  let anchor = station || resolvePlace(item.location,trip.sources,trip.placeLookups,undefined,city);
  if (anchor?.precision === 'city') anchor = undefined;
  // An early meal can refer to the station in the previous night's hotel name.
  const lastNight = trip.plan.days[trip.plan.days.indexOf(day)-1]?.items.filter(i => i.category === 'hotel').at(-1);
  if (!anchor && lastNight && item.start < '10:00' && !day.items.slice(0,index).some(i => i.category === 'transport')) {
    const stay = resolvePlace(lastNight.location,trip.sources,trip.placeLookups,undefined,city);
    if (stay && stay.precision !== 'city' && areas.some(a => a.length >= 3 && stay.name.includes(a))) anchor = stay;
  }
  for (const area of areas.slice(0,2)) {
    if (anchor) break;
    const known = resolvePlace(area,trip.sources,trip.placeLookups,undefined,city);
    if (known && known.precision !== 'city') { anchor = known; break; }
    if (session.availableServices() <= 1) continue;
    try {
      const data = await session.request('amap_poi',{city,keywords:area},signal,{stage:'dining'});
      const exact = observedPlaces(data).filter(p => inContextCity(p,city) && p.precision !== 'city' &&
        (p.name === area || p.name === city.replace(/市$/,'') + area));
      if (exact.length === 1) anchor = exact[0];
    } catch { signal.throwIfAborted(); }
  }
  if (!anchor) {
    const candidates = [previous,next].filter((p): p is Place => !!p);
    anchor = candidates.find(p => !areas.length || areas.some(a => p.name.includes(a) || p.address.includes(a)));
  }
  if (!anchor) throw Error('暂未定位到用餐街区，可换一个附近的地标再查。');

  const specialties=research ? await research(anchor.city || city,item.start,remaining) : [];
  const coord = `${anchor.longitude},${anchor.latitude}`;
  const basePayload = { keywords: '餐饮', extensions: 'all', location: coord };
  const baseResult = await session.request('amap_nearby', basePayload, signal, { stage: 'dining' });
  const mergedPois: Record<string, unknown>[] = [];
  const seenPoiIds = new Set<string>();
  const collectPois = (raw: unknown) => {
    const parsed = response.safeParse(raw);
    if (!parsed.success) return;
    for (const p of parsed.data.pois) {
      const id = typeof p.id === 'string' ? p.id : '';
      if (id && seenPoiIds.has(id)) continue;
      if (id) seenPoiIds.add(id);
      mergedPois.push(p);
    }
  };
  collectPois(baseResult);

  // Second targeted recall for authentic local regional cuisine when budget allows
  const quick = time(item.end)-time(item.start)<=45;
  const flavorKw = quick ? (item.start<'10:00'?'早餐':'小吃快餐') :
    specialties[0]?.name || (item.start < '10:00' ? '早餐' : cityFlavorKeyword(city));
  if (flavorKw && session.availableServices() > Math.max(2,remaining-1)) {
    try {
      const localResult = await session.request(
        'amap_nearby',
        { keywords: flavorKw, extensions: 'all', location: coord },
        signal,
        { stage: 'dining' },
      );
      collectPois(localResult);
    } catch {
      signal.throwIfAborted();
    }
  }

  const count = trip.plan.days.flatMap((d) => d.items).filter(canChooseMeal).length;
  const food = trip.plan.budget.find((r) => budgetCategory(r.category) === 'food');
  const allowance = (item.cost || (food?.amount || 0) / Math.max(1, count)) / trip.draft.travelers;
  const saved = mealChoices(trip, date, item);
  const originalTitle = saved?.originalTitle || item.title;
  const options = rankRestaurants(
    { pois: mergedPois },
    anchor,
    next,
    { ...item, title: originalTitle },
    trip.draft,
    allowance,
    saved?.selectedId ? [...used, saved.selectedId] : used,
    5,
    specialties,
  );
  if (!options.length) throw Error('附近暂无符合条件的门店，已保留原用餐安排。');
  return {
    anchor: anchor.name,
    anchorPlace: anchor,
    originalTitle,
    location: item.location,
    options,
    checkedAt: session.observationTime('amap_nearby', basePayload) || new Date().toISOString(),
  };
}

export async function prepareDining(trip: SavedTrip, session: ApiSession, signal: AbortSignal, report: (s: string) => void, settings?: Settings) {
  const research=settings ? localFoodResearch(trip.draft,settings,session,signal,report) : undefined;
  let remaining=trip.plan.days.reduce((sum,day)=>sum+day.items.filter(item=>canChooseMeal(item)&&!mealChoices(trip,day.date,item)).length,0);
  const dining = { ...trip.dining };
  const used = Object.values(dining).flatMap(d => d.selectedId || d.options[0].place.id);
  for (const day of trip.plan.days)
    for (const [index, item] of day.items.entries()) {
      const key = diningKey(day.date, item);
      signal.throwIfAborted();
      if (!canChooseMeal(item) || mealChoices(trip, day.date, item) || session.availableServices() < 1) continue;
      report(day.date + ' · ' + item.start + ' 查找附近餐厅');
      try {
        const result = await findDining(trip, day.date, index, session, signal, used, research,remaining--);
        const distinct = distinctDining({...trip,dining},day.date,item,result);
        if (!distinct) continue;
        dining[key] = { ...distinct, options: shortlist(distinct.options) };
        used.push(distinct.options[0].place.id);
      } catch {
        signal.throwIfAborted();
      }
    }
  return Object.keys(dining).length ? { ...trip, dining } : trip;
}

// Keep the original food envelope for unpriced meals. Split only a single
// unallocated estimate; an explicit line or a ticket is never redistributed.
function priceMeal(trip: SavedTrip, day: string, item: Meal, option: Dining['options'][number]) {
  const rows = trip.plan.budget.filter((r) => budgetCategory(r.category) === 'food');
  if (rows.length !== 1 || item.costIncludedAt) return false;
  const row = rows[0];
  const unitPrice = option.price || option.review?.price;
  if (row.amount == null || row.incomplete || row.unpricedItems?.length || !unitPrice) return false;
  const key = 'meal:' + diningKey(day, item);
  const meals = trip.plan.days.flatMap((d) =>
    d.items
      .filter((m) => m.category === 'meal' && !m.costIncludedAt && !m.bookingId && !/含早|酒店早餐|自备/.test(m.title))
      .map((i) => ({ meal: i, id: 'meal:' + diningKey(d.date, i) })),
  );
  if (meals.length > 30 || new Set(meals.map((m) => m.id)).size !== meals.length) return false;
  const existing = row.items || [];
  let line = existing.find((l) => l.costId === key);
  if (!line && item.costId) line = existing.find((l) => l.costId === item.costId);
  if (!line) {
    if (
      existing.length > 1 ||
      existing.some((l) => l.costId || l.priceType === 'reference' || l.chargeType || !/餐饮|餐费|三餐|用餐/.test(l.label)) ||
      meals.some((m) => m.meal.costIncludedAt || m.meal.costId) ||
      !row.amount
    )
      return false;
    const cents = Math.round(row.amount * 100);
    const weights = meals.map((m) => (m.meal.start < '10:00' ? 1 : 2));
    const total = weights.reduce<number>((n, w) => n + w, 0);
    let allocated = 0;
    row.items = meals.map(({ meal, id }, i) => {
      const share = i === meals.length - 1 ? cents - allocated : Math.floor((cents * weights[i]) / total);
      allocated += share;
      return {
        costId: id,
        label: id.slice(5, 15) + ' ' + meal.start + ' · 原餐饮预留',
        unitPrice: share / 100,
        quantity: 1,
        priceType: 'estimate',
        basis: '原餐饮总额按早餐一份、其他餐两份分配，非门店报价',
      };
    });
    line = row.items.find((l) => l.costId === key);
  }
  if (!line || line.chargeType || line.partyFare || line.inclusion || (line.costId !== key && line.priceType !== 'estimate'))
    return false;
  Object.assign(line, {
    label: day + ' ' + item.start + ' · ' + option.place.name,
    unitPrice,
    quantity: trip.draft.travelers,
    priceType: 'reference',
    basis: (option.price ? '高德' : '大众点评') + '人均参考 × ' + trip.draft.travelers + ' 人，非结算价格',
  });
  item.costId = line.costId;
  item.cost = Math.round(unitPrice * trip.draft.travelers * 100) / 100;
  row.amount = expenseTotal(row.items!);
  row.note = '已选餐厅人均与其余餐次预算';
  const allocation = trip.plan.budgetStrategy?.allocations.find((a) => a.category === 'food');
  if (allocation) {
    allocation.selected = row.amount;
    allocation.remaining = allocation.target - row.amount;
  }
  return true;
}

export function selectDining(original: SavedTrip, date: string, index: number, data: Dining, id: string, automatic = false) {
  const trip = structuredClone(original);
  const item = trip.plan.days.find((d) => d.date === date)?.items[index];
  const option = data.options.find((o) => o.place.id === id);
  if (!item || !canChooseMeal(item) || item.location !== data.location || !option) throw Error('用餐安排已变化，请重新查询。');
  const { place, price, review, deal, reason } = option;
  const lookup = placeLookupKey(place.name);
  const prior = trip.placeLookups?.[lookup];
  if (prior?.selectedId && prior.selectedId !== place.id) throw Error('已选过同名的另一家分店，请先在地图核实。');
  const key = diningKey(date, item);
  const updated = priceMeal(trip, date, item, option);
  if (!updated && item.costId && (item.costId === 'meal:' + key || trip.dining?.[key]?.selectedId))
    throw Error('这家店暂无人均参考，无法替换已核算的餐费。');
  item.location = place.name;
  item.title = (item.start < '10:00' ? '早餐' : item.start < '14:00' ? '午餐' : item.start < '17:00' ? '下午茶' : '晚餐') + ' · ' + place.name;

  const excluded = dietRequirements(trip.draft).flatMap(termsFor);
  const dishes = (review?.dishes?.length ? review.dishes : option.tags || []).filter(
    (d) => !excluded.some((w) => d.includes(w)),
  );
  const avgPrice = review?.price || price;
  const summaryParts = [
    reason || '',
    dishes.length ? `推荐尝试 ${dishes.slice(0, 3).join('、')}` : '',
    avgPrice ? `人均约 ¥${avgPrice}` : '',
    review?.rating ? `点评 ${review.rating} 分` : '',
    review?.hours || option.hours ? `营业 ${review?.hours || option.hours}` : '',
    deal ? `团购参考 ${deal.title} ¥${deal.price}（未计入预算）` : '',
    place.address || '',
  ].filter(Boolean);
  item.description = summaryParts.join(' · ');
  item.transport = '按地图核对接驳';
  delete item.transportMode;
  item.imageRefs = [];
  item.sourceIds = [];
  (trip.dining ??= {})[key] = { ...data, automatic, selectedId: id, location: place.name };
  (trip.placeLookups ??= {})[lookup] = {
    checkedAt: data.checkedAt,
    candidates: [place],
    selectedId: id,
    selection: automatic && prior?.selection !== 'manual' ? 'automatic' : 'manual',
    resolverVersion: placeResolverVersion,
    queryCity: place.city,
    queryStatus: 'success',
  };
  if (trip.routeGuides) delete trip.routeGuides[date];
  delete trip.mapPreparation;
  return { trip, updated };
}

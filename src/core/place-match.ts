import type { Place } from './types';

const key = (value: string) => value.replace(/[\s·•,，。()（）/、—-]/g, '').replace(/风景名胜区|风景区|旅游景区|景区$/g, '');
export function placeFits(name: string, place: Place, category?: string): boolean {
  if (place.precision === 'city') return !category && (place.name === name || place.name.endsWith(name.replace(/市$/, '') + '市'));
  const type = place.type || '', hotel = /酒店|旅舍|旅社|青旅|客栈|民宿|宾馆|旅馆|住宿|公寓/.test(name);
  if (hotel || category === 'hotel') return !type || /住宿/.test(type);
  if (category === 'meal') return true;
  if (/游客.*中心/.test(name)) return !/住宿|餐饮|公交车站|停车场/.test(type);
  const pedestrianStreet = /特色商业街|步行街|老街|古街/.test(type);
  if (category === 'sight' || /景区|石窟|博物|寺|公园|广场|城墙|古城|古街/.test(name)) return !/住宿|餐饮|公交车站|停车场/.test(type) && (pedestrianStreet || !/购物/.test(type));
  if (/站$/.test(name) && !/地铁|公交/.test(name)) return !/地铁站|公交车站|住宿|餐饮|停车场/.test(type);
  return true;
}
// A county prefix can be part of the landmark's identity, not redundant geography.
export function countyHomonym(name:string, place:Place){
  const county=place.district?.match(/^(.{2,})县$/)?.[1];
  return !!county && key(place.name).startsWith(county) && !key(name).includes(county)
    && /寺$|古镇$|博物馆$|公园$|纪念馆$/.test(key(name));
}
export function matchPlace(name: string, places: Place[], category?: string): Place | undefined {
  const scored = places.filter(place => placeFits(name, place, category) && place.precision !== 'city').map(place => {
    const prefixes = [place.city, place.district].filter((value): value is string => !!value).flatMap(value => [value, value.replace(/市|区|县$/, '')]).sort((a, b) => b.length - a.length);
    const normalize = (value: string) => { let text = key(value); for (const prefix of prefixes) if (text.startsWith(prefix) && text.length > prefix.length + 1) text = text.slice(prefix.length); return text; };
    const query = normalize(name), poi = normalize(place.name);
    if (countyHomonym(name,place)) return {place,score:0};
    const exact = query === poi;
    const templeAlias = query.length>=3 && query.endsWith('寺') && poi==='大'+query
      && /寺庙|风景名胜/.test(place.type||'');
    const suffix = poi.length >= 3 && query.endsWith(poi);
    // A scenic POI can match administrative prefixes; a branch shop containing a landmark cannot win.
    const contains = query.length >= 4 && poi.includes(query) && !/店|餐|住宿|酒店|停车|检票|售票/.test(poi.slice(poi.indexOf(query) + query.length));
    const direction = query.match(/古城([东南西北])门$/)?.[1];
    const wallArea = direction && new RegExp(`^(?:.*古城)?${direction}城墙$`).test(poi) && !!place.city && name.startsWith(place.city.replace(/市$/, ''));
    const baseScore = exact ? 100 : templeAlias ? 94 : suffix ? 85 : contains ? 70 : wallArea ? 60 : 0;
    const type = place.type || '';
    const typeBonus = baseScore > 0 && category === 'sight'
      ? (/风景名胜|旅游景点|文物古迹|公园广场|特色商业街|步行街/.test(type) ? 5 : /交通地名|道路名|普通地名/.test(type) ? -5 : 0)
      : 0;
    const score = baseScore + typeBonus;
    return { place, score };
  }).filter(value => value.score > 0).sort((a, b) => b.score - a.score);
  return scored.length && (scored.length === 1 || scored[0].score > scored[1].score) ? scored[0].place : undefined;
}

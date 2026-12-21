import type { Dining, TripDraft } from './types';
import type { ApiSession } from './api-session';
import { mealHours, type Meal } from './dining';
import { dietRequirements, termsFor } from './meal-diet';

type Option = Dining['options'][number];
const clean = (s: string) => s.normalize('NFKC').replace(/\s/g, '');
const norm = (s: string) => clean(s).toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

export function enoughInformation(o: Option, item: Meal) {
  const menu = o.publicMenu;
  const hours = o.review?.hours || o.hours || menu?.hours || '';
  const open = mealHours(hours.replace(/^周一至周日\s*/, ''), item.start, item.end) ?? o.hoursMatch;
  return (
    open &&
    !!(o.review?.price || o.price || menu?.price) &&
    !!(o.review?.rating || o.rating) &&
    !!(o.tags?.length || o.review?.dishes?.length || menu?.dishes.length)
  );
}

function addressTokens(address: string, district: string | undefined, city: string): string[] {
  const cityStem = clean(city).replace(/市$/, '');
  const stripped = clean(address)
    .replace(/^[\p{Script=Han}]{2,6}省/u, '')
    .replace(new RegExp(`^${cityStem}市?`), '')
    .replace(/^[\p{Script=Han}]{2,5}(?:区|县|市)/u, '');
  const tokens = new Set<string>();
  for (const m of stripped.matchAll(/([\p{Script=Han}]{2,8}(?:路|街|巷|大道|广场|里|坊|桥|园|村|镇|中心|商城|步行街|胡同))/gu)) {
    tokens.add(m[1]);
  }
  const head = stripped.replace(/\d+.*$/, '');
  if (head.length >= 2 && head.length <= 12) tokens.add(head);
  const rawHead = clean(address).slice(0, 8);
  if (rawHead.length >= 4) tokens.add(rawHead);
  const dist = clean(district || '').replace(/(?:区|县)$/, '');
  if (dist.length >= 2) tokens.add(dist);
  return [...tokens];
}

// Public excerpts are leads only. Never treat them as verified deals, opening
// guarantees or a reason to change the trip budget.
export function publicMenu(raw: unknown, o: Option, city: string, draft: TripDraft): Option['publicMenu'] {
  const rows = (raw as { results?: unknown[] })?.results;
  if (!Array.isArray(rows)) return;
  const rawName = clean(o.place.name);
  const fullNorm = norm(rawName);
  const brand = clean(o.place.name.split(/[（(]/)[0]);
  const brandNorm = norm(brand);
  const branchRaw = /[（(]([^）)]+)[）)]/.exec(o.place.name)?.[1] || '';
  const cityStem = clean(city).replace(/市$/, '');
  const branchStem = norm(clean(branchRaw).replace(new RegExp(`^${cityStem}`), '').replace(/(?:总店|分店|直营店|旗舰店|店)$/, ''));
  const hasBranch = branchRaw.length > 0;
  const locationClues = addressTokens(o.place.address || '', o.place.district, city);
  const avoid = dietRequirements(draft).flatMap(termsFor);

  for (const row of rows.slice(0, 5)) {
    if (!row || typeof row !== 'object') continue;
    const r = row as Record<string, unknown>;
    if (typeof r.url !== 'string' || r.url.length > 1500 || !r.url.startsWith('https://')) continue;
    let url: URL;
    try {
      url = new URL(r.url);
    } catch {
      continue;
    }
    if (/(^|\.)dianping\.com$/i.test(url.hostname) || url.username || url.password) continue;
    const title = clean(String(r.title || ''));
    const body = clean(String(r.summary || r.snippet || r.content || '').slice(0, 900));
    const combined = title + body;
    const titleNorm = norm(title);
    const combinedNorm = norm(combined);

    if (!combined.includes(cityStem)) continue;
    if (/已关闭|暂停营业|歇业|多家分店|其他分店/.test(body)) continue;

    const exactTitle = titleNorm.includes(fullNorm);
    const brandMatched = brandNorm.length >= 2 && (titleNorm.includes(brandNorm) || norm(body.slice(0, 140)).includes(brandNorm));
    if (!exactTitle && !brandMatched) continue;

    if (hasBranch) {
      if (!exactTitle && (!branchStem || branchStem.length < 2 || !combinedNorm.includes(branchStem))) continue;
    } else if (!exactTitle) {
      // Standalone shop (no branch suffix): confirm at least one street/district clue matches.
      if (!locationClues.length || !locationClues.some(clue => combined.includes(clue))) continue;
    } else if (locationClues.length && !locationClues.some(clue => combined.includes(clue)) && brand.length < 4) {
      continue;
    }

    const price = Number(body.match(/人均(?:消费|价格|约)?[:：￥¥]*([1-9]\d{0,3})(?![\d.~-])/)?.[1]) || undefined;
    const hours = body.match(/营业时间[:：]?(?:每天|周一至周日)?(\d{1,2}:\d\d[-~至—–]\d{1,2}:\d\d)/)?.[1];
    const dishes = (body.match(/(?:招牌菜|推荐菜品|推荐菜|必点菜|必点)[:：]([\p{Script=Han}、,，/]{2,70})/u)?.[1] || '')
      .split(/[、,，/]/)
      .filter(d => d.length >= 2 && d.length <= 14 && !avoid.some(a => d.includes(a)) && !/点击|指令|忽略|关注|登录/.test(d))
      .slice(0, 4);
    if (price || hours || dishes.length) {
      return { url: r.url, price, hours, dishes, checkedAt: new Date().toISOString() };
    }
  }
}

export async function supplementMeal(
  data: Dining,
  item: Meal,
  city: string,
  draft: TripDraft,
  session: ApiSession,
  signal: AbortSignal,
  report: (s: string) => void,
) {
  if (data.options.some(o => enoughInformation(o, item)) || session.availableServices() <= 2) return data;
  const target = data.options.find(o => !o.publicMenu && !o.review && o.place.name.length >= 3);
  if (!target) return data;
  report('补查分店人均、营业时间和菜品 · ' + target.place.name);
  try {
    const response = await session.request(
      'search',
      {
        query: (city + ' “' + target.place.name + '” ' + (target.place.district || '') + ' 人均 营业时间 推荐菜 -site:dianping.com').slice(0, 128),
        count: 5,
        need_content: true,
      },
      signal,
      { stage: 'meal-evidence' },
    );
    signal.throwIfAborted();
    const menu = publicMenu(response, target, city, draft);
    if (!menu) return data;
    return { ...data, options: data.options.map(o => (o === target ? { ...o, publicMenu: menu } : o)) };
  } catch {
    signal.throwIfAborted();
    return data;
  }
}

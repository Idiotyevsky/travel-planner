import { z } from 'zod';
import { bridge, request } from '../platform/bridge';
import { pageImageSchema, type PageImage, type SavedTrip, type Source, type TravelPlan } from './types';
import { safeUrl } from './validation';
import { isCtripUrl, isCtripHotelDetail, hotelCtripUrl, hotelPropertyKey, hotelPropertyName, type HotelCandidate } from './hotels';

export type MediaTarget = { key: string; title: string; kind: 'hotel' | 'sight'; sourceIds: string[]; imageRefs?: string[]; url?: string; roomName?: string };
export type ReferencePhoto = PageImage & { reference: string; sourceId: string; sourceUrl: string; sourceTitle: string; queriedAt: string; scope: 'room' | 'property' | 'sight' };
export function safeImageUrl(value: string): string | undefined {
  const url = safeUrl(value); if (!url) return undefined;
  const host = new URL(url).hostname.toLowerCase();
  if (host === 'localhost' || !host.includes('.') || /\.(?:local|internal)$/.test(host) || /^(?:0\.|10\.|127\.|169\.254\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(host)) return undefined;
  return url;
}
export function observedImages(value: unknown): PageImage[] {
  if (!Array.isArray(value)) return [];
  const result: PageImage[] = [], seen = new Set<string>();
  for (const item of value) {
    const parsed = pageImageSchema.safeParse(item);
    if (!parsed.success || !safeImageUrl(parsed.data.url) || seen.has(parsed.data.url)) continue;
    if (/\/nfes\/|pages\.c-ctrip\.com|avatar|qrcode|logo|标识|图标|二维码|扫码|公众号|小程序/i.test(parsed.data.url + ' ' + parsed.data.caption)) continue;
    seen.add(parsed.data.url); result.push(parsed.data); if (result.length === 36) break;
  }
  return result;
}
export const cleanPlaceName = (value: string) => value.replace(/（[^）]*示例[^）]*）|\([^)]*示例[^)]*\)/g, '').replace(/附近|周边|一带/g, '').replace(/[^\p{L}\p{N}]/gu, '').toLowerCase();
const pageIdentity = (value: string) => { const url = new URL(value); for (const key of [...url.searchParams.keys()]) if (/^(?:utm_.+|checkin|checkout|checkindate|checkoutdate|indate|outdate|startdate|enddate|adult|adults|children|crn|curr|currency|allianceid|sid|ouid)$/i.test(key)) url.searchParams.delete(key); url.searchParams.sort(); return `${url.hostname}${url.pathname.replace(/\/$/, '')}?${url.searchParams}`; };
const samePage = (a: string, b?: string) => { try { return pageIdentity(a) === pageIdentity(b || ''); } catch { return false; } };
export function hotelMediaTarget(candidate: HotelCandidate, trip?: SavedTrip): MediaTarget {
  const title = hotelPropertyName(candidate), grouped = title !== candidate.booking.title;
  return { key: `hotel:${grouped ? hotelPropertyKey(candidate, trip?.sources) : candidate.booking.id}`, kind: 'hotel', title, roomName: candidate.option.name, url: hotelCtripUrl(candidate, trip), sourceIds: [...new Set([...candidate.booking.sourceIds, ...candidate.option.sourceIds])], imageRefs: [...(candidate.booking.imageRefs || []), ...(candidate.option.imageRefs || [])] };
}
export function sightMediaTarget(item: TravelPlan['days'][number]['items'][number]): MediaTarget {
  return { key: `sight:${cleanPlaceName(item.location || item.title)}`, kind: 'sight', title: item.location || item.title, sourceIds: item.sourceIds, imageRefs: item.imageRefs };
}
function relevantSource(source: Source, target: MediaTarget) {
  const name = cleanPlaceName(target.title), title = cleanPlaceName(source.title);
  if (target.kind === 'hotel') return isCtripHotelDetail(source.url) && (samePage(source.url, target.url) || name.length >= 4 && title.includes(name));
  return samePage(source.url, target.url) || name.length >= 3 && title.includes(name);
}
export function entityImages(trip: SavedTrip, target: MediaTarget): ReferencePhoto[] {
  const selected = new Set(target.imageRefs || []), seen = new Set<string>(), result: ReferencePhoto[] = [];
  for (const source of trip.sources.filter(source => source.state === 'read')) {
    if (!target.sourceIds.includes(source.id) && !relevantSource(source, target)) continue;
    const matched = relevantSource(source, target);
    for (const image of observedImages(source.images)) {
      const reference = `${source.id}:${image.id}`, explicit = selected.has(reference);
      if (target.kind === 'hotel' ? !matched : !explicit && !matched && !cleanPlaceName(image.caption).includes(cleanPlaceName(target.title))) continue;
      if (seen.has(image.url)) continue; seen.add(image.url);
      const room = target.kind === 'hotel' && !!target.roomName && image.caption.includes(target.roomName);
      result.push({ ...image, reference, sourceId: source.id, sourceUrl: source.url, sourceTitle: source.title, queriedAt: source.queriedAt, scope: target.kind === 'hotel' ? room ? 'room' : 'property' : 'sight' });
    }
  }
  return result.sort((a, b) => Number(b.scope === 'room') - Number(a.scope === 'room')).slice(0, 24);
}
export function verifyMediaReferences(plan: TravelPlan, sources: Source[]) {
  const allowed = new Map(sources.filter(source => source.state === 'read').map(source => [source.id, new Set(observedImages(source.images).map(image => `${source.id}:${image.id}`))]));
  const filter = (item: { sourceIds: string[]; imageRefs?: string[] }, inherited: string[] = []) => { if (item.imageRefs) item.imageRefs = item.imageRefs.filter(ref => [...item.sourceIds, ...inherited].some(id => allowed.get(id)?.has(ref))); };
  for (const booking of plan.bookings) { filter(booking); for (const option of booking.options) filter(option, booking.sourceIds); }
  for (const day of plan.days) for (const item of day.items) filter(item);
}
export function guideLinks(value: { text: string; url: string }[]) {
  return value.filter(link => /导览|全景图|游览图|地图|路线图/.test(link.text) && safeImageUrl(link.url)).slice(0, 8).map(link => ({ title: link.text.slice(0, 100), url: link.url }));
}
export function entityGuideLinks(trip: SavedTrip, target: MediaTarget) {
  return trip.sources.filter(source => source.state === 'read' && relevantSource(source, target)).flatMap(source => source.guideLinks || []).filter(link => safeImageUrl(link.url)).slice(0, 8);
}
const imageLoads = new Map<string, Promise<string>>();
const imagePayload = (photo: ReferencePhoto) => ({ url: photo.url, sourceUrl: photo.sourceUrl, observedAt: photo.queriedAt });
const imageKey = (photo: ReferencePhoto) => JSON.stringify(imagePayload(photo));
const rasterData = z.string().regex(/^data:image\/(?:png|jpeg|webp|gif|avif);base64,/);
export function cachedReferencePhoto(photo: ReferencePhoto): Promise<string | null> {
  return imageLoads.get(imageKey(photo)) || bridge('load_cached_reference_image', { payload: imagePayload(photo) })
    .then(result => z.object({ dataUrl: rasterData.nullable() }).parse(result).dataUrl);
}
export function loadReferencePhoto(photo: ReferencePhoto): Promise<string> {
  const key = imageKey(photo);
  const cached = imageLoads.get(key); if (cached) return cached;
  const loading = request('load_image', imagePayload(photo)).then(result => z.object({ dataUrl: rasterData }).parse(result).dataUrl).catch(error => { imageLoads.delete(key); throw error; });
  imageLoads.set(key, loading); if (imageLoads.size > 32) imageLoads.delete(imageLoads.keys().next().value!);
  return loading;
}
export async function fetchEntityMedia(trip: SavedTrip, target: MediaTarget, signal: AbortSignal, session?: import('./api-session').ApiSession): Promise<{ sources: Source[]; message: string }> {
  const pages = trip.sources.filter(source => source.kind === 'web');
  const matching = pages.filter(source => relevantSource(source, target));
  const urls = [...new Set([target.url, ...matching.map(source => source.url), ...pages.filter(source => target.sourceIds.includes(source.id)).map(source => source.url)].filter((url): url is string => !!url && !!safeImageUrl(url) && (target.kind !== 'hotel' || isCtripHotelDetail(url))))].slice(0, 3);
  if (!urls.length) return { sources: [], message: '尚无对应详情网址。可先补查酒店或景点的具体详情页，再读取图片。' };
  const result: Source[] = [], errors: string[] = [];
  const queue = [...urls];
  for (let index = 0; index < queue.length && index < 4; index++) {
    signal.throwIfAborted();
    try {
      const response = await (session ? session.request('read_page', { url: queue[index] }, signal, { stage: 'media' }) : request('read_page', { url: queue[index] }, signal));
      const page = z.object({ title: z.string(), url: z.string().optional(), content: z.string(), blocked: z.boolean().default(false), engine: z.string().optional(), images: z.unknown().optional(), links: z.array(z.object({ text: z.string(), url: z.string() })).default([]) }).parse(response);
      if (page.blocked) { errors.push('来源要求登录、验证或暂时无法读取'); continue; }
      const finalUrl = safeImageUrl(page.url || queue[index]); if (!finalUrl || target.kind === 'hotel' && !isCtripUrl(finalUrl)) continue;
      const queriedAt = session?.observationTime('read_page', { url: queue[index] }) || new Date().toISOString();
      result.push({ id: '', title: page.title, url: finalUrl, content: page.content.slice(0, 30000), excerpt: page.content.slice(0, 500), state: 'read', kind: 'web', queriedAt, engine: page.engine, images: observedImages(page.images), guideLinks: guideLinks(page.links) });
      if (target.kind === 'sight') for (const link of page.links) {
        const href = safeImageUrl(link.url);
        if (href && new URL(href).hostname === new URL(finalUrl).hostname && /导览|导游图|游览图|景区地图/.test(link.text) && !/\.(?:pdf|png|jpe?g|webp)(?:\?|$)/i.test(href) && !queue.includes(href) && queue.length < 4) queue.push(href);
      }
    } catch (error) { signal.throwIfAborted(); errors.push(error instanceof Error ? error.message : '图片来源暂时不可读'); }
  }
  const merged = mergeMediaSources(trip.sources, result), images = entityImages({ ...trip, sources: merged }, target);
  return { sources: result, message: images.length ? `已取得${images.filter(image => image.kind === 'photo').length}张参考照片、${images.filter(image => image.kind === 'map').length}张导览图。` : errors[0] || '对应来源未提供可确认的参考图片，可以打开原页面查看。' };
}
export function mergeMediaSources(current: Source[], incoming: Source[]): Source[] {
  const result = structuredClone(current);
  for (const source of incoming) {
    // Sharing photographs does not make two prices/dates the same observation.
    const index = result.findIndex(item => item.url === source.url && item.state === source.state && item.content === source.content
      && JSON.stringify(item.hotelContext) === JSON.stringify(source.hotelContext) && JSON.stringify(item.places) === JSON.stringify(source.places));
    if (index >= 0) {
      const original = result[index];
      original.images = observedImages([...original.images || [], ...source.images || []]);
      original.guideLinks = [...new Map([...original.guideLinks || [], ...source.guideLinks || []].map(link => [link.url, link])).values()].slice(0, 8);
      // Keep the cited body, query conditions and observation time unchanged.
    } else {
      if (result.length >= 200) throw new Error('证据存储已满，未覆盖已有报价和引用；请保留当前记录后继续整理。');
      let sequence = result.length + 1; while (result.some(item => item.id === `S${sequence}`)) sequence++;
      const id = source.id && !result.some(item => item.id === source.id) ? source.id : `S${sequence}`;
      result.push({ ...structuredClone(source), id });
    }
  }
  return result;
}

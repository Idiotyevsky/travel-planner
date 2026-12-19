import type { Source, TripDraft } from './types';
import { hotelContextMatches } from './hotel-quotes';
import { hotelOccupancy } from './travel-party';
import { hotelPublicBody } from './hotel-evidence';
import { nightsBetween } from './dates';

export type HotelRoomOffer = {
  name: string;
  bedInfo?: string;
  price: number;
  originalPrice?: number;
  stockHint?: string;
  cancellation?: string;
  breakfast?: string;
  freeCancel?: boolean;
};

/** Parse concrete bookable room + selling price from a read Ctrip hotel detail page. */
export type QuoteStay = { nights: number; rooms: number };

export function parseReadCtripRoomPrice(content: string, stay?: QuoteStay) {
  const offer = parseAllReadCtripRooms(content, stay)[0];
  return offer ? { roomName: offer.name, price: offer.price } : null;
}

/** Parse ALL concrete bookable room offers from a read Ctrip hotel page. */
export function parseAllReadCtripRooms(content: string, stay?: QuoteStay): HotelRoomOffer[] {
  const lines = content
    .split(/\n+/)
    .map(l => l.trim())
    .filter(Boolean);
  const stopIdx = lines.findIndex(l => /^(?:真实住客点评|酒店政策|附近的酒店|查看过的酒店|点评\s*\()/.test(l));
  const scanLines = stopIdx >= 0 ? lines.slice(0, stopIdx) : lines.slice(0, 140);

  const genericRoomTab = /^(?:大床房|双床房|单人房|双人房|家庭房|套房|标准间|全部房型)$/;
  const roomLineRe = /(?:大床房|双床房|单人房|双人房|家庭房|套房|标准间|亲子房|影音房|景观房|榻榻米房|床位)/;
  const seen = new Set<string>();
  const offers: HotelRoomOffer[] = [];

  for (let i = 0; i < scanLines.length; i++) {
    const line = scanLines[i];
    if (line.length < 3 || line.length > 52) continue;
    if (!roomLineRe.test(line) || (genericRoomTab.test(line) && !/[¥￥]/.test(scanLines[i + 1] ?? ""))) continue;
    if (/点评|评价|政策|押金|早餐费|收费|分钟|公里|距/.test(line)) continue;

    const foundAmounts: number[] = [];
    const metaBits: string[] = [];
    let unavailable = /售罄|售完|订完|订满|满房|无房|不可预[订定]/.test(line);
    let total = false;
    let unit = false;
    let stockHint: string | undefined;
    let cancellation: string | undefined;
    let breakfast: string | undefined;
    let freeCancel = false;

    for (let j = i + 1; j < Math.min(i + 28, scanLines.length); j++) {
      const next = scanLines[j].replace(/(\d)[,，](?=\d{3}(?:\D|$))/g, '$1');
      if (roomLineRe.test(next) && next.length <= 52) break;
      const stock = next.match(/(?:仅剩|剩余)\s*(\d+)\s*间/);
      if (/售罄|售完|订完|订满|满房|无房|暂无房|不可预[订定]|无法预[订定]|已抢光|sold out/i.test(next)
        || (stock && Number(stock[1]) < (stay?.rooms ?? 1))) {
        unavailable = true;
        break;
      }
      if (/早餐费|服务费|优惠券|立减|返现|附加费/.test(next) && !/含税|合计/.test(next)) continue;
      if (/合计|总计|总额|总价|共计|共\s*\d+\s*晚|[一二两三四五六七八九十\d]+晚(?:共|价格|费用|\s*[¥￥])|total/i.test(next)) {
        total = true;
        const count = next.match(/([一二两三四五六七八九十]|\d+)\s*晚/);
        const nights = count && (Number(count[1]) || '零一二三四五六七八九十'.indexOf(count[1].replace('两','二')));
        const rooms = next.match(/(\d+)\s*间/);
        if (!stay || (nights && nights !== stay.nights) || (rooms && Number(rooms[1]) !== stay.rooms)
          || (stay.rooms > 1 && !rooms)) unavailable = true;
      }
      if (/每晚|均价|每间|\/晚/.test(next)) unit = true;
      if (/押金|订金|钟点|小时/.test(next)) continue;
      if (/[¥￥]\s*[\d.]+\s*(?:元)?起|美元|港币|US\$|HK\$/.test(next)) unavailable = true;
      if (/\d张\d(?:\.\d+)?米|\d+(?:-\d+)?㎡|\d人入住|\d+(?:-\d+)?层|有窗|无窗|部分有窗/.test(next) && next.length <= 36) {
        metaBits.push(next);
      }
      if (/仅剩\d+间/.test(next)) stockHint = next.match(/仅剩\d+间/)?.[0];
      if (/含双早|含单早|含早餐|无早餐|无早|不含早/.test(next)) {
        breakfast = next.match(/含双早|含单早|含早餐|无早餐|无早|不含早/)?.[0];
      }
      if (/^(?:点评|附近的酒店|酒店政策|展示其余)/.test(next)) break;
      cancellation ||= next.match(/(?:入住当天|入住前|订单确认后|[0-9]+月[0-9]+日)[^。；]{0,26}(?:免费取消|不可取消)|不可取消/)?.[0];
      if (/免费取消/.test(next) && !/不可免费取消|不支持免费取消/.test(next)) freeCancel = true;

      for (const m of next.matchAll(/[¥￥]\s*(\d{2,5}(?:\.\d+)?)|(?:每晚|均价|房费|合计|总计|总价|共计)\s*[:：]?\s*(\d{2,5}(?:\.\d+)?)\s*元/g)) {
        const val = Number(m[1] || m[2]);
        if (val >= 40 && val <= 99999) foundAmounts.push(val);
      }
      if (/预订|预定/.test(next) && foundAmounts.length > 0) break;
    }

    // The ledger stores whole CNY per room-night. Don't multiply a stay total
    // or round an ambiguous offer into a different trip amount.
    if (unavailable || !foundAmounts.length || (total && (unit || foundAmounts.length !== 1))) continue;
    if (total && stay) {
      const perNight = foundAmounts[0] / (stay.nights * stay.rooms);
      if (!Number.isInteger(perNight) || perNight <= 0) continue;
      foundAmounts[0] = perNight;
    }
    if (foundAmounts.some(value => value > 6000 || !Number.isInteger(value))) continue;
    let price = foundAmounts[0];
    let originalPrice: number | undefined;
    if (foundAmounts.length > 2) continue;
    if (foundAmounts.length === 2) {
      if (foundAmounts[0] > foundAmounts[1] && foundAmounts[1] >= foundAmounts[0] * 0.3) {
        originalPrice = foundAmounts[0];
        price = foundAmounts[1];
      } else if (new Set(foundAmounts).size > 1) {
        continue;
      }
    }

    const dedupeKey = `${line}:${price}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    offers.push({
      name: line,
      bedInfo: metaBits.length ? [...new Set(metaBits)].slice(0, 3).join(' · ') : undefined,
      price,
      originalPrice,
      stockHint, cancellation,
      breakfast,
      freeCancel,
    });
    if (offers.length >= 8) break;
  }

  return offers.sort((a, b) => a.price - b.price);
}

// A successful page read alone is not evidence of a rate for this party.
export function verifiedRoomSamples(sources: Source[], draft: TripDraft, now = Date.now()) {
  const party = hotelOccupancy(draft);
  const seen = new Set<string>();
  const quotes = [];
  for (const source of [...sources].sort((a,b) => b.queriedAt.localeCompare(a.queriedAt))) {
    const query = source.hotelContext?.requested;
    if (!query || !source.content || query.checkIn < draft.startDate || query.checkOut > draft.endDate) continue;
    const {propertyId, checkIn, checkOut} = query;
    const key = [propertyId, checkIn, checkOut].join('/');
    if (seen.has(key) || !hotelContextMatches(source, {propertyId,checkIn,checkOut,...party}, now)) continue;
    seen.add(key);
    const nights = nightsBetween(checkIn,checkOut);
    const [offer] = parseAllReadCtripRooms(hotelPublicBody(source), {nights, rooms: party.rooms});
    if (!offer || /床位/.test(offer.name)) continue;
    quotes.push({sourceId:source.id, propertyId, hotel:source.title.slice(0,80), checkIn, checkOut,
      room:offer.name, nightly:offer.price, rooms:party.rooms, nights, total:offer.price * nights * party.rooms,
      breakfast:offer.breakfast, cancellation:offer.cancellation, stock:offer.stockHint});
  }
  return quotes;
}

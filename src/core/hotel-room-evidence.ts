const compact = (text: string) => text.replace(/\s/g, '');

/** Common room labels are only discovered here, never invented. Each match must
 * also pass the observed row boundary/bed/price parser below. Custom labels can
 * still be supplied explicitly by a candidate. */
export function observedHotelRooms(content:string):string[] {
  const names=[...content.replace(/\s/g,'').matchAll(/((?:(?:豪华|高级|经济|商务|标准|精致|舒适|雅致|优选|优享|精品|精选|特价|海景|江景|景观|阳光|家庭|行政|普通|大|小)){0,2}(?:大床房|双床房|单人房|双人房|三人房|四人房|三床房|家庭房|套房|标准间|单间|床位)[A-Z]?)/g)].map(match=>match[1]);
  return [...new Set(names)].filter(name=>hotelRoomPassages(content,name).length>0);
}

const GENERIC_ROOM_CATEGORIES = new Set(['大床房', '双床房', '单人房', '双人房', '家庭房', '套房', '标准间']);

/** A quoted amount or policy must lie inside one observed room row. */
export function hotelRoomQuoteMatches(content:string,label:string,quote:string):boolean {
  const text=compact(quote);
  if (text.length < 4) return false;
  const cleanLabel = compact(label.replace(/[（(](?:\d张)?\d(?:\.\d+)?米(?:双人|单人|大)?床[）)]$/,''));
  if (hotelRoomPassages(content,label).some(row=>row.includes(text) && text.startsWith(row.slice(0,cleanLabel.length)))) {
    return true;
  }
  // Legacy candidates may carry a bare category label (e.g. "大床房"); allow matching a
  // concrete observed room row of that exact same category (e.g. "精致大床房") verbatim.
  if (GENERIC_ROOM_CATEGORIES.has(cleanLabel)) {
    const concreteRooms = observedHotelRooms(content).filter(name => name !== cleanLabel && name.endsWith(cleanLabel));
    return concreteRooms.some(concrete =>
      hotelRoomPassages(content, concrete).some(row => row.includes(text) && text.startsWith(compact(concrete))),
    );
  }
  return false;
}

/** Find room rows, not page-wide filters or a different room with the same suffix. */
export function hotelRoomPassages(content: string, label: string, includePolicies = false): string[] {
  const text = compact(content), room = compact(label);
  const bed = room.match(/[（(]((?:\d张)?\d(?:\.\d+)?米(?:双人|单人|大)?床)[）)]$/);
  const name = bed ? room.slice(0, bed.index) : room;
  if (name.length < 2) return [];
  const result: string[] = [];
  for (let at = text.indexOf(name); at >= 0; at = text.indexOf(name, at + name.length)) {
    // The same generic name is often a substring of 高级大床房/商务大床房.
    if (/(?:高级|商务|豪华|舒适|优享|特价|景观|行政|家庭|精选|阳光)$/.test(text.slice(Math.max(0, at - 8), at))) continue;
    const tail = text.slice(at + name.length, at + name.length + 700);
    // Whitespace removal joins “1张1.8米大床” and “房间详情”.
    const next = tail.search(/(?:大床房(?!间详情)|双床房(?!间详情)|标准间|家庭房|套房|床位)/);
    let body = tail.slice(0, next < 0 ? 700 : next);
    // Stop before another row, reviews, breakfast charges or common hotel policies.
    const boundary = body.search(/真实住客点评|酒店政策|酒店简介|附近的酒店|展示额外|展示其余/);
    if (boundary >= 0) body = body.slice(0, boundary);
    const book = body.indexOf('预订');
    if (book >= 0) body = body.slice(0, book + 2);
    if (bed && !body.includes(bed[1].match(/\d(?:\.\d+)?米/)![0])) continue;
    // A filter label followed by other filters is not a room identity.
    // Some rendered pages place a photo counter immediately before the bed count.
    // It is not capacity evidence, but the following bed/room/price row is still usable.
    const policy = includePolicies && /^(?:含税|已含|不含|未含|税费|税金|服务费|入住|免费取消|不可取消|不可退|不予退款|下单|预订成功|订单确认|付款)/.test(body);
    if (!policy && !/^(?:[（(][^）)]{0,35}[）)])?(?:\d{1,2})?(?:[，,:：·-]|\d+张|\d+间(?:客房)?(?:共|×|\d|含税|全程|总价)|可住|可入住|可退押金|每(?:间|床)?每?晚|房费|总价|全程|合计|共\d+晚|[¥￥]|\d+元|房间详情|\d+(?:\.\d+)?[㎡米]|无窗|有窗|独立)/.test(body)) continue;
    result.push(name + body);
  }
  return [...new Set(result)];
}

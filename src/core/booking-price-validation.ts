import { bookingOptionSchema } from './types';
import { factValidity } from './evidence-freshness';
import { ctripPropertyId, hotelPropertyKey, hotelPropertyName } from './hotels';
import { hotelRoomPassages } from './hotel-room-evidence';
import { hotelRoomPriceIssue } from './hotel-quotes';
import { bookingCurrencyIssue } from './price-currency';
import { yuanAmounts } from './price-evidence';
import { findProductPriceEvidence } from './product-price-evidence';
import { exactTransportPriceEvidence } from './transport-service';
import type { Check, Source, TravelPlan, TripDraft } from './types';
import { applicableTicketFareEvidence, bookingFareChecks, bookingFareConcerns, fareIssueText } from './booking-fares';

type Booking = TravelPlan['bookings'][number];
type Option = Booking['options'][number];

function quarantine(option: Option, issue: NonNullable<Option['priceIssue']>, message: string, keepObservation = false) {
  const disputedPrice = option.price;
  const clean = (value: string) => value.replace(/[^。；;！!？?\r\n]+[。；;！!？?]?/g, sentence => {
    const converted = issue === 'currency_unverified' && /汇率|匯率|折合|换算|換算|约合/.test(sentence);
    return converted || disputedPrice !== null && yuanAmounts(sentence).includes(disputedPrice) ? '' : sentence;
  }).trim();
  option.priceIssue = issue;
  option.detail = clean(option.detail);
  option.conditions = clean(option.conditions);
  option.cancellation = clean(option.cancellation);
  option.price = null;
  option.priceType = 'unknown';
  option.appliesTo = message;
  option.priceText = '';
  option.evidence = '';
  delete option.priceScope;
  delete option.hotelQuote;
  delete option.estimate;
  if (!keepObservation) delete option.observedPrice;
}

function hotelPriceEvidence(booking: Booking, option: Option, sources: Source[], source: Source, amount: number) {
  const candidate = { booking, option, key: '', optionIndex: 0, total: null };
  const propertyId = ctripPropertyId(source.url);
  if (!source.content || !propertyId || hotelPropertyKey(candidate, sources) !== `ctrip:${propertyId}`) return;
  const room = option.name.replace(hotelPropertyName(candidate), '').trim();
  return [option.evidence, ...hotelRoomPassages(source.content, room)].find(quote => !hotelRoomPriceIssue(room, source, quote, amount, option.priceBasis));
}

function hasIndependentHotelObservation(booking: Booking, option: Option, sources: Source[]) {
  const observed = option.observedPrice;
  if (booking.category !== 'hotel' || !observed || observed.estimate) return false;
  const source = sources.find(source => source.id === observed.sourceId && source.state === 'read');
  return !!source && hotelPriceEvidence(booking, { ...option, evidence: observed.quote, priceBasis: observed.basis }, sources, source, observed.price) === observed.quote;
}

// Explicit, open-ended public admission policies only. A free booking
// channel, a concession or a free extra does not waive the entrance fee.
function freeAdmission(source: Source, name: string, startDate?: string) {
  if (!startDate || !/^https:\/\/[\w.-]+\.gov\.cn\//i.test(source.url) ||
      !/免费|免票/.test(name) || /索道|讲解|联票|套票|接驳|游船|观光车|演出|夜游/.test(name)) return;
  for (const line of source.content?.split(/[。\n]/) || []) {
    if (line.length>250 || /仅限|限时|期间|节假日|特定|部分|儿童|老人|学生|游客凭|居民|不再|取消免票|恢复收费|试行|截至|另收费|不含|除外|工作日|周末/.test(line)) continue;
    const m=/自(20\d\d)年(\d{1,2})月(\d{1,2})日起[，,]?([\u4e00-\u9fff]{2,24}(?:景区|公园|博物馆|纪念馆|寺|园))(?:（含[^）]+）)?[，,]?(?:将|实行)?(?:免票开放|免费开放|免票政策)/.exec(line);
    if (!m || !name.includes(m[4]) || !source.title.includes(m[4])) continue;
    const date=m[1]+'-'+m[2].padStart(2,'0')+'-'+m[3].padStart(2,'0');
    if (date<=startDate && new Date(date).getTime()>0) return line.trim();
  }
}

// Preserve a free but reservation-required visit when the model put it
// only in the itinerary and the zero-cost ledger line.
export function includeFreeReservations(plan: TravelPlan, sources: Source[], draft: TripDraft) {
  for (const day of plan.days) for (const item of day.items) {
    if (item.category!=='sight' || item.bookingId || plan.bookings.length>=30 || !item.location ||
        !/(?:须|需|必须|需要|务必)(?:至少|提前|[一二三四五六七0-9]|天|实名|线上|分时)*预约/.test(item.description) ||
        /无需预约|不需预约|不用预约|免预约/.test(item.description)) continue;
    const venue = item.location.trim();
    if (venue.length<3 || plan.bookings.some(b=>b.category==='ticket' && (b.title.includes(venue) || b.options.some(o=>o.name.includes(venue))))) continue;
    const label = venue+'预约';
    const lines = plan.budget.flatMap(row=>row.items||[]).filter(line=>line.label===label && !line.costId);
    if (lines.length!==1 || lines[0].unitPrice!==0) continue;
    const name = venue+'免费预约';
    for (const source of sources) {
      if (!item.sourceIds.includes(source.id) || source.kind!=='web' || source.state!=='read' || !factValidity(source,'price').fresh) continue;
      const evidence=freeAdmission(source,name,draft.startDate);
      if (!evidence?.includes('预约') || !evidence.includes(venue)) continue;
      const id='admission-'+source.id;
      if (plan.bookings.some(b=>b.id===id)) break;
      const sourceIds=[source.id];
      const option=bookingOptionSchema.parse({name,price:0,priceType:'page',priceBasis:'person',selected:true,
        evidence,priceText:'免票',url:source.url,sourceIds,conditions:'需预约，具体时段以官方渠道为准'});
      plan.bookings.push({id,title:label,category:'ticket',priority:'high',strategy:'免票，出发前请完成预约。',
        when:day.date+' 入园，预约余量待核',channel:'官方公告',url:source.url,alternative:'',sourceIds,options:[option]});
      item.bookingId=id;
      item.optionIndex=0;
      break;
    }
  }
}

function checkOption(booking: Booking, option: Option, sources: Source[], locked: boolean, dated?: ReturnType<typeof applicableTicketFareEvidence>, startDate?:string) {
  const alternatives = booking.options.map(item => item.name);
  const currencyIssue = bookingCurrencyIssue(option, sources, alternatives);
  if (currencyIssue) {
    if (!locked) quarantine(option, 'currency_unverified', `${currencyIssue}。人民币金额暂不入账。`, hasIndependentHotelObservation(booking, option, sources));
    else option.priceIssue = 'currency_unverified';
    return;
  }
  if (option.priceOrigin && option.price !== null) {
    if (!locked) {
      option.priceType = 'estimate';
      delete option.priceScope;
      option.evidence = option.priceOrigin.quote;
      option.appliesTo = '原币参考价按有依据的汇率折算。实际支付汇率可能变化。';
    }
    delete option.priceIssue;
    return;
  }
  if (locked || option.price === null || !['page', 'estimate'].includes(option.priceType)) return;
  // Only a claimed page observation is reclassified here. Other transparent
  // estimates have their own basis and do not become quotes by this check.
  if (option.priceType !== 'page' && (option.estimate || !option.priceScope)) return;
  const amount = option.price;
  const cited = sources.filter(source => option.sourceIds.includes(source.id));
  const evidence = cited.filter(source => source.state === 'read' && source.content).flatMap(source => {
    const quote = booking.category === 'hotel' ? hotelPriceEvidence(booking, option, sources, source, amount)
      : booking.category === 'transport' && option.transportService ? exactTransportPriceEvidence(source, option, amount)
      : (booking.category==='ticket' && amount===0 ? freeAdmission(source,option.name,startDate) : undefined) || findProductPriceEvidence(source.content!, option.name, amount, { alternatives });
    return quote ? [{ quote, source }] : [];
  });
  const current = dated ? factValidity(dated.source, 'price').fresh ? dated : undefined : evidence.find(({ source }) => factValidity(source, 'price').fresh);
  const bound = dated || current || evidence[0];
  if (bound) {
    delete option.priceIssue;
    option.evidence = bound.quote;
    if (!current) {
      option.priceType = 'estimate';
      option.priceScope = 'stale_reference';
      option.appliesTo = '采用此前的已读参考金额。指定日期价格待确认。';
    } else if (option.priceScope !== 'trip_quote') option.priceScope = 'page_reference';
    return;
  }
  // An unread but exact matching decision aid is only a planning estimate.
  if (booking.category !== 'hotel' && !option.transportService && cited.every(source => source.state !== 'read') && cited.some(source =>
    source.state === 'discovered' && findProductPriceEvidence(source.excerpt, option.name, amount, { alternatives }))) {
    option.priceType = 'estimate';
    option.appliesTo = '搜索摘要参考，详情和适用范围待核查。';
    option.evidence = '';
    option.priceText = '';
    delete option.priceScope;
    return;
  }
  // When a real webpage splits product title and price across layout blocks,
  // downgrade to a transparent planning estimate as long as the amount appears
  // in the read source without belonging to a different competing ticket/seat type.
  if (booking.category !== 'hotel' && !option.transportService) {
    const normalizedOption = option.name.normalize('NFKC').replace(/[\s，,。.（）()]/g, '').toLowerCase();
    const otherProducts = /(?:成人|大学生|学生|儿童|长者|老人|标准|优惠|豁免|全价|半价|团体|家庭|亲子)(?:门|門)?票|(?:商务|一等|二等|特等|无)座|硬座|软座|硬卧|软卧|经济舱|公务舱|头等舱/g;
    const softReference = cited.some(source => {
      if (source.state !== 'read' || !source.content) return false;
      const lines = source.content.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
      const matchingLines = lines.filter(line => yuanAmounts(line).includes(amount));
      if (!matchingLines.length) return false;
      return matchingLines.some(line => {
        const key = line.normalize('NFKC').replace(/[\s，,。.（）()]/g, '').toLowerCase();
        const conflictingTerm = [...key.matchAll(otherProducts)].some(([term]) => !normalizedOption.includes(term));
        const conflictingAlt = alternatives.some(alt => {
          const altKey = alt.normalize('NFKC').replace(/[\s，,。.（）()]/g, '').toLowerCase();
          return altKey.length >= 2 && altKey !== normalizedOption && !normalizedOption.includes(altKey) && key.includes(altKey);
        });
        return !conflictingTerm && !conflictingAlt;
      });
    });
    if (softReference) {
      delete option.priceIssue;
      option.priceType = 'estimate';
      option.appliesTo = '页面参考估算，具体票种与指定日期价格以预订页为准。';
      delete option.priceScope;
      return;
    }
  }
  quarantine(option, 'product_mismatch', '金额无法绑定到已读的同一商品。该金额暂不入账。', hasIndependentHotelObservation(booking, option, sources));
}

export function quarantineBookingPrices(plan: Pick<TravelPlan, 'bookings'> & Partial<Pick<TravelPlan, 'days'>>, sources: Source[], bookedIds: readonly string[] = [], fareContext?: { draft: TripDraft; hold: boolean }): Check[] {
  const checks: Check[] = [];
  for (const booking of plan.bookings) for (const [index, option] of booking.options.entries()) {
    const locked = bookedIds.includes(booking.id);
    const trip = fareContext && { plan, sources, draft: fareContext.draft };
    const concerns = trip && booking.category !== 'hotel' ? bookingFareConcerns(trip, booking, index) : [];
    const adopted = option.priceOrigin ? option.priceOrigin.amount : option.price;
    const historical = !fareContext?.hold && adopted !== null && !option.priceIssue && concerns.some(concern =>
      concern.currency === (option.priceOrigin?.currency || 'CNY') && concern.entries.some(({ observation }) => observation.amount === adopted && option.sourceIds.includes(observation.source.id)));
    if (!historical || bookingCurrencyIssue(option, sources, booking.options.map(item => item.name))) checkOption(booking, option, sources, locked,
      trip && !concerns.length ? applicableTicketFareEvidence(trip, booking, index) : undefined, fareContext?.draft.startDate);
    if (!locked && fareContext?.hold && concerns.length) {
      const dated = concerns.find(concern => concern.issue === 'other_date');
      const evidence = dated?.entries[0].observation.quote || option.evidence;
      quarantine(option, 'quote_conflict', `${dated ? `${fareIssueText.other_date}，请核对新日期的价格` : '同一票种的报价需要核对'}。待确认后再计入当前预算。`);
      option.evidence = evidence;
    }
    for (const stay of option.stayPrices || []) {
      const scoped = { ...option, hotelQuote: undefined, observedPrice: undefined, policyObservation: undefined, estimate: undefined, priceScope: undefined, ...stay, priceOrigin: stay.priceOrigin, priceIssue: stay.priceIssue };
      checkOption(booking, scoped, sources, locked);
      Object.assign(stay, {
        price: scoped.price, priceIssue: scoped.priceIssue, priceType: scoped.priceType, priceScope: scoped.priceScope,
        priceText: scoped.priceText, appliesTo: scoped.appliesTo, evidence: scoped.evidence, hotelQuote: scoped.hotelQuote, cancellation: scoped.cancellation,
        estimate: scoped.estimate, observedPrice: scoped.observedPrice,
      });
    }
    const issue = option.priceIssue === 'product_mismatch' ? option : option.stayPrices?.find(price => price.priceIssue === 'product_mismatch');
    if (issue) checks.push({ severity: 'warning', code: 'booking_price_unbound', scope: `${booking.id}:${index}`, message: `${booking.title} · ${option.name}：${issue.appliesTo}` });
  }
  return fareContext ? [...checks, ...bookingFareChecks({ plan, sources, draft: fareContext.draft })] : checks;
}

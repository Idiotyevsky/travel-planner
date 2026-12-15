import type { Check, Source, TravelPlan } from './types';
import { amountsInCurrency, currencyNames, findProductPriceEvidence } from './product-price-evidence';

type Option = TravelPlan['bookings'][number]['options'][number];
const clean = (text: string) => text.normalize('NFKC').replace(/\s/g, '');
const numeric = (value: number) => {
  const [whole, decimal] = String(value).split('.');
  return decimal ? `${whole}\\.${decimal}0*(?![\\d.])` : `${whole}(?:\\.0+)?(?![\\d.])`;
};
const foreignCurrencies = (Object.keys(currencyNames) as Array<keyof typeof currencyNames>).filter(currency => currency !== 'CNY');
const foreignMention = new RegExp(foreignCurrencies.map(currency => currencyNames[currency]).join('|'), 'i');
const conversionTerms = /汇率|折合|换算|匯率|換算|约合/;

/** Currency is determined by the original product cell and an independently read rate. */
export function convertedPriceIssue(option: Option, sources: Source[], alternatives?: string[]): string | undefined {
  const original = option.priceOrigin;
  if (!original) return '没有保存原币与汇率';
  const price = sources.find(source => source.id === original.sourceId && source.state === 'read');
  const rate = sources.find(source => source.id === original.rateSourceId && source.state === 'read');
  const quote = clean(original.quote), rateQuote = clean(original.rateQuote), alias = currencyNames[original.currency];
  const originalAmount = new RegExp(`(?<![\\d.])${numeric(original.amount)}`).test(quote.replace(/(?<=\d)[,，](?=\d)/g, ''));
  if (!originalAmount || !price?.content || !option.sourceIds.includes(price.id) || !clean(price.content).includes(quote)) return '原币房费或票价缺少对应原文';
  if (alternatives) {
    const passage = clean(findProductPriceEvidence(price.content, option.name, original.amount, { alternatives, currency: original.currency }) || '');
    if (!passage || !passage.includes(quote) && !quote.includes(passage)) return '原币房费或票价无法绑定到当前商品';
  } else if (!amountsInCurrency(quote, original.currency).includes(original.amount) &&
    !new RegExp(`(?:每位票[价價]|每人票[价價]|PricePerPerson)\\((?:${alias})\\)${numeric(original.amount)}`, 'i').test(quote)) return '原币房费或票价缺少对应原文';
  const base = original.rateBase ?? 1;
  const exchanged = Math.round(base * original.rateToCny * 100000000) / 100000000;
  const equality = '(?:=|兑换|可兑换|兑|约合|≈|约为)';
  const yuan = '(?:CNY|RMB|人民币(?:元)?|人民幣(?:元)?)';
  const forward = `(?<![\\d.])${numeric(base)}(?:${alias})${equality}${numeric(exchanged)}${yuan}`;
  const inverse = `(?<![\\d.])${numeric(exchanged)}${yuan}${equality}${numeric(base)}(?:${alias})`;
  const ratePattern = new RegExp(`${forward}|${inverse}`, 'i');
  if (original.currency === 'CNY' ? original.rateToCny !== 1 : !rate?.content || !clean(rate.content).includes(rateQuote) || !ratePattern.test(rateQuote)) return '人民币汇率缺少可复核原文';
  if (option.price !== Math.round(original.amount * original.rateToCny * 100) / 100) return '人民币金额与原币乘汇率不一致';
}

export function bookingCurrencyIssue(option: Option, sources: Source[], alternatives?: string[]) {
  if (option.priceOrigin) return convertedPriceIssue(option, sources, alternatives);
  const details = [option.detail, option.evidence, option.priceText, option.appliesTo].join(' ');
  const explicitQuote = [option.evidence, option.priceText].join(' ');
  if (option.priceIssue === 'currency_unverified' || foreignMention.test(details) && conversionTerms.test(details) ||
    foreignCurrencies.some(currency => amountsInCurrency(explicitQuote, currency).length > 0)) {
    return '外币换算缺少可复核的原币或汇率资料';
  }
}

export function checkPriceCurrencies(plan: Pick<TravelPlan, 'bookings'>, sources: Source[], bookedIds: readonly string[] = []): Check[] {
  const checks: Check[] = [];
  for (const booking of plan.bookings) for (const [index, option] of booking.options.entries()) {
    const prices = [option, ...(option.stayPrices || []).map(price => ({ ...option, ...price, priceOrigin: price.priceOrigin, priceIssue: price.priceIssue }))];
    for (const [priceIndex, price] of prices.entries()) {
      const issue = bookingCurrencyIssue(price, sources, booking.options.map(item => item.name));
      if (!issue) continue;
      const locked = bookedIds.includes(booking.id), removed = price.price === null;
      const scope = `${booking.id}:${index}${priceIndex ? `:stay:${priceIndex}` : ''}`;
      checks.push({
        severity: removed || locked ? 'warning' : 'error',
        code: removed ? 'currency_conversion_missing' : locked ? 'currency_conversion_booked' : 'currency_conversion_invalid',
        scope,
        message: `${booking.title}：${issue}。${removed ? '人民币金额未计入预算，保留原币资料供补查。' : locked ? '保留已订记录中的历史金额，换算仍待核对。' : '不能作为已核实价格。'}`,
      });
    }
  }
  return checks;
}

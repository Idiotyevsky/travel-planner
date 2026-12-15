/** Currency amounts, never substring matches (100 is not 1000, nor USD 100 CNY 100). */
export function yuanAmounts(text: string): number[] {
  const pattern = /(?:[¥￥]|CNY|RMB|人民币|人民幣)\s*[:：]?\s*(\d[\d,，]*(?:\.\d+)?)(?![\d.])|(\d[\d,，]*(?:\.\d+)?)\s*(?:元|CNY|RMB|人民币|人民幣)/gi;
  return [...text.matchAll(pattern)].flatMap(match => {
    const before = text.slice(Math.max(0, match.index! - 10), match.index!);
    const after = text.slice(match.index! + match[0].length);
    const foreign = '(?:USD|MOP[$]?|HKD|EUR|€|(?:US|HK)[$]|澳门[元币]|澳門[元幣]|港[元币幣]|美元|美金|欧元|歐元)';
    if (new RegExp(`${foreign}\\s*[:：]?\\s*$`, 'i').test(before) || new RegExp(`^\\s*${foreign}`, 'i').test(after)) return [];
    if (/(?:已省|立减|减免|优惠券|抵扣|押金|订金|定金)\s*$/.test(before)) return [];
    const amount = Number((match[1] || match[2]).replace(/[,，]/g, ''));
    return Number.isFinite(amount) ? [amount] : [];
  });
}
export const hasYuanPrice = (text: string, price: number) => yuanAmounts(text).includes(price);
export const compactQuote = (text: string) => text.replace(/\s+/g, '');
/** A negative or partial tax statement cannot establish an all-in price. */
export function includesAllTaxes(text: string): boolean {
  const value = compactQuote(text);
  if (/(?:不|未|非|不完全|仅部分)(?:包含|包括|含).{0,8}(?:税|服务费)|(?:税费|税金|服务费).{0,12}(?:另收|另计|另付|未含|不含|额外|需支付)|(?:另收|另计|另付).{0,8}(?:税|服务费)/.test(value)) return false;
  return /含税|已含.{0,12}税费|税费和服务费已包含/.test(value);
}
export const cancellationDeadline = (text: string) => /(?:入住(?:当天|当日|前(?:一|\d+)天)?|\d{1,2}月\d{1,2}日|\d{4}-\d{2}-\d{2}).{0,12}\d{1,2}[:：]\d{2}/.test(text)
  || /(?:订单确认|下单|预订成功|付款)(?:后|起).{0,8}\d+\s*(?:分钟|小时|天)内/.test(text);
/** A free window may be followed by a non-refundable deadline. Negated labels are never free. */
export function cancellationKind(text: string): 'free' | 'non_refundable' | 'unknown' {
  const positive = text.replace(/(?:不支持|不可|不能|无法|不享受|无|非)免费取消/g, '');
  if (/免费取消/.test(positive) && cancellationDeadline(positive)) return 'free';
  return /不可取消|不得取消|不支持取消|无法取消|不予退款|不可退|取消不退款/.test(text) ? 'non_refundable' : 'unknown';
}

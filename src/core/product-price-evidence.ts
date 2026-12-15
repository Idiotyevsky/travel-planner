import { yuanAmounts } from './price-evidence';

export const currencyNames = {
  CNY: 'CNY|RMB|人民幣|人民币', MOP: 'MOP[$]|MOP|澳门元|澳門元|澳门币|澳門幣',
  HKD: 'HK[$]|HKD|港元|港币|港幣', USD: 'US[$]|USD|美元|美金', EUR: '€|EUR|欧元|歐元',
} as const;
export type ProductCurrency = keyof typeof currencyNames;

function productName(text: string) {
  return text.normalize('NFKC').replace(/成人[门門]票/g, '成人票').replace(/儿童[门門]票/g, '儿童票')
    .replace(/學生/g, '学生').replace(/兒童/g, '儿童').replace(/長者/g, '长者').replace(/優惠/g, '优惠')
    .replace(/[\p{White_Space}\p{Punctuation}]+/gu, '').toLowerCase();
}

const productTerms = /(?:成人|大学生|学生|儿童|长者|老人|标准|优惠|豁免|全价|半价|团体|家庭|亲子)(?:门|門)?票|(?:商务|一等|二等|特等|无)座|硬座|软座|硬卧|软卧|经济舱|公务舱|头等舱/g;
const numberText = '(\\d[\\d,，]*(?:\\.\\d+)?)';
const valueOf = (text: string) => Number(text.replace(/[,，]/g, ''));
const amountCell = /^(?:[¥￥]\s*)?\d[\d,，]*(?:\.\d+)?\s*(?:元)?$|^免费$/;

export function amountsInCurrency(text: string, currency: ProductCurrency) {
  if (currency === 'CNY') return yuanAmounts(text);
  const alias = currencyNames[currency];
  const pattern = new RegExp(`(?:${alias})\\s*[:：]?\\s*${numberText}(?![\\d.])|(?<![\\d.])${numberText}\\s*(?:${alias})`, 'gi');
  return [...text.matchAll(pattern)].map(match => valueOf(match[1] || match[2]));
}

function priceColumn(heading: string, currency: ProductCurrency) {
  if (!/收费|費用|费用|[价價]|Price|Cost|Fare/i.test(heading)) return false;
  const declared = (Object.keys(currencyNames) as ProductCurrency[]).filter(key => new RegExp(currencyNames[key], 'i').test(heading));
  return declared.length ? declared.length === 1 && declared[0] === currency : currency === 'CNY' && /[（(][￥¥元][）)]/.test(heading);
}

function tableCells(line: string) {
  return line.replace(/^\|\s*|\s*\|$/g, '').split(/\t+|\|/).map(cell => cell.trim());
}

/** A sentence or table row supplies both the product and its price. Adjacent
 * sentences are independent unless a standalone product heading labels a price cell. */
export function findProductPriceEvidence(content: string, product: string, amount: number, options: { alternatives?: string[]; currency?: ProductCurrency } = {}) {
  const name = productName(product), currency = options.currency || 'CNY';
  if (name.length < 2 || /^(?:门票|門票|车票|車票|火车票|高铁票|船票|机票|門票價格|票价|票價)$/.test(name)) return;
  const alternatives = (options.alternatives || []).map(productName).filter(other => other.length >= 2 && other !== name);
  const identifies = (text: string) => {
    const key = productName(text);
    if (!key.includes(name) || alternatives.some(other => !name.includes(other) && key.includes(other))) return false;
    if (/^[a-z]+\d+$/.test(name) && !new RegExp(`(?:^|[^a-z0-9])${name}(?![a-z0-9])`, 'i').test(text.normalize('NFKC'))) return false;
    return [...key.matchAll(productTerms)].every(([label]) => name.includes(productName(label)));
  };
  const priceMatches = (text: string, bare = false) => {
    if (amount === 0 && /(?:^|票|入场|参观|[：:])\s*免费(?:[，。\s]|$)/.test(text.trim())) return true;
    if (bare && amountCell.test(text.trim()) && valueOf(text.trim()) === amount) return true;
    const amounts = [...new Set(amountsInCurrency(text, currency))];
    return amounts.length === 1 && amounts[0] === amount;
  };
  const lines = content.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  let headers: string[] = [];
  for (const [i, line] of lines.entries()) {
    const cells = tableCells(line);
    if (cells.length > 1) {
      if (cells.some(cell => priceColumn(cell, currency))) { headers = cells; continue; }
      const productColumn = headers.findIndex(header => /^(?:票种|票種|票类|票類|票型|类别|類別|产品|產品|项目|項目|席别|席別|type|product|fare class)$/i.test(header));
      if (headers.length === cells.length && productColumn >= 0 && identifies(cells[productColumn]) && cells.some((cell, column) => priceColumn(headers[column], currency) && priceMatches(cell, true))) return line;
    } else headers = [];
    const sentences = line.split(/[。！？；;!?]/);
    for (const sentence of sentences) {
      if (identifies(sentence) && priceMatches(sentence)) return sentence.trim();
      for (const clause of sentence.split(/(?<!\d)[,，]|[,，](?!\d)|、/)) {
        if (identifies(clause) && priceMatches(clause)) return clause.trim();
      }
    }
    if (productName(line) === name) {
      let priceIndex = i + 1;
      while (priceIndex < i + 5 && /^(?:提前\d+天享|无早餐|有早餐|含早餐|限时取消|免费取消)$/.test(lines[priceIndex])) priceIndex++;
      const next = lines[priceIndex];
      if (next && amountCell.test(next.replace(/^(?:票[价價]|金額|金额|售价)\s*[:：]\s*/, '')) && priceMatches(next)) {
        return lines.slice(i, priceIndex + 1).join('\n');
      }
    }
  }
  // Native innerText can flatten a horizontal fee table into ordered column
  // headings followed by an explicit currency header and the same count of prices.
  for (const [i, heading] of lines.entries()) {
    if (!priceColumn(heading, currency)) continue;
    const labels: string[] = [];
    for (let column = i - 1; column >= 0 && labels.length < 12 && /票$/.test(productName(lines[column])) && productName(lines[column]).length <= 12; column--) labels.unshift(lines[column]);
    if (labels.length < 2 || new Set(labels.map(productName)).size !== labels.length) continue;
    const column = labels.findIndex(label => productName(label) === name);
    const values = lines.slice(i + 1, i + 1 + labels.length);
    if (column >= 0 && values.length === labels.length && values.every(value => amountCell.test(value)) && priceMatches(values[column], true)) {
      return [...labels, heading, ...values].join('\n');
    }
  }
}

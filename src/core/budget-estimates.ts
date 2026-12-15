type Line = { label: string; unitPrice: number; quantity: number; priceType?: 'estimate' | 'reference'; basis?: string };
type Pending = { costId?: string; label: string; quantity: number };
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const priced = (value: unknown): value is Line => !!value && typeof value === 'object' && typeof (value as Line).label === 'string' && finite((value as Line).unitPrice) && finite((value as Line).quantity) && (value as Line).quantity > 0;
const pending = (value: unknown): value is Pending => !!value && typeof value === 'object' && typeof (value as Pending).label === 'string' && finite((value as Pending).quantity) && (value as Pending).quantity > 0;

/** Recover only an explicitly stated estimate. Never turn an allocation, ceiling,
 * range endpoint or unknown cost into a made-up price to make a budget fit. */
function explicitEstimate(text: string, quantity: number): Line | undefined {
  if (!/估算|预估|预计|暂估|暂按|估计/.test(text) || /预算上限|额度|以内|不超过|元起|免费|免票|[\d.]\s*[-~～—至]\s*[\d.]/.test(text)) return;
  const numeric = '(\\d+(?:\\.\\d+)?)';
  const perUnit = new RegExp(`${numeric}\\s*元\\s*[\\/／]\\s*(人|间|天|晚|次|程|份)(?![\\/／])`);
  const each = text.match(perUnit);
  const basis = `沿用原记录明确写出的估算：${text}`.slice(0, 1500);
  // A compound unit (person/day or room/night) cannot be reconstructed from a
  // single legacy quantity. Leave it unknown instead of guessing missing factors.
  if (/元\s*[/／]\s*(?:人|间)\s*[/／]/.test(text)) return;
  if (each) return { label: text, unitPrice: Number(each[1]), quantity, priceType: 'estimate', basis };
  const values = [...text.matchAll(/(\d+(?:\.\d+)?)\s*元/g)];
  if (values.length !== 1) return;
  return { label: text, unitPrice: Number(values[0][1]), quantity: /合计|总额|全程|总计/.test(text) ? 1 : quantity, priceType: 'estimate', basis };
}

const key = (text: string) => text.toLowerCase().replace(/[\s→—－\-（）()、,，：:]/g, '').replace(/从|到|至/g, '').replace(/景区$/, '');
function isQuoteCheck(item: Pending, items: Line[]): boolean {
  if (!/实际|指定|核实|确认/.test(item.label) || !/票价|房价|报价|价格|余票|库存|房量|免票/.test(item.label)) return false;
  if (/另收|额外|附加|税费|服务费|手续费|行李|押金|早餐|未计/.test(item.label)) return false;
  const anchor = key(item.label.split(/20\d{2}年?|\d{1,2}月|实际|指定|核实|确认|票价|房价|报价|价格/)[0]);
  if (anchor.length < 3) return false;
  const variants = item.label.match(/儿童|学生|老人|成人|硬卧|软卧|硬座|二等座|一等座|大床|双床/g) || [];
  return items.some(line => line.quantity >= item.quantity && key(line.label).includes(anchor) && variants.every(variant => line.label.includes(variant)));
}

/** Backward compatible row migration. Quote validation is not an extra expense.
 * Genuine unestimated expenses remain explicit and keep the subtotal incomplete. */
export function recoverBudgetEstimates(value: Record<string, unknown>): Record<string, unknown> {
  const row = { ...value }, items = Array.isArray(row.items) ? [...row.items] : [];
  if (items.some(item => !priced(item))) return row; // let the schema report invalid numeric data
  const lines = items as Line[], unresolved: unknown[] = [];
  const checks = Array.isArray(row.quoteChecks) ? row.quoteChecks.filter((item): item is string => typeof item === 'string') : [];
  const unknowns = Array.isArray(row.unpricedItems) ? row.unpricedItems : [];
  let recovered = false;
  const subtotalWithoutBreakdown = finite(row.amount) && row.amount > 0 && !items.length;
  if (subtotalWithoutBreakdown && unknowns.length) {
    lines.push({ label: `${String(row.category || '费用')}已列金额`, unitPrice: row.amount as number, quantity: 1 });
    row.items = lines; row.incomplete = true;
  }
  for (const item of unknowns) {
    if (!pending(item)) { unresolved.push(item); continue; }
    // The booking ledger owns product amounts. Revalidate only against the
    // product's quote or estimate, even if old budget prose contains numbers.
    if (item.costId) { unresolved.push(item); continue; }
    if (isQuoteCheck(item, lines)) {
      if (checks.includes(item.label) || checks.length < 60) { checks.push(item.label); recovered = true; }
      else unresolved.push(item);
      continue;
    }
    const estimate = explicitEstimate(item.label, item.quantity)
      || (unknowns.length === 1 && !lines.length && typeof row.note === 'string' ? explicitEstimate(row.note, item.quantity) : undefined);
    // A numeric row with no breakdown may already include this amount. Don't add it twice.
    if (estimate && !subtotalWithoutBreakdown) {
      const existing = lines.find(line => key(line.label) === key(item.label));
      if (existing && (existing.unitPrice !== estimate.unitPrice || existing.quantity !== estimate.quantity)) unresolved.push(item);
      else if (!existing && lines.length >= 30) unresolved.push(item);
      else { if (!existing) lines.push({ ...estimate, label: item.label }); recovered = true; }
    }
    else unresolved.push(item);
  }
  // Recover an explicit whole-category estimate only; per-day rates need a real quantity.
  if (!lines.length && !unknowns.length && row.amount == null && typeof row.note === 'string') {
    const whole = row.note.match(/(?:按|合计|总额|全程|总计)\s*(\d+(?:\.\d+)?)\s*元\s*(?:作[为]?|左右)?\s*(?:估算|预估|预计|暂估)/)?.[0];
    const estimate = whole && explicitEstimate(whole, 1);
    if (estimate) { lines.push({ ...estimate, label: String(row.category || '费用估算') }); recovered = true; }
  }
  if (!recovered) return row;
  return { ...row, items: lines, unpricedItems: unresolved, incomplete: unresolved.length > 0, quoteChecks: [...new Set(checks)] };
}

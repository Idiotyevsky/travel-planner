import { z } from 'zod';
import { bookingOptionSchema, expenseLineSchema, planSchema, type TravelPlan } from './types';

/** Independent optional corrections must not discard a valid schedule section. */
export function parseSchedulePatch(value:unknown) {
  if(!value || typeof value!=='object' || Array.isArray(value))throw new Error('行程修正不是有效对象');
  const raw=value as Record<string,unknown>,patch:Partial<Pick<TravelPlan,'days'|'stay'|'nightAssignments'>>={},warnings:string[]=[];
  for(const key of ['days','stay','nightAssignments'] as const){
    if(raw[key]===undefined)continue;
    const result=planSchema.shape[key].safeParse(raw[key]);
    if(result.success)Object.assign(patch,{[key]:result.data});
    else warnings.push(`${{days:'每日安排',stay:'住宿日期段',nightAssignments:'逐夜归属'}[key]}的修正字段不完整，该部分保留原记录。`);
  }
  if(!Object.keys(patch).length)throw new Error(warnings.join('；')||'没有有效的行程修正');
  return {patch,warnings};
}

export const overviewSchema = planSchema.omit({ days: true }).extend({
  stay: planSchema.shape.stay.default({ area: '住宿位置待确认', reason: '先比较已查到的酒店候选。', nightlyBudget: null }),
  packing: planSchema.shape.packing.default([]),
  tips: planSchema.shape.tips.default([]),
});
export type Overview = z.infer<typeof overviewSchema>;

const record = (value: unknown): Record<string, unknown> | undefined => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
const nonempty = (value: unknown): value is string => typeof value === 'string' && !!value.trim();
const strings = (value: unknown, max: number) => Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string').slice(0, max) : [];
const fieldLabels: Record<string, string> = { title: '标题', summary: '总览说明', id: '记录编号', city: '城市', priority: '优先级', strategy: '预订说明', when: '预订时机', channel: '预订渠道', url: '来源链接', alternative: '备选说明', sourceIds: '来源引用', imageRefs: '图片引用', name: '候选名称', detail: '候选说明', price: '报价', priceText: '页面价格文字', priceType: '报价依据', appliesTo: '适用日期和人数', cancellation: '退改说明', conditions: '适用条件', evidence: '原文依据', selected: '选用状态', priceBasis: '报价单位', extras: '附加费用', comparison: '对比说明', area: '住宿区域', reason: '住宿依据', nightlyBudget: '每晚参考价', nights: '实际住宿晚数' };

/** Recover fields independently; validation never coerces an unknown price to zero. */
function recoverFields(shape: z.ZodRawShape, raw: Record<string, unknown>, defaults: Record<string, unknown>, path: string, warnings: string[]) {
  const result: Record<string, unknown> = {};
  for (const [key, schema] of Object.entries(shape)) {
    const parsed = schema.safeParse(raw[key]);
    if (parsed.success) { if (parsed.data !== undefined) result[key] = parsed.data; continue; }
    warnings.push(`${path}的${fieldLabels[key] || key}尚未整理完整，已保留其他可用内容。`);
    if (Object.hasOwn(defaults, key)) result[key] = defaults[key];
  }
  return result;
}

function recoverOption(value: unknown, path: string, warnings: string[]): z.infer<typeof bookingOptionSchema> | undefined {
  const strict = bookingOptionSchema.safeParse(value);
  if (strict.success) return strict.data;
  const raw = record(value);
  if (!raw || !nonempty(raw.name)) { warnings.push(`${path}缺少有效名称，暂未纳入候选；其他候选已保留。`); return; }
  const repaired = recoverFields(bookingOptionSchema.shape, raw, {
    name: raw.name, detail: '', price: null, priceText: '', priceType: 'unknown', appliesTo: '', cancellation: '', conditions: '', url: '',
    sourceIds: strings(raw.sourceIds, 80), evidence: '', selected: false, priceBasis: 'unknown', imageRefs: strings(raw.imageRefs, 12),
  }, path, warnings);
  if (!bookingOptionSchema.shape.price.safeParse(raw.price).success || !bookingOptionSchema.shape.priceType.safeParse(raw.priceType).success) {
    repaired.price = null; repaired.priceType = 'unknown'; repaired.priceText = ''; repaired.evidence = '';
  }
  if (raw.extras !== undefined && !bookingOptionSchema.shape.extras.safeParse(raw.extras).success) {
    // Keeping a room price while silently dropping a mandatory extra would make a
    // partial quote appear complete. Keep the candidate, but await a full quote.
    repaired.extras = Array.isArray(raw.extras) ? raw.extras.flatMap(item => { const parsed = expenseLineSchema.safeParse(item); return parsed.success ? [parsed.data] : []; }).slice(0, 10) : [];
    repaired.price = null; repaired.priceType = 'unknown'; repaired.priceText = ''; repaired.evidence = '';
    repaired.conditions = `${typeof repaired.conditions === 'string' ? repaired.conditions : ''}${repaired.conditions ? '；' : ''}附加费用尚未完整整理，合计待核实。`;
  }
  const parsed = bookingOptionSchema.safeParse(repaired);
  if (parsed.success) return parsed.data;
  warnings.push(`${path}仍有无法整理的字段，暂未纳入候选；其他候选已保留。`);
}

function recoverBooking(value: unknown, index: number, warnings: string[]): Overview['bookings'][number] | undefined {
  const schema = planSchema.shape.bookings.element;
  const strict = schema.safeParse(value);
  if (strict.success) return strict.data;
  const raw = record(value), path = `预订第${index + 1}项${raw && nonempty(raw.title) ? `「${raw.title}」` : ''}`;
  if (!raw || !schema.shape.category.safeParse(raw.category).success || !nonempty(raw.title)) {
    warnings.push(`${path}缺少有效名称或项目类型，暂未纳入；其他预订已保留。`); return;
  }
  const repaired = recoverFields(schema.omit({ options: true }).shape, raw, {
    id: `recovered-booking-${index + 1}`, title: raw.title.slice(0, 120), priority: 'medium', strategy: '预订说明尚待补齐。', when: '预订时机尚待查明。',
    channel: '渠道尚待查明', url: '', alternative: '', sourceIds: strings(raw.sourceIds, 80), imageRefs: strings(raw.imageRefs, 12),
  }, path, warnings);
  if (!Array.isArray(raw.options) && raw.options !== undefined) warnings.push(`${path}的候选列表尚未整理完整。`);
  const options = Array.isArray(raw.options) ? raw.options.flatMap((option, optionIndex) => {
    const parsed = recoverOption(option, `${path}候选第${optionIndex + 1}项`, warnings); return parsed ? [parsed] : [];
  }) : [];
  if (options.length > 8) warnings.push(`${path}候选超过单项展示容量，已保留前8项。`);
  const parsed = schema.safeParse({ ...repaired, options: options.slice(0, 8) });
  if (parsed.success) return parsed.data;
  warnings.push(`${path}仍有无法整理的字段，暂未纳入；其他预订已保留。`);
}

function recoverBudget(value: unknown, index: number, warnings: string[]): Overview['budget'][number] | undefined {
  const schema = planSchema.shape.budget.element, strict = schema.safeParse(value);
  if (strict.success) return strict.data;
  const raw = record(value), path = `费用第${index + 1}项${raw && nonempty(raw.category) ? `「${raw.category}」` : ''}`;
  if (!raw || !nonempty(raw.category)) { warnings.push(`${path}缺少费用分类，暂未纳入；其他费用已保留。`); return; }
  const validAmount = typeof raw.amount === 'number' && Number.isFinite(raw.amount) && raw.amount >= 0 ? raw.amount : null;
  const items = Array.isArray(raw.items) ? raw.items.flatMap(item => { const parsed = expenseLineSchema.safeParse(item); return parsed.success ? [parsed.data] : []; }).slice(0, 30) : [];
  const unpricedSchema = z.object({ label: z.string(), quantity: z.number().finite().positive() });
  const unpricedItems = [
    ...(Array.isArray(raw.unpricedItems) ? raw.unpricedItems.flatMap(item => { const parsed = unpricedSchema.safeParse(item); return parsed.success ? [parsed.data] : []; }) : []),
    ...(Array.isArray(raw.items) ? raw.items.flatMap(item => {
      if (expenseLineSchema.safeParse(item).success) return [];
      const parsed = unpricedSchema.safeParse(item); return parsed.success ? [parsed.data] : [];
    }) : []),
  ].slice(0, 30);
  const incomplete = raw.incomplete === true || !!unpricedItems.length || (raw.amount !== null && raw.amount !== undefined && validAmount === null) || (raw.items !== undefined && (!Array.isArray(raw.items) || items.length !== raw.items.length));
  if (incomplete && validAmount !== null && !items.length) items.push({ label: `${raw.category}已列参考金额`, unitPrice: validAmount, quantity: 1 });
  warnings.push(`${path}有未完整整理的字段，已保留可识别金额和明细；其余费用待核实。`);
  const note = `${typeof raw.note === 'string' ? raw.note : ''}${raw.note ? '；' : ''}部分费用字段尚未完整整理，已知金额只代表已列项目，不能视作完整总价。`;
  const quoteChecks = Array.isArray(raw.quoteChecks) ? raw.quoteChecks.filter((item): item is string => typeof item === 'string').map(item => item.slice(0, 1500)).slice(0, 60) : [];
  const parsed = schema.safeParse({ category: raw.category, amount: raw.amount === undefined ? undefined : validAmount, note, ...(items.length ? { items } : {}), ...(unpricedItems.length ? { unpricedItems } : {}), ...(quoteChecks.length ? { quoteChecks } : {}), ...(incomplete ? { incomplete: true } : {}) });
  if (parsed.success) return parsed.data;
  // An independently malformed row cannot invalidate other categories.
  return schema.parse({ category: raw.category, amount: null, note: `${note}本项合计待补齐。`, incomplete: true });
}

/** Preserve usable sections when one model field is malformed. Full failure is
 * still explicit so callers can keep their source-only fallback. */
export function parseOverview(value: unknown): { overview: Overview; warnings: string[] } {
  const strict = overviewSchema.safeParse(value);
  if (strict.success) return { overview: strict.data, warnings: [] };
  const raw = record(value);
  if (!raw) throw new Error('方案总览不是有效对象，尚无法整理。');
  const warnings: string[] = [];
  const budget = Array.isArray(raw.budget) ? raw.budget.flatMap((row, index) => { const parsed = recoverBudget(row, index, warnings); return parsed ? [parsed] : []; }) : [];
  const bookings = Array.isArray(raw.bookings) ? raw.bookings.flatMap((booking, index) => { const parsed = recoverBooking(booking, index, warnings); return parsed ? [parsed] : []; }) : [];
  const stayRaw = record(raw.stay), hasStay = stayRaw && (nonempty(stayRaw.area) || nonempty(stayRaw.reason));
  if (!nonempty(raw.title) && !nonempty(raw.summary) && !budget.length && !bookings.length && !hasStay) throw new Error('方案总览没有可保留的有效内容。');
  const title = overviewSchema.shape.title.safeParse(raw.title), summary = overviewSchema.shape.summary.safeParse(raw.summary);
  if (!title.success) warnings.push('方案标题尚未整理完整，已保留具体安排和候选。');
  if (!summary.success) warnings.push('方案总览说明尚未整理完整，已保留其他可用内容。');
  let stay: Overview['stay'];
  const strictStay = overviewSchema.shape.stay.safeParse(raw.stay);
  if (strictStay.success) stay = strictStay.data;
  else stay = planSchema.shape.stay.parse(recoverFields(planSchema.shape.stay.shape, stayRaw || {}, { area: '住宿区域待完善', reason: '已保留可用住宿候选，区域与选择依据待补齐。', nightlyBudget: null }, '住宿建议', warnings));
  if (!budget.length) { warnings.push('费用明细尚未完整整理，已保留未知费用标记，不能按免费计算。'); budget.push({ category: '费用待完善', amount: null, note: '尚未形成有效费用明细；候选和已读资料已保留，不能视作免费。' }); }
  if (!Array.isArray(raw.bookings)) warnings.push('预订清单尚未完整整理，已保留其他方案内容。');
  if (budget.length > 15) warnings.push('费用分类超过展示容量，已保留前15项，其余分类仍待整理。');
  if (bookings.length > 30) warnings.push('预订清单超过展示容量，已保留前30项，其余项目仍待整理。');
  const actions = Array.isArray(raw.budgetActions) ? raw.budgetActions.flatMap((action, index) => {
    const parsed = overviewSchema.shape.budgetActions.removeDefault().element.safeParse(action);
    if (parsed.success) return [parsed.data]; warnings.push(`调整建议第${index + 1}项尚未整理完整，其他建议已保留。`); return [];
  }).slice(0, 8) : [];
  for (const key of ['packing', 'tips'] as const) if (!overviewSchema.shape[key].safeParse(raw[key]).success) warnings.push(`${key === 'packing' ? '行李清单' : '旅行提示'}部分内容尚未整理完整，已保留可用条目。`);
  if (raw.budgetActions !== undefined && !Array.isArray(raw.budgetActions)) warnings.push('调整建议尚未整理完整，已保留其他方案内容。');
  const overview = overviewSchema.parse({
    title: title.success ? title.data : '旅行方案待完善', summary: summary.success ? summary.data : '已保留可识别的候选、费用和安排；未完整整理的部分已单独标注。',
    budget: budget.slice(0, 15), bookings: bookings.slice(0, 30), stay,
    packing: strings(raw.packing, 30), tips: strings(raw.tips, 30), budgetActions: actions,
    ...(planSchema.shape.fixedEvents.safeParse(raw.fixedEvents).success && raw.fixedEvents ? {fixedEvents:raw.fixedEvents}:{}),
    ...(planSchema.shape.nightAssignments.safeParse(raw.nightAssignments).success && raw.nightAssignments ? {nightAssignments:raw.nightAssignments}:{}),
    ...(planSchema.shape.budgetStrategy.safeParse(raw.budgetStrategy).success && raw.budgetStrategy ? { budgetStrategy: raw.budgetStrategy } : {}),
  });
  return { overview, warnings: [...new Set(warnings)] };
}

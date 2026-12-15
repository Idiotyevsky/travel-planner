import type { ApiCall } from './api-usage';

// Price snapshot: https://api-docs.deepseek.com/zh-cn/quick_start/pricing/ (2026-10-27).
// Holiday calendar: 国办发明电〔2025〕7号. Weekends remain off-peak even on makeup workdays.
const holidays2026 = [['01-01','01-03'],['02-15','02-23'],['04-04','04-06'],['05-01','05-05'],['06-19','06-21'],['09-25','09-27'],['10-01','10-07']];
export function pricingBand(timestamp: string): 'peak' | 'offpeak' | null {
  const ms = Date.parse(timestamp);
  if (!Number.isFinite(ms)) return null;
  const local = new Date(ms + 8 * 3600000), day = local.getUTCDay(), minutes = local.getUTCHours() * 60 + local.getUTCMinutes();
  if (day === 0 || day === 6 || !(minutes >= 540 && minutes < 720 || minutes >= 840 && minutes < 1080)) return 'offpeak';
  if (local.getUTCFullYear() !== 2026) return null; // Do not guess an unpublished holiday calendar.
  const date = local.toISOString().slice(5,10);
  return holidays2026.some(([start,end]) => date >= start && date <= end) ? 'offpeak' : 'peak';
}

// Integer units of 10^-8 yuan: every token's published charge is integral in these units.
export function formatCost(units: bigint): string {
  const fraction = (units % 100000000n).toString().padStart(8,'0').replace(/0+$/,'');
  return `${units / 100000000n}${fraction ? `.${fraction}` : ''}`;
}
export function callPrice(call: ApiCall): { units: bigint; band?: 'peak' | 'offpeak'; reason?: never } | { units: null; reason: string; band?: never } {
  if (call.status === 'cached' || call.dispatched === false) return { units: 0n };
  if (call.operation !== 'chat') return call.searchCharged ? { units: 500000n } : { units: null, reason: '不属于已记录的 DeepSeek 计费请求' };
  const flash = /^deepseek-(?:flash|v4(?:\.1)?-flash(?:-\w+)*)$/.test(call.model || ''), pro = /^deepseek-v4-pro(?:-\w+)*$/.test(call.model || '');
  if (!(call.pricingVersion === 'flash-cny-2026-10-25' && flash || call.pricingVersion === 'deepseek-cny-2026-10-27' && (flash || pro))) return { units:null, reason:'缺少该模型的单价记录' };
  const {inputTokens: input, outputTokens: output} = call;
  if (input === null || output === null) return { units:null, reason:'缺少用量回执' };
  const hit = input === 0 ? 0 : call.cacheHitTokens;
  if (hit === null || hit > input) return { units:null, reason:'缺少有效缓存明细' };
  const band = pricingBand(call.pricingAt || call.startedAt);
  if (!band) return { units:null, reason:'缺少适用年度的节假日规则或请求时间' };
  const units = BigInt(hit) * (flash ? 2n : 15n) + BigInt(input-hit) * (flash ? 100n : 450n) + BigInt(output) * (flash ? 400n : 1350n);
  return { units:units * (band === 'peak' ? 2n : 1n), band };
}

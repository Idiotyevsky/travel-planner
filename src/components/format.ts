export const money = (amount: number | null) => amount === null ? '待核价' : `¥${amount.toLocaleString('zh-CN', { maximumFractionDigits: 2 })}`;

export function formatLocalDate(date: string, includeYear = true) {
  const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!parts) return date;
  return `${includeYear ? `${parts[1]} 年 ` : ''}${Number(parts[2])} 月 ${Number(parts[3])} 日`;
}

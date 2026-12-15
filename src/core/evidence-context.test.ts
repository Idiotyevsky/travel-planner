import { expect, it } from 'vitest';
import { writeFile } from 'node:fs/promises';
import { evidenceContext, evidencePassages } from './evidence-context';
import type { Source } from './types';

it('表格中的独立数字与价格表头一起保留，不只留下收费说明',()=>{
 const table='收费表\n标准票\n优惠票\n每位票价(澳门币)\n\n80\n\n40\n免费\n适用人士';
 const text='博物馆门票规则与预约须知。'.repeat(300)+table+'\n现金－澳门元／港元／人民币(兑换率1:1:1)；\n其他无关资讯。'.repeat(100);
 const passages=evidencePassages(text,400);
 expect(passages.join('')).toContain('80');expect(passages.join('')).toContain('40');expect(passages.join('')).toContain('每位票价');
 expect(passages.every(part=>text.includes(part))).toBe(true);
});

it('重复快照不稀释其他来源，但完整资料档案保持不变',()=>{
 const base:Source={id:'old',title:'酒店',url:'https://example.com/hotel',excerpt:'',queriedAt:'2026-10-27T00:00:00Z',kind:'web',state:'read',content:'每晚180元'};
 const sources=[base,{...base,id:'new',queriedAt:'2026-10-28T00:00:00Z',content:'每晚200元'},{...base,id:'ticket',url:'https://example.com/ticket',title:'门票',content:'成人票60元'}];
 const result=evidenceContext(sources,4000);
 expect(result.map(s=>s.id)).toEqual(['new','ticket']);expect(sources[0].content).toBe('每晚180元');
});

it('保留正文尾部的价格退改原文，按字符上限返回原文片段，不修改完整快照', () => {
  const price = '双床房每间每晚￥260，含双早，入住前一天18:00前免费取消。';
  const text = '导航与无关栏目说明。'.repeat(2000) + price;
  const result = evidencePassages(text, 1200);
  expect(result.join('')).toContain(price); expect(result.reduce((sum, part) => sum + part.length, 0)).toBeLessThanOrEqual(1200);
  expect(result.every(part => text.includes(part))).toBe(true); expect(text.endsWith(price)).toBe(true);
});
it('全体来源共享正文额度，保留来源编号和图片引用而不重复发送图片网址', () => {
  const source: Source = { id: 'S1', title: '酒店', url: 'https://example.com/', excerpt: '实际公开资料', queriedAt: new Date().toISOString(), kind: 'web', state: 'read', content: '房型报价￥260，免费取消。'.repeat(1000), images: [{ id: 'I1', url: 'https://images.example.com/' + 'x'.repeat(3000), caption: '环境图片', kind: 'photo' }] };
  const before = JSON.stringify(source), sources = Array.from({ length: 8 }, (_, i) => ({ ...source, id: `S${i + 1}` }));
  const result = evidenceContext(sources, 4000);
  expect(result.flatMap(item => item.passages).reduce((sum, part) => sum + part.length, 0)).toBeLessThanOrEqual(4000);
  expect(result[0].images?.[0].reference).toBe('S1:I1'); expect(JSON.stringify(result)).not.toContain('https://images.example.com/'); expect(JSON.stringify(source)).toBe(before);
});
it('合成公开结构对照：正文输入显著缩小，关键报价仍可追溯；不代表实际账单降幅', async () => {
  const sources: Source[] = Array.from({ length: 12 }, (_, i) => ({ id: `S${i + 1}`, title: `酒店候选${i + 1}`, url: `https://example.com/hotel/${i + 1}`, excerpt: '测试资料，非真实报价', queriedAt: '2026-10-25T00:00:00.000Z', kind: 'web', state: 'read', content: '导航栏目与无关说明。'.repeat(1100) + `房型每晚￥${200 + i}，含早，入住前一天可免费取消。` }));
  const legacyChars = JSON.stringify(sources.map(source => ({ ...source, content: source.content?.slice(0, 12000) }))).length;
  const compact = evidenceContext(sources, 24000), compactChars = JSON.stringify(compact).length;
  expect(compactChars).toBeLessThan(legacyChars * .3); expect(compact.every(source => source.passages.join('').includes('免费取消'))).toBe(true);
  if (process.env.SHITU_CONTEXT_REPORT === '1') await writeFile('artifacts/api-context-comparison.json', JSON.stringify({ kind: 'synthetic-character-benchmark', modelCalls: 0, sources: sources.length, legacyChars, compactChars, reduction: 1 - compactChars / legacyChars, note: '仅比较合成资料的上下文字符数，不是实际Token或API费用降幅。' }, null, 2));
});

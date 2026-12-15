import { expect, it } from 'vitest';
import { readJsonBody } from '../../server/json-body';
it('较大行程跨网络分块时完整保留中文，包括坐标来源和原始正文', async () => {
  const record = { title: '须尽欢青年旅舍 · 大同', rawResponse: '原始中文资料'.repeat(5000) }, bytes = Buffer.from(JSON.stringify(record));
  async function* chunks() { for (let offset = 0; offset < bytes.length; offset += 13) yield bytes.subarray(offset, offset + 13); }
  expect(await readJsonBody(chunks())).toEqual(record);
});
it('按真实字节限制请求体，超限内容不被解析', async () => {
  async function* chunks() { yield Buffer.from('中文'); yield Buffer.from('内容'); }
  await expect(readJsonBody(chunks(), 6)).rejects.toThrow('超过');
});

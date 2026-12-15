/** Decode after joining byte chunks so split UTF-8 characters remain intact. */
export async function readJsonBody(stream: AsyncIterable<Buffer | string>, limit = 10_000_000): Promise<unknown> {
  const chunks: Buffer[] = []; let bytes = 0;
  for await (const chunk of stream) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += buffer.length; if (bytes > limit) throw new Error(`请求内容超过 ${limit.toLocaleString('zh-CN')} 字节`);
    chunks.push(buffer);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
}

import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { publicHttpUrl } from './web-reader';
import { loadReferenceImage } from './image-loader';

const requestSchema = z.object({ url: z.string().max(8192), sourceUrl: z.string().max(8192), observedAt: z.string().min(1).max(64).nullish() });
const manifestSchema = z.object({ digest: z.string().regex(/^[0-9a-f]{64}$/), mime: z.enum(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif']) });
const hash = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');

export function referenceImageStore(path: string) {
  const pending = new Map<string, Promise<{ dataUrl: string }>>();
  async function read(key: string): Promise<{ dataUrl: string } | undefined> {
    let raw: string;
    try { raw = await readFile(join(path, `${key}.json`), 'utf8'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
    const { digest, mime } = manifestSchema.parse(JSON.parse(raw));
    const bytes = await readFile(join(path, `${digest}.raster`));
    if (bytes.length > 5_000_000 || hash(bytes) !== digest) throw new Error('已保存的图片未通过完整性检查。');
    return { dataUrl: `data:${mime};base64,${bytes.toString('base64')}` };
  }

  async function publish(name: string, bytes: string | Buffer) {
    const temp = join(path, `${randomUUID()}.pending`);
    try { await writeFile(temp, bytes, { flag: 'wx', flush: true }); await rename(temp, join(path, name)); }
    finally { await unlink(temp).catch(() => {}); }
  }

  return async (payload: unknown, cacheOnly: boolean, offline?: boolean) => {
    const input = requestSchema.parse(payload);
    const url = publicHttpUrl(input.url), source = publicHttpUrl(input.sourceUrl);
    url.hash = ''; source.hash = '';
    if (/(^|\.)ctrip\.com$/.test(source.hostname) && (/^(passport|my|myctrip|accounts|secure|orders?)\./.test(source.hostname) ||
      /\/(login|logout|register|accounts?|members?|orders?|payment|checkout|booking|book|personal|passport)(?:[/.]|$)/i.test(source.pathname))) throw new Error('不读取私人账号页面的图片');
    const key = hash(JSON.stringify([url.href, source.href, input.observedAt ?? null]));
    const saved = await read(key);
    if (saved) return { ...saved, savedLocally: true };
    if (cacheOnly) return { dataUrl: null };
    if (offline) throw new Error('本验收环境禁止外部请求。');
    let task = pending.get(key);
    if (!task) {
      task = (async () => {
        const result = await loadReferenceImage(url.href, source.href);
        const [header, encoded] = result.dataUrl.split(',', 2);
        const bytes = Buffer.from(encoded, 'base64');
        const digest = hash(bytes), mime = header.slice(5, -7);
        await mkdir(path, { recursive: true });
        await publish(`${digest}.raster`, bytes);
        await publish(`${key}.json`, JSON.stringify({ digest, mime }));
        return result;
      })();
      pending.set(key, task);
      void task.finally(() => pending.delete(key)).catch(() => {});
    }
    return { ...await task, savedLocally: true };
  };
}

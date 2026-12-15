import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { publicUrl } from './web-reader';

export async function loadReferenceImage(value: string, sourceUrl?: string): Promise<{ dataUrl: string }> {
  const referer = sourceUrl ? (await publicUrl(sourceUrl)).href : undefined;
  let url = await publicUrl(value);
  for (let redirect = 0; redirect < 5; redirect++) {
    const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(18000), headers: { 'User-Agent': 'ShituTravel/0.3.5', ...(referer ? { Referer: referer } : {}) } });
    if (response.status >= 300 && response.status < 400) { url = await publicUrl(new URL(response.headers.get('location') || '', url).href); continue; }
    if (!response.ok) throw new Error('图片来源暂时拒绝访问，可打开原页面查看');
    const mime = (response.headers.get('content-type') || '').split(';')[0].trim();
    if (!['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif'].includes(mime)) throw new Error('来源未返回照片或导览图');
    const reader = response.body?.getReader(); if (!reader) throw new Error('图片暂时无法读取');
    const chunks: Uint8Array[] = []; let length = 0;
    try { while (true) { const { done, value } = await reader.read(); if (done) break; length += value.length; if (length > 5_000_000) throw new Error('图片过大，请在来源页查看原图'); chunks.push(value); } } finally { await reader.cancel(); }
    const bytes = Buffer.concat(chunks), raster = bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255 || bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) || bytes.subarray(0, 4).toString() === 'GIF8' || bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP' || bytes.subarray(4, 8).toString() === 'ftyp' && /avif|avis/.test(bytes.subarray(8, 40).toString());
    if (!raster) throw new Error('图片格式无法识别');
    return { dataUrl: `data:${mime};base64,${bytes.toString('base64')}` };
  }
  throw new Error('图片跳转次数过多');
}
export async function loadMapTile(z: number, x: number, y: number) {
  if (![z, x, y].every(Number.isInteger) || z < 0 || z > 18 || x < 0 || y < 0 || x >= 2 ** z || y >= 2 ** z) throw new Error('地图位置无效');
  const directory = resolve('.local/map-tiles', String(z)), file = resolve(directory, `${x}-${y}.json`);
  try { if (Date.now() - (await stat(file)).mtimeMs < 7 * 86400000) return JSON.parse(await readFile(file, 'utf8')); } catch { /* Fetch only the visible, uncached tile. */ }
  const result = await loadReferenceImage(`https://tile.openstreetmap.org/${z}/${x}/${y}.png`);
  await mkdir(directory, { recursive: true }); await writeFile(file, JSON.stringify(result)); return result;
}

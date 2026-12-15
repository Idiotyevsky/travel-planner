import type { Source } from './types';

export function evidencePageKey(value: string) {
  try {
    const url = new URL(value);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return;
    for (const key of [...url.searchParams.keys()]) if (/^utm_|^(?:spm|fbclid|gclid)$/i.test(key)) url.searchParams.delete(key);
    url.searchParams.sort();
    return url.href;
  } catch { return; }
}

/** Evidence IDs are citations, not media identities. Different query dates must
 * survive even when they refer to the same property and share its photographs. */
export function mergeEvidenceSources(current: Source[], incoming: Source[]): Source[] {
  const result = structuredClone(current);
  for (const source of incoming) {
    const index = result.findIndex(item => item.id === source.id);
    if (index >= 0) {
      if (result[index].url !== source.url) throw new Error('来源编号对应了不同页面，未提交引用不一致的证据');
      if (result[index].state === 'read' && (result[index].content !== source.content || JSON.stringify(result[index].hotelContext) !== JSON.stringify(source.hotelContext) || result[index].queriedAt !== source.queriedAt)) throw new Error('已引用的证据快照不可覆盖，重新读取须使用新的来源编号');
      if (Date.parse(source.queriedAt) >= Date.parse(result[index].queriedAt)) result[index] = structuredClone(source);
    } else {
      if (result.length >= 200) throw new Error('证据存储已满，原资料保留；本轮未丢弃旧引用或写入无来源价格');
      result.push(structuredClone(source));
    }
  }
  return result;
}

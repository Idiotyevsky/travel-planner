import { parseHTML } from 'linkedom';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { collectPageImages } from '../src-tauri/src/browser/images.js';

function privateAddress(address: string): boolean {
  const ip = address.toLowerCase().replace(/^\[|\]$/g, '');
  return ip === '::1' || ip === '::' || /^f[cd]|^fe[89ab]/.test(ip) || ip.startsWith('::ffff:') || /^(0\.|10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip);
}
export function publicHttpUrl(value: string): URL {
  const url = new URL(value);
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new Error('只支持公开 HTTP/HTTPS 网页');
  if (url.hostname === 'localhost' || /\.(local|internal)$/.test(url.hostname) || privateAddress(url.hostname)) throw new Error('网页工具不访问本机或私有网络');
  return url;
}
export async function publicUrl(value: string): Promise<URL> {
  const url = publicHttpUrl(value);
  const addresses = isIP(url.hostname) ? [{ address: url.hostname }] : await lookup(url.hostname, { all: true });
  if (addresses.some(item => privateAddress(item.address))) throw new Error('网页工具不访问私有网络地址');
  return url;
}
export async function readPublicPage(value: string) {
  let url = await publicUrl(value);
  let response: Response | undefined;
  for (let redirect = 0; redirect < 6; redirect++) {
    response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(25000), headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36', 'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.7' } });
    if ([301, 302, 303, 307, 308].includes(response.status)) { url = await publicUrl(new URL(response.headers.get('location') || '', url).href); continue; }
    break;
  }
  if (!response?.ok) throw new Error(`网页访问失败（HTTP ${response?.status || '未知'}）：${url.hostname}`);
  if (!/text\/html|text\/plain|application\/xhtml/i.test(response.headers.get('content-type') || 'text/html')) throw new Error('该链接不是可读取的网页正文');
  const bytes = await response.arrayBuffer();
  if (bytes.byteLength > 5000000) throw new Error('网页过大，请打开更具体的详情页');
  const charset = /charset\s*=\s*([^;\s]+)/i.exec(response.headers.get('content-type') || '')?.[1] || 'utf-8';
  let html: string;
  try { html = new TextDecoder(charset).decode(bytes); } catch { html = new TextDecoder().decode(bytes); }
  const { document } = parseHTML(html);
  const title = document.title || url.hostname;
  const images = collectPageImages(document.body as unknown as ParentNode, url.href, title);
  const decodeLink = (value: string) => {
    try {
      const target = new URL(value, url);
      const encoded = target.searchParams.get('u');
      if (target.hostname.endsWith('bing.com') && encoded?.startsWith('a1')) return Buffer.from(encoded.slice(2), 'base64url').toString('utf8');
      return target.searchParams.get('uddg') || target.href;
    } catch { return ''; }
  };
  const results = [...document.querySelectorAll('li.b_algo, .result.results_links, .web-result')].map(node => {
    const anchor = node.querySelector('h2 a, a.result__a, a.result-link');
    return anchor ? { title: anchor.textContent?.trim() || '', url: decodeLink(anchor.getAttribute('href') || ''), summary: node.textContent?.trim().slice(0, 1200) || '' } : null;
  }).filter(Boolean).slice(0, 8);
  const links = [...document.querySelectorAll('a[href]')].map(node => ({ text: node.textContent?.trim().slice(0, 120) || '', url: decodeLink(node.getAttribute('href') || '') })).filter(item => item.text && /^https?:/.test(item.url)).slice(0, 100);
  document.querySelectorAll('script,style,noscript,svg,template').forEach(node => node.remove());
  document.querySelectorAll('p,div,li,section,article,h1,h2,h3,tr,br').forEach(node => node.appendChild(document.createTextNode('\n')));
  const content = (document.body?.textContent || document.documentElement.textContent || '').replace(/[ \t]+/g, ' ').replace(/\n\s*\n/g, '\n\n').trim().slice(0, 30000);
  const blocked = content.length < 120 || content.length < 2200 && /登录|登入|login|sign in/i.test(title) || /安全验证|人机验证|verify you are human|access denied|just a moment/i.test(`${title} ${content.slice(0, 500)}`);
  return { title, url: url.href, content, links, images: blocked ? [] : images, results, blocked, engine: 'HTTP 正文读取（开发预览）', notice: blocked ? '此页可能需要 JavaScript、登录或验证；Windows 应用会使用实际浏览器加载。' : '' };
}

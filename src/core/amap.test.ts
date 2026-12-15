import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { parseHTML } from 'linkedom';
import { webMapError } from './map-errors';
const { bridge } = vi.hoisted(() => ({ bridge: vi.fn() }));
vi.mock('../platform/bridge', () => ({ bridge }));
beforeEach(() => {
  vi.resetModules(); vi.useFakeTimers(); bridge.mockReset();
  const { document } = parseHTML('<html><head></head><body></body></html>');
  vi.stubGlobal('document', document);
  vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn() });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
it('未配齐 JS 配置时不加载脚本，提示保留原 Web 服务 Key', async () => {
  const { loadAMap, amapError } = await import('./amap'); bridge.mockResolvedValue({ key: 'test', securityJsCode: null });
  const error = await loadAMap().catch(error => error);
  expect(document.head.children).toHaveLength(0); expect(amapError(error)).toContain('原 Web 服务 Key 无需更换');
});
it('使用官方 HTTPS 脚本，安全密钥不加入 URL；并发地图共用一次加载', async () => {
  const { loadAMap } = await import('./amap'); bridge.mockResolvedValue({ key: 'test-js-key', securityJsCode: 'test-security-code' });
  const first = loadAMap(), second = loadAMap(); await Promise.resolve(); await Promise.resolve();
  const script = document.querySelector('script')!;
  expect(new URL(script.src).origin).toBe('https://webapi.amap.com'); expect(script.src).not.toContain('test-security-code'); expect(document.querySelectorAll('script')).toHaveLength(1);
  const target = window as unknown as { AMap: unknown; __shituAMapReady: () => void; _AMapSecurityConfig: unknown };
  expect(target._AMapSecurityConfig).toEqual({ securityJsCode: 'test-security-code' }); target.AMap = { Map: class {} }; target.__shituAMapReady();
  expect(await first).toBe(target.AMap); expect(await second).toBe(target.AMap);
});
it('网络超时后允许重试，不把错误 URL 或密钥回显到错误提示', async () => {
  const { loadAMap, amapError } = await import('./amap'); bridge.mockResolvedValue({ key: 'secret-key', securityJsCode: 'secret-security' });
  const failed = loadAMap().catch(error => error); await Promise.resolve(); await Promise.resolve();
  await vi.advanceTimersByTimeAsync(20001); expect(amapError(await failed)).toContain('暂时无法加载');
  expect(document.querySelectorAll('script')).toHaveLength(0);
  const retry = loadAMap().catch(error => error); await Promise.resolve(); await Promise.resolve(); expect(document.querySelectorAll('script')).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(20001); await retry;
  expect(amapError(new Error('https://webapi.amap.com/maps?key=secret-key'))).not.toContain('secret-key');
});
it('区分 JS 安全码、平台和域名错误，以及 Web 服务的额度与权限错误', async () => {
  const { amapError } = await import('./amap');
  expect(amapError('INVALID_USER_SCODE')).toContain('安全密钥'); expect(amapError('USERKEY_PLAT_NOMATCH')).toContain('类型不匹配'); expect(amapError('INVALID_USER_DOMAIN')).toContain('域名');
  expect(webMapError('10003')).toContain('额度'); expect(webMapError('10009')).toContain('类型'); expect(webMapError('10002')).toContain('权限');
  const sdkEvent: Record<string, unknown> = { info: 'INVALID_USER_SCODE' }; sdkEvent.target = sdkEvent;
  expect(amapError(sdkEvent)).toContain('安全密钥');
});

import { bridge } from '../platform/bridge';

export type MapState = { phase: 'loading' | 'ready' | 'error'; message: string };
export type MapPin = { key: string; name: string; label?: string; longitude: number; latitude: number; category?: string; order?: number; orders?: number[] };
type Overlay = { on: (event: string, handler: () => void) => void };
export type AMapInstance = {
  add: (overlays: unknown) => void; on: (event: string, handler: (event?: unknown) => void) => void;
  remove: (overlays: unknown) => void;
  destroy: () => void; setFitView: (overlays?: unknown[], immediately?: boolean, padding?: number[], maxZoom?: number) => void;
  setZoomAndCenter: (zoom: number, center: number[]) => void; resize: () => void;
};
export type AMapSDK = {
  Map: new (element: HTMLElement, options: Record<string, unknown>) => AMapInstance;
  Marker: new (options: Record<string, unknown>) => Overlay;
  Polyline: new (options: Record<string, unknown>) => unknown;
};
type MapWindow = Window & { AMap?: AMapSDK; _AMapSecurityConfig?: { securityJsCode: string }; __shituAMapReady?: () => void };
let loading: Promise<AMapSDK> | undefined, identity = '', generation = 0, cancelLoad: (() => void) | undefined;

export function amapError(error: unknown): string {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : error && typeof error === 'object'
    ? ['info', 'message', 'infocode', 'error'].map(key => (error as Record<string, unknown>)[key]).filter(value => typeof value === 'string').join(' ') : '';
  if (/未配置|缺少/.test(message)) return '尚未配齐交互地图：请在“设置 → 地图”填写 JS API Key 和安全密钥，原 Web 服务 Key 无需更换。';
  if (/INVALID_USER_SCODE|INVALID_USER_SIGNATURE|安全密钥/i.test(message)) return '高德安全密钥验证失败，请核对 securityJsCode 是否与 JS Key 属于同一组配置。';
  if (/USERKEY_PLAT_NOMATCH|平台类型/i.test(message)) return '地图 Key 类型不匹配，请填写 Web端（JS API）Key，保留原来的 Web 服务 Key。';
  if (/INVALID_USER_DOMAIN|域名/i.test(message)) return '高德域名限制未通过，请检查 JS Key 的域名白名单设置。';
  if (/INVALID_USER_KEY|USERKEY_NOT_EXIST|USERKEY_RECYCLED|密钥无效/i.test(message)) return '高德 JS Key 无效或已停用，请核对交互地图配置。';
  if (/OVER_LIMIT|TOO_FREQUENT|QUOTA|CUQPS|额度/i.test(message)) return '高德地图额度或访问频率达到上限，请稍后重试或检查账户配额。';
  return '高德地图暂时无法加载，可能是网络、服务权限或安全设置问题。可重试，或在“设置 → 地图”检查地图连接。';
}

export async function loadAMap(): Promise<AMapSDK> {
  const config = await bridge<{ key?: string | null; securityJsCode?: string | null }>('get_map_config');
  if (!config.key?.trim() || !config.securityJsCode?.trim()) throw new Error('未配置 JS API 或缺少安全密钥');
  const signature = `${config.key}\n${config.securityJsCode}`;
  if (loading && identity === signature) return loading;
  cancelLoad?.();
  identity = signature;
  const token = ++generation, target = window as MapWindow;
  document.querySelector('[data-shitu-amap]')?.remove();
  delete target.AMap;
  target._AMapSecurityConfig = { securityJsCode: config.securityJsCode.trim() };
  loading = new Promise<AMapSDK>((resolve, reject) => {
    const script = document.createElement('script'); script.async = true; script.dataset.shituAmap = 'true';
    let finished = false;
    const finish = (error?: string) => {
      if (finished || token !== generation) return;
      finished = true; clearTimeout(timer); window.removeEventListener('error', onError); delete target.__shituAMapReady; cancelLoad = undefined;
      if (error || !target.AMap?.Map) { script.remove(); loading = undefined; reject(new Error(error || '地图脚本加载失败')); }
      else resolve(target.AMap);
    };
    const onError = (event: ErrorEvent) => {
      if (event.filename?.includes('amap.com') || /INVALID_USER_|USERKEY_|OVER_LIMIT/.test(event.message)) finish(event.message);
    };
    const timer = setTimeout(() => finish('地图加载超时'), 20000);
    cancelLoad = () => finish('地图配置已更新，请重新加载地图');
    window.addEventListener('error', onError);
    target.__shituAMapReady = () => finish();
    script.onerror = () => finish('地图脚本网络连接失败');
    script.src = `https://webapi.amap.com/maps?${new URLSearchParams({ v: '2.0', key: config.key!.trim(), callback: '__shituAMapReady' })}`;
    document.head.appendChild(script);
  });
  return loading;
}


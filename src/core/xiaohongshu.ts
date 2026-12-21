import type {VerifyHandler,NoteProgress} from './xhs-research';
import { bridge, desktop } from '../platform/bridge';

export type XhsNoteItem = {
  title: string;
  author?: string | null;
  likes?: number | null;
  url: string;
  coverUrl?: string | null;
};

export type XhsPageResult = {
  status: 'not_connected' | 'unchecked' | 'read' | 'timeout' | 'blocked' | 'opened' | 'signed_in' | 'signed_out' | 'unknown' | 'loading' | 'takeover' | 'empty' | 'discovered';
  checkedAt?: string | null;
  stale?: boolean;
  handoff?:string;
  body?:string;
  comments?:string[];
  images?:string[];
  items?: XhsNoteItem[];
};

const AUTO_XHS_KEY = 'shitu.autoXiaohongshu';

export function autoXiaohongshu(): boolean {
  try {
    const raw = localStorage.getItem(AUTO_XHS_KEY);
    // Default ON. The active discovery screen can offer a manual handoff.
    return raw !== '0';
  } catch {
    return true;
  }
}

export function setAutoXiaohongshu(enabled: boolean): void {
  try {
    localStorage.setItem(AUTO_XHS_KEY, enabled ? '1' : '0');
  } catch {
    // Ignore storage errors in restricted environments.
  }
}

export async function queryXiaohongshuPage(
  action: 'status' | 'view' | 'open' | 'check' | 'search' | 'discover' | 'read' | 'reveal' | 'dismiss',
  keyword?: string,
  limit = 10,
  signal?: AbortSignal,
  handoff?:string,
): Promise<XhsPageResult> {
  return bridge<XhsPageResult>('xiaohongshu_page', { action, keyword, limit, handoff }, signal);
}

export async function visitXhsPage(action:'read'|'discover',keyword:string,limit:number,title:string,
  active:AbortSignal,readCount:number,verify?:VerifyHandler,progress?:NoteProgress):Promise<XhsPageResult>{
  const available=()=>!active.aborted&&autoXiaohongshu();
  if(!verify)return queryXiaohongshuPage(action,keyword,limit,active);
  let token:string|undefined;
  let repeated=false;
  const show=async()=>{
    if(active.aborted)return;
    if(token){
      const r=await queryXiaohongshuPage('reveal',undefined,1,active,token);
      if(r.status==='opened')return;
    }
    await queryXiaohongshuPage('open',undefined,1,active);
  };
  try{
    while(available()){
      // Receive the handle even if cancelled while the native call is in flight.
      const page=await queryXiaohongshuPage(action,keyword,limit,undefined,token||'interactive');
      token=page.handoff;
      active.throwIfAborted();
      if(page.status!=='takeover')return page;
      progress?.('小红书需要登录或验证，已暂停查阅');
      const choice=await verify({title,readCount,repeated,signal:active,show});
      if(choice!=='continue'||!available())return {status:'takeover' as const};
      repeated=true;
      progress?.('正在继续'+title);
    }
    return {status:'takeover' as const};
  }finally{
    if(token)await queryXiaohongshuPage('dismiss',undefined,1,undefined,token).catch(()=>{});
  }
}

export async function discoverXiaohongshuNotes(
  keyword: string,
  limit = 10,
  signal?: AbortSignal,
  verify?:VerifyHandler,
  readCount=0,
): Promise<{ items: XhsNoteItem[]; needsLogin: boolean; unavailable?: boolean }> {
  if (!desktop || !autoXiaohongshu() || !keyword.trim() || signal?.aborted) {
    return { items: [], needsLogin: false };
  }
  let timeout:ReturnType<typeof setTimeout>|undefined;
  try {
    const res = verify&&signal
      ?await visitXhsPage('discover',keyword.trim(),limit,'搜索「'+keyword.trim()+'」',signal,readCount,verify)
      :await Promise.race([
      queryXiaohongshuPage('discover', keyword.trim(), limit, signal),
      new Promise<XhsPageResult>(resolve=>{timeout=setTimeout(()=>resolve({status:'timeout'}),5200)}),
    ]);
    if (res.status === 'discovered' && Array.isArray(res.items) && res.items.length) {
      return {
        items: res.items.filter(item => Boolean(item?.title && item?.url)),
        needsLogin: false,
      };
    }
    return { items: [], needsLogin: res.status === 'takeover', unavailable: ['timeout','loading','blocked','unknown'].includes(res.status) };
  } catch {
    return { items: [], needsLogin: false, unavailable:true };
  } finally {
    clearTimeout(timeout);
  }
}

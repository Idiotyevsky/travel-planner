import {jsonrepair} from 'jsonrepair';

/** Repair JSON punctuation only; each consumer still validates the entire tool contract. */
export function parseToolArguments(text:string):unknown {
  try{return JSON.parse(text);}catch{
    try{return JSON.parse(jsonrepair(text));}catch{
      // A common provider defect is unescaped quotation marks in Chinese prose.
      // Only escape a quote that cannot end a JSON key/value. Still reject
      // structural ambiguity; no fields, facts, amounts or defaults are invented.
      let inside=false,escaped=false,repaired='';
      for(let i=0;i<text.length;i++){
        const c=text[i];
        if(escaped){repaired+=c;escaped=false;continue;}
        if(inside && c==='\\'){repaired+=c;escaped=true;continue;}
        if(c==='"'){
          if(!inside)inside=true;
          else if(!/^[\s]*[:,}\]]/.test(text.slice(i+1)) && text.slice(i+1).trim()) {repaired+='\\"';continue;}
          else inside=false;
        }
        repaired+=c;
      }
      return JSON.parse(repaired);
    }
  }
}

export type ToolFailure = {
  code: 'invalid_input' | 'unavailable' | 'account' | 'rate_limit' | 'timeout' | 'network' | 'protocol' | 'limit' | 'interrupted';
  error: string; failed: true; retryable: boolean; retryAfter?: number; retryAtMs?: number;
  outcome: 'not_completed' | 'unknown'; affectedScope?: string;
};

/** Lost model responses may already have been charged. Retry explicit HTTP rejections only. */
export function toolFailure(error: unknown, scope?: string): ToolFailure {
  let raw = error && typeof error === 'object' ? error as Record<string, unknown> : {};
  let message = error instanceof Error ? error.message : typeof raw.error === 'string' ? raw.error : String(error || '请求未完成');
  const validationIssues=Array.isArray(raw.issues)?raw.issues as Array<{path?:unknown[];message?:string}>:undefined;
  if(validationIssues)message='参数不符合约定：'+validationIssues.slice(0,8).map(issue=>`${issue.path?.join('.')||'提交内容'}：${issue.message||'格式不正确'}`).join('；');
  if(raw.status===undefined)try{const parsed=JSON.parse(message);if(parsed && typeof parsed==='object' && typeof parsed.status==='number'){raw=parsed;message=typeof parsed.error==='string'?parsed.error:message;}}catch{/* ordinary error text */}
  const status = typeof raw.status === 'number' ? raw.status : undefined;
  const rejected = status === 429;
  const explicit = ['invalid_input','unavailable','account','rate_limit','timeout','network','protocol','limit','interrupted'].includes(String(raw.code)) ? raw.code as ToolFailure['code'] : undefined;
  const code = explicit || (status===401 || status===402 || status===403 || /账户余额不足|账号余额不足|insufficient balance/i.test(message) ? 'account' : status === 429 || /过于频繁|限流|QPS/.test(message) ? 'rate_limit'
    : /超时|timeout/i.test(message) ? 'timeout' : /网络|network|fetch/i.test(message) ? 'network'
    : /(?:额度|次数|时限|上限).{0,8}(?:已到|已达|耗尽|用完)|超过本轮大小上限|剩余额度用于/.test(message) ? 'limit' : error instanceof SyntaxError || raw.name === 'JSONRepairError' || /参数|格式|JSON|serializ|可序列化|原文|引用|估算样本|硬约束/i.test(message) ? 'invalid_input' : 'unavailable');
  return { code, error: message.slice(0, 1000), failed: true, retryable: rejected,
    ...(typeof raw.retryAfter === 'number' && Number.isFinite(raw.retryAfter) ? { retryAfter: Math.max(0, raw.retryAfter) } : {}),
    ...(rejected && typeof raw.retryAtMs === 'number' && Number.isSafeInteger(raw.retryAtMs) && raw.retryAtMs >= 0 ? { retryAtMs: raw.retryAtMs } : {}),
    outcome: rejected || code === 'account' || code === 'invalid_input' || code === 'limit' ? 'not_completed' : 'unknown', affectedScope: scope };
}

export function serializedToolResult(value: unknown): string {
  return JSON.stringify(value, (key, child) => {
    if (child === undefined || typeof child === 'function' || typeof child === 'symbol' || typeof child === 'bigint' || typeof child === 'number' && !Number.isFinite(child)) {
      if (child === undefined && key) return null;
      throw new Error('工具未返回可序列化结果');
    }
    return child;
  });
}

export async function retryRejected<T>(run: () => Promise<T>, signal: AbortSignal): Promise<T> {
  try { return await run(); } catch (error) {
    signal.throwIfAborted(); const failure = toolFailure(error);
    // A long provider cooldown ends this attempt; do not shorten it and retry early.
    const delay = failure.retryAtMs === undefined ? failure.retryAfter ?? 400 : Math.max(0, failure.retryAtMs - Date.now());
    if (!failure.retryable || delay > 5000) throw error;
    await new Promise<void>((resolve, reject) => {
      const abort = () => { clearTimeout(timer); reject(signal.reason); };
      const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, delay);
      signal.addEventListener('abort', abort, { once: true }); if (signal.aborted) abort();
    });
    signal.throwIfAborted(); return run();
  }
}

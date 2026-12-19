import { useState } from 'react';
import { autoDianping, setAutoDianping } from '../core/dining-agent';
import { LogIn, RefreshCw, Utensils } from 'lucide-react';
import { bridge, desktop } from '../platform/bridge';

const messages = {
  opened:'请在点评窗口登录，保留窗口并返回检查。',
  signed_in:'页面显示已登录。',
  signed_out:'页面显示未登录，请在点评窗口登录。',
  unknown:'页面没有明确的登录标志，请直接试查门店。',
  loading:'页面尚未就绪，请查看点评窗口，稍后继续。',
  takeover:'请在点评窗口手动登录或完成验证，再返回继续。',
  manual:'请在点评窗口搜索并打开对应分店，再点「继续核对」。',
  mismatch:'店名或分店不一致，请打开对应分店后继续。',
  city:'无法核实所在城市，请在点评窗口核对。没有采用该店数据。',
  partial:'已核对门店，未读到可靠的评分、人均或菜品，请查看原页。',
  matched:'已核对门店',
  listed:'点评列表 · 同名门店',
  candidate:'可能是这家 · 请核对分店',

};
type Result = {status:keyof typeof messages; label?:string;hours?:string;deals?:{title:string;price:number}[];highlights?:string[];reviews?:number;rating?:number;price?:number;dishes?:string[]};
type Action = 'open'|'check'|'search'|'continue';
function useDianping(){
  const [busy,setBusy]=useState(false);
  const [result,setResult]=useState<Result>();
  const [error,setError]=useState('');
  async function run(action:Action,city?:string,name?:string){
    setBusy(true);setError('');setResult(undefined);
    try {setResult(await bridge<Result>('dianping_page',{action,city,name}));}
    catch(e){setError(e instanceof Error?e.message:'大众点评暂时不可用');}
    finally{setBusy(false);}
  }
  const info=result && [messages[result.status],result.label,result.reviews?result.reviews+' 条评价':'',result.rating?result.rating+' 分':'',result.price?'人均约 ¥'+result.price:'',result.hours,result.deals?.map(d=>d.title+' ¥'+d.price).join('、'),result.dishes?.length?'推荐菜 '+result.dishes.join('、'):'',result.highlights?.length?'点评标签 '+result.highlights.join('、'):''].filter(Boolean).join(' · ');
  return {busy,run,status:result?.status,feedback:<small role="status">{busy?'正在查看点评页面…':error||info}</small>};
}

export function DianpingLookup({city,name}:{city:string;name:string}){
  const {busy,run,status,feedback}=useDianping();
  if(!desktop || !city || !name) return null;
  return <section className="dianping-lookup">
    <button type="button" className="secondary" disabled={busy} onClick={()=>void run('search',city,name)}>查大众点评</button>
    {status && <button type="button" className="secondary" disabled={busy} onClick={()=>void run('continue',city,name)}>继续核对</button>}
    {feedback}
  </section>;
}

export function DianpingSettings(){
  const {busy,run,status,feedback}=useDianping();
  const [enabled,setEnabled]=useState(autoDianping);
  const [city,setCity]=useState('杭州');
  const [name,setName]=useState('绿茶餐厅(杭州湖滨in77店)');
  return <section className="settings-card ctrip-settings">
    <div className="settings-section-title"><span><Utensils size={21}/></span><div><h2>大众点评</h2><p>在独立窗口登录，登录状态保存在本机。查店时仅核对门店资料。</p></div>
      <span className={'connection-badge '+(status==='signed_in'?'connected':'')}>{!desktop?'桌面版可用':status==='signed_in'?'已登录':status==='signed_out'?'未登录':'可选'}</span></div>
    <div className="ctrip-session-actions">
      <button type="button" className="primary" disabled={!desktop||busy} onClick={()=>void run('open')}><LogIn size={16}/>打开大众点评并登录</button>
      <button type="button" className="secondary" disabled={!desktop||busy} onClick={()=>void run('check')}><RefreshCw size={16}/>检查登录</button>
    </div>
    {feedback}
    {desktop && <label className="dp-auto"><input type="checkbox" checked={enabled} onChange={e=>{setAutoDianping(e.target.checked);setEnabled(e.target.checked);}}/>规划时自动查点评、比较团购并选店</label>}
    {desktop && <details><summary>试查一家餐厅</summary>
      <label className="field"><span>城市</span><input value={city} maxLength={30} onChange={e=>setCity(e.target.value)}/></label>
      <label className="field"><span>完整分店名</span><input value={name} maxLength={100} onChange={e=>setName(e.target.value)}/></label>
      <DianpingLookup key={city+':'+name} city={city.trim()} name={name.trim()}/>
    </details>}
  </section>;
}

import {useState} from 'react';
import {BookOpen} from 'lucide-react';
import {desktop} from '../platform/bridge';
import {autoXiaohongshu,queryXiaohongshuPage,setAutoXiaohongshu} from '../core/xiaohongshu';

export function XhsSettings(){
  const [enabled,setEnabled]=useState(autoXiaohongshu);
  const [message,setMessage]=useState('');
  const [busy,setBusy]=useState(false);
  const [query,setQuery]=useState('泉州 古城漫步');
  async function run(action:'open'|'check'|'search'){
    setBusy(true);
    try{
      const r=await queryXiaohongshuPage(action,action==='search'?query:undefined);
      setMessage(({read:'已读取正文。',timeout:'读取超时，未获取笔记。请确认页面已加载，再试一次。',blocked:'页面跳转超出允许范围，已停止读取。',opened:'在窗口中完成登录后，可返回检查。',signed_in:'页面显示已登录',signed_out:'未登录，仍可挑景点。',takeover:'请在窗口中完成登录或验证。',discovered:'已读取 '+(r.items?.length||0)+' 条公开笔记。',empty:'没有读到公开笔记。',unknown:'页面未显示登录状态。',loading:'页面仍在加载，请稍后再试。'})[r.status]);
    }catch(e){setMessage(e instanceof Error?e.message:'暂时无法连接');}
    finally{setBusy(false);}
  }
  return <section className="settings-card ctrip-settings">
    <div className="settings-section-title"><span><BookOpen size={20}/></span><div><h2>小红书</h2><p>助手可阅读可见笔记和评论，并将摘录交给所配模型。挑景点时遇到验证，可手动完成后继续或跳过。登录状态保存在本机。</p></div></div>
    {desktop?<><label className="dp-auto"><input type="checkbox" checked={enabled} onChange={e=>{setEnabled(e.target.checked);setAutoXiaohongshu(e.target.checked)}}/>让助手自主调研小红书</label>
    <div className="ctrip-session-actions"><button type="button" className="primary" disabled={busy} onClick={()=>void run('open')}>打开小红书登录</button><button type="button" className="secondary" disabled={busy} onClick={()=>void run('check')}>检查登录</button></div>
    <details><summary>试查笔记</summary><label className="field"><input aria-label="搜索笔记" maxLength={48} value={query} onChange={e=>setQuery(e.target.value)}/></label><button type="button" className="secondary" disabled={busy||query.trim().length<2} onClick={()=>void run('search')}>搜索</button></details>
    <small role="status">{busy?'正在打开页面…':message}</small></>:<small>本机登录仅在桌面版可用</small>}
  </section>;
}

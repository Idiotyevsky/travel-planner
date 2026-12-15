import { useEffect, useRef, useState } from 'react';
import { CalendarDays, ChevronLeft, ChevronRight, X } from 'lucide-react';
import { dateNumber } from '../core/dates';
import { localDate } from '../core/types';
import { tripDates } from '../core/validation';

type Props = { startDate: string; endDate: string; onChange: (start: string, end: string) => void };
const dayMs = 86400000;
function monthOf(value: string) { return Number.isFinite(dateNumber(value)) ? value.slice(0,7) : localDate(new Date()).slice(0,7); }
function pretty(value: string) { if (!Number.isFinite(dateNumber(value))) return '选择日期'; const date = new Date(dateNumber(value)); return `${date.getUTCMonth()+1}月${date.getUTCDate()}日 · 周${'日一二三四五六'[date.getUTCDay()]}`; }
export default function TravelDatePicker({ startDate, endDate, onChange }: Props) {
  const [open,setOpen] = useState(false), [target,setTarget] = useState<'start'|'end'>('start'), [month,setMonth] = useState(monthOf(startDate)), [error,setError] = useState('');
  const box=useRef<HTMLDivElement>(null), triggers=useRef<(HTMLButtonElement|null)[]>([]);
  const days=tripDates({startDate,endDate});
  const close=() => { setOpen(false); triggers.current[target==='start'?0:1]?.focus(); };
  useEffect(()=>{ if (!open) return; const click=(e:PointerEvent)=>{if(!box.current?.contains(e.target as Node))setOpen(false);}; document.addEventListener('pointerdown',click);return()=>document.removeEventListener('pointerdown',click); },[open]);
  const show=(which:'start'|'end')=>{setTarget(which);setMonth(monthOf(which==='end' ? endDate || startDate : startDate));setError('');setOpen(true);};
  const move=(delta:number)=>{const date=new Date(`${month}-01T00:00:00Z`);date.setUTCMonth(date.getUTCMonth()+delta);const value=date.toISOString().slice(0,7);if(/^\d{4}-\d{2}$/.test(value))setMonth(value);};
  const choose=(value:string)=>{
    setError('');
    if(target==='start' || !Number.isFinite(dateNumber(startDate))) {onChange(value,'');setTarget('end');return;}
    if(value<startDate){setError('返回日期不能早于出发日期，请重新选择。');return;}
    if(!tripDates({startDate,endDate:value}).length){setError('一次支持 1～14 天，请选择更近的返回日期。');return;}
    onChange(startDate,value);setOpen(false);triggers.current[1]?.focus();
  };
  const first=new Date(`${month}-01T00:00:00Z`), offset=(first.getUTCDay()+6)%7, count=new Date(Date.UTC(first.getUTCFullYear(),first.getUTCMonth()+1,0)).getUTCDate();
  return <div className="travel-dates" ref={box} onKeyDown={e=>{if(e.key==='Escape'&&open){e.preventDefault();close();}}}>
    <div className="travel-date-buttons">{(['start','end'] as const).map((which,i)=><button type="button" key={which} ref={el=>{triggers.current[i]=el;}} aria-label={which==='start'?'选择出发日期':'选择返回日期'} aria-expanded={open && target===which} aria-controls="travel-calendar" onClick={()=>show(which)}><CalendarDays size={19}/><span><small>{which==='start'?'出发':'返回'}{(which==='start'?startDate:endDate) ? ` · ${(which==='start'?startDate:endDate).slice(0,4)}`:''}</small><strong>{pretty(which==='start'?startDate:endDate)}</strong></span></button>)}</div>
    <div className="travel-date-caption"><span>{days.length ? `共 ${days.length} 天 · ${days.length===1?'当天往返':'含出发与返回日'}` : '先选出发，再选返回 · 最多 14 天'}</span><button className="text-button" onClick={()=>{onChange('','');setError('');setTarget('start');}}>清空</button></div>
    {open && <section className="travel-calendar" id="travel-calendar" aria-label="旅行日期日历"><header><strong>{target==='start'?'哪天出发？':'哪天回来？'}</strong><button className="icon-button" aria-label="关闭日历" onClick={close}><X size={17}/></button></header><div className="calendar-month"><button className="icon-button" aria-label="上个月" onClick={()=>move(-1)}><ChevronLeft size={19}/></button><label><span className="sr-only">选择月份</span><input type="month" value={month} min="0001-01" max="9999-12" onChange={e=>{if(/^\d{4}-(0[1-9]|1[0-2])$/.test(e.target.value)&&e.target.value.slice(0,4)!=='0000')setMonth(e.target.value);}}/></label><button className="icon-button" aria-label="下个月" onClick={()=>move(1)}><ChevronRight size={19}/></button></div><div className="calendar-week" aria-hidden="true">{'一二三四五六日'.split('').map(d=><span key={d}>{d}</span>)}</div><div className="calendar-days">{Array.from({length:offset},(_,i)=><span key={`space${i}`}/>)}{Array.from({length:count},(_,i)=>{const value=`${month}-${String(i+1).padStart(2,'0')}`,selected=value===startDate||value===endDate,between=days.length>0&&value>startDate&&value<endDate,today=value===localDate(new Date());return <button key={value} type="button" aria-label={value} aria-pressed={selected} aria-current={today?'date':undefined} className={`${selected?'selected':''} ${between?'between':''} ${today?'today':''}`} onClick={()=>choose(value)}>{i+1}</button>;})}</div>{target==='end' && Number.isFinite(dateNumber(startDate)) && <div className="calendar-quick">{[1,3,5,7].map(n=><button key={n} onClick={()=>choose(new Date(dateNumber(startDate)+(n-1)*dayMs).toISOString().slice(0,10))}>{n===1?'当天往返':`${n} 天`}</button>)}</div>}{error && <p className="studio-error" role="alert">{error}</p>}<details className="calendar-manual"><summary>直接输入日期</summary><div><label className="field"><span>出发日期</span><input type="date" value={startDate} onChange={e=>{onChange(e.target.value,endDate);setError('');}}/></label><label className="field"><span>返回日期</span><input type="date" min={startDate||undefined} value={endDate} onChange={e=>{onChange(startDate,e.target.value);setError('');}}/></label></div>{startDate&&endDate&&!days.length&&<p className="studio-error">日期范围需为 1～14 天，返回不能早于出发。</p>}</details></section>}
  </div>;
}

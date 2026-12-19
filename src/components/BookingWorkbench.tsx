import PriceBasisDetails from './PriceBasisDetails';
import { useState } from 'react';
import { ChevronLeft, ChevronRight, ArrowUpRight, Check } from 'lucide-react';
import type { BookingPayment, SavedTrip } from '../core/types';
import { bookingRows, walkInOnly, type BookingRow } from '../core/booking-workbench';
import { bookingCostProjection } from '../core/booking-ledger';
import { bookingLedgerForecasts, bookingPaymentKey, netBookingPayment, type BookingLedgerEdit } from '../core/booking-payments';
import { safeUrl } from '../core/validation';
import { openExternal, openCtripHotel } from '../platform/bridge';
import DetailDrawer from './DetailDrawer';
import SectionMasthead from './SectionMasthead';
import BookingPaymentEditor from './BookingPaymentEditor';
import BookingRuleDetails from './BookingRuleDetails';
import TransportServiceDetails from './TransportServiceDetails';
import BookingFareDetails from './BookingFareDetails';
import { bookingRuleGroups, bookingRuleText } from '../core/booking-rule-evidence';
import { money } from './format';
const categoryNames = { hotel: '住宿', transport: '交通', ticket: '门票' };
function paymentStatus(record?: BookingPayment) {
  if (!record?.amountMinor) return record?.entries?.length ? '有费用冲减' : '未记录实付';
  const net = netBookingPayment(record);
  return (net < record.amountMinor ? '净实付 ' : '实付 ') + money(net / 100);
}
type Props = { trips: SavedTrip[]; currentId?: string; onToggle: (trip: SavedTrip, id: string) => Promise<unknown> | void; onEditLedger: (trip: SavedTrip, key: string, edit: BookingLedgerEdit) => Promise<unknown>; onOpen: (trip: SavedTrip, hotels?: boolean) => void; onNew: () => void; onError: (message: string) => void };
export default function BookingWorkbench({ trips, currentId, onToggle, onEditLedger, onOpen, onNew, onError }: Props) {
  const [chosenId, setChosenId] = useState(currentId || ''), [status, setStatus] = useState('pending'), [category, setCategory] = useState('all'), [page, setPage] = useState(0), [detailKey, setDetailKey] = useState<string>(), [saving, setSaving] = useState<string>();
  const trip = trips.find(t => t.id === chosenId) || trips.find(t => t.id === currentId) || trips[0];
  if (!trip) return <section className="empty-state"><h1>还没有预订</h1><button className="primary" onClick={onNew}>开始规划</button></section>;
  const rows = bookingRows(trip).filter(row => row.booked || !row.booking || !walkInOnly(row.booking)), pending = rows.filter(r => !r.booked).length;
  const filtered = rows.filter(r => (status === 'all' || (status === 'booked' ? r.booked : !r.booked)) && (category === 'all' || r.category === category));
  const pages = Math.max(1, Math.ceil(filtered.length / 10)), currentPage = Math.min(page, pages - 1), visible = filtered.slice(currentPage * 10, currentPage * 10 + 10);
  const detail = rows.find(row => row.key === detailKey);
  const paymentRecords = new Map(trip.bookingPayments?.map(payment => [payment.key, payment]));
  const paymentKey = (row: BookingRow) => bookingPaymentKey(row, trip.draft);
  const activePayments = new Set(rows.map(paymentKey));
  const historicalPayments = [...paymentRecords.values()].filter(record => !activePayments.has(record.key));
  const paymentFor = (row: BookingRow) => paymentRecords.get(paymentKey(row) || '');
  const detailPaymentKey = detail && paymentKey(detail);
  const renderLedger = (key: string, current = false) => <BookingPaymentEditor key={key} record={paymentRecords.get(key)}
    forecastMinor={current ? bookingLedgerForecasts(trip, rows).get(key) : undefined}
    onEdit={edit => onEditLedger(trip, key, edit)}/>;
  const historical = historicalPayments.find(record => record.key === detailKey);
  const ruleGroups = detail?.booking ? bookingRuleGroups(detail.booking, trip.sources, { days: trip.plan.days }) : [];
  const costDetails = detail?.category !== 'hotel' && detail?.booking && detail.option ? bookingCostProjection(trip, detail.booking, detail.option) : undefined;
  const toggle = async (row: BookingRow) => { if (!row.booking || saving) return; setSaving(row.key); try { await onToggle(trip, row.booking.id); } catch { onError('预订状态未能保存，请重试。'); } finally { setSaving(undefined); } };
  const open = async (row: BookingRow) => { const url = safeUrl(row.category === 'hotel' ? row.stays?.[0]?.url || '' : row.option?.url || row.booking?.url || ''); if (!url) return; try { if (row.category === 'hotel') await openCtripHotel(url); else await openExternal(url); } catch { onError('无法打开订购页面，请稍后重试。'); } };
  return <section className="booking-workbench">
    <SectionMasthead title="预订清单"/>
    <div className="workbench-trip"><label>这次旅行<select aria-label="选择预订旅行" value={trip.id} onChange={e => { setChosenId(e.target.value); setPage(0); setDetailKey(undefined); }}>{trips.map(t => <option key={t.id} value={t.id}>{t.plan.title} · {t.draft.startDate}</option>)}</select></label><button className="text-button" onClick={() => onOpen(trip)}>查看行程<ChevronRight size={16}/></button></div>
    <div className="workbench-filters"><div role="group" aria-label="预订状态筛选">{[['pending',`待处理 ${pending}`],['booked',`已预订 ${rows.length - pending}`],['all',`全部 ${rows.length}`]].map(([value,label]) => <button key={value} aria-pressed={status === value} onClick={() => { setStatus(value); setPage(0); }}>{label}</button>)}</div><select aria-label="预订类别" value={category} onChange={e => { setCategory(e.target.value); setPage(0); }}><option value="all">全部类别</option><option value="transport">交通</option><option value="hotel">住宿</option><option value="ticket">门票</option></select></div>
    {trip.kind === 'demo' && <p className="workbench-note">示例行程，金额为示例估算。</p>}
    <div className="workbench-table"><table><thead><tr><th>项目</th><th>使用日期</th><th>选择与数量</th><th>预计金额</th><th>状态</th><th>操作</th></tr></thead><tbody>{visible.map(row => <tr key={row.key}><td><button className="row-detail" onClick={() => setDetailKey(row.key)}><span>{categoryNames[row.category]}</span><strong>{row.title}</strong></button></td><td>{row.dates.length > 1 ? `${row.dates.length} 段日期` : row.dates[0]?.replaceAll(/\d{4}-/g, '').replaceAll('-', '/') || '详见安排'}</td><td>{row.choice}</td><td><strong>{row.amount === null ? '尚无完整估算' : money(row.amount)}</strong></td><td><span>{row.booked ? '已订' : row.booking ? '未预订' : '待选择'}</span>{row.booking && <small className="workbench-payment-status">{paymentStatus(paymentFor(row))}</small>}</td><td><button className="text-button" onClick={() => setDetailKey(row.key)}>详情<ChevronRight size={14}/></button>{row.booking ? <button className="text-button" disabled={!!saving} aria-label={`${row.booked ? '撤销已订' : '标记已订'}：${row.title}`} onClick={() => void toggle(row)}>{saving === row.key ? '保存中…' : row.booked ? '撤销已订' : '标记已订'}</button> : <button className="text-button" onClick={() => onOpen(trip, true)}>选择住宿</button>}</td></tr>)}</tbody></table>{!visible.length && <div className="workbench-empty">{rows.length ? '这个分类下没有预订项目。' : '这份旅行还没有预订项目。'}</div>}</div>
    <footer className="workbench-pagination"><span>共 {filtered.length} 项 · 每页 10 项</span><div><button className="secondary small" aria-label="上一页预订" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}><ChevronLeft size={16}/></button><span>{currentPage + 1} / {pages}</span><button className="secondary small" aria-label="下一页预订" disabled={currentPage + 1 >= pages} onClick={() => setPage(currentPage + 1)}><ChevronRight size={16}/></button></div></footer>
    <p className="workbench-note">预订状态由你在本机记录。</p>
    {historicalPayments.length > 0 && <details className="historical-payments"><summary>过去方案的付款与冲减账目 · {historicalPayments.length} 项</summary><ul>{historicalPayments.map(record => <li key={record.key}><button className="text-button" onClick={() => setDetailKey(record.key)}>{record.title} · {paymentStatus(record)}<ChevronRight size={14}/></button></li>)}</ul></details>}
    {historical && <DetailDrawer title={historical.title} subtitle="过去方案的付款与冲减账目" onClose={() => setDetailKey(undefined)}>{historical.detail && <p>{historical.detail}</p>}{renderLedger(historical.key)}</DetailDrawer>}
    {detail && <DetailDrawer title={detail.title} subtitle={`${categoryNames[detail.category]} · ${detail.booked ? '已记录预订' : '待处理'}`} onClose={() => setDetailKey(undefined)}><dl className="drawer-facts"><div><dt>使用日期</dt><dd>{detail.dates.join('；') || '未关联具体日期，请查看行程安排。'}</dd></div><div><dt>预计金额</dt><dd>{detail.amount === null ? '尚无完整估算' : money(detail.amount)}</dd></div></dl>{detailPaymentKey && renderLedger(detailPaymentKey, true)} {costDetails && (costDetails.extras.length > 0 || costDetails.deposit.length > 0) && <ul>{costDetails.extras.map((fee, index) => <li key={index}>{costDetails.amount === null ? "附加费" : "计入合计"} · {fee.label} {money(fee.unitPrice)} × {fee.quantity}</li>)}{costDetails.deposit.map((fee, index) => <li key={`deposit-${index}`}>可退资金占用 · {fee.label} {money(fee.unitPrice)} × {fee.quantity}</li>)}</ul>}{detail.booking ? <><h3>什么时候订</h3><p>{bookingRuleText(ruleGroups, 'time', detail.booking.when) || '尚无明确订购时间'}</p><h3>订购步骤</h3><p>{bookingRuleText(ruleGroups, 'booking', detail.booking.strategy) || '尚未整理订购步骤'}</p>{detail.stays?.map((stay,i) => <div className="drawer-section" key={i}><h3>{stay.date || '本次住宿'}</h3><p>{stay.choice} · {stay.amount === null ? '尚无完整估算' : money(stay.amount)}</p>{safeUrl(stay.url || '') && <button className="text-button" onClick={() => void openCtripHotel(stay.url!).catch(() => onError('无法打开携程页面'))}>查看这段住宿的携程页面<ArrowUpRight size={14}/></button>}</div>)}{(detail.stays?.length ? detail.stays.map(s => s.option) : detail.option ? [detail.option] : detail.booking.options).map((option,index) => <section className="drawer-option" key={index}><h3>{option.name}</h3><p>{option.detail}</p>{detail.category === 'transport' && <TransportServiceDetails option={option} sources={trip.sources} openSource={url => void openExternal(url).catch(() => onError('无法打开来源页面'))}/>}<p>{option.appliesTo}</p><h4>退改与入住条件</h4><p>{bookingRuleText(ruleGroups, 'cancellation', option.cancellation, detail.booking!.options.indexOf(option)) || '退改条件尚未取得'}</p><p>{bookingRuleText(ruleGroups, 'conditions', option.conditions, detail.booking!.options.indexOf(option))}</p><PriceBasisDetails option={option} sources={trip.sources}/><BookingFareDetails trip={trip} booking={detail.booking!} index={detail.booking!.options.indexOf(option)} openSource={url => void openExternal(url).catch(() => onError('无法打开来源页面'))}/>{option.evidence && <details><summary>查看原文依据</summary><blockquote>{option.evidence}</blockquote></details>}</section>)}<BookingRuleDetails booking={detail.booking} groups={ruleGroups} openSource={url => void openExternal(url).catch(() => onError('无法打开来源页面'))}/><div className="drawer-actions">{detail.category !== 'hotel' && safeUrl(detail.option?.url || detail.booking.url) && <button className="primary full" onClick={() => void open(detail)}>打开订购页面<ArrowUpRight size={16}/></button>}<button className="secondary full" disabled={!!saving} onClick={() => void toggle(detail)}><Check size={16}/>{detail.booked ? '撤销已订记录' : '标记已订'}</button>{detail.category === 'hotel' && <button className="text-button" onClick={() => onOpen(trip,true)}>查看住宿比较</button>}</div></> : <button className="primary" onClick={() => onOpen(trip,true)}>选择住宿</button>}</DetailDrawer>}
  </section>;
}

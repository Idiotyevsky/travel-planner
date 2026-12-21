import { railConflicts } from '../core/plan-consistency';
import { CategoryBreakdown, DailyForecast, JourneyBookings, MealIndex, preparationBookings } from './JourneySections';
import './journey-sections.css';
import { ticketVenue, venueInfo } from '../core/admission';
import { missingRequiredPlaces } from '../core/plan-consistency';
import { reviewSuggestions, displaySummary, reviewChanges } from '../core/plan-review';
import { walkInOnly } from '../core/booking-workbench';
import { PreferenceReport } from './TravelPreferences';
import PriceBasisDetails from './PriceBasisDetails';
import { missingPlanDays } from '../core/planning-context';
import EvidenceDesk from './EvidenceDesk';
import { routeLabel } from '../core/trip-route';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { reveal } from './motion';
import { prepareCompatibleTrip } from '../core/compatible-backup';
import { ArrowLeft, ArrowRight, ArrowUpRight, BedDouble, BookOpen, CheckCircle2, ChevronRight, Circle, CircleAlert, Compass, Download, FileText, MessageSquare, Send, SlidersHorizontal, Sparkles, Ticket, TrainFront } from 'lucide-react';
import { calmBudgetNote } from '../core/export-booklet';
import { budgetKnownAmount, type AdjustmentRequest, type BookingSelection, type LocalScheduleEdit, type SavedTrip, type TransportSelection, type TravelPlan } from '../core/types';
import { estimatedTotal, safeUrl } from '../core/validation';
import MealChoices, { type MealAction } from './MealChoices';
import { desktop, openExternal } from '../platform/bridge';
import HotelChoices from './HotelChoices';
import DetailDrawer from './DetailDrawer';
import { formatLocalDate, money } from './format';
import AdjustmentResult from './AdjustmentResult';
import ActivityTimeEditor from './ActivityTimeEditor';
import PhotoGallery, { type RefreshMedia } from './PhotoGallery';
import { hotelMediaTarget, sightMediaTarget } from '../core/media';
import { hotelForDate } from '../core/hotels';
import { canRecoverOverview } from '../core/result-recovery';
import DayRouteMap, { type LocatePlaces } from './RouteMap';
import TripVersionHistory from './TripVersionHistory';
import { contingencyAmount } from '../core/budget-limits';
import { tripBudgetOverview, transportBudgetAction } from '../core/trip-budget';
import { bookingCostProjection } from '../core/booking-ledger';
import { bookingRuleChecks, bookingRuleGroups, bookingRuleText } from '../core/booking-rule-evidence';
import BookingRuleDetails from './BookingRuleDetails';
import { hotelQuoteChecks } from '../core/hotel-quotes';
import TransportServiceDetails from './TransportServiceDetails';
import BookingFareDetails from './BookingFareDetails';
import { bookingFareChecks, currentTicketPrice, sameTicketAdmission, ticketSessionOffers, ticketSessionOptionKey, withoutUnsettledFareCosts } from '../core/booking-fares';
import { planChecksForDisplay } from '../core/trip-workbench';
import { linkedTransportOption } from '../core/transport-mode';
import { bookingLocked } from '../core/booked-activities';
import { transportSelectionKey } from '../core/transport-schedule-solver';
import { nightCoverage, nightSummary } from '../core/night-coverage';
import BookletExportModal from './BookletExportModal';
import type { BookletOptions } from '../core/export-booklet';
import type { HotelSearchProgress, UserHotelSelectionInput, WorkspaceHotelItem } from '../core/hotel-workspace';
import { buildPreTripTimeline } from '../core/pre-trip-actions';
import { buildDeterministicRouteGuide, shortStopLabel } from '../core/route-guide';
import { dayRouteStops } from '../core/route-map';

export { money } from './format';
const categoryName = { transport: '交通', sight: '游玩', meal: '餐饮', rest: '休憩', hotel: '住宿' };
function dayAct(start: string): { key: 'morning' | 'afternoon' | 'evening'; label: string } {
  const hour = Number(start.split(':')[0]);
  if (!Number.isFinite(hour) || hour < 12) return { key: 'morning', label: '上午' };
  if (hour < 18) return { key: 'afternoon', label: '午后' };
  return { key: 'evening', label: '傍晚' };
}
function itemTier(category: TravelPlan['days'][number]['items'][number]['category']): 'feature' | 'accent' | 'transit' {
  if (category === 'sight') return 'feature';
  if (category === 'transport') return 'transit';
  return 'accent';
}
const priorityName = { high: '优先预订', medium: '提前比较', low: '灵活安排' };
const budgetColors = ['#1C5D99', '#3A89C9', '#D97248', '#4D7C5B', '#7CA5C8', '#A9BFD1'];

type Booking = TravelPlan['bookings'][number];

function BookingOptionDetails({ trip, booking, option, groups, external, onSelection, onTransportEvidence, busy }: {
  trip: SavedTrip; booking: Booking; option: Booking['options'][number]; groups: ReturnType<typeof bookingRuleGroups>;
  external: (url: string) => void; onSelection?: (selection: BookingSelection) => void;
  onTransportEvidence?: (selection: TransportSelection) => void; busy?: boolean;
}) {
  const projection = bookingCostProjection(trip, booking, option);
  const partyFare = projection.base?.partyFare;
  const index = booking.options.indexOf(option);
  const current = currentTicketPrice(trip, booking, option);
  const oldService = booking.options.find(item => item.selected)?.transportService;
  const newService = booking.category === 'transport' && !option.selected ? option.transportService : undefined;
  const transport = newService && { bookingId: booking.id, serviceKey: transportSelectionKey(newService) };
  const changeConnection = newService?.mode === 'air' ? '新航站楼接驳' : '新站接驳';
  const assigned = option.selected ? trip.plan.days.flatMap(day => day.items.filter(item => item.bookingId === booking.id))
    .find(item => item.ticketAdmission)?.ticketAdmission : undefined;
  const sessions = onSelection && booking.category === 'ticket' ? ticketSessionOffers(trip, booking, index) : [];
  return <section className="drawer-option">
    <div><h3>{option.name}</h3><strong>{money(projection.amount)}{projection.quantity && option.priceBasis === 'person' ? ` / ${projection.quantity} 人` : ''}</strong></div>
    <span className={`price-type ${current.priceType}`}>{{ page: '参考报价', estimate: '预估', unknown: '待查' }[current.priceType]}</span>
    {partyFare ? <section aria-label="成人与儿童票价">
      <ul>{partyFare.map(line => <li key={line.label}>{line.label} {money(line.unitPrice)} × {line.quantity}</li>)}</ul>
      <details><summary>成人与儿童票价明细</summary>{partyFare.map(line => {
        const source = trip.sources.find(value => value.id === line.sourceId);
        return <div key={line.label}><blockquote>{line.quote}</blockquote>{source && <button className="text-button" onClick={() => external(source.url)}>{source.title || '查看票价来源'}</button>}</div>;
      })}</details>
    </section> : current.priceBasis === 'person' && current.price !== null && <p>单价 {money(current.price)} / 人</p>}
    {projection.extras.map((extra, index) => <p key={index}>{extra.label} · {money(extra.unitPrice)} × {extra.quantity}</p>)}
    <p>{option.detail}</p>
    {booking.category === 'transport' && <TransportServiceDetails option={option} sources={trip.sources} openSource={external}/>}
    <dl className="drawer-facts">
      <div><dt>适用范围</dt><dd>{current.appliesTo || '待确认'}</dd></div>
      <div><dt>退改条件</dt><dd>{bookingRuleText(groups, 'cancellation', option.cancellation, index) || '待确认'}</dd></div>
      <div><dt>使用条件</dt><dd>{bookingRuleText(groups, 'conditions', option.conditions, index) || '待确认'}</dd></div>
    </dl>
    <PriceBasisDetails option={option} sources={trip.sources}/>
    <BookingFareDetails trip={trip} booking={booking} index={index} openSource={external}/>
    {option.evidence && <details><summary>价格来源</summary><blockquote>{option.evidence}</blockquote></details>}
    {booking.category === 'transport' && option.transportService && option.selected && <p>当前安排</p>}
    {transport && onSelection && <button type="button" className="secondary small"
      disabled={busy} onClick={() => onSelection(transport)}>改用 {option.name}</button>}
    {transport && newService && oldService && onTransportEvidence && oldService.mode === newService.mode &&
      oldService.departure.date === newService.departure.date && oldService.arrival.date === newService.arrival.date &&
      (oldService.departure.station !== newService.departure.station || oldService.arrival.station !== newService.arrival.station) &&
      <button type="button" className="text-button" aria-label={`补查 ${option.name} ${changeConnection}`} disabled={busy}
        onClick={() => onTransportEvidence(transport)}>补查{changeConnection}</button>}
    {sessions.length > 0 && <section className="drawer-section" aria-label={`${option.name}可选场次`}>
      <h4>可选场次</h4>
      {sessions.map(({ admission, observation }) => <div className="compact-notice" key={`${admission.date}:${admission.start}:${admission.end}:${admission.kind}`}>
        <span>{admission.date} {admission.start}–{admission.end} · {money(observation.amount)}{observation.basis === 'person' ? ' / 人' : ' / 套'}</span>
        {assigned && sameTicketAdmission(assigned, admission) ? <strong>当前安排</strong> : <button type="button" disabled={busy}
          aria-label={`选此场次 ${option.name} ${admission.date} ${admission.start}–${admission.end}`}
          onClick={() => onSelection?.({ bookingId: booking.id, optionKey: ticketSessionOptionKey(option), admission })}>选此场次</button>}
      </div>)}
    </section>}
    {safeUrl(option.url) && <button className="text-button" onClick={() => external(option.url)}>打开详情 / 购买页<ArrowUpRight size={14}/></button>}
  </section>;
}

export function BookingList({ trip, onToggle, onError, onViewSources, onSelectHotel, onModify, onBookingSelection, onTransportEvidence, view = 'all', includeHotels = true, onRefreshMedia, onLocate, initialBookingId, onStay }: { trip: SavedTrip; onToggle: (id: string) => void; onError: (message: string) => void; onViewSources?: () => void; onSelectHotel?: (id: string, index: number, segmentKey?: string) => void; onModify?: (instruction: string | AdjustmentRequest) => void; onBookingSelection?: (selection: BookingSelection) => Promise<void>; onTransportEvidence?: (selection: TransportSelection) => Promise<void>; view?: 'all' | 'travel' | 'prepare'; includeHotels?: boolean; onRefreshMedia?: RefreshMedia; onLocate?: LocatePlaces; initialBookingId?: string; onStay?: () => void }) {
  const [detailId, setDetailId] = useState<string | null>(initialBookingId ?? null);
  const [selectionError, setSelectionError] = useState(''), [selectionBusy, setSelectionBusy] = useState(false);
  const bookings = trip.plan.bookings.filter(booking => booking.category !== 'hotel');
  const detail = bookings.find(booking => booking.id === detailId);
  const venue = detail?.category === 'ticket' ? venueInfo(ticketVenue(detail),trip.sources) : undefined;
  const slots = detail?.category === 'ticket' ? trip.plan.days.flatMap(d=>d.items.filter(i=>i.category==='sight' && i.bookingId===detail.id)
    .map(i=>d.date+' · '+i.start+'–'+i.end)) : [];
  const groups = detail ? bookingRuleGroups(detail, trip.sources, { days: trip.plan.days }) : [];
  const closeDetail = () => { setDetailId(null); setSelectionError(''); };
  const external = (url: string) => openExternal(url).catch(() => onError('无法打开页面，请检查默认浏览器。'));
  const selectionLocked = !!detail && bookingLocked(trip, detail.id);
  async function checkSelection(action: () => Promise<void>, close: boolean) {
    if (selectionBusy) return;
    setSelectionError(''); setSelectionBusy(true);
    try { await action(); if (close) closeDetail(); }
    catch (error) { setSelectionError(error instanceof Error ? error.message : '暂时无法切换所选安排。'); }
    finally { setSelectionBusy(false); }
  }
  const selectOption = onBookingSelection && !selectionLocked ? (selection: BookingSelection) => checkSelection(() => onBookingSelection(selection), true) : undefined;
  const lookupTransport = onTransportEvidence && !selectionLocked ? (selection: TransportSelection) => checkSelection(() => onTransportEvidence(selection), false) : undefined;
  return <div className="reservation-list">
    {includeHotels && trip.plan.bookings.some(booking => booking.category === 'hotel') && <details className="booking-hotel-folder"><summary>住宿安排与候选</summary><HotelChoices trip={trip} onSelect={onSelectHotel} onModify={onModify} onError={onError} onRefreshMedia={onRefreshMedia} onLocate={onLocate} onViewSources={onViewSources}/></details>}
    {view !== 'all' && <JourneyBookings trip={trip} view={view} onToggle={onToggle} onDetail={setDetailId} onStay={onStay}/>}
    {view === 'all' && bookings.map(booking => {
      const Icon = booking.category === 'transport' ? TrainFront : Ticket, done = trip.bookedIds.includes(booking.id), walkIn = !done && walkInOnly(booking);
      return <article className={`reservation-card ${done ? 'booked' : ''}`} key={booking.id}><span className="reservation-icon"><Icon size={21}/></span><div className="reservation-main"><span className={`priority ${booking.priority}`}>{walkIn ? '免费 · 无需预约' : priorityName[booking.priority]}</span><h3>{booking.title}</h3><p>{booking.channel || '详见详情'} · {booking.options.length ? `${booking.options.length} 个票种 / 候选` : '详见订购页'}</p></div><div className="reservation-actions"><button className="secondary small" onClick={() => setDetailId(booking.id)}>查看详情<ChevronRight size={14}/></button>{!walkIn && <button className={`text-button ${done ? 'booked-text' : ''}`} aria-pressed={done} onClick={() => onToggle(booking.id)}>{done ? <CheckCircle2 size={14}/> : <Circle size={14}/>} {done ? '已预订' : '标记已订'}</button>}</div></article>;
    })}
    {view === 'all' && !bookings.length && !includeHotels && <div className="empty-small">本次还没有整理出门票或交通候选，可以继续查询。</div>}
    {detail && <DetailDrawer title={detail.title} subtitle="订购说明" onClose={closeDetail}>
      <span className={`priority ${detail.priority}`}>{priorityName[detail.priority]}</span>
      {venue && <section className="review-note">
        <strong>{slots.length ? slots.join('、') : '尚未关联游览时段'}</strong>
        {venue.conflicting && <p>不同渠道票价有差异，请留意购票页票种。</p>}
        {Array.from(new Set([venue.hours,venue.closed,venue.reserve,venue.fare ?? venue.free].filter(Boolean).map(row=>row!.text))).map(text=>{
          const row=[venue.hours,venue.closed,venue.reserve,venue.fare,venue.free].find(r=>r?.text===text);
          const url=trip.sources.find(s=>s.id===row?.sourceId)?.url;
          return <p key={text}>{text} {url && safeUrl(url) && <button className="text-button" onClick={()=>external(url)}>来源 <ArrowUpRight size={13}/></button>}</p>;
        })}
      </section>}
      <h3>什么时候订</h3><p>{bookingRuleText(groups, 'time', detail.when)}</p><h3>怎么订</h3><p>{bookingRuleText(groups, 'booking', detail.strategy)}</p>
      <BookingRuleDetails booking={detail} groups={groups} openSource={external}/>
      {selectionLocked && <p className="compact-notice">这项安排已标记预订。</p>}
      {selectionBusy && <p className="compact-notice" role="status">正在更新时段与费用…</p>}
      {selectionError && <p className="compact-notice warning" role="alert">{selectionError}</p>}
      {detail.options.map((option, index) => <BookingOptionDetails key={index} trip={trip} booking={detail} option={option} groups={groups} external={external} onSelection={selectOption} onTransportEvidence={lookupTransport} busy={selectionBusy}/>)}
      {detail.alternative && <div className="drawer-section"><h3>备选办法</h3><p>{detail.alternative}</p></div>}
      <div className="drawer-actions">
        {onModify && <button className="secondary full" onClick={() => {
          closeDetail();
          onModify({ operation: 'booking_evidence', bookingIds: [detail.id], instruction: '只补查这项预订的预约、放票、适用条件与退改规则，保留原方案' });
        }}>只补查这项订购规则<FileText size={15}/></button>}
        {onModify && detail.options.length > 0 && <button className="secondary full" onClick={() => {
          closeDetail();
          onModify({ operation: 'booking_evidence', bookingIds: [detail.id], instruction: '只补查这项预订在对应日期、票种和场次的票价原文，保留原方案' });
        }}>只补查这项票价<FileText size={15}/></button>}
        {safeUrl(detail.url) && <button className="primary full" onClick={() => external(detail.url)}>打开订购入口<ArrowUpRight size={15}/></button>}
        {onViewSources && <button className="secondary full" onClick={() => { closeDetail(); onViewSources(); }}><FileText size={15}/>查看参考网页</button>}
      </div>
    </DetailDrawer>}
  </div>;
}

type Props = { initialTab?: string; backLabel?: string; trip: SavedTrip; saved: boolean; onBack: () => void; onEdit: () => void; onToggle: (id: string) => void; onExport: (format?: 'booklet' | 'markdown' | 'backup' | 'compatible', bookletOptions?: BookletOptions) => void; onModify: (instruction: string | AdjustmentRequest) => void; onLocalSchedule?: (edit: LocalScheduleEdit) => Promise<void>; onBookingSelection?: (selection: BookingSelection) => Promise<void>; onTransportEvidence?: (selection: TransportSelection) => Promise<void>; onSelectHotel: (id: string, index: number, segmentKey?: string) => void; onMeal?: MealAction; onSaveHotel?: (input: UserHotelSelectionInput) => Promise<void>; onSearchHotels?: (segmentKey: string | undefined, signal: AbortSignal, onProgress: (progress: HotelSearchProgress) => void) => Promise<void>; onVerifyHotel?: (item: WorkspaceHotelItem, segmentKey: string | undefined, signal: AbortSignal) => Promise<void>; onRefreshMedia?: RefreshMedia; onRefreshWeather?: () => Promise<void>; onLocate?: LocatePlaces; onOpenAdvisor?: (dayIndex: number, focusPrompt?: string) => void; onError: (message: string) => void; onRecover?: () => void; onReviewHotels?: (segmentKey?: string) => Promise<void>; onPack: (item: string, checked: boolean) => Promise<void> };

type PlanTab = 'itinerary' | 'hotels' | 'budget' | 'packing' | 'map' | 'sources';

function normalizeInitialTab(tab: string): PlanTab {
  if (tab === 'hotels') return 'hotels';
  if (tab === 'tickets' || tab === 'bookings' || tab === 'prep') return 'packing';
  if (tab === 'budget') return 'budget';
  if (tab === 'packing') return 'packing';
  if (tab === 'map') return 'map';
  if (tab === 'sources') return 'sources';
  return 'itinerary';
}

export default function PlanView({ initialTab = 'itinerary', backLabel = '我的旅行', trip, saved, onBack, onEdit, onToggle, onExport, onModify, onLocalSchedule, onBookingSelection, onTransportEvidence, onSelectHotel, onMeal, onSaveHotel, onSearchHotels, onVerifyHotel, onError, onRefreshMedia, onRefreshWeather, onLocate, onOpenAdvisor, onRecover, onPack, onReviewHotels }: Props) {
  const [tab, selectTab] = useState<PlanTab>(() => normalizeInitialTab(initialTab));
  const dayKey = `shitu.itinerary-day.${trip.id}`;
  const [dayIndex, selectDay] = useState(() => {
    if (!saved) return 0;
    try {
      const date = localStorage.getItem(dayKey);
      return Math.max(0, trip.plan.days.findIndex(day => day.date === date));
    } catch { return 0; }
  });
  const setDayIndex = (index: number) => {
    selectDay(index);
    const date = trip.plan.days[index]?.date;
    try { if (saved && date) localStorage.setItem(dayKey, date); } catch { /* The selected day still works. */ }
  };
  const [sourceOrigin, setSourceOrigin] = useState<Exclude<PlanTab, 'sources'>>('itinerary');
  const panelRef = useRef<HTMLDivElement>(null);
  const scrollPositions = useRef<Partial<Record<PlanTab, number>>>({});
  const lastTab = useRef(tab);
  const jumpToStay = useRef(false);
  function showStay() {
    jumpToStay.current = true;
    setTab('hotels');
  }
  const setTab = (value: PlanTab, restore = false) => {
    if (value === tab) return;
    scrollPositions.current[tab] = window.scrollY;
    // Explicit links to a particular booking or action take priority over reading history.
    if (!restore) delete scrollPositions.current[value];
    if (value === 'sources' && tab !== 'sources') setSourceOrigin(tab);
    setBookingFocus(undefined);
    selectTab(value);
  };
  useLayoutEffect(() => {
    if (lastTab.current === tab) return;
    lastTab.current = tab;
    window.scrollTo(0, scrollPositions.current[tab] ?? 0);
    if (jumpToStay.current && tab === 'hotels') {
      jumpToStay.current = false;
      document.getElementById('journey-stays')?.scrollIntoView({block: 'start'});
    }
    return reveal(panelRef.current);
  }, [tab]);
  const lastDay = useRef(dayIndex);
  useLayoutEffect(() => {
    const previous = lastDay.current;
    lastDay.current = dayIndex;
    if (previous === dayIndex) return;
    const panel = panelRef.current;
    const direction = Math.sign(dayIndex - previous);
    const heading = reveal(panel?.querySelector('.med-day-chapter') ?? null, direction);
    const agenda = reveal(panel?.querySelector('.editorial-timeline') ?? null, direction);
    return () => { heading?.(); agenda?.(); };
  }, [dayIndex]);
  const [activity, setActivity] = useState<{ item: TravelPlan['days'][number]['items'][number]; date: string } | null>(null);
  const [focusedStopKey, setFocusedStopKey] = useState<string | undefined>();
  const [panel, setPanel] = useState<'adjust' | 'checks' | 'history' | 'compatible' | 'booklet' | null>(null), [adjustment, setAdjustment] = useState('');
  const compatibleWarnings = useMemo(() => panel === 'compatible' ? prepareCompatibleTrip(trip).warnings : [], [panel, trip]);
  const [packingChanges, setPackingChanges] = useState(() => new Map<string, { checked: boolean }>());
  function pack(item: string, checked: boolean) {
    const change = { checked };
    setPackingChanges(current => new Map(current).set(item, change));
    const settle = () => setPackingChanges(current => {
      if (current.get(item) !== change) return current;
      const next = new Map(current);
      next.delete(item);
      return next;
    });
    void onPack(item, checked).then(settle, settle);
  }
  const [routeUpdating, setRouteUpdating] = useState(false);
  const [bookingFocus, setBookingFocus] = useState<{ id: string; request: number }>();
  const openBooking = (id: string) => {
    const category = trip.plan.bookings.find(b => b.id === id)?.category;
    setTab(category === 'ticket' ? 'packing' : 'hotels');
    setBookingFocus(previous => ({ id, request: (previous?.request ?? 0) + 1 }));
  };
  const updateMapConnections = async () => {
    if (!onLocate || routeUpdating) return;
    setRouteUpdating(true);
    try { await onLocate([], { prepareMap: true, hotelChangeId: trip.localChange?.pending.length ? trip.localChange.id : undefined }); }
    catch (error) { onError(error instanceof Error ? error.message : '地图接驳更新失败'); }
    finally { setRouteUpdating(false); }
  };
  const { draft } = trip;
  const { plan } = withoutUnsettledFareCosts(trip);
  const { amount: total, ceiling, gap, unknownCosts: unknown, hasKnownAmount, hard } = tripBudgetOverview(trip), excess = Math.max(0, gap);
  const unfinishedDates = missingPlanDays(plan,draft);
  const displayTotal = hasKnownAmount ? money(total) : '待查';
  const selectedDayIndex = Math.max(0, Math.min(dayIndex, plan.days.length - 1));
  const railIssues = railConflicts(plan, draft);
  const checks = [...railIssues.map(issue => issue.check), ...planChecksForDisplay(trip.checks).filter(check => !check.code?.startsWith('booking_rule_') && check.code !== 'hotel_quote_review' && check.code !== 'booking_price_conflict'), ...bookingRuleChecks(trip), ...hotelQuoteChecks(trip), ...bookingFareChecks(trip)];
  const timeline = useMemo(() => buildPreTripTimeline(trip, checks), [trip, checks]);
  const day = plan.days[selectedDayIndex];
  const pending = [...new Map([...timeline.actionableChecks,...trip.checks.filter(c=>c.severity==='error'||c.code==='route_time_missing')]
    .map(c=>[c.message,c])).values()].sort((a,b)=>Number(b.severity==='error')-Number(a.severity==='error'));
  const priority = pending.filter(c=>c.severity==='error'||c.code?.startsWith('ticket_session_')||c.code?.startsWith('diet_meal_'));
  const secondary = pending.filter(c=>!priority.includes(c));
  const suggestions=reviewSuggestions(trip);
  const missingVisits = missingRequiredPlaces(plan, draft);

  const packedCount = plan.packing.filter(item => packingChanges.get(item)?.checked ?? trip.packedItems?.includes(item) ?? false).length;
  const dayStopInfoByItem = useMemo(() => {
    const map = new Map<TravelPlan['days'][number]['items'][number], { key: string; order: number }>();
    const stops = dayRouteStops(trip, selectedDayIndex);
    stops.forEach((stop, idx) => {
      const info = { key: `${stop.key}-${idx}`, order: idx + 1 };
      stop.items.forEach(item => { if (!map.has(item)) map.set(item, info); });
    });
    return map;
  }, [trip, selectedDayIndex]);
  const dayGuide = useMemo(() => {
    if (!day) return undefined;
    const savedGuide = trip.routeGuides?.[day.date];
    const fallback = buildDeterministicRouteGuide(trip, selectedDayIndex);
    if (!savedGuide || savedGuide.legs.length !== fallback.legs.length) return fallback;
    return { ...savedGuide, legs: savedGuide.legs.map((leg, idx) => ({ ...leg, steps: leg.steps?.length ? leg.steps : fallback.legs[idx]?.steps })) };
  }, [trip, day, selectedDayIndex]);
  const night = day && nightCoverage(plan, draft)[selectedDayIndex];
  const nightNeedsReview = night && pending.some(check => check.code?.startsWith('night_') && check.scope === day.date);
  const activityTransport = activity && linkedTransportOption(trip, activity.item);
  const external = (url: string) => openExternal(url).catch(() => onError('无法打开链接，请检查默认浏览器。'));
  const prepTodoCount = useMemo(
    () => preparationBookings(trip).todo.length + (nightCoverage(plan, draft).some(n => n.kind === 'unresolved') ? 1 : 0),
    [trip, plan, draft],
  );
  const tabs: { id: Exclude<PlanTab, 'sources'>; title: string }[] = [
    { id: 'itinerary', title: '每日行程' },
    { id: 'map', title: '路线图' },
    { id: 'hotels', title: '交通与住宿' },
    { id: 'packing', title: prepTodoCount > 0 ? `行前准备 (${prepTodoCount})` : '行前准备' },
    { id: 'budget', title: '费用' },
  ];
  const activeTab = tab === 'sources' ? sourceOrigin : tab;
  const demo = trip.kind === 'demo' && !saved;
  const transportAction = transportBudgetAction(trip);
  const reserve = contingencyAmount(plan);
  const missingRows = plan.budget.filter(row => row.amount == null || row.incomplete || row.unpricedItems?.length);
  const knownRows = plan.budget.filter(row => budgetKnownAmount(row) > 0);
  const applyModification = (instruction: string | AdjustmentRequest) => { setPanel(null); onModify(instruction); };
  const dateRangeText = `${formatLocalDate(draft.startDate)} – ${formatLocalDate(draft.endDate, draft.startDate.slice(0, 4) !== draft.endDate.slice(0, 4))}`;

  const notices = <>
    {!!unfinishedDates.length && <div className="compact-notice warning"><CircleAlert size={16} aria-hidden/><span>还有 {unfinishedDates.length} 天行程待补充。</span></div>}
    {trip.routeNeedsReview && <div className="compact-notice"><TrainFront size={16} aria-hidden/><span>住宿换乘路线待刷新。</span><button disabled={routeUpdating || !onLocate} onClick={() => void updateMapConnections()}>{routeUpdating ? '更新中…' : '更新路线'}<ArrowRight size={14} aria-hidden/></button></div>}
    {onRecover && canRecoverOverview(trip) && <div className="compact-notice warning"><FileText size={16} aria-hidden/><span>部分预订与费用尚未展示，可从上次记录恢复。</span><button onClick={onRecover}>恢复副本<ArrowRight size={14} aria-hidden/></button></div>}
    {trip.lastAdjustment && <AdjustmentResult record={trip.lastAdjustment} onRetry={onModify}/>}
  </>;

  const bookingSection = (view: 'travel' | 'prepare') => (
            <BookingList view={view}
              key={bookingFocus?.request}
              initialBookingId={bookingFocus?.id}
              trip={trip}
              onToggle={onToggle}
              onError={onError}
              onModify={onModify}
              onBookingSelection={saved ? onBookingSelection : undefined}
              onTransportEvidence={saved ? onTransportEvidence : undefined}
              onRefreshMedia={onRefreshMedia}
              onLocate={onLocate}
              onViewSources={() => setTab('sources')}
              onStay={showStay}
              includeHotels={false}
            />
  );
  const renderChecks = (rows:typeof pending) => <div className="check-list">{rows.map((check, index) => {
        const date = check.code?.startsWith('route_time_') || check.code?.startsWith('diet_meal_') || check.code?.startsWith('mobility_') || check.code?.startsWith('activity_opening_') || check.code?.startsWith('ticket_session_') ? check.scope?.split(':')[0] : check.code?.startsWith('night_') ? check.scope : check.code?.startsWith('fixed_event_')
          ? draft.fixedCommitments?.find(item => item.id === check.scope)?.date ?? check.scope : undefined;
        const affectedDay = date ? plan.days.findIndex(item => item.date === date) : -1;
        return <p key={index} className={check.severity}>
          <CircleAlert size={16}/>
          <span>{check.message}
            {(check.code?.startsWith('booking_rule_') || check.code === 'booking_price_conflict' || check.code === 'rail_window_mismatch') && check.scope && <button className="text-button" onClick={() => {
              setPanel(null); openBooking(check.scope!);
            }}>{check.code === 'booking_price_conflict' ? '查看票价' : check.code === 'rail_window_mismatch' ? '查看车次' : '查看详情'}<ArrowRight size={14}/></button>}
            {affectedDay >= 0 && <button className="text-button" onClick={() => {
              setPanel(null); setDayIndex(affectedDay); setTab('itinerary');
            }}>查看当日日程<ArrowRight size={14}/></button>}
          </span>
        </p>;
      })}</div>;
  return <div className={`release-trip detail-page visual-plan monograph-studio tab-${tab}`}>
    {/* Unified Trip Top Bar — Instant Switching Between Split Itinerary & Full-Width Sub-Views */}
    <div className="med-trip-subbar">
      <div className="med-trip-subbar-inner">
        <div className="med-subbar-left">
          <button className="text-button back-link" onClick={onBack}><ArrowLeft size={15} aria-hidden/>{backLabel}</button>
          {tab !== 'itinerary' && <span className="med-subbar-crumb">{plan.title}</span>}
        </div>
        <div className="med-subbar-tabs" role="tablist" aria-label="行程内容" onKeyDown={event => {
          if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
          event.preventDefault();
          const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
          const visible = buttons.filter(button => button.getClientRects().length);
          if (!visible.length) return;
          const current = Math.max(0, visible.indexOf(event.target as HTMLButtonElement));
          const index = event.key === 'Home' ? 0 : event.key === 'End' ? visible.length - 1
            : (current + (event.key === 'ArrowRight' ? 1 : -1) + visible.length) % visible.length;
          const target = visible[index];
          setTab(tabs[buttons.indexOf(target)].id, true);
          target.focus({ preventScroll: true });
          const strip = event.currentTarget;
          const bounds = strip.getBoundingClientRect(), rect = target.getBoundingClientRect();
          strip.scrollLeft += Math.min(0, rect.left - bounds.left) + Math.max(0, rect.right - bounds.right);
        }}>
          {tabs.map(item => <button key={item.id} id={`travel-tab-${item.id}`} type="button" role="tab" aria-selected={activeTab === item.id}
            aria-controls="travel-tab-content" tabIndex={activeTab === item.id || tab === 'sources' && item.id === 'itinerary' ? 0 : -1}
            onClick={() => setTab(item.id, true)} className={`${activeTab === item.id ? 'active' : ''}${item.id === 'map' ? ' mobile-map-tab' : ''}`}>{item.title}</button>)}
        </div>
        <div className="detail-actions">
          {(demo || !saved) && <span className="saved-indicator">{demo ? '示例' : '待保存'}</span>}
          {!demo && onOpenAdvisor && <button className="primary small" onClick={() => onOpenAdvisor(selectedDayIndex)}><MessageSquare size={14} aria-hidden/>旅行顾问</button>}
          <button className="secondary small" onClick={() => setPanel('booklet')}><BookOpen size={14} aria-hidden/>便携折页</button>
          <details className="travel-tools"><summary>更多</summary><div>
            {!demo && <button onClick={() => setPanel('adjust')}><SlidersHorizontal size={14} aria-hidden/>深度调整行程</button>}
            {!demo && <button onClick={onEdit}>修改旅行需求</button>}
            <button onClick={event => { event.currentTarget.closest('details')?.removeAttribute('open'); setPanel('checks'); }}>行前提醒{pending.length ? ` (${pending.length})` : ''}</button>
            <button onClick={event => { event.currentTarget.closest('details')?.removeAttribute('open'); setTab('sources'); }}>参考网页</button>
            <button onClick={() => onExport('markdown')}><Download size={14} aria-hidden/>导出 Markdown</button>
            {!demo && <button onClick={() => onExport('backup')}>导出备份</button>}
            {desktop && saved && <button onClick={() => setPanel('history')}>版本记录</button>}
          </div></details>
        </div>
      </div>
    </div>

    {tab === 'itinerary' ? (
      <div className="monograph-split-layout">
        {/* Left Scrollable Itinerary Column */}
        <div className="monograph-editorial-pane" ref={panelRef} id="travel-tab-content" role="tabpanel" aria-labelledby="travel-tab-itinerary">
          <header className="travel-trip-heading med-masthead">
            <h1>{plan.title}</h1>
            <div className="med-meta-line">
              <span>{routeLabel(draft)}</span>
              <span>{dateRangeText}</span>
              <span>{draft.travelers} 人</span>
              {plan.stay.area && (
                <button type="button" onClick={showStay}>
                  住 {plan.stay.area}
                </button>
              )}
              <button type="button" onClick={() => setTab('budget')}>
                {unknown ? '已估部分' : '预计'} {displayTotal}{excess ? `（超预算 ${money(excess)}）` : ''}
              </button>
            </div>
              {railIssues.length ? <button className="text-button journey-rail-note" onClick={() => openBooking(railIssues[0].booking.id)}>车次与日程时间有冲突 · 查看交通 <ArrowRight size={14}/></button>
                : plan.summary && <p className="travel-editorial-lead">{displaySummary(plan)}</p>}
          </header>

          <PreferenceReport draft={draft} plan={plan}/>
          {notices}

          <div className="itinerary-canvas">
            {day ? <>
              <div className="med-day-toolbar">
                <div className="visual-day-tabs">{plan.days.map((item, index) => <button key={item.date} className={index === selectedDayIndex ? 'active' : ''} aria-pressed={index === selectedDayIndex} onClick={() => setDayIndex(index)}><strong>第 {index + 1} 天</strong><span>{item.date.slice(5).replace('-', '/')}</span></button>)}</div>
                <div className="day-heading-actions">
                  <button type="button" className="secondary small mobile-only-btn" onClick={() => setTab('map')}><Compass size={14} aria-hidden/>路线图</button>
                  {!demo && onOpenAdvisor && <button type="button" className="text-button" onClick={() => onOpenAdvisor(selectedDayIndex, `我想微调第 ${selectedDayIndex + 1} 天（${day.date}）的安排：`)}><MessageSquare size={13} aria-hidden/>微调本日</button>}
                </div>
              </div>
              <div className="med-day-chapter">
                <div className="med-day-chapter-meta">
                  <span className="med-day-date">{formatLocalDate(day.date, false)} · {new Date(`${day.date}T12:00:00+08:00`).toLocaleDateString('zh-CN', { weekday: 'long', timeZone: 'Asia/Shanghai' })}</span>
                  <DailyForecast trip={trip} date={day.date} onRefresh={onRefreshWeather}
                    onRain={!demo && onOpenAdvisor ? () => onOpenAdvisor(selectedDayIndex, day.date + ' 如果下雨，如何调整室内外安排？请保留已订项目。') : undefined}/>
                </div>
                <h2 className="med-day-theme">{day.theme}</h2>
              </div>
              <div className="compact-agenda editorial-timeline">
                {day.items.map((item, index) => {
                  const ticket = item.category === 'sight' && item.bookingId ? plan.bookings.find(b => b.category === 'ticket' && b.id === item.bookingId) : undefined;
                  const reserve = ticket && venueInfo(ticketVenue(ticket), trip.sources).reserve?.text;
                  const act = dayAct(item.start);
                  const prevAct = index > 0 ? dayAct(day.items[index - 1].start).key : null;
                  const showActDivider = act.key !== prevAct;
                  const tier = itemTier(item.category);
                  const nextItem = day.items[index + 1];
                  const matchingLeg = nextItem && dayGuide?.legs.find(leg =>
                    (item.location && leg.from.includes(shortStopLabel(item.location))) ||
                    (nextItem.location && leg.to.includes(shortStopLabel(nextItem.location))),
                  );
                  const showTransitBridge = item.category !== 'transport' && nextItem && nextItem.category !== 'transport' && matchingLeg && (matchingLeg.pill || matchingLeg.steps?.length);
                  const stopInfo = dayStopInfoByItem.get(item);
                  const isFocused = Boolean(stopInfo && focusedStopKey === stopInfo.key);
                  const timeText = tier === 'feature' && item.end && item.end !== item.start ? `${item.start} – ${item.end}` : item.start;
                  return <div key={`${index}-${item.title}`} className={`agenda-entry-wrap tier-wrap-${tier}${index === day.items.length - 1 ? ' is-last' : ''}`}>
                    {showActDivider && (
                      <div className="med-act-divider">
                        <span>{act.label}</span>
                      </div>
                    )}
                    <div className="agenda-rail-row">
                      <div className="agenda-marker-col">
                        {stopInfo
                          ? <span className={`agenda-stop-num tier-${tier}${isFocused ? ' is-active' : ''}`}>{stopInfo.order}</span>
                          : <span className={`agenda-stop-dot tier-${tier}`} />}
                      </div>
                      <button
                        className={`agenda-card ${item.category} tier-${tier}${isFocused ? ' is-focused' : ''}`}
                        onMouseEnter={() => { if (stopInfo) setFocusedStopKey(stopInfo.key); }}
                        onMouseLeave={() => { if (stopInfo && focusedStopKey === stopInfo.key) setFocusedStopKey(undefined); }}
                        onClick={() => { if (stopInfo) setFocusedStopKey(stopInfo.key); setActivity({ item, date: day.date }); }}
                        aria-label={`查看${item.title}详情`}
                      >
                        <div className="agenda-main">
                          <div className="agenda-top-line">
                            <span className="agenda-inline-time">{timeText}</span>
                            {tier === 'feature' && <span className="agenda-role-tag">核心游览</span>}
                            {item.category === 'meal' && <span className="agenda-role-tag is-meal">风味</span>}
                            {item.category === 'hotel' && <span className="agenda-role-tag is-hotel">下榻</span>}
                            {ticket && (() => {
                              const booked = trip.bookedIds.includes(ticket.id);
                              const freeWalkIn = !booked && walkInOnly(ticket);
                              const needsReserve = !booked && !freeWalkIn && Boolean(reserve && /(?:必须|须|需要|需|请)(?:提前|实名|分时)*预约/.test(reserve) && !/不|免预约|无需/.test(reserve));
                              return (
                                <span className={`agenda-ticket-pill ${booked ? 'is-booked' : needsReserve ? 'is-reserve' : freeWalkIn ? 'is-free' : ''}`}>
                                  {booked ? '已预订' : freeWalkIn ? '免费 · 免预约' : needsReserve ? '需提前预约' : '门票与预约'}
                                </span>
                              );
                            })()}
                          </div>
                          <h3>{item.title}</h3>
                          {item.description && <p className="agenda-snippet">{item.description}</p>}
                        </div>
                        <div className="agenda-cost">
                          {!item.costIncludedAt && item.cost != null && item.cost > 0 && <strong>{money(item.cost)}</strong>}
                          <ChevronRight size={14} className="agenda-chevron"/>
                        </div>
                      </button>
                    </div>
                    {item.category==='meal' && onMeal && <MealChoices key={trip.id+day.date+item.start} trip={trip} date={day.date} index={index} act={onMeal}/>}
                    {showTransitBridge && (
                      <div className="med-bridge-row">
                        <button type="button" className="inline-transit-bridge" onClick={() => { if (window.innerWidth < 1024) setTab('map'); }}>
                          <TrainFront size={12} aria-hidden />
                          <span>{matchingLeg.pill || matchingLeg.steps?.slice(0, 2).map(s => s.label).join(' · ')}</span>
                        </button>
                      </div>
                    )}
                  </div>;
                })}
              </div>
              {night && <section className={nightNeedsReview ? 'compact-notice warning' : 'journey-night-card'} aria-label="当晚安排">
                {nightNeedsReview ? (
                  <>
                    <CircleAlert size={16}/>
                    <button className="text-button" onClick={night.kind === 'transport' ? () => setTab('hotels') : showStay}>{nightSummary(plan, night)} <ChevronRight size={14}/></button>
                  </>
                ) : (
                  <button type="button" className="journey-night-btn" onClick={night.kind === 'transport' ? () => setTab('hotels') : showStay}>
                    <span className="journey-night-icon">{night.kind === 'transport' ? <TrainFront size={15} aria-hidden /> : <BedDouble size={15} aria-hidden />}</span>
                    <span className="journey-night-text">
                      <small>{night.kind === 'transport' ? '夜间交通' : '当晚下榻'}</small>
                      <strong>{nightSummary(plan, night)}</strong>
                    </span>
                    <ChevronRight size={15} aria-hidden />
                  </button>
                )}
              </section>}
            </> : <div className="empty-small">还没有每日安排。</div>}
          </div>
        </div>

        {/* Right Sticky Full-Height Pure Map Stage (Desktop >= 1024px) */}
        <aside className="monograph-map-pane" aria-label="路线地图">
          <DayRouteMap
            trip={trip}
            dayIndex={selectedDayIndex}
            onDayChange={setDayIndex}
            onActivity={(item, date) => setActivity({ item, date })}
            onLocate={onLocate}
            embedded
            externalSelected={focusedStopKey}
            onSelectStop={setFocusedStopKey}
          />
        </aside>
      </div>
    ) : (
      /* Full-width planning views */
      <div className="med-subpage-shell" ref={panelRef} id="travel-tab-content" role={tab === 'sources' ? undefined : 'tabpanel'} aria-labelledby={tab === 'sources' ? undefined : `travel-tab-${activeTab}`}>
        {notices}

        {tab === 'hotels' && (
          <div className="med-subpage-body js-page-stack">
            <header className="med-subpage-head">
              <div>
                <span className="med-subpage-kicker">{routeLabel(draft)} · {dateRangeText}</span>
                <h1>交通与住宿</h1>
              </div>
              <button type="button" className="text-button" onClick={() => setTab('itinerary')}>
                <ArrowLeft size={14} aria-hidden />回到每日行程
              </button>
            </header>
            <section className="js-section">
              <div className="js-section-head">
                <h2>往返与城际交通</h2>
              </div>
              {bookingSection('travel')}
            </section>
            <section className="js-section" id="journey-stays">
              <div className="js-section-head">
                <h2>住宿方案</h2>
              </div>
              <HotelChoices
                trip={trip}
                onSelect={onSelectHotel}
                onSaveHotel={onSaveHotel}
                onSearchHotels={onSearchHotels}
                onVerifyHotel={onVerifyHotel}
                onToggleBooking={onToggle}
                onModify={onModify}
                onError={onError}
                onRefreshMedia={onRefreshMedia}
                onLocate={onLocate}
                onViewSources={() => setTab('sources')}
                onReview={onReviewHotels}
              />
            </section>
            <MealIndex trip={trip} onDay={index => { setDayIndex(index); setTab('itinerary'); }}/>
          </div>
        )}

        {tab === 'budget' && (
          <div className="med-subpage-body">
            <header className="med-subpage-head">
              <div>
                <span className="med-subpage-kicker">{routeLabel(draft)} · {draft.travelers} 人旅行预算</span>
                <h1>旅行预算</h1>
              </div>
              <span className={`jb-head-badge ${excess ? 'is-over' : ''}`}>
                {excess ? `超预算 ${money(excess)}` : unknown ? `${unknown} 项待查` : `余量 ${money(Math.max(0, ceiling - total))}`}
              </span>
            </header>
            <div className="jb-layout">
              <div className="jb-summary-card">
                <div className="jb-hero">
                  <div>
                    <span className="jb-hero-label">{unknown ? '已统计费用' : '预计总花费'}</span>
                    <strong className={`jb-hero-amount ${excess ? 'is-over' : ''}`}>{displayTotal}</strong>
                  </div>
                  <div className="jb-hero-side">
                    <span>{hard ? '预算上限' : '旅行预算'} {money(ceiling)}</span>
                    <b className={excess ? 'is-over' : ''}>
                      {excess ? `${unknown ? '至少超出' : '预计超出'} ${money(excess)}` : unknown ? '部分待查' : `预计剩余 ${money(ceiling - total)}`}
                    </b>
                  </div>
                </div>
                <div className="jb-progress-track" role="img" aria-label={`预算使用比例`}>
                  <span
                    className={`jb-progress-fill ${excess ? 'is-over' : ''}`}
                    style={{ width: `${Math.min(100, ceiling > 0 ? Math.round((total / ceiling) * 100) : 0)}%` }}
                  />
                </div>
                {reserve > 0 && (
                  <p className="jb-reserve-note">
                    {hard ? `另含机动预留 ${money(reserve)}` : `含机动预留 ${money(reserve)}`}
                  </p>
                )}
                {unknown > 0 && (
                  <div className="jb-missing-bar" role="status">
                    <span>{missingRows.length ? `${missingRows.map(row => row.category).join('、')}待补充报价` : '部分费用待查'}</span>
                    <div className="jb-missing-links">
                      {missingRows.some(row => /住宿|酒店/.test(row.category)) && <button type="button" className="text-button" onClick={showStay}>选酒店</button>}
                      {missingRows.some(row => /交通/.test(row.category)) && <button type="button" className="text-button" onClick={() => setTab('hotels')}>看交通</button>}
                      {missingRows.some(row => /门票|景区|游玩/.test(row.category)) && <button type="button" className="text-button" onClick={() => setTab('packing')}>看门票</button>}
                    </div>
                  </div>
                )}

                <CategoryBreakdown plan={plan} />

                {excess > 0 && (
                  <div className="jb-save-bar is-over">
                    <div className="jb-save-bar-top">
                      <span>预计超出预算 {money(excess)}，可参考以下调整思路</span>
                      <div className="jb-save-bar-actions">
                        {!demo && onOpenAdvisor && (
                          <button type="button" className="jb-advisor-link" onClick={() => onOpenAdvisor(selectedDayIndex, '请帮我控制全程预算，保留必去地点和已订安排。')}>
                            <Sparkles size={13} aria-hidden /> 请顾问调整
                          </button>
                        )}
                      </div>
                    </div>
                    <div className="budget-actions jb-save-actions">
                      {(transportAction ? [transportAction, ...plan.budgetActions.filter(a=>!/车次|铁路|交通|机票|航班|返程|去程/.test(a.title))] : plan.budgetActions.length ? plan.budgetActions : [
                        { title: '比较更经济的酒店方案', saving: null, tradeoff: '可能会略微扩大住宿区域。', instruction: '保留日期、必去景点和已订项目，比较更经济的酒店和房型，说明节省和通勤代价。' },
                        { title: '减少可选付费项目', saving: null, tradeoff: '保留必去景点，用免费或低价体验替换可选项目。', instruction: '保留必去景点、日期和已订项目，比较免费或低价景点的替代方案，给出费用与体验取舍。' },
                      ]).map((action, index) => (
                        <button key={index} onClick={() => onModify({ title: action.title, instruction: action.instruction, tradeoff: action.tradeoff })}>
                          <div><strong>{action.title}</strong><span>{action.saving === null ? '继续查询比较' : `参考节省 ${money(action.saving)}`}</span></div>
                          <p>{action.tradeoff}</p>
                          <span>按此调整<ArrowRight size={14}/></span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              <div className="jb-detail-card">
                <div className="jb-detail-head">
                  <h2>分类费用明细</h2>
                </div>
                <div className="jb-detail-list">
                  {plan.budget.map((row, index) => (
                    <details className="jb-detail-row" key={index}>
                      <summary>
                        <i style={{ background: budgetColors[knownRows.indexOf(row) % budgetColors.length] || '#b29f8a' }}/>
                        <strong>{row.category}</strong>
                        <b>{row.amount === null && row.items?.length ? `${money(budgetKnownAmount(row))} + 待查` : row.amount === null ? '待查' : money(row.amount)}</b>
                        <ChevronRight size={15} className="jb-detail-caret"/>
                      </summary>
                      <div className="jb-detail-body">
                        {row.note && <p>{calmBudgetNote(row, trip)}</p>}
                        {!!row.items?.length && <p className="cost-formula">{row.items.map(line => `${line.label} ${money(line.unitPrice)} × ${line.quantity}`).join(' + ')}</p>}
                        {!!row.unpricedItems?.length && <p className="cost-formula">待查：{row.unpricedItems.map(line => `${line.label} × ${line.quantity}`).join('；')}</p>}
                      </div>
                    </details>
                  ))}
                </div>
              </div>
            </div>
          </div>
        )}

        {tab === 'packing' && (
          <div className="med-subpage-body js-page-stack">
            <header className="med-subpage-head">
              <div>
                <span className="med-subpage-kicker">{routeLabel(draft)} · {dateRangeText}</span>
                <h1>行前准备</h1>
              </div>
              <span className={`jp-head-badge ${prepTodoCount > 0 ? 'is-todo' : 'is-ready'}`}>
                {prepTodoCount > 0 ? `还有 ${prepTodoCount} 项需要提前安排` : '核心预订已全部就绪'}
              </span>
            </header>

            <section className="js-section">
              <div className="js-section-head">
                <h2>需要提前安排</h2>
                <button type="button" className="text-button" onClick={() => setTab('hotels')}>
                  前往交通与住宿 <ArrowRight size={14} aria-hidden />
                </button>
              </div>
              {bookingSection('prepare')}
              {nightCoverage(plan, draft).some(n => n.kind === 'unresolved') && (
                <div className="jp-unresolved-stay">
                  <CircleAlert size={15} aria-hidden />
                  <span>行程中仍有晚间住宿尚未落实，请前往确认落脚酒店。</span>
                  <button type="button" className="text-button" onClick={showStay}>去选酒店 <ChevronRight size={14}/></button>
                </div>
              )}
            </section>

            <div className="jp-lower-grid">
              <section className="jp-surface-card" aria-labelledby="packing-title">
                <div className="jp-surface-head">
                  <h2 id="packing-title">行李清单</h2>
                  {plan.packing.length > 0 && (
                    <span className="jp-pack-stat">已准备 {packedCount} / {plan.packing.length}</span>
                  )}
                </div>
                {plan.packing.length ? (
                  <div className="jp-packing-grid">
                    {plan.packing.map((item, index) => {
                      const checked = packingChanges.get(item)?.checked ?? trip.packedItems?.includes(item) ?? false;
                      return (
                        <label key={index} className={`jp-pack-item ${checked ? 'is-checked' : ''}`}>
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={event => pack(item, event.currentTarget.checked)}
                          />
                          <span>{item}</span>
                        </label>
                      );
                    })}
                  </div>
                ) : <p className="jp-muted-empty">还没有行李清单。</p>}
              </section>

              <aside className="jp-surface-card jp-reminders-card">
                <div className="jp-surface-head">
                  <h2>出发提醒与贴士</h2>
                  {(pending.length > 0 || suggestions.length > 0) && (
                    <button type="button" className="text-button" onClick={() => setPanel('checks')}>
                      全部提醒 <ChevronRight size={13} aria-hidden />
                    </button>
                  )}
                </div>
                {priority.length > 0 && <div className="jp-priority-checks">{renderChecks(priority)}</div>}
                {plan.tips.length > 0 ? (
                  <ul className="jp-tips-list">
                    {plan.tips.map((tip, index) => <li key={index}>{tip}</li>)}
                  </ul>
                ) : priority.length === 0 ? (
                  <p className="jp-muted-empty">目前没有需要额外处理的冲突提醒，轻装出发即可。</p>
                ) : null}
              </aside>
            </div>
          </div>
        )}

        {tab === 'map' && (
          <div className="med-subpage-body">
            <DayRouteMap trip={trip} dayIndex={selectedDayIndex} onDayChange={setDayIndex} onActivity={(item, date) => setActivity({ item, date })} onLocate={onLocate}/>
          </div>
        )}

        {tab === 'sources' && (
          <div className="med-subpage-body">
            <button className="text-button release-back" onClick={() => setTab(sourceOrigin)}><ArrowLeft size={15} aria-hidden/>返回</button>
            <EvidenceDesk trip={trip}/>
          </div>
        )}
      </div>
    )}
    {activity && <DetailDrawer title={activity.item.title} subtitle={`${activity.date} · ${activity.item.start}–${activity.item.end}`} onClose={() => setActivity(null)}>{activity.item.category === 'sight' && <PhotoGallery key={activity.item.location} trip={trip} target={sightMediaTarget(activity.item)} onRefresh={onRefreshMedia}/>} {activity.item.category === 'hotel' && hotelForDate(trip, activity.date, /退房|取.*行李/.test(activity.item.title)) && <PhotoGallery trip={trip} target={hotelMediaTarget(hotelForDate(trip, activity.date, /退房|取.*行李/.test(activity.item.title))!, trip)} onRefresh={onRefreshMedia}/>}<span className={`activity-category ${activity.item.category}`}>{categoryName[activity.item.category]}</span><p>{activity.item.description}</p>{activityTransport && <TransportServiceDetails option={activityTransport} sources={trip.sources} openSource={external}/>}<dl className="drawer-facts"><div><dt>地点</dt><dd>{activity.item.location}</dd></div><div><dt>怎么过去</dt><dd>{activity.item.transport || '步行或打车可达'}</dd></div><div><dt>预计花费</dt><dd>{activity.item.costIncludedAt ? `已含在「${activity.item.costIncludedAt}」中` : money(activity.item.cost)}</dd></div></dl>{saved && onLocalSchedule && <ActivityTimeEditor trip={trip} date={activity.date} activity={activity.item} onReview={async edit => { await onLocalSchedule(edit); setActivity(null); }}/>}<div className="drawer-actions">{activity.item.bookingId && plan.bookings.some(b => b.id === activity.item.bookingId && b.category === 'ticket') && <button className="secondary full" onClick={() => { const id = activity.item.bookingId!; setActivity(null); openBooking(id); }}><Ticket size={15}/>查看门票与预约规则</button>}{!demo && onOpenAdvisor && <button className="primary full" onClick={() => { const title = activity.item.title; const date = activity.date; setActivity(null); onOpenAdvisor(selectedDayIndex, `关于 ${date} 的「${title}」，我想调整为：`); }}><MessageSquare size={15}/>让旅行顾问微调这一项</button>}<button className="secondary full" onClick={() => external(`https://uri.amap.com/search?keyword=${encodeURIComponent(activity.item.location)}&city=${encodeURIComponent(draft.destination)}`)}>在地图中查看<ArrowUpRight size={15}/></button>{activity.item.sourceIds.length > 0 && <button className="text-button" onClick={() => { setActivity(null); setTab('sources'); }}><FileText size={14}/>查看参考网页</button>}</div></DetailDrawer>}
    {panel === 'booklet' && <BookletExportModal
      trip={trip}
      onDownloadHtml={options => onExport('booklet', options)}
      onDownloadMarkdown={() => onExport('markdown')}
      onClose={() => setPanel(null)}
    />}
    {panel === 'adjust' && <DetailDrawer title="深度调整这次旅行" subtitle="保留已有安排，重新查证并优化" onClose={() => setPanel(null)}><p>适合换酒店、改多日日期或补充票务规则；单日轻量改稿推荐使用右上角「旅行顾问」。</p><form className="adjustment-form" onSubmit={event => { event.preventDefault(); if (adjustment.trim()) applyModification(adjustment.trim()); }}><label className="field"><span>想怎样调整</span><textarea aria-label="行程修改要求" rows={5} value={adjustment} maxLength={2000} onChange={event => setAdjustment(event.target.value)} placeholder="例如：保留拙政园，比较两家地铁站附近、可免费取消的酒店……"/></label><button className="primary full" disabled={!adjustment.trim()}><Send size={15}/>继续查询并调整</button></form><div className="drawer-shortcuts"><button onClick={() => applyModification({ operation: 'hotel_evidence', instruction: '补查当前酒店候选指定日期的房型、含税报价与免费取消条件。' })}>补查酒店房型<ChevronRight size={15}/></button><button onClick={() => applyModification({ operation: 'booking_evidence', category: 'ticket', instruction: '阅读景区官方购票页面，核实票种、预约、放票和退改规则，保留原票种、费用与每日安排。' })}>补查门票规则<ChevronRight size={15}/></button><button onClick={() => applyModification('保留必去景点与已订项目，减少不必要的赶路和换乘，让每天安排更轻松。')}>把行程放轻松<ChevronRight size={15}/></button></div></DetailDrawer>}
    {panel === 'checks' && <DetailDrawer title="行前提醒" subtitle={pending.length ? `${pending.length} 项待留意` : '一切顺畅'} onClose={() => setPanel(null)}>
      {!demo && missingVisits.length > 0 && <div className="review-note">
        <strong>还没排进日程 · {missingVisits.join('、')}</strong>
        <p>可先让助手跨天调整，或返回旅行需求修改必去清单。</p>
        <button className="text-button" onClick={() => {
          setAdjustment('请保留已订项目和已排好的必去景点，按往返时间跨天调整，优先让可选景点让位，补上' + missingVisits.join('、') + '。若仍放不下，请说明取舍。');
          setPanel('adjust');
        }}>调整路线 <ChevronRight size={14}/></button>
        <button className="text-button" onClick={onEdit}>修改需求</button>
      </div>}
      {reviewChanges(trip).map((line,i)=><p className="review-note" key={i}>已为路程留出时间 · {line}</p>)}
      {suggestions.map((line,i)=><div className="review-note" key={'advice'+i}>
        <strong>建议 · 尚未改动</strong><p>{line}</p>
        <button className="text-button" onClick={()=>{setAdjustment('请评估以下建议，保留已订项目和必去地点，先确认可行性。'+line);setPanel('adjust');}}>编辑调整要求 <ChevronRight size={14}/></button>
      </div>)}
      {trip.research?.filter(e=>e.tool==='review_admission').slice(-1).map(e=><p className="review-note" key={e.id}>{e.detail} · {e.result}</p>)}
      {pending.length===0&&<p className="compact-notice">当前没有需要额外处理的冲突事项。</p>}
      {!!priority.length&&renderChecks(priority)}
      {!!secondary.length&&(priority.length||suggestions.length||secondary.length>4
        ? <details className="check-info-group"><summary>出发前确认 · {secondary.length} 项</summary>{renderChecks(secondary)}</details>
        : renderChecks(secondary))}
      {import.meta.env.DEV && timeline.systemNotes.length > 0 && <details className="check-info-group"><summary>补充说明 · {timeline.systemNotes.length} 项</summary><div className="check-list">{timeline.systemNotes.map((check, index) => <p key={index} className="info"><CheckCircle2 size={16}/><span>{check.message}</span></p>)}</div></details>}
      <button className="secondary full" onClick={() => { setPanel(null); setTab('sources'); }}>查看参考网页<ArrowRight size={15}/></button>
    </DetailDrawer>}
    {panel === 'compatible' && <DetailDrawer title="导出旧版兼容副本" subtitle="行程数据格式 2" onClose={() => setPanel(null)}>
      <p>适用于支持第 2 版行程数据的拾途。副本携带当前行程、已订标记、预算明细和来源。完整备份可保留新版结构。</p>
      {compatibleWarnings.length > 0 && <details open><summary>查看 {compatibleWarnings.length} 项兼容说明</summary><ul>{compatibleWarnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul></details>}
      <button className="primary full" onClick={() => onExport('compatible')}><Download size={15}/>导出兼容 JSON</button>
    </DetailDrawer>}
    {panel === 'history' && <TripVersionHistory tripId={trip.id} onClose={() => setPanel(null)}/>}
  </div>;
}

export const planTotal = (plan: TravelPlan) => plan.budget.every(item => item.amount === null && budgetKnownAmount(item) === 0) ? '待查' : `${money(estimatedTotal(plan))}${plan.budget.some(item => item.amount === null) ? '（部分待查）' : ''}`;

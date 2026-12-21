import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  BedDouble,
  Check,
  CheckCircle2,
  ChevronRight,
  Edit3,
  ExternalLink,
  LoaderCircle,
  MapPin,
  MessageSquareQuote,
  Plus,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react';
import type { AdjustmentRequest, SavedTrip } from '../core/types';
import { hotelPropertyName, selectedHotel } from '../core/hotels';
import { staySegmentKey, segmentChoice } from '../core/lodging';
import { nightsBetween } from '../core/dates';
import {
  applyUserHotelSelection,
  buildCtripSearchUrl,
  discoverWorkspaceHotels,
  extractHotelDossier,
  fetchAmapHotelRefPrices,
  isPlaceholderHotelName,
  type HotelSearchProgress,
  type UserHotelSelectionInput,
  type WorkspaceHotelItem,
} from '../core/hotel-workspace';
import { hotelOccupancy } from '../core/travel-party';
import { openCtripHotel } from '../platform/bridge';
import DetailDrawer from './DetailDrawer';
import { formatLocalDate, money } from './format';
import PhotoGallery, { HotelPhotoCover, type RefreshMedia } from './PhotoGallery';
import { entityImages, hotelMediaTarget, type MediaTarget } from '../core/media';
import type { LocatePlaces } from './RouteMap';

export function HotelSummary({ trip, onCompare, onToggle }: { trip: SavedTrip; onCompare: () => void; onToggle?: (id: string) => void }) {
  if ((trip.plan.stay.segments?.length || 0) > 1) {
    return (
      <section className="chosen-hotel">
        <div className="chosen-hotel-icon"><BedDouble size={22} /></div>
        <div className="chosen-hotel-main">
          <h2>分段住宿</h2>
          {trip.plan.stay.segments!.map(segment => {
            const choice = segmentChoice(trip.plan, segment);
            return (
              <p key={staySegmentKey(segment)}>
                {segment.city} · {segment.checkIn}—{segment.checkOut} · {choice?.booking.title || '待选择酒店'}
                {choice && onToggle && (
                  <button className="text-button" onClick={() => onToggle(choice.booking.id)}>
                    {trip.bookedIds.includes(choice.booking.id) ? '已预订' : '标记已订'}
                  </button>
                )}
              </p>
            );
          })}
        </div>
        <button className="primary small" onClick={onCompare}>查看住宿<ChevronRight size={15} /></button>
      </section>
    );
  }
  const candidate = selectedHotel(trip);
  const chosenName = candidate && !isPlaceholderHotelName(hotelPropertyName(candidate)) ? hotelPropertyName(candidate) : '';
  return (
    <section className="chosen-hotel">
      <div className="chosen-hotel-icon"><BedDouble size={22} /></div>
      <div className="chosen-hotel-main">
        <h2>{chosenName || trip.plan.stay.area || '住宿待选择'}</h2>
        <p>{candidate && chosenName ? candidate.option.name : '点击查看已发现的候选酒店或手动登记住宿'}</p>
      </div>
      <div className="chosen-hotel-actions">
        <button className="primary small" onClick={onCompare}>管理住宿<ChevronRight size={15} /></button>
      </div>
    </section>
  );
}

type Props = {
  trip: SavedTrip;
  onSelect?: (bookingId: string, optionIndex: number, segmentKey?: string) => void;
  onSaveHotel?: (input: UserHotelSelectionInput) => Promise<void> | void;
  onSearchHotels?: (segmentKey: string | undefined, signal: AbortSignal, onProgress: (progress: HotelSearchProgress) => void) => Promise<void>;
  onVerifyHotel?: (item: WorkspaceHotelItem, segmentKey: string | undefined, signal: AbortSignal) => Promise<void>;
  onToggleBooking?: (bookingId: string) => void;
  onModify?: (instruction: string | AdjustmentRequest) => void;
  onError: (message: string) => void;
  onViewSources?: () => void;
  onRefreshMedia?: RefreshMedia;
  onLocate?: LocatePlaces;
  onReview?: (segmentKey?: string) => Promise<void>;
};

export default function HotelChoices({
  trip,
  onSelect,
  onSaveHotel,
  onSearchHotels,
  onVerifyHotel,
  onToggleBooking,
  onModify,
  onError,
  onRefreshMedia,
}: Props) {
  const segments = trip.plan.stay.segments || [];
  const [stayKey, setStayKey] = useState('');
  const activeStay = segments.find(segment => staySegmentKey(segment) === stayKey) || segments[0];
  const activeKey = activeStay ? staySegmentKey(activeStay) : undefined;
  const nights = Math.max(1, (activeStay ? nightsBetween(activeStay.checkIn, activeStay.checkOut) : 0) || trip.plan.stay.nights || Math.max(1, trip.plan.days.length - 1));
  const rooms = Math.max(1, trip.draft.roomCount ?? Math.ceil(trip.draft.travelers / 2));
  const cap = trip.plan.budgetStrategy?.allocations.find(item => item.category === 'lodging')?.target;

  const rawHotels = useMemo(() => discoverWorkspaceHotels(trip, activeKey), [trip, activeKey]);
  const [amapRefPrices, setAmapRefPrices] = useState<Record<string, number>>({});
  const targetCity = activeStay?.city || trip.draft.destination;
  const targetNightly =
    trip.draft.hotelNightlyBudget ??
    trip.plan.stay.nightlyBudget ??
    (cap != null && nights * rooms > 0 ? Math.round(cap / (nights * rooms)) : null);

  useEffect(() => {
    const missingNames = rawHotels
      .filter(h => h.nightlyPrice == null && amapRefPrices[h.name] == null)
      .slice(0, 8)
      .map(h => h.name);
    if (!missingNames.length || !targetCity.trim() || trip.kind === 'demo') return;
    const controller = new AbortController();
    void fetchAmapHotelRefPrices(targetCity, missingNames, controller.signal).then(found => {
      if (controller.signal.aborted || !Object.keys(found).length) return;
      setAmapRefPrices(prev => ({ ...prev, ...found }));
    });
    return () => controller.abort();
  }, [rawHotels, targetCity, trip.kind]);

  const hotels = useMemo<WorkspaceHotelItem[]>(() => {
    return rawHotels.map(item => {
      if (item.nightlyPrice != null) return item;
      const ref = amapRefPrices[item.name];
      if (ref == null) return item;
      const budgetFit = targetNightly && targetNightly > 0 ? (ref <= targetNightly ? 'fit' : 'over') : undefined;
      return {
        ...item,
        nightlyPrice: ref,
        totalPrice: ref * nights * rooms,
        priceType: 'estimate',
        priceSourceLabel: '高德均价',
        budgetFit,
      };
    });
  }, [rawHotels, amapRefPrices, targetNightly, nights, rooms]);
  const chosenItem = hotels.find(item => item.selected);
  const [comparing, setComparing] = useState(false);
  const candidate = chosenItem?.candidate;
  const decision = candidate && [...(trip.plan.hotelDecisions ?? []), trip.plan.hotelDecision].find(d =>
    d?.selectedKey === candidate.key && (!d?.segmentKey || d.segmentKey === activeKey));
  const manual = candidate && (candidate.booking.id.startsWith('H-user-') || candidate.option.appliesTo?.includes('用户登记')
    || decision?.status === 'user_selected' || (trip.localChange?.bookingId === candidate.booking.id && trip.localChange.optionIndex === candidate.optionIndex));
  const cover = candidate && hotelMediaTarget(candidate, trip);
  const [expanded, setExpanded] = useState(false);
  const [detailHotelId, setDetailHotelId] = useState<string | null>(null);
  const [verifyingHotelId, setVerifyingHotelId] = useState<string | null>(null);
  const [verifyError, setVerifyError] = useState<string>('');
  const [savingId, setSavingId] = useState<string | null>(null);
  const [searchingHotels, setSearchingHotels] = useState(false);
  const [searchStatus, setSearchStatus] = useState<string>('');
  const searchAbortRef = useRef<AbortController | null>(null);
  const verifyAbortRef = useRef<AbortController | null>(null);
  const autoVerifiedIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => () => {
    searchAbortRef.current?.abort();
    verifyAbortRef.current?.abort();
  }, []);

  const activeDetailItem = useMemo(
    () => (detailHotelId ? hotels.find(h => h.id === detailHotelId || (h.ctripId && h.ctripId === detailHotelId)) || null : null),
    [detailHotelId, hotels],
  );
  const activeDossier = useMemo(
    () => (activeDetailItem ? extractHotelDossier(trip, activeDetailItem, activeKey) : null),
    [trip, activeDetailItem, activeKey],
  );

  const runSingleHotelVerify = async (item: WorkspaceHotelItem) => {
    if (!onVerifyHotel || !item.ctripId || verifyingHotelId) return;
    verifyAbortRef.current?.abort();
    const controller = new AbortController();
    verifyAbortRef.current = controller;
    setVerifyingHotelId(item.id);
    setVerifyError('');
    try {
      await onVerifyHotel(item, activeKey, controller.signal);
    } catch (error) {
      if (!controller.signal.aborted && !(error instanceof DOMException && error.name === 'AbortError')) {
        setVerifyError(error instanceof Error ? error.message : '实测该酒店详情失败，可直接点下方打开携程');
      }
    } finally {
      if (verifyAbortRef.current === controller) {
        setVerifyingHotelId(null);
      }
    }
  };

  // Automatically fetch real Ctrip rooms, prices, photos & reviews when opening an unverified hotel's drawer
  useEffect(() => {
    if (!activeDetailItem || !activeDossier || !onVerifyHotel || trip.kind === 'demo') return;
    if (activeDossier.hasReadDetail || !activeDetailItem.ctripId) return;
    const key = `${activeDetailItem.ctripId}:${activeKey || ''}`;
    if (autoVerifiedIdsRef.current.has(key)) return;
    autoVerifiedIdsRef.current.add(key);
    void runSingleHotelVerify(activeDetailItem);
  }, [activeDetailItem, activeDossier, activeKey, onVerifyHotel, trip.kind]);

  const triggerSmartHotelSearch = async () => {
    if (!onSearchHotels || searchingHotels) return;
    searchAbortRef.current?.abort();
    const controller = new AbortController();
    searchAbortRef.current = controller;
    setSearchingHotels(true);
    setSearchStatus('正在按片区与预算召回周边携程酒店…');
    try {
      await onSearchHotels(activeKey, controller.signal, p => {
        if (!controller.signal.aborted) setSearchStatus(p.message);
      });
    } catch (error) {
      if (!controller.signal.aborted && !(error instanceof DOMException && error.name === 'AbortError')) {
        onError(error instanceof Error ? error.message : '搜索酒店失败，请稍后重试');
      }
    } finally {
      if (searchAbortRef.current === controller) {
        setSearchingHotels(false);
        setSearchStatus('');
      }
    }
  };

  // Inline manual hotel form state
  const [formOpen, setFormOpen] = useState(false);
  const [hotelName, setHotelName] = useState('');
  const [roomName, setRoomName] = useState('');
  const [nightlyPrice, setNightlyPrice] = useState('');
  const [markBooked, setMarkBooked] = useState(false);

  const pricedHotels = useMemo(
    () => hotels.filter(item => item.nightlyPrice != null && item.priceType === 'page'),
    [hotels],
  );
  const unpricedLeads = useMemo(
    () => hotels.filter(item => item.nightlyPrice == null || item.priceType !== 'page'),
    [hotels],
  );
  const visibleHotels = expanded ? pricedHotels : pricedHotels.slice(0, 6);
  const canEdit = trip.kind !== 'demo' && Boolean(onSaveHotel || onSelect);

  const openExternalHotel = (url: string) => {
    const address = new URL(url);
    if (address.hostname === 'hotels.ctrip.com') {
      const party = hotelOccupancy(trip.draft);
      address.searchParams.set('adult', String(party.adults));
      address.searchParams.set('crn', String(party.rooms));
    }
    void openCtripHotel(address.toString()).catch(() => onError('无法打开携程页面，请检查默认浏览器。'));
  };

  const openManualForm = (prefill?: WorkspaceHotelItem) => {
    setHotelName(prefill?.name || '');
    setRoomName(prefill?.roomName && prefill.roomName !== '标准大床 / 双床房' ? prefill.roomName : '');
    setNightlyPrice(prefill?.nightlyPrice != null ? String(prefill.nightlyPrice) : '');
    setMarkBooked(prefill?.booked ?? false);
    setFormOpen(true);
  };

  const commitHotel = async (input: UserHotelSelectionInput, trackingId: string) => {
    if (savingId) return;
    setSavingId(trackingId);
    try {
      if (onSaveHotel) {
        await onSaveHotel({ ...input, segmentKey: activeKey });
      } else if (input.bookingId && input.optionIndex != null && onSelect) {
        onSelect(input.bookingId, input.optionIndex, activeKey);
      } else {
        // Fallback validation check in demo mode
        applyUserHotelSelection(trip, { ...input, segmentKey: activeKey });
        onError('示例行程仅供预览，新建或保存自己的旅行后即可选定酒店。');
      }
      setFormOpen(false);
      setComparing(false);
      setDetailHotelId(null);
    } catch (error) {
      onError(error instanceof Error ? error.message : '酒店保存失败，请重试');
    } finally {
      setSavingId(null);
    }
  };

  const pickCandidate = (item: WorkspaceHotelItem) => {
    void commitHotel({
      bookingId: item.candidate?.booking.id,
      optionIndex: item.candidate?.optionIndex,
      name: item.name,
      roomName: item.roomName,
      nightlyPrice: item.nightlyPrice,
      url: item.url,
    }, item.id);
  };

  const submitManualForm = (event: React.FormEvent) => {
    event.preventDefault();
    const trimmed = hotelName.trim();
    if (!trimmed) {
      onError('请填写酒店或民宿名称');
      return;
    }
    const parsedPrice = nightlyPrice.trim() ? Number(nightlyPrice.trim()) : null;
    if (parsedPrice !== null && (!Number.isFinite(parsedPrice) || parsedPrice <= 0)) {
      onError('请输入有效的每晚单价');
      return;
    }
    void commitHotel({
      bookingId: chosenItem?.candidate?.booking.id,
      optionIndex: chosenItem?.candidate?.optionIndex,
      name: trimmed,
      roomName: roomName.trim() || undefined,
      nightlyPrice: parsedPrice,
      url: chosenItem?.name === trimmed ? chosenItem.url : undefined,
      markBooked,
    }, 'manual');
  };

  const ctripAreaSearchUrl = buildCtripSearchUrl(
    `${activeStay?.city || trip.draft.destination} ${trip.plan.stay.area || ''}`.trim(),
    activeStay?.checkIn || trip.draft.startDate,
    activeStay?.checkOut || trip.draft.endDate,
  );

  return (
    <section className="med-stay-studio" aria-label="住宿方案">
      {segments.length > 1 && (
        <div className="med-stay-segments" role="group" aria-label="切换住宿段">
          {segments.map(seg => {
            const key = staySegmentKey(seg);
            return (
              <button
                key={key}
                type="button"
                className={key === activeKey ? 'active' : ''}
                onClick={() => { setStayKey(key); setComparing(false); setExpanded(false); setFormOpen(false); }}
              >
                {seg.city} · {seg.checkIn.slice(5).replace('-', '/')} – {seg.checkOut.slice(5).replace('-', '/')}
              </button>
            );
          })}
        </div>
      )}

      {/* Current Stay / Area Summary Card */}
      <div className={`med-stay-current ${chosenItem ? 'has-hotel' : ''}`}>
        <div className="med-stay-current-top">
          <div className="med-stay-meta">
            <span>{activeStay ? `${activeStay.city} · ${formatLocalDate(activeStay.checkIn, false)} – ${formatLocalDate(activeStay.checkOut, false)}` : trip.draft.destination}</span>
            <span>{nights} 晚 · {rooms} 间</span>
            {cap != null && <span>住宿预算参考 {money(cap)}</span>}
          </div>
          {canEdit && (
            <button type="button" className="text-button" onClick={() => formOpen ? setFormOpen(false) : openManualForm(chosenItem)}>
              {formOpen ? '收起' : chosenItem ? <><Edit3 size={13} aria-hidden />修改 / 改价</> : <><Plus size={14} aria-hidden />登记我的酒店</>}
            </button>
          )}
        </div>

        {chosenItem ? (
          <div className="med-stay-chosen-body">
            {cover && entityImages(trip, cover).some(image => image.kind === 'photo') &&
              <HotelPhotoCover trip={trip} target={cover} onOpen={() => setDetailHotelId(chosenItem.id)}/>}
            <div className="med-stay-chosen-info">
              <div className="med-stay-badge-row">
                <span className={`med-stay-status ${chosenItem.booked ? 'is-booked' : ''}`}>
                  {chosenItem.booked ? '已预订' : manual ? '已选酒店' : decision?.status === 'insufficient' || decision?.status === 'stale' ? '候选入住' : '推荐入住'}
                </span>
                {chosenItem.areaMatched && <span className="med-hotel-tag is-area">位于推荐片区</span>}
              </div>
              <h3>{chosenItem.name}</h3>
              <p className="med-stay-room-line">
                {chosenItem.roomName}
                {chosenItem.priceSourceLabel && ' · ' + chosenItem.priceSourceLabel}
                {chosenItem.nightlyPrice != null
                  ? ` · ${money(chosenItem.nightlyPrice)} / 间 / 晚（共 ${money(chosenItem.totalPrice ?? chosenItem.nightlyPrice * nights * rooms)}）`
                  : ' · 价格待补'}
              </p>
            </div>
            <div className="med-stay-chosen-actions">
              <button type="button" className="text-button" onClick={() => setDetailHotelId(chosenItem.id)}>查看房型与详情</button>
              {chosenItem.candidate && onToggleBooking && (
                <button
                  type="button"
                  className={chosenItem.booked ? 'secondary small' : 'primary small'}
                  onClick={() => onToggleBooking(chosenItem.candidate!.booking.id)}
                >
                  {chosenItem.booked ? <><CheckCircle2 size={14} aria-hidden />已标记预订</> : <><Check size={14} aria-hidden />标记已订</>}
                </button>
              )}
              <button type="button" className="secondary small" onClick={() => openExternalHotel(chosenItem.url)}>
                携程查实价 <ArrowUpRight size={13} aria-hidden />
              </button>
            </div>
          </div>
        ) : (
          <div className="med-stay-area-body">
            <h3>
              <MapPin size={16} aria-hidden />
              推荐落脚：{trip.plan.stay.area || `${activeStay?.city || trip.draft.destination}核心城区`}
            </h3>
            {trip.plan.stay.reason && <p>{trip.plan.stay.reason}</p>}
            <div className="med-stay-area-actions">
              {canEdit && (
                <button type="button" className="primary small" onClick={() => openManualForm()}>
                  <Plus size={14} aria-hidden />登记已选酒店
                </button>
              )}
              <button type="button" className="secondary small" onClick={() => openExternalHotel(ctripAreaSearchUrl)}>
                在携程搜该片区 <ExternalLink size={13} aria-hidden />
              </button>
            </div>
          </div>
        )}

        {/* Inline Manual Hotel Form */}
        {formOpen && (
          <form className="med-stay-form" onSubmit={submitManualForm}>
            <div className="med-stay-form-grid">
              <label>
                <span>酒店 / 民宿名称</span>
                <input
                  type="text"
                  value={hotelName}
                  onChange={e => setHotelName(e.target.value)}
                  placeholder="例如：及远居精品民宿（平江路店）"
                  required
                />
              </label>
              <label>
                <span>房型（选填）</span>
                <input
                  type="text"
                  value={roomName}
                  onChange={e => setRoomName(e.target.value)}
                  placeholder="例如：庭院大床房 · 含双早"
                />
              </label>
              <label>
                <span>每晚单价 ¥（选填）</span>
                <input
                  type="number"
                  min={1}
                  step={1}
                  value={nightlyPrice}
                  onChange={e => setNightlyPrice(e.target.value)}
                  placeholder="自动同步预算"
                />
              </label>
            </div>
            <div className="med-stay-form-foot">
              <label className="med-stay-check">
                <input type="checkbox" checked={markBooked} onChange={e => setMarkBooked(e.target.checked)} />
                <span>已完成预订</span>
              </label>
              <div className="med-stay-form-btns">
                <button type="button" className="secondary small" onClick={() => setFormOpen(false)}>取消</button>
                <button type="submit" className="primary small" disabled={savingId !== null}>
                  {savingId === 'manual' ? '保存中…' : '保存住宿'}
                </button>
              </div>
            </div>
          </form>
        )}
      </div>

      {!chosenItem && !comparing && pricedHotels[0] && (
        <div className="journey-row">
          <div><h3>{pricedHotels[0].name}</h3><p>首个有报价的候选 · {money(pricedHotels[0].nightlyPrice)} / 晚</p></div>
          <button className="text-button" onClick={() => setDetailHotelId(pricedHotels[0].id)}>查看详情</button>
        </div>
      )}
      <button className="secondary journey-compare" aria-expanded={comparing}
        onClick={() => setComparing(value => !value)}>{comparing ? '收起酒店比较' : chosenItem ? '更换酒店' : '查找与比较酒店'}</button>
      {comparing && <>
      <div className="med-hotel-section-head">
        <h3>
          {pricedHotels.length > 0
            ? `有报价的酒店（${pricedHotels.length} 家）`
            : unpricedLeads.length ? '周边住宿候选' : '寻找合适的住宿'}
        </h3>
        {trip.kind !== 'demo' && (onSearchHotels || onModify) && (
          <button
            type="button"
            className="text-button"
            disabled={searchingHotels}
            onClick={() => {
              if (onSearchHotels) {
                void triggerSmartHotelSearch();
              } else if (onModify) {
                onModify({
                  title: '重新搜并精选周边酒店',
                  instruction: `围绕推荐片区「${trip.plan.stay.area || activeStay?.city || trip.draft.destination}」，补充查询 5 家符合当前预算的携程具体酒店，核对目标日期房型、参考价格、位置与取消政策。`,
                  operation: 'itinerary',
                });
              }
            }}
          >
            {searchingHotels ? <LoaderCircle size={13} className="spin" aria-hidden /> : <RefreshCw size={13} aria-hidden />}
            {searchingHotels
              ? '正在查价…'
              : pricedHotels.length < 5
                ? '补充更多酒店'
                : '重新查价'}
          </button>
        )}
      </div>

      {searchingHotels && searchStatus && (
        <div className="med-hotel-search-banner" role="status" aria-live="polite">
          <LoaderCircle size={14} className="spin" aria-hidden />
          <span>{searchStatus}</span>
          <button
            type="button"
            className="text-button"
            onClick={() => {
              searchAbortRef.current?.abort();
              setSearchingHotels(false);
              setSearchStatus('');
            }}
          >
            <X size={13} aria-hidden /> 停止
          </button>
        </div>
      )}

      {visibleHotels.length > 0 ? (
        <>
          <div className="med-hotel-grid">
            {visibleHotels.map(item => (
              <article className={`med-hotel-card ${item.selected ? 'is-selected' : ''}`} key={item.id}>
                <div className="med-hotel-card-top">
                  <div className="med-hotel-tags">
                    {item.areaMatched && <span className="med-hotel-tag is-area">近推荐片区</span>}
                    {item.budgetFit === 'fit' && <span className="med-hotel-tag is-budget-fit">贴合预算</span>}
                    {item.budgetFit === 'over' && <span className="med-hotel-tag is-budget-over">每晚超预算 {money(Math.max(0, (item.nightlyPrice ?? 0) - (targetNightly ?? 0)))}</span>}
                    {item.rating && <span className="med-hotel-tag is-rating">{item.rating}</span>}
                    {item.yearTag && <span className="med-hotel-tag">{item.yearTag}</span>}
                    {item.freeCancel && <span className="med-hotel-tag">免费取消</span>}
                    {item.breakfast && <span className="med-hotel-tag">含早餐</span>}
                  </div>
                  <span className="med-hotel-price">
                    {item.nightlyPrice != null ? (
                      <>
                        {item.priceType === 'page' ? `${money(item.nightlyPrice)} / 晚` : `参考约 ${money(item.nightlyPrice)} / 晚`}
                        {item.totalPrice != null && <small className="med-hotel-price-sub">{nights} 晚{rooms} 间约 {money(item.totalPrice)}</small>}
                        {item.priceSourceLabel && <small className="med-hotel-price-sub">{item.priceSourceLabel}</small>}
                      </>
                    ) : (
                      <button
                        type="button"
                        className="med-hotel-price-probe"
                        onClick={() => {
                          setVerifyError('');
                          setDetailHotelId(item.ctripId || item.id);
                        }}
                      >
                        点详情查实价
                      </button>
                    )}
                  </span>
                </div>

                <h4
                  className="med-hotel-title-link"
                  role="button"
                  tabIndex={0}
                  onClick={() => {
                    setVerifyError('');
                    setDetailHotelId(item.ctripId || item.id);
                  }}
                  onKeyDown={e => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setVerifyError('');
                      setDetailHotelId(item.ctripId || item.id);
                    }
                  }}
                >
                  {item.name}
                </h4>
                <p className="med-hotel-desc">
                  {item.snippet ? `“${item.snippet}”` : item.roomName}
                  {item.areaHint ? ` · ${item.areaHint}` : ''}
                </p>

                <div className="med-hotel-actions">
                  {item.selected ? (
                    <span className="med-hotel-picked"><CheckCircle2 size={14} aria-hidden />当前已选</span>
                  ) : (
                    <button
                      type="button"
                      className="primary small"
                      disabled={savingId !== null}
                      onClick={() => pickCandidate(item)}
                    >
                      {savingId === item.id ? '保存中…' : '选定这家'}
                    </button>
                  )}
                  <button type="button" className="secondary small" onClick={() => openExternalHotel(item.url)}>
                    携程看实价 <ArrowUpRight size={13} aria-hidden />
                  </button>
                  <button
                    type="button"
                    className="text-button"
                    onClick={() => {
                      setVerifyError('');
                      setDetailHotelId(item.ctripId || item.id);
                    }}
                  >
                    详情 <ChevronRight size={13} aria-hidden />
                  </button>
                </div>
              </article>
            ))}
          </div>
          {pricedHotels.length > 6 && (
            <button type="button" className="secondary small med-hotel-more" onClick={() => setExpanded(v => !v)}>
              {expanded ? '收起部分候选' : `展开其余 ${pricedHotels.length - 6} 家有报价的酒店`}
            </button>
          )}
        </>
      ) : unpricedLeads.length ? null : (
        <div className="med-hotel-empty">
          <BedDouble size={26} aria-hidden />
          <p>暂未找到酒店，可按片区与预算一键查找。</p>
          {trip.kind !== 'demo' && onSearchHotels && (
            <button
              type="button"
              className="primary small"
              disabled={searchingHotels}
              onClick={() => void triggerSmartHotelSearch()}
            >
              {searchingHotels ? <LoaderCircle size={14} className="spin" aria-hidden /> : <Sparkles size={14} aria-hidden />}
              {searchingHotels ? '正在核价精选…' : '自动核价并精选周边酒店'}
            </button>
          )}
        </div>
      )}

      {unpricedLeads.length > 0 && (
        <details className="med-hotel-unpriced-fold" open={pricedHotels.length === 0}>
          <summary>
            {unpricedLeads.length} 家更多备选酒店
          </summary>
          <ul className="med-hotel-lead-list">
            {unpricedLeads.map(item => (
              <li key={item.id}>
                <div className="med-hotel-lead-info">
                  <strong>{item.name}</strong>
                  <span>
                    {[item.nightlyPrice != null ? '参考约 ' + money(item.nightlyPrice) + ' / 晚' : '', item.areaMatched ? '近推荐片区' : '', item.rating, item.yearTag, item.freeCancel ? '免费取消' : ''].filter(Boolean).join(' · ') || '携程线索'}
                  </span>
                </div>
                <div className="med-hotel-lead-actions">
                  <button
                    type="button"
                    className="text-button"
                    onClick={() => {
                      setVerifyError('');
                      setDetailHotelId(item.ctripId || item.id);
                    }}
                  >
                    查看详情与房价 <ChevronRight size={13} aria-hidden />
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </details>
      )}

      </>}
      {activeDetailItem && activeDossier && (() => {
        const mediaTarget: MediaTarget = activeDetailItem.candidate
          ? hotelMediaTarget(activeDetailItem.candidate, trip)
          : {
              key: `hotel:${activeDetailItem.ctripId || activeDetailItem.id}`,
              kind: 'hotel',
              title: activeDetailItem.name,
              url: activeDetailItem.url,
              sourceIds: activeDossier.sourceIds,
            };
        const isVerifying = verifyingHotelId === activeDetailItem.id;
        const stayWindowLabel = activeStay
          ? `${formatLocalDate(activeStay.checkIn, false)} – ${formatLocalDate(activeStay.checkOut, false)}`
          : `${trip.draft.startDate} – ${trip.draft.endDate}`;

        return (
          <DetailDrawer
            title={activeDetailItem.name}
            subtitle={[activeDetailItem.rating, activeDetailItem.yearTag, activeDetailItem.areaMatched ? '位于推荐片区' : ''].filter(Boolean).join(' · ') || '酒店图文详情与真实点评'}
            onClose={() => {
              verifyAbortRef.current?.abort();
              setVerifyingHotelId(null);
              setDetailHotelId(null);
            }}
          >
            {/* 1. Photo Gallery */}
            <PhotoGallery
              key={mediaTarget.key}
              trip={trip}
              target={mediaTarget}
              onRefresh={onRefreshMedia}
            />

            {/* 2. Live Verification Bar */}
            <div className="hotel-dossier-bar">
              <div className="hotel-dossier-date">
                {activeDossier.dateContext?.matched ? (
                  <span className="hotel-dossier-verified">
                    <ShieldCheck size={14} aria-hidden />
                    {activeDossier.dateContext.checkIn.slice(5)} – {activeDossier.dateContext.checkOut.slice(5)} 携程报价 · {new Date(activeDossier.dateContext.queriedAt).toLocaleTimeString('zh-CN', {hour:'2-digit', minute:'2-digit'})}
                  </span>
                ) : activeDossier.hasReadDetail ? (
                  <span className="hotel-dossier-hint">
                    携程详情参考 · 入住 {stayWindowLabel}
                  </span>
                ) : (
                  <span className="hotel-dossier-hint">
                    点右侧实时读取 {stayWindowLabel} 房型与点评
                  </span>
                )}
              </div>
              {onVerifyHotel && activeDetailItem.ctripId && trip.kind !== 'demo' && (
                <button
                  type="button"
                  className="secondary small"
                  disabled={isVerifying}
                  onClick={() => void runSingleHotelVerify(activeDetailItem)}
                >
                  {isVerifying ? <LoaderCircle size={13} className="spin" aria-hidden /> : <Sparkles size={13} aria-hidden />}
                  {isVerifying ? '正在携程实测…' : activeDossier.hasReadDetail ? '刷新当日实价' : '实测房型与实价'}
                </button>
              )}
            </div>

            {verifyError && (
              <p className="hotel-dossier-error">
                <AlertTriangle size={13} aria-hidden /> {verifyError}
              </p>
            )}

            {/* 3. Bookable Rooms & Real Prices */}
            <section className="hotel-dossier-section">
              <h4 className="hotel-dossier-heading">
                <BedDouble size={14} aria-hidden /> {activeDossier.dateContext?.matched ? '房型与每晚报价' : '房型与每晚参考价'}
              </h4>
              {activeDossier.rooms.length > 0 ? (
                <ul className="hotel-room-list">
                  {activeDossier.rooms.map((room, idx) => (
                    <li key={`${room.name}-${idx}`} className="hotel-room-row">
                      <div className="hotel-room-info">
                        <strong>{room.name}</strong>
                        {room.bedInfo && <span className="hotel-room-meta">{room.bedInfo}</span>}
                        <div className="hotel-room-badges">
                          {room.breakfast && <span>{room.breakfast}</span>}
                          {room.cancellation ? <span>{room.cancellation}</span> : room.freeCancel && <span>免费取消</span>}
                          {room.stockHint && <em className="is-stock">{room.stockHint}</em>}
                        </div>
                      </div>
                      <div className="hotel-room-price-col">
                        <div className="hotel-room-price">
                          {room.originalPrice && <s>{money(room.originalPrice)}</s>}
                          <strong>{money(room.price)}</strong>
                          <small>/晚 · {nights} 晚{rooms} 间约 {money(room.price * nights * rooms)}</small>
                        </div>
                        {canEdit && (
                          <button
                            type="button"
                            className="primary small"
                            disabled={savingId !== null}
                            onClick={() => {
                              setDetailHotelId(null);
                              void commitHotel({
                                bookingId: activeDetailItem.candidate?.booking.id,
                                optionIndex: activeDetailItem.candidate?.optionIndex,
                                name: activeDetailItem.name,
                                roomName: room.name,
                                nightlyPrice: room.price,
                                url: activeDetailItem.url,
                              }, `${activeDetailItem.id}:${room.name}`);
                            }}
                          >
                            选此房型
                          </button>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="hotel-dossier-muted">
                  {isVerifying
                    ? '正在从携程读取具体房型列表与实时折后价…'
                    : activeDetailItem.nightlyPrice != null
                      ? `参考均价约 ${money(activeDetailItem.nightlyPrice)} / 晚（${activeDetailItem.priceSourceLabel || '参考'}），点击上方「实测房型与实价」可拉取全部具体房型。`
                      : '暂未读取到具体房型列表，可点击上方「实测房型与实价」或直接去携程查看。'}
                </p>
              )}
            </section>

            {/* 4. Practical Facts & Facilities */}
            <section className="hotel-dossier-section">
              <h4 className="hotel-dossier-heading">
                <MapPin size={14} aria-hidden /> 位置、政策与设施
              </h4>
              <dl className="drawer-facts">
                {activeDossier.address && <div><dt>酒店地址</dt><dd>{activeDossier.address}</dd></div>}
                <div><dt>退改政策</dt><dd>{activeDossier.cancellation || '详见携程房型页'}</dd></div>
                {activeDossier.checkInOut && <div><dt>入离时间</dt><dd>{activeDossier.checkInOut}</dd></div>}
              </dl>
              {activeDossier.facilities.length > 0 && (
                <div className="hotel-facility-tags">
                  {activeDossier.facilities.map(f => <span key={f}>{f}</span>)}
                </div>
              )}
            </section>

            {/* 5. Candid Cautions & Real Guest Reviews */}
            {(activeDossier.cautions.length > 0 || activeDossier.reviewTags.length > 0 || activeDossier.guestReviews.length > 0) && (
              <section className="hotel-dossier-section">
                <h4 className="hotel-dossier-heading">
                  <MessageSquareQuote size={14} aria-hidden /> 真实住客口碑与注意项
                </h4>

                {activeDossier.reviewTags.length > 0 && (
                  <div className="hotel-review-tags">
                    {activeDossier.reviewTags.map(tag => (
                      <span key={tag.label} className={`hotel-review-tag is-${tag.tone}`}>
                        {tag.label}{tag.count != null ? ` ${tag.count}` : ''}
                      </span>
                    ))}
                  </div>
                )}

                {activeDossier.cautions.length > 0 && (
                  <div className="hotel-caution-box">
                    <strong><AlertTriangle size={13} aria-hidden /> 真实注意项</strong>
                    <ul>
                      {activeDossier.cautions.map((tip, idx) => <li key={idx}>{tip}</li>)}
                    </ul>
                  </div>
                )}

                {activeDossier.guestReviews.length > 0 && (
                  <ul className="hotel-guest-reviews">
                    {activeDossier.guestReviews.map((rev, idx) => (
                      <li key={idx}>“{rev}”</li>
                    ))}
                  </ul>
                )}
              </section>
            )}

            {/* 6. Footer Actions */}
            <div className="drawer-actions">
              {canEdit && (
                <button
                  type="button"
                  className="primary full"
                  disabled={savingId !== null}
                  onClick={() => {
                    setDetailHotelId(null);
                    pickCandidate(activeDetailItem);
                  }}
                >
                  {activeDetailItem.selected ? '当前已选这家' : `选定「${activeDetailItem.name}」`}
                </button>
              )}
              <button
                type="button"
                className="secondary full"
                onClick={() => openExternalHotel(activeDetailItem.url)}
              >
                打开携程查看全部房型与预订 <ArrowUpRight size={15} aria-hidden />
              </button>
              {canEdit && (
                <button
                  type="button"
                  className="text-button"
                  onClick={() => {
                    setDetailHotelId(null);
                    openManualForm(activeDetailItem);
                  }}
                >
                  <Edit3 size={13} aria-hidden /> 手动填写房型或折后实价
                </button>
              )}
            </div>
          </DetailDrawer>
        );
      })()}
    </section>
  );
}

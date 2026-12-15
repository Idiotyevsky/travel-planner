import { useEffect, useState } from 'react';
import { ArrowUpRight, ChevronLeft, ChevronRight, Image, LoaderCircle, Map, Maximize2, Minus, Plus, RefreshCw } from 'lucide-react';
import type { SavedTrip } from '../core/types';
import { cachedReferencePhoto, entityGuideLinks, entityImages, loadReferencePhoto, type MediaTarget, type ReferencePhoto } from '../core/media';
import { openExternal } from '../platform/bridge';
import DetailDrawer from './DetailDrawer';

export type RefreshMedia = (target: MediaTarget) => Promise<void>;
export function ReferenceImage({ photo, contain = false, online = false }: { photo: ReferencePhoto; contain?: boolean; online?: boolean }) {
  const [data, setData] = useState(''), [failed, setFailed] = useState(false), [loading, setLoading] = useState(false);
  useEffect(() => {
    const request = online ? loadReferencePhoto(photo) : cachedReferencePhoto(photo);
    let active = true;
    setData(''); setFailed(false); setLoading(!!request);
    void request.then(value => { if (active) setData(value || ''); })
      .catch(() => { if (active) setFailed(true); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [online, photo.url, photo.sourceUrl, photo.queriedAt]);
  return <div className={`reference-image ${contain ? 'contain' : ''}`}>
    {data && !failed ? <img src={data} alt={photo.caption || '来源网页参考图片'} onError={() => setFailed(true)}/> : <span className="reference-image-state">
      {loading ? <LoaderCircle size={22} className="spin"/> : <Image size={25}/>}
      <small>{failed ? '图片暂时无法读取，可查看来源' : loading ? '读取参考图片' : '图片尚未保存到本机'}</small>
    </span>}
  </div>;
}
export function HotelPhotoCover({ trip, target, onOpen, onRefresh }: { trip: SavedTrip; target: MediaTarget; onOpen: () => void; onRefresh?: RefreshMedia }) {
  const images = entityImages(trip, target).filter(image => image.kind === 'photo'), [busy, setBusy] = useState(false);
  return <div className="hotel-photo-cover">
    {images.length ? <button className="hotel-cover-button" aria-label={`查看${target.title}的参考照片`} onClick={onOpen}><ReferenceImage photo={images[0]}/><span className="hotel-photo-count"><Image size={13}/>{images.length} 张参考照片</span><span className="hotel-photo-scope">{images[0].scope === 'room' ? '来源注明的房型照片' : '酒店环境参考'}</span></button> : <div className="hotel-photo-empty"><Image size={27}/><span>尚无可确认的实景照片</span>{onRefresh && <button className="text-button" disabled={busy} onClick={async () => { setBusy(true); try { await onRefresh(target); } finally { setBusy(false); } }}>{busy ? <LoaderCircle size={13} className="spin"/> : <RefreshCw size={13}/>}从携程补查照片</button>}</div>}
  </div>;
}
export default function PhotoGallery({ trip, target, onRefresh }: { trip: SavedTrip; target: MediaTarget; onRefresh?: RefreshMedia }) {
  const images = entityImages(trip, target), photos = images.filter(image => image.kind === 'photo'), maps = images.filter(image => image.kind === 'map');
  const [kind, setKind] = useState<'photo' | 'map'>(photos.length ? 'photo' : maps.length ? 'map' : 'photo');
  const [index, setIndex] = useState(0), [zoom, setZoom] = useState(1), [viewer, setViewer] = useState(false), [busy, setBusy] = useState(false);
  const items = kind === 'map' ? maps : photos, active = items[Math.min(index, Math.max(0, items.length - 1))];
  const refresh = async () => { if (!onRefresh) return; setBusy(true); try { await onRefresh(target); } finally { setBusy(false); } };
  const source = (image: ReferencePhoto) => openExternal(image.sourceUrl).catch(() => {});
  return <section className="photo-gallery" aria-label={`${target.title}参考图片`}>
    <div className="gallery-tabs" role="group" aria-label="参考图片类型"><button aria-pressed={kind === 'photo'} onClick={() => { setKind('photo'); setIndex(0); }}><Image size={14}/>照片{photos.length ? ` ${photos.length}` : ''}</button><button aria-pressed={kind === 'map'} onClick={() => { setKind('map'); setIndex(0); }}><Map size={14}/>导览与示意图{maps.length ? ` ${maps.length}` : ''}</button></div>
    {active ? <><button className={`gallery-hero ${kind === 'map' ? 'guide' : ''}`} onClick={() => { setZoom(1); setViewer(true); }} aria-label={`放大查看${active.caption}`}><ReferenceImage key={`${active.url}-${active.queriedAt}`} photo={active} contain={kind === 'map'} online={viewer}/><span><Maximize2 size={14}/>加载并放大</span></button>
      {items.length > 1 && <div className="gallery-thumbnails" aria-label="选择参考图片">{items.map((image, offset) => <button className={offset === Math.min(index, items.length - 1) ? 'selected' : ''} aria-label={`查看第 ${offset + 1} 张${kind === 'map' ? '导览图' : '照片'}`} onClick={() => setIndex(offset)} key={image.reference}><ReferenceImage photo={image} contain={kind === 'map'}/></button>)}</div>}
      <p className="gallery-caption">{active.caption}</p><div className="gallery-source"><span>{active.scope === 'property' ? '酒店环境参考，未确认对应当前房型' : active.scope === 'room' ? '网页图片说明与当前房型名称匹配' : kind === 'map' ? '来源网页导览图，开放区域以现场为准' : '景点网页参考照片'}</span><button className="text-button" onClick={() => source(active)}>查看来源<ArrowUpRight size={12}/></button></div><small className="gallery-date">网页读取于 {new Date(active.queriedAt).toLocaleDateString('zh-CN')}，图片拍摄时间以来源说明为准</small>
    </> : <div className="gallery-empty"><Image size={28}/><strong>{kind === 'map' ? '尚未取得对应的导览图' : '尚未取得可确认的照片'}</strong><p>{kind === 'map' ? '可以补查景点详情及官方导览页面。' : target.kind === 'hotel' ? '从这家酒店的携程详情页补查环境和房型图片。' : '从相关景点详情页补查实景照片。'}</p></div>}
    {trip.mediaLookups?.[target.key] && <p className="gallery-lookup-message">{trip.mediaLookups[target.key].message}</p>}
    {kind === 'map' && entityGuideLinks(trip, target).map(link => <button className="text-button gallery-guide-link" key={link.url} onClick={() => openExternal(link.url).catch(() => {})}><Map size={14}/>{link.title}<ArrowUpRight size={12}/></button>)}
    {onRefresh && <button className="text-button gallery-refresh" disabled={busy} onClick={refresh}>{busy ? <LoaderCircle size={14} className="spin"/> : <RefreshCw size={14}/>} {busy ? '正在读取图片与来源…' : target.kind === 'hotel' ? '补查携程参考图片' : '补查照片与导览图'}</button>}
    {viewer && active && <DetailDrawer className="image-viewer" title={target.title} subtitle={kind === 'map' ? '来源网页导览图' : '来源网页参考照片'} onClose={() => setViewer(false)}><div className="image-viewer-toolbar"><button className="secondary small" disabled={index === 0} onClick={() => { setIndex(Math.max(0, index - 1)); setZoom(1); }} aria-label="上一张图片"><ChevronLeft size={16}/></button><span>{Math.min(index + 1, items.length)} / {items.length}</span><button className="secondary small" disabled={index >= items.length - 1} onClick={() => { setIndex(Math.min(items.length - 1, index + 1)); setZoom(1); }} aria-label="下一张图片"><ChevronRight size={16}/></button><div/><button className="secondary small" aria-label="缩小图片" disabled={zoom <= 1} onClick={() => setZoom(Math.max(1, zoom - .5))}><Minus size={15}/></button><span>{Math.round(zoom * 100)}%</span><button className="secondary small" aria-label="放大图片" disabled={zoom >= 4} onClick={() => setZoom(Math.min(4, zoom + .5))}><Plus size={15}/></button></div><div className="image-viewer-scroll"><div style={{ width: `${zoom * 100}%`, minHeight: `${Math.round(420 * zoom)}px` }}><ReferenceImage photo={active} contain online/></div></div><p>{active.caption}</p><button className="text-button" onClick={() => source(active)}>打开图片来源页面<ArrowUpRight size={14}/></button></DetailDrawer>}
  </section>;
}

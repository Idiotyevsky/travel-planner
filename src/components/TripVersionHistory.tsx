import { useEffect, useState } from 'react';
import { loadTripSpecVersion, loadTripVersion, loadTripVersions, type TripVersionSummary } from '../platform/bridge';
import { savedTripSchema } from '../core/storage';
import { routeLabel } from '../core/trip-route';
import type { TripSpecVersion } from '../core/trip-project';
import { budgetKnownAmount, tripSchemaVersion, type SavedTrip } from '../core/types';
import DetailDrawer from './DetailDrawer';
import { money } from './format';

const kindLabel = { legacy_snapshot: '升级前存档', initial: '首次保存', revision: '保存记录' };
function versionDate(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? value : date.toLocaleString('zh-CN', { dateStyle: 'medium', timeStyle: 'short' });
}

export default function TripVersionHistory({ tripId, onClose, onExport }: { tripId: string; onClose: () => void; onExport?: (trip: SavedTrip) => Promise<void> }) {
  const [versions, setVersions] = useState<TripVersionSummary[]>();
  const [revision, setRevision] = useState<number>();
  const [detail, setDetail] = useState<{ tripId: string; revision: number; snapshot?: SavedTrip; error?: string }>();
  const [listError, setListError] = useState('');
  const [exporting, setExporting] = useState(false);
  const [requirement, setRequirement] = useState<{ tripId: string; version: number; snapshot?: TripSpecVersion; error?: string }>();
  const specVersion = versions?.find(version => version.revision === revision)?.specVersion;
  const linked = requirement?.tripId === tripId && requirement.version === specVersion ? requirement : undefined;
  const visibleDetail = detail?.tripId === tripId && detail.revision === revision ? detail : undefined;
  const snapshot = visibleDetail?.snapshot;

  useEffect(() => {
    let active = true;
    setVersions(undefined);
    setRevision(undefined);
    setListError('');
    loadTripVersions(tripId).then(values => {
      if (!active) return;
      setVersions(values);
      setRevision(values.find(value => value.readable)?.revision);
    }).catch(error => { if (active) setListError(error.message || '版本记录暂时无法读取。'); });
    return () => { active = false; };
  }, [tripId]);

  useEffect(() => {
    if (revision === undefined) return;
    let active = true;
    loadTripVersion(tripId, revision).then(value => {
      if (!active) return;
      const result = savedTripSchema.safeParse(value);
      if (!result.success || result.data.id !== tripId) throw new Error('现有阅读器无法打开这一版，原始版本仍保存在本机。');
      setDetail({ tripId, revision, snapshot: result.data });
    }).catch(error => { if (active) setDetail({ tripId, revision, error: error.message || '这个版本暂时无法读取。' }); });
    return () => { active = false; };
  }, [tripId, revision]);

  useEffect(() => {
    if (specVersion == null) return;
    let active = true;
    loadTripSpecVersion(tripId, specVersion).then(value => {
      if (!active) return;
      if (!value || value.tripId !== tripId || value.version !== specVersion) throw new Error('这份存档关联的需求暂时无法读取。');
      setRequirement({ tripId, version: specVersion, snapshot: value });
    }).catch(error => { if (active) setRequirement({ tripId, version: specVersion, error: error.message || '这份存档关联的需求暂时无法读取。' }); });
    return () => { active = false; };
  }, [tripId, specVersion]);

  return <DetailDrawer title="行程版本记录" subtitle="本机存档 · 只读" onClose={onClose}>
    {listError ? <p role="alert">{listError}</p> : !versions ? <p role="status">正在读取版本记录</p> : !versions.length ? <p>暂无可查阅的版本。</p> : <>
      <label className="field"><span>选择保存版本</span><select value={revision ?? ''} onChange={event => setRevision(Number(event.target.value))}>
        {revision === undefined && <option value="" disabled>没有可读取的版本</option>}
        {versions.map(version => <option key={version.revision} value={version.revision} disabled={!version.readable}>
          第 {version.revision} 版 · {kindLabel[version.kind]} · {versionDate(version.updatedAt)}{version.specVersion == null ? '' : ` · 需求第 ${version.specVersion} 版`}{version.readable ? '' : ' · 格式待核对'}
        </option>)}
      </select></label>
      {visibleDetail?.error ? <p role="alert">{visibleDetail.error}</p> : snapshot ? <section className="drawer-section">
        <h3>{snapshot.plan.title}</h3><p>{snapshot.draft.startDate} 至 {snapshot.draft.endDate} · {snapshot.draft.travelers} 人</p>
        <p>此版本记录了 {snapshot.plan.days.length} 天安排，{snapshot.bookedIds.length} 项预订，{snapshot.sources.length} 份资料。</p>
        {specVersion != null && <>
          <h3>关联需求第 {specVersion} 版</h3>
          {linked?.error ? <p role="alert">{linked.error}</p> : linked?.snapshot ? <dl className="drawer-facts">
            <div><dt>路线</dt><dd>{routeLabel(linked.snapshot.draft)}</dd></div>
            <div><dt>日期</dt><dd>{linked.snapshot.draft.startDate} 至 {linked.snapshot.draft.endDate}</dd></div>
            <div><dt>人数</dt><dd>{linked.snapshot.draft.travelers} 人</dd></div>
          </dl> : <p role="status">正在读取关联需求</p>}
        </>}
        <h3>保存时的费用</h3>
        <dl className="drawer-facts">{snapshot.plan.budget.map((row, index) => <div key={index}>
          <dt>{row.category}</dt><dd>{row.amount === null ? `${row.items?.length ? `已知 ${money(budgetKnownAmount(row))} · ` : ''}有金额待估算` : money(row.amount)}</dd>
        </div>)}</dl>
        {onExport && (snapshot.schemaVersion ?? 1) <= tripSchemaVersion && <button className="secondary" disabled={exporting} onClick={async () => {
          setExporting(true);
          try { await onExport(snapshot); } finally { setExporting(false); }
        }}>{exporting ? '正在导出…' : '导出此版本备份'}</button>}
      </section> : revision !== undefined && <p role="status">正在读取选定版本</p>}
    </>}
  </DetailDrawer>;
}

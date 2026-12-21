import type { TripDraft } from '../core/types';
import { hasChildren, hotelOccupancy, hotelPartyLabel, resizeRoomAssignments } from '../core/travel-party';

export default function TravelPartyEditor({ draft, onChange }: { draft: TripDraft; onChange: (draft: TripDraft) => void }) {
  const children = draft.childAges;
  const count = children?.length;
  return <details className="studio-lodging" open={hasChildren(draft) || undefined}>
    <summary>同行儿童</summary>
    <div className="form-grid">
      <label className="field"><span>儿童人数</span><input type="number" min={0} max={29} step={1} value={count ?? ''} placeholder="选填" onChange={event => {
        const raw = event.currentTarget.value;
        const quantity = Number(raw);
        if (raw === '') { onChange(resizeRoomAssignments({ ...draft, childAges: undefined })); return; }
        if (Number.isInteger(quantity) && quantity >= 0 && quantity <= 29) onChange(resizeRoomAssignments({ ...draft,
          childAges: Array.from({ length: quantity }, (_, index) => children?.[index] ?? null),
          ...(quantity ? { companions: '亲子出游' } : draft.companions === '亲子出游' ? { companions: '其他同行情况' } : {}),
        }));
      }}/></label>
      {children?.map((age, index) => <label className="field" key={index}><span>第 {index + 1} 位儿童的出发年龄</span><input type="number" min={0} max={17} step={1} value={age ?? ''} placeholder="周岁，可稍后填写" onChange={event => {
        const raw = event.currentTarget.value;
        const value = Number(raw);
        if (raw !== '' && (!Number.isInteger(value) || value < 0 || value > 17)) return;
        onChange({ ...draft, childAges: children.map((age, i) => i === index ? raw === '' ? null : value : age) });
      }}/></label>)}
    </div>
    {hasChildren(draft) && <p>{draft.travelers > (count ?? 0) ? hotelPartyLabel(hotelOccupancy(draft), draft.travelers) : '请把儿童计入上面的同行总人数。'}。住宿与门票会分别考虑成人与儿童。</p>}
  </details>;
}

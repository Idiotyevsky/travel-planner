import type { TripDraft } from '../core/types';
import { draftPartyErrors } from '../core/travel-party';

export default function RoomAssignmentsEditor({ draft, rooms, onChange }: {
  draft: TripDraft;
  rooms: number;
  onChange: (draft: TripDraft) => void;
}) {
  if (!Number.isInteger(rooms) || rooms < 2 || rooms > 30) return null;
  const assignments = draft.roomAssignments;
  const children = draft.childAges || [];
  const adults = Math.max(0, draft.travelers - children.length);
  if (!assignments) return <button type="button" className="secondary small" onClick={() => onChange({
    ...draft,
    roomAssignments: Array.from({ length: rooms }, (_, index) => ({
      adults: Math.floor(adults / rooms) + Number(index < adults % rooms),
      children: [],
    })),
  })}>填写各间住客</button>;
  const errors = draftPartyErrors(draft);
  return <div className="studio-lodging">
    <h4>各间住客</h4>
    <div className="form-grid">
      {assignments.map((room, index) => <label className="field" key={index}>
        <span>第 {index + 1} 间成人数</span>
        <input type="number" min={0} max={30} step={1} value={room.adults} onChange={event => {
          const value = Number(event.currentTarget.value);
          if (!Number.isInteger(value) || value < 0 || value > 30) return;
          onChange({ ...draft, roomAssignments: assignments.map((entry, i) => i === index ? { ...entry, adults: value } : entry) });
        }}/>
      </label>)}
      {children.map((age, index) => {
        const room = assignments.findIndex(entry => entry.children.includes(index));
        const label = `第 ${index + 1} 位儿童（${age === null ? '年龄待填' : `${age} 岁`}）住哪间`;
        return <label className="field" key={`child-${index}`}>
          <span>{label}</span>
          <select aria-label={label} value={room < 0 ? '' : room} onChange={event => {
            const value = event.currentTarget.value;
            onChange({ ...draft, roomAssignments: assignments.map((entry, i) => ({
              ...entry, children: [...entry.children.filter(child => child !== index), ...(value !== '' && Number(value) === i ? [index] : [])],
            })) });
          }}>
            <option value="">待分配</option>
            {assignments.map((_, i) => <option key={i} value={i}>第 {i + 1} 间</option>)}
          </select>
        </label>;
      })}
    </div>
    {errors.length > 0 && <p className="studio-error">{errors[0]}。</p>}
    <button type="button" className="text-button" onClick={() => onChange({ ...draft, roomAssignments: undefined })}>暂不指定分房</button>
  </div>;
}

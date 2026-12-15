import { maxWalkingMeters, type TripDraft } from '../core/types';

export default function MobilityFields({ draft, onChange }: { draft: TripDraft; onChange: (draft: TripDraft) => void }) {
  const mobility = draft.mobility || {};
  const update = ({ maxWalkingMeters, stepFree }: NonNullable<TripDraft['mobility']>) =>
    onChange({ ...draft, mobility: maxWalkingMeters || stepFree ? { maxWalkingMeters, stepFree: stepFree || undefined } : undefined });

  return <>
    <label className="field space-top">
      <span>每段接驳最多步行（米）</span>
      <input type="number" min={1} max={maxWalkingMeters} step={1} value={mobility.maxWalkingMeters ?? ''} placeholder="留空不限" onChange={event => {
        const { value, valueAsNumber } = event.currentTarget;
        if (!value || Number.isInteger(valueAsNumber) && valueAsNumber >= 1 && valueAsNumber <= maxWalkingMeters) {
          update({ ...mobility, maxWalkingMeters: value ? valueAsNumber : undefined });
        }
      }}/>
    </label>
    <label className="check-label space-top"><input type="checkbox" checked={mobility.stepFree === true} onChange={event => update({ ...mobility, stepFree: event.currentTarget.checked })}/>需要无台阶通行</label>
  </>;
}

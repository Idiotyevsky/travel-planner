import type { TripDraft } from '../core/types';

export default function DietFields({ draft, onChange }: { draft: TripDraft; onChange: (draft: TripDraft) => void }) {
  const restrictions = draft.dietRestrictions || {};
  const update = (previous: typeof restrictions) => {
    const { avoid, allergens, style } = previous;
    onChange({ ...draft, dietRestrictions: avoid || allergens || style ? { avoid, allergens, style } : undefined });
  };
  return <>
    <label className="field space-top"><span>饮食偏好</span><input value={draft.diet} maxLength={1000} onChange={event => onChange({ ...draft, diet: event.currentTarget.value })} placeholder="例如：口味清淡、喜欢本地小吃"/></label>
    <div className="form-grid space-top">
      <label className="field"><span>必须避开的食物</span><input value={restrictions.avoid || ''} maxLength={300} onChange={event => update({ ...restrictions, avoid: event.currentTarget.value })} placeholder="例如：牛肉、辣椒"/></label>
      <label className="field"><span>食物过敏原</span><input value={restrictions.allergens || ''} maxLength={300} onChange={event => update({ ...restrictions, allergens: event.currentTarget.value })} placeholder="例如：花生、虾"/></label>
      <label className="field"><span>必须采用的饮食方式</span><select value={restrictions.style || ''} onChange={event => {
        const value = event.currentTarget.value;
        update({ ...restrictions, style: value === 'vegetarian' || value === 'vegan' ? value : undefined });
      }}><option value="">不限</option><option value="vegetarian">素食（可含蛋奶）</option><option value="vegan">纯素（不含蛋奶和蜂蜜）</option></select></label>
    </div>
  </>;
}

import { useState } from 'react';
import {
  activeHints,
  applyPreferences,
  preferenceHints,
  preferenceReport,
  withoutPreferences,
} from '../core/travel-preferences';
import {
  addMemoryTrait,
  loadTravelerMemory,
  memoryMode,
  saveTravelerMemory,
  type TravelerMemory,
} from '../core/traveler-memory';
import type { TravelPlan, TripDraft } from '../core/types';

export function MemoryControl({
  memory,
  change,
}: {
  memory: TravelerMemory;
  change: (v: TravelerMemory) => void;
}) {
  const mode = memoryMode(memory);
  const signal = memory.staySignal;
  return (
    <div className="pref-control">
      <strong>旅行记忆</strong>
      <div className="pref-options" role="group" aria-label="记忆方式">
        {(['auto', 'ask', 'off'] as const).map((id, i) => (
          <button
            type="button"
            key={id}
            aria-pressed={mode === id}
            onClick={() => change(saveTravelerMemory({ ...memory, mode: id }))}
          >
            {['自动记住', '每次询问', '关闭'][i]}
          </button>
        ))}
      </div>
      {mode !== 'off' && signal?.suggested && (
        <div className="pref-feedback">
          两次旅行都选了{signal.kind}，以后优先推荐吗？
          <button
            type="button"
            onClick={() =>
              change(
                addMemoryTrait(
                  { ...memory, staySignal: undefined },
                  { text: '偏爱' + signal.kind, category: 'stay', source: 'behavior' },
                ),
              )
            }
          >
            记住
          </button>
          <button type="button" onClick={() => change(saveTravelerMemory({ ...memory, staySignal: undefined }))}>
            只是巧合
          </button>
        </div>
      )}
      <small>
        {mode === 'off'
          ? '已关闭，新对话与新行程不再读取或记录偏好。'
          : mode === 'auto'
            ? '自动记住明确习惯，可随时撤销；临时对话不记录。'
            : '保存前先征求你同意；临时对话不记录。'}
      </small>
    </div>
  );
}

export function PreferenceStrip({ draft, update }: { draft: TripDraft; update: (d: TripDraft) => void }) {
  const [open, setOpen] = useState(false);
  const [choices, setChoices] = useState(() => preferenceHints(loadTravelerMemory()));
  const hints = activeHints(draft);
  const label = (h: (typeof hints)[number]) =>
    h.key === 'profile.origin'
      ? h.text + '出发'
      : h.field === 'startTime'
        ? h.text + '（首日 ' + draft.startTime + '）'
        : h.text;
  if (!hints.length && !choices.length) return null;
  return (
    <section className="pref-strip">
      <div>
        <strong>{hints.length ? '已沿用你的旅行偏好' : '本次未沿用偏好'}</strong>
        <button
          type="button"
          onClick={() => {
            setChoices(preferenceHints(loadTravelerMemory()));
            setOpen(!open);
          }}
          aria-expanded={open}
        >
          {open ? '收起' : '调整'}
        </button>
        {!!hints.length && (
          <button
            type="button"
            onClick={() => {
              update(withoutPreferences(draft));
              setOpen(false);
            }}
          >
            本次不用
          </button>
        )}
      </div>
      {!!hints.length && <p>{hints.map(label).join(' · ')}</p>}
      {open && (
        <div className="pref-choices">
          {choices.map((choice, i) => {
            const checked = hints.some((t) => t.text === choice.text && t.key === choice.key);
            return (
              <label key={i}>
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() => {
                    const next = checked
                      ? hints.filter((t) => t.text !== choice.text || t.key !== choice.key)
                      : [choice, ...hints.filter((t) => !choice.key || choice.key !== t.key)];
                    update(applyPreferences(withoutPreferences(draft), next));
                  }}
                />
                {label(choice)}
              </label>
            );
          })}
          <small>仅作用于本次行程，手填内容优先。</small>
        </div>
      )}
    </section>
  );
}

export function PreferenceReport({ draft, plan }: { draft: TripDraft; plan: TravelPlan }) {
  const rows = preferenceReport(draft, plan);
  if (!rows.length) return null;
  return (
    <details className="pref-strip">
      <summary>为你考虑了这些偏好 · {rows.length}</summary>
      {rows.map(({ label, detail }, i) => (
        <p key={i}>
          {label}　<small>{detail}</small>
        </p>
      ))}
    </details>
  );
}

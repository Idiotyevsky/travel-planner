import { useEffect } from 'react';

/** Only the visible photo collection owns the arrows. Never intercept editing or dialogs. */
export function usePhotoKeys(active: boolean, index: number, count: number, choose: (next: number) => void) {
  useEffect(() => {
    if (!active || count < 2) return;
    function navigate(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      if (document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]')) return;
      if (event.target instanceof Element && event.target.closest('input,textarea,select,[contenteditable],nav,[role="tablist"]')) return;
      event.preventDefault();
      choose((index + (event.key === 'ArrowRight' ? 1 : -1) + count) % count);
    }
    window.addEventListener('keydown', navigate);
    return () => window.removeEventListener('keydown', navigate);
  }, [active, index, count, choose]);
}

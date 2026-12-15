import { useEffect, useId, useRef, type ReactNode } from 'react';
import { X } from 'lucide-react';

export default function DetailDrawer({ title, subtitle, onClose, children, className = '' }: { title: string; subtitle?: string; onClose: () => void; children: ReactNode; className?: string }) {
  const ref = useRef<HTMLDialogElement>(null), titleId = useId();
  useEffect(() => { const dialog = ref.current, previous = document.activeElement as HTMLElement | null; dialog?.showModal(); return () => { dialog?.close(); previous?.focus(); }; }, []);
  return <dialog ref={ref} className={`detail-drawer ${className}`} aria-labelledby={titleId} onCancel={event => { event.preventDefault(); event.stopPropagation(); onClose(); }} onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
    <header className="drawer-heading"><div>{subtitle && <span>{subtitle}</span>}<h2 id={titleId}>{title}</h2></div><button className="icon-button" aria-label="关闭详情" onClick={onClose}><X size={20}/></button></header>
    <div className="drawer-body">{children}</div>
  </dialog>;
}

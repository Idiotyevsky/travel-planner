import type { ReactNode } from 'react';

export default function SectionMasthead({ title, children }: { title: string; children?: ReactNode }) {
  return <header className="release-page-heading">
    <h1>{title}</h1>
    {children && <div className="release-heading-actions">{children}</div>}
  </header>;
}

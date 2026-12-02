import type { ReactNode } from 'react';

export type AdminPage = 'journeys' | 'analytics';

/**
 * The admin page switcher (segmented pair): the current page is filled blue, the other white.
 * Journeys sets the hash to "", which also closes an open journey.
 */
export function AdminNav({ current, className }: { current: AdminPage; className?: string }) {
  const go = (hash: string) => {
    window.location.hash = hash;
  };
  return (
    <nav className={`admin-nav ${className ?? ''}`} aria-label="Admin pages">
      <button type="button" className={current === 'journeys' ? 'active' : ''} aria-current={current === 'journeys' ? 'page' : undefined} onClick={() => go('')}>
        Journeys
      </button>
      <button type="button" className={current === 'analytics' ? 'active' : ''} aria-current={current === 'analytics' ? 'page' : undefined} onClick={() => go('analytics')}>
        Analytics
      </button>
    </nav>
  );
}

/** Brand and page switcher: the same header, in the same spot, at the top of both admin pages' left column. */
export function AdminHeader({ current, children }: { current: AdminPage; children?: ReactNode }) {
  return (
    <header className="admin-head">
      <div className="brand">TAB</div>
      <AdminNav current={current} />
      {children}
    </header>
  );
}

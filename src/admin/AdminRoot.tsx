import { useState } from 'react';

import { useHash } from '../App';
import { AdminApp } from './AdminApp';
import { AdminLogin } from './AdminLogin';
import { clearAdminKey, loadAdminKey } from './adminApi';
import { AnalyticsPage } from './analytics/AnalyticsPage';

/**
 * The admin area at /admin. Without a key in this tab it shows the login; with one, the hash picks
 * the page: "" the journey list, "analytics" the analytics, anything else a journey's session ID.
 * When the backend rejects the key (it was changed, or the dashboard turned off), the key is
 * cleared and the login comes back.
 */
export function AdminRoot() {
  const [adminKey, setAdminKey] = useState(loadAdminKey);
  const hash = useHash();
  if (!adminKey) return <AdminLogin onLogin={setAdminKey} />;
  // The backend rejected the key: back to the login. (There is no Log out button; closing the tab forgets the key.)
  const logout = () => {
    clearAdminKey();
    setAdminKey(null);
  };
  if (hash === 'analytics') return <AnalyticsPage adminKey={adminKey} onUnauthorized={logout} />;
  return <AdminApp adminKey={adminKey} selectedId={hash || null} onUnauthorized={logout} />;
}

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { Viewer } from '../App';
import { VersionMark } from '../components/VersionMark';
import { formatDuration } from '../geo/stats';
import { clockShort } from '../time';
import { fetchAdminSessions, UnauthorizedError, type AdminSession } from './adminApi';
import { useDeleteJourney } from './useDeleteJourney';

const REFRESH_MS = 30_000;

const dateFormat = new Intl.DateTimeFormat(undefined, { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric' });

const STATUS: Record<string, { label: string; className: string }> = {
  live: { label: 'Live', className: 'chip-live' },
  ended: { label: 'Ended', className: 'chip-ended' },
  revoked: { label: 'Stopped', className: 'chip-ended' },
  paused: { label: 'Paused', className: 'chip-paused' },
  uploaded: { label: 'Uploaded', className: 'chip-ended' },
  expired: { label: 'Expired', className: 'chip-expired' },
};

const statusOf = (s: AdminSession) => (s.closedAt == null ? (s.pausedAt ? STATUS.paused : STATUS.live) : (STATUS[s.closeReason ?? 'ended'] ?? STATUS.ended));

/**
 * Admin dashboard: every journey in the database, shared right now or not, with the same live
 * viewer as a share link. Lives at /admin (after the login, see AdminRoot) and /admin#<sessionId>,
 * so the browser's back button returns to the list. The Analytics pill opens /admin#analytics.
 * `onLogout`: Log out pressed, or the backend rejected the key.
 */
export function AdminApp({ adminKey, selectedId, onLogout }: { adminKey: string; selectedId: string | null; onLogout: () => void }) {
  const [sessions, setSessions] = useState<AdminSession[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState('');

  // A closed journey is loaded once. When the phone resumes it or uploads missing samples later, the
  // open viewer is loaded again.
  const [revision, setRevision] = useState(0);
  const selectedRef = useRef(selectedId);
  selectedRef.current = selectedId;
  const knownRef = useRef(new Map<string, AdminSession>());
  const onLogoutRef = useRef(onLogout);
  onLogoutRef.current = onLogout;

  const load = useCallback(async () => {
    try {
      const next = await fetchAdminSessions(adminKey);
      const before = knownRef.current.get(selectedRef.current ?? '');
      const after = next.find((s) => s.sessionId === selectedRef.current);
      if (before?.closedAt && after && (!after.closedAt || after.sampleCount !== before.sampleCount)) setRevision((r) => r + 1);
      knownRef.current = new Map(next.map((s) => [s.sessionId, s]));
      setSessions(next);
      setError(null);
    } catch (e) {
      if (e instanceof UnauthorizedError) {
        onLogoutRef.current();
      } else {
        setError('Could not load the journeys. Retrying…');
      }
    }
  }, [adminKey]);

  useEffect(() => {
    load();
    const t = setInterval(load, REFRESH_MS);
    return () => clearInterval(t);
  }, [load]);

  // Right-click delete. While the open journey is being deleted its viewer is hidden, so the
  // "revoked" close the server sends first doesn't flash a banner.
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const del = useDeleteJourney({
    adminKey,
    onUnauthorized: () => onLogoutRef.current(),
    onDeleting: setDeletingId,
    // deletingId stays set: the hash change back to the list arrives a moment later.
    onDeleted: (id) => {
      setSessions((prev) => prev?.filter((s) => s.sessionId !== id) ?? prev);
      load();
    },
  });

  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!sessions || !q) return sessions ?? [];
    return sessions.filter((s) => s.sessionId.toLowerCase().includes(q) || (s.clientTripId ?? '').toLowerCase().includes(q));
  }, [sessions, filter]);

  const open = (id: string | null) => {
    window.location.hash = id ?? '';
  };

  return (
    <div className={`admin ${selectedId ? 'has-selection' : ''}`}>
      <aside className="admin-list">
        <header className="admin-head">
          <div className="brand">TAB</div>
          <span className="muted small">Admin · {sessions ? `${sessions.length} journeys` : 'loading…'}</span>
        </header>
        <div className="admin-actions">
          <button className="pill pill-small pill-accent" onClick={() => (window.location.hash = 'analytics')}>
            Analytics
          </button>
          <button className="pill pill-small" onClick={onLogout}>
            Log out
          </button>
        </div>
        <input
          className="admin-search"
          type="search"
          placeholder="Filter by session ID or trip ID"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          spellCheck={false}
        />
        {error && <p className="admin-error small">{error}</p>}
        <ul>
          {shown.map((s) => {
            const status = statusOf(s);
            const start = Date.parse(s.firstSampleUtc ?? s.startedAtUtc);
            const end = s.lastSampleUtc ? Date.parse(s.lastSampleUtc) : null;
            return (
              <li key={s.sessionId}>
                <button
                  className={`admin-item ${s.sessionId === selectedId ? 'selected' : ''}`}
                  onClick={() => open(s.sessionId)}
                  onContextMenu={(e) =>
                    del.openMenu(e, {
                      sessionId: s.sessionId,
                      startMs: start,
                      durationSeconds: end != null ? (end - start) / 1000 : null,
                      km: null,
                      samples: s.sampleCount,
                    })
                  }
                >
                  <div className="admin-item-row">
                    <span className="admin-date">{dateFormat.format(start)}</span>
                    <span className={`chip ${status.className}`}>{status.label}</span>
                  </div>
                  <div className="admin-item-row muted small">
                    <span>
                      {clockShort(start)}
                      {end != null && `–${clockShort(end)}`}
                      {end != null && ` · ${formatDuration((end - start) / 1000)}`}
                    </span>
                    <span>{s.sampleCount} fixes</span>
                  </div>
                  <div className="admin-id" title={s.sessionId}>
                    {s.sessionId}
                  </div>
                </button>
              </li>
            );
          })}
          {sessions && shown.length === 0 && <li className="muted small admin-none">{sessions.length ? 'No journey matches.' : 'No journeys stored yet.'}</li>}
        </ul>
        {/* With a journey open, the viewer shows it. */}
        {!selectedId && <VersionMark />}
      </aside>
      <main className="admin-main">
        {selectedId && selectedId === deletingId ? (
          <div className="admin-empty muted">Deleting this journey…</div>
        ) : selectedId ? (
          <Viewer
            key={`${selectedId} ${revision}`}
            join={{ method: 'AdminJoin', args: [adminKey, selectedId] }}
            notFound="This journey is not in the database (it may have passed the retention period)."
            controls={
              <button className="pill pill-back" onClick={() => open(null)}>
                ← Journeys
              </button>
            }
          />
        ) : (
          <div className="admin-empty muted">Select a journey on the left.</div>
        )}
      </main>
      {del.ui}
    </div>
  );
}

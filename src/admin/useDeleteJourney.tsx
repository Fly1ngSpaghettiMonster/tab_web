import { useCallback, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';

import { deleteAdminSession, UnauthorizedError } from './adminApi';
import { ConfirmDeleteDialog, type JourneyInfo } from './ConfirmDeleteDialog';
import { JourneyContextMenu } from './JourneyContextMenu';

type Options = {
  adminKey: string;
  /** The backend rejected the key: back to the login. */
  onUnauthorized: () => void;
  /** Called with the id while its delete request runs, and with null when it failed. */
  onDeleting?: (id: string | null) => void;
  /** The journey is gone from the server (deleted now, or already). */
  onDeleted: (id: string) => void;
};

/**
 * Right-click delete for the admin pages: the context menu, the confirmation dialog, the request
 * and a short "Journey deleted" toast. `openMenu` is the row's (or map route's) contextmenu handler;
 * `ui` must be rendered by the page. When the deleted journey is the open one (`/admin#<id>`), it
 * goes back to `/admin` right after the server confirms.
 */
export function useDeleteJourney({ adminKey, onUnauthorized, onDeleting, onDeleted }: Options) {
  const [menu, setMenu] = useState<{ x: number; y: number; journey: JourneyInfo } | null>(null);
  const [confirm, setConfirm] = useState<JourneyInfo | null>(null);
  const [toast, setToast] = useState(false);
  const opts = useRef({ adminKey, onUnauthorized, onDeleting, onDeleted });
  opts.current = { adminKey, onUnauthorized, onDeleting, onDeleted };

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(false), 2500);
    return () => clearTimeout(t);
  }, [toast]);

  const openMenuAt = useCallback((x: number, y: number, journey: JourneyInfo) => setMenu({ x, y, journey }), []);
  const openMenu = useCallback(
    (e: ReactMouseEvent | MouseEvent, journey: JourneyInfo) => {
      e.preventDefault();
      openMenuAt(e.clientX, e.clientY, journey);
    },
    [openMenuAt],
  );

  const run = async (j: JourneyInfo) => {
    const o = opts.current;
    o.onDeleting?.(j.sessionId);
    try {
      await deleteAdminSession(o.adminKey, j.sessionId);
    } catch (e) {
      o.onDeleting?.(null);
      if (e instanceof UnauthorizedError) o.onUnauthorized();
      throw e;
    }
    // Leave the deleted journey's viewer at once: the server closed it as "revoked" just before.
    if (decodeURIComponent(window.location.hash.slice(1)) === j.sessionId) window.location.hash = '';
    setConfirm(null);
    setToast(true);
    o.onDeleted(j.sessionId);
  };

  const ui: ReactNode = (
    <>
      {menu && (
        <JourneyContextMenu
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          onDelete={() => setConfirm(menu.journey)}
        />
      )}
      {confirm && <ConfirmDeleteDialog key={confirm.sessionId} journey={confirm} onConfirm={() => run(confirm)} onCancel={() => setConfirm(null)} />}
      {toast && (
        <div className="toast" role="status">
          Journey deleted
        </div>
      )}
    </>
  );

  return { openMenu, openMenuAt, ui };
}

import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { formatDuration } from '../geo/stats';

/** What the confirmation shows to identify a journey. */
export type JourneyInfo = {
  sessionId: string;
  /** Start, unix ms. */
  startMs: number;
  durationSeconds: number | null;
  /** Distance in km, already formatted; null when unknown. */
  km: string | null;
  samples: number;
};

const whenFormat = new Intl.DateTimeFormat(undefined, { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

/**
 * Modal "Delete journey?" confirmation. Cancel has the initial focus; Tab cycles between the two
 * buttons; Esc or a backdrop click cancels. `onConfirm` runs the request: while it runs both buttons
 * are disabled, and when it throws the message is shown and the dialog stays open.
 */
export function ConfirmDeleteDialog({ journey, onConfirm, onCancel }: { journey: JourneyInfo; onConfirm: () => Promise<void>; onCancel: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const deleteRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const descId = useId();
  const busyRef = useRef(busy);
  busyRef.current = busy;
  const onCancelRef = useRef(onCancel);
  onCancelRef.current = onCancel;

  // Focus Cancel on open and give the focus back on close.
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    cancelRef.current?.focus();
    return () => before?.focus?.();
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (!busyRef.current) onCancelRef.current();
      } else if (e.key === 'Tab') {
        // Trap the focus on the two buttons.
        e.preventDefault();
        if (busyRef.current) return;
        const next = document.activeElement === cancelRef.current ? deleteRef.current : cancelRef.current;
        next?.focus();
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, []);

  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      await onConfirm();
    } catch (e) {
      setError(`Could not delete the journey (${e instanceof Error ? e.message : String(e)}).`);
      setBusy(false);
      // The buttons were disabled, so the focus was lost; put it back on Cancel.
      setTimeout(() => cancelRef.current?.focus(), 0);
    }
  };

  const j = journey;
  return createPortal(
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) onCancel();
      }}
    >
      <div className="card modal" role="dialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={descId}>
        <h2 id={titleId}>Delete journey?</h2>
        <dl className="modal-details">
          <dt>Started</dt>
          <dd>{Number.isFinite(j.startMs) ? whenFormat.format(j.startMs) : '–'}</dd>
          <dt>Duration</dt>
          <dd>{j.durationSeconds != null ? formatDuration(j.durationSeconds) : '–'}</dd>
          {j.km != null && (
            <>
              <dt>Distance</dt>
              <dd>{j.km} km</dd>
            </>
          )}
          <dt>Samples</dt>
          <dd>{j.samples.toLocaleString()}</dd>
          <dt>Session</dt>
          <dd className="admin-id" title={j.sessionId}>
            {j.sessionId.slice(0, 8)}…
          </dd>
        </dl>
        <p id={descId} className="modal-warning">
          This permanently deletes the journey and all its GPS samples from the server. It cannot be undone. The copy on the phone is not affected.
        </p>
        {error && (
          <p className="admin-error modal-error" role="alert">
            {error}
          </p>
        )}
        <div className="modal-actions">
          <button ref={cancelRef} type="button" className="pill pill-small" onClick={onCancel} disabled={busy}>
            Cancel
          </button>
          <button ref={deleteRef} type="button" className="pill pill-small pill-danger" onClick={confirm} disabled={busy}>
            {busy ? 'Deleting…' : 'Delete'}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

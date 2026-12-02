import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

const EDGE = 8;

/**
 * A small right-click menu at the cursor (admin only) with one item, "Delete journey permanently…".
 * Rendered into <body> with fixed position, moved back inside the viewport near the edges. Closes on
 * an outside press, Esc, scroll, wheel, resize or when the window loses focus.
 */
export function JourneyContextMenu({ x, y, onDelete, onClose }: { x: number; y: number; onDelete: () => void; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  // Keep the menu on screen: flip/clamp once its size is known.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const { width, height } = el.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let left = x + width + EDGE > vw ? x - width : x;
    let top = y + height + EDGE > vh ? y - height : y;
    left = Math.max(EDGE, Math.min(left, vw - width - EDGE));
    top = Math.max(EDGE, Math.min(top, vh - height - EDGE));
    setPos({ left, top });
  }, [x, y]);

  useEffect(() => {
    ref.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    const close = () => onCloseRef.current();
    const onPointer = (e: Event) => {
      if (!ref.current?.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' || e.key === 'Tab') {
        e.preventDefault();
        close();
      }
    };
    document.addEventListener('pointerdown', onPointer, true);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('scroll', close, true);
    window.addEventListener('wheel', close, { capture: true, passive: true });
    window.addEventListener('resize', close);
    window.addEventListener('blur', close);
    return () => {
      document.removeEventListener('pointerdown', onPointer, true);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('wheel', close, { capture: true });
      window.removeEventListener('resize', close);
      window.removeEventListener('blur', close);
    };
  }, []);

  return createPortal(
    <div
      ref={ref}
      className="context-menu"
      role="menu"
      aria-label="Journey actions"
      style={{ left: pos.left, top: pos.top }}
      onContextMenu={(e) => e.preventDefault()}
    >
      <button
        type="button"
        role="menuitem"
        className="context-menu-item danger"
        onClick={() => {
          onClose();
          onDelete();
        }}
      >
        Delete journey permanently…
      </button>
    </div>,
    document.body,
  );
}

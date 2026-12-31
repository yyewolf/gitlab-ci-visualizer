import { useEffect, useId, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";

interface Bounds {
  left: number;
  top: number;
  width: number;
  height: number;
}

const margin = 8;

function fit(bounds: Bounds): Bounds {
  const availableWidth = Math.max(1, window.innerWidth - 2 * margin);
  const availableHeight = Math.max(1, window.innerHeight - 2 * margin);
  const width = Math.min(availableWidth, Math.max(260, bounds.width));
  const height = Math.min(availableHeight, Math.max(180, bounds.height));
  return {
    left: Math.max(margin, Math.min(bounds.left, window.innerWidth - width - margin)),
    top: Math.max(margin, Math.min(bounds.top, window.innerHeight - height - margin)),
    width,
    height,
  };
}

export default function PopupWindow({ open = true, modal = true, title, width, height, layer, initialOffset = 0, actions, onClose, onActivate, onEscape, children }: {
  open?: boolean;
  modal?: boolean;
  title: string;
  width: number;
  height: number;
  layer?: number;
  initialOffset?: number;
  actions?: ReactNode;
  onClose: () => void;
  onActivate?: () => void;
  onEscape?: () => void;
  children: ReactNode;
}) {
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [bounds, setBounds] = useState<Bounds | null>(null);
  const gesture = useRef<{ mode: "move" | "resize"; x: number; y: number; bounds: Bounds } | null>(null);

  useEffect(() => {
    if (!modal) return;
    const element = dialog.current;
    if (open && !element?.open) element?.showModal();
    if (!open && element?.open) element.close();
  }, [modal, open]);

  useEffect(() => {
    function constrain() { setBounds((current) => current && fit(current)); }
    if (!open) return;
    constrain();
    window.addEventListener("resize", constrain);
    return () => window.removeEventListener("resize", constrain);
  }, [open]);

  function update(mode: "move" | "resize", start: Bounds, dx: number, dy: number) {
    if (mode === "move") {
      setBounds(fit({ ...start, left: start.left + dx, top: start.top + dy }));
      return;
    }
    const maxWidth = window.innerWidth - start.left - margin;
    const maxHeight = window.innerHeight - start.top - margin;
    setBounds(fit({
      ...start,
      width: Math.min(maxWidth, start.width + dx),
      height: Math.min(maxHeight, start.height + dy),
    }));
  }

  function measure(): Bounds | null {
    const rect = dialog.current?.getBoundingClientRect();
    return rect ? { left: rect.left, top: rect.top, width: rect.width, height: rect.height } : null;
  }

  function begin(mode: "move" | "resize", event: PointerEvent<HTMLElement>) {
    const rect = measure();
    if (!rect || event.button !== 0 || !event.isPrimary) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    gesture.current = { mode, x: event.clientX, y: event.clientY, bounds: rect };
  }

  function track(event: PointerEvent<HTMLElement>) {
    const start = gesture.current;
    if (start && event.currentTarget.hasPointerCapture(event.pointerId)) {
      update(start.mode, start.bounds, event.clientX - start.x, event.clientY - start.y);
    }
  }

  function useArrow(mode: "move" | "resize", event: KeyboardEvent<HTMLElement>) {
    const rect = measure();
    const dx = event.key === "ArrowRight" ? 16 : event.key === "ArrowLeft" ? -16 : 0;
    const dy = event.key === "ArrowDown" ? 16 : event.key === "ArrowUp" ? -16 : 0;
    if (!rect || (!dx && !dy)) return;
    event.preventDefault();
    update(mode, rect, dx, dy);
  }

  return (
    <dialog
      ref={dialog}
      open={modal ? undefined : open}
      onClose={modal ? onClose : undefined}
      onPointerDownCapture={onActivate}
      onFocus={onActivate}
      onKeyDown={onEscape ? (event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          onEscape();
        }
      } : undefined}
      aria-labelledby={titleId}
      style={bounds ? { ...bounds, position: "fixed", right: "auto", bottom: "auto", margin: 0, zIndex: layer } : {
        ...(!modal ? {
          position: "fixed",
          inset: 0,
          left: `min(${initialOffset * 2}px, max(0px, calc(100vw - ${width + 16}px)))`,
          top: `min(${initialOffset * 2}px, max(0px, calc(100vh - ${height + 16}px)))`,
          margin: "auto",
          zIndex: layer,
        } : {}),
        width: `min(${width}px, calc(100vw - 16px))`,
        height: `min(${height}px, 85vh)`,
      }}
      className="max-h-[calc(100dvh-16px)] max-w-[calc(100vw-16px)] flex-col overflow-hidden rounded-lg border border-zinc-700 bg-zinc-900 p-4 text-zinc-100 shadow-2xl backdrop:bg-black/70 open:flex"
    >
      <div className="mb-3 flex shrink-0 flex-wrap items-center gap-2">
        <h2
          id={titleId}
          tabIndex={0}
          title="Drag or use arrow keys to move this window"
          onPointerDown={(event) => begin("move", event)}
          onPointerMove={track}
          onLostPointerCapture={() => { gesture.current = null; }}
          onKeyDown={(event) => useArrow("move", event)}
          className="min-w-0 flex-1 cursor-move touch-none select-none break-all text-sm font-semibold"
        >{title}</h2>
        {actions}
        {modal ? (
          <form method="dialog"><button className="rounded bg-zinc-800 px-3 py-1.5 text-xs hover:bg-zinc-700" autoFocus>Close</button></form>
        ) : (
          <button type="button" onClick={onClose} className="rounded bg-zinc-800 px-3 py-1.5 text-xs hover:bg-zinc-700">Close</button>
        )}
      </div>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">{children}</div>
      <button
        type="button"
        aria-label="Resize popup"
        title="Drag or use arrow keys to resize this window"
        onPointerDown={(event) => begin("resize", event)}
        onPointerMove={track}
        onLostPointerCapture={() => { gesture.current = null; }}
        onKeyDown={(event) => useArrow("resize", event)}
        className="absolute bottom-0 right-0 size-5 cursor-nwse-resize touch-none rounded-tl text-zinc-500 hover:bg-zinc-800 hover:text-zinc-100"
      >
        <svg aria-hidden="true" viewBox="0 0 16 16" className="size-4" fill="none" stroke="currentColor"><path d="M5 12l7-7m-3 7l3-3" /></svg>
      </button>
    </dialog>
  );
}

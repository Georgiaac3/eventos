"use client";

import { type ReactNode, useEffect, useId, useRef } from "react";

/**
 * A small yes/no dialog in the app's style, used instead of window.confirm.
 * Built on <dialog>, so Esc closes it, focus stays inside, and it sits above everything else.
 * Clicking the dimmed area around it also cancels.
 */
export function ConfirmDialog({ open, title, children, confirmLabel = "OK", danger, onConfirm, onCancel }: {
  open: boolean;
  title: string;
  children?: ReactNode;
  confirmLabel?: string;
  danger?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      className="confirm"
      aria-labelledby={titleId}
      onCancel={(e) => { e.preventDefault(); onCancel(); }} // Esc
      onClick={(e) => { if (e.target === e.currentTarget) onCancel(); }} // the backdrop
    >
      <div className="confirm-body">
        <h2 id={titleId} className="confirm-title">{title}</h2>
        {children}
        <div className="confirm-actions">
          <button className="text" autoFocus onClick={onCancel}>Cancel</button>
          <button className={`pill sm ${danger ? "danger" : ""}`} onClick={onConfirm}>{confirmLabel}</button>
        </div>
      </div>
    </dialog>
  );
}

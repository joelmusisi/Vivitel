import { useEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";

const FOCUSABLE = 'button:not([disabled]), input:not([disabled]), select:not([disabled]), [href], [tabindex]:not([tabindex="-1"])';

/** Popup used by the user admin editors. Escape closes it and focus returns to the button that opened it. */
export default function RbacDialog({
  title,
  tools,
  children,
  note,
  confirmLabel = "Select",
  confirmDisabled = false,
  size = "normal",
  onCancel,
  onConfirm
}: {
  title: string;
  tools?: ReactNode;
  children: ReactNode;
  note?: ReactNode;
  confirmLabel?: string;
  confirmDisabled?: boolean;
  size?: "normal" | "wide" | "full";
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef(onCancel);
  cancelRef.current = onCancel;

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const panel = panelRef.current;
    (panel?.querySelector<HTMLElement>("input[type=search]") ?? panel)?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        cancelRef.current();
        return;
      }
      if (event.key !== "Tab" || !panel) return;
      const items = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE));
      const first = items[0];
      const last = items[items.length - 1];
      if (!first || !last) return;
      const active = document.activeElement;
      if (event.shiftKey && (active === first || active === panel)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      opener?.focus?.();
    };
  }, []);

  return createPortal(
    <div
      className="rbac-dialog-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onCancel();
      }}
    >
      <div ref={panelRef} className={`rbac-dialog rbac-dialog--${size}`} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1}>
        <div className="rbac-dialog-head">
          <strong>{title}</strong>
          <div className="rbac-dialog-tools">{tools}</div>
        </div>
        <div className="rbac-dialog-body">{children}</div>
        <div className="rbac-dialog-foot">
          <div className="rbac-dialog-note">{note}</div>
          <button type="button" className="admin-btn ghost" onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className="admin-btn" onClick={onConfirm} disabled={confirmDisabled}>
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

/**
 * Bottom sheet for the trip timeline: a black handle at the bottom centre. Drag it up (or
 * click it) to open the "Detailed trip" log for the selected period; it settles at the
 * middle of the page. Drag it back down to close.
 */
export default function TripDetailSheet(props: {
  lines: string[];
  hasSelection: boolean;
  fileName: string;
  /** Closed: the half-round handle sits this far above the bottom of the window (on the page's edge). */
  dockBottomPx?: number;
}) {
  const { lines, hasSelection, fileName, dockBottomPx = 0 } = props;
  const [heightPx, setHeightPx] = useState(0);
  const [dragging, setDragging] = useState(false);
  const drag = useRef<{ startY: number; startHeight: number; moved: boolean } | null>(null);
  const open = heightPx > 0;
  const halfPage = () => Math.round(window.innerHeight * 0.5);

  useEffect(() => {
    if (!dragging) return;
    const onMove = (event: PointerEvent) => {
      const state = drag.current;
      if (!state) return;
      const delta = state.startY - event.clientY;
      if (Math.abs(delta) > 4) state.moved = true;
      const max = Math.round(window.innerHeight * 0.85);
      setHeightPx(Math.max(0, Math.min(max, state.startHeight + delta)));
    };
    const onUp = () => {
      const state = drag.current;
      drag.current = null;
      setDragging(false);
      setHeightPx((current) => {
        if (state && !state.moved) return current > 0 ? 0 : halfPage(); // click toggles
        if (current < 120) return 0; // dragged (almost) shut
        if (state && current > state.startHeight && current < halfPage()) return halfPage(); // pulled up: settle mid-page
        return current;
      });
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
  }, [dragging]);

  const download = () => {
    const blob = new Blob([lines.join("\r\n")], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = fileName;
    link.click();
    URL.revokeObjectURL(url);
  };

  // Rendered on <body>: page containers that scroll, clip or transform must not hide the handle.
  return createPortal(
    <div className={`trip-detail-sheet${open ? " is-open" : ""}${dragging ? " is-dragging" : ""}`} style={{ height: heightPx }}>
      <button
        type="button"
        className={`trip-detail-sheet-handle${!open && hasSelection ? " has-label" : ""}`}
        aria-label={open ? "Close detailed trip" : "Open detailed trip"}
        aria-expanded={open}
        style={open ? undefined : { bottom: dockBottomPx }}
        title={hasSelection ? "Drag up for the detailed trip" : "Drag across the timeline to select a period, then drag this up"}
        onPointerDown={(event) => {
          event.preventDefault();
          drag.current = { startY: event.clientY, startHeight: heightPx, moved: false };
          setDragging(true);
        }}
      >
        <span aria-hidden="true">≡</span>
        {!open && hasSelection && <span className="trip-detail-sheet-handle-label">More information</span>}
      </button>
      {open && (
        <div className="trip-detail-sheet-panel" role="region" aria-label="Detailed trip">
          <div className="trip-detail-sheet-header">
            <strong>Detailed trip</strong>
            <button type="button" className="trip-detail-sheet-export" onClick={download} disabled={!hasSelection} title="Download as text">
              ⇥
            </button>
          </div>
          <pre className="trip-detail-sheet-body">
            {hasSelection ? lines.join("\n") : "Drag across the timeline (left or right) to select a period."}
          </pre>
        </div>
      )}
    </div>
  , document.body);
}

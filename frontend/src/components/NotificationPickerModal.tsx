import { useMemo, useState } from "react";
import { notificationDisplayName } from "../utils/notificationDisplayName";

export type NotificationPickerRow = { id: string; name: string; eventType: string };

type NotificationPickerModalProps = {
  title: string;
  rows: NotificationPickerRow[];
  selected: Set<string>;
  emptyMessage: string;
  onToggle: (id: string) => void;
  /** Ticking the header passes the rows in view; unticking it passes an empty list. */
  onSelectAll: (ids: string[]) => void;
  onCancel: () => void;
  onConfirm: () => void;
};

export default function NotificationPickerModal({
  title,
  rows,
  selected,
  emptyMessage,
  onToggle,
  onSelectAll,
  onCancel,
  onConfirm
}: NotificationPickerModalProps) {
  const [filter, setFilter] = useState("");
  const visible = useMemo(() => {
    const query = filter.trim().toLowerCase();
    if (!query) return rows;
    return rows.filter((row) =>
      `${row.name} ${notificationDisplayName(row.name)} ${row.eventType}`.toLowerCase().includes(query)
    );
  }, [filter, rows]);

  return (
    <div className="video-assets-modal" role="dialog" aria-modal="true" aria-label={title}>
      <div className="video-assets-card">
        <div className="video-assets-header">
          <span>{title}</span>
          <button className="video-assets-close" type="button" aria-label="Close" onClick={onCancel}>
            ×
          </button>
        </div>
        <div className="video-assets-body">
          <div className="video-assets-panel">
            <input
              className="video-assets-filter"
              placeholder="Filter"
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
            />
            <div className="video-assets-table">
              <div className="video-assets-row video-assets-row-alerts video-assets-head">
                <div className="video-assets-cell">
                  <input
                    type="checkbox"
                    aria-label="Select all alerts"
                    checked={visible.length > 0 && visible.every((row) => selected.has(row.id))}
                    onChange={(event) => onSelectAll(event.target.checked ? visible.map((row) => row.id) : [])}
                  />
                </div>
                <div className="video-assets-cell">Alert</div>
                <div className="video-assets-cell">Type</div>
              </div>
              {visible.length === 0 ? (
                <div className="video-assets-row video-assets-empty">
                  <div className="video-assets-empty-text">{emptyMessage}</div>
                </div>
              ) : (
                visible.map((row) => {
                  const displayName = notificationDisplayName(row.name);
                  return (
                    <div key={row.id} className="video-assets-row video-assets-row-alerts video-assets-data">
                      <div className="video-assets-cell">
                        <input
                          type="checkbox"
                          aria-label={`Select ${displayName}`}
                          checked={selected.has(row.id)}
                          onChange={() => onToggle(row.id)}
                        />
                      </div>
                      <div className="video-assets-cell" title={displayName}>{displayName}</div>
                      <div className="video-assets-cell" title={row.eventType}>{row.eventType}</div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
        <div className="video-assets-actions">
          <button type="button" className="video-assets-cancel" onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className="video-assets-select" onClick={onConfirm}>
            Select
          </button>
        </div>
      </div>
    </div>
  );
}

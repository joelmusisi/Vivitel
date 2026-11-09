import "./LiveRibbon.css";

export type LiveRibbonItem = {
  text: string;
  /** Extra class, e.g. a coloured left edge for a status count. */
  className?: string;
  tone?: "up" | "down" | "warn";
  /** Device rows use the monospaced style; status counts do not. */
  device?: boolean;
  active?: boolean;
  onClick?: () => void;
};

type LiveRibbonProps = {
  items: LiveRibbonItem[];
  label: string;
  title?: string;
  variant?: "light" | "navy";
};

/** Bottom ribbon: content scrolls right to left and pauses on hover or focus. */
export default function LiveRibbon({ items, label, title, variant = "light" }: LiveRibbonProps) {
  return (
    <div className={`live-ribbon live-ribbon-${variant}`} role="group" aria-label={label} title={title}>
      <span className="live-ribbon-badge">LIVE</span>
      <div className="live-ribbon-viewport">
        <div className="live-ribbon-track" style={{ animationDuration: `${Math.max(30, items.length * 6)}s` }}>
          {[0, 1].map((copy) => (
            <div className="live-ribbon-group" key={copy} aria-hidden={copy === 1}>
              {items.map((item, index) => {
                const className = [
                  "live-ribbon-item",
                  item.device ? "live-ribbon-device" : "",
                  item.tone ? `live-ribbon-${item.tone}` : "",
                  item.active ? "is-active" : "",
                  item.className ?? ""
                ]
                  .filter(Boolean)
                  .join(" ");
                return item.onClick ? (
                  <button
                    key={index}
                    type="button"
                    tabIndex={copy === 1 ? -1 : 0}
                    className={`${className} is-clickable`}
                    onClick={item.onClick}
                  >
                    {item.text}
                  </button>
                ) : (
                  <span key={index} className={className}>
                    {item.text}
                  </span>
                );
              })}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

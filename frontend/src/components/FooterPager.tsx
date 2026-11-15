import { createPortal } from "react-dom";
import { usePageStatusRightSlot } from "../utils/pageRefresh";

/**
 * Page numbers "‹ [current] total ›" at the bottom right of the page (in the status bar).
 * Pages keep their own paging state; this only shows it.
 */
export default function FooterPager({
  page,
  pageCount,
  onPage,
  meta
}: {
  /** 1-based current page. */
  page: number;
  pageCount: number;
  onPage: (page: number) => void;
  /** Optional short text before the pager, e.g. "1–50 of 1,234". */
  meta?: string;
}) {
  const slot = usePageStatusRightSlot();
  if (!slot) return null;
  const total = Math.max(1, Math.floor(pageCount));
  const current = Math.min(Math.max(1, Math.floor(page)), total);
  return createPortal(
    <>
      {meta ? <span className="footer-pager-meta">{meta}</span> : null}
      <nav className="footer-pager" aria-label="Pages">
        <button type="button" aria-label="Previous page" disabled={current <= 1} onClick={() => onPage(current - 1)}>
          ‹
        </button>
        <span className="footer-pager-current" aria-current="page">
          {current}
        </span>
        <span className="footer-pager-total" title={`${total} pages`}>
          {total}
        </span>
        <button type="button" aria-label="Next page" disabled={current >= total} onClick={() => onPage(current + 1)}>
          ›
        </button>
      </nav>
    </>,
    slot
  );
}

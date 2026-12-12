import type { ReactNode } from "react";

/** One line-icon family for the Video Gallery: same grid, same stroke, coloured by the surrounding text. */
const SHAPES = {
  calendar: <><rect x="3.5" y="5" width="17" height="15.5" rx="3" /><path d="M8 3v4M16 3v4M3.5 10h17" /><path d="M8 14h2.5M8 17h5" /></>,
  assets: <><path d="M3 7.5A1.5 1.5 0 0 1 4.5 6H13v10.5H3z" /><path d="M13 9.5h4l4 4v3h-8z" /><circle cx="7" cy="17.5" r="2" fill="var(--video-icon-fill, #fff)" /><circle cx="17" cy="17.5" r="2" fill="var(--video-icon-fill, #fff)" /></>,
  driver: <><circle cx="12" cy="8" r="4" /><path d="M4.5 20.5c.6-4 3.7-6 7.5-6s6.900 2 7.5 6" /></>,
  event: <><path d="M6 10a6 6 0 0 1 12 0c0 5 2 6.5 2 6.5H4S6 15 6 10z" /><path d="M10 19.5a2.2 2.2 0 0 0 4 0" /><path d="M12 8v3.5M12 13.800v.1" /></>,
  location: <><path d="M12 21.5s7-6.300 7-11.5a7 7 0 1 0-14 0c0 5.2 7 11.5 7 11.5z" /><circle cx="12" cy="10" r="2.6" /></>,
  camera: <><rect x="2.5" y="6" width="13" height="12" rx="3" /><path d="M15.5 10.5l6-3.5v10l-6-3.5" /></>,
  chevron: <path d="M6 9l6 6 6-6" />,
  back: <path d="M19 12H5m6-6l-6 6 6 6" />,
  play: <path d="M8 5.5v13l10.5-6.5z" fill="currentColor" />,
  expand: <path d="M9 4H4v5M15 4h5v5M9 20H4v-5M15 20h5v-5" />,
  download: <path d="M12 4v11m-5-5l5 5 5-5M5 20h14" />,
  close: <path d="M6 6l12 12M18 6L6 18" />
} satisfies Record<string, ReactNode>;

export type VideoGalleryIconName = keyof typeof SHAPES;

export default function VideoGalleryIcon({ name, size = 18 }: { name: VideoGalleryIconName; size?: number }) {
  return (
    <svg
      className="video-svg-icon"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {SHAPES[name]}
    </svg>
  );
}

import { useEffect, useRef, useState } from "react";
import { createLoadSlots } from "../utils/loadSlots";

const acquireSlot = createLoadSlots(3);
/** A clip that does not answer must not hold up the others. */
const LOAD_TIMEOUT_MS = 20_000;
/** The camera server is sometimes too busy to answer the first time. */
const MAX_TRIES = 2;

/**
 * First picture of a clip. The video is opened only while the card is near the screen, a few at a
 * time, and closed again when it is scrolled away: a page can list hundreds of clips.
 */
export default function ClipThumbnail({ src, poster }: { src: string; poster?: string }) {
  const frame = useRef<HTMLDivElement | null>(null);
  const video = useRef<HTMLVideoElement | null>(null);
  const release = useRef<(() => void) | null>(null);
  const [open, setOpen] = useState(false);
  const [failures, setFailures] = useState(0);
  const failed = failures >= MAX_TRIES;
  const fail = () => setFailures((count) => count + 1);

  useEffect(() => {
    const node = frame.current;
    if (!node || failed) return;
    let timer = 0;
    const close = () => {
      window.clearTimeout(timer);
      release.current?.();
      release.current = null;
      const player = video.current;
      if (player) {
        // Removing the element alone does not stop its download.
        player.removeAttribute("src");
        player.load();
        video.current = null;
      }
      setOpen(false);
    };
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries[entries.length - 1].isIntersecting) {
          close();
          return;
        }
        if (release.current) return;
        release.current = acquireSlot(() => {
          setOpen(true);
          timer = window.setTimeout(() => {
            if (video.current && video.current.readyState < 2) fail();
          }, LOAD_TIMEOUT_MS);
        });
      },
      { rootMargin: "150px" }
    );
    observer.observe(node);
    return () => {
      observer.disconnect();
      close();
    };
    // A failure runs this again, which puts the clip at the back of the queue for its next try.
  }, [src, failures]);

  return (
    <div ref={frame} style={{ width: "100%", height: "100%" }}>
      {open && !failed ? (
        <video
          ref={(player) => {
            // Kept after removal, so its download can still be stopped when the card goes away.
            if (player) video.current = player;
          }}
          src={`${src}${src.includes("#") ? "" : "#t=0.5"}`}
          poster={poster}
          preload="metadata"
          muted
          playsInline
          style={{ width: "100%", height: "100%", objectFit: "cover", pointerEvents: "none" }}
          onLoadedData={() => release.current?.()}
          onError={fail}
        />
      ) : poster ? (
        <img src={poster} loading="lazy" alt="Preview" style={{ width: "100%", height: "100%", objectFit: "cover" }} />
      ) : null}
    </div>
  );
}

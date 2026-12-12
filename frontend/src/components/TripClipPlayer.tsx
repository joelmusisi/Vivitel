import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { notificationDisplayName } from "../utils/notificationDisplayName";
import { clipChannelName, momentPanes, type ClipMoment } from "../utils/tripTimelineClips";
import { timeZoneShortName } from "../utils/api";
import { saveClip } from "../utils/saveClip";
import StampedVideo from "./StampedVideo";
import VideoGalleryIcon from "./VideoGalleryIcon";

/**
 * Replay of one notification's camera recording: every channel side by side (videos, or the
 * photo when only a photo was saved), with play/stop for all, high-res request and save.
 */
export default function TripClipPlayer(props: {
  moment: ClipMoment;
  timeZone: string;
  /** Speed at that moment, when the trip data has it. */
  speedKph?: number | null;
  onClose: () => void;
  onRequestHighRes: (moment: ClipMoment) => void;
}) {
  const { moment, timeZone, speedKph, onClose, onRequestHighRes } = props;
  const videoRefs = useRef<Record<string, HTMLVideoElement | null>>({});
  const panes = momentPanes(moment);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !document.fullscreenElement) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const when = new Date(moment.atMs);
  const dateText = when.toLocaleDateString("en-GB", { timeZone, day: "2-digit", month: "long", year: "numeric" });
  const timeText = when.toLocaleTimeString("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
  const name = notificationDisplayName(moment.names[0] ?? "Camera recording");
  const videos = () => Object.values(videoRefs.current).filter((video): video is HTMLVideoElement => Boolean(video));

  type Clip = NonNullable<(typeof panes)[number]["video"]>;
  const stampOf = (clip: Clip) => ({
    registration: clip.plate || clip.deviceId,
    timeZone,
    zoneName: timeZoneShortName(timeZone, new Date(clip.atMs || moment.atMs))
  });
  const readyVideos = panes.flatMap((pane, index) =>
    pane.video && !pane.video.failed && pane.video.url ? [{ clip: pane.video, label: clipChannelName(pane.channel, index) }] : []
  );
  const [saving, setSaving] = useState(false);
  /** One after the other: writing the stamp takes the whole processor. */
  const save = async (wanted: Array<{ clip: Clip; label: string }>) => {
    setSaving(true);
    for (const { clip, label } of wanted) await saveClip(clip, label, stampOf(clip));
    setSaving(false);
  };
  const downloadButton = (clip: Clip, label: string) => (
    <button
      type="button"
      aria-label={`Download ${label}`}
      title={`Download ${label}`}
      disabled={saving}
      onClick={() => void save([{ clip, label }])}
      style={{ position: "absolute", top: 8, right: 8, zIndex: 2, width: 30, height: 30, border: 0, borderRadius: 8, display: "flex", alignItems: "center", justifyContent: "center", background: "rgba(17,17,17,.75)", color: "#fff", cursor: saving ? "wait" : "pointer" }}
    >
      <VideoGalleryIcon name="download" size={16} />
    </button>
  );

  return createPortal(
    <div className="tt-clip-overlay" role="dialog" aria-modal="true" aria-label="Replay video" onClick={onClose}>
      <div className="tt-clip-card" onClick={(event) => event.stopPropagation()}>
        <div className="tt-clip-header">
          <span>
            Replay video from {name} that occurred on {dateText} {timeText} ({timeZoneShortName(timeZone, when)}).
            {typeof speedKph === "number" && Number.isFinite(speedKph) ? ` Returned value ${Math.round(speedKph)} km/h` : ""}
          </span>
          <button type="button" className="tt-clip-x" aria-label="Close" onClick={onClose}>×</button>
        </div>
        <div className="tt-clip-panes" style={{ ["--tt-clip-cols" as string]: String(Math.max(1, Math.min(panes.length, 3))) }}>
          {panes.length === 0 && <div className="tt-clip-pane is-empty"><span className="tt-clip-message">No video or photo was saved for this notification.</span></div>}
          {panes.map((pane, index) => {
            const label = clipChannelName(pane.channel, index);
            const video = pane.video;
            const key = video?.id ?? pane.photo?.id ?? `pane-${index}`;
            if (video && !video.failed && video.url) {
              return (
                <div className="tt-clip-pane" key={key}>
                  <span className="tt-clip-label">{label}</span>
                  {downloadButton(video, label)}
                  <StampedVideo
                    {...stampOf(video)}
                    videoRef={(node) => {
                      videoRefs.current[key] = node;
                    }}
                    src={video.url}
                    poster={pane.photo?.url}
                    controls
                    preload="metadata"
                    playsInline
                  />
                </div>
              );
            }
            if (pane.photo?.url) {
              return (
                <div className="tt-clip-pane" key={key}>
                  <span className="tt-clip-label">{label}</span>
                  {downloadButton(pane.photo, `${label} photo`)}
                  <img src={pane.photo.url} alt={`${label} photo`} />
                  {video?.failed && <span className="tt-clip-note">The video clip upload to the server has failed.</span>}
                </div>
              );
            }
            if (!video) {
              return (
                <div className="tt-clip-pane is-dark" key={key}>
                  <span className="tt-clip-label">{label}</span>
                  <span className="tt-clip-message">No video was saved for this camera view.</span>
                </div>
              );
            }
            const waiting = !video.failed && !video.url;
            return (
              <div className="tt-clip-pane is-dark" key={key}>
                <span className="tt-clip-label">{label}</span>
                <span className="tt-clip-message">
                  {waiting ? "Waiting for the camera to upload this video." : "The video clip upload to the server has failed."}
                </span>
              </div>
            );
          })}
        </div>
        <div className="tt-clip-footer">
          <button type="button" className="tt-clip-ctrl" aria-label="Play all" title="Play all" onClick={() => videos().forEach((video) => void video.play().catch(() => undefined))}>
            <svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z" /></svg>
          </button>
          <button
            type="button"
            className="tt-clip-ctrl"
            aria-label="Stop all"
            title="Stop all"
            onClick={() => videos().forEach((video) => {
              video.pause();
              video.currentTime = 0;
            })}
          >
            <svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor" aria-hidden="true"><path d="M6 6h12v12H6z" /></svg>
          </button>
          <span className="tt-clip-sep" aria-hidden="true" />
          <button type="button" className="tt-clip-action" onClick={() => onRequestHighRes(moment)}>Request high-res video</button>
          <button type="button" className="tt-clip-action" onClick={() => void save(readyVideos)} disabled={saving || !readyVideos.length}>{saving ? "Saving…" : "Save videos"}</button>
          <span style={{ flex: 1 }} />
          <button type="button" className="tt-clip-close" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>,
    document.body
  );
}

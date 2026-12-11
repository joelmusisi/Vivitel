import { useEffect, useRef, useState, type VideoHTMLAttributes } from "react";
import VideoGalleryIcon from "./VideoGalleryIcon";
import { drawStamp, loadVideoStamp, type VideoStamp } from "../utils/videoStamp";

type Props = VideoHTMLAttributes<HTMLVideoElement> & {
  src: string;
  registration: string;
  timeZone: string;
  zoneName: string;
  videoRef?: (node: HTMLVideoElement | null) => void;
};

/** A camera video with registration, speed and time on the picture, also when maximised. */
export default function StampedVideo({ src, registration, timeZone, zoneName, videoRef, style, ...rest }: Props) {
  const frame = useRef<HTMLDivElement | null>(null);
  const video = useRef<HTMLVideoElement | null>(null);
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const [stamp, setStamp] = useState<VideoStamp | null>(null);
  const [maximised, setMaximised] = useState(false);

  useEffect(() => {
    let open = true;
    setStamp(null);
    void loadVideoStamp(src, { registration, timeZone, zoneName }).then((loaded) => open && setStamp(loaded));
    return () => {
      open = false;
    };
  }, [src, registration, timeZone, zoneName]);

  useEffect(() => {
    const changed = () => setMaximised(Boolean(frame.current) && document.fullscreenElement === frame.current);
    document.addEventListener("fullscreenchange", changed);
    return () => document.removeEventListener("fullscreenchange", changed);
  }, []);

  useEffect(() => {
    if (!stamp) return;
    const draw = () => {
      const [player, layer] = [video.current, canvas.current];
      const context = layer?.getContext("2d");
      if (!player?.videoWidth || !layer || !context) return;
      const sharp = window.devicePixelRatio || 1;
      const [width, height] = [player.clientWidth, player.clientHeight];
      if (layer.width !== Math.round(width * sharp) || layer.height !== Math.round(height * sharp)) {
        layer.width = Math.round(width * sharp);
        layer.height = Math.round(height * sharp);
      }
      // The picture sits in the middle of the player, with bars on two sides.
      const scale = Math.min(width / player.videoWidth, height / player.videoHeight);
      const [pictureWidth, pictureHeight] = [player.videoWidth * scale, player.videoHeight * scale];
      context.setTransform(1, 0, 0, 1, 0, 0);
      context.clearRect(0, 0, layer.width, layer.height);
      context.setTransform(sharp, 0, 0, sharp, ((width - pictureWidth) / 2) * sharp, ((height - pictureHeight) / 2) * sharp);
      drawStamp(context, stamp, player.currentTime, pictureWidth, pictureHeight);
    };
    draw();
    const timer = window.setInterval(draw, 200);
    return () => window.clearInterval(timer);
  }, [stamp]);

  const maximise = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else if (frame.current?.requestFullscreen) void frame.current.requestFullscreen();
    // An iPhone only maximises the video itself.
    else (video.current as unknown as { webkitEnterFullscreen?: () => void } | null)?.webkitEnterFullscreen?.();
  };

  return (
    <div ref={frame} style={{ position: "relative", background: "#000", ...(maximised ? { display: "flex", alignItems: "center" } : {}) }}>
      <video
        {...rest}
        ref={(node) => {
          video.current = node;
          videoRef?.(node);
        }}
        src={src}
        // The player's own button would maximise the video without its stamp.
        controlsList="nofullscreen nodownload"
        disablePictureInPicture
        onDoubleClick={maximise}
        style={{ ...style, ...(maximised ? { width: "100%", height: "100%", maxHeight: "none" } : {}) }}
      />
      <canvas ref={canvas} aria-hidden="true" style={{ position: "absolute", inset: 0, width: "100%", height: "100%", pointerEvents: "none" }} />
      <button
        type="button"
        aria-label={maximised ? "Make smaller" : "Maximise"}
        title={maximised ? "Make smaller (Esc)" : "Maximise (Esc to exit)"}
        onClick={maximise}
        style={{ position: "absolute", top: 8, left: 8, width: 30, height: 30, border: 0, borderRadius: 8, background: "rgba(17,17,17,.75)", color: "#fff", cursor: "pointer", fontSize: 16 }}
      >
        <VideoGalleryIcon name="expand" size={16} />
      </button>
    </div>
  );
}

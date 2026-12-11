/** Registration, speed and time on the picture of a camera video: drawn over the player, and into every saved file. */
export type VideoStamp = { registration: string; fromMs: number; speeds: Array<{ at: number; kph: number }>; timeZone: string; zoneName: string };

/** Only Vivi's own camera videos carry the data for a stamp. */
export const canStamp = (url: string) => /\/camera\/clip\/[^/?#]+/.test(url);

export async function loadVideoStamp(url: string, input: Pick<VideoStamp, "registration" | "timeZone" | "zoneName">): Promise<VideoStamp | null> {
  if (!canStamp(url)) return null;
  try {
    const address = new URL(url.split("#")[0]);
    address.searchParams.set("stamp", "1");
    const response = await fetch(address.toString());
    const body = response.ok ? await response.json() : null;
    if (!Number.isFinite(Number(body?.fromMs))) return null;
    return { ...input, fromMs: Number(body.fromMs), speeds: Array.isArray(body.speeds) ? body.speeds : [] };
  } catch {
    return null;
  }
}

/** The last speed the vehicle reported, unless that was over a minute before. */
export function speedAt(speeds: VideoStamp["speeds"], seconds: number): number | null {
  const last = speeds.filter((point) => point.at <= seconds).pop() ?? speeds.find((point) => point.at - seconds <= 5);
  return last && seconds - last.at <= 60 ? last.kph : null;
}

export function stampText(stamp: VideoStamp, seconds: number): string {
  const at = new Date(stamp.fromMs + seconds * 1000);
  const time = new Intl.DateTimeFormat("en-GB", { timeZone: stamp.timeZone, day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).format(at).replace(",", "");
  const kph = speedAt(stamp.speeds, seconds);
  return [stamp.registration, ...(kph === null ? [] : [`${kph} km/h`]), [time, stamp.zoneName].filter(Boolean).join(" ")].filter(Boolean).join("   ");
}

type Painter = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** Upper right, under the speed the camera writes itself: the buttons of the player cover the bottom of the picture. */
export function drawStamp(context: Painter, stamp: VideoStamp, seconds: number, width: number, height: number) {
  const size = Math.max(9, Math.round(height * 0.036));
  const label = stampText(stamp, seconds);
  context.save();
  context.font = `700 ${size}px Arial, Helvetica, sans-serif`;
  context.textBaseline = "middle";
  context.textAlign = "right";
  const x = width - size * 0.9;
  const y = height * 0.15;
  context.fillStyle = "rgba(0,0,0,.45)";
  context.fillRect(x - context.measureText(label).width - size * 0.5, y - size * 0.85, context.measureText(label).width + size, size * 1.7);
  context.fillStyle = "#fff";
  context.fillText(label, x, y);
  context.restore();
}

/** The same video with the stamp in its picture. Throws where the browser cannot make video. */
export async function stampVideo(file: Blob, stamp: VideoStamp): Promise<Blob> {
  const { ALL_FORMATS, BlobSource, BufferTarget, Conversion, Input, Mp4OutputFormat, Output } = await import("mediabunny");
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  try {
    const length = await input.computeDuration();
    const target = new BufferTarget();
    const output = new Output({ format: new Mp4OutputFormat(), target });
    let canvas: OffscreenCanvas | null = null;
    const conversion = await Conversion.init({
      input,
      output,
      video: {
        codec: "avc",
        // More than the camera used, so that writing the picture again does not cost detail.
        bitrate: Math.round(Math.min(16e6, Math.max(6e6, ((file.size * 8) / Math.max(1, length)) * 1.3))),
        forceTranscode: true,
        process: (sample) => {
          canvas ??= new OffscreenCanvas(sample.displayWidth, sample.displayHeight);
          const context = canvas.getContext("2d")!;
          sample.draw(context, 0, 0, canvas.width, canvas.height);
          drawStamp(context, stamp, sample.timestamp, canvas.width, canvas.height);
          return canvas;
        }
      }
    });
    // Without this a picture the browser cannot encode would be left out, and only the sound saved.
    if (!conversion.isValid || conversion.discardedTracks.some((entry) => entry.track.isVideoTrack())) throw new Error("This browser cannot write on videos.");
    await conversion.execute();
    if (!target.buffer) throw new Error("The stamped video is empty.");
    return new Blob([target.buffer], { type: "video/mp4" });
  } finally {
    input.dispose();
  }
}

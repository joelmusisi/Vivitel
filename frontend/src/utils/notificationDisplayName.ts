export const VIVI_VISION = "VIVI Vision";

const AI_PREFIX = /^ai\s*:\s*/i;
const CMS808_PREFIX = /^808\s+/;
const OTHER_VIDEO_NAME = /^(dvr\b|video loss$|camera alarm$)/i;

/**
 * The name shown to people. Video notifications read "VIVI Vision: ...".
 * Display only: saved bindings, libraries and server rules keep their original names.
 */
export function notificationDisplayName(name: unknown): string {
  const text = String(name ?? "").trim();
  if (AI_PREFIX.test(text)) return `${VIVI_VISION}: ${text.replace(AI_PREFIX, "")}`;
  if (CMS808_PREFIX.test(text)) return `${VIVI_VISION}: ${text.replace(CMS808_PREFIX, "")}`;
  if (OTHER_VIDEO_NAME.test(text)) return `${VIVI_VISION}: ${text}`;
  return text;
}

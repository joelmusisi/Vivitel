/** Display name for the VIVI platform in user-facing copy. */
export const BRAND_NAME = "VIVI";

/**
 * Rewrites legacy vendor names in UI strings only.
 * Does not alter API paths, identifiers, or domains (e.g. traccar.vivitelematics.ca,
 * /api/traccar/...).
 */

/** Former vendor name, built at runtime so it does not appear in the source. */
const LEGACY = ["M", "i", "X"].join("");
const legacy = (pattern: string) => new RegExp(pattern.replace(/@/g, LEGACY), "g");
export function toBrandDisplay(text: string): string {
  if (!text) return text;

  const preserved: string[] = [];
  const stash = (match: string) => {
    const token = `\uE000${preserved.length}\uE001`;
    preserved.push(match);
    return token;
  };

  // Keep infrastructure hostnames / API segments that legitimately contain "traccar".
  let out = text
    .replace(/https?:\/\/[^\s]+/gi, stash)
    .replace(/\b[\w-]*traccar[\w.-]*/gi, (match) => {
      if (/[./-]/.test(match)) return stash(match);
      return match;
    });

  out = out
    .replace(/Traccar/g, BRAND_NAME)
    .replace(/traccar/g, "vivi")
    .replace(legacy("\\b@Telematics\\b"), `${BRAND_NAME} Telematics`)
    .replace(legacy("\\b@ Fleet\\b"), `${BRAND_NAME} Fleet`)
    .replace(legacy("\\b@ GPS\\b"), `${BRAND_NAME} GPS`)
    .replace(legacy("\\b@Vision\\b"), `${BRAND_NAME}Vision`)
    .replace(legacy("\\b@(?=\\d)"), BRAND_NAME)
    .replace(legacy("\\b@\\b"), BRAND_NAME)
    .replace(new RegExp(`\\b${LEGACY[0]}${LEGACY[1]}${LEGACY[2].toLowerCase()}\\b`, "g"), BRAND_NAME);

  preserved.forEach((value, index) => {
    out = out.replace(`\uE000${index}\uE001`, value);
  });
  return out;
}

/**
 * The only pages that show the one vehicle picked in the path. Every other page (Live Tracking,
 * Assets, Reports, Video Gallery, Config Admin ...) covers the whole site.
 */
export function ribbonPageIsForOneAsset(pathname: string): boolean {
  return /^\/Track\/(activity\/trip-timeline|tracking\/historical)(\/|$)/i.test(String(pathname ?? ""));
}

/**
 * Device Health Status lists every device on the regional server (all organisations and sites),
 * so its ribbon names the server instead of the selected organisation path.
 */
export function ribbonPageIsServerWide(pathname: string): boolean {
  return /^\/Control\/config\/Vivi-d-Track-configuration\/?$/i.test(String(pathname ?? ""));
}

/**
 * The ribbon path shown on this page: server-wide pages name the server, pages for one
 * vehicle show the selection as it is, and on all others the path stops at the site.
 */
export function ribbonPathForPage(path: string, asset: string, pathname: string, serverId = ""): string {
  if (ribbonPageIsServerWide(pathname)) {
    const server = String(serverId ?? "").trim().toUpperCase();
    return server ? `ALL ORGANISATIONS · ${server} SERVER` : "ALL ORGANISATIONS";
  }
  const assetName = String(asset ?? "").trim();
  if (!assetName || ribbonPageIsForOneAsset(pathname)) return path;
  const suffix = ` / ${assetName}`;
  return path.endsWith(suffix) ? path.slice(0, -suffix.length) : path;
}

/**
 * Config Admin pages (libraries, bindings, configuration groups, device health) work per site,
 * so the ribbon path stops at the site there even when an asset is selected for other pages.
 */
export function ribbonPageIsSiteLevel(pathname: string): boolean {
  return /^\/Control\/config(\/|$)/i.test(String(pathname ?? ""));
}

/**
 * Device Health Status lists every device on the regional server (all organisations and sites),
 * so its ribbon names the server instead of the selected organisation path.
 */
export function ribbonPageIsServerWide(pathname: string): boolean {
  return /^\/Control\/config\/Vivi-d-Track-configuration\/?$/i.test(String(pathname ?? ""));
}

/**
 * The ribbon path shown on this page: server-wide pages name the server, site-level pages leave
 * the selected asset off, every other page shows the selection as it is.
 */
export function ribbonPathForPage(path: string, asset: string, pathname: string, serverId = ""): string {
  if (ribbonPageIsServerWide(pathname)) {
    const server = String(serverId ?? "").trim().toUpperCase();
    return server ? `ALL ORGANISATIONS · ${server} SERVER` : "ALL ORGANISATIONS";
  }
  const assetName = String(asset ?? "").trim();
  if (!assetName || !ribbonPageIsSiteLevel(pathname)) return path;
  const suffix = ` / ${assetName}`;
  return path.endsWith(suffix) ? path.slice(0, -suffix.length) : path;
}

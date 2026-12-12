/**
 * Config Admin pages (libraries, bindings, configuration groups, device health) work per site,
 * so the ribbon path stops at the site there even when an asset is selected for other pages.
 */
export function ribbonPageIsSiteLevel(pathname: string): boolean {
  return /^\/Control\/config(\/|$)/i.test(String(pathname ?? ""));
}

/** The ribbon path shown on this page: the selected asset is left off on site-level pages. */
export function ribbonPathForPage(path: string, asset: string, pathname: string): string {
  const assetName = String(asset ?? "").trim();
  if (!assetName || !ribbonPageIsSiteLevel(pathname)) return path;
  const suffix = ` / ${assetName}`;
  return path.endsWith(suffix) ? path.slice(0, -suffix.length) : path;
}

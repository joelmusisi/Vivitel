/**
 * The report setup a favourite or subscription keeps, so opening or running it later
 * restores the same report, dates, database, sites and assets/drivers.
 */

export type SavedReportDatePreset = "today" | "yesterday" | "last7" | "last30" | "custom";

export type SavedReportConfig = {
  category: string;
  report: string;
  datePreset: SavedReportDatePreset;
  /** Only meaningful for a custom range; presets are re-resolved when the report runs. */
  customFrom?: string;
  customTo?: string;
  basis: "asset" | "driver";
  database: string;
  sites: string[];
  scopeItems: string[];
  outputMode?: "detailed" | "summary";
  notificationTypes?: string[];
};

const DATE_PRESET_LABELS: Record<SavedReportDatePreset, string> = {
  today: "Today",
  yesterday: "Yesterday",
  last7: "Last 7 Days",
  last30: "Last 30 Days",
  custom: "Custom"
};

const asStringList = (value: unknown) =>
  Array.isArray(value)
    ? Array.from(new Set(value.map((item) => String(item ?? "").trim()).filter(Boolean)))
    : [];

/** Reads a stored config defensively; `null` when the saved item predates configs or is malformed. */
export function normalizeSavedReportConfig(value: unknown): SavedReportConfig | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const category = String(raw.category ?? "").trim();
  const report = String(raw.report ?? "").trim();
  if (!category || !report) return null;
  const preset = String(raw.datePreset ?? "") as SavedReportDatePreset;
  const datePreset: SavedReportDatePreset = preset in DATE_PRESET_LABELS ? preset : "last7";
  const config: SavedReportConfig = {
    category,
    report,
    datePreset,
    basis: raw.basis === "driver" ? "driver" : "asset",
    database: String(raw.database ?? "").trim(),
    sites: asStringList(raw.sites),
    scopeItems: asStringList(raw.scopeItems)
  };
  if (datePreset === "custom") {
    const from = String(raw.customFrom ?? "").trim();
    const to = String(raw.customTo ?? "").trim();
    if (from && to) {
      config.customFrom = from;
      config.customTo = to;
    } else {
      config.datePreset = "last7";
    }
  }
  if (raw.outputMode === "detailed" || raw.outputMode === "summary") config.outputMode = raw.outputMode;
  const notificationTypes = asStringList(raw.notificationTypes);
  if (notificationTypes.length) config.notificationTypes = notificationTypes;
  return config;
}

const countLabel = (count: number, singular: string, plural: string) =>
  `${count} ${count === 1 ? singular : plural}`;

/** Who the saved report covers, e.g. "MMULU COMPANY · 12 assets" or "All sites · All drivers". */
export function describeSavedReportScope(config: SavedReportConfig): string {
  const sites = config.sites.length === 0
    ? "All sites"
    : config.sites.length === 1
      ? config.sites[0]
      : countLabel(config.sites.length, "site", "sites");
  const noun = config.basis === "driver" ? ["driver", "drivers"] : ["asset", "assets"];
  const items = config.scopeItems.length === 0
    ? `All ${noun[1]}`
    : config.scopeItems.length === 1
      ? config.scopeItems[0]
      : countLabel(config.scopeItems.length, noun[0], noun[1]);
  return [config.database, sites, items].filter(Boolean).join(" · ");
}

/** The date range as shown in lists: preset name, or the fixed custom range. */
export function describeSavedReportDates(
  config: SavedReportConfig,
  formatDateTime: (value: string) => string = (value) => value
): string {
  if (config.datePreset === "custom" && config.customFrom && config.customTo) {
    return `${formatDateTime(config.customFrom)} to ${formatDateTime(config.customTo)}`;
  }
  return DATE_PRESET_LABELS[config.datePreset];
}

/** Short summary line for favourites/subscriptions lists. */
export function describeSavedReportConfig(
  config: SavedReportConfig,
  formatDateTime?: (value: string) => string
): string {
  return [describeSavedReportDates(config, formatDateTime), describeSavedReportScope(config)].join(" · ");
}

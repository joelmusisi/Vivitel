/**
 * CMSV6 companies ("organisations" in the vendor API) mirrored from the VIVI hierarchy.
 *
 * VIVI dealer → organisation → database → site maps onto a company tree under one
 * VIVI root company. Links are stored by company id, never by name: CMSV6 company names
 * are free text that changes and collides.
 */

export type Cmsv6CompanyLevel = "root" | "dealer" | "organisation" | "database" | "site";

export const CMSV6_COMPANY_LEVELS: Cmsv6CompanyLevel[] = ["root", "dealer", "organisation", "database", "site"];

/** "created": VIVI made it with mergeCompany. "linked": the user picked or confirmed it. */
export type Cmsv6CompanyOrigin = "created" | "linked";

/** The company a site's standalone cameras sit under, kept in the site's CMSV6 config. */
export type Cmsv6CompanyLink = {
  companyId: number;
  /** Last name VIVI saw or set. Display only; never used to find the company. */
  companyName: string;
  parentId: number;
  /** Company ids from the account's top company down to companyId (inclusive). */
  chain: number[];
  origin: Cmsv6CompanyOrigin;
  /** Master account VIVI created the company with (created companies only). */
  account?: string;
  /** VIVI hierarchy site id at link time; lets a rename find the right link. */
  viviSiteId?: string;
  linkedAt: string;
  updatedAt: string;
};

const textOf = (value: unknown) => String(value ?? "").trim();

export const cmsv6CompanyIdOf = (value: unknown): number => {
  const id = Number(textOf(value));
  return Number.isFinite(id) && id > 0 ? Math.trunc(id) : 0;
};

export function normalizeCmsv6CompanyLink(raw: unknown): Cmsv6CompanyLink | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const row = raw as Record<string, unknown>;
  const companyId = cmsv6CompanyIdOf(row.companyId);
  if (!companyId) return undefined;
  const chain = (Array.isArray(row.chain) ? row.chain : []).map(cmsv6CompanyIdOf).filter(Boolean);
  const now = new Date().toISOString();
  return {
    companyId,
    companyName: textOf(row.companyName),
    parentId: cmsv6CompanyIdOf(row.parentId),
    chain: chain.length && chain[chain.length - 1] === companyId ? chain : [...chain.filter((id) => id !== companyId), companyId],
    origin: row.origin === "created" ? "created" : "linked",
    ...(textOf(row.account) ? { account: textOf(row.account) } : {}),
    ...(textOf(row.viviSiteId) ? { viviSiteId: textOf(row.viviSiteId) } : {}),
    linkedAt: textOf(row.linkedAt) || now,
    updatedAt: textOf(row.updatedAt) || now
  };
}

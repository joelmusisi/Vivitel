import { callCmsv6 } from "./api";

/** CMSV6 company tree mirrored from the VIVI hierarchy (off ZA). See backend companyLink.ts. */

export type Cmsv6CompanyLevel = "root" | "dealer" | "organisation" | "database" | "site";

export type Cmsv6Company = { id: number; name: string; parentId: number };

export type Cmsv6CompanyLink = {
  companyId: number;
  companyName: string;
  parentId: number;
  chain: number[];
  origin: "created" | "linked";
  linkedAt: string;
  updatedAt: string;
};

export type Cmsv6PlanStep = {
  level: Cmsv6CompanyLevel;
  viviId: string;
  name: string;
  status: "registered" | "suggested" | "ambiguous" | "create" | "choose-top";
  companyId?: number;
  candidates: Cmsv6Company[];
};

export type Cmsv6CompanyState = {
  ok: boolean;
  link: Cmsv6CompanyLink | null;
  linkVisible?: boolean | null;
  canManage: boolean;
  rootName?: string;
  path?: Array<{ level: Cmsv6CompanyLevel; id: string; name: string }> | null;
  companies?: Cmsv6Company[];
  plan?: { topCompanyId: number | null; topCandidates: Cmsv6Company[]; steps: Cmsv6PlanStep[] } | null;
  listError?: string;
  error?: string;
};

export type Cmsv6CompanyOutcome = {
  ok: boolean;
  code?: string;
  error?: string;
  level?: Cmsv6CompanyLevel;
  candidates?: Cmsv6Company[];
  link?: Cmsv6CompanyLink | null;
  steps?: Array<{ level: Cmsv6CompanyLevel; companyId: number; action: "kept" | "linked" | "created" }>;
};

export type Cmsv6VehicleMoves = {
  ok: boolean;
  code?: string;
  error?: string;
  companyName?: string;
  moves?: Array<{ vehiIdno: string; devIdno: string; fromCompanyId: number }>;
  moved?: string[];
  failed?: Array<{ vehiIdno: string; message: string }>;
  alreadyThere?: number;
};

const post = <T>(path: string, body: Record<string, unknown>) =>
  callCmsv6<T>(path, { method: "POST", body: JSON.stringify(body) });

export const getCmsv6Company = (topCompanyId?: number | null) =>
  callCmsv6<Cmsv6CompanyState>(topCompanyId ? `/cmsv6/company?topCompanyId=${topCompanyId}` : "/cmsv6/company");

export const createCmsv6CompanyTree = (accept: Partial<Record<Cmsv6CompanyLevel, number>>, topCompanyId?: number | null) =>
  post<Cmsv6CompanyOutcome>("/cmsv6/company/create", { accept, ...(topCompanyId ? { topCompanyId } : {}) });

export const linkCmsv6Company = (companyId: number) => post<Cmsv6CompanyOutcome>("/cmsv6/company/link", { companyId });

export const unlinkCmsv6Company = () => post<Cmsv6CompanyOutcome>("/cmsv6/company/unlink", {});

export const moveCmsv6SiteVehicles = (apply: boolean) => post<Cmsv6VehicleMoves>("/cmsv6/company/vehicles", { apply });

export const CMSV6_LEVEL_LABEL: Record<Cmsv6CompanyLevel, string> = {
  root: "VIVI root",
  dealer: "Dealer",
  organisation: "Organisation",
  database: "Database",
  site: "Site"
};

/** Companies as an indented list (parent before children), for the picker. */
export function cmsv6CompanyOptions(companies: Cmsv6Company[]): Array<{ id: number; label: string }> {
  const ids = new Set(companies.map((row) => row.id));
  const children = new Map<number, Cmsv6Company[]>();
  for (const row of companies) {
    const parent = row.parentId && ids.has(row.parentId) ? row.parentId : 0;
    children.set(parent, [...(children.get(parent) ?? []), row]);
  }
  const out: Array<{ id: number; label: string }> = [];
  const seen = new Set<number>();
  const walk = (parent: number, depth: number) => {
    for (const row of (children.get(parent) ?? []).sort((a, b) => a.name.localeCompare(b.name))) {
      if (seen.has(row.id)) continue;
      seen.add(row.id);
      out.push({ id: row.id, label: `${" ".repeat(depth)}${row.name || "(no name)"} · #${row.id}` });
      walk(row.id, depth + 1);
    }
  };
  walk(0, 0);
  return out;
}

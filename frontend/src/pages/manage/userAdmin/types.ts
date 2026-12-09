export type RbacUser = {
  id: string;
  name: string;
  email: string;
  status: string;
  createdAt?: string;
  updatedAt?: string;
  lastLogin?: string;
  lastLoginAt?: string;
  /** When roles, security groups, databases or sites last changed. */
  rightsUpdatedAt?: string | null;
  assignedTenantId?: string;
  assignedTenantIds?: string[] | string;
  /** Databases given on the user, without any from security groups. */
  ownTenantIds?: string[];
  assignedSiteId?: string;
  assignedSiteName?: string;
  assignedSiteIds?: string[] | string;
  siteAssignments?: Array<{ tenantId: string; siteId: string; siteName?: string }>;
  assignedRoleId?: string;
  assignedRoleLevel?: number;
  assignedRoleName?: string;
  demo?: {
    active?: boolean;
    expired?: boolean;
    activated?: boolean;
    daysRemaining?: number;
    hierarchy?: {
      organisation?: string;
      dealer?: string;
      database?: string;
      site?: string;
    } | null;
  } | null;
};

export type RbacRole = {
  id: string;
  name: string;
  description?: string;
  status: string;
  roleLevel?: number;
  isSystem?: number | boolean;
  standardRoleKey?: string;
  createdAt?: string;
  updatedAt?: string;
};

export type RbacGroup = {
  id: string;
  name: string;
  description?: string;
  status: string;
  createdAt?: string;
  updatedAt?: string;
};

/** One role a security group gives at one place (dealer, database or site, with everything below it). */
export type GroupScopeRow = { groupId: string; scopeId: string; siteId: string; siteName?: string; roleId: string };

/** Access a user has through a security group. */
export type GroupGrantRow = GroupScopeRow & { groupName: string; groupTenantId: string; roleName: string; roleLevel?: number };

export type RolePermRow = {
  roleId: string;
  pagePath: string;
  canView: number;
  canEdit: number;
  canDelete: number;
};

export type Site = { id: string; name: string; assets?: string[] };
export type Database = { id: string; name: string; sites: Site[] };
export type Organisation = { id: string; name: string; databases: Database[] };
export type Dealer = { id: string; name: string; organisations: Organisation[] };
export type ChoiceOption = { id: string; name: string };
export type OrganisationOption = ChoiceOption & { dealerId: string };
export type DatabaseOption = ChoiceOption & { dealerId: string; orgId: string; tenantId: string };
export type SiteOption = ChoiceOption & { dealerId: string; orgId: string; dbId: string; tenantId: string };
export type UserScopeDraft = { dealerIds: string[]; orgIds: string[]; dbIds: string[]; siteIds: string[] };

export type PageDef = { path: string; label: string; area: "Track" | "Control" | "Analyze" | "Deliver" };
export type Action = "view" | "edit" | "delete";

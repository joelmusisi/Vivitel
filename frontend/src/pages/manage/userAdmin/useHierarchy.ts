import { useEffect, useMemo, useState } from "react";
import { getCachedPrincipal, getHierarchy } from "../../../utils/api";
import { resolveRoleScopeRulesFromPrincipal } from "../../../utils/roleScopeRules";
import { buildScopeTree, flattenScopes, type ScopeNode } from "./scopeTree";
import type { Dealer } from "./types";

const readLocal = (): Dealer[] => {
  try {
    const parsed = JSON.parse(window.localStorage.getItem("vivi.org.dealers") ?? "[]");
    return Array.isArray(parsed) ? (parsed as Dealer[]) : [];
  } catch {
    return [];
  }
};

/** The part of the hierarchy this person may hand out. */
function assignableDealers(dealers: Dealer[], auth: ReturnType<typeof getCachedPrincipal>): Dealer[] {
  const key = resolveRoleScopeRulesFromPrincipal(auth?.principal).key;
  if (key === "admin" || key === "own-support") return dealers;
  const allowed = new Set((auth?.allowedTenants ?? []).map((id: string) => String(id ?? "").trim()));
  return dealers
    .map((dealer) => ({
      ...dealer,
      organisations: (dealer.organisations ?? [])
        .map((org) => ({ ...org, databases: (org.databases ?? []).filter((db) => allowed.has(`${dealer.id}:${org.id}:${db.id}`)) }))
        .filter((org) => org.databases.length > 0)
    }))
    .filter((dealer) => dealer.organisations.length > 0);
}

export type HierarchyView = {
  dealers: Dealer[];
  /** Places to choose from, without the levels hidden from this person. */
  tree: ScopeNode[];
  /** Every loaded place by key, for names. */
  nodes: Map<string, ScopeNode>;
  loading: boolean;
};

/** Organisations, dealer groups, databases and sites this person can give access to. Reads only; nothing is written back. */
export function useHierarchy(tenantId: string): HierarchyView {
  const [loaded, setLoaded] = useState<Dealer[]>(readLocal);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const rows = (await getHierarchy())?.dealers;
        if (!cancelled && Array.isArray(rows) && rows.length) setLoaded(rows as Dealer[]);
      } catch {
        /* keep the copy saved in this browser */
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void load();
    const onChange = () => void load();
    window.addEventListener("vivi:orgchange", onChange);
    return () => {
      cancelled = true;
      window.removeEventListener("vivi:orgchange", onChange);
    };
  }, [tenantId]);
  return useMemo(() => {
    const auth = getCachedPrincipal();
    const dealers = assignableDealers(loaded, auth);
    const tree = buildScopeTree(dealers, resolveRoleScopeRulesFromPrincipal(auth?.principal).visibility);
    const nodes = new Map([...flattenScopes(buildScopeTree(loaded)), ...flattenScopes(tree)].map((node) => [node.key, node]));
    return { dealers, tree, nodes, loading };
  }, [loaded, loading]);
}

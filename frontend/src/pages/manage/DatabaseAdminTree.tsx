import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import SortableColumnHeader from "../../components/SortableColumnHeader";
import { useColumnSort } from "../../hooks/useColumnSort";
import {
  applyHierarchyMove,
  getCachedPrincipal,
  previewHierarchyMove,
  readHierarchyMove,
  type HierarchyDatabase,
  type HierarchyMovePlace,
  type HierarchyMovePreview,
  type HierarchyRoot
} from "../../utils/api";
import {
  locateHierarchyItem,
  moveCountRows,
  moveTargets,
  placeTenantId,
  type MoveKind,
  type MoveSelection
} from "../../utils/hierarchyMove";
import { followScopeMove } from "../../utils/tenantContext";

type DbRow = {
  id: string;
  name: string;
  dealer: string;
  organisation: string;
  created: string;
  createdSort: string;
  createdBy: string;
  db: HierarchyDatabase;
};

const COLUMNS = ["Database Name", "Dealer", "Organisations", "Sites", "Date created", "Created by", "Status", "Actions"];

const text = (value: unknown) => String(value ?? "").trim();

const formatCreated = (value?: string) => {
  const date = value ? new Date(value) : null;
  return date && !Number.isNaN(date.getTime()) ? date.toLocaleDateString("en-GB") : "—";
};

const canMove = () => {
  const principal = getCachedPrincipal()?.principal as any;
  if (!principal) return false;
  return text(principal.kind).toLowerCase() === "admin" || Boolean(principal.isOwnSupport);
};

const placeLabel = (place: HierarchyMovePlace | undefined, withDb: boolean) =>
  [place?.dealerName, place?.orgName, withDb ? place?.dbName : ""].map(text).filter(Boolean).join(" › ");

const Icon = ({ name }: { name: "move" | "site" | "database" | "refresh" | "chevron" }) => {
  const common = { width: 16, height: 16, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round" as const, strokeLinejoin: "round" as const, "aria-hidden": true };
  if (name === "refresh")
    return (
      <svg {...common}>
        <path d="M21 12a9 9 0 0 1-15.5 6.2L3 16" />
        <path d="M3 12a9 9 0 0 1 15.5-6.2L21 8" />
        <path d="M21 3v5h-5M3 21v-5h5" />
      </svg>
    );
  if (name === "chevron")
    return (
      <svg {...common} width={14} height={14}>
        <path d="m9 6 6 6-6 6" />
      </svg>
    );
  if (name === "site")
    return (
      <svg {...common} width={14} height={14}>
        <path d="M12 21s-7-6.1-7-11.5A7 7 0 0 1 19 9.5C19 14.9 12 21 12 21Z" />
        <circle cx="12" cy="9.5" r="2.5" />
      </svg>
    );
  if (name === "database")
    return (
      <svg {...common} width={14} height={14}>
        <ellipse cx="12" cy="5.5" rx="7" ry="2.5" />
        <path d="M5 5.5v13c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5v-13M5 12c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5" />
      </svg>
    );
  return (
    <svg {...common}>
      <path d="M7 4 3 8l4 4M3 8h14M17 20l4-4-4-4M21 16H7" />
    </svg>
  );
};

type Stage =
  | { step: "target" }
  | { step: "preview"; targetId: string; loading: boolean; preview?: HierarchyMovePreview; error?: string }
  | { step: "applying"; targetId: string; preview: HierarchyMovePreview };

export default function DatabaseAdminTree(props: {
  hierarchy: HierarchyRoot | null;
  search: string;
  onSearch: (value: string) => void;
  onOpen: (row: { id: string; cells: string[] }) => void;
  onEdit: (row: { id: string; cells: string[] }) => void;
  onReload: () => Promise<void>;
}) {
  const { hierarchy, search, onSearch, onOpen, onEdit, onReload } = props;
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [selected, setSelected] = useState<MoveSelection | null>(null);
  const [moveKind, setMoveKind] = useState<MoveKind | null>(null);
  const [stage, setStage] = useState<Stage>({ step: "target" });
  const [chosen, setChosen] = useState("");
  const [targetSearch, setTargetSearch] = useState("");
  const [error, setError] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const mounted = useRef(true);
  useEffect(() => () => void (mounted.current = false), []);
  const allowed = canMove();

  const rows = useMemo<DbRow[]>(() => {
    const out: DbRow[] = [];
    for (const dealer of hierarchy?.dealers ?? []) {
      for (const org of dealer.organisations ?? []) {
        for (const db of org.databases ?? []) {
          const name = text(db.name);
          if (!name) continue;
          out.push({
            id: db.id,
            name,
            dealer: text(dealer.name),
            organisation: text(org.name) || "—",
            created: formatCreated(db.createdAt),
            createdSort: text(db.createdAt),
            createdBy: text(db.createdBy) || "—",
            db
          });
        }
      }
    }
    return out;
  }, [hierarchy]);

  const query = search.trim().toLowerCase();
  const siteMatches = useCallback(
    (row: DbRow) => (query ? (row.db.sites ?? []).filter((site) => text(site.name).toLowerCase().includes(query)) : []),
    [query]
  );
  const filtered = useMemo(
    () =>
      rows.filter(
        (row) =>
          !query ||
          [row.name, row.dealer, row.organisation, row.createdBy].some((cell) => cell.toLowerCase().includes(query)) ||
          siteMatches(row).length > 0
      ),
    [rows, query, siteMatches]
  );

  const getSortValue = useCallback((row: DbRow, key: string) => {
    if (key === "Database Name") return row.name;
    if (key === "Dealer") return row.dealer;
    if (key === "Organisations") return row.organisation;
    if (key === "Sites") return String((row.db.sites ?? []).length).padStart(6, "0");
    if (key === "Date created") return row.createdSort;
    if (key === "Created by") return row.createdBy;
    return "";
  }, []);
  const sort = useColumnSort({ rows: filtered, getValue: getSortValue });

  // A selection that no longer exists (moved away, deleted) is dropped.
  const selectedItem = selected ? locateHierarchyItem(hierarchy, selected.kind, selected.id) : null;
  useEffect(() => {
    if (selected && hierarchy && !selectedItem) setSelected(null);
  }, [hierarchy, selected, selectedItem]);

  const movingItem = moveKind && selectedItem
    ? moveKind === "site"
      ? selectedItem.kind === "site" ? selectedItem : null
      : locateHierarchyItem(hierarchy, "database", selectedItem.dbId)
    : null;

  const targets = useMemo(() => moveTargets(hierarchy, movingItem), [hierarchy, movingItem]);
  const targetQuery = targetSearch.trim().toLowerCase();
  const groupedTargets = useMemo(() => {
    const groups = new Map<string, typeof targets>();
    for (const target of targets) {
      if (targetQuery && !`${target.group} ${target.label}`.toLowerCase().includes(targetQuery)) continue;
      const list = groups.get(target.group) ?? [];
      list.push(target);
      groups.set(target.group, list);
    }
    return [...groups.entries()];
  }, [targets, targetQuery]);

  const toggle = (id: string) =>
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const select = (next: MoveSelection) =>
    setSelected((current) => (current && current.kind === next.kind && current.id === next.id ? null : next));

  const openMove = (kind: MoveKind) => {
    setMoveKind(kind);
    setStage({ step: "target" });
    setChosen("");
    setTargetSearch("");
    setError("");
  };

  const closeMove = () => {
    if (stage.step === "applying") return;
    setMoveKind(null);
    setStage({ step: "target" });
  };

  const loadPreview = async (targetId: string) => {
    if (!movingItem) return;
    setStage({ step: "preview", targetId, loading: true });
    const result = await previewHierarchyMove(movingItem.kind, movingItem.id, targetId);
    if (!mounted.current) return;
    if (!result?.ok || !result.preview) {
      setStage({ step: "preview", targetId, loading: false, error: result?.error || "Preview failed." });
      return;
    }
    setStage({ step: "preview", targetId, loading: false, preview: result.preview });
  };

  const waitForPending = async (moveId: string) => {
    for (let attempt = 0; attempt < 24; attempt += 1) {
      await new Promise((resolve) => window.setTimeout(resolve, 5000));
      const state = await readHierarchyMove(moveId);
      if (state?.ok && state.move?.status) return state.move.status;
    }
    return "";
  };

  const applyMove = async () => {
    if (stage.step !== "preview" || !stage.preview || !movingItem) return;
    const { targetId, preview } = stage;
    setStage({ step: "applying", targetId, preview });
    setError("");
    let result = await applyHierarchyMove(movingItem.kind, movingItem.id, targetId);
    if (result?.pending && result.moveId) {
      const status = await waitForPending(result.moveId);
      result = status === "complete" ? { ok: true, from: preview.plan.from, to: preview.plan.to, kind: movingItem.kind, itemId: movingItem.id } : result;
    }
    if (!mounted.current) return;
    if (!result?.ok) {
      setStage({ step: "preview", targetId, loading: false, preview, error: result?.error || "Move failed." });
      return;
    }
    const from = result.from ?? preview.plan.from;
    const to = result.to ?? preview.plan.to;
    followScopeMove({
      kind: movingItem.kind,
      itemId: movingItem.id,
      siteName: movingItem.kind === "site" ? movingItem.name : undefined,
      fromTenantId: placeTenantId(from),
      toTenantId: placeTenantId(to)
    });
    await onReload();
    if (!mounted.current) return;
    // The moved item stays selected and visible at its new place.
    const newDbId = to.dbId ?? movingItem.dbId;
    setExpanded((current) => new Set(current).add(newDbId));
    setSelected({ kind: movingItem.kind, id: movingItem.id, dbId: newDbId });
    setMoveKind(null);
    setStage({ step: "target" });
  };

  const refresh = async () => {
    setRefreshing(true);
    try {
      await onReload();
    } finally {
      if (mounted.current) setRefreshing(false);
    }
  };

  const rowCells = (row: DbRow) => [row.name, row.dealer, row.organisation, row.created, row.createdBy, "Active"];
  const siteSelected = selectedItem?.kind === "site";

  return (
    <section className="admin-panel">
      <div className="admin-panel-header">
        <div className="admin-filter-row">
          <input className="admin-search" placeholder="Search" value={search} onChange={(event) => onSearch(event.target.value)} />
        </div>
        <div className="dbadmin-toolbar" role="toolbar" aria-label="Database actions">
          {allowed && selectedItem ? (
            <>
              {siteSelected ? (
                <button type="button" className="dbadmin-icon-btn" title="Move site" aria-label="Move site" onClick={() => openMove("site")}>
                  <Icon name="move" />
                  <Icon name="site" />
                </button>
              ) : null}
              <button type="button" className="dbadmin-icon-btn" title="Move database" aria-label="Move database" onClick={() => openMove("database")}>
                <Icon name="move" />
                <Icon name="database" />
              </button>
            </>
          ) : null}
          <button type="button" className="dbadmin-icon-btn" title="Refresh" aria-label="Refresh" disabled={refreshing} onClick={() => void refresh()}>
            <Icon name="refresh" />
          </button>
        </div>
      </div>

      <div className="admin-table dbadmin-table" style={{ "--admin-cols": COLUMNS.length } as React.CSSProperties}>
        <div className="admin-row admin-row-head">
          {COLUMNS.map((col) =>
            col === "Actions" || col === "Status" ? (
              <span key={col}>{col}</span>
            ) : (
              <SortableColumnHeader key={col} as="span" label={col} {...sort.getHeaderProps(col)} />
            )
          )}
        </div>
        {sort.sortedRows.length === 0 ? (
          <div className="admin-empty">{query ? "No rows match your filters." : "No records yet."}</div>
        ) : (
          sort.sortedRows.map((row) => {
            const sites = row.db.sites ?? [];
            const matched = siteMatches(row);
            const open = expanded.has(row.id) || matched.length > 0;
            const dbSelected = selected?.kind === "database" && selected.id === row.id;
            const shownSites = matched.length && !expanded.has(row.id) ? matched : sites;
            return (
              <Fragment key={row.id}>
                <div
                  className={`admin-row dbadmin-row${dbSelected ? " dbadmin-row--selected" : ""}`}
                  aria-selected={dbSelected}
                  onClick={() => select({ kind: "database", id: row.id, dbId: row.id })}
                >
                  <span className="dbadmin-name">
                    {sites.length ? (
                      <button
                        type="button"
                        className={`dbadmin-chevron${open ? " open" : ""}`}
                        aria-label={open ? "Collapse sites" : "Expand sites"}
                        aria-expanded={open}
                        onClick={(event) => {
                          event.stopPropagation();
                          toggle(row.id);
                        }}
                      >
                        <Icon name="chevron" />
                      </button>
                    ) : (
                      <span className="dbadmin-chevron-spacer" />
                    )}
                    <Icon name="database" />
                    {row.name}
                  </span>
                  <span>{row.dealer}</span>
                  <span>{row.organisation}</span>
                  <span>{sites.length}</span>
                  <span>{row.created}</span>
                  <span>{row.createdBy}</span>
                  <span>Active</span>
                  <span className="admin-actions-col">
                    <button
                      type="button"
                      className="admin-action"
                      onClick={(event) => {
                        event.stopPropagation();
                        onOpen({ id: row.id, cells: rowCells(row) });
                      }}
                    >
                      Open
                    </button>
                    <button
                      type="button"
                      className="admin-action ghost"
                      onClick={(event) => {
                        event.stopPropagation();
                        onEdit({ id: row.id, cells: rowCells(row) });
                      }}
                    >
                      Edit
                    </button>
                  </span>
                </div>
                {open
                  ? shownSites.map((site) => {
                      const siteIsSelected = selected?.kind === "site" && selected.id === site.id;
                      return (
                        <div
                          key={`${row.id}-${site.id}`}
                          className={`admin-row dbadmin-row dbadmin-site-row${siteIsSelected ? " dbadmin-row--selected" : ""}`}
                          aria-selected={siteIsSelected}
                          onClick={() => select({ kind: "site", id: site.id, dbId: row.id })}
                        >
                          <span className="dbadmin-name dbadmin-site-name">
                            <Icon name="site" />
                            {text(site.name)}
                          </span>
                          <span />
                          <span />
                          <span />
                          <span />
                          <span />
                          <span />
                          <span />
                        </div>
                      );
                    })
                  : null}
              </Fragment>
            );
          })
        )}
      </div>

      {moveKind && movingItem ? (
        <div className="admin-modal-backdrop" role="dialog" aria-modal="true" aria-label={moveKind === "site" ? "Move site" : "Move database"}>
          <div className="admin-modal-card dbadmin-move-card">
            <div className="admin-modal-header">
              <div>
                <div className="admin-modal-title">{moveKind === "site" ? "Move site" : "Move database"}</div>
                <div className="admin-modal-sub">
                  {movingItem.name} · {[movingItem.dealerName, movingItem.orgName, moveKind === "site" ? movingItem.dbName : ""].filter(Boolean).join(" › ")}
                </div>
              </div>
              <button type="button" className="admin-modal-close" onClick={closeMove} disabled={stage.step === "applying"}>
                ✕
              </button>
            </div>

            {stage.step === "target" ? (
              <>
                <div className="admin-modal-body dbadmin-move-body">
                  <input
                    className="admin-search dbadmin-target-search"
                    placeholder="Search"
                    value={targetSearch}
                    onChange={(event) => setTargetSearch(event.target.value)}
                  />
                  <div className="dbadmin-target-list" role="listbox" aria-label={moveKind === "site" ? "Databases" : "Organisations"}>
                    {groupedTargets.length === 0 ? <div className="admin-empty">No matches.</div> : null}
                    {groupedTargets.map(([group, list]) => (
                      <div key={group} className="dbadmin-target-group">
                        <div className="dbadmin-target-group-label">{group}</div>
                        {list.map((target) => (
                          <button
                            key={target.id}
                            type="button"
                            role="option"
                            aria-selected={chosen === target.id}
                            disabled={Boolean(target.blocked)}
                            className={`dbadmin-target${chosen === target.id ? " chosen" : ""}`}
                            onClick={() => setChosen(target.id)}
                            onDoubleClick={() => !target.blocked && void loadPreview(target.id)}
                          >
                            <Icon name={moveKind === "site" ? "database" : "move"} />
                            <span>{target.label}</span>
                            {target.blocked === "current" ? <span className="dbadmin-tag">Current</span> : null}
                            {target.blocked === "name" ? <span className="dbadmin-tag">Name in use</span> : null}
                          </button>
                        ))}
                      </div>
                    ))}
                  </div>
                </div>
                <div className="admin-modal-actions">
                  <button type="button" className="admin-btn ghost" onClick={closeMove}>
                    Cancel
                  </button>
                  <button type="button" className="admin-btn" disabled={!chosen} onClick={() => void loadPreview(chosen)}>
                    Next
                  </button>
                </div>
              </>
            ) : (
              <>
                <div className="admin-modal-body dbadmin-move-body">
                  {stage.step === "preview" && stage.loading ? <div className="admin-empty">Loading…</div> : null}
                  {stage.preview ? (
                    <div className="dbadmin-summary">
                      <dl className="dbadmin-summary-places">
                        <dt>From</dt>
                        <dd>{placeLabel(stage.preview.plan.from, moveKind === "site")}</dd>
                        <dt>To</dt>
                        <dd>{placeLabel(stage.preview.plan.to, true)}</dd>
                        {moveKind === "database" ? (
                          <>
                            <dt>Sites</dt>
                            <dd>{stage.preview.plan.sites.map((site) => site.name).join(", ") || "—"}</dd>
                          </>
                        ) : null}
                      </dl>
                      <table className="dbadmin-summary-table">
                        <tbody>
                          {moveCountRows(stage.preview.counts).map((row) => (
                            <tr key={row.label}>
                              <th scope="row">{row.label}</th>
                              <td>{row.count.toLocaleString()}</td>
                            </tr>
                          ))}
                          <tr>
                            <th scope="row">Users</th>
                            <td>{(stage.preview.users.usersMoved + stage.preview.users.usersAdded).toLocaleString()}</td>
                          </tr>
                          {stage.preview.users.groupPlaces ? (
                            <tr>
                              <th scope="row">Security group places</th>
                              <td>{stage.preview.users.groupPlaces.toLocaleString()}</td>
                            </tr>
                          ) : null}
                        </tbody>
                      </table>
                    </div>
                  ) : null}
                  {stage.step === "preview" && stage.error ? <div className="dbadmin-error">{stage.error}</div> : null}
                  {error ? <div className="dbadmin-error">{error}</div> : null}
                </div>
                <div className="admin-modal-actions">
                  <button
                    type="button"
                    className="admin-btn ghost"
                    disabled={stage.step === "applying"}
                    onClick={() => setStage({ step: "target" })}
                  >
                    Back
                  </button>
                  <button
                    type="button"
                    className="admin-btn"
                    disabled={stage.step === "applying" || !stage.preview || (stage.step === "preview" && stage.loading)}
                    onClick={() => void applyMove()}
                  >
                    {stage.step === "applying" ? "Moving…" : "Move"}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      ) : null}
    </section>
  );
}

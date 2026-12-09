import { useMemo, useState } from "react";
import RbacDialog from "./RbacDialog";
import { LEVEL_LABEL, LEVEL_PLURAL, flattenScopes, scopeContains, toggleScope, type ScopeNode } from "./scopeTree";

const MAX_RESULTS = 200;

/**
 * Organisation group popup: one column per level. The name opens the next column, the box chooses the place
 * with everything below it.
 */
export default function HierarchyDialog({
  tree,
  loading = false,
  value,
  hint,
  onCancel,
  onSelect
}: {
  tree: ScopeNode[];
  loading?: boolean;
  value: string[];
  hint?: string;
  onCancel: () => void;
  onSelect: (keys: string[]) => void;
}) {
  const all = useMemo(() => flattenScopes(tree), [tree]);
  const [selected, setSelected] = useState<string[]>(value);
  const [search, setSearch] = useState("");
  const [full, setFull] = useState(false);
  /** Open on the first chosen place, so the current choice is in view. */
  const [openKeys, setOpenKeys] = useState<string[] | null>(null);
  const path = useMemo(() => {
    if (openKeys) return openKeys;
    const first = value.find((key) => all.some((node) => node.key === key));
    if (first) return all.filter((node) => node.children.length && scopeContains(node.key, first)).map((node) => node.key);
    return tree.length === 1 ? [tree[0].key] : [];
  }, [all, openKeys, tree, value]);

  const columns = useMemo(() => {
    const out: Array<{ nodes: ScopeNode[]; open: string }> = [];
    let nodes = tree;
    for (let depth = 0; nodes.length; depth += 1) {
      const open = nodes.find((node) => node.key === path[depth]);
      out.push({ nodes, open: open?.key ?? "" });
      nodes = open?.children ?? [];
    }
    return out;
  }, [tree, path]);

  const query = search.trim().toLowerCase();
  const matches = query ? all.filter((node) => node.name.toLowerCase().includes(query)) : [];
  const chosen = selected.map((key) => all.find((node) => node.key === key)).filter((node): node is ScopeNode => Boolean(node));

  const row = (node: ScopeNode, onOpen: (() => void) | null, isOpen: boolean, detail?: string) => {
    const included = selected.some((key) => scopeContains(key, node.key));
    const partly = !included && selected.some((key) => scopeContains(node.key, key));
    const checked = included || selected.includes(node.key);
    const toggle = () => setSelected((current) => toggleScope(current, node.key));
    return (
      <li key={node.key} className={`rbac-tree-row${isOpen ? " is-open" : ""}${checked ? " is-checked" : ""}`}>
        <input
          type="checkbox"
          aria-label={`${LEVEL_LABEL[node.level]} ${node.name}`}
          title={included ? "Included with a place above it" : undefined}
          checked={checked}
          disabled={included}
          ref={(el) => {
            if (el) el.indeterminate = partly && !checked;
          }}
          onChange={toggle}
        />
        <button
          type="button"
          className="rbac-tree-name"
          translate="no"
          aria-expanded={onOpen ? isOpen : undefined}
          disabled={!onOpen && included}
          onClick={onOpen ?? toggle}
        >
          <span>
            {node.name}
            {detail ? <small>{detail}</small> : null}
          </span>
          {onOpen ? <span aria-hidden="true">›</span> : null}
        </button>
      </li>
    );
  };

  return (
    <RbacDialog
      title="Select organisation group"
      size={full ? "full" : "wide"}
      tools={
        <>
          <input
            type="search"
            className="rbac-search"
            placeholder="Search"
            aria-label="Search the hierarchy"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <button
            type="button"
            className="rbac-icon-btn"
            aria-label={full ? "Smaller window" : "Larger window"}
            aria-pressed={full}
            onClick={() => setFull((current) => !current)}
          >
            ⤢
          </button>
        </>
      }
      note={
        <>
          {chosen.length ? (
            <span translate="no">
              {chosen
                .slice(0, 3)
                .map((node) => node.name)
                .join(", ")}
              {chosen.length > 3 ? ` +${chosen.length - 3}` : ""}
            </span>
          ) : (
            <span>Nothing selected</span>
          )}
          {hint ? <small>{hint}</small> : null}
        </>
      }
      onCancel={onCancel}
      onConfirm={() => onSelect(selected)}
    >
      {!tree.length ? (
        <div className="admin-empty">{loading ? "Loading the hierarchy…" : "There is nothing here that you can give access to."}</div>
      ) : query ? (
        <ul className="rbac-tree-results" aria-label="Search results">
          {matches
            .slice(0, MAX_RESULTS)
            .map((node) => row(node, null, false, [LEVEL_LABEL[node.level], ...node.parents].join(" / ")))}
          {!matches.length ? <li className="admin-empty">No match.</li> : null}
          {matches.length > MAX_RESULTS ? <li className="admin-empty">More than {MAX_RESULTS} matches. Type more of the name.</li> : null}
        </ul>
      ) : (
        <div className="rbac-tree-columns">
          {columns.map((column, depth) => (
            <div key={depth} className="rbac-tree-column">
              <div className="rbac-tree-column-title">
                {Array.from(new Set(column.nodes.map((node) => LEVEL_PLURAL[node.level]))).join(" / ")}
              </div>
              <ul>
                {column.nodes.map((node) =>
                  row(
                    node,
                    node.children.length ? () => setOpenKeys([...path.slice(0, depth), node.key]) : null,
                    column.open === node.key
                  )
                )}
              </ul>
            </div>
          ))}
        </div>
      )}
    </RbacDialog>
  );
}

import { useMemo, useState } from "react";
import RbacDialog from "./RbacDialog";
import { toggleId } from "./rbacApi";

export type PickItem = { id: string; name: string; detail?: string };

/** Popup to choose any number of users or security groups. */
export default function PickListDialog({
  title,
  items,
  value,
  empty,
  onCancel,
  onSelect
}: {
  title: string;
  items: PickItem[];
  value: string[];
  empty: string;
  onCancel: () => void;
  onSelect: (ids: string[]) => void;
}) {
  const [selected, setSelected] = useState(value);
  const [search, setSearch] = useState("");
  const query = search.trim().toLowerCase();
  const visible = useMemo(
    () => items.filter((item) => !query || `${item.name} ${item.detail ?? ""}`.toLowerCase().includes(query)),
    [items, query]
  );
  return (
    <RbacDialog
      title={title}
      tools={
        <input type="search" className="rbac-search" placeholder="Search" aria-label={title} value={search} onChange={(e) => setSearch(e.target.value)} />
      }
      note={`${items.filter((item) => selected.includes(item.id)).length} selected`}
      onCancel={onCancel}
      onConfirm={() => onSelect(selected)}
    >
      <ul className="rbac-tree-results">
        {visible.map((item) => (
          <li key={item.id} className={`rbac-tree-row${selected.includes(item.id) ? " is-checked" : ""}`}>
            <label className="rbac-pick" translate="no">
              <input type="checkbox" checked={selected.includes(item.id)} onChange={() => setSelected((current) => toggleId(current, item.id))} />
              <span>
                {item.name}
                {item.detail ? <small>{item.detail}</small> : null}
              </span>
            </label>
          </li>
        ))}
        {!visible.length ? <li className="admin-empty">{query ? "No match." : empty}</li> : null}
      </ul>
    </RbacDialog>
  );
}

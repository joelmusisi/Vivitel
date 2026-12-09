export type Chip = { id: string; label: string };

/** Chosen items with a cross to take one off. */
export default function ChipList({ chips, empty, onRemove }: { chips: Chip[]; empty?: string; onRemove?: (id: string) => void }) {
  if (!chips.length) return empty ? <div className="rbac-field-note">{empty}</div> : null;
  return (
    <ul className="rbac-chips">
      {chips.map((chip) => (
        <li key={chip.id} className="rbac-chip">
          <span translate="no">{chip.label}</span>
          {onRemove ? (
            <button type="button" aria-label={`Take off ${chip.label}`} onClick={() => onRemove(chip.id)}>
              ×
            </button>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

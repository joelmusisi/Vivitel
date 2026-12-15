const MARKER = "vivi.lastTripRule";
const CURRENT_RULE = "2";

/**
 * Lists saved by versions up to 2.56.52 hold the last position time as Last Trip. The newest date wins when
 * lists are merged, so those must go once or they would hide the real one until the vehicle drives again.
 */
export function dropInventedLastTrips(storage: Storage) {
  try {
    if (storage.getItem(MARKER) === CURRENT_RULE) return;
    const keys = Array.from({ length: storage.length }, (_, index) => storage.key(index) ?? "");
    for (const key of keys) {
      if (!key.startsWith("vivi.assets:")) continue;
      try {
        const rows = JSON.parse(storage.getItem(key) ?? "");
        if (Array.isArray(rows)) storage.setItem(key, JSON.stringify(rows.map((row) => ({ ...row, lastTrip: "" }))));
      } catch {
        // An unreadable list is replaced by the next load.
      }
    }
    storage.setItem(MARKER, CURRENT_RULE);
  } catch {
    // Private mode: nothing was saved, so nothing needs clearing.
  }
}

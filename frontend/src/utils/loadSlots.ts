/** Lets only a few jobs run at once; the rest wait their turn in order. */
export function createLoadSlots(limit: number) {
  let running = 0;
  const waiting: Array<() => void> = [];

  const next = () => {
    while (running < limit && waiting.length) {
      running += 1;
      waiting.shift()!();
    }
  };

  /** Calls `start` when there is room. The returned function gives the place back, or leaves the queue. */
  return (start: () => void): (() => void) => {
    let state: "waiting" | "running" | "done" = "waiting";
    const begin = () => {
      state = "running";
      start();
    };
    waiting.push(begin);
    next();
    return () => {
      if (state === "done") return;
      if (state === "running") running -= 1;
      else waiting.splice(waiting.indexOf(begin), 1);
      state = "done";
      next();
    };
  };
}

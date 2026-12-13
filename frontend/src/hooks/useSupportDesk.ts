import { useEffect, useState } from "react";
import { listSupportDesks, openSupportDesk, setSupportDeskApp, type SupportAgent } from "../utils/api";

const OWN = "vivitel";
type Desk = { app: string; agent: { id: string; name: string } | null; agents: SupportAgent[] };
const ownDesk: Desk = { app: OWN, agent: null, agents: [] };

/** The support desks this person was given, and the one that is open. */
export function useSupportDesk(isStaff: boolean) {
  const [apps, setApps] = useState<Array<{ id: string; label: string }>>([]);
  const [desk, setDesk] = useState<Desk>(ownDesk);
  const [wanted, setWanted] = useState(OWN);

  useEffect(() => {
    if (!isStaff) return;
    let alive = true;
    void listSupportDesks().then((result) => {
      if (alive && result.ok) setApps(result.data.apps ?? []);
    });
    return () => {
      alive = false;
    };
  }, [isStaff]);

  useEffect(() => {
    let alive = true;
    const open = (next: Desk) => {
      if (!alive) return;
      setSupportDeskApp(next.app);
      setDesk(next);
    };
    if (wanted === OWN) open(ownDesk);
    else void openSupportDesk(wanted).then((found) => open({ app: wanted, ...found }));
    return () => {
      alive = false;
    };
  }, [wanted]);

  // Leaving the page puts the ticket calls back on this app's own desk.
  useEffect(() => () => setSupportDeskApp(OWN), []);

  return { ...desk, apps, isOwn: desk.app === OWN, choose: setWanted };
}

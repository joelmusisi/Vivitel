import { useEffect, useState } from "react";
import { getSupportDeskIdentity, type SupportDeskIdentity } from "../utils/api";

/** Support Centre identity from the server; null while it is being asked. */
export function useSupportDeskIdentity(): SupportDeskIdentity | null {
  const [identity, setIdentity] = useState<SupportDeskIdentity | null>(null);
  useEffect(() => {
    let alive = true;
    void getSupportDeskIdentity().then((value) => {
      if (alive) setIdentity(value);
    });
    return () => {
      alive = false;
    };
  }, []);
  return identity;
}

/**
 * True for Support Centre staff (Own Support / Admin roster, or the platform admin), false for everyone
 * else, null while the server is being asked. Email tickets and live chat are staff-only.
 */
export function useSupportDeskStaff(): boolean | null {
  const identity = useSupportDeskIdentity();
  return identity ? identity.staff : null;
}

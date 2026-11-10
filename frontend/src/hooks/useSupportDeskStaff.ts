import { useEffect, useState } from "react";
import { getSupportDeskAccess } from "../utils/api";

/**
 * True for Support Centre staff (Own Support / Admin roster, or the platform admin), false for everyone
 * else, null while the server is being asked. Email tickets and live chat are staff-only.
 */
export function useSupportDeskStaff(): boolean | null {
  const [staff, setStaff] = useState<boolean | null>(null);
  useEffect(() => {
    let alive = true;
    void getSupportDeskAccess().then((value) => {
      if (alive) setStaff(value);
    });
    return () => {
      alive = false;
    };
  }, []);
  return staff;
}

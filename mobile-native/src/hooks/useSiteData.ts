import { useCallback, useEffect, useRef, useState } from "react";
import { useAuth } from "../context/AuthContext";

/**
 * Loads data for the selected organisation and site, and again whenever either changes.
 * A slow answer for the previous site is dropped, and the previous site's data is cleared straight away,
 * so a screen never shows one site's vehicles under another site's name.
 */
export function useSiteData<T>(fetcher: (siteName: string) => Promise<T>, errorText: string, refreshMs?: number) {
  const { siteName, tenantId } = useAuth();
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const latest = useRef(0);

  const load = useCallback(
    async (isRefresh = false) => {
      const request = ++latest.current;
      if (isRefresh) setRefreshing(true);
      else setLoading(true);
      setError("");
      try {
        const result = await fetcher(siteName);
        if (request === latest.current) setData(result);
      } catch (err: unknown) {
        if (request === latest.current) setError(err instanceof Error ? err.message : errorText);
      } finally {
        if (request === latest.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    // tenantId is sent with every request from storage, so a change means a different database.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [fetcher, errorText, siteName, tenantId]
  );

  useEffect(() => {
    setData(null);
    void load();
    const timer = refreshMs ? setInterval(() => void load(true), refreshMs) : undefined;
    return () => {
      latest.current += 1;
      if (timer) clearInterval(timer);
    };
  }, [load, refreshMs]);

  return { data, loading, refreshing, error, reload: useCallback(() => load(true), [load]) };
}

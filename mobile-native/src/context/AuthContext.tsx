import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { login as apiLogin, refreshAuthMe, type AuthMeResponse } from "../api/auth";
import { registerForPush, unregisterFromPush } from "../notifications/push";
import { DEFAULT_SERVER, type ServerId } from "../config";
import {
  clearSession,
  getApiKey,
  getLastLoginEmail,
  getServer,
  getSiteName,
  getTenantId,
  setSiteName,
  setTenantId
} from "../storage/session";

type AuthContextValue = {
  bootstrapping: boolean;
  signedIn: boolean;
  emailHint: string;
  serverHint: ServerId;
  tenantId: string;
  allowedTenants: string[];
  siteName: string;
  signIn: (email: string, password: string, server: ServerId) => Promise<{ ok: true } | { ok: false; error: string }>;
  signOut: () => Promise<void>;
  refresh: () => Promise<void>;
  setActiveTenant: (tenantId: string) => Promise<void>;
  /** Selects a site, switching to the database it lives in when that is a different one. */
  setActiveSite: (siteName: string, siteTenantId?: string) => Promise<void>;
};

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [bootstrapping, setBootstrapping] = useState(true);
  const [signedIn, setSignedIn] = useState(false);
  const [emailHint, setEmailHint] = useState("");
  const [serverHint, setServerHint] = useState<ServerId>(DEFAULT_SERVER);
  const [tenantId, setTenantIdState] = useState("");
  const [allowedTenants, setAllowedTenants] = useState<string[]>([]);
  const [siteName, setSiteNameState] = useState("");

  const refresh = useCallback(async () => {
    const token = await getApiKey();
    if (!token) {
      setSignedIn(false);
      setTenantIdState("");
      setAllowedTenants([]);
      setSiteNameState("");
      return;
    }
    const me = await refreshAuthMe();
    if (me) {
      const currentTenant = String(me.tenantId ?? (await getTenantId())).trim();
      const allowed = Array.isArray(me.allowedTenants)
        ? me.allowedTenants.map((value) => String(value ?? "").trim()).filter(Boolean)
        : [];
      if (currentTenant && !allowed.includes(currentTenant)) allowed.unshift(currentTenant);
      setTenantIdState(currentTenant);
      setAllowedTenants([...new Set(allowed)]);
      setSiteNameState(await getSiteName());
    }
    setSignedIn(Boolean(me));
  }, []);

  useEffect(() => {
    void (async () => {
      setEmailHint(await getLastLoginEmail());
      setServerHint(await getServer());
      await refresh();
      setBootstrapping(false);
    })();
  }, [refresh]);

  const signIn = useCallback(async (email: string, password: string, server: ServerId) => {
    const result = await apiLogin(email, password, server);
    if (result.ok) {
      await refresh();
      setSignedIn(true);
      setEmailHint(email);
      setServerHint(server);
    }
    return result;
  }, [refresh]);

  // Register this device for fleet-alert pushes whenever a user is signed in.
  useEffect(() => {
    if (!signedIn) return;
    let unsubscribe = () => {};
    let cancelled = false;
    void registerForPush().then((off) => {
      if (cancelled) off();
      else unsubscribe = off;
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [signedIn]);

  const signOut = useCallback(async () => {
    // Needs the API key, so unregister before the session is cleared.
    await unregisterFromPush();
    await clearSession();
    setSignedIn(false);
    setTenantIdState("");
    setAllowedTenants([]);
    setSiteNameState("");
  }, []);

  const setActiveTenant = useCallback(
    async (nextTenantId: string) => {
      const next = String(nextTenantId ?? "").trim();
      if (next && !allowedTenants.includes(next)) {
        throw new Error("You do not have access to that organisation.");
      }
      const me: AuthMeResponse | null = next ? await refreshAuthMe(next) : null;
      if (next && !me) throw new Error("Could not switch organisation. Please try again.");
      await setTenantId(next);
      await setSiteName("");
      setTenantIdState(String(me?.tenantId ?? next).trim());
      setSiteNameState("");
      if (me?.allowedTenants) {
        const allowed = me.allowedTenants.map((value) => String(value ?? "").trim()).filter(Boolean);
        if (next && !allowed.includes(next)) allowed.unshift(next);
        setAllowedTenants([...new Set(allowed)]);
      }
    },
    [allowedTenants]
  );

  const setActiveSite = useCallback(
    async (nextSiteName: string, siteTenantId?: string) => {
      const next = String(nextSiteName ?? "").trim();
      const nextTenant = String(siteTenantId ?? "").trim();
      if (nextTenant && nextTenant !== tenantId) {
        // The server refuses databases this user may not open, so check before switching.
        const me = await refreshAuthMe(nextTenant);
        if (!me) throw new Error("Could not open that site. You may not have access to it.");
        await setTenantId(nextTenant);
        setTenantIdState(nextTenant);
      }
      await setSiteName(next);
      setSiteNameState(next);
    },
    [tenantId]
  );

  const value = useMemo(
    () => ({
      bootstrapping,
      signedIn,
      emailHint,
      serverHint,
      tenantId,
      allowedTenants,
      siteName,
      signIn,
      signOut,
      refresh,
      setActiveTenant,
      setActiveSite
    }),
    [
      bootstrapping,
      signedIn,
      emailHint,
      serverHint,
      tenantId,
      allowedTenants,
      siteName,
      signIn,
      signOut,
      refresh,
      setActiveTenant,
      setActiveSite
    ]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within AuthProvider");
  return ctx;
}

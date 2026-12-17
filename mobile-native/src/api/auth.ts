import { apiFetch } from "./client";
import type { ServerId } from "../config";
import { setApiKey, setLastLoginEmail, setServer, setSiteName, setTenantId } from "../storage/session";

export type AuthMeResponse = {
  tenantId?: string;
  allowedTenants?: string[];
  principal?: {
    email?: string;
    displayName?: string;
    kind?: string;
  };
};

export async function login(email: string, password: string, server: ServerId): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const body = await apiFetch<{ token?: string }>(
      "/auth/login",
      {
        method: "POST",
        body: JSON.stringify({ email, password, region: server })
      },
      { skipTenant: true, skipAuth: true }
    );
    const token = String(body?.token ?? "").trim();
    if (!token) return { ok: false, error: "Login did not return a token." };
    await setTenantId("");
    await setSiteName("");
    await setApiKey(token);
    await setServer(server);
    await setLastLoginEmail(email);
    await refreshAuthMe();
    return { ok: true };
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Login failed";
    return { ok: false, error: message };
  }
}

/** Asks the server to email reset instructions. It never says whether the account exists. */
export async function requestPasswordReset(email: string): Promise<void> {
  await apiFetch(
    "/auth/forgot-password",
    { method: "POST", body: JSON.stringify({ email }) },
    { skipTenant: true, skipAuth: true }
  );
}

export async function refreshAuthMe(tenantIdOverride?: string): Promise<AuthMeResponse | null> {
  try {
    let body = await apiFetch<AuthMeResponse>(
      "/auth/me",
      { method: "GET" },
      tenantIdOverride ? { tenantId: tenantIdOverride } : undefined
    );
    const allowed = Array.isArray(body?.allowedTenants) ? body.allowedTenants : [];
    const firstAllowed = String(allowed[0] ?? "").trim();
    const currentTenant = String(body?.tenantId ?? "").trim();
    if (!tenantIdOverride && !currentTenant && firstAllowed) {
      body = await apiFetch<AuthMeResponse>("/auth/me", { method: "GET" }, { tenantId: firstAllowed });
    }
    const tenantId = String(body?.tenantId ?? tenantIdOverride ?? firstAllowed ?? "").trim();
    if (tenantId) await setTenantId(tenantId);
    return body;
  } catch {
    return null;
  }
}

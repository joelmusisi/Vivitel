import AsyncStorage from "@react-native-async-storage/async-storage";
import { DEFAULT_SERVER, isServerId, type ServerId } from "../config";

const SERVER_KEY = "vivi.mobile.server";

const KEYS = {
  apiKey: "vivi.apiKey",
  tenantId: "vivi.tenantId",
  siteName: "vivi.mobile.siteName",
  email: "vivi.auth.lastLoginEmail",
  principal: "vivi.auth.principal"
} as const;

export async function getApiKey(): Promise<string> {
  return String((await AsyncStorage.getItem(KEYS.apiKey)) ?? "").trim();
}

export async function setApiKey(value: string): Promise<void> {
  const token = String(value ?? "").trim();
  if (!token) {
    await Promise.all([
      AsyncStorage.removeItem(KEYS.apiKey),
      AsyncStorage.removeItem(KEYS.tenantId),
      AsyncStorage.removeItem(KEYS.principal)
    ]);
    return;
  }
  await AsyncStorage.setItem(KEYS.apiKey, token);
}

export async function getTenantId(): Promise<string> {
  return String((await AsyncStorage.getItem(KEYS.tenantId)) ?? "").trim();
}

export async function setTenantId(value: string): Promise<void> {
  const tenant = String(value ?? "").trim();
  if (!tenant) {
    await AsyncStorage.removeItem(KEYS.tenantId);
    return;
  }
  await AsyncStorage.setItem(KEYS.tenantId, tenant);
}

export async function getSiteName(): Promise<string> {
  return String((await AsyncStorage.getItem(KEYS.siteName)) ?? "").trim();
}

export async function setSiteName(value: string): Promise<void> {
  const site = String(value ?? "").trim();
  if (!site) {
    await AsyncStorage.removeItem(KEYS.siteName);
    return;
  }
  await AsyncStorage.setItem(KEYS.siteName, site);
}

export async function setLastLoginEmail(email: string): Promise<void> {
  await AsyncStorage.setItem(KEYS.email, String(email ?? "").trim());
}

export async function getLastLoginEmail(): Promise<string> {
  return String((await AsyncStorage.getItem(KEYS.email)) ?? "").trim();
}

export async function getServer(): Promise<ServerId> {
  const server = String((await AsyncStorage.getItem(SERVER_KEY)) ?? "").trim();
  return isServerId(server) ? server : DEFAULT_SERVER;
}

export async function setServer(server: ServerId): Promise<void> {
  await AsyncStorage.setItem(SERVER_KEY, server);
}

export async function clearSession(): Promise<void> {
  await Promise.all(Object.values(KEYS).map((key) => AsyncStorage.removeItem(key)));
}

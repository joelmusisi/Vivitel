import React from "react";
import ReactTestRenderer from "react-test-renderer";
import { SafeAreaProvider } from "react-native-safe-area-context";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { login } from "../src/api/auth";
import { getServer, getSiteName, getTenantId, clearSession, setApiKey, setSiteName, setTenantId } from "../src/storage/session";
import LoginScreen from "../src/screens/LoginScreen";
import { useAuth } from "../src/context/AuthContext";

jest.mock("@react-native-async-storage/async-storage", () => {
  const store = new Map<string, string>();
  return {
    getItem: async (key: string) => store.get(key) ?? null,
    setItem: async (key: string, value: string) => { store.set(key, value); },
    removeItem: async (key: string) => { store.delete(key); },
    clear: async () => { store.clear(); }
  };
});
jest.mock("../src/context/AuthContext", () => ({ useAuth: jest.fn() }));

beforeEach(async () => {
  await AsyncStorage.clear();
  jest.restoreAllMocks();
});

it("logs in to the selected region without sending an old session or site", async () => {
  await setApiKey("old-token");
  await setTenantId("old-tenant");
  await setSiteName("old-site");
  const fetchMock = jest.spyOn(globalThis, "fetch")
    .mockResolvedValueOnce({ ok: true, text: async () => JSON.stringify({ token: "new-token" }) } as Response)
    .mockResolvedValueOnce({ ok: true, text: async () => JSON.stringify({ tenantId: "za-tenant" }) } as Response);

  expect(await login("user@example.com", "password", "za")).toEqual({ ok: true });
  const loginRequest = fetchMock.mock.calls[0][1] as RequestInit;
  expect(JSON.parse(String(loginRequest.body))).toEqual({ email: "user@example.com", password: "password", region: "za" });
  expect(loginRequest.headers).not.toHaveProperty("x-api-key");
  const meRequest = fetchMock.mock.calls[1][1] as RequestInit;
  expect(meRequest.headers).toHaveProperty("x-api-key", "new-token");
  expect(meRequest.headers).not.toHaveProperty("x-tenant-id");
  expect(await getTenantId()).toBe("za-tenant");
  expect(await getSiteName()).toBe("");
  await clearSession();
  expect(await getServer()).toBe("za");
});

it("submits the server selected on the login screen", async () => {
  const signIn = jest.fn().mockResolvedValue({ ok: true });
  jest.mocked(useAuth).mockReturnValue({
    signIn,
    emailHint: "",
    serverHint: "us",
    bootstrapping: false,
    signedIn: false,
    tenantId: "",
    allowedTenants: [],
    siteName: "",
    signOut: jest.fn(),
    refresh: jest.fn(),
    setActiveTenant: jest.fn(),
    setActiveSite: jest.fn()
  });
  let renderer: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(() => {
    renderer = ReactTestRenderer.create(
      <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 24, right: 0, bottom: 16, left: 0 } }}>
        <LoginScreen />
      </SafeAreaProvider>
    );
  });
  const root = renderer!.root;
  await ReactTestRenderer.act(() => {
    root.findByProps({ testID: "server-za" }).props.onPress();
    root.findByProps({ placeholder: "you@company.com" }).props.onChangeText("user@example.com");
    root.findByProps({ placeholder: "Password" }).props.onChangeText("password");
  });
  await ReactTestRenderer.act(async () => {
    root.findByProps({ testID: "sign-in" }).props.onPress();
  });
  expect(signIn).toHaveBeenCalledWith("user@example.com", "password", "za");
}, 60000);

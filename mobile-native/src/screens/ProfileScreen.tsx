import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View
} from "react-native";
import { useNavigation } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { refreshAuthMe } from "../api/auth";
import { fetchHierarchy, type HierarchyDealer } from "../api/fleet";
import { APP_NAME, PRIVACY_POLICY_URL } from "../config";
import { useAuth } from "../context/AuthContext";
import type { MainStackParamList } from "../navigation/types";
import { getLastLoginEmail } from "../storage/session";

type SiteOption = {
  id: string;
  name: string;
  context: string;
};

function getSites(dealers: HierarchyDealer[]): SiteOption[] {
  const options: SiteOption[] = [];
  for (const dealer of dealers) {
    for (const organisation of dealer.organisations ?? []) {
      for (const database of organisation.databases ?? []) {
        for (const site of database.sites ?? []) {
          const name = String(site.name ?? "").trim();
          if (!name) continue;
          options.push({
            id: [dealer.id, organisation.id, database.id, site.id].join(":"),
            name,
            context: [dealer.name, organisation.name, database.name].filter(Boolean).join(" · ")
          });
        }
      }
    }
  }
  return options;
}

export default function ProfileScreen() {
  const navigation = useNavigation<NativeStackNavigationProp<MainStackParamList>>();
  const {
    signOut,
    tenantId,
    allowedTenants,
    siteName,
    setActiveTenant,
    setActiveSite
  } = useAuth();
  const [email, setEmail] = useState("");
  const [hierarchy, setHierarchy] = useState<HierarchyDealer[]>([]);
  const [loading, setLoading] = useState(true);
  const [savingScope, setSavingScope] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [storedEmail, me, dealers] = await Promise.all([
        getLastLoginEmail(),
        refreshAuthMe(),
        fetchHierarchy()
      ]);
      setEmail(storedEmail || String(me?.principal?.email ?? "").trim());
      setHierarchy(dealers);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Could not load your profile and site access.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, tenantId]);

  const sites = useMemo(() => getSites(hierarchy), [hierarchy]);
  const uniqueSites = useMemo(() => {
    const seen = new Set<string>();
    return sites.filter((site) => {
      const key = site.name.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }, [sites]);
  const orgCount = hierarchy.reduce((sum, dealer) => sum + (dealer.organisations?.length ?? 0), 0);

  const chooseTenant = async (value: string) => {
    if (value === tenantId) return;
    setSavingScope(true);
    setError("");
    try {
      await setActiveTenant(value);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Could not switch organisation.");
    } finally {
      setSavingScope(false);
    }
  };

  const chooseSite = async (value: string) => {
    setSavingScope(true);
    setError("");
    try {
      await setActiveSite(value);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Could not save your site selection.");
    } finally {
      setSavingScope(false);
    }
  };

  return (
    <ScrollView style={styles.root} contentContainerStyle={styles.content}>
      <Text style={styles.title}>Profile</Text>
      {error ? <Text style={styles.error}>{error}</Text> : null}
      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator color="#38bdf8" />
          <Text style={styles.muted}>Loading profile…</Text>
        </View>
      ) : (
        <>
          <View style={styles.card}>
            <Text style={styles.label}>Signed in as</Text>
            <Text style={styles.value}>{email || "Unknown user"}</Text>
          </View>

          <View style={styles.card}>
            <Text style={styles.sectionTitle}>Organisation and site</Text>
            {savingScope ? <ActivityIndicator color="#38bdf8" style={styles.scopeSpinner} /> : null}
            <Text style={styles.label}>Organisation</Text>
            {allowedTenants.length === 0 ? (
              <Text style={styles.muted}>No organisation choices were returned for this account.</Text>
            ) : (
              allowedTenants.map((allowedTenant) => (
                <Pressable
                  key={allowedTenant}
                  style={[styles.option, allowedTenant === tenantId && styles.optionActive]}
                  onPress={() => void chooseTenant(allowedTenant)}
                  disabled={savingScope}
                >
                  <Text style={[styles.optionTitle, allowedTenant === tenantId && styles.optionTitleActive]}>
                    {allowedTenant === tenantId ? "✓ " : ""}
                    {allowedTenant}
                  </Text>
                </Pressable>
              ))
            )}

            <Text style={[styles.label, styles.siteHeading]}>Site</Text>
            <Pressable
              style={[styles.option, !siteName && styles.optionActive]}
              onPress={() => void chooseSite("")}
              disabled={savingScope}
            >
              <Text style={[styles.optionTitle, !siteName && styles.optionTitleActive]}>
                {!siteName ? "✓ " : ""}All sites
              </Text>
            </Pressable>
            {uniqueSites.map((site) => (
              <Pressable
                key={site.id}
                style={[styles.option, siteName === site.name && styles.optionActive]}
                onPress={() => void chooseSite(site.name)}
                disabled={savingScope}
              >
                <Text style={[styles.optionTitle, siteName === site.name && styles.optionTitleActive]}>
                  {siteName === site.name ? "✓ " : ""}
                  {site.name}
                </Text>
                {site.context ? <Text style={styles.optionSub}>{site.context}</Text> : null}
              </Pressable>
            ))}
            {!loading && uniqueSites.length === 0 ? (
              <Text style={styles.muted}>No sites were found for this organisation.</Text>
            ) : null}
            <Text style={styles.hint}>
              {hierarchy.length} dealer{hierarchy.length === 1 ? "" : "s"} · {orgCount} organisation
              {orgCount === 1 ? "" : "s"}
            </Text>
          </View>

          <Pressable
            style={styles.settings}
            onPress={() => navigation.navigate("PersonalSettings")}
          >
            <View>
              <Text style={styles.optionTitle}>Personal settings</Text>
              <Text style={styles.optionSub}>Name, phone, regional preferences and password</Text>
            </View>
            <Text style={styles.chevron}>›</Text>
          </Pressable>

          <View style={styles.card}>
            <Text style={styles.label}>App</Text>
            <Text style={styles.value}>{APP_NAME}</Text>
            <Text style={styles.hint}>Native mobile app</Text>
          </View>

          <Pressable
            {...pressFeedback}
            style={({ pressed }) => [styles.signOut, pressedStyle(pressed)]}
            onPress={confirmSignOut}
          >
            <Text style={styles.signOutText}>Sign out</Text>
          </Pressable>
        </>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: "#0b1220" },
  content: { padding: 18, paddingBottom: 36 },
  title: { color: "#f8fafc", fontSize: 24, fontWeight: "700", marginBottom: 16 },
  center: { alignItems: "center", gap: 10, padding: 24 },
  card: {
    backgroundColor: "#111827",
    borderRadius: 16,
    padding: 16,
    borderWidth: 1,
    borderColor: "#1f2937",
    marginBottom: 12
  },
  label: { color: "#94a3b8", fontSize: 12, fontWeight: "600", marginBottom: 7 },
  sectionTitle: { color: "#f8fafc", fontSize: 17, fontWeight: "700", marginBottom: 14 },
  siteHeading: { marginTop: 16 },
  value: { color: "#f8fafc", fontSize: 16, fontWeight: "600" },
  hint: { color: "#64748b", marginTop: 12, fontSize: 13, lineHeight: 18 },
  muted: { color: "#94a3b8", lineHeight: 20 },
  error: {
    color: "#fecaca",
    backgroundColor: "#450a0a",
    borderRadius: 10,
    padding: 12,
    marginBottom: 12
  },
  scopeSpinner: { alignSelf: "flex-start", marginBottom: 10 },
  option: {
    padding: 12,
    backgroundColor: "#0b1220",
    borderRadius: 10,
    borderWidth: 1,
    borderColor: "#1f2937",
    marginBottom: 7
  },
  optionActive: { borderColor: "#38bdf8", backgroundColor: "#082f49" },
  optionTitle: { color: "#e2e8f0", fontWeight: "600" },
  optionTitleActive: { color: "#7dd3fc" },
  optionSub: { color: "#64748b", fontSize: 12, marginTop: 4 },
  settings: {
    backgroundColor: "#111827",
    borderRadius: 14,
    padding: 16,
    borderWidth: 1,
    borderColor: "#1f2937",
    marginBottom: 12,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between"
  },
  chevron: { color: "#38bdf8", fontSize: 26 },
  signOut: {
    marginTop: 8,
    backgroundColor: "#1f2937",
    borderRadius: 12,
    paddingVertical: 14,
    alignItems: "center",
    borderWidth: 1,
    borderColor: "#334155",
    overflow: "hidden"
  },
  signOutText: { color: "#f87171", fontWeight: "700", fontSize: 16 }
});

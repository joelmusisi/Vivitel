import React, { useCallback, useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Alert, Linking, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useNavigation } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { refreshAuthMe } from "../api/auth";
import { fetchHierarchy, type HierarchyDealer } from "../api/fleet";
import { APP_NAME, PRIVACY_POLICY_URL } from "../config";
import { useAuth } from "../context/AuthContext";
import type { MainStackParamList } from "../navigation/types";
import { getLastLoginEmail } from "../storage/session";
import { sitesFromHierarchy, tenantLabel, type SiteOption } from "../utils/siteScope";
import { Button, Card, Icon, IconTile, Loading, Notice, SectionTitle } from "../components/ui";
import { cardElevation, colors, GUTTER, pressedStyle, pressFeedback, radius } from "../theme/platform";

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

  const sites = useMemo(() => sitesFromHierarchy(hierarchy), [hierarchy]);

  const confirmSignOut = () =>
    Alert.alert("Sign out?", "You will stop receiving fleet alerts on this device.", [
      { text: "Cancel", style: "cancel" },
      { text: "Sign out", style: "destructive", onPress: () => void signOut() }
    ]);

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

  const chooseSite = async (site: SiteOption | null) => {
    setSavingScope(true);
    setError("");
    try {
      await setActiveSite(site?.name ?? "", site?.tenantId);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Could not save your site selection.");
    } finally {
      setSavingScope(false);
    }
  };

  const option = (key: string, title: string, selected: boolean, onPress: () => void, context?: string) => (
    <Pressable
      key={key}
      accessibilityRole="radio"
      accessibilityState={{ checked: selected, disabled: savingScope }}
      style={[styles.option, selected && styles.optionActive]}
      onPress={onPress}
      disabled={savingScope}
    >
      <View style={styles.flex}>
        <Text style={[styles.optionTitle, selected && styles.optionTitleActive]}>{title}</Text>
        {context ? <Text style={styles.optionSub}>{context}</Text> : null}
      </View>
      <Icon
        name={selected ? "check-circle" : "circle-outline"}
        size={22}
        color={selected ? colors.accent : colors.textFaint}
      />
    </Pressable>
  );

  return (
    <ScrollView style={styles.root} contentContainerStyle={styles.content}>
      {error ? <Notice kind="error">{error}</Notice> : null}
      {loading ? (
        <Loading label="Loading profile…" />
      ) : (
        <>
          <Card style={styles.person}>
            <View style={styles.avatar}>
              <Text style={styles.avatarText}>{(email[0] ?? "?").toUpperCase()}</Text>
            </View>
            <View style={styles.flex}>
              <Text style={styles.personLabel}>Signed in as</Text>
              <Text numberOfLines={1} style={styles.personEmail}>{email || "Unknown user"}</Text>
            </View>
          </Card>

          <Card>
            <View style={styles.cardHead}>
              <SectionTitle>Organisation</SectionTitle>
              {savingScope ? <ActivityIndicator color={colors.accent} /> : null}
            </View>
            {allowedTenants.length === 0 ? (
              <Text style={styles.muted}>No organisation choices were returned for this account.</Text>
            ) : (
              allowedTenants.map((tenant, index) => {
                const label = tenantLabel(hierarchy, tenant);
                return option(
                  tenant,
                  label?.name ?? `Organisation ${index + 1}`,
                  tenant === tenantId,
                  () => void chooseTenant(tenant),
                  label?.context
                );
              })
            )}

            <View style={styles.siteHeading}>
              <SectionTitle>Site</SectionTitle>
            </View>
            {option("all", "All sites", !siteName, () => void chooseSite(null), "Every site in the selected organisation")}
            {sites.map((site) =>
              option(
                site.id,
                site.name,
                siteName === site.name && tenantId === site.tenantId,
                () => void chooseSite(site),
                site.context
              )
            )}
            {sites.length === 0 ? <Text style={styles.muted}>No sites were found for this account.</Text> : null}
          </Card>

          <View style={[styles.links, cardElevation]}>
            <Pressable
              accessibilityRole="button"
              {...pressFeedback}
              style={({ pressed }) => [styles.link, pressedStyle(pressed)]}
              onPress={() => navigation.navigate("PersonalSettings")}
            >
              <IconTile name="account-cog-outline" />
              <View style={styles.flex}>
                <Text style={styles.optionTitle}>Personal settings</Text>
                <Text style={styles.optionSub}>Name, phone, regional preferences and password</Text>
              </View>
              <Icon name="chevron-right" color={colors.textFaint} />
            </Pressable>
            <Pressable
              accessibilityRole="link"
              {...pressFeedback}
              style={({ pressed }) => [styles.link, styles.divider, pressedStyle(pressed)]}
              onPress={() => void Linking.openURL(PRIVACY_POLICY_URL).catch(() => {})}
            >
              <IconTile name="shield-check-outline" />
              <Text style={[styles.optionTitle, styles.flex]}>Privacy policy</Text>
              <Icon name="open-in-new" size={20} color={colors.textFaint} />
            </Pressable>
          </View>

          <Button title="Sign out" variant="danger" icon="logout" onPress={confirmSignOut} />
          <Text style={styles.footer}>{APP_NAME}</Text>
        </>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.page },
  content: { padding: GUTTER, paddingBottom: 28 },
  flex: { flex: 1, minWidth: 0 },
  person: { flexDirection: "row", alignItems: "center", gap: 14 },
  avatar: { width: 52, height: 52, borderRadius: 26, backgroundColor: colors.accent, alignItems: "center", justifyContent: "center" },
  avatarText: { color: colors.onDark, fontSize: 22, fontWeight: "800" },
  personLabel: { color: colors.textMuted, fontSize: 13 },
  personEmail: { color: colors.text, fontSize: 16, fontWeight: "700", marginTop: 2 },
  cardHead: { flexDirection: "row", justifyContent: "space-between" },
  siteHeading: { marginTop: 14 },
  muted: { color: colors.textMuted, lineHeight: 20 },
  option: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 50,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: radius.field,
    borderWidth: 1,
    borderColor: colors.border,
    marginBottom: 8
  },
  optionActive: { borderColor: colors.accent, backgroundColor: colors.accentSoft },
  optionTitle: { color: colors.text, fontSize: 15, fontWeight: "600" },
  optionTitleActive: { color: colors.accent },
  optionSub: { color: colors.textMuted, fontSize: 13, marginTop: 2 },
  links: { backgroundColor: colors.surface, borderRadius: radius.card, marginBottom: 14 },
  link: { flexDirection: "row", alignItems: "center", gap: 14, padding: 14 },
  divider: { borderTopWidth: 1, borderTopColor: colors.border },
  footer: { color: colors.textMuted, fontSize: 13, textAlign: "center", marginTop: 18 }
});

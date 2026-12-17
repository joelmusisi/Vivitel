import React, { useCallback, useEffect, useState } from "react";
import { KeyboardAvoidingView, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { fetchUserProfile, updateUserProfile, type UserProfile } from "../api/profile";
import { Button, Card, Field, FieldLabel, Loading, Notice, SectionTitle } from "../components/ui";
import { colors, GUTTER, radius } from "../theme/platform";

type SettingsDraft = {
  firstName: string;
  lastName: string;
  phone: string;
  country: string;
  language: string;
  timezone: string;
  format: string;
  measurementUnits: "metric" | "imperial";
};

const emptyDraft: SettingsDraft = {
  firstName: "",
  lastName: "",
  phone: "",
  country: "",
  language: "en",
  timezone: "",
  format: "en-GB",
  measurementUnits: "metric"
};

function draftFromProfile(profile: UserProfile): SettingsDraft {
  const nameParts = String(profile.name ?? "").trim().split(/\s+/).filter(Boolean);
  return {
    firstName: String(profile.firstName ?? nameParts[0] ?? ""),
    lastName: String(profile.lastName ?? nameParts.slice(1).join(" ")),
    phone: String(profile.phone ?? ""),
    country: String(profile.country ?? ""),
    language: String(profile.language || "en"),
    timezone: String(profile.timezone ?? ""),
    format: String(profile.format || "en-GB"),
    measurementUnits: profile.measurementUnits === "imperial" ? "imperial" : "metric"
  };
}

export default function PersonalSettingsScreen() {
  const insets = useSafeAreaInsets();
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [draft, setDraft] = useState(emptyDraft);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [passwordSaving, setPasswordSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const result = await fetchUserProfile();
      setProfile(result);
      setDraft(draftFromProfile(result));
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Unable to load your profile.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const patch = (value: Partial<SettingsDraft>) => {
    setDraft((current) => ({ ...current, ...value }));
    setMessage("");
  };

  const save = async () => {
    const firstName = draft.firstName.trim();
    if (!firstName) {
      setError("First name is required.");
      return;
    }
    setSaving(true);
    setError("");
    setMessage("");
    try {
      const updated = await updateUserProfile({
        name: [firstName, draft.lastName.trim()].filter(Boolean).join(" "),
        firstName,
        lastName: draft.lastName.trim(),
        phone: draft.phone.trim(),
        country: draft.country.trim(),
        language: draft.language.trim() || "en",
        timezone: draft.timezone.trim(),
        format: draft.format.trim() || "en-GB",
        measurementUnits: draft.measurementUnits
      });
      if (updated) setProfile(updated);
      setMessage("Personal settings saved.");
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Unable to save personal settings.");
    } finally {
      setSaving(false);
    }
  };

  const savePassword = async () => {
    setError("");
    setMessage("");
    if (!currentPassword) {
      setError("Enter your current password.");
      return;
    }
    if (newPassword.length < 8) {
      setError("New password must be at least 8 characters.");
      return;
    }
    if (newPassword !== confirmPassword) {
      setError("New password and confirmation do not match.");
      return;
    }
    setPasswordSaving(true);
    try {
      await updateUserProfile({ currentPassword, newPassword });
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      setMessage("Password updated.");
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Unable to update your password.");
    } finally {
      setPasswordSaving(false);
    }
  };

  const textField = (
    label: string,
    value: string,
    onChangeText: (text: string) => void,
    options: {
      keyboardType?: "default" | "phone-pad";
      autoCapitalize?: "none" | "sentences";
      secureTextEntry?: boolean;
    } = {}
  ) => (
    <View style={styles.field} key={label}>
      <FieldLabel>{label}</FieldLabel>
      <Field
        accessibilityLabel={label}
        value={value}
        onChangeText={onChangeText}
        autoCapitalize={options.autoCapitalize ?? "sentences"}
        keyboardType={options.keyboardType ?? "default"}
        secureTextEntry={options.secureTextEntry}
      />
    </View>
  );

  if (loading) {
    return (
      <View style={styles.root}>
        <Loading label="Loading settings…" />
      </View>
    );
  }

  return (
    <KeyboardAvoidingView style={styles.root} behavior="padding">
    <ScrollView
      contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 28 }]}
      keyboardShouldPersistTaps="handled"
    >
      {error ? <Notice kind="error">{error}</Notice> : null}
      {message ? <Notice kind="success">{message}</Notice> : null}

      <Card>
        <SectionTitle>Personal details</SectionTitle>
        <Text style={styles.email}>{profile?.email || "Email unavailable"}</Text>
        {textField("First name", draft.firstName, (firstName) => patch({ firstName }))}
        {textField("Last name", draft.lastName, (lastName) => patch({ lastName }))}
        {textField("Phone", draft.phone, (phone) => patch({ phone }), { keyboardType: "phone-pad" })}
        {textField("Country", draft.country, (country) => patch({ country }))}
      </Card>

      <Card>
        <SectionTitle>Regional preferences</SectionTitle>
        {textField("Language code", draft.language, (language) => patch({ language }), {
          autoCapitalize: "none"
        })}
        {textField("Time zone", draft.timezone, (timezone) => patch({ timezone }), {
          autoCapitalize: "none"
        })}
        {textField("Regional format", draft.format, (format) => patch({ format }), {
          autoCapitalize: "none"
        })}
        <FieldLabel>Measurement units</FieldLabel>
        <View style={styles.choiceRow}>
          {(["metric", "imperial"] as const).map((units) => (
            <Pressable
              key={units}
              style={[styles.choice, draft.measurementUnits === units && styles.choiceActive]}
              accessibilityRole="radio"
              accessibilityState={{ checked: draft.measurementUnits === units }}
              onPress={() => patch({ measurementUnits: units })}
            >
              <Text style={[styles.choiceText, draft.measurementUnits === units && styles.choiceTextActive]}>
                {units === "metric" ? "Metric" : "Imperial"}
              </Text>
            </Pressable>
          ))}
        </View>
        <Button title="Save settings" busy={saving} onPress={() => void save()} />
      </Card>

      {profile?.canChangePassword ? (
        <Card>
          <SectionTitle>Change password</SectionTitle>
          {textField("Current password", currentPassword, setCurrentPassword, {
            autoCapitalize: "none",
            secureTextEntry: true
          })}
          {textField("New password", newPassword, setNewPassword, {
            autoCapitalize: "none",
            secureTextEntry: true
          })}
          {textField("Confirm new password", confirmPassword, setConfirmPassword, {
            autoCapitalize: "none",
            secureTextEntry: true
          })}
          <Button title="Update password" variant="secondary" busy={passwordSaving} onPress={() => void savePassword()} />
        </Card>
      ) : null}
    </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.page },
  content: { padding: GUTTER },
  email: { color: colors.textMuted, marginTop: -6, marginBottom: 16 },
  field: { marginBottom: 14 },
  choiceRow: { flexDirection: "row", backgroundColor: colors.field, borderRadius: radius.field, padding: 4, marginBottom: 18 },
  choice: { flex: 1, minHeight: 42, alignItems: "center", justifyContent: "center", borderRadius: 11 },
  choiceActive: { backgroundColor: colors.accent },
  choiceText: { color: colors.textMuted, fontWeight: "600" },
  choiceTextActive: { color: colors.onDark }
});

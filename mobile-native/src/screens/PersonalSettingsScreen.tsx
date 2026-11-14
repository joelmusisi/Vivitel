import React, { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View
} from "react-native";
import { fetchUserProfile, updateUserProfile, type UserProfile } from "../api/profile";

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
      <Text style={styles.label}>{label}</Text>
      <TextInput
        style={styles.input}
        value={value}
        onChangeText={onChangeText}
        placeholder={label}
        placeholderTextColor="#64748b"
        autoCapitalize={options.autoCapitalize ?? "sentences"}
        keyboardType={options.keyboardType ?? "default"}
        secureTextEntry={options.secureTextEntry}
      />
    </View>
  );

  if (loading) {
    return (
      <View style={styles.center}>
        <ActivityIndicator color="#38bdf8" />
        <Text style={styles.muted}>Loading settings…</Text>
      </View>
    );
  }

  return (
    <ScrollView style={styles.root} contentContainerStyle={styles.content}>
      {error ? <Text style={styles.error}>{error}</Text> : null}
      {message ? <Text style={styles.success}>{message}</Text> : null}

      <View style={styles.card}>
        <Text style={styles.sectionTitle}>Personal details</Text>
        <Text style={styles.email}>{profile?.email || "Email unavailable"}</Text>
        {textField("First name", draft.firstName, (firstName) => patch({ firstName }))}
        {textField("Last name", draft.lastName, (lastName) => patch({ lastName }))}
        {textField("Phone", draft.phone, (phone) => patch({ phone }), { keyboardType: "phone-pad" })}
        {textField("Country", draft.country, (country) => patch({ country }))}
      </View>

      <View style={styles.card}>
        <Text style={styles.sectionTitle}>Regional preferences</Text>
        {textField("Language code", draft.language, (language) => patch({ language }), {
          autoCapitalize: "none"
        })}
        {textField("Time zone", draft.timezone, (timezone) => patch({ timezone }), {
          autoCapitalize: "none"
        })}
        {textField("Regional format", draft.format, (format) => patch({ format }), {
          autoCapitalize: "none"
        })}
        <Text style={styles.label}>Measurement units</Text>
        <View style={styles.choiceRow}>
          {(["metric", "imperial"] as const).map((units) => (
            <Pressable
              key={units}
              style={[styles.choice, draft.measurementUnits === units && styles.choiceActive]}
              onPress={() => patch({ measurementUnits: units })}
            >
              <Text style={[styles.choiceText, draft.measurementUnits === units && styles.choiceTextActive]}>
                {units === "metric" ? "Metric" : "Imperial"}
              </Text>
            </Pressable>
          ))}
        </View>
        <Pressable style={styles.button} onPress={() => void save()} disabled={saving}>
          {saving ? <ActivityIndicator color="#0f172a" /> : <Text style={styles.buttonText}>Save settings</Text>}
        </Pressable>
      </View>

      {profile?.canChangePassword ? (
        <View style={styles.card}>
          <Text style={styles.sectionTitle}>Change password</Text>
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
          <Pressable
            style={[styles.button, styles.secondaryButton]}
            onPress={() => void savePassword()}
            disabled={passwordSaving}
          >
            {passwordSaving ? (
              <ActivityIndicator color="#38bdf8" />
            ) : (
              <Text style={[styles.buttonText, styles.secondaryButtonText]}>Update password</Text>
            )}
          </Pressable>
        </View>
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: "#0b1220" },
  content: { padding: 18, paddingBottom: 36 },
  center: {
    flex: 1,
    backgroundColor: "#0b1220",
    alignItems: "center",
    justifyContent: "center",
    gap: 10
  },
  muted: { color: "#94a3b8" },
  error: { color: "#f87171", marginBottom: 12 },
  success: {
    color: "#86efac",
    backgroundColor: "#052e16",
    borderRadius: 10,
    padding: 12,
    marginBottom: 12
  },
  card: {
    backgroundColor: "#111827",
    borderRadius: 14,
    borderWidth: 1,
    borderColor: "#1f2937",
    padding: 16,
    marginBottom: 14
  },
  sectionTitle: { color: "#f8fafc", fontSize: 17, fontWeight: "700", marginBottom: 8 },
  email: { color: "#94a3b8", marginBottom: 16 },
  field: { marginBottom: 12 },
  label: { color: "#cbd5e1", fontSize: 13, fontWeight: "600", marginBottom: 6 },
  input: {
    color: "#f8fafc",
    backgroundColor: "#0b1220",
    borderWidth: 1,
    borderColor: "#334155",
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 11
  },
  choiceRow: { flexDirection: "row", gap: 8, marginTop: 2, marginBottom: 14 },
  choice: {
    flex: 1,
    alignItems: "center",
    borderWidth: 1,
    borderColor: "#334155",
    borderRadius: 10,
    paddingVertical: 11
  },
  choiceActive: { borderColor: "#38bdf8", backgroundColor: "#082f49" },
  choiceText: { color: "#94a3b8", fontWeight: "600" },
  choiceTextActive: { color: "#7dd3fc" },
  button: {
    alignItems: "center",
    justifyContent: "center",
    minHeight: 46,
    backgroundColor: "#38bdf8",
    borderRadius: 10,
    paddingHorizontal: 14,
    marginTop: 2
  },
  buttonText: { color: "#0f172a", fontWeight: "700" },
  secondaryButton: { backgroundColor: "transparent", borderWidth: 1, borderColor: "#334155" },
  secondaryButtonText: { color: "#38bdf8" }
});

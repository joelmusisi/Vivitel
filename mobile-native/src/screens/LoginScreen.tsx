import React, { useState } from "react";
import { Image, KeyboardAvoidingView, Pressable, ScrollView, StatusBar, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { requestPasswordReset } from "../api/auth";
import { Button, Field, FieldLabel, Icon, Notice } from "../components/ui";
import { SERVERS } from "../config";
import { useAuth } from "../context/AuthContext";
import { colors, floatElevation, radius } from "../theme/platform";

export default function LoginScreen() {
  const { signIn, emailHint, serverHint } = useAuth();
  const insets = useSafeAreaInsets();
  const [email, setEmail] = useState(emailHint);
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [server, setServer] = useState(serverHint);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [resetting, setResetting] = useState(false);

  const onSubmit = async () => {
    setError("");
    setMessage("");
    const trimmedEmail = email.trim();
    if (!trimmedEmail || !password) {
      setError("Enter your email and password.");
      return;
    }
    setSubmitting(true);
    try {
      const result = await signIn(trimmedEmail, password, server);
      if (!result.ok) setError(result.error);
    } finally {
      setSubmitting(false);
    }
  };

  const onForgotPassword = async () => {
    setError("");
    setMessage("");
    const trimmedEmail = email.trim();
    if (!trimmedEmail) {
      setError("Enter your email first, then tap Forgot password.");
      return;
    }
    setResetting(true);
    try {
      await requestPasswordReset(trimmedEmail);
      setMessage("If an account exists for this email, reset instructions will be sent.");
    } catch {
      setError("Could not request a password reset. Please try again.");
    } finally {
      setResetting(false);
    }
  };

  return (
    <View style={styles.root}>
      <StatusBar barStyle="light-content" />
      <Image source={require("../assets/login-backdrop.jpg")} style={styles.backdrop} resizeMode="cover" />
      <KeyboardAvoidingView style={styles.flex} behavior="padding">
        <ScrollView
          contentContainerStyle={[styles.content, { paddingTop: insets.top + 32, paddingBottom: insets.bottom + 24 }]}
          keyboardShouldPersistTaps="handled"
        >
          <Image
            source={require("../assets/logo-white.png")}
            style={styles.logo}
            resizeMode="contain"
            accessibilityLabel="VIVI Telematics"
          />

          <View style={[styles.card, floatElevation]}>
            <Text accessibilityRole="header" style={styles.title}>Welcome back</Text>
            <Text style={styles.subtitle}>Sign in to your fleet account</Text>

            <FieldLabel>Server</FieldLabel>
            <View accessibilityRole="radiogroup" style={styles.servers}>
              {SERVERS.map((item) => {
                const selected = server === item.id;
                return (
                  <Pressable
                    key={item.id}
                    testID={`server-${item.id}`}
                    accessibilityRole="radio"
                    accessibilityState={{ checked: selected, disabled: submitting }}
                    style={[styles.server, selected && styles.serverSelected]}
                    disabled={submitting}
                    onPress={() => setServer(item.id)}
                  >
                    <Text numberOfLines={1} maxFontSizeMultiplier={1.2} style={[styles.serverText, selected && styles.serverTextSelected]}>
                      {item.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            <FieldLabel>Email</FieldLabel>
            <Field
              icon="email-outline"
              style={styles.gap}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="email-address"
              // Lets iCloud Keychain / Google Password Manager offer saved fleet logins.
              textContentType="username"
              autoComplete="email"
              returnKeyType="next"
              placeholder="you@company.com"
              value={email}
              onChangeText={setEmail}
              editable={!submitting}
            />

            <View style={styles.passwordRow}>
              <FieldLabel>Password</FieldLabel>
              <Pressable accessibilityRole="button" hitSlop={10} disabled={resetting} onPress={() => void onForgotPassword()}>
                <Text style={styles.forgot}>{resetting ? "Sending…" : "Forgot password?"}</Text>
              </Pressable>
            </View>
            <Field
              icon="lock-outline"
              style={styles.gap}
              secureTextEntry={!showPassword}
              autoCapitalize="none"
              autoCorrect={false}
              textContentType="password"
              autoComplete="password"
              returnKeyType="go"
              placeholder="Password"
              value={password}
              onChangeText={setPassword}
              editable={!submitting}
              onSubmitEditing={() => void onSubmit()}
              trailing={
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={showPassword ? "Hide password" : "Show password"}
                  hitSlop={12}
                  onPress={() => setShowPassword((value) => !value)}
                >
                  <Icon name={showPassword ? "eye-off-outline" : "eye-outline"} size={22} />
                </Pressable>
              }
            />

            {error ? <Notice kind="error">{error}</Notice> : null}
            {message ? <Notice kind="success">{message}</Notice> : null}

            <Button testID="sign-in" title="Sign in" busy={submitting} onPress={() => void onSubmit()} />
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.header },
  flex: { flex: 1 },
  backdrop: { ...StyleSheet.absoluteFill, width: "100%", height: "100%" },
  content: { flexGrow: 1, justifyContent: "center", paddingHorizontal: 20 },
  logo: { width: 190, height: 101, alignSelf: "center", marginBottom: 32 },
  card: { width: "100%", maxWidth: 460, alignSelf: "center", backgroundColor: colors.surface, borderRadius: 26, padding: 22 },
  title: { color: colors.text, fontSize: 26, fontWeight: "800" },
  subtitle: { color: colors.textMuted, fontSize: 15, marginTop: 4, marginBottom: 22 },
  servers: { flexDirection: "row", backgroundColor: colors.field, borderRadius: radius.field, padding: 4, marginBottom: 18 },
  server: { flexGrow: 1, minHeight: 42, alignItems: "center", justifyContent: "center", borderRadius: 11, paddingHorizontal: 8 },
  serverSelected: { backgroundColor: colors.accent },
  serverText: { color: colors.textMuted, fontSize: 14, fontWeight: "600" },
  serverTextSelected: { color: colors.onDark },
  passwordRow: { flexDirection: "row", justifyContent: "space-between" },
  forgot: { color: colors.accent, fontSize: 14, fontWeight: "600" },
  gap: { marginBottom: 18 }
});

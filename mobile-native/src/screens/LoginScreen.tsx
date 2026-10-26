import React, { useState } from "react";
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View
} from "react-native";
import { APP_NAME, SERVERS } from "../config";
import { useAuth } from "../context/AuthContext";
import { pressedStyle, pressFeedback, tapFeedback } from "../theme/platform";

export default function LoginScreen() {
  const { signIn, emailHint, serverHint } = useAuth();
  const [email, setEmail] = useState(emailHint);
  const [password, setPassword] = useState("");
  const [server, setServer] = useState(serverHint);
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const onSubmit = async () => {
    setError("");
    const trimmedEmail = email.trim();
    if (!trimmedEmail || !password) {
      setError("Enter email and password.");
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

  return (
    <KeyboardAvoidingView
      style={styles.root}
      behavior={Platform.OS === "ios" ? "padding" : undefined}
    >
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      <View style={styles.card}>
        <Text style={styles.brand}>{APP_NAME}</Text>
        <Text style={styles.subtitle}>Sign in to your fleet account</Text>

        <Text style={styles.label}>Server</Text>
        <View style={styles.servers}>
          {SERVERS.map((item) => (
            <Pressable
              key={item.id}
              testID={`server-${item.id}`}
              accessibilityRole="radio"
              accessibilityState={{ checked: server === item.id, disabled: submitting }}
              style={[styles.server, server === item.id && styles.serverSelected]}
              disabled={submitting}
              onPress={() => setServer(item.id)}
            >
              <Text style={[styles.serverText, server === item.id && styles.serverTextSelected]}>{item.label}</Text>
            </Pressable>
          ))}
        </View>

        <Text style={styles.label}>Email</Text>
        <TextInput
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="email-address"
          // Lets iCloud Keychain / Google Password Manager offer saved fleet logins.
          textContentType="username"
          autoComplete="email"
          returnKeyType="next"
          placeholder="you@company.com"
          placeholderTextColor="#64748b"
          style={styles.input}
          value={email}
          onChangeText={setEmail}
          editable={!submitting}
        />

        <Text style={styles.label}>Password</Text>
        <TextInput
          secureTextEntry
          textContentType="password"
          autoComplete="password"
          returnKeyType="go"
          placeholder="Password"
          placeholderTextColor="#64748b"
          style={styles.input}
          value={password}
          onChangeText={setPassword}
          editable={!submitting}
          onSubmitEditing={() => void onSubmit()}
        />

        {error ? <Text style={styles.error}>{error}</Text> : null}

        <Pressable
          testID="sign-in"
          style={[styles.button, submitting && styles.buttonDisabled]}
          onPress={() => void onSubmit()}
          disabled={submitting}
        >
          {submitting ? (
            <ActivityIndicator color="#0f172a" />
          ) : (
            <Text style={styles.buttonText}>Sign in</Text>
          )}
        </Pressable>
      </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: "#0b1220",
    padding: 24
  },
  content: {
    flexGrow: 1,
    justifyContent: "center"
  },
  card: {
    backgroundColor: "#111827",
    borderRadius: 16,
    padding: 24,
    borderWidth: 1,
    borderColor: "#1f2937"
  },
  brand: {
    color: "#f8fafc",
    fontSize: 24,
    fontWeight: "700",
    marginBottom: 4
  },
  subtitle: {
    color: "#94a3b8",
    marginBottom: 24
  },
  label: {
    color: "#cbd5e1",
    marginBottom: 6,
    fontSize: 13,
    fontWeight: "600"
  },
  servers: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    marginBottom: 16
  },
  server: {
    borderWidth: 1,
    borderColor: "#334155",
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 9
  },
  serverSelected: {
    borderColor: "#38bdf8",
    backgroundColor: "#0c4a6e"
  },
  serverText: {
    color: "#cbd5e1",
    fontWeight: "600"
  },
  serverTextSelected: {
    color: "#f8fafc"
  },
  input: {
    backgroundColor: "#0f172a",
    borderWidth: 1,
    borderColor: "#334155",
    borderRadius: 10,
    color: "#f8fafc",
    paddingHorizontal: 14,
    paddingVertical: 12,
    marginBottom: 16
  },
  error: {
    color: "#f87171",
    marginBottom: 12
  },
  button: {
    backgroundColor: "#38bdf8",
    borderRadius: 10,
    paddingVertical: 14,
    alignItems: "center",
    overflow: "hidden",
    marginTop: 4
  },
  buttonDisabled: {
    opacity: 0.7
  },
  buttonText: {
    color: "#0f172a",
    fontWeight: "700",
    fontSize: 16
  }
});

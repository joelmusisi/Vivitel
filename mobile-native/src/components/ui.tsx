import React, { type ReactNode } from "react";
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type StyleProp,
  type TextInputProps,
  type ViewStyle
} from "react-native";
import { MaterialDesignIcons } from "@react-native-vector-icons/material-design-icons/static";
import { cardElevation, colors, pressedStyle, pressFeedback, radius } from "../theme/platform";

export type IconName = React.ComponentProps<typeof MaterialDesignIcons>["name"];

export function Icon({ name, size = 22, color = colors.textMuted }: { name: IconName; size?: number; color?: string }) {
  return <MaterialDesignIcons name={name} size={size} color={color} />;
}

/** Icon on a soft tinted square, used at the start of cards and list rows. */
export function IconTile({ name, color = colors.accent, tint = colors.accentSoft }: { name: IconName; color?: string; tint?: string }) {
  return (
    <View style={[styles.tile, { backgroundColor: tint }]}>
      <Icon name={name} color={color} />
    </View>
  );
}

export function Card({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return <View style={[styles.card, cardElevation, style]}>{children}</View>;
}

export function SectionTitle({ children }: { children: ReactNode }) {
  return <Text style={styles.sectionTitle}>{children}</Text>;
}

export function Button({
  title,
  onPress,
  busy = false,
  variant = "primary",
  icon,
  testID
}: {
  title: string;
  onPress: () => void;
  busy?: boolean;
  variant?: "primary" | "secondary" | "danger";
  icon?: IconName;
  testID?: string;
}) {
  const tint = variant === "primary" ? colors.onDark : variant === "danger" ? colors.danger : colors.accent;
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityState={{ disabled: busy, busy }}
      accessibilityLabel={title}
      disabled={busy}
      onPress={onPress}
      {...pressFeedback}
      style={({ pressed }) => [
        styles.button,
        variant === "primary" ? styles.buttonPrimary : styles.buttonOutline,
        busy && styles.busy,
        pressedStyle(pressed)
      ]}
    >
      {busy ? (
        <ActivityIndicator color={tint} />
      ) : (
        <>
          {icon ? <Icon name={icon} size={20} color={tint} /> : null}
          <Text style={[styles.buttonText, { color: tint }]}>{title}</Text>
        </>
      )}
    </Pressable>
  );
}

/** Text input with an optional leading icon and trailing control. */
export function Field({ icon, trailing, style, ...input }: TextInputProps & { icon?: IconName; trailing?: ReactNode }) {
  return (
    <View style={[styles.field, style as StyleProp<ViewStyle>]}>
      {icon ? <Icon name={icon} size={20} color={colors.textFaint} /> : null}
      <TextInput placeholderTextColor={colors.textFaint} selectionColor={colors.accent} {...input} style={styles.input} />
      {trailing}
    </View>
  );
}

export function FieldLabel({ children }: { children: ReactNode }) {
  return <Text style={styles.fieldLabel}>{children}</Text>;
}

const NOTICE = {
  error: { icon: "alert-circle-outline", color: colors.danger, tint: colors.dangerSoft },
  warning: { icon: "alert-outline", color: colors.warning, tint: colors.warningSoft },
  success: { icon: "check-circle-outline", color: colors.accent, tint: colors.accentSoft }
} as const;

export function Notice({ kind, children, style }: { kind: keyof typeof NOTICE; children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const look = NOTICE[kind];
  return (
    <View accessibilityLiveRegion="polite" style={[styles.notice, { backgroundColor: look.tint }, style]}>
      <Icon name={look.icon} size={20} color={look.color} />
      <Text style={[styles.noticeText, { color: look.color }]}>{children}</Text>
    </View>
  );
}

export function Loading({ label }: { label: string }) {
  return (
    <View style={styles.state}>
      <ActivityIndicator color={colors.accent} size="large" />
      <Text style={styles.stateText}>{label}</Text>
    </View>
  );
}

export function EmptyState({ icon, title, text }: { icon: IconName; title: string; text?: string }) {
  return (
    <View style={styles.state}>
      <IconTile name={icon} />
      <Text style={styles.stateTitle}>{title}</Text>
      {text ? <Text style={styles.stateText}>{text}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  tile: { width: 42, height: 42, borderRadius: 13, alignItems: "center", justifyContent: "center" },
  card: { backgroundColor: colors.surface, borderRadius: radius.card, padding: 16, marginBottom: 14 },
  sectionTitle: { color: colors.text, fontSize: 16, fontWeight: "700", marginBottom: 12 },
  button: {
    minHeight: 50,
    flexDirection: "row",
    gap: 8,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radius.field,
    paddingHorizontal: 16,
    overflow: "hidden"
  },
  buttonPrimary: { backgroundColor: colors.accent },
  buttonOutline: { backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border },
  busy: { opacity: 0.75 },
  buttonText: { fontSize: 16, fontWeight: "700" },
  field: {
    minHeight: 50,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    backgroundColor: colors.field,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.field,
    paddingHorizontal: 14
  },
  input: { flex: 1, minWidth: 0, color: colors.text, fontSize: 16, paddingVertical: 12 },
  fieldLabel: { color: colors.text, fontSize: 14, fontWeight: "600", marginBottom: 6 },
  notice: { flexDirection: "row", gap: 10, borderRadius: radius.field, padding: 12, marginBottom: 14 },
  noticeText: { flex: 1, fontSize: 14, lineHeight: 20 },
  state: { alignItems: "center", gap: 10, paddingVertical: 40, paddingHorizontal: 24 },
  stateTitle: { color: colors.text, fontSize: 16, fontWeight: "700" },
  stateText: { color: colors.textMuted, textAlign: "center", lineHeight: 20 }
});

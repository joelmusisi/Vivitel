import React from "react";
import { Image, Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAuth } from "../context/AuthContext";
import { colors, GUTTER } from "../theme/platform";
import { Icon } from "./ui";

/** Slate brand header shared by every screen except the map: title, selected site, VIVI logo. */
export default function ScreenHeader({ title, onBack }: { title: string; onBack?: () => void }) {
  const insets = useSafeAreaInsets();
  const { siteName } = useAuth();
  return (
    <View style={[styles.header, { paddingTop: insets.top + 10 }]}>
      {onBack ? (
        <Pressable accessibilityRole="button" accessibilityLabel="Back" hitSlop={10} onPress={onBack} style={styles.back}>
          <Icon name="arrow-left" size={24} color={colors.onDark} />
        </Pressable>
      ) : null}
      <View style={styles.titles}>
        <Text accessibilityRole="header" numberOfLines={1} style={styles.title}>{title}</Text>
        {onBack ? null : (
          <View style={styles.site}>
            <Icon name="map-marker" size={14} color={colors.lime} />
            <Text numberOfLines={1} style={styles.siteText}>{siteName || "All sites"}</Text>
          </View>
        )}
      </View>
      <Image source={require("../assets/logo-white.png")} style={styles.logo} resizeMode="contain" accessibilityLabel="VIVI Telematics" />
    </View>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: colors.header,
    paddingHorizontal: GUTTER,
    paddingBottom: 14,
    borderBottomWidth: 3,
    borderBottomColor: colors.lime
  },
  back: { marginRight: 14 },
  titles: { flex: 1, minWidth: 0 },
  title: { color: colors.onDark, fontSize: 22, fontWeight: "700" },
  site: { flexDirection: "row", alignItems: "center", gap: 4, marginTop: 2 },
  siteText: { flexShrink: 1, color: colors.onDarkMuted, fontSize: 13 },
  logo: { width: 76, height: 40, marginLeft: 12 }
});

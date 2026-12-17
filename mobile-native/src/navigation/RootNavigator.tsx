import React from "react";
import { ActivityIndicator, Image, Linking, StyleSheet, View } from "react-native";
import { NavigationContainer, DefaultTheme, type LinkingOptions } from "@react-navigation/native";
import { createNativeStackNavigator } from "@react-navigation/native-stack";
import { createBottomTabNavigator } from "@react-navigation/bottom-tabs";
import { useAuth } from "../context/AuthContext";
import LoginScreen from "../screens/LoginScreen";
import HomeScreen from "../screens/HomeScreen";
import LiveTrackingScreen from "../screens/LiveTrackingScreen";
import AssetsScreen from "../screens/AssetsScreen";
import AlertsScreen from "../screens/AlertsScreen";
import ProfileScreen from "../screens/ProfileScreen";
import PersonalSettingsScreen from "../screens/PersonalSettingsScreen";
import ScreenHeader from "../components/ScreenHeader";
import TabBar from "./TabBar";
import { initialNotificationLink, onNotificationLink } from "../notifications/push";
import { colors, isIOS } from "../theme/platform";
import { linking as linkingConfig } from "./linking";
import type { MainStackParamList, MainTabParamList, RootStackParamList } from "./types";

const Stack = createNativeStackNavigator<RootStackParamList>();
const MainStack = createNativeStackNavigator<MainStackParamList>();
const Tabs = createBottomTabNavigator<MainTabParamList>();

const theme = {
  ...DefaultTheme,
  colors: { ...DefaultTheme.colors, primary: colors.accent, background: colors.page, card: colors.surface, text: colors.text }
};

/** Deep links from the OS plus taps on push notifications. */
const linking: LinkingOptions<RootStackParamList> = {
  ...linkingConfig,
  async getInitialURL() {
    return (await Linking.getInitialURL()) ?? (await initialNotificationLink());
  },
  subscribe(listener) {
    const urlSub = Linking.addEventListener("url", ({ url }) => listener(url));
    const offNotification = onNotificationLink(listener);
    return () => {
      urlSub.remove();
      offNotification();
    };
  }
};

function MainTabs() {
  return (
    <Tabs.Navigator
      tabBar={(props) => <TabBar {...props} />}
      screenOptions={{
        header: ({ options, route }) => <ScreenHeader title={options.title ?? route.name} />
      }}
    >
      <Tabs.Screen name="Home" component={HomeScreen} options={{ title: "Overview" }} />
      <Tabs.Screen
        name="Map"
        component={LiveTrackingScreen}
        options={{ title: "Map", headerShown: false }}
      />
      <Tabs.Screen name="Assets" component={AssetsScreen} />
      <Tabs.Screen name="Alerts" component={AlertsScreen} />
      <Tabs.Screen name="Profile" component={ProfileScreen} />
    </Tabs.Navigator>
  );
}

function MainStackNavigator() {
  return (
    <MainStack.Navigator
      screenOptions={{
        header: ({ options, route, navigation }) => (
          <ScreenHeader title={options.title ?? route.name} onBack={navigation.goBack} />
        ),
        contentStyle: { backgroundColor: colors.page }
      }}
    >
      <MainStack.Screen name="MainTabs" component={MainTabs} options={{ headerShown: false }} />
      <MainStack.Screen
        name="PersonalSettings"
        component={PersonalSettingsScreen}
        options={{ title: "Personal settings" }}
      />
    </MainStack.Navigator>
  );
}

export default function RootNavigator() {
  const { bootstrapping, signedIn } = useAuth();

  if (bootstrapping) {
    return (
      <View style={styles.boot}>
        <Image source={require("../assets/logo-white.png")} style={styles.bootLogo} resizeMode="contain" />
        <ActivityIndicator size="large" color={colors.lime} />
      </View>
    );
  }

  return (
    <NavigationContainer theme={theme} linking={linking}>
      <Stack.Navigator screenOptions={{ headerShown: false, animation: isIOS ? "default" : "fade_from_bottom" }}>
        {signedIn ? (
          <Stack.Screen name="Main" component={MainStackNavigator} />
        ) : (
          <Stack.Screen name="Login" component={LoginScreen} />
        )}
      </Stack.Navigator>
    </NavigationContainer>
  );
}

const styles = StyleSheet.create({
  boot: {
    flex: 1,
    backgroundColor: colors.header,
    gap: 28,
    alignItems: "center",
    justifyContent: "center"
  },
  bootLogo: { width: 190, height: 101 }
});

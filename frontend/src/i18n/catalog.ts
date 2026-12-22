/**
 * Every English string the app passes through `t()`. Locale files translate a subset of these keys;
 * anything missing renders in English. Add a key here when you wrap new UI text in `t()`.
 */
import { AnalyzeNav, ControlNav, DeliverNav, TrackNav, type NavItem } from "../navData";

export const LOGIN_STRINGS = [
  "Languages",
  "Sign in",
  "Welcome back",
  "Start a 14-day demo",
  "VIVi Mobile (Android Version)",
  "Version {version} · already installed? Tap to update",
  "Basic User access for 14 continuous days",
  "Sign in to {server}",
  "Use the same email and password as on desktop to access your fleet.",
  "Access your unified logistics platform.",
  "Back to website",
  "Unify Your Operations,",
  "Unlock Your Potential.",
  "Intelligent fleet management, vehicle tracking, video telematics, asset monitoring and connectivity solutions — all in one platform.",
  "Portal mode",
  "Ground Fleet",
  "Aerial Ops",
  "Your name",
  "Organisation",
  "Dealer",
  "Database",
  "Site",
  "Server",
  "Work Email",
  "Password",
  "Requesting…",
  "Forgot password?",
  "Hide password",
  "Show password",
  "Remember device",
  "Creating demo…",
  "Signing in…",
  "Create demo and sign in",
  "Access Ground Dashboard →",
  "Access Aerial Dashboard →",
  "Back to sign in",
  "vivi Telematics Platform v{version} · System Status",
  "© {year} Vivitel. All rights reserved.",
  "Enter your name, email, password, and the organisation, dealer, database, and site.",
  "Password must be at least 8 characters.",
  "Could not create the demo account.",
  "Demo account created. Your 14 days have started. Sign in to begin.",
  "Login token was not saved.",
  "Enter email and password.",
  "Login failed.",
  "Enter your email first.",
  "Could not request a password reset.",
  "If an account exists for this email, reset instructions will be sent."
] as const;

export const SHELL_STRINGS = [
  // Software-update notice (login box + header pill)
  "We are currently performing a software update. You may experience intermittent connectivity while the update is in progress.",
  "Software update in progress",
  // Top navigation
  "TRACK",
  "CONTROL",
  "ANALYZE",
  "DELIVER",
  "Stop impersonating",
  "Quick actions",
  "Welcome {name}",
  "User",
  "Chat with live agent",
  "Favorite",
  "Home",
  "Info",
  "Sign out",
  "Switch to light mode",
  "Switch to dark mode",
  "Light mode",
  "Dark mode",
  "(saved for your account)",
  "Could not restore the original session. You are still signed in.",
  "Download failed.",
  // Live chat
  "Live chat",
  "Live support",
  "Agent: {name}",
  "We respond in a few minutes",
  "Support agent",
  "Loading online agents...",
  "Select an online support agent",
  "Name",
  "Email",
  "Replying as {name}",
  "Start a conversation with support.",
  "Chat ended",
  "Reply to customer",
  "Type your message",
  "End chat",
  // Mobile shell
  "Map",
  "Preview",
  "Profile",
  "Primary",
  "Application menu",
  "Close menu",
  "Alerts",
  "No pages available for your access level.",
  // Page frames
  "Page",
  "Content placeholder for {title}.",
  "Access denied",
  "You do not have access to this page.",
  "Not Found",
  "The requested page does not exist.",
  "Temporarily unavailable",
  "Something went wrong",
  "This page hit a temporary loading issue. Try again — your work is not lost.",
  "Try again",
  "Refresh page",
  "Create user",
  "Edit user",
  "User access",
  "Create role",
  "Edit role",
  "Create security group",
  "Edit security group"
] as const;

/** Shared button/label wording, for pages to reuse as they adopt `t()`. */
export const COMMON_STRINGS = [
  "Save",
  "Cancel",
  "Delete",
  "Edit",
  "Add",
  "Close",
  "Search",
  "Export",
  "Refresh",
  "Apply",
  "Reset",
  "Back",
  "Next",
  "Submit",
  "Confirm",
  "Yes",
  "No",
  "Download",
  "Send",
  "Loading...",
  "Settings",
  "Status",
  "Actions"
] as const;

/** Product and brand names stay in English in every language. */
export const BRAND_STRINGS = ["Vivi Insight Agility", "Easytrack", "Mitac software"] as const;

function navStrings(groups: NavItem[]): string[] {
  return groups.flatMap((group) => [group.title, ...group.items.map((item) => item.label)]);
}

export const NAV_STRINGS: string[] = [
  ...new Set([...navStrings(TrackNav), ...navStrings(ControlNav), ...navStrings(AnalyzeNav), ...navStrings(DeliverNav)])
];

export const ALL_MESSAGE_KEYS: ReadonlySet<string> = new Set<string>([
  ...LOGIN_STRINGS,
  ...SHELL_STRINGS,
  ...COMMON_STRINGS,
  ...NAV_STRINGS
]);

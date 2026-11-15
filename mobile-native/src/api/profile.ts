import { apiFetch } from "./client";

export type UserProfile = {
  userId: string;
  name: string;
  email: string;
  phone: string;
  emailLocked: boolean;
  canChangePassword: boolean;
  firstName?: string;
  lastName?: string;
  employer?: string;
  homeNumber?: string;
  workNumber?: string;
  country?: string;
  language?: string;
  timezone?: string;
  format?: string;
  measurementUnits?: "metric" | "imperial";
  consumption?: string;
};

export type UserProfileUpdate = {
  name?: string;
  firstName?: string;
  lastName?: string;
  phone?: string;
  country?: string;
  language?: string;
  timezone?: string;
  format?: string;
  measurementUnits?: "metric" | "imperial";
  currentPassword?: string;
  newPassword?: string;
};

export async function fetchUserProfile(): Promise<UserProfile> {
  const body = await apiFetch<{ profile?: UserProfile }>("/auth/profile", { method: "GET" });
  if (!body?.profile) throw new Error("Unable to load your profile.");
  return body.profile;
}

export async function updateUserProfile(payload: UserProfileUpdate): Promise<UserProfile | null> {
  const body = await apiFetch<{ profile?: UserProfile }>("/auth/profile", {
    method: "PATCH",
    body: JSON.stringify(payload)
  });
  return body?.profile ?? null;
}

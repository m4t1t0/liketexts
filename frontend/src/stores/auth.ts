import { computed, onScopeDispose, ref } from "vue";
import { defineStore } from "pinia";
import {
  api,
  getToken,
  setToken,
  setRefreshToken,
  type Profile,
} from "../api/client";

export const useAuthStore = defineStore("auth", () => {
  const token = ref<string | null>(getToken());
  const profile = ref<Profile | null>(null);

  const isLoggedIn = computed(() => token.value !== null);

  // Client-level silent refresh may fail hard (refresh token expired/revoked):
  // the "liketexts:session-expired" event means the session is definitively over.
  function onSessionExpired(): void {
    token.value = null;
    profile.value = null;
  }
  window.addEventListener("liketexts:session-expired", onSessionExpired);
  onScopeDispose(() => window.removeEventListener("liketexts:session-expired", onSessionExpired));

  async function fetchProfile(): Promise<void> {
    profile.value = await api.me();
  }

  async function updateProfile(input: {
    first_name?: string | null;
    last_name?: string | null;
    avatar_url?: string | null;
  }): Promise<void> {
    profile.value = await api.updateProfile(input);
  }

  async function uploadAvatar(file: File): Promise<void> {
    profile.value = await api.uploadAvatar(file);
  }

  async function login(email: string, password: string): Promise<void> {
    const pair = await api.login(email, password);
    setToken(pair.access_token);
    setRefreshToken(pair.refresh_token);
    token.value = pair.access_token;
    await fetchProfile();
  }

  async function register(
    email: string,
    password: string,
    profile?: { first_name?: string; last_name?: string; avatar_url?: string },
  ): Promise<void> {
    await api.register(email, password, profile);
    await login(email, password);
  }

  function logout(): void {
    setToken(null);
    setRefreshToken(null);
    token.value = null;
    profile.value = null;
  }

  return { token, profile, isLoggedIn, login, register, logout, fetchProfile, updateProfile, uploadAvatar };
});

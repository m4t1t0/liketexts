/**
 * Typed fetch client for the Liketexts API.
 *
 * Response types come from `schema.ts`, generated from `docs/openapi.yaml`
 * (`npm run openapi`). The auth token (localStorage) is attached automatically
 * when present, which also covers endpoints with optional auth.
 */

import type { components } from "./schema";

type S = components["schemas"];

export type Profile = S["Profile"];
export type TokenPair = S["TokenPair"];
export type PostView = S["PostView"];
export type Feed = S["Feed"];
export type WritersList = S["WritersList"];
export type WriterDetail = S["WriterDetail"];
export type AllocationSummary = S["AllocationSummary"];
export type AllocationResult = S["AllocationResult"];
export type CreatedPost = S["CreatedPost"];
export type WriterPosts = S["WriterPosts"];

const API_URL = import.meta.env.VITE_API_URL ?? "http://localhost:5000";
const TOKEN_KEY = "liketexts_token";

/**
 * Resolve an avatar URL to an absolute URL. The backend stores locally
 * uploaded avatars as relative paths (e.g. `/uploads/avatars/x.png`);
 * absolute URLs (http(s), local blob:/data: previews) pass through unchanged.
 */
export function resolveAvatarUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  if (/^(https?:\/\/|blob:|data:)/i.test(url)) return url;
  return `${API_URL}${url.startsWith("/") ? url : `/${url}`}`;
}

export function getToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function setToken(token: string | null): void {
  if (token) localStorage.setItem(TOKEN_KEY, token);
  else localStorage.removeItem(TOKEN_KEY);
}

const REFRESH_TOKEN_KEY = "liketexts_refresh_token";

/** Auth endpoints whose 200 responses persist the token pair client-side. */
const TOKEN_ENDPOINTS = [
  "/api/v1/auth/login",
  "/api/v1/auth/register",
  "/api/v1/auth/refresh",
];

export function getRefreshToken(): string | null {
  return localStorage.getItem(REFRESH_TOKEN_KEY);
}

export function setRefreshToken(token: string | null): void {
  if (token) localStorage.setItem(REFRESH_TOKEN_KEY, token);
  else localStorage.removeItem(REFRESH_TOKEN_KEY);
}

export function clearTokens(): void {
  setToken(null);
  setRefreshToken(null);
}

interface TokenPairLike {
  access_token: string;
  refresh_token: string;
}

function persistTokens(pair: TokenPairLike): void {
  setToken(pair.access_token);
  setRefreshToken(pair.refresh_token);
}

/**
 * Silent refresh: exchange the stored refresh token for a new pair.
 * The backend rotates the refresh token on every use, so concurrent
 * callers must share a single in-flight refresh (single-flight promise).
 */
let refreshInFlight: Promise<boolean> | null = null;

export function refreshTokens(): Promise<boolean> {
  if (refreshInFlight) return refreshInFlight;
  refreshInFlight = (async () => {
    const refreshToken = getRefreshToken();
    if (!refreshToken) return false;
    try {
      const res = await fetch(`${API_URL}/api/v1/auth/refresh`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refresh_token: refreshToken }),
      });
      if (!res.ok) {
        clearTokens();
        return false;
      }
      const data = (await res.json()) as TokenPairLike;
      persistTokens(data);
      return true;
    } catch {
      return false;
    } finally {
      refreshInFlight = null;
    }
  })();
  return refreshInFlight;
}

/** Paths that must never trigger the silent-refresh retry loop. */
function isTokenPath(path: string): boolean {
  return TOKEN_ENDPOINTS.some((endpoint) => path.startsWith(endpoint));
}

/**
 * Fired as window event "liketexts:session-expired" when a 401 survives a
 * failed silent refresh — the session is definitively over.
 */
function notifySessionExpired(): void {
  window.dispatchEvent(new CustomEvent("liketexts:session-expired"));
}

export class ApiError extends Error {
  status: number;
  code?: string;

  constructor(status: number, message: string, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

interface CallOptions {
  method?: string;
  body?: unknown;
}

export async function call<T>(path: string, options: CallOptions = {}): Promise<T> {  const execute = async (): Promise<T> => {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    const token = getToken();
    if (token) headers["Authorization"] = `Bearer ${token}`;
    const res = await fetch(`${API_URL}${path}`, {
      method: options.method ?? "GET",
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
    // Auto-persist rotated tokens from auth endpoints (login/refresh).
    if (res.ok && isTokenPath(path)) {
      const data = (await res.clone().json().catch(() => null)) as
        | (TokenPairLike & Record<string, unknown>)
        | null;
      if (data && typeof data.access_token === "string" && typeof data.refresh_token === "string") {
        persistTokens(data);
      }
      return (await res.json()) as T;
    }
    const data: unknown = await res.json().catch(() => null);
    if (!res.ok) {
      const body = (data ?? {}) as { code?: string; message?: string; detail?: string };
      throw new ApiError(res.status, body.message ?? body.detail ?? res.statusText, body.code);
    }
    return data as T;
  };

  try {
    return await execute();
  } catch (e) {
    // Silent refresh + one retry on expired access tokens — but never for
    // the auth endpoints themselves (a failed refresh must surface, not loop).
    const isExpiredAuth =
      e instanceof ApiError && e.status === 401 && !isTokenPath(path) && getRefreshToken() !== null;
    if (!isExpiredAuth) throw e;
    const refreshed = await refreshTokens();
    if (!refreshed) {
      clearTokens();
      notifySessionExpired();
      throw e;
    }
    return await execute();
  }
}

/** POST/PUT a multipart FormData body (no JSON content type). */
async function callForm<T>(path: string, form: FormData): Promise<T> {
  const headers: Record<string, string> = {};
  const token = getToken();
  if (token) headers["Authorization"] = `Bearer ${token}`;
  const res = await fetch(`${API_URL}${path}`, {
    method: "POST",
    headers,
    body: form,
  });
  const data: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const body = (data ?? {}) as { code?: string; message?: string; detail?: string };
    throw new ApiError(res.status, body.message ?? body.detail ?? res.statusText, body.code);
  }
  return data as T;
}

const get = <T>(path: string): Promise<T> => call<T>(path);
const post = <T>(path: string, body?: unknown): Promise<T> =>
  call<T>(path, { method: "POST", body: body ?? {} });
const patch = <T>(path: string, body?: unknown): Promise<T> =>
  call<T>(path, { method: "PATCH", body: body ?? {} });
const del = <T>(path: string): Promise<T> => call<T>(path, { method: "DELETE" });

export const api = {
  register: (
    email: string,
    password: string,
    profile?: { first_name?: string; last_name?: string; avatar_url?: string },
  ) =>
    post<S["RegisteredUser"]>("/api/v1/auth/register", {
      email,
      password,
      ...profile,
    }),
  login: (email: string, password: string) =>
    post<TokenPair>("/api/v1/auth/login", { email, password }),
  me: () => get<Profile>("/api/v1/auth/me"),
  updateProfile: (input: S["UpdateProfileRequest"]) =>
    patch<Profile>("/api/v1/auth/me", input),
  uploadAvatar: (file: File) => {
    const form = new FormData();
    form.append("file", file);
    return callForm<Profile>("/api/v1/auth/avatar", form);
  },

  listWriters: (q = "", limit = 20, offset = 0) =>
    get<WritersList>(
      `/api/v1/writers?q=${encodeURIComponent(q)}&limit=${limit}&offset=${offset}`,
    ),
  getWriter: (id: string) => get<WriterDetail>(`/api/v1/writers/${id}`),
  followWriter: (id: string) =>
    post<S["FollowState"]>(`/api/v1/writers/${id}/follow`),
  unfollowWriter: (id: string) =>
    del<S["FollowState"]>(`/api/v1/writers/${id}/follow`),

  subscribe: () => post<AllocationSummary>("/api/v1/subscriptions/subscribe"),
  allocations: () => get<AllocationSummary>("/api/v1/subscriptions/allocations"),
  assign: (writer_id: string) =>
    post<AllocationResult>("/api/v1/subscriptions/allocations/assign", { writer_id }),
  swap: (current_writer_id: string, new_writer_id: string) =>
    post<AllocationResult>("/api/v1/subscriptions/allocations/swap", {
      current_writer_id,
      new_writer_id,
    }),
  release: (writer_id: string) =>
    del<AllocationResult>(`/api/v1/subscriptions/allocations/${writer_id}`),

  createPost: (input: {
    title: string;
    subtitle?: string;
    preview_content: string;
    subscriber_content?: string;
    scheduled_at?: string;
  }) => post<CreatedPost>("/api/v1/posts", input),
  publishPost: (id: string) => post<S["PublishedPost"]>(`/api/v1/posts/${id}/publish`),
  getPost: (id: string) => get<PostView>(`/api/v1/posts/${id}`),
  feed: (limit = 20, cursor?: string) =>
    get<Feed>(
      `/api/v1/posts/feed?limit=${limit}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
    ),
  recent: (limit = 10) => get<S["RecentPosts"]>(`/api/v1/posts/recent?limit=${limit}`),
  writerPosts: (status?: string) =>
    get<WriterPosts>(`/api/v1/posts/writer${status ? `?status=${status}` : ""}`),
  updatePost: (
    id: string,
    input: {
      title?: string;
      subtitle?: string;
      preview_content?: string;
      subscriber_content?: string;
    },
  ) => patch<S["UpdatedPost"]>(`/api/v1/posts/${id}`, input),
};

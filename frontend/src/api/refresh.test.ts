import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ApiError,
  clearTokens,
  getRefreshToken,
  getToken,
  setToken,
  setRefreshToken,
  call,
  refreshTokens,
} from "./client";

type FetchMock = (url: string, init?: RequestInit) => Promise<Response>;

function jsonResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
  } as unknown as Response;
}

/** Install a route-scripted fetch mock: each fetch is answered by the first
 *  route whose URL matches, consuming that route's scripted responses in
 *  order (the last repeats). Deterministic under concurrency. */
function stubFetch(routes: Array<{ match: string; responses: Array<Response | Error> }>): {
  calls: Array<{ url: string; init?: RequestInit }>;
} {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const queue = routes.map((r) => ({ ...r }));
  const mock: FetchMock = async (url, init) => {
    calls.push({ url, init });
    const route = queue.find((r) => url.includes(r.match));
    if (!route) throw new Error(`no scripted route for ${url}`);
    const next =
      route.responses.length > 1 ? route.responses.shift() : route.responses[0];
    if (!next) throw new Error(`script exhausted for ${url}`);
    if (next instanceof Error) throw next;
    return next;
  };
  vi.stubGlobal("fetch", vi.fn(mock));
  return { calls };
}

beforeEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const NEW_PAIR = { access_token: "new-access", refresh_token: "new-refresh" };

describe("token persistence helpers", () => {
  it("clearTokens removes both tokens", () => {
    setToken("a");
    setRefreshToken("r");
    clearTokens();
    expect(getToken()).toBeNull();
    expect(getRefreshToken()).toBeNull();
  });
});

describe("silent refresh on 401", () => {
  it("retries the original request with the new token", async () => {
    setToken("expired-access");
    setRefreshToken("valid-refresh");
    const { calls } = stubFetch([
      { match: "/auth/me", responses: [jsonResponse(401, { code: "UNAUTHORIZED" }), jsonResponse(200, { hello: "world" })] },
      { match: "/auth/refresh", responses: [jsonResponse(200, NEW_PAIR)] },
    ]);

    const result = await call<{ hello: string }>("/api/v1/auth/me");

    expect(result).toEqual({ hello: "world" });
    expect(calls).toHaveLength(3);
    expect(calls[0].init?.headers).toMatchObject({ Authorization: "Bearer expired-access" });
    expect(calls[1].url).toContain("/api/v1/auth/refresh");
    expect(JSON.parse(String(calls[1].init?.body))).toEqual({ refresh_token: "valid-refresh" });
    expect(calls[2].init?.headers).toMatchObject({ Authorization: "Bearer new-access" });
    // Rotation persisted
    expect(getToken()).toBe("new-access");
    expect(getRefreshToken()).toBe("new-refresh");
  });

  it("shares a single in-flight refresh across concurrent 401s", async () => {
    setToken("expired-access");
    setRefreshToken("valid-refresh");
    const { calls } = stubFetch([
      { match: "/auth/me", responses: [jsonResponse(401, {})] },
      { match: "/posts/feed", responses: [jsonResponse(401, {}), jsonResponse(200, { a: 1 })] },
      { match: "/subscriptions/allocations", responses: [jsonResponse(401, {}), jsonResponse(200, { b: 2 })] },
      { match: "/auth/refresh", responses: [jsonResponse(200, NEW_PAIR)] },
    ]);

    const [first, second] = await Promise.all([
      call("/api/v1/posts/feed"),
      call("/api/v1/subscriptions/allocations"),
    ]);
    expect(first).toEqual({ a: 1 });
    expect(second).toEqual({ b: 2 });

    const refreshCalls = calls.filter((c) => c.url.includes("/auth/refresh"));
    expect(refreshCalls).toHaveLength(1); // single-flight, despite two 401s
    expect(calls).toHaveLength(5); // 2 x (401 + retry) + 1 shared refresh
  });

  it("clears tokens and surfaces the original 401 when refresh fails", async () => {
    setToken("expired-access");
    setRefreshToken("expired-refresh");
    const { calls } = stubFetch([
      { match: "/auth/me", responses: [jsonResponse(401, { code: "UNAUTHORIZED" })] },
      { match: "/auth/refresh", responses: [jsonResponse(401, { code: "UNAUTHORIZED" })] },
    ]);

    await expect(call("/api/v1/auth/me")).rejects.toMatchObject({
      constructor: ApiError,
      status: 401,
    });
    expect(getToken()).toBeNull();
    expect(getRefreshToken()).toBeNull();
    expect(calls).toHaveLength(2); // original + refresh attempt, no infinite loop
  });

  it("never silent-refreshes the auth endpoints themselves", async () => {
    setRefreshToken("some-refresh");
    const { calls } = stubFetch([
      { match: "/auth/refresh", responses: [jsonResponse(401, { code: "UNAUTHORIZED" })] },
    ]);

    await expect(
      call("/api/v1/auth/refresh", { method: "POST", body: { refresh_token: "x" } })
    ).rejects.toMatchObject({ status: 401 });

    expect(calls).toHaveLength(1); // no retry loop on auth paths
  });

  it("does not retry when no refresh token is stored", async () => {
    setToken("expired-access");
    const { calls } = stubFetch([
      { match: "/auth/me", responses: [jsonResponse(401, {})] },
    ]);

    await expect(call("/api/v1/auth/me")).rejects.toMatchObject({ status: 401 });
    expect(calls).toHaveLength(1);
  });
});

describe("refreshTokens", () => {
  it("returns false when there is no refresh token", async () => {
    clearTokens();
    expect(await refreshTokens()).toBe(false);
  });
});

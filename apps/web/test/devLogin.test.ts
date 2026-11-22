import { afterEach, describe, expect, it, vi } from "vitest";
import { devLoginEnabled, safeNextPath } from "@/lib/auth/devLogin";

// Minimal stand-ins so the route can be exercised without loading Next's runtime.
vi.mock("next/server", () => {
  class Res {
    status: number;
    headers = new Map<string, string>();
    cookieSet = false;
    body: unknown;
    cookies = { set: () => { this.cookieSet = true; } };
    constructor(status: number, body?: unknown) { this.status = status; this.body = body; }
    static json(body: unknown, init?: { status?: number }) { return new Res(init?.status ?? 200, body); }
    static redirect(url: URL) { const r = new Res(307); r.headers.set("location", url.toString()); return r; }
  }
  return { NextResponse: Res, NextRequest: class {} };
});
vi.mock("@/lib/auth/session", () => ({
  createSessionToken: async () => "token",
  getSessionSecret: () => "secret",
  SESSION_COOKIE: "session"
}));

const req = (url: string, body?: unknown) => ({
  url,
  nextUrl: new URL(url),
  json: async () => body ?? {}
}) as never;

afterEach(() => vi.unstubAllEnvs());

describe("safeNextPath", () => {
  it("keeps same-origin paths", () => {
    expect(safeNextPath("/dashboard/runs?x=1")).toBe("/dashboard/runs?x=1");
  });
  it.each(["https://evil.com", "//evil.com", "/\\evil.com", "evil.com", "", null, 42])(
    "rejects %s",
    (v) => expect(safeNextPath(v)).toBe("/dashboard")
  );
});

describe("dev-login gate", () => {
  it("is off in production", () => {
    vi.stubEnv("NODE_ENV", "production");
    expect(devLoginEnabled()).toBe(false);
  });

  it("route returns 404 and sets no session in production", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const { GET, POST } = await import("@/app/api/auth/dev-login/route");
    const get = (await GET(req("http://localhost/api/auth/dev-login?next=/dashboard"))) as never as { status: number; cookieSet: boolean };
    expect(get.status).toBe(404);
    expect(get.cookieSet).toBe(false);
    const post = (await POST(req("http://localhost/api/auth/dev-login"))) as never as { status: number; cookieSet: boolean };
    expect(post.status).toBe(404);
    expect(post.cookieSet).toBe(false);
  });

  it("signs in but never redirects off-site in development", async () => {
    vi.stubEnv("NODE_ENV", "development");
    const { GET, POST } = await import("@/app/api/auth/dev-login/route");
    const get = (await GET(req("http://localhost/api/auth/dev-login?next=//evil.com"))) as never as { headers: Map<string, string>; cookieSet: boolean };
    expect(get.headers.get("location")).toBe("http://localhost/dashboard");
    expect(get.cookieSet).toBe(true);
    const post = (await POST(req("http://localhost/api/auth/dev-login", { next: "https://evil.com" }))) as never as { body: { redirect: string } };
    expect(post.body.redirect).toBe("/dashboard");
  });
});

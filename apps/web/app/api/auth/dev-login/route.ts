import { NextRequest, NextResponse } from "next/server";
import { createSessionToken, getSessionSecret, SESSION_COOKIE } from "@/lib/auth/session";
import { devLoginEnabled, safeNextPath } from "@/lib/auth/devLogin";

export const dynamic = "force-dynamic";

const DEV_USER = { uid: "dev-founder-id", email: "founder@agentruntime.dev", founder: true };

function notFound() {
  return NextResponse.json({ message: "Not found" }, { status: 404 });
}

async function setSession(res: NextResponse) {
  const token = await createSessionToken(DEV_USER, getSessionSecret());
  res.cookies.set(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: 86400 * 30
  });
  return res;
}

export async function POST(req: NextRequest) {
  if (!devLoginEnabled()) return notFound();
  let next = "/dashboard";
  try {
    const body = await req.json();
    next = safeNextPath(body?.next);
  } catch {
    // optional body
  }
  return setSession(
    NextResponse.json({ ok: true, redirect: next, user: { email: DEV_USER.email, founder: true } })
  );
}

export async function GET(req: NextRequest) {
  if (!devLoginEnabled()) return notFound();
  const next = safeNextPath(req.nextUrl.searchParams.get("next"));
  return setSession(NextResponse.redirect(new URL(next, req.url)));
}

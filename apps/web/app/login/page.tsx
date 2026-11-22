"use client";

import { useEffect, useRef, useState, Suspense } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { Zap, ShieldCheck } from "lucide-react";
import { devLoginEnabled, safeNextPath } from "@/lib/auth/devLogin";

/**
 * Login / signup entry (Phase 1 + Phase 2 redirect target).
 *
 * Renders the Google Identity Services "Continue with Google" button. Google
 * performs the email/password (or passkey) challenge and returns a signed ID
 * token to the callback; we POST it to /api/auth/google, which verifies it
 * server-side, upserts the user, and sets an httpOnly session cookie. New users
 * are routed into /onboarding; returning users go to ?next or /dashboard.
 */

declare global {
  interface Window {
    google?: {
      accounts: {
        id: {
          initialize: (config: {
            client_id: string;
            callback: (resp: { credential?: string }) => void;
          }) => void;
          renderButton: (el: HTMLElement, options: Record<string, unknown>) => void;
        };
      };
    };
  }
}

const GSI_SRC = "https://accounts.google.com/gsi/client";

function LoginInner() {
  const router = useRouter();
  const params = useSearchParams();
  const next = safeNextPath(params.get("next"));
  const clientId = process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID;
  const devLogin = devLoginEnabled();
  const buttonRef = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function handleCredential(idToken: string) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/auth/google", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ idToken, source: "login" })
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data?.message ?? "Sign-in failed. Please try again.");
        setBusy(false);
        return;
      }
      // New users start onboarding; everyone else goes to their destination.
      router.push(data?.isNewUser ? "/onboarding" : next);
    } catch {
      setError("Network error. Please try again.");
      setBusy(false);
    }
  }

  async function handleDevLogin() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/auth/dev-login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ next })
      });
      const data = await res.json();
      if (res.ok && data?.redirect) {
        router.push(data.redirect);
      } else {
        setError(data?.message ?? "Sign-in failed. Please try again.");
        setBusy(false);
      }
    } catch {
      setError("Network error. Please try again.");
      setBusy(false);
    }
  }

  useEffect(() => {
    if (!clientId) return;
    const existing = document.querySelector(`script[src="${GSI_SRC}"]`);
    function init() {
      if (!window.google || !buttonRef.current) return;
      window.google.accounts.id.initialize({
        client_id: clientId!,
        callback: (resp) => {
          if (resp.credential) void handleCredential(resp.credential);
        }
      });
      window.google.accounts.id.renderButton(buttonRef.current, {
        theme: "filled_blue",
        size: "large",
        text: "continue_with",
        shape: "pill",
        width: 320
      });
    }
    if (existing) {
      init();
    } else {
      const script = document.createElement("script");
      script.src = GSI_SRC;
      script.async = true;
      script.defer = true;
      script.onload = init;
      document.head.appendChild(script);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clientId]);

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100 flex flex-col items-center justify-center px-4">
      <Link href="/" className="flex items-center gap-2 mb-10 text-zinc-400 hover:text-blue-300 transition-colors">
        <Zap className="h-5 w-5 text-blue-400" />
        <span className="font-semibold">Agent Runtime</span>
      </Link>

      <div className="w-full max-w-sm rounded-2xl border border-zinc-800 bg-zinc-900/60 p-8 shadow-2xl">
        <h1 className="text-2xl font-semibold mb-1">Welcome</h1>
        <p className="text-sm text-zinc-400 mb-8">
          Sign in to your durable agent runtime console.
        </p>

        {clientId ? (
          <div className="space-y-4">
            <div className="flex justify-center" aria-busy={busy}>
              <div ref={buttonRef} />
            </div>
            {devLogin && (
              <>
                <div className="relative flex py-2 items-center">
                  <div className="flex-grow border-t border-zinc-800"></div>
                  <span className="flex-shrink mx-3 text-xs text-zinc-600 font-mono">OR</span>
                  <div className="flex-grow border-t border-zinc-800"></div>
                </div>
                <button
                  type="button"
                  onClick={handleDevLogin}
                  disabled={busy}
                  className="w-full py-2.5 px-4 rounded-full border border-zinc-700 hover:border-zinc-500 bg-zinc-800/80 hover:bg-zinc-800 text-xs font-medium text-zinc-200 flex items-center justify-center gap-2 transition-all disabled:opacity-50"
                >
                  <Zap className="h-3.5 w-3.5 text-blue-400" />
                  Continue with Developer Access
                </button>
              </>
            )}
          </div>
        ) : !devLogin ? (
          <p className="text-sm text-center text-zinc-400">
            Sign-in is not configured. Set NEXT_PUBLIC_GOOGLE_CLIENT_ID to enable Google sign-in.
          </p>
        ) : (
          <div className="space-y-4">
            <button
              type="button"
              onClick={handleDevLogin}
              disabled={busy}
              className="w-full py-3 px-4 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-medium flex items-center justify-center gap-2 transition-all shadow-lg shadow-blue-600/25 active:scale-[0.99] disabled:opacity-50"
            >
              <Zap className="h-4 w-4" />
              Continue to Console
            </button>
            <p className="text-xs text-center text-zinc-500">
              Direct access mode enabled (Google Auth bypassed)
            </p>
          </div>
        )}

        {busy && <p className="text-xs text-zinc-400 mt-4 text-center animate-pulse">Entering runtime console…</p>}
        {error && (
          <div className="mt-4 text-sm text-red-400 bg-red-950/40 border border-red-900 rounded-lg px-3 py-2">
            {error}
          </div>
        )}

        <div className="mt-8 flex items-center gap-2 text-xs text-zinc-500 border-t border-zinc-800/60 pt-4">
          <ShieldCheck className="h-3.5 w-3.5 text-emerald-500" />
          <span>Local Developer Authentication Active</span>
        </div>
      </div>

      <p className="text-xs text-zinc-600 mt-6">
        Prefer an API key without an account?{" "}
        <Link href="/signup" className="text-blue-400 hover:text-blue-300">
          Self-serve a developer key →
        </Link>
      </p>
    </div>
  );
}

export default function LoginPage() {
  // useSearchParams requires a Suspense boundary in the app router.
  return (
    <Suspense fallback={<div className="min-h-screen bg-zinc-950" />}>
      <LoginInner />
    </Suspense>
  );
}

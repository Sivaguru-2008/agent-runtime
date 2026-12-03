/**
 * Developer sign-in: mints a founder session without Google. It exists for
 * local development only and must never be reachable in a production build.
 */
export function devLoginEnabled(): boolean {
  return process.env.NODE_ENV !== "production";
}

/**
 * Restrict a post-login redirect target to a same-origin path, so `next`
 * cannot send the user to another site ("//evil.com", "https://evil.com",
 * "/\\evil.com").
 */
export function safeNextPath(next: unknown, fallback = "/dashboard"): string {
  if (typeof next !== "string") return fallback;
  if (!next.startsWith("/") || next.startsWith("//") || next.includes("\\")) return fallback;
  return next;
}

import { headers } from "next/headers";

// Works from anywhere in a request's call stack — Server Components,
// Server Actions, Route Handlers — since next/headers reads from the
// same request-scoped context regardless of how deep the call is.
//
// nginx is the edge (see deploy/nginx-familycall.conf) and sets both
// headers on every request. X-Real-IP is the one to trust: nginx writes
// its own peer address there, overwriting anything the client sent.
// X-Forwarded-For it APPENDS to, so a client can put any address it likes
// at the front — which, read first, would let it dodge the IP blocklist
// and forge its own identity in the logs. The chain is only a fallback
// for a box with no nginx in front (local dev). Same rule in
// lib/blocklist.ts, for middleware.
export async function getClientIp(): Promise<string | null> {
  const hdrs = await headers();
  const real = hdrs.get("x-real-ip");
  if (real) return real;
  const forwarded = hdrs.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0].trim() || null;
  return null;
}

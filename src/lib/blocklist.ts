import type { NextRequest } from "next/server";

// The suite-wide IP blocklist. It is maintained in one place — zbackroom's
// /admin — and enforced by every app's middleware, so blocking an address
// there shuts it out of all of zbackroom.com at once.
//
// This runs in Edge middleware, so no Prisma: the list is fetched from
// zbackroom and cached per process. It is small and changes rarely, so a
// refetch at most every TTL_MS is plenty, and a block takes effect
// everywhere within that window. If zbackroom can't be reached the last
// copy keeps being served (or nothing is blocked, if there never was one):
// an outage there must not take this app down with it.
const TTL_MS = 30_000;
const FETCH_TIMEOUT_MS = 2_000;

let cached: { ips: Set<string>; at: number } | null = null;
let inflight: Promise<Set<string>> | null = null;

function zbackroomUrl(): string {
  return process.env.ZBACKROOM_URL || "https://zbackroom.com";
}

async function refresh(): Promise<Set<string>> {
  const previous = cached?.ips ?? new Set<string>();
  const secret = process.env.INTERNAL_API_SECRET;
  if (!secret) return previous;

  let ips = previous;
  try {
    const res = await fetch(`${zbackroomUrl()}/api/internal/blocked-ips`, {
      headers: { Authorization: `Bearer ${secret}` },
      cache: "no-store",
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (res.ok) {
      const data = (await res.json()) as { ips?: unknown };
      const list = Array.isArray(data.ips) ? data.ips.filter((ip): ip is string => typeof ip === "string") : [];
      ips = new Set(list);
    }
  } catch {
    // Keep the previous copy.
  }
  // Stamped even on failure, so an unreachable zbackroom is retried once
  // per TTL rather than on every request.
  cached = { ips, at: Date.now() };
  return ips;
}

export async function blockedIps(): Promise<Set<string>> {
  if (cached && Date.now() - cached.at < TTL_MS) return cached.ips;
  if (!inflight) {
    inflight = refresh().finally(() => {
      inflight = null;
    });
  }
  return inflight;
}

// Same rule as lib/ip.ts, read off the request instead of next/headers
// (which middleware doesn't have): X-Real-IP, which nginx overwrites with
// its own peer address, beats X-Forwarded-For, which a client can prepend
// to — read the other way round, a blocked address could get past this
// with one forged header. The chain is only for a box with no nginx.
export function requestIp(req: NextRequest): string | null {
  const real = req.headers.get("x-real-ip");
  if (real) return real;
  const forwarded = req.headers.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0].trim() || null;
  return null;
}

export async function isBlocked(req: NextRequest): Promise<boolean> {
  const ip = requestIp(req);
  if (!ip) return false;
  return (await blockedIps()).has(ip);
}

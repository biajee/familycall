import { NextRequest, NextResponse } from "next/server";
import { isBlocked } from "@/lib/blocklist";

// Two jobs. First, the suite-wide IP blocklist (lib/blocklist.ts): a
// blocked address gets a 403 for everything — pages and API — before any
// handler runs. Server-to-server routes under /api/internal are exempt:
// they're secret-gated and called by our own servers.
//
// Second, it tags each request with its path/method as headers the
// (Node-runtime) root layout can read via next/headers — Prisma isn't
// available in Edge middleware, so the actual page-view write happens
// downstream, not here.
export async function middleware(req: NextRequest) {
  if (!req.nextUrl.pathname.startsWith("/api/internal") && (await isBlocked(req))) {
    return new NextResponse("Forbidden", { status: 403 });
  }

  const headers = new Headers(req.headers);
  headers.set("x-pathname", req.nextUrl.pathname);
  headers.set("x-method", req.method);
  return NextResponse.next({ request: { headers } });
}

export const config = {
  // Everything but static/image-optimization internals and the favicon.
  // API routes are included, since that's where abusive traffic lands;
  // page views still only count real page navigations, because that
  // write happens in the root layout, which API routes never render.
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};

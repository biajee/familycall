import { cookies } from "next/headers";
import { prisma } from "@/lib/prisma";

// Must match zbackroom.com's SESSION_COOKIE constant exactly — FamilyCall
// never issues this cookie itself, it only reads the shared one zbackroom
// sets on the parent domain (.zbackroom.com). Same contract ConfirmPO uses.
const SESSION_COOKIE = "zbackroom_session";

function zbackroomUrl(): string {
  return process.env.ZBACKROOM_URL || "https://zbackroom.com";
}

// Where zbackroom should send the person afterwards, as two parts: this
// app's id — zbackroom looks the host up in its own table, the request
// never names one — and a path within this app, e.g. "/app". A
// user-supplied URL used to travel here instead, and was an open redirect;
// see zbackroom's SPEC.md, "Destinations".
const APP_ID = "familycall";

function destination(path: string): string {
  return `app=${APP_ID}&path=${encodeURIComponent(path)}`;
}

export function zbackroomLoginUrl(path: string): string {
  return `${zbackroomUrl()}/login?${destination(path)}`;
}

export function zbackroomSignupUrl(path: string): string {
  return `${zbackroomUrl()}/signup?${destination(path)}`;
}

export function zbackroomAccountUrl(): string {
  return `${zbackroomUrl()}/account`;
}

export function zbackroomLogoutUrl(path: string): string {
  return `${zbackroomUrl()}/api/auth/logout?${destination(path)}`;
}

// Billing lives at zbackroom.com. Each app has its own subscription there;
// ?app=familycall preselects FamilyCall's plans in the checkout.
export function zbackroomBillingUrl(): string {
  return `${zbackroomUrl()}/account/billing?app=familycall`;
}

// `plans` is per-app ({ confirmpo: {...}, familycall: {...} }) — this app
// reads only its own entry. The top-level `plan`/`planStatus` zbackroom also
// returns are ConfirmPO's (kept for that app's sake) and must NOT be used
// here.
type IdentityResponse = {
  id: string;
  email: string;
  plans?: { familycall?: { plan?: string; planStatus?: string | null } };
};

function accountUpsertData(data: IdentityResponse) {
  const mine = data.plans?.familycall;
  return {
    email: data.email,
    plan: mine?.plan ?? "FREE",
    planStatus: mine?.planStatus ?? null,
  };
}

// Resolves the shared cookie into a user by asking zbackroom.com — that's
// the one app that owns sessions now. Keeps a local Account row in sync
// (id/email/plan) so FamilyCall-specific data (rooms, usage) stays
// attached to the right person across visits. One network call per check;
// fine at this traffic level, worth caching later if that changes.
export async function getCurrentUser() {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (!token) return null;

  const secret = process.env.INTERNAL_API_SECRET;
  if (!secret) return null;

  let res: Response;
  try {
    res = await fetch(
      `${zbackroomUrl()}/api/internal/validate-session?token=${encodeURIComponent(token)}`,
      { headers: { Authorization: `Bearer ${secret}` }, cache: "no-store" },
    );
  } catch {
    return null;
  }
  if (!res.ok) return null;

  const data = (await res.json()) as IdentityResponse;
  if (!data?.id || !data?.email) return null;

  return prisma.account.upsert({
    where: { id: data.id },
    update: accountUpsertData(data),
    create: { id: data.id, ...accountUpsertData(data) },
  });
}

export async function isAuthenticated(): Promise<boolean> {
  return (await getCurrentUser()) !== null;
}

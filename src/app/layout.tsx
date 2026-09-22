import type { Metadata } from "next";
import { GoogleTag } from "@/components/GoogleTag";
import Link from "next/link";
import "./globals.css";
import { getCurrentUser, zbackroomLoginUrl, zbackroomLogoutUrl } from "@/lib/auth";
import { logPageView } from "@/lib/pageview";
import { planLabel } from "@/lib/plan";

const APP_URL = process.env.APP_URL || "https://familycall.zbackroom.com";

const TITLE = "FamilyCall — video calls your parents can actually follow";
const DESCRIPTION =
  "Video calls with live captions, translated as you speak, for family members who are hard of hearing. Set the room up once; they join with one tap, no account.";

// metadataBase makes every relative canonical/OG url below absolute, which
// is what crawlers and link unfurlers need — without it a shared link
// renders as a bare url with no title or description. Each page sets its
// own short title and picks up the template's suffix.
export const metadata: Metadata = {
  metadataBase: new URL(APP_URL),
  title: { default: TITLE, template: "%s · FamilyCall" },
  description: DESCRIPTION,
  applicationName: "FamilyCall",
  keywords: [
    "captioned video calls",
    "video call with subtitles",
    "hard of hearing video call",
    "live caption video call",
    "bilingual captions",
  ],
  // Deliberately no `alternates.canonical` here: a layout's canonical is
  // inherited by every page that doesn't set its own, which would tell
  // Google that every other page is a duplicate of the homepage. Each
  // public page declares its own instead.
  openGraph: {
    type: "website",
    siteName: "FamilyCall",
    title: TITLE,
    description: DESCRIPTION,
    locale: "en_US",
  },
  twitter: { card: "summary_large_image", title: TITLE, description: DESCRIPTION },
  robots: { index: true, follow: true },
};

// One header for every FamilyCall page, styled to match zbackroom.com's own
// (same site-header/wrap/wordmark structure, own accent color) so every app
// in the suite reads as one product instead of each page inventing its own
// nav bar — see ConfirmPO's layout.tsx for the original of this pattern.
export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const user = await getCurrentUser();
  await logPageView(user?.email ?? null);

  return (
    <html lang="en">
      <head>
        <GoogleTag />
      </head>
      <body>
        <header className="site-header">
          <div className="wrap">
            <Link className="wordmark" href="/">
              FamilyCall
            </Link>
            <nav>
              <a href="https://zbackroom.com" className="zb-parent-link">
                zbackroom.com
              </a>
              {user ? (
                <>
                  <Link href="/app">My Rooms</Link>
                  <Link href="/account" style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <span className="badge badge-plan">{planLabel(user.plan)}</span>
                    <span>{user.email}</span>
                  </Link>
                  <a href={zbackroomLogoutUrl("/")}>Sign out</a>
                </>
              ) : (
                <a href={zbackroomLoginUrl("/app")}>Sign in</a>
              )}
            </nav>
          </div>
        </header>
        {children}
      </body>
    </html>
  );
}

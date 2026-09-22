import type { Metadata } from "next";

// Room URLs are shared between family members over whatever messaging app
// they already use, so they can end up in places that get crawled. They're
// disallowed in robots.ts too; this covers a crawler that reaches one from
// a link elsewhere, which a disallow alone does not.
export const metadata: Metadata = {
  robots: { index: false, follow: false, nocache: true },
};

export default function RoomsLayout({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}

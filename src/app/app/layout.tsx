import type { Metadata } from "next";

// Signed-in product, not content. Also disallowed in robots.ts.
export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

export default function AppLayout({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}

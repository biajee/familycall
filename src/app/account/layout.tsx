import type { Metadata } from "next";

// One person's own account. Also disallowed in robots.ts.
export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

export default function AccountLayout({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}

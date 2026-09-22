import type { MetadataRoute } from "next";

const APP_URL = process.env.APP_URL || "https://familycall.zbackroom.com";

// /rooms/<id> are the call links families share with each other — they
// shouldn't turn up in a search result, and they're noindex in their own
// metadata as well. /app and /account are per-account data.
export default function robots(): MetadataRoute.Robots {
  return {
    rules: [{ userAgent: "*", allow: "/", disallow: ["/rooms/", "/app", "/account"] }],
    sitemap: `${APP_URL}/sitemap.xml`,
  };
}

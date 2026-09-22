import type { MetadataRoute } from "next";

const APP_URL = process.env.APP_URL || "https://familycall.zbackroom.com";

// One public page — the marketing homepage. Everything else is a signed-in
// room or account.
export default function sitemap(): MetadataRoute.Sitemap {
  return [{ url: `${APP_URL}/`, changeFrequency: "weekly", priority: 1 }];
}

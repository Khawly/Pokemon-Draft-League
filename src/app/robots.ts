/*
 * Crawler policy for the league app.
 *
 * Every page is either private league data or an invite meant only for the
 * member holding the link, so none of it should be indexed.
 */
import type { MetadataRoute } from "next";

/**
 * Disallows every crawler.
 *
 * @returns The robots rules.
 */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: "*",
      disallow: "/",
    },
  };
}

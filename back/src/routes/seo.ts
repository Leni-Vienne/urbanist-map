import { Hono, type TypedResponse } from "hono";
import { eq, and, sql, desc } from "drizzle-orm";
import { db } from "../database";
import { projects, overlays } from "../db/schema";
import { getProjectBySlug } from "../db/projectDetail";
import superjson from "superjson";
import { getPlaceSlugs, getPlacesPage, slugSchema } from "./places";
import { parsePlacePage, placePath } from "@shared/places";
import { config } from "../config";
import type { JsonObject } from "@shared/json";
import { readProjectDates } from "@shared/projectDates";
import { deriveSourceUrl, projectDescription } from "@shared/projectProperties";
import type { SeoLocation, SeoProjectResponse } from "@shared/types/seo";
import {
  localizedBoundaryName,
  selectBoundaryLevels,
  type BoundaryPathEntry,
} from "@shared/types/boundary";

const siteOrigin = new URL(config.PUBLIC_SITE_URL).origin;

// Public, cookie-free endpoints consumed by the Cloudflare Pages Function (and any link-preview
// scraper). They return JSON the Function splices into the static index.html shell, plus the
// sitemap. Mounted before the session middleware so they never create a session.
export const seoApp = new Hono();

function locationLabel(path: BoundaryPathEntry[]): SeoLocation {
  const levels = selectBoundaryLevels(path);
  const city = localizedBoundaryName(levels.city, "en");
  const state = localizedBoundaryName(levels.state, "en");
  const country = localizedBoundaryName(levels.country, "en");
  const label = [city, state, country].filter(Boolean).join(", ") || null;
  return { city, state, country, label };
}

async function resolvePrimaryImageUrl(
  projectId: string,
  externalProperties: JsonObject | null,
): Promise<string | null> {
  try {
    const rows = await db
      .select({ filename: overlays.filename })
      .from(overlays)
      .where(and(eq(overlays.projectId, projectId), eq(overlays.status, "approved")))
      // Render (artist's impression) makes a better card than a top-down map overlay.
      .orderBy(
        sql`CASE WHEN ${overlays.kind} = 'render' THEN 0 ELSE 1 END`,
        desc(overlays.updatedAt),
      )
      .limit(1);

    // Only emit an overlay image when a public CDN base is configured: og:image must be an
    // absolute, auth-free URL that scrapers can fetch. The backend /uploads path needs credentials,
    // so it is never emitted here (it would break link previews). Falls through to the external tag.
    const filename = rows[0]?.filename;
    if (filename && config.R2_PUBLIC_URL) {
      return `${config.R2_PUBLIC_URL}/${filename}`;
    }
  } catch (error) {
    console.error("Failed to resolve primary image for SEO:", error);
  }

  // External OSM image tag, already sanitized to http/https at import time.
  const image = externalProperties?.image;
  if (typeof image === "string" && /^https?:\/\//.test(image)) return image;
  return null;
}

// GET /seo/project/:slug -> JSON the Pages Function turns into <head> tags.
// 200 for a live project, 410 + tombstone coords for a deleted one, 404 otherwise.
seoApp.get("/seo/project/:slug", async (c): Promise<TypedResponse<SeoProjectResponse>> => {
  const slug = c.req.param("slug");

  try {
    const lookup = await getProjectBySlug(slug);
    const initialData = superjson.stringify(lookup.result);
    if (lookup.status === "ok") {
      const { project } = lookup.result;
      const location = locationLabel(project.boundaryPath);
      const image = await resolvePrimaryImageUrl(project.id, project.externalProperties);

      return c.json({
        status: "ok" as const,
        name: project.name,
        description: projectDescription(project.externalProperties),
        sourceUrl: deriveSourceUrl(project.externalProperties),
        slug: project.slug,
        timelineStatus: project.timelineStatus,
        dates: readProjectDates(project.externalProperties, project.timelineStatus),
        tags: project.tags,
        externalLastModified: project.externalLastModified,
        lat: project.lat,
        lng: project.lng,
        bounds: project.bounds,
        indexable: lookup.indexable,
        initialData,
        location,
        image,
        canonical: `${siteOrigin}/project/${encodeURIComponent(project.slug ?? slug)}`,
      });
    }

    if (lookup.status === "gone") {
      return c.json(
        {
          status: "gone" as const,
          slug,
          lat: lookup.result.lat,
          lng: lookup.result.lng,
          projectStatus: lookup.projectStatus,
          initialData,
        },
        410,
      );
    }

    return c.json({ status: "not_found" as const, slug, initialData }, 404);
  } catch (error) {
    console.error("Error resolving SEO project:", error);
    return c.json({ status: "error" as const }, 500);
  }
});

seoApp.get("/seo/places", async (c) => {
  const page = parsePlacePage(c.req.query("page"));
  const slug = c.req.query("slug");
  c.header("Cache-Control", "no-store");
  if (page === null || (slug !== undefined && !slugSchema.safeParse(slug).success))
    return c.json(null, 404);
  const data = await getPlacesPage({ slug, page });
  if (!data) return c.json(null, 404);
  c.header("Cache-Control", "public, max-age=60");
  return c.json(data);
});

seoApp.get("/seo/sitemap-places.xml", async (c) => {
  c.header("Cache-Control", "no-store");
  const places = await getPlaceSlugs().catch((error: unknown) => {
    console.error("Error building places sitemap", error);
    return [];
  });
  if (places.length === 0) return c.body(null, 503);
  const paths = ["/places", ...places.map((slug) => placePath(slug))];
  const urls = paths.map((path) => `  <url><loc>${siteOrigin}${path}</loc></url>`).join("\n");
  c.header("Content-Type", "application/xml; charset=utf-8");
  c.header("Cache-Control", "public, max-age=3600");
  return c.body(
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>`,
  );
});

// GET /seo/sitemap.xml -> the homepage and indexable project URLs.
seoApp.get("/seo/sitemap.xml", async (c) => {
  try {
    const rows = await db
      .select({ slug: projects.slug, updatedAt: projects.updatedAt })
      .from(projects)
      .where(and(eq(projects.indexable, true), sql`${projects.slug} IS NOT NULL`));

    const urls = rows
      .map((r) => {
        const loc = `${siteOrigin}/project/${encodeURIComponent(String(r.slug))}`;
        const lastmod = new Date(r.updatedAt).toISOString();
        return `  <url><loc>${loc}</loc><lastmod>${lastmod}</lastmod></url>`;
      })
      .join("\n");

    const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n  <url><loc>${siteOrigin}/</loc></url>\n${urls}\n</urlset>`;

    c.header("Content-Type", "application/xml; charset=utf-8");
    c.header("Cache-Control", "public, max-age=3600");
    return c.body(xml);
  } catch (error) {
    console.error("Error building sitemap:", error);
    return c.text("Internal Server Error", 500);
  }
});

import type { SeoLocation, SeoProject, SeoProjectResponse } from "../../shared/types/seo";
import { formatProjectDate } from "../../shared/projectDates";
import { replaceProjectHead } from "../../shared/projectHead";
import english from "../../front/src/locales/messages/en.json";

interface PagesContext {
  request: Request;
  params: { slug?: string | string[] };
  env: {
    ASSETS: { fetch: (input: Request | string | URL) => Promise<Response> };
    BACKEND_API_URL?: string;
  };
}

const DEFAULT_BACKEND = "https://api.urbanistmap.org";
const SITE_URL = "https://urbanistmap.org";
const DEFAULT_OG_IMAGE = `${SITE_URL}/og-preview.jpg`;
const SITE_TAGLINE = "Explore 500,000+ urban projects worldwide.";

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function truncate(value: string, max: number): string {
  const trimmed = value.trim();
  return trimmed.length <= max ? trimmed : `${trimmed.slice(0, max - 1).trimEnd()}…`;
}

function publicHttpUrl(value: string | null | undefined): string | undefined {
  if (!value) return undefined;
  const url = URL.parse(value);
  if (url?.protocol === "https:" || url?.protocol === "http:") return url.href;
  return undefined;
}

const TIMELINE_STATUS_LABELS = new Map<string, string>(Object.entries(english.timelineStatus));
const TAG_LABELS = new Map<string, string>(Object.entries(english.tags));

interface DateFact {
  label: string;
  value: string;
}

// Build the schema.org Place JSON-LD string, including the timeline stage/dates as PropertyValue
// entries and the project tags as keywords.
function buildJsonLd(
  data: Partial<SeoProject>,
  name: string,
  description: string,
  canonical: string,
  image: string | undefined,
  locationLabel: string | null,
  statusLabel: string | null,
  dates: DateFact[],
  tags: string[],
): string {
  const additionalProperty = [
    statusLabel ? { "@type": "PropertyValue", name: "Timeline status", value: statusLabel } : null,
    ...dates.map(({ label, value }) => ({ "@type": "PropertyValue", name: label, value })),
  ].filter(Boolean);

  const hasCoordinates =
    data.lat !== null && data.lat !== undefined && data.lng !== null && data.lng !== undefined;

  // Escape markup delimiters within the script element.
  return JSON.stringify({
    "@context": "https://schema.org",
    "@type": "Place",
    name,
    description,
    url: canonical,
    image,
    geo: hasCoordinates
      ? { "@type": "GeoCoordinates", latitude: data.lat, longitude: data.lng }
      : undefined,
    address: locationLabel
      ? {
          "@type": "PostalAddress",
          addressLocality: data.location?.city ?? undefined,
          addressRegion: data.location?.state ?? undefined,
          addressCountry: data.location?.country ?? undefined,
        }
      : undefined,
    keywords: tags.length > 0 ? tags.join(", ") : undefined,
    additionalProperty: additionalProperty.length > 0 ? additionalProperty : undefined,
  })
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e")
    .replaceAll("&", "\\u0026");
}

function indefiniteArticle(nextWord: string): "a" | "an" {
  return /^[aeiou]/i.test(nextWord) ? "an" : "a";
}

// Describe the category and stage without an article so unnamed projects can start with this phrase.
function describeProject(subject: string, timelineStatus: string | null | undefined): string {
  // "under construction" reads better as a trailing clause; other stages lead the category.
  if (timelineStatus === "under_construction") {
    return `${subject} under construction`;
  }
  const label = timelineStatus ? TIMELINE_STATUS_LABELS.get(timelineStatus) : undefined;
  if (label) {
    const adjective = label.toLowerCase();
    return `${adjective} ${subject}`;
  }
  return subject;
}

// Build a unique, natural one-sentence description for projects with no author-written description,
// weaving in the tag, lifecycle status and location so each page reads differently. Avoids the
// thousands of near-duplicate meta descriptions a single boilerplate string would produce.
function buildFallbackDescription(
  name: string | null,
  locationLabel: string | null,
  tag: string | null,
  timelineStatus: string | null | undefined,
): string {
  const subject = tag ? `${tag.toLowerCase()} project` : "urban project";
  const phrase = describeProject(subject, timelineStatus);
  const where = locationLabel ? ` in ${locationLabel}` : "";
  if (name) return `${name} is ${indefiniteArticle(phrase)} ${phrase}${where}.`;
  return `${phrase.charAt(0).toUpperCase()}${phrase.slice(1)}${where}.`;
}

function resolveSeoProjectName(
  name: string | null,
  category: string | null,
  location: SeoLocation | undefined,
): string {
  if (name) return name;
  const titleLocation = location?.city ?? location?.state ?? location?.country ?? location?.label;
  const fallbackName = category ? `${category} project` : "Urban project";
  return `${fallbackName}${titleLocation ? ` in ${titleLocation}` : ""}`;
}

function buildMapViewTag(data: Partial<SeoProject>): string {
  if (data.bounds) return `<meta name="deeplink-bounds" content="${data.bounds.join(",")}" />`;
  if (typeof data.lat === "number" && typeof data.lng === "number") {
    return `<meta name="deeplink-view" content="${data.lat},${data.lng}" />`;
  }
  return "";
}

// Keep rendering fallbacks for incomplete metadata from older backend deployments.
function buildLiveTags(data: SeoProject): string {
  const projectName = (data.name ?? "").trim() || null;
  const locationLabel = data.location.label;
  const canonical = data.canonical;
  const projectImage = publicHttpUrl(data.image);
  const image = projectImage ?? DEFAULT_OG_IMAGE;
  const robots = data.indexable ? "index,follow" : "noindex";

  const statusLabel = data.timelineStatus
    ? (TIMELINE_STATUS_LABELS.get(data.timelineStatus) ?? null)
    : null;
  const dates = data.dates.map(({ key, value }) => ({
    label: english.project.dates[key],
    value: formatProjectDate(value, "en-US"),
  }));
  const tags = (data.tags ?? [])
    .filter((tag): tag is string => typeof tag === "string" && tag.length > 0)
    .map((tag) => TAG_LABELS.get(tag) ?? tag);

  const category = tags[0] ?? null;
  const name = resolveSeoProjectName(projectName, category, data.location);
  const titleText = `${name} | Urbanist Map`;

  const description =
    data.description?.trim() ||
    buildFallbackDescription(projectName, locationLabel, category, data.timelineStatus);
  const snippet = truncate(description, 200);

  const jsonLd = buildJsonLd(
    data,
    name,
    description,
    canonical,
    projectImage,
    locationLabel,
    statusLabel,
    dates,
    tags,
  );

  const t = escapeHtml(titleText);
  const ogDescription = escapeHtml(`${snippet}\n\n${SITE_TAGLINE}`);
  const c = escapeHtml(canonical);
  const img = escapeHtml(image);

  return [
    buildMapViewTag(data),
    `<title>${t}</title>`,
    `<meta name="robots" content="${robots}" />`,
    `<meta name="description" content="${escapeHtml(snippet)}" />`,
    `<link rel="canonical" href="${c}" />`,
    `<meta property="og:type" content="article" />`,
    `<meta property="og:site_name" content="Urbanist Map" />`,
    `<meta property="og:title" content="${t}" />`,
    `<meta property="og:description" content="${ogDescription}" />`,
    `<meta property="og:url" content="${c}" />`,
    `<meta property="og:image" content="${img}" />`,
    projectImage ? "" : `<meta property="og:image:width" content="1200" />`,
    projectImage ? "" : `<meta property="og:image:height" content="630" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:title" content="${t}" />`,
    `<meta name="twitter:description" content="${ogDescription}" />`,
    `<meta name="twitter:image" content="${img}" />`,
    `<script type="application/ld+json">${jsonLd}</script>`,
  ]
    .filter(Boolean)
    .join("\n    ");
}

function buildGoneOrMissingTags(title: string, description: string): string {
  const t = escapeHtml(title);
  const d = escapeHtml(description);
  return [
    `<title>${t}</title>`,
    `<meta name="robots" content="noindex" />`,
    `<meta name="description" content="${d}" />`,
  ].join("\n    ");
}

async function fetchSeoProject(backend: string, slug: string): Promise<SeoProjectResponse | null> {
  try {
    const response = await fetch(`${backend}/seo/project/${encodeURIComponent(slug)}`, {
      signal: AbortSignal.timeout(5000),
    });
    const contentType = response.headers.get("content-type") ?? "";
    if (!contentType.includes("application/json")) return null;
    // oxlint-disable-next-line no-unsafe-type-assertion
    const data = (await response.json()) as SeoProjectResponse | null;
    if (response.status === 200 && data?.status === "ok" && data.slug === slug) return data;
    if (response.status === 410 && data?.status === "gone") return data;
    if (response.status === 404 && data?.status === "not_found") return data;
    return null;
  } catch {
    return null;
  }
}

export async function onRequest(context: PagesContext): Promise<Response> {
  const { request, params, env } = context;
  const slugParam = params.slug;
  const slug = (Array.isArray(slugParam) ? slugParam[0] : slugParam) ?? "";

  const backend = env.BACKEND_API_URL ?? DEFAULT_BACKEND;
  const [shellResponse, data] = await Promise.all([
    env.ASSETS.fetch(new URL("/index.html", request.url)),
    fetchSeoProject(backend, slug),
  ]);
  if (!shellResponse.ok) return temporaryFailure(null);
  const shell = await shellResponse.text();

  if (!data || data.status === "error") return temporaryFailure(shell);
  let tags: string;
  let status = 200;

  if (data.status === "ok") {
    tags = buildLiveTags(data);
  } else {
    const gone = data.status === "gone";
    status = gone ? 410 : 404;
    tags = gone
      ? buildGoneOrMissingTags(
          "Project unavailable | Urbanist Map",
          "This project has been completed or removed.",
        )
      : buildGoneOrMissingTags(
          "Project not found | Urbanist Map",
          "This project could not be found.",
        );
  }

  if (data.initialData) {
    const payload = data.initialData.replaceAll("<", "\\u003c");
    tags += `\n    <script id="initial-project" type="application/json" data-slug="${escapeHtml(slug)}">${payload}</script>`;
  }
  const html = replaceProjectHead(shell, tags);
  if (!html) return temporaryFailure(shell);

  return new Response(html, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-cache",
    },
  });
}

function temporaryFailure(html: string | null): Response {
  return new Response(html, {
    status: 503,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Retry-After": "60",
    },
  });
}

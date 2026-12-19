import {
  minIndexedCountryPlaces,
  matchesPlacePage,
  parsePlacePage,
  placePath,
  type PlacesPage,
} from "../../shared/places";
import {
  DEFAULT_BACKEND,
  DEFAULT_OG_IMAGE,
  SITE_URL,
  escapeHtml,
  temporaryFailure,
} from "../../shared/pageHtml";
import { replaceProjectHead } from "../../shared/projectHead";

interface Context {
  request: Request;
  env: {
    ASSETS: { fetch: (url: URL) => Promise<Response> };
    BACKEND_API_URL?: string;
  };
}

function metadata(data: PlacesPage) {
  if (data.kind === "city") {
    const { place, page, country } = data;
    const location = place.name === country.name ? place.name : `${place.name}, ${country.name}`;
    return {
      title: `Urban projects in ${location}${page > 1 ? ` (page ${page})` : ""}`,
      description: `Explore ${data.count} mapped projects in ${place.name}. Find construction sites and proposed developments on the map.`,
      path: placePath(place.slug, page),
      indexable: data.indexable,
    };
  }
  if (data.kind === "country") {
    const { country } = data;
    return {
      title: `Urban projects in ${country.name} by area`,
      description: `Explore urban and infrastructure projects across ${country.count} areas in ${country.name}.`,
      path: placePath(country.slug),
      indexable: country.count >= minIndexedCountryPlaces,
    };
  }
  return {
    title: "Explore urban projects by location",
    description:
      "Browse places worldwide to explore construction sites, transport infrastructure and planned developments on Urbanist Map.",
    path: "/places",
    indexable: data.countries.length > 0,
  };
}

function tagsFor(data: PlacesPage) {
  const page = metadata(data);
  const title = escapeHtml(`${page.title} | Urbanist Map`);
  const description = escapeHtml(page.description);
  const canonical = escapeHtml(SITE_URL + page.path);
  const indexable = page.indexable;
  return [
    `<title>${title}</title>`,
    `<meta name="description" content="${description}">`,
    `<meta name="robots" content="${indexable ? "index,follow" : "noindex"}">`,
    `<link rel="canonical" href="${canonical}">`,
    `<meta property="og:url" content="${canonical}">`,
    `<meta property="og:title" content="${title}">`,
    `<meta property="og:description" content="${description}">`,
    `<meta property="og:image" content="${DEFAULT_OG_IMAGE}">`,
    data.kind === "city" ? `<meta name="deeplink-bounds" content="${data.bounds.join(",")}">` : "",
    `<script id="initial-places" type="application/json">${JSON.stringify(data).replaceAll("<", "\\u003c")}</script>`,
  ].join("\n");
}

export async function onRequest({ request, env }: Context): Promise<Response> {
  const url = new URL(request.url);
  const match = /^\/places(?:\/(?<slug>[a-z0-9-]+))?\/?$/.exec(url.pathname);
  const page = parsePlacePage(url.searchParams.get("page"));
  const slug = match?.groups?.slug;
  const api = new URL("/seo/places", env.BACKEND_API_URL ?? DEFAULT_BACKEND);
  if (slug) api.searchParams.set("slug", slug);
  if (page !== null) api.searchParams.set("page", String(page));
  try {
    const [shell, response] = await Promise.all([
      env.ASSETS.fetch(new URL("/index.html", url)),
      match && page !== null ? fetch(api, { signal: AbortSignal.timeout(5000) }) : null,
    ]);
    if (!shell.ok) return temporaryFailure(null);
    const html = await shell.text();
    if (response && !response.ok && response.status !== 404) return temporaryFailure(html);
    let data: PlacesPage | null = null;
    if (response?.ok) {
      const result: unknown = await response.json();
      if (!matchesPlacePage(result, slug, page)) return temporaryFailure(html);
      data = result;
    }
    const head = data
      ? tagsFor(data)
      : '<title>Place not found | Urbanist Map</title><meta name="robots" content="noindex">';
    const body = replaceProjectHead(html, head);
    if (!body) return temporaryFailure(html);
    return new Response(body, {
      status: data ? 200 : 404,
      headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache" },
    });
  } catch {
    return temporaryFailure(null);
  }
}

export function formatReferenceUrl(raw?: string | null): { display: string; href?: string } | null {
  const value = raw?.trim();
  if (!value) return null;

  const bareDomain = /^[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+(?=[:/?#]|$)/u.test(value);
  let address = value;
  if (value.startsWith("//")) address = `https:${value}`;
  else if (bareDomain) address = `https://${value}`;

  const url = URL.parse(address);
  if (url?.protocol !== "https:" && url?.protocol !== "http:") return { display: value };

  const { hostname, pathname, href } = url;
  const display = pathname.toLowerCase().endsWith(".pdf") ? `${hostname} (PDF)` : hostname;
  return { display, href };
}

export function formatWikipediaLink(value: string): { display: string; href?: string } {
  const colon = value.indexOf(":");
  const language = colon === -1 ? "en" : value.slice(0, colon).toLowerCase();
  const article = value.slice(colon + 1).trim();
  if (!/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u.test(language) || !article || article.startsWith("//"))
    return { display: value };

  return {
    display: article.replaceAll("_", " "),
    href: `https://${language}.wikipedia.org/wiki/${encodeURIComponent(article.replaceAll(" ", "_"))}`,
  };
}

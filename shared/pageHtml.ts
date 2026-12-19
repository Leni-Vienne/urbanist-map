export const DEFAULT_BACKEND = "https://api.urbanistmap.org";
export const SITE_URL = "https://urbanistmap.org";
export const DEFAULT_OG_IMAGE = `${SITE_URL}/og-preview.jpg`;

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function temporaryFailure(html: string | null): Response {
  return new Response(html, {
    status: 503,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Retry-After": "60",
    },
  });
}

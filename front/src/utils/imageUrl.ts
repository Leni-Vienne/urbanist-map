import { getApiUrl } from "@/utils/apiUrl";

export function buildImageUrl(filename: string, forceBackendUrl = false): string {
  const r2PublicUrl = import.meta.env.VITE_R2_PUBLIC_URL;
  if (import.meta.env.PROD && r2PublicUrl && !forceBackendUrl) {
    return `${r2PublicUrl}/${filename}`;
  }

  return `${getApiUrl()}/uploads/${filename}`;
}

/**
 * Build the thumbnail URL from an original filename.
 * Thumbnails live in a thumbnails/ subfolder both locally and on R2.
 * Pass forceBackendUrl=true for pending overlays not yet migrated to R2.
 */
export function buildThumbnailUrl(filename: string, forceBackendUrl = false): string {
  return buildImageUrl(`thumbnails/${filename}`, forceBackendUrl);
}

/**
 * Returns true if the image URL requires credentials.
 * Only this app's own /uploads endpoint needs the session cookie. Testing for it positively
 * means an external image (Wikimedia, a CDN) can never receive credentials by accident.
 */
export function imageRequiresCredentials(imageUrl: string): boolean {
  if (imageUrl.startsWith("data:") || imageUrl.startsWith("blob:")) {
    return false;
  }

  const r2PublicUrl = import.meta.env.VITE_R2_PUBLIC_URL;
  if (r2PublicUrl && imageUrl.startsWith(r2PublicUrl)) {
    return false;
  }

  const uploadsPrefix = `${getApiUrl().replace(/\/$/u, "")}/uploads/`;
  return imageUrl.startsWith(uploadsPrefix) || imageUrl.startsWith("/uploads/");
}
